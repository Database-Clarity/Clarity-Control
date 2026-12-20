import { z } from 'zod';
import { GitHub } from './github.js';
import { HttpError, json } from './http.js';
import { permissions, requireAccess } from './permissions.js';
import type { Identity } from './types.js';

export const runSchema = z.object({
  id: z.number().int().positive(),
  status: z.string(),
  conclusion: z.string().nullable(),
  created_at: z.string(),
  html_url: z.string().url(),
});
const workflowRunSchema = runSchema.extend({
  run_attempt: z.number().int().positive().optional().catch(undefined),
});
type WorkflowRun = z.infer<typeof workflowRunSchema>;
const runsSchema = z.object({ workflow_runs: z.array(z.unknown()) });
const jobsSchema = z.object({
  jobs: z.array(
    z.object({
      name: z.string(),
      conclusion: z.string().nullable(),
      completed_at: z.string().datetime({ offset: true }).nullable().catch(null),
    }),
  ),
});

async function workflowRuns(actions: GitHub, url: string) {
  const response = await actions.request(url);
  if (!response.ok)
    throw new HttpError(
      502,
      `Compendium workflow status failed (${response.status}); check the App installation and Actions permissions`,
    );
  const [latest, ...history] = runsSchema.parse(await response.json()).workflow_runs;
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

function succeeded(run: WorkflowRun) {
  return run.status === 'completed' && run.conclusion === 'success';
}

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

async function historyCompletion(actions: GitHub, runsUrl: string, runs: WorkflowRun[]) {
  // Runs arrive in creation order. A rerun of an earlier ID may have completed last.
  const times = await Promise.all(
    runs
      .filter((run) => succeeded(run) || run.run_attempt !== 1)
      .map((run) => jobCompletion(actions, run, true)),
  );
  if (runs.length && !runs.some(succeeded)) {
    // Recover a success beyond the recent window during a longer failure streak.
    const [prior] = await workflowRuns(actions, `${runsUrl}&per_page=1&status=success`).catch(
      () => [],
    );
    if (prior && succeeded(prior)) times.push(await jobCompletion(actions, prior, true));
  }
  return latestCompletion(times);
}

export async function compendiumRefresh(
  request: Request,
  github: GitHub,
  user: Identity,
): Promise<Response> {
  requireAccess(await permissions(github, await github.head()), user, ['maintainer', 'editor']);
  const env = github.env;
  const actions = new GitHub(
    {
      ...env,
      GITHUB_OWNER: env.COMPENDIUM_OWNER ?? env.GITHUB_OWNER,
      GITHUB_REPO: env.COMPENDIUM_REPO ?? 'Compendium-data',
    },
    { contents: 'read', actions: request.method === 'POST' ? 'write' : 'read' },
  );
  const ref = env.COMPENDIUM_REF ?? 'main';
  const workflow = encodeURIComponent(env.COMPENDIUM_WORKFLOW ?? 'compendium.yml');
  const path = `/actions/workflows/${workflow}`;
  const runsUrl = `${path}/runs?branch=${encodeURIComponent(ref)}`;
  const includeHistory =
    request.method === 'GET' && new URL(request.url).searchParams.get('includeHistory') === '1';
  const runs = await workflowRuns(
    actions,
    `${runsUrl}&per_page=${includeHistory ? historyLimit : 1}`,
  );
  const latest = runs[0];
  if (request.method === 'GET') {
    const successfulCheckAt = includeHistory
      ? await historyCompletion(actions, runsUrl, runs.slice(0, historyLimit))
      : latest && succeeded(latest)
        ? await jobCompletion(actions, latest, false)
        : null;
    return json({ run: latest ? runSchema.parse(latest) : null, successfulCheckAt });
  }
  if (latest && latest.status !== 'completed') {
    return json({ requestedAt: latest.created_at, runId: latest.id }, 202);
  }
  const dispatch = await actions.request(`${path}/dispatches`, 'POST', { ref });
  if (!dispatch.ok)
    throw new HttpError(502, `Compendium refresh could not start (${dispatch.status})`);
  return json({ requestedAt: new Date().toISOString(), runId: null }, 202);
}
