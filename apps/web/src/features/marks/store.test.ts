import { afterEach, expect, it, vi } from 'vitest';
import { type Marks } from '@clarity/core/marks';

vi.mock('../../services/api', () => ({ apiRequest: vi.fn(), apiUrl: 'https://api.test' }));
vi.mock('../../services/session', () => ({ sessionToken: () => 'a' }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.clearAllMocks();
});
const marks: Marks = {
  types: [{ id: 'test', label: 'Testing', colour: 'blue', by: 1, at: '2026-11-15T00:00:00Z' }],
  entries: {},
};

it('fetches marks once with no-store, and treats only 404 as an empty file', async () => {
  const { useMarksStore, marksUrl } = await import('./store');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('', { status: 404 })),
  );
  await Promise.all([useMarksStore.getState().load(), useMarksStore.getState().load()]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(vi.mocked(fetch).mock.calls[0]).toEqual([
    expect.stringContaining(marksUrl + '?at='),
    { cache: 'no-store' },
  ]);
  expect(useMarksStore.getState()).toMatchObject({
    marks: { types: [], entries: {} },
    writable: false,
    error: null,
  });
});
it.each([Response.json({}), new Response('', { status: 502 })])(
  'keeps the catalogue usable and marks read-only on a bad response',
  async (response) => {
    const { useMarksStore } = await import('./store');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response.clone()),
    );
    await useMarksStore.getState().load();
    expect(useMarksStore.getState().error).toContain('read-only');
    expect(useMarksStore.getState().writable).toBe(false);
  },
);
it('does not replace newer authenticated marks with a late public response', async () => {
  const { useMarksStore } = await import('./store');
  const { apiRequest } = await import('../../services/api');
  let resolve!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    ),
  );
  const loading = useMarksStore.getState().load();
  vi.mocked(apiRequest).mockResolvedValue(Response.json({ marks, revision: 'a'.repeat(40) }));
  await useMarksStore.getState().reload();
  resolve(Response.json({ types: [], entries: {} }));
  await loading;
  expect(useMarksStore.getState()).toMatchObject({ marks, writable: true });
});
it('ignores authenticated results after sign-out', async () => {
  const { useMarksStore } = await import('./store');
  const { useAuthStore } = await import('../../stores/auth');
  const { apiRequest } = await import('../../services/api');
  useAuthStore.setState({ user: { id: 1, login: 'alice', role: 'maintainer' }, token: 'a' });
  let resolve!: (response: Response) => void;
  vi.mocked(apiRequest).mockImplementation(
    () =>
      new Promise<Response>((done) => {
        resolve = done;
      }),
  );
  const loading = useMarksStore.getState().reload();
  await Promise.resolve();
  useAuthStore.setState({ user: null, token: null });
  resolve(Response.json({ marks, revision: 'a'.repeat(40) }));
  await loading;
  expect(useMarksStore.getState().writable).toBe(false);
  expect(useMarksStore.getState().marks.types).toEqual([]);
});

it('recovers a queued Undo after a new document signs in as the original account', async () => {
  const data = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, text: string) => data.set(key, text),
    removeItem: (key: string) => data.delete(key),
  });
  const alice = { id: 1, login: 'alice', role: 'maintainer' as const };
  const { useMarksStore: original } = await import('./store');
  const { useAuthStore: originalAuth } = await import('../../stores/auth');
  const { apiRequest } = await import('../../services/api');
  const initial = {
    ...marks,
    entries: { 42: [{ type: 'test', note: 'Original note', by: 1, at: marks.types[0].at }] },
  };
  originalAuth.setState({ user: alice, token: 'a' });
  original.getState().accept(initial, 'a'.repeat(40));
  let acknowledge!: (response: Response) => void;
  vi.mocked(apiRequest).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  const id = original.getState().edit({ action: 'unmark', hash: 42, type: 'test' });
  original
    .getState()
    .edit(
      { action: 'mark', hash: 42, type: 'test', note: 'Original note' },
      { onlyIfMissing: true, undoOf: id },
    );
  originalAuth.setState({ user: null, token: null });
  acknowledge(Response.json({ marks, revision: 'b'.repeat(40) }));

  vi.resetModules();
  const { useMarksStore } = await import('./store');
  const { useAuthStore } = await import('../../stores/auth');
  useAuthStore.setState({ user: { ...alice, id: 2 }, token: 'a' });
  expect(useMarksStore.getState().syncFailure).toBeNull();
  useAuthStore.setState({ user: alice, token: 'a' });
  expect(useMarksStore.getState().syncFailure?.edits).toHaveLength(2);
  vi.mocked(apiRequest)
    .mockResolvedValueOnce(Response.json({ marks, revision: 'b'.repeat(40) }))
    .mockResolvedValueOnce(Response.json({ marks: initial, revision: 'c'.repeat(40) }));
  useMarksStore.getState().retry();
  await vi.waitFor(() => expect(useMarksStore.getState().saving).toBe(false));
  expect(vi.mocked(apiRequest).mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual([
    'PUT',
    'GET',
    'PUT',
  ]);
  expect(useMarksStore.getState().marks.entries[42]?.[0].note).toBe('Original note');
  expect(data.size).toBe(0);
});
