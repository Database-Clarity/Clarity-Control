// @vitest-environment jsdom
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => ({ token: 't' }));
vi.mock('../../services/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/session')>()),
  sessionToken: () => session.token,
}));
vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  apiRequest: api,
  apiUrl: 'https://api.invalid',
}));
import type { Marks } from '@clarity/core/marks';
import { marksPage } from '../../../test/marksWire';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import { useMarksStore } from '../marks/store';
import { useSharedDecisions, useSharedDecisionSnapshot, useSharedSaves } from './sharedDecisions';

const at = '2026-11-23T10:00:00Z';
const reply = (compendium?: Marks['compendium']): Marks => ({
  types: [],
  entries: {},
  ...(compendium ? { compendium } : {}),
});
/** The Worker's answer to a change, or to a read when nothing is stored. */
const answer = (init?: RequestInit) =>
  Response.json(init?.method === 'PUT' ? { by: 1, at } : marksPage(reply()));
const changes = () =>
  api.mock.calls.flatMap(([, init]) =>
    init?.method === 'PUT' ? [JSON.parse(init.body as string).change] : [],
  );
const accept = (compendium: Marks['compendium']) =>
  useMarksStore.setState({ marks: reply(compendium), writable: true });
// Retries wait 400 ms each.
const settled = async () => {
  for (let i = 0; i < 40; i++) {
    const { pending, error } = useSharedSaves.getState();
    if (!pending.size || error) return;
    await vi.advanceTimersByTimeAsync(500);
  }
  const { pending, error } = useSharedSaves.getState();
  if (pending.size && !error) throw new Error('still saving');
};
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  api.mockReset();
  api.mockImplementation(async (_path: string, init?: RequestInit) => answer(init));
  session.token = 't';
  useAuthStore.setState({ user: { id: 1, login: 'm', role: 'maintainer' }, token: 't' });
  useSharedSaves.setState({ pending: new Map(), error: null });
  useDataStore.setState({ data: { aliases: {} } as never });
  useMarksStore.setState({ marks: reply(), writable: true, saving: false });
});
afterEach(() => {
  useDataStore.setState({ data: null });
  vi.useRealTimers();
});

function readHook<T>(useValue: () => T) {
  let value!: T;
  const root = createRoot(document.createElement('div'));
  act(() =>
    root.render(
      createElement(() => {
        value = useValue();
        return null;
      }),
    ),
  );
  act(() => root.unmount());
  return value;
}

const shown = () => readHook(useSharedDecisions);
const snapshot = () => readHook(useSharedDecisionSnapshot);

it('holds retained approvals through unknown marks and unacknowledged clears', () => {
  const decline = { kind: 'not-needed' as const, at, by: 1 };
  useMarksStore.setState({ ready: false, error: null });
  expect(snapshot()).toBeUndefined();
  useMarksStore.setState({ ready: true, error: 'Marks unavailable' });
  expect(snapshot()).toBeUndefined();
  useMarksStore.getState().accept(reply());
  expect(snapshot()?.size).toBe(0);
  useMarksStore.getState().accept(reply({ 7: decline }));
  useSharedSaves.setState({ owner: 1, pending: new Map([[7, null]]) });
  expect(shown().has(7)).toBe(false);
  expect(snapshot()?.get(7)).toEqual(decline);
  useMarksStore.getState().accept(reply());
  expect(snapshot()?.size).toBe(0);
});

it('shows decisions at once and writes those made meanwhile in one later request', async () => {
  let release!: () => void;
  api.mockImplementationOnce(async (_path: string, init?: RequestInit) => {
    await new Promise<void>((done) => (release = done));
    return answer(init);
  });
  const { set } = useSharedSaves.getState();
  set([1], 'not-needed');
  expect(shown().get(1)).toEqual({ kind: 'not-needed' });
  await flush();
  expect(api).toHaveBeenCalledTimes(1);
  set([2], 'no-match');
  set([3], 'no-match');
  set([1], null);
  // Until the server has them, leaving the page asks first.
  const leave = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(leave()).toBe(true);
  release();
  await settled();
  expect(leave()).toBe(false);
  expect(changes()).toEqual([
    { action: 'compendium-set', kind: 'not-needed', hashes: [1] },
    { action: 'compendium-clear', hashes: [1] },
    { action: 'compendium-set', kind: 'no-match', hashes: [2, 3] },
  ]);
  expect(shown()).toEqual(
    new Map([2, 3].map((hash) => [hash, { kind: 'no-match', by: 1, at }] as const)),
  );
});

