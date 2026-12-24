import { z } from 'zod';
import { source } from './catalog.js';
import type { GitHub } from './github.js';
import { HttpError, json, upstreamJson } from './http.js';
import { currentPermissions } from './access.js';
import { requireAccess } from './permissions.js';
import type { Env, Identity } from './types.js';
import { isActive, runSchema, workflowClient } from './workflowRuns.js';

const hour = 3_600_000;
const day = 24 * hour;
/** Hours to wait after the first, second, and third try of the last 24 hours; four is the limit. */
const retryHours = [1, 3, 6];
/** The hourly trigger and a run's start each vary a little. */
const slackMs = 5 * 60_000;
/** For each request: one that never ends would also keep that hour's Compendium import waiting. */
const timeoutMs = 10_000;

/**
 * Wednesday, 04:00 UTC: the hourly check then starts the generator for an unchanged version too.
 * Bungie can replace an icon without a new version, and each run asks for all of them.
 */
const isIconCheck = (time: number) => {
  const date = new Date(time);
  return date.getUTCDay() === 3 && date.getUTCHours() === 4;
};

const manifestSchema = z.object({ Response: z.object({ version: z.string().min(1) }) });
const coverageSchema = z.object({ manifestVersion: z.string().min(1) });
const runsSchema = z.array(runSchema);

/**
 * What the Bungie drift page shows. `waiting`: the next hourly check starts a run, or the one at
 * `retryAt` when the last run worked and Bungie has updated again since.
 */
export type ItemListState =
  | { state: 'current' | 'running' | 'bungie-unavailable' }
  | { state: 'waiting'; retryAt?: string }
  | { state: 'failed'; reason: string; runUrl: string; retryAt: string };

/**
 * Bungie's live version, or null while Bungie does not answer (maintenance). Some of its servers
 * also refuse a call without an API key until another caller has filled their cache, so ask three
 * times, as the generator itself does.
 */
async function liveVersion() {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch('https://www.bungie.net/Platform/Destiny2/Manifest/', {
        signal: AbortSignal.timeout(timeoutMs),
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
 * last 24 hours, whatever version they were for, so nothing is stored. The weekly icon check is
 * none of them: when it fails, no game update is missing.
 * `start`: 'due' follows the retry times, 'now' ignores them, false only reports.
 */
async function checkItemList(
  env: Env,
  start: 'due' | 'now' | false,
  revision?: string,
): Promise<ItemListState | { state: 'started' }> {
  const [live, built] = await Promise.all([
    liveVersion(),
    fetch(`${source(env, revision)}/coverage.json`, {
      signal: AbortSignal.timeout(timeoutMs),
    }).then(async (response) => coverageSchema.parse(await upstreamJson(response))),
  ]);
  if (!live) return { state: 'bungie-unavailable' };
  const isCurrent = live === built.manifestVersion;
  if (isCurrent && !(start === 'due' && isIconCheck(Date.now()))) return { state: 'current' };

  const generator = workflowClient(
    env,
    {
      name: 'generator',
      owner: env.GENERATOR_OWNER,
      repo: env.GENERATOR_REPO,
      file: 'v2-refresh.yml',
      ref: env.GENERATOR_BRANCH,
    },
    start ? 'write' : 'read',
    timeoutMs,
  );
  const running = async () => runsSchema.parse(await generator.runs('per_page=10')).some(isActive);
  // The hourly check asks this last: between two tries, its CPU goes to the Compendium import.
  if (start !== 'due' && (await running())) return { state: 'running' };
  const now = Date.now();

  if (start !== 'now' && !isCurrent) {
    const tries = runsSchema
      .parse(await generator.runs('event=workflow_dispatch&per_page=5'))
      .filter(({ created_at }) => now - Date.parse(created_at) < day)
      .filter(({ created_at }) => !isIconCheck(Date.parse(created_at)));
    const [last, , , fourth] = tries;
    if (last) {
      const due = Math.max(
        Date.parse(last.created_at) + retryHours[Math.min(tries.length, 3) - 1]! * hour - slackMs,
        fourth ? Date.parse(fourth.created_at) + day : 0,
      );
      if (!start || now < due) {
        // The first hourly check from then on.
        const retryAt = new Date(Math.ceil(Math.max(due, now) / hour) * hour).toISOString();
        if (last.conclusion === 'success') return { state: 'waiting', retryAt };
        return {
          state: 'failed',
          reason:
            last.status === 'completed'
              ? `run ended as "${last.conclusion}"`
              : 'run has not started',
          runUrl: last.html_url,
          retryAt,
        };
      }
    } else if (!start) return { state: 'waiting' };
  }
  if (start === 'due' && (await running())) return { state: 'running' };
  await generator.start();
  return { state: 'started' };
}

/**
 * The hourly check; true when it started a run. Its failures go to the Worker log; the drift page
 * runs into the same ones.
 */
export async function refreshItemList(env: Env): Promise<boolean> {
  try {
    const result = await checkItemList(env, 'due');
    if (result.state !== 'current') console.log('Item list check', result.state);
    return result.state === 'started';
  } catch (error) {
    console.error(
      'Item list check failed',
      error instanceof HttpError ? error.message : 'UnknownError',
    );
    return false;
  }
}

/** GET reports the state, and POST also starts a run when the item list is behind. */
export async function itemListRoute(
  request: Request,
  github: GitHub,
  user: Identity,
): Promise<Response> {
  requireAccess((await currentPermissions(github)).config, user, ['maintainer']);
  // Pinned: the branch address may serve the previous list for five minutes after a run.
  const revision = await github.generatorRevision();
  const result = await checkItemList(github.env, request.method === 'POST' && 'now', revision);
  const state = result.state === 'started' ? { state: 'running' } : result;
  return json({ ...state, checkedAt: new Date().toISOString() });
}
