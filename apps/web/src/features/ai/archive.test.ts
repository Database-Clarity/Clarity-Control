import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { postArchivedProposal, sendArchivedProposals, type ArchivedProposal } from './archive';
import { useSaveNotice } from '../../services/save/notice';
import { useAuthStore } from '../../stores/auth';

const request = vi.hoisted(() => vi.fn());
vi.mock('../../services/apiAuth', () => ({ apiRequest: request }));

const row: ArchivedProposal = {
  hash: 123,
  model: 'claude-sonnet-5-5',
  guideSha: 'a'.repeat(40),
  proposed: 'New text.',
  saved: 'Saved text.',
  changes: [{ old: 'Old.', new: 'New text.', decision: 'kept', note: 'Short.' }],
  note: 'Draft note.',
};
const rows = (count: number) =>
  Array.from({ length: count }, (_, at) => ({ ...row, hash: at + 1 }));
const originalAuth = useAuthStore.getState();
const stored = () => Response.json({ stored: true }, { status: 201 });
const sentHashes = () =>
  request.mock.calls.map(([, init]) => (JSON.parse(String(init.body)) as ArchivedProposal).hash);

beforeEach(() => {
  request.mockReset();
  request.mockImplementation(async () => stored());
  useSaveNotice.getState().dismiss();
  useAuthStore.setState({
    ...originalAuth,
    user: {
      id: 117818418,
      login: 'StardustD2',
      role: 'maintainer',
      ai: 'own-key',
      aiArchive: true,
    },
  });
});
afterEach(async () => {
  // Nothing is left for the next test.
  request.mockImplementation(async () => stored());
  await sendArchivedProposals();
  await sendArchivedProposals();
  useAuthStore.setState(originalAuth);
});

describe('proposal archive post', () => {
  it('posts the row once to /ai/proposals as JSON', async () => {
    postArchivedProposal(row);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    const [path, init] = request.mock.calls[0]!;
    expect(path).toBe('/ai/proposals');
    expect(init).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' } });
    expect(JSON.parse(String(init.body))).toEqual(row);
    await sendArchivedProposals();
    await sendArchivedProposals();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('sends many rows a few at a time, each once', async () => {
    let open = 0;
    let most = 0;
    request.mockImplementation(async () => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve, 1));
      open--;
      return stored();
    });
    rows(60).forEach((one) => postArchivedProposal(one));
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(60));
    expect(most).toBe(3);
    expect(sentHashes().sort((a, b) => a - b)).toEqual(rows(60).map(({ hash }) => hash));
  });

  it('sends the records of one tooltip in their order, one after the other', async () => {
    const seen: string[] = [];
    let slow = true;
    request.mockImplementation(async (_path, init) => {
      const { hash, note } = JSON.parse(init.body) as ArchivedProposal;
      // The first request takes longest: a later record must not pass it.
      if (slow) {
        slow = false;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      seen.push(`${hash} ${note}`);
      return stored();
    });
    const kept = vi.fn();
    for (const note of ['first', 'second', 'third'])
      postArchivedProposal({ ...row, hash: 7, note }, kept);
    postArchivedProposal({ ...row, hash: 8, note: 'other' });
    await vi.waitFor(() => expect(seen).toHaveLength(4));
    expect(seen.filter((one) => one.startsWith('7'))).toEqual(['7 first', '7 second', '7 third']);
    expect(kept).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['the daily limit', async () => Response.json({ error: 'too many' }, { status: 429 })],
    ['a fault', async () => new Response('busy', { status: 503 })],
    ['no connection', () => Promise.reject(new TypeError('offline'))],
  ])('keeps every row after %s and sends it later', async (_what, answer) => {
    request.mockImplementation(answer);
    expect(() => rows(10).forEach((one) => postArchivedProposal(one))).not.toThrow();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    await sendArchivedProposals();
    // It stops at once instead of asking for every row.
    expect(request.mock.calls.length).toBeLessThanOrEqual(6);
    request.mockReset();
    request.mockImplementation(async () => stored());
    await sendArchivedProposals();
    await sendArchivedProposals();
    expect(sentHashes().sort((a, b) => a - b)).toEqual(rows(10).map(({ hash }) => hash));
    expect(useSaveNotice.getState().notice).toBeNull();
  });

  it('names a row that is refused for good, beside what Save said, and sends the others', async () => {
    useSaveNotice.getState().show('Saved 3 tooltips.');
    request.mockImplementation(async (_path, init) =>
      JSON.parse(init.body).hash === 2
        ? Response.json({ error: 'The draft is over 8 KB' }, { status: 413 })
        : stored(),
    );
    rows(3).forEach((one) => postArchivedProposal(one));
    await vi.waitFor(() =>
      expect(useSaveNotice.getState().notice).toBe(
        'Saved 3 tooltips. The AI archive refused the record of 2 (The draft is over 8 KB). The saved text is not affected.',
      ),
    );
    await sendArchivedProposals();
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('calls a row kept once it is stored, and without storage only once the Worker has it', async () => {
    request.mockRejectedValue(new Error('offline'));
    const kept = vi.fn();
    postArchivedProposal(row, kept);
    await vi.waitFor(() => expect(kept).toHaveBeenCalledTimes(1));
    const refuses = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('blocked');
    });
    const inTab = vi.fn();
    request.mockClear();
    postArchivedProposal(row, inTab);
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    await sendArchivedProposals();
    expect(inTab).not.toHaveBeenCalled();
    request.mockImplementation(async () => stored());
    await sendArchivedProposals();
    await vi.waitFor(() => expect(inTab).toHaveBeenCalledTimes(1));
    refuses.mockRestore();
  });

  it('sends an older row that waits in the tab before a newer one that was stored', async () => {
    request.mockRejectedValue(new Error('offline'));
    const refuses = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('blocked');
    });
    postArchivedProposal({ ...row, note: 'first' });
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    refuses.mockRestore();
    const kept = vi.fn();
    postArchivedProposal({ ...row, note: 'second' }, kept);
    await vi.waitFor(() => expect(kept).toHaveBeenCalled());
    await sendArchivedProposals();
    request.mockClear();
    request.mockImplementation(async () => stored());
    await vi.waitFor(async () => {
      await sendArchivedProposals();
      expect(request).toHaveBeenCalledTimes(2);
    });
    expect(
      request.mock.calls.map(
        ([, init]) => (JSON.parse(String(init.body)) as ArchivedProposal).note,
      ),
    ).toEqual(['first', 'second']);
  });

  it('posts nothing for anyone but the owner', async () => {
    useAuthStore.setState({
      ...originalAuth,
      user: { id: 2, login: 'bob', role: 'maintainer', ai: 'own-key' },
    });
    postArchivedProposal(row);
    await sendArchivedProposals();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(request).not.toHaveBeenCalled();
  });
});
