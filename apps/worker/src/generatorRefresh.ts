import { z } from 'zod';
import { autoRetry } from './autoRetry.js';
import { source } from './catalog.js';
import { runSchema } from './compendium.js';
import { GitHub } from './github.js';
import { HttpError, json, upstreamJson } from './http.js';
import { permissions, requireAccess } from './permissions.js';
import type { Env, Identity } from './types.js';

const workflow = '/actions/workflows/v2-refresh.yml';
const hour = 3_600_000;
const day = 24 * hour;
/** Hours to wait after the first, second, and third try of the last 24 hours; four is the limit. */
const retryHours = [1, 3, 6];
/** The hourly trigger and a run's start each vary a little. */
const slackMs = 5 * 60_000;

const manifestSchema = z.object({ Response: z.object({ version: z.string().min(1) }) });
const coverageSchema = z.object({ manifestVersion: z.string().min(1) });
const runsSchema = z.object({ workflow_runs: z.array(runSchema) });

/** What the Bungie drift page shows. `waiting`: the next hourly check makes the first try. */
export type ItemListState =
  | { state: 'current' | 'running' | 'waiting' | 'bungie-unavailable' }
  | { state: 'failed'; reason: string; runUrl: string; retryAt: string };

/** One lasting copy per environment: the GitHub cache goes by it, and each new one evicts another. */
const generatorEnvs = new WeakMap<Env, Env>();
function generatorEnv(env: Env): Env {
  const copy = generatorEnvs.get(env) ?? {
    ...env,
    GITHUB_OWNER: env.GENERATOR_OWNER,
    GITHUB_REPO: env.GENERATOR_REPO,
  };
  generatorEnvs.set(env, copy);
  return copy;
}

/**
 * Bungie's live version, or null while Bungie does not answer (maintenance). Some of its servers
 * also refuse a call without an API key until another caller has filled their cache, so ask three
 * times, as the generator itself does.
 */
async function liveVersion() {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch('https://www.bungie.net/Platform/Destiny2/Manifest/', {
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return manifestSchema.parse(await response.json()).Response.version;
      await response.body?.cancel();
    } catch {
      // No connection, or a maintenance page instead of JSON.
    }
  }
  return null;
}

/**
 * Compares Bungie's live version with the one the item list was built from, and starts the
 * generator when they differ and no run is active. The tries are the starts GitHub lists for the
 * last 24 hours, whatever version they were for, so nothing is stored.
 * `start`: 'due' follows the retry times, 'now' ignores them, false only reports.
 */
async function checkItemList(
  env: Env,
  start: 'due' | 'now' | false,
  revision?: string,
): Promise<ItemListState> {
  const [live, built] = await Promise.all([
    liveVersion(),
    fetch(`${source(env, revision)}/coverage.json`).then(async (response) =>
      coverageSchema.parse(await upstreamJson(response)),
    ),
  ]);
  if (!live) return { state: 'bungie-unavailable' };
  if (live === built.manifestVersion) return { state: 'current' };

  const actions = new GitHub(generatorEnv(env), { actions: start ? 'write' : 'read' });
  const ref = env.GENERATOR_BRANCH;
  const newestRuns = async (filter: string) => {
    const response = await actions.request(
      `${workflow}/runs?branch=${encodeURIComponent(ref)}&${filter}`,
    );
    if (!response.ok)
      throw new HttpError(502, `GitHub refused the generator's runs (${response.status})`);
    return runsSchema.parse(await response.json()).workflow_runs;
  };
  const now = Date.now();
  const age = (run: { created_at: string }) => now - Date.parse(run.created_at);
  const active = (await newestRuns('per_page=10')).some(
    (run) =>
      run.status === 'in_progress' ||
      (run.status !== 'completed' && age(run) < autoRetry.stuckQueueMs),
  );
  if (active) return { state: 'running' };

  if (start !== 'now') {
    const tries = (await newestRuns('event=workflow_dispatch&per_page=4')).filter(
      (run) => age(run) < day,
    );
    const [last, , , fourth] = tries;
    if (last) {
      const due = Math.max(
        Date.parse(last.created_at) + retryHours[Math.min(tries.length, 3) - 1]! * hour - slackMs,
        fourth ? Date.parse(fourth.created_at) + day : 0,
      );
      if (!start || now < due)
        return {
          state: 'failed',
          reason:
            last.conclusion === 'success'
              ? 'run brought no new version'
              : `run ended as "${last.conclusion ?? last.status}"`,
          runUrl: last.html_url,
          // The first hourly check from then on.
          retryAt: new Date(Math.ceil(Math.max(due, now) / hour) * hour).toISOString(),
        };
    } else if (!start) return { state: 'waiting' };
  }
  const dispatch = await actions.request(`${workflow}/dispatches`, 'POST', { ref });
  if (!dispatch.ok)
    throw new HttpError(502, `GitHub did not start the generator (${dispatch.status})`);
  return { state: 'running' };
}

/** The hourly check. Its failures go to the Worker log; the drift page runs into the same ones. */
export async function refreshItemList(env: Env): Promise<void> {
  try {
    const { state } = await checkItemList(env, 'due');
    if (state !== 'current') console.log('Item list check', state);
  } catch (error) {
    console.error(
      'Item list check failed',
      error instanceof HttpError ? error.message : 'UnknownError',
    );
  }
}

/** GET reports the state, and POST also starts a run when the item list is behind. */
export async function itemListRoute(
  request: Request,
  github: GitHub,
  user: Identity,
): Promise<Response> {
  requireAccess(await permissions(github, await github.head()), user, ['maintainer']);
  // Pinned: the branch address may serve the previous list for five minutes after a run.
  const revision = await github.generatorRevision();
  const result = await checkItemList(github.env, request.method === 'POST' && 'now', revision);
  return json({ ...result, checkedAt: new Date().toISOString() });
}
