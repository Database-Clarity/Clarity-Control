import { afterEach, expect, it, vi } from 'vitest';
import { SaveRefusal } from '../api';
import { atomicSave } from './atomicSave';
import { tooltip } from './fixtures.testSupport';

const changes = [123, 124].map((hash) => ({ hash, base: null, next: { ...tooltip, hash } }));
const parts = changes.map((change) => [change]);
const planFor = (change: (typeof changes)[number]) => ({
  proof: `proof-${change.hash}`,
  payload: JSON.stringify({ files: [{ raw: JSON.stringify(change.next) }] }),
});

vi.mock('../apiAuth', async (original) => ({
  ...(await original<typeof import('../apiAuth')>()),
  apiRequest: (path: string, init: RequestInit) => fetch(path, init),
}));
afterEach(() => vi.unstubAllGlobals());

it('replans a moved head and records the exact returned tooltips before the one landing request', async () => {
  const receipts = vi.fn(async () => {});
  const attempts: string[] = [];
  let lands = 0;
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body));
    const { searchParams } = new URL(path, 'https://worker.test');
    // Only the request that writes asks for a note, and it names every part's tooltips.
    expect(searchParams.get('keys')).toBe(input.phase === 'land' ? '123,124' : null);
    if (input.phase === 'plan') {
      attempts.push(input.attempt);
      return Response.json(planFor(input.changes[0]));
    }
    expect(input.parts).toEqual(changes.map(planFor));
    expect(receipts).toHaveBeenNthCalledWith(
      lands + 1,
      changes.map(({ next }) => next),
    );
    if (++lands === 1)
      return Response.json({ error: 'Save inputs moved; prepare the save again' }, { status: 409 });
    return Response.json({ commit: 'landed', tooltips: changes.map(({ next }) => next) });
  });

  expect(
    await atomicSave(parts, 'Save together', false, () => {}, receipts, () => {}),
  ).toMatchObject({ kind: 'saved', commit: 'landed' });
  expect(attempts).toHaveLength(4);
  expect(attempts[0]).toBe(attempts[1]);
  expect(attempts[2]).toBe(attempts[3]);
  expect(attempts[0]).not.toBe(attempts[2]);
});

it('never lands another part when a tooltip was refused', async () => {
  const receipts = vi.fn(async () => {});
  vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body));
    expect(input.phase).toBe('plan');
    if (input.changes[0].hash === 124)
      return Response.json({ error: 'Refused', details: { hash: 124 } }, { status: 422 });
    return Response.json(planFor(input.changes[0]));
  });
  await expect(
    atomicSave(parts, 'Save together', false, () => {}, receipts, () => {}),
  ).rejects.toMatchObject({ key: 124, message: 'Refused' } satisfies Partial<SaveRefusal>);
  expect(receipts).not.toHaveBeenCalled();
});
