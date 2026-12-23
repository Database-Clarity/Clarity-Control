// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  applyRejectedDrafts,
  type RejectedDrafts,
  type RejectedDraftsChange,
} from '../../../../../packages/core/src/worklists';
import { useAuthStore } from '../../stores/auth';
import {
  rejectDraftUpdate,
  rejectedDrafts,
  restoreDraftUpdate,
  syncRejectedDrafts,
} from './rejectedDrafts';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../services/apiAuth', () => ({ apiRequest: api }));

const day = (n: number) => `2026-12-${n}T10:00:00.000Z`;
const token = `${btoa(JSON.stringify({ exp: 4102444800 }))}.test`;
/** The Worker's lists, by account. */
let accounts: Record<string, RejectedDrafts>;
let storage: Map<string, string>;
const device = () => new Map<string, string>();
/** The browser in use: each has its own storage. */
const use = (next: Map<string, string>) => void (storage = next);
const signIn = (id: number | null, role: string | null = 'editor') =>
  useAuthStore.setState({
    user: id === null ? null : ({ id, login: 'one', role } as never),
    token: id === null ? null : token,
    loading: false,
  });
const server = async (path: string, init: RequestInit = {}) => {
  expect(path).toBe('/worklists/rejected-drafts');
  const id = String(useAuthStore.getState().user!.id);
  if (init.method === 'PUT')
    accounts[id] = applyRejectedDrafts(
      accounts[id] ?? {},
      JSON.parse(String(init.body)) as RejectedDraftsChange,
    );
  return Response.json({ rejected: accounts[id] ?? {} });
};
const sent = () =>
  api.mock.calls.flatMap(([, init]) =>
    init?.method === 'PUT' ? [JSON.parse(init.body) as RejectedDraftsChange] : [],
  );
const v1 = 'clarity-rejected-drafts:v1:1';

beforeEach(() => {
  use(device());
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
  });
  sessionStorage.setItem('clarity-editor-session', token);
  accounts = {};
  api.mockReset().mockImplementation(server);
  signIn(1);
});
afterEach(async () => {
  await syncRejectedDrafts();
  vi.unstubAllGlobals();
});

it('follows the account to another device, and so does Ctrl+Z', async () => {
  const [pc, phone] = [device(), device()];
  use(pc);
  rejectDraftUpdate(10, day(20));
  expect(rejectedDrafts()).toEqual({ 10: day(20) });
  await syncRejectedDrafts();
  use(phone);
  await syncRejectedDrafts();
  expect(rejectedDrafts()).toEqual({ 10: day(20) });
  use(pc);
  restoreDraftUpdate(10, day(20));
  expect(rejectedDrafts()).toEqual({});
  await syncRejectedDrafts();
  use(phone);
  await syncRejectedDrafts();
  expect(rejectedDrafts()).toEqual({});
});

it('keeps both devices’ entries, and sends only its own', async () => {
  const [pc, phone] = [device(), device()];
  for (const [browser, hash] of [
    [pc, 1],
    [phone, 2],
  ] as const) {
    use(browser);
    api.mockRejectedValueOnce(new TypeError('offline'));
    rejectDraftUpdate(hash, day(20));
    await syncRejectedDrafts();
    expect(rejectedDrafts()).toEqual({ [hash]: day(20) });
  }
  expect(accounts).toEqual({});
  api.mockClear();
  for (const browser of [pc, phone, pc]) {
    use(browser);
    await syncRejectedDrafts();
  }
  expect(sent()).toEqual([
    { add: { 1: day(20) }, remove: {} },
    { add: { 2: day(20) }, remove: {} },
  ]);
  expect(rejectedDrafts()).toEqual({ 1: day(20), 2: day(20) });
});

it('moves what this browser remembers to its own account once', async () => {
  storage.set(v1, JSON.stringify({ 1: day(20) }));
  storage.set('clarity-rejected-drafts:v1:2', JSON.stringify({ 2: day(20) }));
  storage.set('clarity-rejected-drafts:v1:anonymous', JSON.stringify({ 3: day(20) }));
  await syncRejectedDrafts();
  await syncRejectedDrafts();
  expect(sent()).toHaveLength(1);
  expect(accounts).toEqual({ 1: { 1: day(20) } });
  signIn(2);
  await syncRejectedDrafts();
  expect(accounts).toEqual({ 1: { 1: day(20) }, 2: { 2: day(20) } });
});

