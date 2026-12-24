import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../services/api';
import { editorAccess } from '../features/tooltip/access';

const mocks = vi.hoisted(() => ({ getMe: vi.fn(), clearSession: vi.fn(), sessionToken: vi.fn<() => string | null>(), apiUrl: 'https://example.invalid' as string | undefined }));
vi.mock('../services/api', () => mocks);
vi.mock('../services/session', () => ({ sessionToken: mocks.sessionToken }));

const alice: User = { id: 1, login: 'alice', role: 'editor' };
const bob: User = { id: 2, login: 'bob', role: 'editor' };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
async function store() {
  return (await import('./auth')).useAuthStore;
}
function state(s: Awaited<ReturnType<typeof store>>) {
  const { user, loading, error } = s.getState();
  return { user, loading, error };
}

beforeEach(() => {
  vi.resetModules(); // Reset the store and its module-scoped requestId for every test.
  mocks.getMe.mockReset();
  mocks.clearSession.mockReset();
  mocks.sessionToken.mockReset();
  mocks.apiUrl = 'https://example.invalid';
});

describe('auth store asynchronous invalidation', () => {
  it.each(['success', 'rejection'] as const)('keeps the newer success after an older %s', async (outcome) => {
    const older = deferred<User | null>();
    const newer = deferred<User | null>();
    mocks.getMe.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const s = await store();
    const first = s.getState().load();
    const second = s.getState().load();
    newer.resolve(bob);
    await second;
    if (outcome === 'success') older.resolve(alice); else older.reject(new Error('old failure'));
    await first;
    expect(state(s)).toEqual({ user: bob, loading: false, error: null });
  });

  it.each(['success', 'rejection'] as const)('invalidates pending %s after logout and clears storage', async (outcome) => {
    let token: string | null = 'synthetic';
    mocks.clearSession.mockImplementation(() => { token = null; });
    const pending = deferred<User | null>();
    mocks.getMe.mockResolvedValueOnce(alice).mockReturnValueOnce(pending.promise);
    const s = await store();
    await s.getState().load();
    const load = s.getState().load();
    s.getState().logout();
    expect(token).toBeNull();
    if (outcome === 'success') pending.resolve(bob); else pending.reject(new Error('late failure'));
    await load;
    expect(state(s)).toEqual({ user: null, loading: false, error: null });
  });

  it('retains the signed-in user and reports a storage failure', async () => {
    mocks.getMe.mockResolvedValue(alice);
    mocks.clearSession.mockImplementation(() => { throw new Error('storage denied'); });
    const s = await store();
    await s.getState().load();
    s.getState().logout();
    expect(state(s)).toEqual({ user: alice, loading: false, error: 'Cannot clear session: storage denied' });
  });

  it('treats a null /me result as read-only', async () => {
    mocks.getMe.mockResolvedValue(null); // getMe maps HTTP 401 to null.
    const s = await store();
    await s.getState().load();
    expect(state(s)).toEqual({ user: null, loading: false, error: null });
    expect(editorAccess({ apiConfigured: true, hydrated: true, saving: false, user: s.getState().user, lang: 'en' }).reason).toMatch(/sign in/i);
  });

  it('reports an active failure and clears it on retry', async () => {
    mocks.getMe.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(alice);
    const s = await store();
    await s.getState().load();
    expect(state(s)).toEqual({ user: null, loading: false, error: 'offline' });
    await s.getState().load();
    expect(state(s)).toEqual({ user: alice, loading: false, error: null });
  });

  it('does not fetch when the API is unconfigured', async () => {
    mocks.apiUrl = undefined;
    const s = await store();
    await s.getState().load();
    expect(mocks.getMe).not.toHaveBeenCalled();
    expect(state(s)).toEqual({ user: null, loading: false, error: null });
  });
});

describe('auth identity across reloads', () => {
  it('keeps the same user object when a reload returns the same account', async () => {
    mocks.getMe.mockResolvedValueOnce({ ...alice }).mockResolvedValueOnce({ ...alice });
    const s = await store();
    await s.getState().load();
    const first = s.getState().user;
    await s.getState().load();
    expect(s.getState().user).toBe(first);
  });

  it('replaces the user when the role or account really changed', async () => {
    mocks.getMe
      .mockResolvedValueOnce(alice)
      .mockResolvedValueOnce({ ...alice, role: 'trial' })
      .mockResolvedValueOnce(bob);
    const s = await store();
    await s.getState().load();
    await s.getState().load();
    expect(s.getState().user?.role).toBe('trial');
    await s.getState().load();
    expect(s.getState().user?.id).toBe(2);
  });
});

