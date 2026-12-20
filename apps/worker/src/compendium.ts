import { z } from 'zod';
import type { GitHub } from './github.js';
import { HttpError, json } from './http.js';
import { permissions, requireAccess } from './permissions.js';
import type { Env, Identity } from './types.js';
import { isActive, runSchema, workflowClient } from './workflowRuns.js';

const workflowRunSchema = runSchema.extend({
  run_attempt: z.number().int().positive().optional().catch(undefined),
  event: z.string().optional().catch(undefined),
  /** The latest attempt's start; a run that is started again keeps its `created_at`. */
  run_started_at: z.string().datetime({ offset: true }).optional().catch(undefined),
  /** A finished run's end. */
  updated_at: z.string().datetime({ offset: true }).optional().catch(undefined),
});
type WorkflowRun = z.infer<typeof workflowRunSchema>;
const jobsSchema = z.object({
  jobs: z.array(
    z.object({
      name: z.string(),
      conclusion: z.string().nullable(),
      completed_at: z.string().datetime({ offset: true }).nullable().catch(null),
      steps: z.array(z.object({ name: z.string(), conclusion: z.string().nullable() })).catch([]),
    }),
  ),
});
const artifactsSchema = z.object({
  artifacts: z.array(
    z.object({ name: z.string(), created_at: z.string().datetime({ offset: true }) }),
  ),
});

type Client = ReturnType<typeof workflowClient>;
function compendiumClient(env: Env, access: 'read' | 'write') {
  return workflowClient(
    env,
    {
      name: 'Compendium import',
      owner: env.COMPENDIUM_OWNER ?? env.GITHUB_OWNER,
      repo: env.COMPENDIUM_REPO ?? 'Compendium-data',
      file: env.COMPENDIUM_WORKFLOW ?? 'compendium.yml',
      ref: env.COMPENDIUM_REF ?? 'main',
    },
    access,
  );
}

async function workflowRuns(client: Client, filter: string) {
  const [latest, ...history] = await client.runs(filter);
  if (latest === undefined) return [];
  // Keep the latest run's status contract. Incomplete historical rows cannot make it unavailable.
  const current = workflowRunSchema.parse(latest);
  const older = history.slice(0, historyLimit - 1).flatMap((value) => {
    const run = workflowRunSchema.safeParse(value);
    return run.success ? [run.data] : [];
  });
  return [current, ...older];
}

const historyLimit = 5;
/** The hourly start leaves a run alone that ended this recently, whoever started it. */
const recentMs = 50 * 60_000;

function succeeded(run: WorkflowRun) {
  return run.status === 'completed' && run.conclusion === 'success';
}

const finishedAt = (run: WorkflowRun) => run.updated_at ?? run.created_at;

function latestCompletion(times: (string | null)[]) {
  return times.reduce<string | null>(
    (latest, time) => (time && (!latest || Date.parse(time) > Date.parse(latest)) ? time : latest),
    null,
  );
}

async function jobCompletion(actions: GitHub, run: WorkflowRun, allAttempts: boolean) {
  const path = `/actions/runs/${run.id}`;
  // History includes successful attempts hidden by a pending or failed rerun.
  // Progress pins the observed attempt when GitHub supplies it.
  const jobsPath = allAttempts
    ? `${path}/jobs?filter=all&per_page=100`
    : run.run_attempt === undefined
      ? `${path}/jobs?filter=latest&per_page=1`
      : `${path}/attempts/${run.run_attempt}/jobs?per_page=1`;
  try {
    const response = await actions.request(jobsPath);
    if (!response.ok) return null;
    const { jobs } = jobsSchema.parse(await response.json());
    return latestCompletion(
      jobs
        .filter((job) => job.name === 'refresh' && job.conclusion === 'success')
        .map((job) => job.completed_at),
    );
  } catch {
    // Missing completion metadata must not interrupt progress or a published data reload.
    return null;
  }
}

async function historyCompletion(client: Client, runs: WorkflowRun[]) {
  // Runs arrive in creation order. A rerun of an earlier ID may have completed last.
  const times = await Promise.all(
    runs
      .filter((run) => succeeded(run) || run.run_attempt !== 1)
      .map((run) => jobCompletion(client.actions, run, true)),
  );
  if (runs.length && !runs.some(succeeded)) {
    // Recover a success beyond the recent window during a longer failure streak.
    const [prior] = await workflowRuns(client, 'per_page=1&status=success').catch(() => []);
    if (prior && succeeded(prior)) times.push(await jobCompletion(client.actions, prior, true));
  }
  return latestCompletion(times);
}

