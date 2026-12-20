import { z } from 'zod';
import { source } from './catalog.js';
import { runSchema } from './compendium.js';
import { GitHub } from './github.js';
import { HttpError, json, upstreamJson } from './http.js';
import { permissions, requireAccess } from './permissions.js';
import type { Env, Identity } from './types.js';

const bungie = 'https://www.bungie.net';
const workflow = '/actions/workflows/v2-refresh.yml';
const hour = 3_600_000;
/** Hours after the previous try before each of the three retries; then only a maintainer starts one. */
const retryHours = [1, 3, 6];

const manifestSchema = z.object({
  Response: z.object({
    version: z.string().min(1),
    jsonWorldContentPaths: z.object({ en: z.string().startsWith('/common/') }),
  }),
});
const coverageSchema = z.object({ manifestVersion: z.string().min(1) });
const refreshRunsSchema = z.object({
  workflow_runs: z.array(runSchema.extend({ event: z.string() })),
});

/** What the Bungie drift page shows. `waiting`: a new version is out, and the hourly check starts the next try. */
export type ItemListState =
  | { state: 'current' | 'running' | 'bungie-unavailable' }
  | { state: 'waiting' | 'failed'; reason: string | null; runUrl: string | null };

/**
 * Bungie's live version, or null while Bungie does not answer (maintenance). Some of its servers
 * also refuse a call without an API key until another caller has filled their cache, so ask three
 * times, as the generator itself does.
 */
async function liveManifest() {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(`${bungie}/Platform/Destiny2/Manifest/`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return manifestSchema.parse(await response.json()).Response;
      await response.body?.cancel();
    } catch {
      // No connection, or a maintenance page instead of JSON.
    }
  }
  return null;
}

/** When Bungie published this version: its files are written once and keep their date. */
async function publishedAt(path: string): Promise<number> {
  const response = await fetch(`${bungie}${path}`, {
    method: 'HEAD',
    signal: AbortSignal.timeout(10_000),
  });
  const time = Date.parse(response.headers.get('Last-Modified') ?? '');
  if (!response.ok || Number.isNaN(time))
    throw new HttpError(502, 'Bungie did not say when it published this version');
  return time;
}

/**
 * Compares Bungie's live version with the one the item list was built from, and starts the
 * generator when they differ and no run is active. The tries already made are read from GitHub's own
 * runs since Bungie published the version, so nothing is stored and a newer version starts afresh.
 * `start`: 'due' follows the retry times, 'now' ignores them, false only reports.
 */
async function checkItemList(
  env: Env,
  start: 'due' | 'now' | false,
  revision?: string,
): Promise<ItemListState> {
  const [live, built] = await Promise.all([
    liveManifest(),
    fetch(`${source(env, revision)}/coverage.json`).then(async (response) =>
      coverageSchema.parse(await upstreamJson(response)),
    ),
  ]);
  if (!live) return { state: 'bungie-unavailable' };
  if (live.version === built.manifestVersion) return { state: 'current' };

  const actions = new GitHub(
    { ...env, GITHUB_OWNER: env.GENERATOR_OWNER, GITHUB_REPO: env.GENERATOR_REPO },
    { actions: 'write' },
  );
  const ref = env.GENERATOR_BRANCH;
  const response = await actions
    .request(`${workflow}/runs?branch=${encodeURIComponent(ref)}&per_page=10`)
    .catch((error: unknown) => {
      if (!(error instanceof HttpError)) throw error;
      throw new HttpError(
        error.status,
        `the GitHub App cannot reach the generator repository (${error.message})`,
      );
    });
  if (!response.ok)
    throw new HttpError(502, `GitHub refused the generator's runs (${response.status})`);
  const runs = refreshRunsSchema.parse(await response.json()).workflow_runs;
  if (runs[0] && runs[0].status !== 'completed') return { state: 'running' };

  const published = await publishedAt(live.jsonWorldContentPaths.en);
  const tries = runs.filter(
    (run) => run.event === 'workflow_dispatch' && Date.parse(run.created_at) >= published,
  );
  const last = tries[0];
  const wait = last ? retryHours[tries.length - 1] : 0;
  // Rounded: the hourly trigger and the run's start each vary by some seconds.
  const due =
    wait !== undefined &&
    (!last || Math.round((Date.now() - Date.parse(last.created_at)) / hour) >= wait);
  if (start === 'now' || (start === 'due' && due)) {
    const dispatch = await actions.request(`${workflow}/dispatches`, 'POST', { ref });
    if (!dispatch.ok)
      throw new HttpError(502, `GitHub did not start the generator (${dispatch.status})`);
    return { state: 'running' };
  }
  return {
    state: wait === undefined ? 'failed' : 'waiting',
    reason: !last
      ? null
      : last.conclusion === 'success'
        ? 'the last run finished without the new version'
        : `the last run ended as "${last.conclusion ?? 'unknown'}"`,
    runUrl: last?.html_url ?? null,
  };
}

/** The hourly check. Its failures go to the Worker log; the drift page runs into the same ones. */
export async function refreshItemList(env: Env): Promise<void> {
  try {
    const { state } = await checkItemList(env, 'due');
    if (state !== 'current') console.log('Item list check', state);
  } catch (error) {
    console.error('Item list check failed', error instanceof Error ? error.message : 'unknown');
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
