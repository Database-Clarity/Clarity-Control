import { generateKeyPairSync } from 'node:crypto';
import {
  enhancedPairPublishCapability,
  enhancedPairPublishMessage,
  enhancedPublishPairs,
  globalsInPlaceCapability,
  globalsInPlacePath,
  publishMonth,
  translationBeforeDigest,
  translationEnglishDigest,
  translationExpectedDigest,
  translationPublishCapability,
  translationPublishContract,
  showcaseCategory,
  showcaseName,
  showcasePublicationCapability,
  showcaseTooltipHash,
} from '@clarity/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  batchSchema,
  canClaimPreparedBatch,
  matchesPreparationFence,
  nowMinute,
  scheduleBodyDigest,
  scheduleIntentPaths,
  schedulePreparationCapability,
  savedChangesAcknowledgementCapability,
  draftBatchStagingCapability,
  scheduledBatchStagingCapability,
  scheduleRequestSchema,
  verifyScheduleRequest,
  type Batch,
  type ScheduleRequest,
} from '@clarity/core/schedule';
import publisherConfig from '../../../config/publisher.json';
import scheduledConfig from '../../../config/scheduled.json';
import { GitHub } from '../src/github.js';
import { newUlid, switches } from '../src/schedule/store.js';
import { blobOid, Fixture, config, makePrivateKey, sha, tooltip } from './fixture.js';

const ID = '01K95H00000000000000000B01';
let RID: string;
const OTHER = '01K95H00000000000000000A02';
const path = `schedule/batches/${ID}/batch.json`;
const member = `schedule/batches/${ID}/tooltips/123.json`;
const oid = 'a'.repeat(40);
const alice = { id: 1, login: 'alice' };
const pin = { capabilities: ['scheduledBatches', schedulePreparationCapability] };
const keypair = generateKeyPairSync('ed25519');
let appKey: string;
let f: Fixture;
const storedBatch = () => batchSchema.parse(f.current()[path]);
const record = () => f.current()[scheduleIntentPaths.request(RID)] as ScheduleRequest;
const scheduleBody = () => ({
  requestId: RID,
  revision: 2,
  notBefore: nowMinute(Date.now() + 30 * 60_000),
  zone: 'Europe/Budapest',
});
const saveBody = () => ({
  requestId: RID,
  revision: 2,
  changes: [{ hash: 123, base: tooltip(), next: tooltip('updated') }],
  message: 'Stage changes',
});

