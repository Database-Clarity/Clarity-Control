import { z } from 'zod';
import { GitHub } from './github.js';
import { HttpError, json } from './http.js';
import { permissions, requireAccess } from './permissions.js';
import type { Env, Identity } from './types.js';

/**
 * The app files built from published data: the 7 old files on `live`, and the v2 files on the data
 * site. The build writes `export-pins` and the site's status only after it succeeds, so a build
 * that failed, or died without a word, shows as "behind the published data". Nothing is stored:
 * the tries and the reason come from GitHub's run history.
 */
const published = 'converter';
const input = 'liveDescriptions.json';
const siteUrl = 'https://data.d2clarity.com/_build';
/** Automatic starts per change (a publish or a config save); then a person has to look. */
export const maxTries = 3;
const minute = 60_000;
/** The minute of each hour the minute trigger runs the check in: not one that batches are set for. */
export const outputsMinute = 37;
/** Failed runs read per page; with more than that and no reason found, nothing is started. */
const maxFailedRuns = 10;
/** The trigger and a run's start each vary a little. */
const gapMs = 55 * minute;
/** A build this young with no failed run is simply not finished (or not listed) yet. */
const startMs = 10 * minute;
const buildMs = 60 * minute;

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const commitsSchema = z.array(
  z
    .object({ sha, commit: z.object({ committer: z.object({ date: z.string() }) }) })
    .transform((entry) => ({ sha: entry.sha, date: entry.commit.committer.date })),
);
const pinSchema = z.object({
  pinId: z.string(),
  converterSha: sha,
  liveCommit: sha,
  files: z.array(
    z.object({
      name: z.string(),
      outcome: z.enum(['built', 'carried', 'frozen']),
      sourceConverterSha: sha,
    }),
  ),
});
const statusSchema = z.object({ pinId: z.string(), builtAt: z.string() });
const noticesSchema = z.array(
  z.object({
    project: z.string().optional(),
    path: z.string().optional(),
    message: z.string(),
    failed: z
      .object({
        // One bad value costs its own line a detail, never the other lines.
        since: z.iso.datetime({ offset: true }).nullable().catch(null),
        run: z.string().regex(/^\d+$/).optional().catch(undefined),
        retry: z.boolean(),
      })
      .optional(),
  }),
);
const bungieSchema = z.object({ Response: z.object({ version: z.string().min(1) }) });
const treeSchema = z.array(z.object({ name: z.string(), sha: z.string() }));
const runsSchema = z.object({
  total_count: z.number(),
  workflow_runs: z.array(
    z.object({
      id: z.number(),
      path: z.string(),
      status: z.string().nullable(),
      conclusion: z.string().nullish(),
      created_at: z.string(),
      updated_at: z.string(),
      html_url: z.string(),
    }),
  ),
});
const jobsSchema = z.object({
  jobs: z.array(
    z.object({
      name: z.string(),
      conclusion: z.string().nullable(),
      steps: z.array(z.object({ name: z.string(), conclusion: z.string().nullish() })).nullish(),
    }),
  ),
});
// First parses build zod's internals: done once at isolate startup, not in the hourly CPU.
commitsSchema.safeParse([{ sha: '0'.repeat(40), commit: { committer: { date: '' } } }]);
pinSchema.safeParse({
  pinId: '',
  converterSha: '0'.repeat(40),
  liveCommit: '0'.repeat(40),
  files: [{ name: '', outcome: 'built', sourceConverterSha: '0'.repeat(40) }],
});
statusSchema.safeParse({ pinId: '', builtAt: '' });
noticesSchema.safeParse([{ message: '', failed: { since: '', retry: false } }]);
runsSchema.safeParse({
  total_count: 1,
  workflow_runs: [{ id: 0, path: '', status: '', created_at: '', updated_at: '', html_url: '' }],
});
jobsSchema.safeParse({
  jobs: [{ name: '', conclusion: '', steps: [{ name: '', conclusion: '' }] }],
});

export interface OutputFailure {
  /** `all`: every app file; `v2`: every v2 file; otherwise the listed files. */
  scope: 'all' | 'v2' | 'files';
  files: string[];
  since: string | null;
  reason: string;
  runUrl: string | null;
  /**
   * `hourly`: tried again at most once an hour; `running`: being tried now; `stopped`: the
   * automatic tries are used up, or no build got past its check of the publish; `missing`: the
   * data repository has no retry trigger yet; `never`: trying again cannot help.
   */
  retry: 'hourly' | 'running' | 'stopped' | 'missing' | 'never';
}