describe('auth session token binding', () => {
  it('records no token for a signed-out result and clears it on logout', async () => {
    mocks.getMe.mockResolvedValueOnce(alice).mockResolvedValueOnce(null);
    const s = await store();
    await s.getState().load();
    await s.getState().load();
    expect(s.getState().token).toBeNull();
    s.getState().logout();
    expect(s.getState().token).toBeNull();
  });
});

describe("the header's first check", () => {
  const signIn = (token: string | null) => mocks.sessionToken.mockReturnValue(token);
  async function pending() {
    const answer = deferred<User | null>();
    mocks.getMe.mockReturnValueOnce(answer.promise);
    const s = await store();
    void s.getState().load();
    return { s, answer };
  }

  it('uses the answer of the sign-in page, also one that is still on its way', async () => {
    signIn('alice');
    const { s, answer } = await pending();
    const start = s.getState().start();
    answer.resolve(alice);
    await start;
    expect(mocks.getMe).toHaveBeenCalledTimes(1);
    expect(state(s)).toEqual({ user: alice, loading: false, error: null });
    expect(s.getState().token).toBe('alice');
  });

  it('asks itself when nothing was asked before', async () => {
    signIn('alice');
    mocks.getMe.mockResolvedValueOnce(alice);
    const s = await store();
    await s.getState().start();
    expect(mocks.getMe).toHaveBeenCalledTimes(1);
    expect(s.getState().user).toBe(alice);
  });

  it('asks again for another person, whose answer wins over the older one', async () => {
    signIn('alice');
    const { s, answer } = await pending();
    signIn('bob');
    mocks.getMe.mockResolvedValueOnce(bob);
    await s.getState().start();
    answer.resolve(alice);
    await answer.promise;
    expect(mocks.getMe).toHaveBeenCalledTimes(2);
    expect(state(s)).toEqual({ user: bob, loading: false, error: null });
    expect(s.getState().token).toBe('bob');
  });

  it('stays signed out after a sign-out while the answer is on its way', async () => {
    signIn('alice');
    const { s, answer } = await pending();
    const start = s.getState().start();
    signIn(null);
    s.getState().logout();
    answer.resolve(alice);
    await start;
    expect(state(s)).toEqual({ user: null, loading: false, error: null });
    expect(mocks.getMe).toHaveBeenCalledTimes(1);
  });

  it('asks again when the session expired before the header started', async () => {
    signIn('alice');
    const { s, answer } = await pending();
    answer.resolve(alice);
    await answer.promise;
    signIn(null);
    mocks.getMe.mockResolvedValueOnce(null);
    await s.getState().start();
    expect(state(s)).toEqual({ user: null, loading: false, error: null });
  });

  it('takes a refused session as signed out', async () => {
    signIn('alice');
    const { s, answer } = await pending();
    const start = s.getState().start();
    answer.resolve(null); // getMe maps HTTP 401 to null.
    await start;
    expect(state(s)).toEqual({ user: null, loading: false, error: null });
  });

  it('asks itself after a failed first answer', async () => {
    signIn('alice');
    const { s, answer } = await pending();
    const start = s.getState().start();
    mocks.getMe.mockResolvedValueOnce(alice);
    answer.reject(new Error('offline'));
    await start;
    expect(mocks.getMe).toHaveBeenCalledTimes(2);
    expect(state(s)).toEqual({ user: alice, loading: false, error: null });
  });

  it('uses that answer once: a header that comes back later sees a changed role', async () => {
    signIn('alice');
    const { s, answer } = await pending();
    answer.resolve(alice);
    await s.getState().start();
    mocks.getMe
      .mockResolvedValueOnce({ ...alice, role: 'trial' })
      .mockResolvedValueOnce({ ...alice, role: 'translator' });
    await s.getState().load();
    expect(s.getState().user?.role).toBe('trial');
    await s.getState().start();
    expect(s.getState().user?.role).toBe('translator');
    expect(mocks.getMe).toHaveBeenCalledTimes(3);
  });
});