it.each(['initial', 'ready recheck', 'terminal'])(
  'signs only the acknowledgement of the batch’s latest schedule refusal (%s)',
  async (origin) => {
    const original = await call('schedule', scheduleBody());
    expect(original.status).toBe(202);
    const digest = 'a'.repeat(64);
    const previousOp = RID;
    const publicationPath = `publish/requests/${previousOp}.json`;
    const logPath = `publish/log/${publishMonth(previousOp)}/${previousOp}.json`;
    const publication = { payload: 'old signed approval', sig: 'old signature' };
    f.moveData({
      '.publisher/PIN': {
        capabilities: [...pin.capabilities, savedChangesAcknowledgementCapability],
      },
      [path]: { ...storedBatch(), status: 'needs_attention', revision: 4 },
      [scheduleIntentPaths.request(RID)]: {
        ...record(),
        status: 'needs_attention',
        savedChangesDigest: digest,
        retryable: false,
      },
      ...(origin === 'initial' ? {} : { [publicationPath]: publication }),
      ...(origin === 'terminal' ? { [logPath]: { result: { status: 'published' } } } : {}),
    });
    const request = { ...scheduleBody(), requestId: newUlid(), revision: 4 };
    expect((await call('schedule', request)).status).toBe(409);
    expect(
      (await call('schedule', { ...request, savedChangesDigest: 'b'.repeat(64) })).status,
    ).toBe(409);
    const acknowledged = await call('schedule', { ...request, savedChangesDigest: digest });
    if (origin === 'terminal') {
      expect(acknowledged).toMatchObject({ status: 409, body: { error: 'Publishing started' } });
      expect(f.current()[publicationPath]).toEqual(publication);
      expect(storedBatch().opId).toBe(previousOp);
      return;
    }
    expect(acknowledged.status, acknowledged.body.error).toBe(202);
    expect(acknowledged.body.batch.opId).toBe(request.requestId);
    expect(JSON.parse(acknowledged.body.request.envelope.payload).savedChangesDigest).toBe(digest);
    if (origin === 'ready recheck') {
      expect(f.current()[publicationPath]).toBeUndefined();
      expect(f.current()[logPath]).toMatchObject({
        request: publication,
        result: { status: 'cancelled', reason: 'rescheduled' },
      });
    }
  },
);
async function call(action: string, value?: unknown, user = 1, method = 'POST') {
  const response = await f.request(`/batches/${ID}/${action}`, method, value, user);
  return {
    status: response.status,
    body: (await response.json()) as {
      batch: Batch;
      request: ScheduleRequest;
      message?: string;
      error?: string;
      savedAt?: number;
    },
  };
}
function scheduled(opId = OTHER) {
  const batch = {
    ...storedBatch(),
    status: 'scheduled' as const,
    opId,
    notBefore: nowMinute(Date.now() + 30 * 60_000),
    zone: 'UTC',
    scheduledContentRevision: 1,
  };
  f.moveData({
    [path]: batch,
    [`publish/requests/${opId}.json`]: { payload: 'old signed approval', sig: 'old signature' },
    'schedule/due.json': {
      entries: [{ batchId: ID, opId, notBefore: batch.notBefore, claimed: false }],
    },
  });
}
beforeAll(async () => {
  appKey = await makePrivateKey();
});
beforeEach(() => {
  RID = newUlid();
  scheduledConfig.enabled = true;
  publisherConfig.enabled = true;
  vi.spyOn(switches, 'preparation').mockReturnValue(true);
  f = new Fixture(appKey);
  f.env.PUBLISH_SIGNING_KEY = keypair.privateKey
    .export({ format: 'pem', type: 'pkcs8' })
    .toString();
  const batch = batchSchema.parse({
    id: ID,
    name: 'Winter',
    createdBy: alice,
    createdAt: '2026-11-01T00:00:00Z',
    revision: 2,
    contentRevision: 1,
    status: 'draft',
    notBefore: null,
    zone: null,
    opId: null,
    scheduledContentRevision: null,
    claim: null,
    result: null,
    events: [],
  });
  f.moveData({
    '.publisher/PIN': pin,
    [path]: batch,
    [member]: {
      hash: 123,
      base: tooltip(),
      baseCommit: f.dataHead,
      proposed: tooltip('upcoming'),
      updatedAt: '2026-11-01T00:00:00Z',
      updatedBy: 'alice',
    },
  });
  // The existing shared fixture has no directory-contents endpoint. Only that metadata read
  // is supplied here; authentication, GraphQL, git writes, and ref CAS use the real route.
  const original = GitHub.prototype.result;
  vi.spyOn(GitHub.prototype, 'result').mockImplementation(function (
    this: GitHub,
    url,
    method,
    value,
  ) {
    if (url.startsWith(`/contents/schedule/batches/${ID}?ref=`))
      return Promise.resolve([
        { name: 'batch.json', type: 'file', sha: 'b'.repeat(40) },
        { name: 'tooltips', type: 'dir', sha: oid },
      ]);
    return original.call(this, url, method, value);
  });
});
afterEach(() => {
  vi.useRealTimers();
  scheduledConfig.enabled = false;
  publisherConfig.enabled = false;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('durable asynchronous admission', () => {
  it.each([[2, true, 403], [1, false, 409], [1, true, 202]] as const)(
    'authorizes the frozen showcase member before schedule mutation (actor %s, capable %s)',
    async (actor, capable, status) => {
      const hash = showcaseTooltipHash;
      const sample = {
        ...tooltip('Reviewed example.'), hash,
        custom: { name: showcaseName, categoryId: showcaseCategory },
      };
      f.moveData({
        [member]: undefined,
        '.publisher/PIN': {
          capabilities: [...pin.capabilities, ...(capable ? [showcasePublicationCapability] : [])],
        },
        [`tooltips/${hash}.json`]: sample,
        [`schedule/batches/${ID}/tooltips/${hash}.json`]: {
          hash, base: sample, baseCommit: f.dataHead,
          proposed: { ...sample, text: tooltip('Queued example.').text },
          updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'alice',
        },
      });
      const head = f.dataHead;
      expect((await call('schedule', scheduleBody(), actor)).status).toBe(status);
      if (status === 202) {
        expect(storedBatch().status).toBe('preparing');
        expect(f.commits).toHaveLength(1);
        const accepted = f.dataHead;
        const retry = { revision: storedBatch().revision, requestId: RID };
        expect((await call('retry', retry, 2)).status).toBe(403);
        expect(f.dataHead).toBe(accepted);

        f.moveData({ '.publisher/PIN': pin });
        const olderPublisher = f.dataHead;
        expect((await call('retry', retry)).status).toBe(409);
        expect(f.dataHead).toBe(olderPublisher);
        expect(f.commits).toHaveLength(1);
      } else {
        expect(f.dataHead).toBe(head);
        expect(f.commits).toHaveLength(0);
        expect(record()).toBeUndefined();
      }
    },
  );
  it.each([true, false])(
    'refuses a split enhanced pair at schedule admission (preparation %s)',
    async (prep) => {
      vi.mocked(switches.preparation).mockReturnValue(prep);
      const pair = enhancedPublishPairs[1];
      const { base, enhanced } = pair;
      const baseTooltip = { ...tooltip(), hash: base };
      f.moveData({
        [member]: undefined,
        [`schedule/batches/${ID}/tooltips/${base}.json`]: {
          hash: base,
          base: baseTooltip,
          baseCommit: f.dataHead,
          proposed: { ...tooltip(`Upcoming\n\n${pair.movedBlock}`), hash: base },
          updatedAt: '2026-11-01T00:00:00Z',
          updatedBy: 'alice',
        },
        [`tooltips/${base}.json`]: baseTooltip,
        [`tooltips/${enhanced}.json`]: { ...tooltip(`import main from ${base}`), hash: enhanced },
        [`live/tooltips/${enhanced}.json`]: { ...tooltip('separate'), hash: enhanced },
      });
      const result = await call(
        'schedule',
        prep
          ? scheduleBody()
          : {
              revision: 2,
              notBefore: scheduleBody().notBefore,
              zone: 'UTC',
            },
      );
      expect(result.status).toBe(422);
      expect(result.body.error).toBe(enhancedPairPublishMessage(pair));
      expect(f.commits).toHaveLength(0);
    },
  );

  it('refuses a batch that selects both rows but composes only the new base English', async () => {
    vi.mocked(switches.preparation).mockReturnValue(false);
    const pair = enhancedPublishPairs[0];
    const { base, enhanced } = pair;
    const liveBase = { ...tooltip('Base'), hash: base };
    const liveEnhanced = { ...tooltip('Separate enhanced'), hash: enhanced };
    const savedBase = { ...tooltip(`Base\n\n${pair.movedBlock}`), hash: base };
    const translated = {
      ...liveEnhanced,
      text: { ...liveEnhanced.text, de: { ...liveEnhanced.text.en!, text: 'Probe' } },
    };
    const members = [
      [liveBase, savedBase],
      [liveEnhanced, translated],
    ] as const;
    f.moveData({
      [member]: undefined,
      '.publisher/PIN': { capabilities: [...pin.capabilities, enhancedPairPublishCapability] },
      [`tooltips/${base}.json`]: savedBase,
      [`tooltips/${enhanced}.json`]: { ...tooltip(`import main from ${base}`), hash: enhanced },
      [`live/tooltips/${base}.json`]: liveBase,
      [`live/tooltips/${enhanced}.json`]: liveEnhanced,
      ...Object.fromEntries(
        members.map(([before, proposed]) => [
          `schedule/batches/${ID}/tooltips/${before.hash}.json`,
          {
            hash: before.hash,
            base: before,
            baseCommit: f.dataHead,
            proposed,
            updatedAt: '2026-11-01T00:00:00Z',
            updatedBy: 'alice',
          },
        ]),
      ),
    });
    const result = await call('schedule', {
      revision: 2,
      notBefore: scheduleBody().notBefore,
      zone: 'UTC',
    });
    expect(result.status).toBe(422);
    expect(result.body.error).toBe(enhancedPairPublishMessage(pair));
    expect(f.commits).toHaveLength(0);
  });

  it('hands an indivisible 109,013-byte draft edit to the Action', async () => {
    const original = saveBody();
    const change = original.changes[0]!;
    const bytes = 109_013 - Buffer.byteLength(JSON.stringify(original));
    const input = {
      ...original,
      changes: [{ ...change, next: tooltip(`updated${'x'.repeat(bytes)}`) }],
    };
    const raw = JSON.stringify(input);
    expect(Buffer.byteLength(raw)).toBe(109_013);
    expect((await call('save', input)).status).toBe(202);
    expect(record().status).toBe('pending');
    expect(f.current()[scheduleIntentPaths.body(RID)]).toEqual(input);
  });

  it('keeps the byte ceiling on draft save parts the client can split', async () => {
    const input = saveBody();
    const next = tooltip('ab'.repeat(55_000));
    input.changes.push({
      hash: 124,
      base: { ...tooltip(), hash: 124 },
      next: { ...next, hash: 124 },
    });
    expect((await call('save', input)).status).toBe(413);
    expect(f.current()[scheduleIntentPaths.request(RID)]).toBeUndefined();
  });

  it('keeps a draft staging fence after an admitted part settles', async () => {
    const id = newUlid();
    f.moveData({
      '.publisher/PIN': { capabilities: [...pin.capabilities, draftBatchStagingCapability] },
    });
    const first = await call('save', { ...saveBody(), draftStaging: { id, finish: false } });
    expect(first.status).toBe(202);
    expect(first.body.batch.draftStaging).toMatchObject({ id, ownerId: alice.id });
    const draft = { ...storedBatch(), status: 'draft', revision: 4, preparation: null };
    f.moveData({ [path]: draft });
    RID = newUlid();
    const schedule = await call('schedule', { ...scheduleBody(), revision: 4 });
    expect(schedule).toMatchObject({
      status: 409,
      body: { error: expect.stringMatching(/Finish saving/) },
    });
    const unrelated = await call('save', { ...saveBody(), revision: 4 });
    expect(unrelated.status).toBe(409);
    expect(
      (await call('save', { ...saveBody(), revision: 4, draftStaging: { id, finish: true } }))
        .status,
    ).toBe(202);
  });

  it('abandons an expired draft sequence without touching its accepted members', async () => {
    const previous = f.current()[member];
    f.moveData({
      '.publisher/PIN': { capabilities: [...pin.capabilities, draftBatchStagingCapability] },
      [path]: {
        ...storedBatch(),
        draftStaging: {
          id: newUlid(),
          ownerId: 2,
          updatedAt: new Date(Date.now() - 90_000_000).toISOString(),
        },
      },
    });
    expect((await call('schedule', scheduleBody())).status).toBe(202);
    expect(storedBatch().draftStaging).toBeUndefined();
    expect(f.current()[member]).toEqual(previous);
  });

  it('signs staged scheduled edits without changing the accepted schedule or its due operation', async () => {
    scheduled();
    f.moveData({
      '.publisher/PIN': { capabilities: [...pin.capabilities, scheduledBatchStagingCapability] },
    });
    const batch = storedBatch();
    const liveRequest = f.current()[`publish/requests/${OTHER}.json`];
    const due = f.current()['schedule/due.json'];
    const placed = await call('stage', { ...saveBody(), part: 0 });
    expect(placed.status).toBe(200);
    expect(storedBatch()).toEqual(batch);
    const source = f.dataHead;
    const finish = { requestId: RID, revision: 2, finish: true };
    const finalized = await call('stage', finish);
    expect(finalized.status).toBe(202);
    const publicKey = await crypto.subtle.importKey(
      'spki',
      keypair.publicKey.export({ type: 'spki', format: 'der' }),
      'Ed25519',
      false,
      ['verify'],
    );
    const { intent } = await verifyScheduleRequest(
      record(),
      new TextEncoder().encode(JSON.stringify(finish)),
      publicKey,
      { repo: 'test-org/scratch', dataBranch: f.env.DATA_BRANCH, liveBranch: f.env.LIVE_BRANCH },
    );
    expect(intent).toMatchObject({
      sourceCommit: source,
      kind: 'save',
      scheduledParts: 1,
      requestId: RID,
    });
    expect(storedBatch()).toEqual(batch);
    expect(f.current()[`publish/requests/${OTHER}.json`]).toEqual(liveRequest);
    expect(f.current()['schedule/due.json']).toEqual(due);
  });

  it('rejects staged upload and finalization after the accepted operation was claimed', async () => {
    scheduled();
    f.moveData({
      '.publisher/PIN': { capabilities: [...pin.capabilities, scheduledBatchStagingCapability] },
    });
    expect((await call('stage', { ...saveBody(), part: 0 })).status).toBe(200);
    f.moveData({
      [path]: {
        ...storedBatch(),
        status: 'publishing',
        claim: { opId: OTHER, claimedAt: new Date().toISOString() },
      },
    });
    for (const request of [
      { ...saveBody(), part: 1 },
      { requestId: RID, revision: 2, finish: true },
    ]) {
      expect(await call('stage', request)).toMatchObject({
        status: 409,
        body: { error: 'Batch published before these edits landed' },
      });
    }
    expect(f.current()[scheduleIntentPaths.request(RID)]).toBeUndefined();
  });

  it.each([100, 400, 1000])('admits a schedule with %i members as one request', async (count) => {
    const value = f.current()[member];
    f.moveData(
      Object.fromEntries(
        Array.from({ length: count - 1 }, (_, i) => [
          `schedule/batches/${ID}/tooltips/${2000 + i}.json`,
          value,
        ]),
      ),
    );
    const reply = await call('schedule', scheduleBody());
    expect(reply.status).toBe(202);
    expect(reply.body.request).toMatchObject({ batchId: ID, requestId: RID, status: 'pending' });
    expect(f.commits).toHaveLength(1);
    expect(f.subrequests).toBeLessThan(50);
  });
  it('admits schedules and Retry with only the active shared text capability', async () => {
    const fence = {
      destination: f.env.LIVE_BRANCH,
      legacyData: oid,
      legacyLive: oid,
      migratedLive: oid,
      state: 'active',
    };
    f.moveData({ 'globals/sync.json': { version: 1 }, [globalsInPlacePath]: fence });
    const head = f.dataHead;
    expect((await call('schedule', scheduleBody())).status).toBe(409);
    expect(f.dataHead).toBe(head);
    f.moveData({
      '.publisher/PIN': { capabilities: [...pin.capabilities, globalsInPlaceCapability] },
    });
    expect((await call('schedule', scheduleBody())).status).toBe(202);
    expect((await call('retry', { revision: 3, requestId: RID })).status).toBe(202);
    expect(f.kicks.size).toBe(1);
  });
  it.each(['request', 'log'])(
    'refuses a schedule requestId already used by a publication %s',
    async (kind) => {
      const collision =
        kind === 'request'
          ? `publish/requests/${RID}.json`
          : `publish/log/${publishMonth(RID)}/${RID}.json`;
      f.moveData({ [collision]: { opaque: 'Only its OID is needed' } });
      const head = f.dataHead;
      expect((await call('schedule', scheduleBody())).status).toBe(409);
      expect(f.dataHead).toBe(head);
      expect(record()).toBeUndefined();
    },
  );
  it.each([-2, 2])('rejects a new schedule ID %s days from now', async (days) => {
    const body = { ...scheduleBody(), requestId: newUlid(Date.now() + days * 86_400_000) };
    expect((await call('schedule', body)).status).toBe(400);
    expect(f.commits).toHaveLength(0);
  });
  it('replays an admitted schedule after its creation window has passed', async () => {
    const body = scheduleBody();
    expect((await call('schedule', body)).status).toBe(202);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    expect((await call('schedule', body)).status).toBe(202);
    expect(f.commits).toHaveLength(1);
  });
  it('fences a publication-ID collision introduced during a ref race', async () => {
    const collision = `publish/requests/${RID}.json`;
    f.beforePatch = () => f.moveData({ [collision]: { doNotOverwrite: true } });
    expect((await call('schedule', scheduleBody())).status).toBe(409);
    expect(record()).toBeUndefined();
    expect(f.current()[collision]).toEqual({ doNotOverwrite: true });
  });
  it('archives legacy histories atomically and leaves a malformed advisory index untouched', async () => {
    const events = Array.from({ length: 200 }, (_, revision) => ({
      at: '2026-11-01T00:00:00Z',
      by: alice,
      action: 'save' as const,
      revision,
      contentRevision: 1,
    }));
    f.moveData({
      [path]: { ...storedBatch(), events },
      'schedule/index.json': { ignored: 'advisory only' },
    });
    expect((await call('schedule', scheduleBody())).status).toBe(202);
    expect(storedBatch().events).toHaveLength(20);
    expect(f.current()[`schedule/batches/${ID}/events/00000000.json`]).toEqual({
      events: events.slice(0, 181),
    });
    expect(storedBatch().events.slice(0, 19)).toEqual(events.slice(181));
    expect(f.current()['schedule/index.json']).toEqual({ ignored: 'advisory only' });
  });
  it.each(['schedule', 'save'] as const)(
    'queues %s without reading or validating member bodies',
    async (action) => {
      f.moveData({ [member]: { deliberately: 'invalid member, must be read only offline' } });
      const source = f.dataHead;
      const body = action === 'schedule' ? scheduleBody() : saveBody();
      const response = await call(action, body);
      expect(response.status).toBe(202);
      expect(response.body.message).toBe(
        action === 'schedule' ? 'Schedule requested' : 'Save queued',
      );
      expect(response.body.savedAt).toBeUndefined();
      expect(storedBatch()).toMatchObject({
        status: 'preparing',
        revision: 3,
        contentRevision: 1,
        preparation: {
          requestId: RID,
          kind: action,
          returnStatus: action === 'schedule' ? 'scheduled' : 'draft',
        },
        preparedRequestId: null,
      });
      expect(f.current()[member]).toEqual({
        deliberately: 'invalid member, must be read only offline',
      });
      const publicKey = await crypto.subtle.importKey(
        'spki',
        keypair.publicKey.export({ type: 'spki', format: 'der' }),
        'Ed25519',
        false,
        ['verify'],
      );
      const verified = await verifyScheduleRequest(
        record(),
        new TextEncoder().encode(JSON.stringify(body)),
        publicKey,
        { repo: 'test-org/scratch', dataBranch: f.env.DATA_BRANCH, liveBranch: f.env.LIVE_BRANCH },
      );
      expect(verified.intent).toMatchObject({
        sourceCommit: source,
        memberTreeOid: oid,
        requester: alice,
        expectedRevision: 2,
        contentRevision: 1,
      });
      expect(
        Object.keys(f.current()).filter((name) => name.startsWith('publish/requests/')),
      ).toEqual([]);
      const queries = vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).endsWith('/graphql'))
        .map(([, init]) => JSON.parse(String(init?.body)).variables);
      expect(queries).toHaveLength(1);
      expect(Object.values(queries[0])).not.toContain(member);
      expect(Object.values(queries[0])).not.toContain('live/pushed.json');
      expect(Object.values(queries[0])).not.toContain('schedule/index.json');
      const writes = vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).endsWith('/git/trees'))
        .map(([, init]) => JSON.parse(String(init?.body)));
      expect(
        writes[0].tree.find(
          (entry: { path: string }) => entry.path === scheduleIntentPaths.body(RID),
        ).content,
      ).toBe(JSON.stringify(body));
    },
  );
  it('keeps exact UTF-8 byte identity and rejects body/source/target tampering', async () => {
    const body = saveBody();
    await call('save', body);
    const key = await crypto.subtle.importKey(
      'spki',
      keypair.publicKey.export({ type: 'spki', format: 'der' }),
      'Ed25519',
      false,
      ['verify'],
    );
    const bytes = new TextEncoder().encode(JSON.stringify(body));
    const target = {
      repo: 'test-org/scratch',
      dataBranch: f.env.DATA_BRANCH,
      liveBranch: f.env.LIVE_BRANCH,
    };
    await expect(
      verifyScheduleRequest(
        record(),
        new TextEncoder().encode(JSON.stringify(body) + ' '),
        key,
        target,
      ),
    ).rejects.toThrow('signed intent');
    await expect(
      verifyScheduleRequest(record(), bytes, key, { ...target, liveBranch: 'other' }),
    ).rejects.toThrow('signed intent');
    const tampered = structuredClone(record());
    tampered.envelope.payload = tampered.envelope.payload.replace(oid, 'c'.repeat(40));
    await expect(verifyScheduleRequest(tampered, bytes, key, target)).rejects.toThrow('signature');
    await expect(
      verifyScheduleRequest({ ...record(), requesterId: 2 }, bytes, key, target),
    ).rejects.toThrow('signed intent');
    expect(await scheduleBodyDigest(bytes)).toBe(record().bodyDigest);
  });
  it('replays identical pending and completed requests, rejects changed input, and blocks another mutation', async () => {
    const body = saveBody();
    await call('save', body);
    const head = f.dataHead;
    expect((await call('save', body)).status).toBe(202);
    expect(f.dataHead).toBe(head);
    expect((await call('save', { ...body, message: 'Different' })).status).toBe(409);
    expect((await call('save', { ...body, requestId: OTHER, revision: 3 })).status).toBe(409);
    f.moveData({
      [path]: { ...storedBatch(), status: 'draft', preparation: null },
      [scheduleIntentPaths.request(RID)]: {
        ...record(),
        status: 'completed',
        result: { revision: 4, contentRevision: 2, status: 'draft' },
      },
    });
    expect((await call('save', body)).body.request.status).toBe('completed');
    const completed = await f.request(`/batches/${ID}/status?requestId=${RID}`, 'GET');
    expect(completed.status).toBe(200);
    expect(
      ((await completed.json()) as { request: ScheduleRequest }).request.result?.revision,
    ).toBe(4);
  });
  it('reconciles a successful CAS whose response was lost', async () => {
    const commit = GitHub.prototype.commit;
    vi.spyOn(GitHub.prototype, 'commit').mockImplementationOnce(async function (
      this: GitHub,
      ...args
    ) {
      await commit.apply(this, args);
      throw new Error('Lost response');
    });
    expect((await call('save', saveBody())).status).toBe(202);
    expect(f.commits).toHaveLength(1);
  });
  it('keeps the signed source unchanged through an unrelated ref race', async () => {
    const source = f.dataHead;
    f.beforePatch = () => f.moveData({ 'unrelated.json': { unchanged: true } });
    expect((await call('schedule', scheduleBody())).status).toBe(202);
    expect(JSON.parse(record().envelope.payload).sourceCommit).toBe(source);
    expect(f.commits).toHaveLength(2);
  });
  it('does not acknowledge a never-durable CAS', async () => {
    f.patchRaces = 4;
    expect((await call('save', saveBody())).status).toBe(409);
    expect(record()).toBeUndefined();
    expect(storedBatch().status).toBe('draft');
  });
  it('refuses old capabilities, missing signing key, disabled activation, and role loss', async () => {
    f.moveData({ '.publisher/PIN': { capabilities: ['scheduledBatches'] } });
    expect((await call('save', saveBody())).status).toBe(422);
    f.moveData({ '.publisher/PIN': pin });
    delete f.env.PUBLISH_SIGNING_KEY;
    expect((await call('save', saveBody())).status).toBe(503);
    f.env.PUBLISH_SIGNING_KEY = keypair.privateKey
      .export({ format: 'pem', type: 'pkcs8' })
      .toString();
    expect((await call('schedule', scheduleBody(), 4)).status).toBe(403);
    expect((await call('save', saveBody(), 3)).status).toBe(403);
    vi.mocked(switches.preparation).mockReturnValue(false);
    // The old strict API remains live, so a new-contract request is not silently queued.
    expect((await call('save', saveBody())).status).toBe(400);
    expect(record()).toBeUndefined();
  });
  it('bounds request bytes and counts before any commit', async () => {
    expect((await call('save', { ...saveBody(), message: 'x'.repeat(300 * 1024) })).status).toBe(
      413,
    );
    expect(
      (
        await call('save', {
          ...saveBody(),
          changes: Array.from({ length: 16 }, (_, hash) => ({ hash, base: null, next: null })),
        })
      ).status,
    ).toBe(400);
    expect((await call('schedule', { ...scheduleBody(), zone: 'Not/AZone' })).status).toBe(400);
    expect(
      (await call('schedule', { ...scheduleBody(), notBefore: nowMinute(Date.now()) })).status,
    ).toBe(422);
    expect(f.commits).toHaveLength(0);
  });
  it('restricts translator additions and scheduled-save count', async () => {
    expect(
      (
        await call(
          'save',
          {
            ...saveBody(),
            changes: [{ hash: 456, base: null, next: { ...tooltip(), hash: 456 } }],
          },
          4,
        )
      ).status,
    ).toBe(403);
    scheduled();
    expect(
      (
        await call('save', {
          ...saveBody(),
          changes: Array.from({ length: 11 }, (_, hash) => ({
            hash,
            base: null,
            next: { ...tooltip(), hash },
          })),
        })
      ).status,
    ).toBe(422);
  });
  it('withdraws scheduled publication atomically, preserving signed approval and due recovery', async () => {
    scheduled();
    expect((await call('save', saveBody())).status).toBe(202);
    expect(f.current()[`publish/requests/${OTHER}.json`]).toBeUndefined();
    expect(f.current()[scheduleIntentPaths.publication(ID)]).toEqual({
      payload: 'old signed approval',
      sig: 'old signature',
    });
    expect(storedBatch()).toMatchObject({
      status: 'preparing',
      opId: OTHER,
      preparation: { returnStatus: 'scheduled' },
    });
    expect(canClaimPreparedBatch(storedBatch(), RID)).toBe(false);
  });

  it.each([false, true])(
    'keeps a schedule operation ID reserved when a translator tries to publish it (Upcoming save=%s)',
    async (upcomingSave) => {
      const live = tooltip();
      const de = {
        text: 'Deutsche Beschreibung',
        updatedBy: 'dan',
        updatedAt: new Date().toISOString(),
        sourceUpdatedAt: live.text.en!.updatedAt,
      };
      const destination = f.env.LIVE_BRANCH;
      f.env.TRANSLATION_PUBLISH = '1';
      f.moveData({
        '.publisher/PIN': {
          capabilities: [
            ...pin.capabilities,
            globalsInPlaceCapability,
            translationPublishCapability,
          ],
        },
        [globalsInPlacePath]: {
          state: 'active',
          destination,
          legacyLive: sha(100),
          legacyData: sha(101),
          migratedLive: sha(102),
        },
        'live/translation-roots.json': {
          destination,
          liveCommit: f.liveHead,
          roots: { 123: blobOid(live) },
        },
        'live/tooltips/123.json': live,
        'tooltips/123.json': { ...live, text: { ...live.text, de } },
      });
      const draft = storedBatch();
      expect((await call('schedule', scheduleBody())).status).toBe(202);
      expect(storedBatch()).toMatchObject({ status: 'preparing', opId: RID });
      expect(JSON.parse(record().envelope.payload).kind).toBe('schedule');

      if (upcomingSave) {
        // Stand in for the Action making the batch scheduled while retaining its reservation.
        f.moveData({ [path]: draft });
        scheduled(RID);
        const base = tooltip('upcoming');
        expect(
          (
            await call(
              'save',
              {
                ...saveBody(),
                requestId: newUlid(),
                changes: [{ hash: 123, base, next: { ...base, text: { ...base.text, de } } }],
              },
              4,
            )
          ).status,
        ).toBe(202);
        expect(storedBatch()).toMatchObject({ status: 'preparing', opId: RID });
        expect(f.current()[scheduleIntentPaths.publication(ID)]).toBeDefined();
      }

      const status = await call('status', undefined, 4, 'GET');
      expect(status.status).toBe(202);
      const opId = status.body.batch.opId!;
      expect(opId).toBe(RID);
      const queuePath = `publish/requests/${opId}.json`;
      const reservation = record();
      const head = f.dataHead;
      expect(f.current()[queuePath]).toBeUndefined();
      const scoped = {
        opId,
        scope: 'translations',
        rows: [
          {
            kind: 'tooltip',
            hash: 123,
            lang: 'de',
            expected: await translationExpectedDigest(de),
            english: await translationEnglishDigest(live.text.en!),
            before: await translationBeforeDigest(undefined),
            effects: 'e'.repeat(64),
          },
        ],
      };
      const publish = () =>
        f.request(`/publish?contract=${translationPublishContract}`, 'POST', scoped, 4);
      const response = await publish();
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: 'opId already names another publish intent' });
      expect(f.dataHead).toBe(head);
      expect(record()).toEqual(reservation);
      expect(f.current()[queuePath]).toBeUndefined();

      const scheduledRequest = { payload: JSON.stringify({ kind: 'batch', opId }), sig: 'signed' };
      f.moveData({ [queuePath]: scheduledRequest });
      expect((await publish()).status).toBe(409);
      expect(f.current()[queuePath]).toEqual(scheduledRequest);
    },
  );
});

