import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listAiKeys, listModels, relayCall, type RelayError } from '../../features/ai/relay';
import { useAuthStore } from '../../stores/auth';
import { notAllowed, notRunning, saveThisPcCode, thisPcKey } from './thisPc';

const apiRequest = vi.hoisted(() =>
  vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
);
vi.mock('../api', async (original) => ({ ...(await original<object>()), apiRequest }));
vi.mock('../apiAuth', async (original) => ({ ...(await original<object>()), apiRequest }));

const fetched = vi.fn<typeof fetch>();
const stored = new Map<string, string>();
const permission = (state: string) =>
  vi.stubGlobal('navigator', { permissions: { query: async () => ({ state }) } });
const owner = (aiArchive: boolean) => useAuthStore.setState({ user: { aiArchive } as never });
const failure = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: RelayError) => error.failure,
  );

beforeEach(() => {
  stored.clear();
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => stored.get(name) ?? null,
    setItem: (name: string, value: string) => stored.set(name, value),
    removeItem: (name: string) => stored.delete(name),
  });
  vi.stubGlobal('fetch', fetched.mockReset());
  apiRequest.mockReset().mockImplementation(async () => Response.json({ keys: [] }));
  permission('granted');
  saveThisPcCode('the-code');
});
afterEach(() => {
  vi.unstubAllGlobals();
  useAuthStore.setState({ user: null });
});

describe('This PC', () => {
  it('is in the list only for the owner, and only with a pairing code', async () => {
    owner(true);
    expect(await listAiKeys()).toEqual([thisPcKey]);
    owner(false);
    expect(await listAiKeys()).toEqual([]);
    owner(true);
    saveThisPcCode('');
    expect(await listAiKeys()).toEqual([]);
  });

  it('calls the PC with the code, and never the Worker', async () => {
    fetched.mockImplementation(async () => Response.json({ data: [{ id: 'opus', name: 'Opus' }] }));
    expect(await listModels(thisPcKey)).toEqual([{ id: 'opus', label: 'Opus', structured: false }]);
    await relayCall(thisPcKey, 'chat', {}, new AbortController().signal, 's');
    expect(fetched.mock.calls.map(([url]) => url)).toEqual([
      'http://127.0.0.1:47811/v1/models',
      'http://127.0.0.1:47811/v1/chat/completions',
    ]);
    for (const [, init] of fetched.mock.calls)
      expect(init).toMatchObject({
        headers: { authorization: 'Bearer the-code' },
        credentials: 'omit',
        targetAddressSpace: 'loopback',
      });
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('says what to do when the PC does not answer, or the browser refused', async () => {
    fetched.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await failure(listModels(thisPcKey))).toEqual({ kind: 'failed', message: notRunning });
    permission('denied');
    expect(await failure(listModels(thisPcKey))).toEqual({ kind: 'failed', message: notAllowed });
  });

  it("passes the helper's own sentence on", async () => {
    const message = 'The limit of your Claude plan is reached.';
    fetched.mockResolvedValue(Response.json({ error: { message } }, { status: 503 }));
    expect(await failure(listModels(thisPcKey))).toEqual({ kind: 'failed', message });
  });
});
