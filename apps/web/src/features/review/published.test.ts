import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { getPushedVersion } from '../../services/history';
import { useAuthStore } from '../../stores/auth';
import { askFirst, loadPublished, publishedFor, resetPublished, usePublished } from './published';

vi.mock('../../services/history', () => ({ getPushedVersion: vi.fn() }));

const live = (hash: number, text = 'Live'): Tooltip => ({
  hash,
  text: { en: { text, updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'fixture' } },
  associated: [],
});
const state = (hash: number, marker: string) =>
  publishedFor(usePublished.getState().byHash, hash, marker);

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  resetPublished();
  vi.mocked(getPushedVersion).mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it('asks once per hash and marker, at most four at a time, and never for new rows', async () => {
  const pending: ((value: { pushedHash: string; tooltip: Tooltip }) => void)[] = [];
  vi.mocked(getPushedVersion).mockImplementation(
    (hash) =>
      new Promise((resolve) =>
        pending.push(() => resolve({ pushedHash: 'm', tooltip: live(hash) })),
      ),
  );
  const rows = [1, 2, 3, 4, 5, 6].map((hash) => ({ hash, marker: 'm' }));
  await loadPublished([...rows, { hash: 7, marker: undefined }]);
  expect(getPushedVersion).toHaveBeenCalledTimes(4);
  expect(publishedFor(usePublished.getState().byHash, 7, undefined)).toEqual({
    status: 'ready',
    tooltip: null,
  });
  await loadPublished(rows);
  expect(getPushedVersion).toHaveBeenCalledTimes(4);
  pending[0]!({ pushedHash: 'm', tooltip: live(1) });
  await vi.waitFor(() => expect(getPushedVersion).toHaveBeenCalledTimes(5));
  for (const resolve of pending.slice(1)) resolve({ pushedHash: 'm', tooltip: live(0) });
  await vi.waitFor(() => expect(getPushedVersion).toHaveBeenCalledTimes(6));
  for (const resolve of pending) resolve({ pushedHash: 'm', tooltip: live(0) });
  await vi.waitFor(() => expect(state(6, 'm')).toMatchObject({ status: 'ready' }));
  // A newer marker for the same hash is a new question.
  expect(state(1, 'newer')).toBeUndefined();
});

it('asks for the open change and the next one before all that wait, still four at a time', async () => {
  const asked: number[] = [];
  const answer = new Map<number, () => void>();
  vi.mocked(getPushedVersion).mockImplementation((hash) => {
    asked.push(hash);
    return new Promise((resolve) =>
      answer.set(hash, () => resolve({ pushedHash: 'm', tooltip: live(hash) })),
    );
  });
  const rows = Array.from({ length: 20 }, (_, i) => ({ hash: i + 1, marker: 'm' }));
  askFirst([20]);
  await loadPublished(rows);
  expect(asked).toEqual([20, 1, 2, 3]);
  // Another change is opened while all of them wait; the next one is already on its way.
  askFirst([15, 3]);
  answer.get(1)!();
  await vi.waitFor(() => expect(asked).toEqual([20, 1, 2, 3, 15]));
  answer.get(2)!();
  await vi.waitFor(() => expect(asked).toEqual([20, 1, 2, 3, 15, 4]));
  // One that is saved now joins last, and is asked for next once it is open.
  askFirst([21, 5]);
  await loadPublished([{ hash: 21, marker: 'm' }]);
  answer.get(3)!();
  answer.get(4)!();
  await vi.waitFor(() => expect(asked).toEqual([20, 1, 2, 3, 15, 4, 21, 5]));
  askFirst([]);
});

it('reads a stored result on the next visit without a request', async () => {
  vi.mocked(getPushedVersion).mockResolvedValue({ pushedHash: 'm', tooltip: live(1) });
  await loadPublished([{ hash: 1, marker: 'm' }]);
  await vi.waitFor(() => expect(state(1, 'm')).toMatchObject({ status: 'ready' }));
  // The write is optional and asynchronous; give it its turn.
  await new Promise((resolve) => setTimeout(resolve, 20));
  resetPublished();
  vi.mocked(getPushedVersion).mockClear();
  await loadPublished([{ hash: 1, marker: 'm' }]);
  await vi.waitFor(() =>
    expect(state(1, 'm')).toEqual({ status: 'ready', tooltip: live(1), marker: 'm' }),
  );
  expect(getPushedVersion).not.toHaveBeenCalled();
  // Another marker misses the stored copy.
  vi.mocked(getPushedVersion).mockResolvedValue({ pushedHash: 'n', tooltip: live(1, 'Newer') });
  await loadPublished([{ hash: 1, marker: 'n' }]);
  await vi.waitFor(() => expect(getPushedVersion).toHaveBeenCalledOnce());
});