it('splits large sets and loses none of them when a batch fails', { timeout: 20_000 }, async () => {
  const hashes = Array.from({ length: 450 }, (_, index) => index + 10);
  let puts = 0;
  api.mockImplementation(async (_path: string, init?: RequestInit) => {
    if (init?.method === 'PUT' && ++puts > 1 && puts < 5)
      return Response.json({ error: 'GitHub is down' }, { status: 502 });
    return answer(init);
  });
  useSharedSaves.getState().set(hashes, 'not-needed');
  await settled();
  expect(useSharedSaves.getState().error).toContain('GitHub is down');
  expect(useSharedSaves.getState().pending.size).toBe(250);
  expect(shown().size).toBe(250);
  useSharedSaves.getState().retry();
  await settled();
  expect(useSharedSaves.getState().pending.size).toBe(0);
  const saved = changes().flatMap((change) => change.hashes as number[]);
  expect(new Set(saved)).toEqual(new Set(hashes));
  expect(Math.max(...changes().map((change) => change.hashes.length))).toBe(200);
});

it(
  'reloads the marks and writes again after a lost race; discarding gives the decision up',
  { timeout: 20_000 },
  async () => {
    api.mockImplementationOnce(async () =>
      Response.json({ error: 'Marks changed' }, { status: 409 }),
    );
    useSharedSaves.getState().set([7], 'no-match');
    await settled();
    expect(useSharedSaves.getState().error).toBeNull();
    expect(api.mock.calls.map(([path, init]) => `${init?.method ?? 'GET'} ${path}`)).toEqual([
      'PUT /marks',
      'GET /marks',
      'PUT /marks',
    ]);
    api.mockImplementation(async () => Response.json({ error: 'No' }, { status: 403 }));
    useSharedSaves.getState().set([8], 'no-match');
    await settled();
    expect(useSharedSaves.getState().error).not.toBeNull();
    useSharedSaves.getState().discard();
    expect(shown().has(8)).toBe(false);
  },
);

it(
  'keeps one account’s decisions from another, and hands them back on its return',
  { timeout: 20_000 },
  async () => {
    let release!: () => void;
    api.mockImplementationOnce(async () => {
      await new Promise<void>((done) => (release = done));
      return Response.json({ error: 'offline' }, { status: 502 });
    });
    useSharedSaves.getState().set([1], 'not-needed');
    await flush();
    expect(api).toHaveBeenCalledTimes(1);
    const one = useAuthStore.getState().user;
    session.token = 'u';
    useAuthStore.setState({ user: { id: 2, login: 'other', role: 'maintainer' }, token: 'u' });
    expect(shown().size).toBe(0);
    useSharedSaves.getState().retry();
    release();
    await flush();
    expect(useMarksStore.getState().saving).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    expect(changes()).toHaveLength(1);
    session.token = 't';
    useAuthStore.setState({ user: one, token: 't' });
    expect(shown().get(1)).toEqual({ kind: 'not-needed' });
    // It was never sent: the notice says so and offers Retry.
    expect(useSharedSaves.getState().error).toContain('sign-in changed');
    // A decision of the other account replaces them, and is written even while the first's is out.
    api.mockImplementationOnce(async (_path: string, init?: RequestInit) => {
      await new Promise<void>((done) => (release = done));
      return answer(init);
    });
    useMarksStore.setState({ writable: true });
    useSharedSaves.getState().retry();
    await flush();
    expect(changes()).toHaveLength(2);
    session.token = 'u';
    useAuthStore.setState({ user: { id: 2, login: 'other', role: 'maintainer' }, token: 'u' });
    useSharedSaves.getState().set([2], 'no-match');
    release();
    await settled();
    expect(changes().at(-1)).toEqual({ action: 'compendium-set', kind: 'no-match', hashes: [2] });
    expect(shown()).toEqual(new Map([[2, { kind: 'no-match', by: 1, at }]]));
  },
);

