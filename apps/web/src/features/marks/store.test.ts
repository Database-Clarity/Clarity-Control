import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type Marks } from '@clarity/core/marks';
import { marksPage } from '../../../test/marksWire';

vi.mock('../../services/api', () => ({ apiRequest: vi.fn(), apiUrl: 'https://api.test' }));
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
