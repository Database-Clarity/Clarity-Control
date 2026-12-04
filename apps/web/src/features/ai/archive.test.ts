import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { postArchivedProposal, type ArchivedProposal } from './archive';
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
const originalAuth = useAuthStore.getState();

const settle = async () => {
  for (let index = 0; index < 4; index++) await Promise.resolve();
};

beforeEach(() => {
  request.mockReset();
  request.mockResolvedValue(Response.json({ stored: true }, { status: 201 }));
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
afterEach(() => useAuthStore.setState(originalAuth));

describe('proposal archive post', () => {
  it('posts the row once to /ai/proposals as JSON', async () => {
    postArchivedProposal(row);
    await settle();
    expect(request).toHaveBeenCalledTimes(1);
    const [path, init] = request.mock.calls[0]!;
    expect(path).toBe('/ai/proposals');
    expect(init).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' } });
    expect(JSON.parse(String(init.body))).toEqual(row);
  });

  it('retries exactly once after a failure', async () => {
    request
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ stored: true }, { status: 201 }));
    postArchivedProposal(row);
    await settle();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('never rejects into the caller when both attempts fail', async () => {
    request.mockRejectedValue(new TypeError('offline'));
    expect(() => postArchivedProposal(row)).not.toThrow();
    await settle();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('posts nothing for anyone but the owner', async () => {
    useAuthStore.setState({
      ...originalAuth,
      user: { id: 2, login: 'bob', role: 'maintainer', ai: 'own-key' },
    });
    postArchivedProposal(row);
    await settle();
    expect(request).not.toHaveBeenCalled();
  });
});
