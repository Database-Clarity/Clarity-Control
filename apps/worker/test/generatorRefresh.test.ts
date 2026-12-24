import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index.js';
import { Fixture, makePrivateKey, sha } from './fixture.js';

const T0 = Date.parse('2026-12-20T14:00:05Z');
const hour = 3_600_000;
let key: string;
let fixture: Fixture;
let live: string;
let built: string;
let runs: ReturnType<typeof run>[];
let dispatches: unknown[];
let tokens: unknown[];
/** Tokens for the data repository. */
let dataTokens: number;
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
  dataTokens = 0;
  requests = [];
  refusals = [];
  dispatchStatus = 204;
  tokenStatus = 201;
  const original = fixture.fetch.bind(fixture);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      // The Compendium import follows in the same hour; compendiumHourly.test.ts covers it.
      if (url.pathname.includes('/Compendium-data/')) {
        if (url.pathname.endsWith('/dispatches')) return new Response(null, { status: 204 });
        return Response.json({ workflow_runs: [] });
      }
      if (url.pathname.endsWith('/access_tokens') && String(init?.body).includes('Compendium-data'))
        return Response.json(
          { token: 'app', expires_at: new Date(Date.now() + hour).toISOString() },
          { status: 201 },
        );
      requests.push(url.href);
      if (url.hostname === 'www.bungie.net') {
        const status = refusals.shift();
        return status
          ? Response.json({ ErrorStatus: 'ApiKeyMissingFromRequest' }, { status })
          : Response.json({ Response: { version: live } });
      }
      if (url.pathname.endsWith('/coverage.json')) return Response.json({ manifestVersion: built });
      if (url.pathname.endsWith('/access_tokens') && String(init?.body).includes('generator')) {
        tokens.push(JSON.parse(String(init?.body)));
        return Response.json(
          { token: 'app', expires_at: new Date(Date.now() + hour).toISOString() },
          { status: tokenStatus },
        );
      }
      if (url.pathname.includes('/generator/actions/')) {
        if (!url.pathname.endsWith('/dispatches')) {
          const event = url.searchParams.get('event');
          const listed = runs
            .filter((item) => !event || item.event === event)
            .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
            .slice(0, Number(url.searchParams.get('per_page')));
          return Response.json({ workflow_runs: listed });
        }
        dispatches.push(JSON.parse(String(init?.body)));
        // GitHub lists the new run at once.
        if (dispatchStatus === 204) runs.unshift(run(Date.now(), null));
        return new Response(null, { status: dispatchStatus });
      }
      const answer = await original(input, init);
      if (!url.pathname.endsWith('/access_tokens')) return answer;
      dataTokens++;
      const expires_at = new Date(Date.now() + hour).toISOString();
      return Response.json({ ...(await answer.json()), expires_at });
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

it('starts the generator once a week for an unchanged version, and the page stays current', async () => {
  built = 'new';
  const started: string[] = [];
  for (let n = 0; n < 14 * 24; n++) {
    vi.setSystemTime(T0 + n * hour);
    const [before, asked] = [dispatches.length, requests.length];
    await tick();
    if (dispatches.length === before) {
      expect(requests.length - asked).toBe(2);
      continue;
    }
    started.push(new Date().toISOString());
    expect(await state()).toMatchObject({ state: 'current' });
    runs[0] = { ...runs[0]!, status: 'completed', conclusion: 'failure' };
    expect(await state()).toMatchObject({ state: 'current' });
    expect(await state('POST')).toMatchObject({ state: 'current' });
  }
  expect(started).toEqual(['2026-12-23T04:00:05.000Z', '2026-12-30T04:00:05.000Z']);
});

it('leaves the weekly run out while another is active, or Bungie does not answer', async () => {
  built = 'new';
  const wednesday = Date.parse('2026-12-23T04:00:05Z');
  vi.setSystemTime(wednesday);
  runs = [run(wednesday - 60_000, null, 'push')];
  await tick();
  runs = [];
  refusals = [503, 503, 503];
  await tick();
  expect(dispatches).toEqual([]);
});

it('does not take a failed weekly run for a try at a new version', async () => {
  const weekly = Date.parse('2026-12-23T04:00:09Z');
  runs = [run(weekly)];
  vi.setSystemTime(weekly + 10 * 60_000);
  expect(await state()).toEqual({ state: 'waiting', checkedAt: new Date().toISOString() });
  // Nor does it hide the oldest of four real ones.
  runs = [run(weekly), ...[2, 5, 8, 9].map((hours) => run(weekly - hours * hour))];
  vi.setSystemTime(weekly + 5 * hour);
  await tick();
  expect(dispatches).toEqual([]);
  expect(await state()).toMatchObject({ state: 'failed', retryAt: '2026-12-23T20:00:00.000Z' });
});

it('starts the generator for a new version with an Actions-only token', async () => {
  // A push to the generator is not one of our tries.
  runs = [run(T0 - hour, 'failure', 'push')];
  await tick();
  expect(dispatches).toEqual([{ ref: 'v2' }]);
  expect(tokens).toEqual([{ repositories: ['generator'], permissions: { actions: 'write' } }]);
});