describe('preparation cancellation, retry, and claim fences', () => {
  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])(
    'cancels with compact history only on a compatible PIN (pending=%s, capable=%s)',
    async (pending, capable) => {
      if (capable)
        f.moveData({
          '.publisher/PIN': {
            capabilities: [...pin.capabilities, scheduledBatchStagingCapability],
          },
        });
      if (pending) expect((await call('schedule', scheduleBody())).status).toBe(202);
      expect((await call('cancel', { revision: storedBatch().revision })).status).toBe(200);
      expect(storedBatch().memberHashes).toEqual(capable ? [123] : undefined);
      if (!capable) expect(f.current()[path]).not.toHaveProperty('memberHashes');
    },
  );
  it.each(['unschedule', 'cancel'] as const)(
    'writes the withdrawn publication tombstone on %s of a scheduled save',
    async (action) => {
      scheduled();
      expect((await call('save', saveBody())).status).toBe(202);
      expect((await call(action, { revision: 3 })).status).toBe(200);
      expect(f.current()[`publish/log/${publishMonth(OTHER)}/${OTHER}.json`]).toMatchObject({
        request: { payload: 'old signed approval', sig: 'old signature' },
        result: { status: 'cancelled', reason: action },
      });
    },
  );
  it('terminally logs the old publication in the reschedule admission CAS', async () => {
    scheduled();
    expect((await call('schedule', scheduleBody())).status).toBe(202);
    expect(storedBatch().opId).toBe(RID);
    expect(f.current()[`publish/log/${publishMonth(OTHER)}/${OTHER}.json`]).toMatchObject({
      result: { status: 'cancelled', reason: 'rescheduled' },
    });
    expect(f.current()[`publish/requests/${OTHER}.json`]).toBeUndefined();
  });
  it('restores a failed schedule due entry only on authenticated retry', async () => {
    expect((await call('schedule', scheduleBody())).status).toBe(202);
    const batch = storedBatch();
    f.moveData({
      [path]: { ...batch, status: 'needs_attention' },
      [scheduleIntentPaths.request(RID)]: {
        ...record(),
        status: 'needs_attention',
        retryable: true,
      },
      'schedule/due.json': { entries: [] },
    });
    expect((await call('retry', { revision: 3, requestId: RID }, 3)).status).toBe(403);
    expect(f.current()['schedule/due.json']).toEqual({ entries: [] });
    expect((await call('retry', { revision: 3, requestId: RID })).status).toBe(202);
    expect(f.current()['schedule/due.json']).toEqual({
      entries: [{ batchId: ID, opId: RID, notBefore: batch.notBefore, claimed: false }],
    });
  });
  it.each([null, {}, { hash: 123 }, { hash: 999, text: {} }, { hash: 123, text: { de: null } }])(
    'rejects shallow-invalid translator saves before withdrawing a schedule (%j)',
    async (next) => {
      scheduled();
      const head = f.dataHead;
      expect(
        (await call('save', { ...saveBody(), changes: [{ hash: 123, base: tooltip(), next }] }, 4))
          .status,
      ).toBe(400);
      expect(f.dataHead).toBe(head);
      expect(f.current()[`publish/requests/${OTHER}.json`]).toBeDefined();
      expect(storedBatch().status).toBe('scheduled');
    },
  );
  it.each([
    [1, 'needs_attention'],
    [2, 'needs_attention'],
    [4, 'keep_scheduled'],
  ] as const)(
    'signs the owner failure policy for role holder %s',
    async (user, onValidationFailure) => {
      scheduled();
      expect((await call('save', saveBody(), user)).status).toBe(202);
      expect(JSON.parse(record().envelope.payload)).toMatchObject({
        kind: 'save',
        returnStatus: 'scheduled',
        onValidationFailure,
      });
    },
  );
  it('does not let an editor select the translator failure policy', async () => {
    scheduled();
    expect(
      (await call('save', { ...saveBody(), onValidationFailure: 'keep_scheduled' })).status,
    ).toBe(400);
    expect(f.commits).toHaveLength(0);
  });
  it('exposes a translator save failure while the offline-restored accepted schedule stays claimable', async () => {
    scheduled();
    f.moveData({ [path]: { ...storedBatch(), preparedRequestId: OTHER } });
    const accepted = storedBatch();
    const originalMember = structuredClone(f.current()[member]);
    expect((await call('save', saveBody(), 4)).status).toBe(202);
    const pending = record();
    const failed = scheduleRequestSchema.parse({
      ...pending,
      status: 'failed',
      reasons: [{ hash: 123, reason: 'Invalid translation number token' }],
    });
    // Simulate only B's contract output; this is not an execution of its future materializer.
    f.moveData({
      [path]: {
        ...accepted,
        revision: 4,
        preparation: null,
        lastPreparationFailure: {
          requestId: RID,
          at: failed.updatedAt,
          reason: failed.reasons![0].reason,
        },
      },
      [scheduleIntentPaths.request(RID)]: failed,
      [`publish/requests/${OTHER}.json`]: f.current()[scheduleIntentPaths.publication(ID)],
    });
    const response = await f.request(`/batches/${ID}/status?requestId=${RID}`, 'GET', undefined, 2);
    const status = (await response.json()) as {
      request: ScheduleRequest;
      batch: Batch;
      savedAt?: number;
    };
    expect(response.status).toBe(200);
    expect(status.request.status).toBe('failed');
    expect(status.request.result).toBeUndefined();
    expect(status.savedAt).toBeUndefined();
    expect(status.batch.lastPreparationFailure?.reason).toBe('Invalid translation number token');
    expect(canClaimPreparedBatch(status.batch, OTHER)).toBe(true);
    expect(matchesPreparationFence(status.batch, pending)).toBe(false);
    expect(f.current()[member]).toEqual(originalMember);
    expect(f.current()['schedule/due.json']).toEqual({
      entries: [{ batchId: ID, opId: OTHER, notBefore: accepted.notBefore, claimed: false }],
    });
    expect(scheduleRequestSchema.safeParse({ ...failed, reasons: [] }).success).toBe(false);
    expect(
      scheduleRequestSchema.safeParse({
        ...failed,
        result: { revision: 4, contentRevision: 1, status: 'scheduled' },
      }).success,
    ).toBe(false);
  });
  it.each([
    ['cancel', true],
    ['cancel', false],
    ['unschedule', true],
    ['unschedule', false],
  ] as const)('clears the ready fence on %s (activation=%s)', async (action, enabled) => {
    scheduled();
    f.moveData({ [path]: { ...storedBatch(), preparedRequestId: RID } });
    vi.mocked(switches.preparation).mockReturnValue(enabled);
    expect((await call(action, { revision: 2 })).status).toBe(200);
    expect(storedBatch()).toMatchObject({
      status: action === 'cancel' ? 'cancelled' : 'draft',
      preparedRequestId: null,
      opId: null,
    });
    expect(f.current()[`publish/requests/${OTHER}.json`]).toBeUndefined();
  });
  it.each(['pending', 'needs_attention'] as const)(
    'refuses schedule retry after the requester is downgraded to translator (%s)',
    async (status) => {
      await call('schedule', scheduleBody());
      f.moveData({
        'config/permissions.json': {
          users: {
            ...config.users,
            '1': { login: 'alice', role: 'translator', languages: ['de'] },
          },
        },
        [path]: {
          ...storedBatch(),
          status: status === 'pending' ? 'preparing' : 'needs_attention',
        },
        [scheduleIntentPaths.request(RID)]: { ...record(), status, retryable: true },
      });
      const head = f.dataHead;
      expect((await call('retry', { revision: 3, requestId: RID })).status).toBe(403);
      expect(f.dataHead).toBe(head);
      expect(record().attempt).toBe(1);
    },
  );
  it.each(['retry', 'cancel'] as const)('reconciles a lost %s response', async (action) => {
    await call('save', saveBody());
    if (action === 'retry')
      f.moveData({
        [path]: { ...storedBatch(), status: 'needs_attention' },
        [scheduleIntentPaths.request(RID)]: {
          ...record(),
          status: 'needs_attention',
          retryable: true,
        },
      });
    const commit = GitHub.prototype.commit;
    vi.spyOn(GitHub.prototype, 'commit').mockImplementationOnce(async function (
      this: GitHub,
      ...args
    ) {
      await commit.apply(this, args);
      throw new Error('Lost response');
    });
    const response = await call(
      action,
      action === 'retry' ? { revision: 3, requestId: RID } : { revision: 3 },
    );
    expect(response.status).toBe(action === 'retry' ? 202 : 200);
    expect(f.commits).toHaveLength(2);
  });
  it.each(['unschedule', 'cancel'])(
    '%s fences late results and works with activation off',
    async (action) => {
      await call('schedule', scheduleBody());
      const pending = record();
      expect(matchesPreparationFence(storedBatch(), pending)).toBe(true);
      vi.mocked(switches.preparation).mockReturnValue(false);
      expect((await call(action, { revision: 3 })).status).toBe(200);
      expect(storedBatch().status).toBe(action === 'cancel' ? 'cancelled' : 'draft');
      expect(record().status).toBe('cancelled');
      expect(matchesPreparationFence(storedBatch(), pending)).toBe(false);
      expect(f.current()['schedule/due.json']).toEqual({ entries: [] });
      expect(f.current()[scheduleIntentPaths.body(RID)]).toEqual(scheduleBody());
    },
  );
  it('retries only infrastructure failure, preserves source, and fences the earlier attempt', async () => {
    await call('save', saveBody());
    const pending = record();
    f.moveData({
      [path]: { ...storedBatch(), status: 'needs_attention' },
      [scheduleIntentPaths.request(RID)]: {
        ...record(),
        status: 'needs_attention',
        retryable: true,
        reasons: [{ reason: 'Runner failed' }],
      },
    });
    const status = await call('status', undefined, 1, 'GET');
    expect(status.body.request.reasons).toEqual([{ reason: 'Runner failed' }]);
    expect((await call('retry', { revision: 3, requestId: RID })).status).toBe(202);
    expect(record().envelope).toEqual(pending.envelope);
    expect(record().attempt).toBe(2);
    expect(matchesPreparationFence(storedBatch(), pending)).toBe(false);
    expect(matchesPreparationFence(storedBatch(), record())).toBe(true);
    const head = f.dataHead;
    expect((await call('retry', { revision: 3, requestId: RID })).status).toBe(202);
    expect(f.dataHead).toBe(head);
  });
  it.each([1, 2, 3])(
    'refuses aggregate %i members once globals exist, before any write',
    async (hash) => {
      const aggregate = { ...tooltip(), hash };
      const body = { ...saveBody(), changes: [{ hash, base: aggregate, next: aggregate }] };
      f.moveData({ 'globals/sync.json': { version: 1 } });
      f.moveData({
        '.publisher/PIN': {
          capabilities: [
            ...pin.capabilities,
            'globalsRelease',
            'globalsExportsV1',
            'scheduledGlobalsV1',
          ],
        },
      });
      const head = f.dataHead;
      const refused = await call('save', body);
      expect(refused.status).toBe(409);
      expect(refused.body.error).toBe(
        'Use global entry mutations; Sync pending protection is required',
      );
      expect(f.dataHead).toBe(head);
      f.moveData({ 'globals/sync.json': undefined });
      expect((await call('save', body)).status).toBe(202);
    },
  );
  it.each([true, false])(
    'refuses scheduling ordinary consumers once globals exist (preparation %s)',
    async (preparation) => {
      vi.mocked(switches.preparation).mockReturnValue(preparation);
      // Partial bootstrap: any globals metadata fails closed.
      f.moveData({ 'globals/sync.json': { version: 1 } });
      const head = f.dataHead;
      // The synchronous routes take the same bodies without a requestId.
      const strip = <T extends { requestId: string }>({ requestId, ...rest }: T) =>
        preparation ? { requestId, ...rest } : rest;
      const refused = await call('schedule', strip(scheduleBody()));
      expect(refused.status).toBe(409);
      expect(refused.body.error).toBe(
        preparation
          ? 'Complete the shared text migration before scheduling.'
          : 'Scheduling is not available while global entries exist',
      );
      expect(f.dataHead).toBe(head);
      // A sync save merges against the member's proposal, so base it on that proposal.
      const edit = {
        hash: 123,
        base: tooltip('upcoming'),
        next: tooltip('again', '2026-10-02T00:00:00Z'),
      };
      const draft = await call('save', strip({ ...saveBody(), changes: [edit] }));
      expect([draft.status, draft.body.error]).toEqual([preparation ? 202 : 200, undefined]);
    },
  );
  it('refuses a synchronous save into a scheduled batch once globals exist', async () => {
    vi.mocked(switches.preparation).mockReturnValue(false);
    scheduled();
    f.moveData({ 'globals/sync.json': { version: 1 } });
    const body: Record<string, unknown> = { ...saveBody(), revision: 2 };
    delete body.requestId;
    const refused = await call('save', body);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('Scheduling is not available while global entries exist');
  });
  it('refuses a scheduling Retry once globals exist, pending or needing attention', async () => {
    expect((await call('schedule', scheduleBody())).status).toBe(202);
    f.moveData({ 'globals/sync.json': { version: 1 } });
    const pending = await call('retry', { revision: 3, requestId: RID });
    expect([pending.status, pending.body.error]).toEqual([
      409,
      'Complete the shared text migration before scheduling.',
    ]);
    expect(f.kicks.size).toBe(0);
    f.moveData({
      [path]: { ...storedBatch(), status: 'needs_attention' },
      [scheduleIntentPaths.request(RID)]: {
        ...record(),
        status: 'needs_attention',
        retryable: true,
      },
      'schedule/due.json': { entries: [] },
    });
    const head = f.dataHead;
    expect((await call('retry', { revision: 3, requestId: RID })).status).toBe(409);
    expect(f.dataHead).toBe(head);
    expect(f.current()['schedule/due.json']).toEqual({ entries: [] });
  });
  it('kicks the existing pipeline once per minute on Retry of a still-pending request', async () => {
    expect((await call('save', saveBody())).status).toBe(202);
    const head = f.dataHead;
    expect((await call('retry', { revision: 3, requestId: RID }, 3)).status).toBe(403);
    expect((await call('retry', { revision: 3, requestId: RID }, 4)).status).toBe(403);
    expect(f.kicks.size).toBe(0);
    expect((await call('retry', { revision: 3, requestId: RID }, 2)).status).toBe(202);
    expect((await call('retry', { revision: 3, requestId: RID })).status).toBe(202);
    expect([...f.kicks]).toHaveLength(1);
    expect([...f.kicks][0]).toMatch(new RegExp(`/contents/publish/kicks/batch-${ID}-\\d+\\.json$`));
    expect(record().status).toBe('pending');
    expect(f.dataHead).toBe(head);
  });
  it('blocks semantic retries and current role loss, and permits editing via return to draft', async () => {
    await call('save', saveBody());
    f.moveData({
      [path]: { ...storedBatch(), status: 'needs_attention' },
      [scheduleIntentPaths.request(RID)]: {
        ...record(),
        status: 'needs_attention',
        retryable: false,
        reasons: [{ reason: 'Stale source' }],
      },
    });
    expect((await call('retry', { revision: 3, requestId: RID })).status).toBe(409);
    f.moveData({
      'config/permissions.json': {
        users: { ...config.users, '1': { login: 'alice', role: 'trial' } },
      },
    });
    expect((await call('unschedule', { revision: 3 })).status).toBe(403);
    f.moveData({ 'config/permissions.json': config });
    expect((await call('unschedule', { revision: 3 })).status).toBe(200);
    expect(storedBatch().status).toBe('draft');
  });
  it('requires the matching ready ID and no pending request before claim', async () => {
    await call('schedule', scheduleBody());
    const batch = storedBatch();
    expect(batchSchema.safeParse({ ...batch, preparedRequestId: RID }).success).toBe(false);
    const ready = batchSchema.parse({
      ...batch,
      status: 'scheduled',
      preparation: null,
      preparedRequestId: RID,
      scheduledContentRevision: 1,
    });
    expect(canClaimPreparedBatch(ready, RID)).toBe(true);
    expect(canClaimPreparedBatch(ready, OTHER)).toBe(false);
    expect(canClaimPreparedBatch({ ...ready, preparation: batch.preparation }, RID)).toBe(false);
  });
});
