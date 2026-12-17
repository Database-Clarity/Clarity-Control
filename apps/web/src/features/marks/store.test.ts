import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type Marks } from '@clarity/core/marks';
import { marksPage } from '../../../test/marksWire';
import { applyMarkEdit, type MarkEdit } from './optimistic';

vi.mock('../../services/api', () => ({ apiRequest: vi.fn(), apiUrl: 'https://api.test' }));
const session = vi.hoisted(() => ({ token: 'a' }));
vi.mock('../../services/session', () => ({ sessionToken: () => session.token }));
const at = '2026-11-15T00:00:00Z';
const marks: Marks = {
  types: [{ id: 'test', label: 'Testing', colour: 'blue', by: 1, at }],
  entries: { 7: [{ type: 'test', note: 'Private', by: 1, at }] },
  compendium: { 9: { kind: 'not-needed', by: 1, at } },
};
const alice = { id: 1, login: 'alice', role: 'maintainer' } as const;
const decided = { decisions: [[9, 'not-needed']] };
async function stores() {
  const { useMarksStore } = await import('./store');
  const { useAuthStore } = await import('../../stores/auth');
  const { apiRequest } = await import('../../services/api');
  return { useMarksStore, useAuthStore, api: vi.mocked(apiRequest) };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
beforeEach(() => vi.resetModules());
afterEach(() => vi.clearAllMocks());

it('waits for the sign-in, then loads what the account sees, once', async () => {
  const { useMarksStore, useAuthStore, api } = await stores();
  useAuthStore.setState({ loading: true });
  api.mockImplementation(async () => Response.json(marksPage(marks)));
  await useMarksStore.getState().load();
  expect(api).not.toHaveBeenCalled();
  useAuthStore.setState({ user: alice, token: 'a', loading: false });
  await settled();
  await useMarksStore.getState().load();
  expect(api.mock.calls.map(([path]) => path)).toEqual(['/marks']);
  expect(useMarksStore.getState()).toMatchObject({
    marks,
    ready: true,
    writable: true,
    error: null,
  });
});
it.each([null, { id: 5, login: 'eve', role: null }])(
  'loads only the decisions for an account without a role (%j), and nothing it could write',
  async (user) => {
    const { useMarksStore, useAuthStore, api } = await stores();
    useAuthStore.setState({ loading: true });
    api.mockImplementation(async () => Response.json(decided));
    void useMarksStore.getState().load();
    useAuthStore.setState({ user, loading: false });
    await settled();
    expect(api.mock.calls.map(([path]) => path)).toEqual(['/marks/decisions']);
    expect(useMarksStore.getState()).toMatchObject({
      marks: { types: [], entries: {}, compendium: { 9: { kind: 'not-needed' } } },
      ready: true,
      writable: false,
    });
  },
);
it('joins the pages of a long list, and drops a mark whose type went away between two', async () => {
  const { useMarksStore, useAuthStore, api } = await stores();
  useAuthStore.setState({ user: alice, token: 'a', loading: false });
  const rest = [
    [8, 'test', 2, at, null],
    [8, 'gone', 2, at, null],
    // Edited while the pages were read: the later row is the newer one.
    [7, 'test', 2, at, 'Edited'],
  ];
  api.mockImplementation(async (path) =>
    Response.json(path === '/marks' ? marksPage(marks, 12) : { marks: rest, next: null }),
  );
  await useMarksStore.getState().load();
  expect(api.mock.calls.map(([path]) => path)).toEqual(['/marks', '/marks?after=12']);
  expect(useMarksStore.getState().marks.entries).toEqual({
    7: [{ type: 'test', note: 'Edited', by: 2, at }],
    8: [{ type: 'test', by: 2, at }],
  });
});
it.each([
  () => Response.json({}),
  () => Response.json({ error: 'Marks are unavailable' }, { status: 503 }),
  () => {
    throw new TypeError('Failed to fetch');
  },
  () => {
    throw new DOMException('signal timed out', 'TimeoutError');
  },
])('says the marks are unavailable on a failed read, and reads again when asked', async (fail) => {
  const { useMarksStore, useAuthStore, api } = await stores();
  useAuthStore.setState({ user: alice, token: 'a', loading: false });
  api.mockImplementationOnce(async () => fail());
  await useMarksStore.getState().load();
  expect(useMarksStore.getState()).toMatchObject({
    ready: false,
    writable: false,
    error: expect.stringContaining('Marks unavailable; read-only.'),
  });
  api.mockImplementation(async () => Response.json(marksPage(marks)));
  await useMarksStore.getState().load();
  expect(useMarksStore.getState()).toMatchObject({ marks, ready: true, error: null });
});
it('drops the marks on sign-out, ignores an answer still on its way, and loads for the next account', async () => {
  const { useMarksStore, useAuthStore, api } = await stores();
  useAuthStore.setState({ user: alice, token: 'a', loading: false });
  api.mockImplementation(async (path) =>
    Response.json(path === '/marks' ? marksPage(marks) : decided),
  );
  await useMarksStore.getState().load();
  let resolve!: (response: Response) => void;
  api.mockImplementationOnce(() => new Promise<Response>((done) => (resolve = done)));
  void useMarksStore.getState().reload();
  await settled();
  useAuthStore.setState({ user: null, token: null });
  expect(useMarksStore.getState()).toMatchObject({
    marks: { types: [], entries: {} },
    ready: false,
    writable: false,
  });
  expect(useMarksStore.getState().index.size).toBe(0);
  resolve(Response.json(marksPage(marks)));
  await settled();
  expect(useMarksStore.getState()).toMatchObject({
    marks: { types: [], entries: {}, compendium: { 9: { kind: 'not-needed' } } },
    ready: true,
    writable: false,
  });
  // A changed role sees other marks: they are read again.
  useAuthStore.setState({ user: { ...alice, role: 'trial' }, token: 'b' });
  expect(useMarksStore.getState().ready).toBe(false);
  await settled();
  expect(api.mock.calls.at(-1)![0]).toBe('/marks');
  expect(useMarksStore.getState().marks).toEqual(marks);
});
/** A signed-in page with its marks loaded, and the server behind it, which others change too. */
async function page() {
  const { useMarksStore, useAuthStore, api } = await stores();
  const server = { marks: structuredClone(marks), writes: [] as MarkEdit[] };
  api.mockImplementation(async (_path, init) => {
    if (init?.method !== 'PUT') return Response.json(marksPage(server.marks));
    const { change } = JSON.parse(init.body as string) as { change: MarkEdit };
    const stamp = { by: alice.id, at };
    server.writes.push(change);
    const edit = { change, stamp, expected: undefined, onlyIfMissing: false };
    server.marks = applyMarkEdit(server.marks, edit) as Marks;
    return Response.json(stamp);
  });
  useAuthStore.setState({ user: alice, token: 'a', loading: false });
  await useMarksStore.getState().load();
  const done = () => vi.waitFor(() => expect(useMarksStore.getState().saving).toBe(false));
  return { store: useMarksStore, server, done };
}
it('does not restore an older scope with a colour change from a page that was open meanwhile', async () => {
  const { store, server, done } = await page();
  const scope = { roles: ['maintainer' as const], languages: ['en' as const] };
  server.marks.types[0].scope = scope;
  store
    .getState()
    .edit({ action: 'edit-type', id: 'test', label: 'Testing', colour: 'red', scope: {} });
  await done();
  expect(server.writes).toEqual([]);
  expect(server.marks.types[0]).toMatchObject({ colour: 'blue', scope });
  expect(store.getState().syncFailure?.message).toContain('changed elsewhere');
  // The page now shows the type as it is.
  store.getState().discard();
  await done();
  expect(store.getState().marks.types[0]).toMatchObject({ colour: 'blue', scope });
});
it('does not remove a type whose marks are no longer the ones the removal was confirmed for', async () => {
  const { store, server, done } = await page();
  server.marks.entries[8] = [{ type: 'test', by: 2, at }];
  store.getState().edit({ action: 'remove-type', id: 'test', force: true });
  await done();
  expect(server.writes).toEqual([]);
  expect(Object.keys(server.marks.entries)).toEqual(['7', '8']);
  expect(store.getState().syncFailure?.message).toContain('confirm removal again');
});
it('does not send a type change under an account another tab signed in with meanwhile', async () => {
  const { store, server, done } = await page();
  store.getState().edit({ action: 'edit-type', id: 'test', label: 'Testing', colour: 'red' });
  session.token = 'b';
  await done();
  session.token = 'a';
  expect(server.writes).toEqual([]);
  expect(store.getState().syncFailure).toMatchObject({
    message: 'Sign in again to save marks.',
    edits: [{ change: { colour: 'red' } }],
  });
});
it("sends a person's own type changes in a row, each on top of the one before", async () => {
  const { store, server, done } = await page();
  const { edit } = store.getState();
  const type = { action: 'edit-type', id: 'test', label: 'Testing' } as const;
  const scope = { roles: ['editor' as const], languages: ['en' as const] };
  edit({ ...type, colour: 'red', scope });
  edit({ ...type, label: 'Tested', colour: 'green', scope: {} });
  edit({ action: 'create-type', id: 'new', label: 'New', colour: 'red', scope });
  edit({ action: 'edit-type', id: 'new', label: 'Newer', colour: 'red', scope });
  edit({ action: 'mark', hash: 9, type: 'test', note: 'Mine' });
  edit({ action: 'remove-type', id: 'test', force: true });
  await done();
  expect(store.getState().syncFailure).toBeNull();
  expect(server.writes).toHaveLength(6);
  expect(server.marks).toMatchObject({
    types: [{ id: 'new', label: 'Newer', scope }],
    entries: {},
  });
  expect(store.getState().marks).toEqual(server.marks);
});
