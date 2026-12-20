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
const workflows = '/actions/workflows';
/** Automatic starts per publish; then a person has to look. */
export const maxTries = 3;
const minute = 60_000;
/** The hourly trigger and a run's start each vary a little. */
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
      .object({ since: z.string(), run: z.string().optional(), retry: z.boolean() })
      .optional(),
  }),
);
const runsSchema = z.object({
  workflow_runs: z.array(
    z.object({
      id: z.number(),
      event: z.string(),
      status: z.string().nullable(),
      conclusion: z.string().nullable(),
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
  workflow_runs: [
    {
      id: 0,
      event: '',
      status: '',
      conclusion: '',
      created_at: '',
      updated_at: '',
      html_url: '',
    },
  ],
});
jobsSchema.safeParse({
  jobs: [{ name: '', conclusion: '', steps: [{ name: '', conclusion: '' }] }],
});
type Run = z.infer<typeof runsSchema>['workflow_runs'][number];

export interface OutputFailure {
  /** `all`: every app file; `v2`: every v2 file; otherwise the listed files. */
  scope: 'all' | 'v2' | 'files';
  files: string[];
  since: string | null;
  reason: string;
  runUrl: string | null;
  /**
   * `hourly`: tried again at most once an hour; `running`: being tried now; `stopped`: the
   * automatic tries are used up; `missing`: the data repository has no retry trigger yet;
   * `never`: trying again cannot help.
   */
  retry: 'hourly' | 'running' | 'stopped' | 'missing' | 'never';
}

const failedRun = ({ status, conclusion }: Run) =>
  status === 'completed' && !['success', 'skipped', 'neutral'].includes(conclusion ?? '');
const bungieReason = "Bungie's data could not be loaded.";

/** Plain words for the job that failed, from the failed step's name (build-outputs.yml). */
function reasonOf(job: z.infer<typeof jobsSchema>['jobs'][number]): string {
  const step = job.steps?.find(({ conclusion }) => conclusion === 'failure')?.name;
  if (!step) return 'The build was stopped before it finished.';
  if (step.includes("Bungie's data")) return bungieReason;
  if (/^(?:Check out|Set up|Run actions)/.test(step))
    return 'The build could not load its files from GitHub.';
  if (step.startsWith('Verify')) return 'The published data did not pass its check.';
  if (/^(?:Find the served|Deploy)/.test(step)) return 'The data site could not be updated.';
  return 'The build stopped with an error.';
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
      const ok = response.ok;
      await response.body?.cancel();
      if (ok) return true;
    } catch {
      // No connection.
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
  await github.prepareSaveReads();
  const list = async <T>(
    client: GitHub,
    path: string,
    schema: z.ZodType<T>,
    none: T,
  ): Promise<T> => {
    const response = await client.request(path);
    if (response.status === 404) return none;
    if (!response.ok) throw new HttpError(502, `GitHub request failed (${response.status})`);
    return schema.parse(await response.json());
  };
  const commits = (ref: string, path: string, count: number) =>
    list(
      github,
      `/commits?sha=${encodeURIComponent(ref)}&path=${encodeURIComponent(path)}&per_page=${count}`,
      commitsSchema,
      [],
    );
  const [[latest], [config], pinFile, status, notices] = await Promise.all([
    commits(published, input, 1),
    commits(env.DATA_BRANCH, 'exports', 1),
    github.file('pins/latest.json', 'export-pins'),
    siteJson('status.json', statusSchema),
    siteJson('notices.json', noticesSchema),
  ]);
  if (!latest || !pinFile) return null;
  const pin = pinSchema.parse(pinFile.value);
  const inputAt = async (commit: string) =>
    commit === latest.sha ? latest : (await commits(commit, input, 1))[0];
  const live = async () => (await commits(pin.liveCommit, 'versions.json', 1))[0]?.date ?? null;
  /** When the first publish after `commit`'s data landed, or null when there is none. */
  const publishedAfter = async (commit: string) => {
    const [source, history] = await Promise.all([inputAt(commit), commits(published, input, 30)]);
    const index = history.findIndex((entry) => entry.sha === source?.sha);
    return (index < 0 ? history.at(-1) : history[index - 1])?.date ?? null;
  };

  const behind = (await inputAt(pin.converterSha))?.sha !== latest.sha;
  const siteOld = !behind && !!status && status.pinId !== pin.pinId;
  const configOld = !!config && !!status && Date.parse(config.date) > Date.parse(status.builtAt);
  const failed = (behind ? [] : (notices ?? [])).filter((notice) => notice.failed);
  const job = behind ? 'legacy' : 'site';
  const whole = behind || siteOld || configOld;
  const retryable = whole || failed.some((notice) => notice.failed!.retry);
  if (!retryable)
    return { actions, pin, failed, behind, live, publishedAfter, build: null, start: false };

  // The notice says since when; the hourly check only needs the newest publish.
  const since = behind
    ? start
      ? latest.date
      : await publishedAfter(pin.converterSha)
    : siteOld
      ? await live()
      : configOld
        ? config!.date
        : null;
  const runsOf = async (file: string, branch: string, count: number) =>
    (
      await list(
        actions,
        `${workflows}/${file}/runs?branch=${encodeURIComponent(branch)}&per_page=${count}&exclude_pull_requests=true`,
        runsSchema,
        { workflow_runs: [] },
      )
    ).workflow_runs;
  await actions.prepareSaveReads();
  const [builds, publishes, saves, trigger] = await Promise.all([
    runsOf('main.yml', published, 5),
    runsOf('pipeline.yml', env.DATA_BRANCH, 5),
    runsOf('exports.yml', env.DATA_BRANCH, 3),
    github
      .request(`/contents/.github/workflows/main.yml?ref=${published}`)
      .then(async (response) => {
        if (!response.ok) return false;
        const { content } = z.object({ content: z.string() }).parse(await response.json());
        return atob(content.replace(/\s/g, '')).includes('workflow_dispatch');
      }),
  ]);
  const runs = [...builds, ...publishes, ...saves];
  const active = runs.some((run) => run.status !== 'completed');
  const time = (value: string) => Date.parse(value);
  const tries = builds.filter(
    (run) => run.event === 'workflow_dispatch' && time(run.created_at) >= time(latest.date),
  );

  // The newest failed run that carries the job says why. A publisher run without it built nothing.
  let reason: string | undefined;
  let runUrl: string | undefined;
  const candidates = runs
    .filter((run) => failedRun(run) && (!since || time(run.updated_at) >= time(since)))
    .sort((a, b) => time(b.updated_at) - time(a.updated_at));
  if (whole)
    for (const run of candidates.slice(0, 3)) {
      const { jobs } = await list(actions, `/actions/runs/${run.id}/jobs?per_page=30`, jobsSchema, {
        jobs: [],
      });
      const found = jobs.find(
        ({ name, conclusion }) =>
          name.split(' / ').at(-1) === job &&
          conclusion !== null &&
          !['success', 'skipped'].includes(conclusion),
      );
      // A build run that died before the job still is the run to look at.
      if (!found && publishes.includes(run)) continue;
      reason = found ? reasonOf(found) : 'The build was stopped before it finished.';
      runUrl = run.html_url;
      break;
    }
  const now = Date.now();
  const age = since ? now - time(since) : Infinity;
  // Just published and nothing failed yet: the first build is still to come.
  const building = whole && !reason && !tries.length && age < (active ? buildMs : startMs);
  const retry: OutputFailure['retry'] = !trigger
    ? 'missing'
    : tries.some((run) => run.status !== 'completed')
      ? 'running'
      : tries.length >= maxTries
        ? 'stopped'
        : 'hourly';
  const last = tries[0];
  return {
    actions,
    pin,
    failed,
    behind,
    live,
    publishedAfter,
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
    const response = await found.actions.request(`${workflows}/main.yml/dispatches`, 'POST', {
      ref: published,
    });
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
      if (failure!.since < group.since!) group.since = failure!.since;
      groups.set(key, group);
    }
    failures.push(...groups.values());
  }
  return json({ failures });
}