const bungieReason = "Bungie's data could not be loaded.";
/** A retry has no publication to check, so it would build what the check refused. */
const refusedReason = 'The published data did not pass its check.';
const cancelledReason = 'The build was stopped before it finished.';
const publishCheck = 'Verify immutable legacy input';

/** Plain words for the job that failed, from the failed step's name (build-outputs.yml). */
function reasonOf(job: z.infer<typeof jobsSchema>['jobs'][number]): string {
  const step = job.steps?.find(({ conclusion }) => conclusion === 'failure')?.name;
  if (!step) return cancelledReason;
  if (step.includes("Bungie's data")) return bungieReason;
  if (/^(?:Check out|Set up|Run actions)/.test(step))
    return 'The build could not load its files from GitHub.';
  if (/^(?:Verify|Validate)/.test(step)) return refusedReason;
  if (/^(?:Find the served|Deploy)/.test(step)) return 'The data site could not be updated.';
  return 'The build stopped with an error.';
}

/** Ten seconds for one answer: a request that hangs must not cost the whole check. */
function limited<T>(answer: Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(10_000);
  return Promise.race([
    answer,
    new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () =>
        reject(new HttpError(504, 'GitHub did not answer in time')),
      ),
    ),
  ]);
}

async function siteJson<T>(name: string, schema: z.ZodType<T>): Promise<T | null> {
  try {
    const response = await fetch(`${siteUrl}/${name}`, { signal: AbortSignal.timeout(10_000) });
    return response.ok ? schema.parse(await response.json()) : null;
  } catch {
    // The site does not answer: what it serves is unknown, which is not a failed build.
    return null;
  }
}

/** Whether Bungie serves its data again. Some of its servers refuse a call now and then. */
async function bungieAnswers(): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch('https://www.bungie.net/Platform/Destiny2/Manifest/', {
        signal: AbortSignal.timeout(10_000),
      });
      // Maintenance can answer 200 without a manifest.
      if (bungieSchema.safeParse(await response.json()).success) return true;
    } catch {
      // No connection, or a page instead of JSON.
    }
  }
  return false;
}

