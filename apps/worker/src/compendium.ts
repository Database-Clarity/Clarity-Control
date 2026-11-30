import { z } from 'zod';
import { GitHub } from './github.js';
import { HttpError, json } from './http.js';
import { permissions, requireAccess } from './permissions.js';
import type { Identity } from './types.js';

const runSchema = z.object({
  id: z.number().int().positive(),
  status: z.string(),
  conclusion: z.string().nullable(),
  created_at: z.string(),
  html_url: z.string().url(),
});
const runsSchema = z.object({
  workflow_runs: z.array(runSchema.extend({ run_attempt: z.number().int().positive() })),
});
const jobsSchema = z.object({
  jobs: z.array(
    z.object({
      name: z.string(),
      conclusion: z.string().nullable(),
      completed_at: z.string().datetime({ offset: true }).nullable(),
    }),
  ),
});

async function latestRun(actions: GitHub, url: string) {
  const response = await actions.request(url);
  if (!response.ok)
    throw new HttpError(
      502,
      `Compendium workflow status failed (${response.status}); check the App installation and Actions permissions`,
    );
  return runsSchema.parse(await response.json()).workflow_runs[0] ?? null;
}

async function successfulCompletion(
  actions: GitHub,
  runsUrl: string,
  latest: Awaited<ReturnType<typeof latestRun>>,
  includeHistory: boolean,
) {
  const run =
    latest?.status === 'completed' && latest.conclusion === 'success'
      ? latest
      : latest && includeHistory
        ? await latestRun(actions, `${runsUrl}&status=success`)
        : null;
  if (!run || run.status !== 'completed' || run.conclusion !== 'success') return null;
  // The refresh job includes reconciliation and publication. Pin the attempt because
  // a rerun may start between the workflow list and the job lookup.
  const response = await actions.request(
    `/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=1`,
  );
  if (!response.ok) return null;
  const jobs = jobsSchema.parse(await response.json()).jobs;
  return (
    jobs.find((job) => job.name === 'refresh' && job.conclusion === 'success')?.completed_at ?? null
  );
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
  const runsUrl = `${path}/runs?branch=${encodeURIComponent(ref)}&per_page=1`;
  const latest = await latestRun(actions, runsUrl);
  if (request.method === 'GET') {
    // A missing timestamp must not interrupt progress or the reload after a successful run.
    const includeHistory = new URL(request.url).searchParams.get('includeHistory') === '1';
    const successfulCheckAt = await successfulCompletion(
      actions,
      runsUrl,
      latest,
      includeHistory,
    ).catch(() => null);
    return json({ run: latest && runSchema.parse(latest), successfulCheckAt });
  }
  if (latest && latest.status !== 'completed') {
    return json({ requestedAt: latest.created_at, runId: latest.id }, 202);
  }
  const dispatch = await actions.request(`${path}/dispatches`, 'POST', { ref });
  if (!dispatch.ok)
    throw new HttpError(502, `Compendium refresh could not start (${dispatch.status})`);
  return json({ requestedAt: new Date().toISOString(), runId: null }, 202);
}