it('tells a failed request (Retry) from an unrecoverable legacy marker', async () => {
  vi.mocked(getPushedVersion)
    .mockRejectedValueOnce(new Error('API HTTP 500: upstream'))
    .mockRejectedValueOnce(
      new Error('API HTTP 409: The pushed version could not be recovered from history.'),
    );
  await loadPublished([
    { hash: 1, marker: 'm' },
    { hash: 2, marker: 'm' },
  ]);
  await vi.waitFor(() => expect(state(2, 'm')).toMatchObject({ status: 'missing' }));
  expect(state(1, 'm')).toMatchObject({ status: 'error', error: 'API HTTP 500: upstream' });
  // Without retry nothing is asked again; Retry asks for the failed row only.
  vi.mocked(getPushedVersion).mockResolvedValue({ pushedHash: 'm', tooltip: live(1) });
  await loadPublished([
    { hash: 1, marker: 'm' },
    { hash: 2, marker: 'm' },
  ]);
  expect(getPushedVersion).toHaveBeenCalledTimes(2);
  await loadPublished(
    [
      { hash: 1, marker: 'm' },
      { hash: 2, marker: 'm' },
    ],
    true,
  );
  await vi.waitFor(() => expect(state(1, 'm')).toMatchObject({ status: 'ready' }));
  expect(getPushedVersion).toHaveBeenCalledTimes(3);
  expect(state(2, 'm')).toMatchObject({ status: 'missing' });
});

it('never lets a request from before a reset overwrite the new result', async () => {
  // Code review 1 finding 3: the old account's request fails late, after the new one succeeded.
  let failOld!: (reason: Error) => void;
  vi.mocked(getPushedVersion).mockImplementationOnce(
    () => new Promise((_, reject) => (failOld = reject)),
  );
  await loadPublished([{ hash: 1, marker: 'm' }]);
  await vi.waitFor(() => expect(getPushedVersion).toHaveBeenCalledOnce());
  resetPublished();
  vi.mocked(getPushedVersion).mockResolvedValueOnce({ pushedHash: 'm', tooltip: live(1) });
  await loadPublished([{ hash: 1, marker: 'm' }]);
  await vi.waitFor(() => expect(state(1, 'm')).toMatchObject({ status: 'ready' }));
  failOld(new Error('API HTTP 401: old account'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(state(1, 'm')).toMatchObject({ status: 'ready', tooltip: live(1) });
});

it('discards a load whose device-cache read outlived a reset', async () => {
  vi.mocked(getPushedVersion).mockResolvedValue({ pushedHash: 'm', tooltip: live(1) });
  const load = loadPublished([{ hash: 1, marker: 'm' }]);
  resetPublished();
  await load;
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(state(1, 'm')).toBeUndefined();
  expect(getPushedVersion).not.toHaveBeenCalled();
});

it('forgets failures when the account changes', async () => {
  vi.mocked(getPushedVersion).mockRejectedValue(new Error('API HTTP 401: sign in'));
  await loadPublished([{ hash: 1, marker: 'm' }]);
  await vi.waitFor(() => expect(state(1, 'm')).toMatchObject({ status: 'error' }));
  useAuthStore.setState({ user: { id: 9, login: 'next', role: 'editor' } });
  expect(state(1, 'm')).toBeUndefined();
  useAuthStore.setState({ user: null });
});

it('hands many answers on in few updates, and the first at once', async () => {
  vi.mocked(getPushedVersion).mockImplementation(async (hash) => ({
    pushedHash: 'm',
    tooltip: live(hash),
  }));
  const updates: number[] = [];
  const stop = usePublished.subscribe(({ byHash }) =>
    updates.push(Object.values(byHash).filter(({ status }) => status === 'ready').length),
  );
  const hashes = Array.from({ length: 400 }, (_, index) => index + 1);
  await loadPublished(hashes.map((hash) => ({ hash, marker: 'm' })));
  await vi.waitFor(() => expect(updates.at(-1)).toBe(400));
  stop();
  // The rows as loading, the first answer, and the rest at most every 100 ms: never one per row.
  expect(updates.slice(0, 2)).toEqual([0, 1]);
  expect(updates.length).toBeLessThan(40);
});

it('drops an answer that waits while the account changes or a newer marker is asked for', async () => {
  let resolveNewer!: () => void;
  vi.mocked(getPushedVersion).mockImplementation(async (hash) => ({
    pushedHash: 'm',
    tooltip: live(hash),
  }));
  const rows = [1, 2, 3].map((hash) => ({ hash, marker: 'm' }));
  await loadPublished(rows);
  // The first answer is shown; the others wait to be handed on together.
  await vi.waitFor(() => expect(state(1, 'm')).toMatchObject({ status: 'ready' }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(state(2, 'm')).toMatchObject({ status: 'loading' });
  vi.mocked(getPushedVersion).mockImplementationOnce(
    (hash) =>
      new Promise((resolve) => {
        resolveNewer = () => resolve({ pushedHash: 'n', tooltip: live(hash, 'Newer') });
      }),
  );
  await loadPublished([{ hash: 2, marker: 'n' }]);
  await vi.waitFor(() => expect(state(3, 'm')).toMatchObject({ status: 'ready' }));
  expect(state(2, 'n')).toMatchObject({ status: 'loading' });
  resolveNewer();
  await vi.waitFor(() =>
    expect(state(2, 'n')).toMatchObject({ status: 'ready', tooltip: live(2, 'Newer') }),
  );

  resetPublished();
  vi.mocked(getPushedVersion).mockImplementation(async (hash) => ({
    pushedHash: 'x',
    tooltip: live(hash),
  }));
  await loadPublished([4, 5].map((hash) => ({ hash, marker: 'x' })));
  await vi.waitFor(() => expect(state(4, 'x')).toMatchObject({ status: 'ready' }));
  resetPublished();
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(state(5, 'x')).toBeUndefined();
});