/** `start`: for the hourly check, which may start a build and needs no "since". */
async function inspect(env: Env, start: boolean) {
  // Reads share the token the minute trigger keeps; only run history needs one of its own.
  const github = new GitHub(env);
  const actions = new GitHub(env, { actions: start ? 'write' : 'read' });
  // One token for the parallel reads below.
  await limited(github.prepareSaveReads());
  const read = async <T>(client: GitHub, path: string, schema: z.ZodType<T>, none: T) => {
    const response = await limited(client.request(path));
    if (response.status === 404) return none;
    if (!response.ok) throw new HttpError(502, `GitHub request failed (${response.status})`);
    return schema.parse(await limited(response.json()));
  };
  const commits = (ref: string, path: string, count: number) =>
    read(
      github,
      `/commits?sha=${encodeURIComponent(ref)}&path=${encodeURIComponent(path)}&per_page=${count}`,
      commitsSchema,
      [],
    );
  const [[latest], [config], pinFile, status, notices] = await Promise.all([
    commits(published, input, 1),
    commits(env.DATA_BRANCH, 'exports', 1),
    limited(github.file('pins/latest.json', 'export-pins')),
    siteJson('status.json', statusSchema),
    siteJson('notices.json', noticesSchema),
  ]);
  if (!latest || !pinFile) return null;
  const pin = pinSchema.parse(pinFile.value);
  const inputAt = async (commit: string) =>
    commit === latest.sha ? latest : (await commits(commit, input, 1))[0];
  /** Git's id of the published data at a commit (from the folder list, which has no contents). */
  const dataAt = async (commit: string) =>
    (await read(github, `/contents?ref=${commit}`, treeSchema, [])).find(
      ({ name }) => name === input,
    )?.sha;
  const live = async () => (await commits(pin.liveCommit, 'versions.json', 1))[0]?.date ?? null;
  let history: ReturnType<typeof commits> | undefined;
  /** When the first publish after `commit`'s data landed, or null when there is none. */
  const publishedAfter = async (commit: string) => {
    const [source, all] = await Promise.all([
      inputAt(commit),
      (history ??= commits(published, input, 30)),
    ]);
    const index = all.findIndex((entry) => entry.sha === source?.sha);
    return (index < 0 ? all.at(-1) : all[index - 1])?.date ?? null;
  };

  let behind = (await inputAt(pin.converterSha))?.sha !== latest.sha;
  if (behind) {
    // A publish that was taken back leaves the same data again: the files are right.
    const [built, newest] = await Promise.all([dataAt(pin.converterSha), dataAt(latest.sha)]);
    behind = !built || built !== newest;
  }
  const siteOld = !behind && !!status && status.pinId !== pin.pinId;
  const configOld = !!config && !!status && Date.parse(config.date) > Date.parse(status.builtAt);
  const failed = (behind ? [] : (notices ?? [])).filter((notice) => notice.failed);
  const whole = behind || siteOld || configOld;
  const found = { actions, pin, failed, behind, live, publishedAfter };
  if (!whole && !failed.some((notice) => notice.failed!.retry))
    return { ...found, build: null, start: false };

  const time = (value: string) => Date.parse(value);
  // What is not built yet: the publish, or the config save when that came later.
  const changed =
    !behind && config && time(config.date) > time(latest.date) ? config.date : latest.date;
  // The notice says since when; the hourly check only needs the newest change.
  const since = behind
    ? start
      ? latest.date
      : ((await publishedAfter(pin.converterSha)) ?? latest.date)
    : siteOld
      ? ((await live()) ?? changed)
      : changed;
  /** Runs GitHub picked by status, so that any number of ordinary saves cannot hide one. */
  const runs = (query: string, count: number, file = '') =>
    read(
      actions,
      `/actions/${file && `workflows/${file}/`}runs?${query}&per_page=${count}&exclude_pull_requests=true`,
      runsSchema,
      { total_count: 0, workflow_runs: [] },
    );
  const from = (value: string, early = 0) =>
    `created=${encodeURIComponent(`>=${new Date(time(value) - early).toISOString().slice(0, 19)}Z`)}`;
  await limited(actions.prepareSaveReads());
  const [tries, trigger, failures, ...unfinished] = await Promise.all([
    runs(`event=workflow_dispatch&${from(changed)}`, 1, 'main.yml'),
    read(
      github,
      `/contents/.github/workflows/main.yml?ref=${published}`,
      z.object({ content: z.string() }),
      { content: '' },
    ).then(({ content }) => atob(content.replace(/\s/g, '')).includes('workflow_dispatch')),
    // A publisher run is older than the publish it makes.
    whole ? runs(`status=failure&${from(since, buildMs)}`, maxFailedRuns) : null,
    ...['in_progress', 'queued', 'pending', 'waiting', 'requested'].map((state) =>
      runs(`status=${state}`, 1),
    ),
  ]);
  const active = unfinished.some((list) => list!.total_count > 0);

  const now = Date.now();
  const [last] = tries.workflow_runs;
  let reason: string | undefined;
  let runUrl: string | undefined;
  /**
   * Whether the old files may be built again. A retry does not check the publish, so a build of it
   * must have passed that check and then failed. A person looks at a cancelled build first.
   */
  let proven = behind ? undefined : true;
  /** A build that failed after the newest publish: its first build is not still to come. */
  let ended = false;
  if (behind && last?.conclusion === 'cancelled') {
    proven = false;
    reason = cancelledReason;
    runUrl = last.html_url;
  }
  /** The newest of these runs whose own build job failed says why; ordinary runs have none. */
  const explain = async (list: z.infer<typeof runsSchema>) => {
    for (const run of list.workflow_runs) {
      if (reason && proven !== undefined) return;
      // A config save never builds the old files.
      if (behind && run.path.includes('exports.yml')) continue;
      if (time(run.updated_at) < time(since)) continue;
      const { jobs } = await read(actions, `/actions/runs/${run.id}/jobs?per_page=30`, jobsSchema, {
        jobs: [],
      });
      const job = jobs.find(
        ({ name, conclusion }) =>
          ['handoff', behind ? 'legacy' : 'site'].includes(name.split(' / ').at(-1)!) &&
          conclusion !== null &&
          !['success', 'skipped'].includes(conclusion),
      );
      if (!job) continue;
      if (!reason) {
        reason = reasonOf(job);
        runUrl = run.html_url;
      }
      if (!behind || time(run.updated_at) < time(latest.date)) continue;
      ended = true;
      if (job.conclusion === 'cancelled') proven = false;
      else if (
        ['failure', 'timed_out'].includes(job.conclusion!) &&
        job.steps?.some((step) => step.name === publishCheck && step.conclusion === 'success')
      )
        proven = true;
    }
  };
  if (failures) await explain(failures);
  const unsure = !reason && (failures?.total_count ?? 0) > maxFailedRuns;
  if (behind ? proven === undefined : whole && !reason && !start)
    await explain(await runs(`status=timed_out&${from(since, buildMs)}`, 3));
  // A cancelled run is only shown: it never starts a build.
  if (whole && !reason && !start)
    await explain(await runs(`status=cancelled&${from(since, buildMs)}`, 3));

  // Just published or saved and nothing failed yet: the first build is still to come.
  const fresh = (date: string) => !last && now - time(date) < (active ? buildMs : startMs);
  const building = whole && !reason && fresh(since);
  const retry: OutputFailure['retry'] =
    reason === refusedReason
      ? 'never'
      : !trigger
        ? 'missing'
        : (last && last.status !== 'completed') || (!proven && !ended && fresh(latest.date))
          ? 'running'
          : tries.total_count >= maxTries || unsure || !proven
            ? 'stopped'
            : 'hourly';
  return {
    ...found,
    build: { whole: whole && !building, since, reason, runUrl, retry },
    start:
      !building && !active && retry === 'hourly' && !(last && now - time(last.created_at) < gapMs),
  };
}

