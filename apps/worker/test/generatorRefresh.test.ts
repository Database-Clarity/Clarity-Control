import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index.js';
import { Fixture, makePrivateKey, sha } from './fixture.js';

const T0 = Date.parse('2026-12-20T14:00:05Z');
const hour = 3_600_000;
const published = T0 - 2 * hour;
let key: string;
let fixture: Fixture;
let live: string;
let built: string;
let runs: Record<string, unknown>[];
let dispatches: unknown[];
let tokens: unknown[];
let requests: string[];
/** Statuses Bungie answers with before it serves the manifest. */
let refusals: number[];
let dispatchStatus: number;
let tokenStatus: number;

const run = (
  created: number,
  conclusion: string | null = 'failure',
  event = 'workflow_dispatch',
) => ({
  id: 7,
  event,
  status: conclusion === null ? 'in_progress' : 'completed',
  conclusion,
  created_at: new Date(created).toISOString(),
  html_url: 'https://github.com/test-org/generator/actions/runs/7',
});

beforeAll(async () => {
  key = await makePrivateKey();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fixture = new Fixture(key);
  live = 'new';
  built = 'old';
  runs = [];
  dispatches = [];
  tokens = [];
  requests = [];
  refusals = [];
  dispatchStatus = 204;
  tokenStatus = 201;
  const original = fixture.fetch.bind(fixture);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      requests.push(url.href);
      if (url.hostname === 'www.bungie.net') {
        if (init?.method === 'HEAD')
          return new Response(null, {
            headers: { 'Last-Modified': new Date(published).toUTCString() },
          });
        const status = refusals.shift();
        return status
          ? Response.json({ ErrorStatus: 'ApiKeyMissingFromRequest' }, { status })
          : Response.json({
              Response: { version: live, jsonWorldContentPaths: { en: '/common/en.json' } },
            });
      }
      if (url.pathname.endsWith('/coverage.json')) return Response.json({ manifestVersion: built });
      if (url.pathname.endsWith('/access_tokens') && String(init?.body).includes('generator')) {
        tokens.push(JSON.parse(String(init?.body)));
        return Response.json({ token: 'app' }, { status: tokenStatus });
      }
      if (url.pathname.includes('/generator/actions/')) {
        if (!url.pathname.endsWith('/dispatches')) return Response.json({ workflow_runs: runs });
        dispatches.push(JSON.parse(String(init?.body)));
        // GitHub lists the new run at once.
        if (dispatchStatus === 204) runs.unshift(run(Date.now(), null));
        return new Response(null, { status: dispatchStatus });
      }
      return original(input, init);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** One hourly trigger. The purges have no database here, so they refuse. */
async function tick() {
  const pending: Promise<unknown>[] = [];
  worker.scheduled({ cron: '0 * * * *' }, fixture.env, { waitUntil: (p) => pending.push(p) });
  const results = await Promise.allSettled(pending);
  expect(results.at(-1)!.status).toBe('fulfilled');
}
const state = async (method = 'GET') =>
  (await fixture.request('/generator/refresh', method)).json();

it('makes two small reads and no GitHub call while the version is unchanged', async () => {
  built = 'new';
  await tick();
  expect(requests).toEqual([
    'https://www.bungie.net/Platform/Destiny2/Manifest/',
    'https://raw.githubusercontent.com/test-org/generator/v2/templates/v2/coverage.json',
  ]);
});

it('starts the generator for a new version with an Actions-only token', async () => {
  // A push to the generator is not one of our tries.
  runs = [run(T0 - hour, 'failure', 'push')];
  await tick();
  expect(dispatches).toEqual([{ ref: 'v2' }]);
  expect(tokens).toEqual([{ repositories: ['generator'], permissions: { actions: 'write' } }]);
});

it.each(['queued', 'in_progress'])(
  'leaves a %s run alone, also on a second trigger',
  async (status) => {
    runs = [{ ...run(T0 - 10_000, null, 'push'), status }];
    await tick();
    await tick();
    expect(dispatches).toEqual([]);
    expect(await state('POST')).toMatchObject({ state: 'running' });
    expect(dispatches).toEqual([]);
  },
);

it.each(['failure', 'success'])(
  'tries four times over ten hours when every run ends in %s without the new version, then stops',
  async (conclusion) => {
    const started: number[] = [];
    for (let n = 0; n < 30; n++) {
      vi.setSystemTime(T0 + n * hour + (n % 2) * 20_000);
      await tick();
      if (runs[0]!.status !== 'completed') {
        started.push(n);
        runs[0] = { ...runs[0], status: 'completed', conclusion };
      }
    }
    expect(started).toEqual([0, 1, 4, 10]);
    expect(await state()).toMatchObject({
      state: 'failed',
      reason:
        conclusion === 'success'
          ? 'the last run finished without the new version'
          : 'the last run ended as "failure"',
      runUrl: 'https://github.com/test-org/generator/actions/runs/7',
    });
    // A maintainer can still start one.
    expect(await state('POST')).toMatchObject({ state: 'running' });
    expect(dispatches).toHaveLength(5);
  },
);

it('gives a newer version its own tries', async () => {
  runs = [1, 2, 3, 4].map((n) => run(published - n * hour));
  expect(await state()).toMatchObject({ state: 'waiting', reason: null });
  await tick();
  expect(dispatches).toHaveLength(1);
});

it('asks Bungie again when a server refuses, and treats no answer as maintenance', async () => {
  refusals = [500, 500];
  await tick();
  expect(dispatches).toHaveLength(1);
  runs = [];
  refusals = [503, 503, 503];
  await tick();
  expect(dispatches).toHaveLength(1);
  refusals = [503, 503, 503];
  expect(await state()).toMatchObject({ state: 'bungie-unavailable' });
  expect(console.error).not.toHaveBeenCalled();
});

it('shows a missing App permission on the page and in the log', async () => {
  tokenStatus = 422;
  await tick();
  expect(console.error).toHaveBeenCalledWith(
    'Item list check failed',
    'the GitHub App cannot reach the generator repository (GitHub App authentication failed (422))',
  );
  const response = await fixture.request('/generator/refresh');
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({
    error:
      'the GitHub App cannot reach the generator repository (GitHub App authentication failed (422))',
  });
  tokenStatus = 201;
  dispatchStatus = 422;
  expect((await fixture.request('/generator/refresh', 'POST')).status).toBe(502);
});

it('reads the list at the generator head for maintainers, and refuses everyone else', async () => {
  built = 'new';
  expect(await state('POST')).toEqual({ state: 'current', checkedAt: new Date(T0).toISOString() });
  expect(requests).toContain(
    `https://raw.githubusercontent.com/test-org/generator/${sha(900)}/templates/v2/coverage.json`,
  );
  expect(dispatches).toEqual([]);
  for (const id of [2, 3, 4, 99])
    for (const method of ['GET', 'POST'])
      expect((await fixture.request('/generator/refresh', method, undefined, id)).status).toBe(403);
});