it('takes in what a tab from before this release writes', async () => {
  rejectDraftUpdate(1, day(20));
  await syncRejectedDrafts();
  storage.set(v1, JSON.stringify({ 2: day(20) }));
  await syncRejectedDrafts();
  expect(accounts[1]).toEqual({ 2: day(20) });
});

it('never reads a lost or damaged list as taking everything back', async () => {
  rejectDraftUpdate(1, day(20));
  await syncRejectedDrafts();
  for (const broken of ['{', undefined]) {
    if (broken) storage.set(v1, broken);
    else storage.delete(v1);
    await syncRejectedDrafts();
    expect(accounts[1]).toEqual({ 1: day(20) });
    expect(rejectedDrafts()).toEqual({ 1: day(20) });
  }
});

it('sends no removal when the list is damaged twice in the same way', async () => {
  rejectDraftUpdate(1, day(20));
  await syncRejectedDrafts();
  storage.set(v1, '{');
  // The only read of the damaged list; nothing reads the list again before the next damage.
  rejectDraftUpdate(2, day(21));
  await syncRejectedDrafts();
  storage.set(v1, '{');
  rejectDraftUpdate(3, day(22));
  await syncRejectedDrafts();
  expect(sent().flatMap(({ remove }) => Object.keys(remove))).toEqual([]);
  expect(accounts[1]).toEqual({ 1: day(20), 2: day(21), 3: day(22) });
});

it('keeps and sends a change made while a request is on its way', async () => {
  let answer!: () => void;
  api.mockImplementationOnce(async (path: string, init: RequestInit) => {
    await new Promise<void>((resolve) => (answer = resolve));
    return server(path, init);
  });
  rejectDraftUpdate(1, day(20));
  rejectDraftUpdate(2, day(20));
  restoreDraftUpdate(1, day(20));
  const done = syncRejectedDrafts();
  answer();
  await done;
  expect(rejectedDrafts()).toEqual({ 2: day(20) });
  expect(accounts[1]).toEqual({ 2: day(20) });
});

it('replaces the older draft of a tooltip, and never a newer one', async () => {
  rejectDraftUpdate(1, day(20));
  await syncRejectedDrafts();
  rejectDraftUpdate(1, day(21));
  await syncRejectedDrafts();
  expect(accounts[1]).toEqual({ 1: day(21) });
  use(device());
  storage.set(v1, JSON.stringify({ 1: day(20) }));
  await syncRejectedDrafts();
  expect(accounts[1]).toEqual({ 1: day(21) });
  expect(rejectedDrafts()).toEqual({ 1: day(21) });
});

it('sends any number of entries', async () => {
  const many = Object.fromEntries(Array.from({ length: 1201 }, (_, i) => [i + 1, day(20)]));
  storage.set(v1, JSON.stringify(many));
  await syncRejectedDrafts();
  expect(sent().map(({ add }) => Object.keys(add).length)).toEqual([500, 500, 201]);
  expect(accounts[1]).toEqual(many);
});

it('works in the browser alone when signed out, without a role, or with an older Worker', async () => {
  for (const user of [() => signIn(null), () => signIn(1, null)]) {
    user();
    rejectDraftUpdate(1, day(20));
    await syncRejectedDrafts();
    expect(rejectedDrafts()).toEqual({ 1: day(20) });
  }
  expect(api).not.toHaveBeenCalled();
  signIn(1);
  api.mockImplementation(async () => Response.json({ error: 'Invalid id' }, { status: 400 }));
  await syncRejectedDrafts();
  expect(api).toHaveBeenCalledTimes(1);
  expect(rejectedDrafts()).toEqual({ 1: day(20) });
  api.mockImplementation(server);
  await syncRejectedDrafts();
  expect(accounts[1]).toEqual({ 1: day(20) });
});

it('keeps an answer with the account that asked', async () => {
  let answer!: (response: Response) => void;
  api.mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)));
  const done = syncRejectedDrafts();
  signIn(2);
  answer(Response.json({ rejected: { 1: day(20) } }));
  await done;
  expect(rejectedDrafts()).toEqual({});
  signIn(1);
  expect(rejectedDrafts()).toEqual({ 1: day(20) });
});

