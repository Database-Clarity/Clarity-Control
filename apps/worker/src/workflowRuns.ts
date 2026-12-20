import { z } from 'zod';
import { autoRetry } from './autoRetry.js';
import { GitHub } from './github.js';
import { HttpError } from './http.js';
import type { Env } from './types.js';

export const runSchema = z.object({
  id: z.number().int().positive(),
  status: z.string(),
  conclusion: z.string().nullable(),
  created_at: z.string(),
  html_url: z.string().url(),
});
const runsSchema = z.object({ workflow_runs: z.array(z.unknown()) });

/** A workflow in another repository that the Worker starts; `name` goes into its error messages. */
export interface Workflow {
  name: string;
  owner: string;
  repo: string;
  file: string;
  ref: string;
}

/** One lasting copy per repository: the GitHub cache goes by it, and each new one evicts another. */
const copies = new WeakMap<Env, Map<string, Env>>();
function repositoryEnv(env: Env, { owner, repo }: Workflow): Env {
  const known = copies.get(env) ?? new Map<string, Env>();
  copies.set(env, known);
  const key = `${owner}/${repo}`;
  const copy = known.get(key) ?? { ...env, GITHUB_OWNER: owner, GITHUB_REPO: repo };
  known.set(key, copy);
  return copy;
}

/** The token covers only the workflow's repository and Actions, with writing only for a start. */
export function workflowClient(
  env: Env,
  workflow: Workflow,
  access: 'read' | 'write',
  timeoutMs?: number,
) {
  const actions = new GitHub(repositoryEnv(env, workflow), { actions: access }, timeoutMs);
  const path = `/actions/workflows/${encodeURIComponent(workflow.file)}`;
  return {
    actions,
    /** Newest first, as GitHub sends them; the caller parses the rows. */
    async runs(filter: string): Promise<unknown[]> {
      const response = await actions.request(
        `${path}/runs?branch=${encodeURIComponent(workflow.ref)}&${filter}`,
      );
      if (!response.ok)
        throw new HttpError(
          502,
          `GitHub refused the runs of the ${workflow.name} (${response.status}); check the App installation and Actions permissions`,
        );
      return runsSchema.parse(await response.json()).workflow_runs;
    },
    async start(): Promise<void> {
      const response = await actions.request(`${path}/dispatches`, 'POST', { ref: workflow.ref });
      if (!response.ok)
        throw new HttpError(502, `GitHub did not start the ${workflow.name} (${response.status})`);
    },
  };
}

/** Running, or waiting for a machine for less time than a stuck run does. */
export function isActive(run: { status: string; created_at: string }): boolean {
  return (
    run.status === 'in_progress' ||
    (run.status !== 'completed' && Date.now() - Date.parse(run.created_at) < autoRetry.stuckQueueMs)
  );
}
