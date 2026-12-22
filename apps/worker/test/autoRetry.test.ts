import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentSaveStagePaths as savePaths, globalsInPlacePath } from '@clarity/core';
import publisherConfig from '../../../config/publisher.json';
import scheduledConfig from '../../../config/scheduled.json';
import { autoRetry, retryKickPath, stalledSaveError } from '../src/autoRetry.js';
import { scheduleTick } from '../src/schedule/lifecycle.js';
import { newUlid } from '../src/schedule/store.js';
import { Fixture, makePrivateKey } from './fixture.js';

const T0 = Date.parse('2026-12-17T08:00:00.000Z');
const minute = 60_000;
let appKey: string;
let f: Fixture;
beforeAll(async () => {
  appKey = await makePrivateKey();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  scheduledConfig.enabled = true;
  publisherConfig.enabled = true;
  f = new Fixture(appKey);
  f.env.PUBLISH_SIGNING_KEY = generateKeyPairSync('ed25519')
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();
});
afterEach(() => {
  scheduledConfig.enabled = false;
  publisherConfig.enabled = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const request = (id: string) => `publish/requests/${id}.json`;
const fence = (state: 'hold' | 'active') => ({
  [globalsInPlacePath]: {
    state,
    destination: 'converter-v2-test',
    legacyData: 'a'.repeat(40),
    legacyLive: 'b'.repeat(40),
    migratedLive: 'c'.repeat(40),
  },
});
const oldKicks = (id: string, attempts: number[]) =>
  Object.fromEntries(
    attempts.map((n) => [
      retryKickPath(id, n),
      { at: new Date(T0 - (40 - n * 10) * minute).toISOString() },
    ]),
  );
const envelope = { payload: '{}', sig: 'x' };
const bob = { id: 2, login: 'bob' };
function queuedSave(id: string, updatedAt = T0, parts = 2) {
  const files: Record<string, unknown> = {
    [savePaths.record(id)]: {
      status: 'queued',
      parts,
      requester: bob,
      updatedAt: new Date(updatedAt).toISOString(),
      envelope: { payload: '{}', sig: `${'A'.repeat(86)}==` },
    },
    [savePaths.kick(id)]: { requestId: id },
  };
  for (let part = 0; part < parts; part++) files[savePaths.part(id, part)] = 'AAAA';
  return files;
}
async function tick(at: number) {
  vi.setSystemTime(at);
  f.subrequests = 0;
  f.pipelineReads = 0;
  return scheduleTick(f.env, at);
}
const status = async (id: string) =>
  (await (await f.request(`/publish/status?opId=${id}`, 'GET', undefined, 2)).json()) as {
    operations: { status: string; stalled?: true }[];
  };

describe('idle and fresh ticks', () => {
  it('costs what the batch tick cost before when nothing waits', async () => {
    expect(await tick(T0)).toEqual({ status: 'idle' });
    expect(f.subrequests).toBe(2); // token + one GraphQL read
    expect(f.pipelineReads).toBe(0);
  });
  it('leaves a request younger than five minutes and a scheduled batch request alone', async () => {
    const batchOp = newUlid(T0 - 60 * minute);
    f.moveData({
      [request(newUlid(T0 - 4 * minute))]: envelope,
      [request(batchOp)]: envelope,
      'schedule/due.json': {
        entries: [
          {
            batchId: newUlid(T0 - 61 * minute),
            opId: batchOp,
            notBefore: '2026-12-18T08:00:00.000Z',
            claimed: false,
          },
        ],
      },
    });
    expect(await tick(T0)).toEqual({ status: 'idle' });
    expect(f.subrequests).toBe(2);
  });
  it('runs with the batch switch off, and the publisher switch off still means no I/O', async () => {
    const id = newUlid(T0 - 6 * minute);
    f.moveData({ [request(id)]: envelope });
    scheduledConfig.enabled = false;
    expect(await tick(T0)).toEqual({ status: 'off', retry: { waiting: 1, kicked: 1, failed: 0 } });
    publisherConfig.enabled = false;
    expect(await tick(T0 + 20 * minute)).toEqual({ status: 'off' });
    expect(f.subrequests).toBe(0);
  });
});

describe('publish requests', () => {
  it('kicks three times at least ten minutes apart, then status reports it stalled', async () => {
    const id = newUlid(T0 - 5 * minute);
    f.moveData({ [request(id)]: envelope });
    const commits = f.commits.length;
    expect((await tick(T0)).retry).toEqual({ waiting: 1, kicked: 1, failed: 0 });
    // token, listing read, kick read, actions token, runs, tree, commit, ref
    expect(f.subrequests).toBe(8);
    expect(f.current()[retryKickPath(id, 1)]).toEqual({
      id,
      attempt: 1,
      at: new Date(T0).toISOString(),
    });
    const commit = f.commits.at(-1) as { author: { name: string }; message: string };
    expect(commit.author.name).toBe('clarity-test[bot]');
    expect(commit.message).toBe('Retry waiting publishes and saves (1 kicked, 0 closed as failed)');
    // The gap holds: no second kick and no Actions read inside ten minutes.
    expect((await tick(T0 + 9 * minute)).retry).toEqual({ waiting: 1, kicked: 0, failed: 0 });
    expect(f.pipelineReads).toBe(0);
    expect((await status(id)).operations[0]).toEqual({ opId: id, status: 'pending' });
    expect((await tick(T0 + 10 * minute)).retry?.kicked).toBe(1);
    expect((await tick(T0 + 20 * minute)).retry?.kicked).toBe(1);
    expect(f.current()[retryKickPath(id, 3)]).toBeDefined();
    expect((await status(id)).operations[0]).toEqual({ opId: id, status: 'pending' });
    // Past its last try it is not read again.
    expect((await tick(T0 + 30 * minute)).retry).toBeUndefined();
    expect(f.commits.length).toBe(commits + 3);
    vi.setSystemTime(T0 + 30 * minute);
    expect((await status(id)).operations[0]).toEqual({
      opId: id,
      status: 'pending',
      stalled: true,
    });
    // A later run drains it: the normal outcome returns and no retry is left.
    f.moveData({ [request(id)]: undefined });
    expect((await status(id)).operations[0]).toEqual({ opId: id, status: 'unknown' });
    expect(await tick(T0 + 31 * minute)).toEqual({ status: 'idle' });
  });

  it('never kicks while a run is in progress or just queued; a long-queued run never started', async () => {
    const id = newUlid(T0 - 6 * minute);
    f.moveData({ [request(id)]: envelope });
    const iso = (at: number) => new Date(at).toISOString();
    f.pipelineRuns = [
      { status: 'completed', created_at: iso(T0 - minute) },
      { status: 'in_progress', created_at: iso(T0 - 40 * minute) },
    ];
    expect((await tick(T0)).retry).toEqual({ waiting: 1, kicked: 0, failed: 0 });
    expect(f.pipelineReads).toBe(1);
    // A browser kick a moment ago: its run is queued.
    f.pipelineRuns = [{ status: 'queued', created_at: iso(T0 - 10_000) }];
    expect((await tick(T0)).retry?.kicked).toBe(0);
    f.pipelineRuns = null; // unreadable: treated as running
    expect((await tick(T0)).retry?.kicked).toBe(0);
    expect(f.current()[retryKickPath(id, 1)]).toBeUndefined();
    f.pipelineRuns = [{ status: 'queued', created_at: iso(T0 - 11 * minute) }];
    expect((await tick(T0)).retry?.kicked).toBe(1);
  });

  it('two overlapping ticks cannot both kick (ref CAS)', async () => {
    const id = newUlid(T0 - 6 * minute);
    f.moveData({ [request(id)]: envelope });
    vi.setSystemTime(T0);
    const results = await Promise.all([scheduleTick(f.env, T0), scheduleTick(f.env, T0)]);
    const retries = results.map((result) => result.retry);
    expect(retries).toContainEqual({ waiting: 1, kicked: 1, failed: 0 });
    expect(retries).toContainEqual({ waiting: 1, kicked: 0, failed: 0, raced: true });
    expect(f.current()[retryKickPath(id, 1)]).toBeDefined();
    expect(f.current()[retryKickPath(id, 2)]).toBeUndefined();
    // The loser's next read sees the winner's kick and waits out the gap.
    expect((await tick(T0 + minute)).retry?.kicked).toBe(0);
  });

  it('leaves retries to the next tick when a due batch kick was just written', async () => {
    const id = newUlid(T0 - 6 * minute);
    f.moveData({
      [request(id)]: envelope,
      'schedule/due.json': {
        entries: [
          {
            batchId: newUlid(T0 - 60 * minute),
            opId: newUlid(T0 - 60 * minute),
            notBefore: new Date(T0 - minute).toISOString(),
            claimed: false,
          },
        ],
      },
    });
    const first = await tick(T0);
    expect(first.status).toBe('kicked');
    expect(first.retry).toBeUndefined();
    expect(f.pipelineReads).toBe(0);
    // Same window: the batch kick is a duplicate, so the retry runs (no run listed).
    const second = await tick(T0 + minute);
    expect(second).toMatchObject({ status: 'duplicate', retry: { kicked: 1 } });
  });

  it('counts the highest kick written and treats an unreadable run time as just queued', async () => {
    const id = newUlid(T0 - 45 * minute);
    f.moveData({ [request(id)]: envelope, ...oldKicks(id, [1, 3]) });
    expect((await tick(T0)).retry).toBeUndefined();
    const fresh = newUlid(T0 - 6 * minute);
    f.moveData({ [request(fresh)]: envelope });
    f.pipelineRuns = [{ status: 'queued', created_at: 'not a time' }];
    expect((await tick(T0)).retry?.kicked).toBe(0);
    expect(f.pipelineReads).toBe(1);
  });

  it('gives an older request its turn when ten newer ones used up their tries', async () => {
    const used = Array.from({ length: autoRetry.maxCandidates }, (_, i) =>
      newUlid(T0 - (45 + i) * minute),
    );
    const old = newUlid(T0 - 90 * minute);
    f.moveData({
      ...Object.fromEntries([...used, old].map((id) => [request(id), envelope])),
      ...Object.assign({}, ...used.map((id) => oldKicks(id, [1, 2, 3]))),
    });
    expect((await tick(T0)).retry).toEqual({ waiting: 1, kicked: 1, failed: 0 });
    expect(f.current()[retryKickPath(old, 1)]).toBeDefined();
    expect(f.subrequests).toBe(8);
  });

  it('kicks every due request in one commit, reading at most ten per tick', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => newUlid(T0 - (6 + i) * minute));
    f.moveData(Object.fromEntries(ids.map((id) => [request(id), envelope])));
    expect((await tick(T0)).retry).toEqual({
      waiting: autoRetry.maxCandidates,
      kicked: autoRetry.maxCandidates,
      failed: 0,
    });
    expect(f.subrequests).toBe(8);
    // Newest first.
    expect(f.current()[retryKickPath(ids[0], 1)]).toBeDefined();
    expect(f.current()[retryKickPath(ids[19], 1)]).toBeUndefined();
  });
});