/**
 * Why the last finished import failed, or null when it did not. The importer uploads the sheets it
 * refused as `compendium-refresh-rejected`, and nothing else under that name, so the reason needs
 * no logs. A scheduled run that refused a sheet can still end well.
 */
async function importFailure({ actions }: Client, runs: WorkflowRun[]) {
  const last = runs
    .filter(
      (run) =>
        run.status === 'completed' && !['cancelled', 'skipped'].includes(run.conclusion ?? ''),
    )
    .sort((a, b) => Date.parse(finishedAt(b)) - Date.parse(finishedAt(a)))[0];
  if (!last || (succeeded(last) && last.event !== 'schedule')) return null;
  const read = async <T>(path: string, schema: z.ZodType<T>) => {
    try {
      const response = await actions.request(`/actions/runs/${last.id}/${path}`);
      return response.ok ? schema.parse(await response.json()) : null;
    } catch {
      // Without the detail, the failure itself still shows.
      return null;
    }
  };
  const [evidence, work] = await Promise.all([
    read('artifacts?per_page=10', artifactsSchema),
    succeeded(last) ? null : read('jobs?filter=latest&per_page=1', jobsSchema),
  ]);
  // An earlier attempt's evidence stays on the run.
  const started = Date.parse(last.run_started_at ?? last.created_at);
  const refused = !!evidence?.artifacts.some(
    ({ name, created_at }) =>
      name === 'compendium-refresh-rejected' && Date.parse(created_at) >= started,
  );
  if (succeeded(last) && !refused) return null;
  const step = work?.jobs[0]?.steps.find(({ conclusion }) => conclusion === 'failure')?.name;
  return {
    run: last,
    refused,
    reason: step ? `stopped at "${step}"` : `ended as "${last.conclusion ?? last.status}"`,
  };
}

/**
 * The last full import while imports fail. The importer uploads `compendium-refresh-good` only for
 * one; a scheduled run's success alone can also mean that it refused the sheet.
 */
async function lastGoodImport({ actions }: Client) {
  try {
    const response = await actions.request(
      '/actions/artifacts?name=compendium-refresh-good&per_page=1',
    );
    return response.ok
      ? (artifactsSchema.parse(await response.json()).artifacts[0]?.created_at ?? null)
      : null;
  } catch {
    return null;
  }
}

/** The hourly start, which also retries a failed import. Its own failures go to the Worker log. */
export async function importCompendium(env: Env): Promise<void> {
  try {
    const client = compendiumClient(env, 'write');
    // At most one run is under way and one waits, so three rows are enough.
    const runs = await workflowRuns(client, 'per_page=3');
    const recent = (run: WorkflowRun) =>
      run.status === 'completed' && Date.now() - Date.parse(finishedAt(run)) < recentMs;
    if (runs.some((run) => isActive(run) || recent(run))) return;
    await client.start();
    console.log('Compendium import started');
  } catch (error) {
    console.error(
      'Compendium import not started',
      error instanceof HttpError ? error.message : 'UnknownError',
    );
  }
}

export async function compendiumRefresh(
  request: Request,
  github: GitHub,
  user: Identity,
): Promise<Response> {
  requireAccess(await permissions(github, await github.head()), user, ['maintainer', 'editor']);
  const client = compendiumClient(github.env, request.method === 'POST' ? 'write' : 'read');
  const includeHistory =
    request.method === 'GET' && new URL(request.url).searchParams.get('includeHistory') === '1';
  const runs = await workflowRuns(client, `per_page=${includeHistory ? historyLimit : 1}`);
  const latest = runs[0];
  if (request.method === 'GET') {
    const run = latest ? runSchema.parse(latest) : null;
    if (!includeHistory) {
      const successfulCheckAt =
        latest && succeeded(latest) && !(await importFailure(client, runs))
          ? await jobCompletion(client.actions, latest, false)
          : null;
      return json({ run, successfulCheckAt });
    }
    const failure = await importFailure(client, runs);
    const lastGood = failure && (await lastGoodImport(client));
    return json({
      run,
      // The history also counts a scheduled run that refused the sheet, so it cannot help then.
      successfulCheckAt: failure?.refused
        ? lastGood
        : (lastGood ?? (await historyCompletion(client, runs))),
      ...(failure && {
        failure: {
          refused: failure.refused,
          reason: failure.reason,
          failedAt: finishedAt(failure.run),
          runUrl: failure.run.html_url,
        },
      }),
    });
  }
  if (latest && isActive(latest)) {
    return json({ requestedAt: latest.created_at, runId: latest.id }, 202);
  }
  await client.start();
  return json({ requestedAt: new Date().toISOString(), runId: null }, 202);
}