it.each([
  ['queued', 9 / 60],
  ['pending', 9 / 60],
  ['in_progress', 3],
])('leaves a %s run alone, also behind a newer finished one', async (status, hours) => {
  runs = [run(T0 - 5000, 'cancelled', 'push'), { ...run(T0 - hours * hour, null, 'push'), status }];
  await tick();
  expect(await state('POST')).toMatchObject({ state: 'running' });
  expect(dispatches).toEqual([]);
});

it('does not let a run queued for 30 hours hold back a start', async () => {
  runs = [{ ...run(T0 - 30 * hour, null), status: 'queued' }];
  expect(await state()).toMatchObject({ state: 'waiting' });
  await tick();
  expect(dispatches).toHaveLength(1);
});

it.each([
  ['failing runs', 'failure', () => 'new'],
  ['successful runs without the new version', 'success', () => 'new'],
  ['a live version that changes every hour', 'failure', (n: number) => `new ${n}`],
])('starts at most four runs in any 24 hours: %s', async (_, conclusion, version) => {
  const started: number[] = [];
  for (let n = 0; n < 72; n++) {
    vi.setSystemTime(T0 + n * hour + (n % 2) * 20_000);
    live = version(n);
    const before = dispatches.length;
    await tick();
    if (dispatches.length > before) {
      started.push(n);
      runs[0] = { ...runs[0]!, status: 'completed', conclusion };
    }
    // The page shows it all the time, and the next try it names is the one that happens.
    const shown = await state();
    expect(shown).toMatchObject(
      conclusion === 'success'
        ? { state: 'waiting' }
        : {
            state: 'failed',
            reason: 'run ended as "failure"',
            runUrl: 'https://github.com/test-org/generator/actions/runs/7',
          },
    );
    expect(Date.parse(shown.retryAt)).toBeGreaterThan(Date.now());
  }
  expect(started.slice(0, 4)).toEqual([0, 1, 4, 10]);
  expect(started.length).toBeGreaterThan(8);
  for (const at of started)
    expect(started.filter((n) => n > at - 24 && n <= at).length).toBeLessThanOrEqual(4);
});

it('still counts four tries behind ten newer pushes, and a maintainer can start one', async () => {
  const tries = [9, 8, 5, 2].map((hours) => run(T0 - hours * hour));
  const pushes = Array.from({ length: 10 }, (_, n) =>
    run(T0 - (n + 1) * 60_000, 'success', 'push'),
  );
  runs = [...tries, ...pushes];
  await tick();
  expect(dispatches).toEqual([]);
  // The first hourly check after the oldest try is a day old.
  expect(await state()).toMatchObject({ state: 'failed', retryAt: '2026-12-21T06:00:00.000Z' });
  expect(await state('POST')).toMatchObject({ state: 'running' });
  expect(dispatches).toHaveLength(1);
});

it('waits for the next check when Bungie updates again after a run that worked', async () => {
  runs = [run(T0 - 2 * hour, 'success'), run(T0 - 3 * hour, 'success')];
  expect(await state()).toEqual({
    state: 'waiting',
    retryAt: '2026-12-20T15:00:00.000Z',
    checkedAt: new Date(T0).toISOString(),
  });
});

it('says that a run stuck in the queue has not started', async () => {
  runs = [{ ...run(T0 - 2 * hour, null), status: 'queued' }];
  expect(await state()).toMatchObject({ state: 'failed', reason: 'run has not started' });
});

it('starts at once when Bungie rolls back to a version from days ago', async () => {
  runs = [1, 2, 3, 4].map((n) => run(T0 - 24 * hour - n * hour));
  [live, built] = ['old', 'new'];
  await tick();
  expect(dispatches).toHaveLength(1);
});

it('waits the full hour after a try that failed between two checks', async () => {
  runs = [run(T0 - 31 * 60_000)];
  await tick();
  expect(dispatches).toEqual([]);
  expect(await state()).toMatchObject({ retryAt: '2026-12-20T15:00:00.000Z' });
  vi.setSystemTime(T0 + hour);
  await tick();
  expect(dispatches).toHaveLength(1);
});

it('checks only after both purges have settled, also when one fails', async () => {
  let finish!: () => void;
  const purge = new Promise<void>((resolve) => (finish = resolve));
  const statement = { bind: () => statement, run: () => purge };
  fixture.env.SETTINGS_DB = { prepare: () => statement } as never;
  const pending: Promise<unknown>[] = [];
  worker.scheduled({ cron: '0 * * * *' }, fixture.env, { waitUntil: (p) => pending.push(p) });
  await expect(pending[0]).rejects.toThrow('Reports are unavailable');
  expect(requests).toEqual([]);
  finish();
  await Promise.allSettled(pending);
  expect(dispatches).toHaveLength(1);
});

it('keeps its own read token and the data token over many page loads', async () => {
  runs = [run(T0 - 1000)];
  for (let n = 0; n < 6; n++) await state();
  expect(tokens).toEqual([{ repositories: ['generator'], permissions: { actions: 'read' } }]);
  // Contents for the team's permissions; a fresh one each time would mean the cache was lost.
  expect(dataTokens).toBe(1);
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
    'GitHub App authentication failed (422)',
  );
  const response = await fixture.request('/generator/refresh');
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({
    error: 'GitHub App authentication failed (422)',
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