it('never retries a decision undone while its request failed', { timeout: 20_000 }, async () => {
  let release!: () => void;
  api.mockImplementationOnce(async () => {
    await new Promise<void>((done) => (release = done));
    return Response.json({ error: 'offline' }, { status: 502 });
  });
  useSharedSaves.getState().set([1], 'not-needed');
  await flush();
  expect(api).toHaveBeenCalledTimes(1);
  useSharedSaves.getState().set([1], null);
  release();
  await settled();
  // Nothing is stored, so there is nothing to clear.
  expect(changes()).toHaveLength(1);
  expect(useSharedSaves.getState().pending.size).toBe(0);
});

it(
  'clears what is stored after a lost race, not what was stored before it',
  { timeout: 20_000 },
  async () => {
    useDataStore.setState({ data: { aliases: { 11: { to: 10, kind: 'name' } } } as never });
    accept({ 10: { kind: 'no-match', by: 1, at } });
    api.mockImplementationOnce(async () =>
      Response.json({ error: 'Marks changed' }, { status: 409 }),
    );
    const reload = useMarksStore.getState().reload;
    useMarksStore.setState({
      reload: async () => accept({ 11: { kind: 'not-needed', by: 2, at } }),
    });
    useSharedSaves.getState().set([10], null);
    await settled();
    useMarksStore.setState({ reload });
    expect(changes()).toEqual([
      { action: 'compendium-clear', hashes: [10] },
      { action: 'compendium-clear', hashes: [11] },
    ]);
  },
);

it(
  'waits for another save of the marks, and says when they cannot be loaded',
  { timeout: 20_000 },
  async () => {
    useMarksStore.setState({ saving: true, writable: false });
    useSharedSaves.getState().set([1], 'no-match');
    await vi.advanceTimersByTimeAsync(1500);
    expect(api).not.toHaveBeenCalled();
    useMarksStore.setState({ saving: false, writable: true });
    await settled();
    expect(changes()).toHaveLength(1);
    useMarksStore.setState({ writable: false });
    api.mockImplementation(async () => Response.json({ marks: {} }));
    useSharedSaves.getState().set([2], 'no-match');
    await settled();
    expect(useSharedSaves.getState().error).toContain('The marks could not be loaded.');
  },
);

it(
  'sends nothing once the stored session belongs to another account',
  { timeout: 20_000 },
  async () => {
    api.mockImplementationOnce(async () => {
      // Another tab signed in as someone else; this tab has not noticed yet.
      session.token = 'u';
      return Response.json({ error: 'offline' }, { status: 502 });
    });
    useSharedSaves.getState().set([1], 'not-needed');
    await settled();
    expect(changes()).toHaveLength(1);
    expect(useSharedSaves.getState().error).toContain('sign-in changed');
    useSharedSaves.getState().retry();
    await settled();
    expect(changes()).toHaveLength(1);
    session.token = 't';
    useSharedSaves.getState().retry();
    await settled();
    expect(changes()).toHaveLength(2);
    expect(useSharedSaves.getState().pending.size).toBe(0);
  },
);

it('shows a grouped entry’s decision on its main entry, and clearing removes the stored one', async () => {
  useDataStore.setState({ data: { aliases: { 11: { to: 10, kind: 'name' } } } as never });
  accept({ 11: { kind: 'no-match', by: 1, at }, 12: { kind: 'not-needed', by: 1, at } });
  expect([...shown().keys()]).toEqual([10, 12]);
  // The main entry's own decision outranks the grouped one.
  accept({ 11: { kind: 'no-match', by: 1, at }, 10: { kind: 'not-needed', by: 1, at } });
  expect(shown().get(10)!.kind).toBe('not-needed');
  useSharedSaves.getState().set([10], null);
  expect(shown().has(10)).toBe(false);
  await settled();
  expect(changes()).toEqual([{ action: 'compendium-clear', hashes: [10, 11] }]);
});
