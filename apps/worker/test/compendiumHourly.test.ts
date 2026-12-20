import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index.js';
import { Fixture, makePrivateKey } from './fixture.js';

const T0 = Date.parse('2026-12-20T14:00:05Z');
const minute = 60_000;
const hour = 60 * minute;
let key: string;
let fixture: Fixture;
let runs: Record<string, unknown>[];
/** Starts and token requests, by repository. */
let starts: string[];
let tokens: Record<string, unknown>[];
let listStatus: number;
let built: string;
let bungieDown: boolean;
/** Part of the address that never answers. */
let hanging: string | null;

const run = (ended: number | null, conclusion = 'success', event = 'schedule') => ({
  id: 7,
  event,
  status: ended === null ? 'in_progress' : 'completed',
  conclusion: ended === null ? null : conclusion,
  created_at: new Date((ended ?? Date.now()) - 90_000).toISOString(),
  updated_at: new Date(ended ?? Date.now()).toISOString(),
  html_url: 'https://github.com/test-org/Compendium-data/actions/runs/7',
});

beforeAll(async () => {
  key = await makePrivateKey();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fixture = new Fixture(key);
  runs = [];
  starts = [];
  tokens = [];
  listStatus = 200;
  built = 'live';
  bungieDown = false;
  hanging = null;
  const original = fixture.fetch.bind(fixture);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (hanging && `${url.pathname} ${String(init?.body)}`.includes(hanging))
        return new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)),
        );
      if (url.hostname === 'www.bungie.net')
        return bungieDown
          ? new Response('maintenance', { status: 503 })
          : Response.json({ Response: { version: 'live' } });
      if (url.pathname.endsWith('/coverage.json')) return Response.json({ manifestVersion: built });
      if (url.pathname.endsWith('/access_tokens')) {
        tokens.push(JSON.parse(String(init?.body)));
        const expires_at = new Date(Date.now() + hour).toISOString();
        return Response.json({ token: 'app', expires_at }, { status: 201 });
      }
      const repository = /\/repos\/test-org\/([^/]+)\/actions\//.exec(url.pathname)?.[1];
      if (!repository) return original(input, init);
      if (url.pathname.endsWith('/dispatches')) {
        starts.push(`${repository} ${String(init?.body)}`);
        return new Response(null, { status: 204 });
      }
      return Response.json(
        { workflow_runs: repository === 'Compendium-data' ? runs : [] },
        { status: repository === 'Compendium-data' ? listStatus : 200 },
      );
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
const started = 'Compendium-data {"ref":"main"}';

it('starts the import with an Actions token for that repository only', async () => {
  runs = [run(T0 - 9 * hour)];
  await tick();
  expect(starts).toEqual([started]);
  expect(tokens).toEqual([
    { repositories: ['Compendium-data'], permissions: { actions: 'write' } },
  ]);
});

it.each([
  ['a run is active', () => [run(null)], 0],
  ['a run waits for a machine', () => [{ ...run(null), status: 'queued' }], 0],
  ['GitHub itself ran it 43 minutes ago', () => [run(T0 - 43 * minute)], 0],
  [
    'a person ran it 49 minutes ago',
    () => [run(T0 - 49 * minute, 'success', 'workflow_dispatch')],
    0,
  ],
  [
    'an older run was started again',
    () => [
      run(T0 - 3 * hour),
      { ...run(T0 - 5 * hour), updated_at: new Date(T0 - 5 * minute).toISOString() },
    ],
    0,
  ],
  ['the last run ended 51 minutes ago', () => [run(T0 - 51 * minute)], 1],
  [
    'a waiting run never got a machine',
    () => [
      { ...run(null), status: 'queued', created_at: new Date(T0 - 11 * minute).toISOString() },
    ],
    1,
  ],
] as const)('when %s, it makes the right number of starts', async (_, listed, count) => {
  runs = listed();
  await tick();
  expect(starts).toHaveLength(count);
});

it('tries a failed import again at the next hour, not more often', async () => {
  runs = [run(T0 - 58 * minute, 'failure', 'workflow_dispatch')];
  await tick();
  expect(starts).toEqual([started]);
  runs = [run(T0 + 90_000, 'failure', 'workflow_dispatch'), ...runs];
  vi.setSystemTime(T0 + 30 * minute);
  await tick();
  expect(starts).toHaveLength(1);
  vi.setSystemTime(T0 + hour);
  await tick();
  expect(starts).toHaveLength(2);
});

it('leaves the one start of an hour to the item list, and follows an hour later', async () => {
  built = 'old';
  await tick();
  expect(starts).toEqual(['generator {"ref":"v2"}']);
  built = 'live';
  vi.setSystemTime(T0 + hour);
  await tick();
  expect(starts[1]).toBe(started);
});

it('starts the import although the item list check cannot run', async () => {
  bungieDown = true;
  await tick();
  expect(starts).toEqual([started]);
});

it('logs a refused start, and leaves the rest of the hour alone', async () => {
  listStatus = 404;
  await tick();
  expect(starts).toEqual([]);
  expect(console.error).toHaveBeenCalledWith(
    'Compendium import not started',
    expect.stringContaining('GitHub refused the runs of the Compendium import (404)'),
  );
});

it('does nothing on the minute trigger', async () => {
  const pending: Promise<unknown>[] = [];
  worker.scheduled({ cron: '* * * * *' }, fixture.env, { waitUntil: (p) => pending.push(p) });
  await Promise.allSettled(pending);
  expect(starts).toEqual([]);
  expect(tokens.some((token) => String(token.repositories).includes('Compendium-data'))).toBe(
    false,
  );
});

it.each([
  ['the list file', '/coverage.json'],
  ['its token', '["generator"]'],
  ['its runs', '/generator/actions/workflows/v2-refresh.yml/runs'],
  ['its start', '/generator/actions/workflows/v2-refresh.yml/dispatches'],
])('starts the import although %s of the item list never answers', async (_, address) => {
  built = 'old';
  hanging = address;
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const limits = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(20));
  await tick();
  expect(starts).toEqual([started]);
  expect(limits.mock.calls.every(([ms]) => ms === 10_000)).toBe(true);
});