/**
 * The hourly check: starts one build of what is published already when something failed and no run
 * is queued or active. While Bungie is down it waits, so an outage does not use up the tries.
 */
export async function retryOutputs(env: Env): Promise<void> {
  try {
    const found = await inspect(env, true);
    if (!found?.start) return;
    if (found.build?.reason === bungieReason && !(await bungieAnswers())) return;
    const response = await limited(
      found.actions.request('/actions/workflows/main.yml/dispatches', 'POST', { ref: published }),
    );
    if (!response.ok)
      throw new HttpError(502, `GitHub did not start the build (${response.status})`);
    console.log('App files: build started again');
  } catch (error) {
    console.error(
      'App files check failed',
      error instanceof HttpError ? error.message : 'UnknownError',
    );
  }
}

/** GET /outputs/status (maintainers): the app files that are behind or failed, and why. */
export async function outputsRoute(github: GitHub, user: Identity): Promise<Response> {
  requireAccess(await permissions(github, await github.head()), user, ['maintainer']);
  const found = await inspect(github.env, false);
  const failures: OutputFailure[] = [];
  if (found) {
    const { pin, failed, behind, build, live, publishedAfter } = found;
    const runs = `https://github.com/${github.env.GITHUB_OWNER}/${github.env.GITHUB_REPO}/actions`;
    if (build?.whole)
      failures.push({
        scope: behind ? 'all' : 'v2',
        files: [],
        since: build.since,
        reason: build.reason ?? 'The build ended without a result.',
        runUrl: build.runUrl ?? `${runs}/workflows/main.yml`,
        retry: build.retry,
      });
    if (!behind)
      for (const outcome of ['carried', 'frozen'] as const) {
        const files = pin.files.filter((file) => file.outcome === outcome);
        if (!files.length) continue;
        const sources = [...new Set(files.map((file) => file.sourceConverterSha))];
        const times = await Promise.all(sources.map(publishedAfter));
        failures.push({
          scope: 'files',
          files: files.map((file) => file.name),
          since: times.filter((time) => time !== null).sort()[0] ?? (await live()),
          reason:
            outcome === 'carried'
              ? 'The build of these files stopped with an error.'
              : 'The new data would change fields that apps rely on.',
          runUrl: `${runs}/runs/${pin.pinId.split('-')[1]}`,
          retry: 'never',
        });
      }
    const groups = new Map<string, OutputFailure>();
    for (const { project, path, message, failed: failure } of failed) {
      const retry = failure!.retry ? (build?.retry ?? 'hourly') : 'never';
      const key = `${message}|${retry}`;
      const group = groups.get(key) ?? {
        scope: 'files',
        files: [],
        since: failure!.since,
        reason: `${message}.`,
        runUrl: failure!.run ? `${runs}/runs/${failure!.run}` : null,
        retry,
      };
      group.files.push(path ?? `${project}.json`);
      if (failure!.since && (!group.since || failure!.since < group.since))
        group.since = failure!.since;
      groups.set(key, group);
    }
    failures.push(...groups.values());
  }
  return json({ failures });
}