describe('queued large saves', () => {
  it('kicks a queued save three times, then marks it failed so it can never land later', async () => {
    const id = newUlid(T0 - 7 * minute);
    f.moveData({ ...queuedSave(id, T0 - 5 * minute), ...fence('active') });
    for (let attempt = 0; attempt < 3; attempt++)
      expect((await tick(T0 + attempt * 10 * minute)).retry?.kicked).toBe(1);
    expect((await tick(T0 + 29 * minute)).retry).toEqual({ waiting: 1, kicked: 0, failed: 0 });
    expect((await tick(T0 + 30 * minute)).retry).toEqual({ waiting: 1, kicked: 0, failed: 1 });
    expect(f.commits.at(-1)).toMatchObject({
      message: 'Retry waiting publishes and saves (0 kicked, 1 closed as failed)',
    });
    expect(f.current()[savePaths.record(id)]).toEqual({
      requester: bob,
      updatedAt: new Date(T0 + 30 * minute).toISOString(),
      status: 'failed',
      error: stalledSaveError,
    });
    expect(f.current()[savePaths.part(id, 0)]).toBeUndefined();
    expect(f.current()[savePaths.part(id, 1)]).toBeUndefined();
    // The kick stays (deleting it would start a run); the publisher expires it with the record.
    expect(f.current()[savePaths.kick(id)]).toBeDefined();
    const answer = await f.request(`/save/stage?requestId=${id}`, 'GET', undefined, 2);
    expect(await answer.json()).toEqual({ status: 'failed', error: stalledSaveError });
    expect(await tick(T0 + 41 * minute)).toEqual({ status: 'idle' });
  });

  it('never closes a save the publisher holds for the shared-text fence', async () => {
    const id = newUlid(T0 - 40 * minute);
    f.moveData({ ...queuedSave(id, T0 - 40 * minute), ...oldKicks(id, [1, 2, 3]) });
    expect((await tick(T0)).retry).toEqual({ waiting: 1, kicked: 0, failed: 0 });
    f.moveData(fence('hold'));
    expect((await tick(T0)).retry).toEqual({ waiting: 1, kicked: 0, failed: 0 });
    expect(f.current()[savePaths.record(id)]).toMatchObject({ status: 'queued' });
    f.moveData(fence('active'));
    expect((await tick(T0)).retry?.failed).toBe(1);
  });

  it('neither kicks nor closes a held save, and kicks it again once the fence is active', async () => {
    const id = newUlid(T0 - 7 * minute);
    f.moveData(queuedSave(id, T0 - 6 * minute)); // no fence file
    expect((await tick(T0)).retry).toEqual({ waiting: 1, kicked: 0, failed: 0 });
    f.moveData(fence('hold'));
    expect((await tick(T0)).retry).toEqual({ waiting: 1, kicked: 0, failed: 0 });
    const elsewhere = fence('active');
    f.moveData({
      [globalsInPlacePath]: { ...elsewhere[globalsInPlacePath], destination: 'other-live' },
    });
    expect((await tick(T0)).retry).toEqual({ waiting: 1, kicked: 0, failed: 0 });
    expect(f.current()[retryKickPath(id, 1)]).toBeUndefined();
    expect(f.pipelineReads).toBe(0);
    f.moveData(fence('active'));
    expect((await tick(T0)).retry).toEqual({ waiting: 1, kicked: 1, failed: 0 });
    expect(f.current()[retryKickPath(id, 1)]).toBeDefined();
  });

  it('waits five minutes from queueing and ignores uploads still in progress', async () => {
    const queued = newUlid(T0 - 30 * minute);
    const uploading = newUlid(T0 - 30 * minute);
    f.moveData({
      ...queuedSave(queued, T0 - 4 * minute),
      ...fence('active'),
      [savePaths.record(uploading)]: {
        status: 'uploading',
        parts: 1,
        requester: bob,
        updatedAt: new Date(T0 - 30 * minute).toISOString(),
      },
      [savePaths.part(uploading, 0)]: 'AAAA',
    });
    expect((await tick(T0)).retry).toEqual({ waiting: 2, kicked: 0, failed: 0 });
    expect(f.pipelineReads).toBe(0);
  });

  it('a publisher run that lands the save first wins; the failed mark never lands', async () => {
    const id = newUlid(T0 - 40 * minute);
    f.moveData({
      ...queuedSave(id, T0 - 40 * minute),
      ...oldKicks(id, [1, 2, 3]),
      ...fence('active'),
    });
    const saved = {
      status: 'saved',
      requester: bob,
      updatedAt: new Date(T0).toISOString(),
      commit: 'c'.repeat(40),
      savedAt: T0,
    };
    // The run's CAS lands between the tick's read and its ref update.
    f.beforePatch = () =>
      f.moveData({
        [savePaths.record(id)]: saved,
        [savePaths.part(id, 0)]: undefined,
        [savePaths.part(id, 1)]: undefined,
      });
    expect((await tick(T0)).retry).toEqual({ waiting: 1, kicked: 0, failed: 0, raced: true });
    expect(f.current()[savePaths.record(id)]).toEqual(saved);
    expect(await tick(T0 + minute)).toEqual({ status: 'idle' });
  });
});