it.each(['{', undefined])(
  'adds to the account’s list when its own is lost (%s)',
  async (broken) => {
    accounts[1] = { 1: day(20), 2: day(20) };
    await syncRejectedDrafts();
    if (broken) storage.set(v1, broken);
    else storage.delete(v1);
    rejectDraftUpdate(3, day(20));
    await syncRejectedDrafts();
    expect(accounts[1]).toEqual({ 1: day(20), 2: day(20), 3: day(20) });
  },
);

it('keeps the newer rejection when a tab with old data rejects the older draft', async () => {
  accounts[1] = { 1: day(21) };
  await syncRejectedDrafts();
  rejectDraftUpdate(1, day(20));
  await syncRejectedDrafts();
  expect(accounts[1]).toEqual({ 1: day(21) });
  expect(rejectedDrafts()).toEqual({ 1: day(21) });
});

it('keeps a newer rejection while many entries move in parts', async () => {
  accounts[1] = { 1100: day(21) };
  storage.set(
    v1,
    JSON.stringify(Object.fromEntries(Array.from({ length: 1201 }, (_, i) => [i + 1, day(20)]))),
  );
  await syncRejectedDrafts();
  expect(Object.keys(accounts[1]!)).toHaveLength(1201);
  expect(accounts[1]![1100]).toBe(day(21));
});

/** The account takes the change in, but its answer never arrives. */
const loseAnswer = () =>
  api.mockImplementationOnce(async (path: string, init: RequestInit) => {
    await server(path, init);
    throw new TypeError('connection lost');
  });

it('sends the opposite step after an answer was lost', async () => {
  loseAnswer();
  rejectDraftUpdate(1, day(20));
  await syncRejectedDrafts();
  expect(accounts[1]).toEqual({ 1: day(20) });
  // Taken back, again without an answer, then rejected and taken back once more.
  loseAnswer();
  restoreDraftUpdate(1, day(20));
  await syncRejectedDrafts();
  expect(accounts[1]).toEqual({});
  loseAnswer();
  rejectDraftUpdate(1, day(20));
  await syncRejectedDrafts();
  expect(accounts[1]).toEqual({ 1: day(20) });
  restoreDraftUpdate(1, day(20));
  await syncRejectedDrafts();
  expect(accounts[1]).toEqual({});
  expect(rejectedDrafts()).toEqual({});
});

it.each(['{', undefined])(
  'never sends a removal when an answer and then the shown list are lost (%s)',
  async (broken) => {
    for (const between of [() => {}, () => rejectDraftUpdate(2, day(20))]) {
      use(device());
      accounts = {};
      loseAnswer();
      rejectDraftUpdate(1, day(20));
      await syncRejectedDrafts();
      if (broken) storage.set(v1, broken);
      else storage.delete(v1);
      api.mockClear();
      between();
      await syncRejectedDrafts();
      expect(sent().flatMap(({ remove }) => Object.keys(remove))).toEqual([]);
      expect(accounts[1]).toMatchObject({ 1: day(20) });
      expect(rejectedDrafts()).toEqual(accounts[1]);
    }
  },
);

it('keeps a Ctrl+Z that does not fit into the first batch after an answer was lost', async () => {
  loseAnswer();
  rejectDraftUpdate(5000, day(20));
  await syncRejectedDrafts();
  expect(accounts[1]).toEqual({ 5000: day(20) });
  // Offline: taken back, and more entries than one batch holds.
  const many = Object.fromEntries(Array.from({ length: 700 }, (_, i) => [i + 1, day(20)]));
  storage.set(v1, JSON.stringify(many));
  await syncRejectedDrafts();
  expect(accounts[1]).toEqual(many);
  expect(rejectedDrafts()).toEqual(many);
});

it('sends a redo after the answer to Ctrl+Z was lost, and says nothing twice', async () => {
  rejectDraftUpdate(1, day(20));
  await syncRejectedDrafts();
  loseAnswer();
  restoreDraftUpdate(1, day(20));
  await syncRejectedDrafts();
  rejectDraftUpdate(1, day(20));
  await syncRejectedDrafts();
  expect(accounts[1]).toEqual({ 1: day(20) });
  // Answered: another device's Ctrl+Z is not overruled later.
  accounts[1] = {};
  api.mockClear();
  await syncRejectedDrafts();
  expect(sent()).toEqual([]);
  expect(rejectedDrafts()).toEqual({});
});
