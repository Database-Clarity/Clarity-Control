import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { batchSchema } from '@clarity/core/schedule';
import { type BatchFixture, createBatchFixture } from './fixtureWorker.testSupport';

describe("api.prepare", () => {
const tooltip = (hash: number, en: string): Tooltip => ({
  hash,
  associated: [],
  text: { en: { text: en, updatedAt: '2026-11-01T00:00:00.000Z', updatedBy: 'a' } },
});

const ulid = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;


async function load() {
  return import('./api');
}


describe('scheduled batches client: prepared requests', () => {
  let fixture: BatchFixture;
  let posts: { path: string; body: Record<string, unknown> }[];
  beforeAll(() => {
    vi.stubEnv('VITE_API_URL', 'https://worker.example/');
    vi.stubEnv('VITE_SCHEDULED_ENABLED', '1');
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });
  beforeEach(async () => {
    const { setRawFetch } = await import('./api');
    const { useAuthStore } = await import('../../stores/auth');
    setRawFetch(undefined);
    useAuthStore.setState({ user: null, loading: false });
    for (const name of ['localStorage', 'sessionStorage'])
      vi.stubGlobal(name, { getItem: () => null, setItem() {}, removeItem() {} });
    fixture = createBatchFixture({
      current: { 10: tooltip(10, 'Old'), 11: tooltip(11, 'Old 11') },
      user: { id: 1, login: 'm', role: 'maintainer' },
    });
    posts = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.method === 'POST')
        posts.push({
          path: new URL(request.url).pathname,
          body: JSON.parse(await request.clone().text()) as Record<string, unknown>,
        });
      return fixture.fetch(request);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function draftWithMember(api: Awaited<ReturnType<typeof load>>) {
    const { batch } = await api.createBatch('December');
    const saved = await api.saveToBatch(
      batch.id,
      batch.revision,
      'draft',
      [{ hash: 10, base: tooltip(10, 'Old'), next: tooltip(10, 'New') }],
      'Stage',
    );
    return saved.batch!;
  }

  it('switch OFF: schedules synchronously with no requestId (legacy answer, unchanged flow)', async () => {
    const api = await load();
    const batch = await draftWithMember(api);
    const result = await api.scheduleBatch(
      batch.id,
      batch.revision,
      '2026-12-01T10:00:00.000Z',
      'UTC',
    );
    expect(result.queued).toBeUndefined();
    expect(result.batch.status).toBe('scheduled');
    expect(posts.at(-1)!.body).not.toHaveProperty('requestId');
  });

  it('switch ON: sends a ULID requestId and decodes "Schedule requested" as preparing', async () => {
    (await import('../../stores/auth')).useAuthStore.setState({
      user: { id: 1, login: 'm', role: 'maintainer', schedulePreparation: true },
    });
    const api = await load();
    const batch = await draftWithMember(api);
    const result = await api.scheduleBatch(
      batch.id,
      batch.revision,
      '2026-12-01T10:00:00.000Z',
      'UTC',
    );
    const sent = posts.at(-1)!.body;
    expect(sent.requestId).toMatch(ulid);
    expect(result.queued?.message).toBe('Schedule requested');
    expect(result.queued?.status).toBe('pending');
    expect(result.batch.status).toBe('preparing');
    expect(result.batch.preparation).toMatchObject({ requestId: sent.requestId, kind: 'schedule' });
    // The commit-pinned batch.json decodes too, and status names the outstanding request.
    const listed = await api.listBatches();
    expect(listed.index.batches[0]).toMatchObject({
      status: 'preparing',
      notBefore: '2026-12-01T10:00:00.000Z',
    });
    expect((await api.readBatch(listed.head, batch.id))?.status).toBe('preparing');
    const status = await api.readBatchStatus(batch.id);
    expect(status.request).toMatchObject({
      requestId: sent.requestId,
      status: 'pending',
      attempt: 1,
    });
  });

  it('queues a save as ONE request; members change only when the preparer lands it', async () => {
    (await import('../../stores/auth')).useAuthStore.setState({
      user: { id: 1, login: 'm', role: 'maintainer', schedulePreparation: true },
    });
    const api = await load();
    const { batch } = await api.createBatch('Queued');
    const queued = await api.queueBatchSave(
      batch.id,
      batch.revision,
      [{ hash: 11, base: tooltip(11, 'Old 11'), next: tooltip(11, 'New 11') }],
      'Stage',
    );
    expect(queued.message).toBe('Save queued');
    expect(queued.batch.status).toBe('preparing');
    expect(fixture.members.get(batch.id)?.size).toBe(0);
    fixture.completeRequest(queued.requestId);
    const listed = await api.listBatches();
    expect(listed.index.batches[0]).toMatchObject({ status: 'draft', hashes: [11] });
    expect((await api.readBatchStatus(batch.id)).request).toBeNull();
  });

  it('sends a save that lost the race again as the same request, and says so after three', async () => {
    (await import('../../stores/auth')).useAuthStore.setState({
      user: { id: 1, login: 'm', role: 'maintainer', schedulePreparation: true },
    });
    const api = await load();
    const { batch } = await api.createBatch('Queued');
    const answered = fetch;
    let lost = 2;
    posts = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (lost-- <= 0) return answered(input, init);
      posts.push({ path: '', body: JSON.parse(init!.body as string) as Record<string, unknown> });
      return Response.json(
        { error: 'Data branch kept moving; retry with the same requestId' },
        { status: 409 },
      );
    });
    const save = () =>
      api.queueBatchSave(
        batch.id,
        batch.revision,
        [{ hash: 11, base: tooltip(11, 'Old 11'), next: tooltip(11, 'New 11') }],
        'Stage',
      );
    expect((await save()).message).toBe('Save queued');
    expect(posts).toHaveLength(3);
    expect(posts[1]!.body).toEqual(posts[0]!.body);
    expect(posts[2]!.body).toEqual(posts[0]!.body);
    lost = 9;
    posts = [];
    await expect(save()).rejects.toMatchObject({
      name: 'BatchRefusal',
      message: 'Other saves came first each time. Try again.',
    });
    expect(posts).toHaveLength(3);
    // Somebody else signs in while it waits: nothing more is sent.
    lost = 9;
    posts = [];
    const waiting = save();
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    const other = `${btoa('{"exp":9999999999}')}.x`;
    vi.stubGlobal('sessionStorage', { getItem: () => other, setItem() {}, removeItem() {} });
    await expect(waiting).rejects.toThrow('The signed-in account changed during the save');
    expect(posts).toHaveLength(1);
  });

  it('creates one batch after two lost races, and stops after three or for another account', async () => {
    const api = await load();
    const answered = fetch;
    let lost = 2;
    let error = 'Data branch kept moving; retry';
    const lose = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (lost-- <= 0) return answered(input, init);
      posts.push({ path: '', body: JSON.parse(init!.body as string) as Record<string, unknown> });
      return Response.json({ error }, { status: 409 });
    };
    posts = [];
    vi.stubGlobal('fetch', lose);
    expect((await api.createBatch('Once')).batch.name).toBe('Once');
    expect(posts.map(({ body }) => body)).toEqual(Array(3).fill({ name: 'Once' }));
    expect((await api.listBatches()).index.batches.map(({ name }) => name)).toEqual(['Once']);
    lost = 9;
    posts = [];
    await expect(api.createBatch('Never')).rejects.toMatchObject({
      name: 'BatchRefusal',
      status: 409,
      message: 'Other saves came first each time. Try again.',
    });
    expect(posts).toHaveLength(3);
    // The page must read again first: never sent again by itself.
    error = 'Data branch kept moving; reload and retry your save';
    posts = [];
    await expect(api.createBatch('Never')).rejects.toThrow(error);
    expect(posts).toHaveLength(1);
    // Somebody else signs in while it waits: nothing more is sent.
    error = 'Data branch kept moving; retry';
    posts = [];
    const waiting = api.createBatch('Never');
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    const other = `${btoa('{"exp":9999999999}')}.x`;
    vi.stubGlobal('sessionStorage', { getItem: () => other, setItem() {}, removeItem() {} });
    await expect(waiting).rejects.toThrow('The signed-in account changed during the save');
    expect(posts).toHaveLength(1);
  });

  it('uploads a scheduled edit set through one staging identity and queues atomic apply last', async () => {
    const api = await load();
    const draft = await draftWithMember(api);
    const batch = (
      await api.scheduleBatch(draft.id, draft.revision, '2026-12-01T10:00:00.000Z', 'UTC')
    ).batch;
    const requests: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      expect(new URL(request.url).pathname).toBe(`/batches/${batch.id}/stage`);
      const body = (await request.json()) as Record<string, unknown>;
      requests.push(body);
      return body.finish
        ? Response.json(
            {
              commit: 'a'.repeat(40),
              batch,
              requestId: body.requestId,
              status: 'pending',
              request: {
                requestId: body.requestId,
                status: 'pending',
                attempt: 1,
                updatedAt: batch.createdAt,
              },
            },
            { status: 202 },
          )
        : Response.json({ accepted: body.part });
    });
    const changes = Array.from({ length: 21 }, (_, index) => {
      const base = tooltip(index + 100, 'Old');
      return { hash: base.hash, base, next: base };
    });
    const progress = vi.fn();
    const result = await api.queueStagedScheduledSave(
      batch.id,
      batch.revision,
      changes,
      'Review',
      () => true,
      progress,
    );
    expect(
      requests.map(({ part, changes }) => [part, Array.isArray(changes) ? changes.length : 0]),
    ).toEqual([
      [0, 10],
      [1, 10],
      [2, 1],
      [undefined, 0],
    ]);
    expect(new Set(requests.map(({ requestId }) => requestId))).toEqual(
      new Set([result.requestId]),
    );
    expect(requests.at(-1)).toMatchObject({ finish: true, revision: batch.revision });
    expect(progress.mock.calls).toEqual([[10], [20], [21]]);
  });

  it('decodes needs-attention reasons, keeps only a GitHub workflow link, and retries', async () => {
    (await import('../../stores/auth')).useAuthStore.setState({
      user: { id: 1, login: 'm', role: 'maintainer', schedulePreparation: true },
    });
    const api = await load();
    const batch = await draftWithMember(api);
    const { queued } = await api.scheduleBatch(batch.id, batch.revision, 'now', 'UTC');
    fixture.failRequest(
      queued!.requestId,
      [{ reason: 'Runner lost' }],
      true,
      'javascript:alert(1)',
    );
    let status = await api.readBatchStatus(batch.id);
    expect(status.batch.status).toBe('needs_attention');
    expect(status.request).toMatchObject({ retryable: true, reasons: [{ reason: 'Runner lost' }] });
    expect(status.request?.workflowUrl).toBeUndefined();
    const retried = await api.retryBatchRequest(batch.id, status.batch.revision, queued!.requestId);
    expect(retried.batch.status).toBe('preparing');
    expect(retried.request.attempt).toBe(2);
    fixture.failRequest(
      queued!.requestId,
      [{ reason: 'Stale', hash: 10, fields: ['text.en'] }],
      false,
      'https://github.com/o/r/actions/runs/1',
    );
    status = await api.readBatchStatus(batch.id);
    expect(status.request?.workflowUrl).toBe('https://github.com/o/r/actions/runs/1');
    await expect(
      api.retryBatchRequest(batch.id, status.batch.revision, queued!.requestId),
    ).rejects.toMatchObject({ name: 'BatchRefusal', status: 409 });
  });

  it('shows its own admission although the advisory index lags, and reads a result by requestId', async () => {
    (await import('../../stores/auth')).useAuthStore.setState({
      user: { id: 1, login: 'm', role: 'maintainer', schedulePreparation: true },
    });
    const api = await load();
    const batch = await draftWithMember(api);
    const { queued } = await api.scheduleBatch(
      batch.id,
      batch.revision,
      '2026-12-01T10:00:00.000Z',
      'UTC',
    );
    // The fixture index still names the pre-admission draft (contract: admission never writes it).
    const raw = await (await fixture.fetch('https://worker.example/batches')).json();
    expect(raw.index.batches[0]).toMatchObject({ status: 'draft', revision: batch.revision });
    const listed = await api.listBatches();
    expect(listed.index.batches[0]).toMatchObject({
      status: 'preparing',
      revision: queued!.batch.revision,
      notBefore: '2026-12-01T10:00:00.000Z',
    });
    fixture.completeRequest(queued!.requestId);
    const after = await api.listBatches();
    expect(after.index.batches[0].status).toBe('scheduled');
    const { request } = await api.readBatchStatus(batch.id, undefined, queued!.requestId);
    expect(request).toMatchObject({
      status: 'completed',
      result: { revision: after.index.batches[0].revision },
    });
  });

  it('decodes a failed translator save: terminal, batch still scheduled with the failure summary', async () => {
    const api = await load();
    const batch = await draftWithMember(api);
    const scheduled = await api.scheduleBatch(
      batch.id,
      batch.revision,
      '2026-12-01T10:00:00.000Z',
      'UTC',
    );
    expect(scheduled.queued).toBeUndefined();
    (await import('../../stores/auth')).useAuthStore.setState({
      user: { id: 1, login: 'm', role: 'maintainer', schedulePreparation: true },
    });
    const queued = await api.queueBatchSave(
      batch.id,
      scheduled.batch.revision,
      [{ hash: 10, base: tooltip(10, 'New'), next: tooltip(10, 'New') }],
      'Translate',
    );
    fixture.failSaveKeepScheduled(queued.requestId, [{ reason: 'stamp is older than English' }]);
    const { batch: now, request } = await api.readBatchStatus(
      batch.id,
      undefined,
      queued.requestId,
    );
    expect(request).toMatchObject({
      status: 'failed',
      reasons: [{ reason: 'stamp is older than English' }],
    });
    expect(request?.result).toBeUndefined();
    expect(now.status).toBe('scheduled');
    expect(now.lastPreparationFailure?.requestId).toBe(queued.requestId);
  });

  it('decodes a legacy batch.json (no preparation fields) and a preparing one', () => {
    const legacy = {
      id: '01JF0000000000000000000001',
      name: 'Old',
      createdBy: { id: 1, login: 'm' },
      createdAt: '2026-11-01T00:00:00.000Z',
      revision: 1,
      contentRevision: 0,
      status: 'draft',
      notBefore: null,
      zone: null,
      opId: null,
      scheduledContentRevision: null,
      claim: null,
      result: null,
      events: [
        {
          at: '2026-11-01T00:00:00.000Z',
          by: { id: 1, login: 'm' },
          action: 'create',
          revision: 1,
          contentRevision: 0,
        },
      ],
    };
    expect(batchSchema.parse(legacy).preparation).toBeUndefined();
    const preparing = {
      ...legacy,
      revision: 2,
      status: 'preparing',
      preparation: {
        requestId: '01JF0000000000000000000002',
        kind: 'save',
        returnStatus: 'draft',
        requestedAt: '2026-11-01T00:01:00.000Z',
        attempt: 1,
      },
      preparedRequestId: null,
    };
    expect(batchSchema.parse(preparing).status).toBe('preparing');
  });
});
});

describe("api.write", () => {
const tooltip = (hash: number, en: string, extra: Partial<Tooltip['text']> = {}): Tooltip => ({
  hash,
  associated: [],
  text: { en: { text: en, updatedAt: '2026-11-01T00:00:00.000Z', updatedBy: 'a' }, ...extra },
});

const hashes = (count: number, from = 100) => Array.from({ length: count }, (_, i) => from + i);


async function load() {
  return import('./api');
}


describe('scheduled batches client: writes and detail reads', () => {
  let fixture: BatchFixture;
  let posts: { path: string; body: { revision?: number; changes?: unknown[] } }[];
  const setup = (caps?: Parameters<typeof createBatchFixture>[0]['caps']) => {
    fixture = createBatchFixture({
      current: Object.fromEntries(hashes(30).map((hash) => [hash, tooltip(hash, `Old ${hash}`)])),
      user: { id: 1, login: 'm', role: 'maintainer' },
      caps,
    });
    posts = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.method === 'POST')
        posts.push({
          path: new URL(request.url).pathname,
          body: JSON.parse(await request.clone().text()) as never,
        });
      return fixture.fetch(request);
    });
  };
  beforeAll(() => {
    vi.stubEnv('VITE_API_URL', 'https://worker.example/');
    vi.stubEnv('VITE_SCHEDULED_ENABLED', '1');
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });
  beforeEach(async () => {
    const { setRawFetch } = await import('./api');
    setRawFetch(undefined);
    for (const name of ['localStorage', 'sessionStorage'])
      vi.stubGlobal(name, { getItem: () => null, setItem() {}, removeItem() {} });
    setup();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const change = (hash: number, en: string) => ({
    hash,
    base: tooltip(hash, `Old ${hash}`),
    next: tooltip(hash, en),
  });

  it('chunks a 30-change save into a draft batch at 15 per request, chaining the revision', async () => {
    setup({ members: 30 });
    const api = await load();
    const { batch } = await api.createBatch('Big');
    const changes = hashes(30).map((hash) => change(hash, `New ${hash}`));
    const result = await api.saveToBatch(batch.id, batch.revision, 'draft', changes, 'Stage');
    const saves = posts.filter(({ path }) => path.endsWith('/save'));
    expect(saves.map(({ body }) => [body.revision, body.changes?.length])).toEqual([
      [1, 15],
      [2, 15],
    ]);
    expect(result.accepted).toEqual(hashes(30));
    expect(result.commits).toHaveLength(2);
    expect(result.batch?.revision).toBe(3);
    expect(fixture.members.get(batch.id)?.size).toBe(30);
  });

  it('chunks translation saves into a scheduled batch at 10 per request', async () => {
    const api = await load();
    const { batch } = await api.createBatch('Scheduled');
    const twelve = hashes(12);
    await api.saveToBatch(
      batch.id,
      batch.revision,
      'draft',
      twelve.map((hash) => change(hash, `New ${hash}`)),
      'm',
    );
    const scheduled = await api.scheduleBatch(
      batch.id,
      2,
      '2026-12-03T16:00:00.000Z',
      'Europe/Berlin',
    );
    expect(scheduled.batch.status).toBe('scheduled');
    posts.length = 0;
    const german = { de: { text: 'Neu', updatedAt: '2026-11-02T00:00:00.000Z', updatedBy: 'm' } };
    const translations = twelve.map((hash) => ({
      hash,
      base: tooltip(hash, `New ${hash}`),
      next: tooltip(hash, `New ${hash}`, german),
    }));
    const result = await api.saveToBatch(batch.id, 3, 'scheduled', translations, 'German');
    expect(posts.map(({ body }) => [body.revision, body.changes?.length])).toEqual([
      [3, 10],
      [4, 2],
    ]);
    expect(result.batch).toMatchObject({ status: 'scheduled', revision: 5, contentRevision: 1 });
  });

  it('stops at a refused chunk and names what was saved and what was not', async () => {
    setup({ members: 15 });
    const api = await load();
    const { batch } = await api.createBatch('Capped');
    const changes = hashes(30).map((hash) => change(hash, `New ${hash}`));
    const error = await api
      .saveToBatch(batch.id, batch.revision, 'draft', changes, 'Stage')
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(api.PartialBatchSave);
    const partial = error as InstanceType<typeof api.PartialBatchSave>;
    expect(partial.saved.accepted).toEqual(hashes(15));
    expect(partial.unsaved).toEqual(hashes(15, 115));
    // The Worker's own words.
    expect(partial.message).toBe('A batch holds at most 15 tooltips');
    expect(fixture.members.get(batch.id)?.size).toBe(15);
  });

  it('refuses the first chunk as the Worker worded it, with nothing saved', async () => {
    const api = await load();
    const { batch } = await api.createBatch('Stale revision');
    const error = await api
      .saveToBatch(batch.id, 7, 'draft', [change(100, 'New')], 'Stage')
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(api.BatchRefusal);
    expect(error).toMatchObject({
      status: 409,
      message: 'The batch changed; reload it and retry',
      revision: 1,
    });
  });

  it('reports merge conflicts per tooltip', async () => {
    const api = await load();
    const { batch } = await api.createBatch('Conflicts');
    // The client's base is not current at head: the add is refused per tooltip.
    const error = await api
      .saveToBatch(
        batch.id,
        batch.revision,
        'draft',
        [{ hash: 100, base: tooltip(100, 'Older'), next: tooltip(100, 'New') }],
        'Stage',
      )
      .catch((reason: unknown) => reason);
    expect(error).toMatchObject({ conflicts: true, members: [{ hash: 100, fields: ['$base'] }] });
  });

  it('keeps schedule refusals verbatim with their per-member details', async () => {
    const api = await load();
    const { batch } = await api.createBatch('Stale');
    await api.saveToBatch(batch.id, batch.revision, 'draft', [change(100, 'Batch')], 'm');
    fixture.setCurrent(100, tooltip(100, 'Somebody else'));
    const error = await api
      .scheduleBatch(batch.id, 2, '2026-12-03T16:00:00.000Z', 'UTC')
      .catch((reason: unknown) => reason);
    expect(error).toMatchObject({
      status: 409,
      message: 'Current changed under this batch; rebase the listed tooltips',
      members: [{ hash: 100, fields: ['text.en'] }],
    });
    const early = await api
      .scheduleBatch(batch.id, 2, '2026-11-13T12:01:00.000Z', 'UTC')
      .catch((reason: unknown) => reason);
    expect(early).toMatchObject({ status: 422, message: 'Pick a time at least 3 minutes ahead' });
  });

  it('reads batch.json, archived event pages, and activation conflicts at a head', async () => {
    const api = await load();
    const { batch } = await api.createBatch('Detail');
    await api.saveToBatch(batch.id, batch.revision, 'draft', [change(100, 'Batch')], 'm');
    fixture.addEvents(batch.id, 205);
    const { head } = await api.listBatches();
    const stored = await api.readBatch(head, batch.id);
    expect(stored?.events).toHaveLength(20);
    expect(stored?.events[0].action).toBe('save');
    const older = await api.readArchivedEvents(head, batch.id);
    // All 207 events survive: create + 186 saves archived, and 20 saves inline.
    expect(older).toHaveLength(187);
    expect(older[0].action).toBe('create');
    expect(older.slice(1).every((event) => event.action === 'save')).toBe(true);
    expect(await api.readBatch(head, '01JFZZZZZZZZZZZZZZZZZZZZZZ')).toBeNull();
    // Publish, then RECORD finds current moved: a conflict file.
    await api.scheduleBatch(batch.id, stored!.revision, '2026-12-03T16:00:00.000Z', 'UTC');
    fixture.publish(batch.id);
    fixture.addConflict(batch.id, 100, tooltip(100, 'Edited meanwhile'));
    const later = (await api.listBatches()).head;
    const [conflict, none] = await api.readActivationConflicts(later, [100, 101]);
    expect(conflict).toMatchObject({ hash: 100, batchId: batch.id, fields: ['text.en'] });
    expect(none).toBeNull();
  });
});
});

describe("race", () => {
beforeAll(() => {
  vi.stubEnv('VITE_API_URL', 'https://worker.example/');
  vi.stubEnv('VITE_SCHEDULED_ENABLED', '1');
});

afterAll(() => {
  vi.unstubAllEnvs();
});

beforeEach(async () => {
  const { setRawFetch } = await import('./api');
  const { resetBatches } = await import('../../features/review/batches/store');
  const { resetUpcoming } = await import('../../features/tooltip/UpcomingSwitch.load');
  setRawFetch(undefined);
  resetBatches();
  resetUpcoming();
  for (const name of ['localStorage', 'sessionStorage'])
    vi.stubGlobal(name, { getItem: () => null, setItem() {}, removeItem() {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
});


it('does not mark an older pinned detail fresh at an overlaid revision, and reads it again', async () => {
  const fixture = createBatchFixture({
    current: {},
    user: { id: 1, login: 'm', role: 'maintainer' },
  });
  vi.stubGlobal('fetch', fixture.fetch);
  const api = await import('./api');
  const { batch } = await api.createBatch('Race');
  const oldListing = await (await fixture.fetch('https://worker.example/batches')).json();
  const queued = await api.queueBatchSave(batch.id, batch.revision, [], 'Queue');
  let lag = true;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (lag && new URL(request.url).pathname === '/batches')
      return Promise.resolve(Response.json(oldListing));
    return fixture.fetch(request);
  });
  const store = await import('../../features/review/batches/store');
  await store.refreshBatches();
  await vi.waitFor(() => expect(store.useBatches.getState().loads[batch.id]?.state).toBe('ready'), {
    interval: 1,
  });
  // Read at the old head: the load says what it read (r1), so the r2 entry is not fresh.
  const stale = store.useBatches.getState();
  expect(stale.entries?.[0].revision).toBe(queued.batch.revision);
  expect(stale.loads[batch.id]?.revision).toBeLessThan(queued.batch.revision);
  lag = false;
  await store.refreshBatches();
  await vi.waitFor(
    () => {
      const load = store.useBatches.getState().loads[batch.id];
      expect(load?.state).toBe('ready');
      expect(load?.revision).toBe(queued.batch.revision);
    },
    { interval: 1 },
  );
  const load = store.useBatches.getState().loads[batch.id];
  if (load?.state === 'ready') {
    expect(load.detail.batch.revision).toBe(load.revision);
    expect(load.detail.batch.status).toBe('preparing');
  }
  store.resetBatches();
});


it('keeps the highest revision after the index catches up and older answers arrive late', async () => {
  const fixture = createBatchFixture({
    current: {},
    user: { id: 1, login: 'm', role: 'maintainer' },
  });
  vi.stubGlobal('fetch', fixture.fetch);
  const api = await import('./api');
  const { batch } = await api.createBatch('Race');
  const oldListing = await (await fixture.fetch('https://worker.example/batches')).json();
  await api.endBatchSchedule(batch.id, batch.revision, 'cancel');
  const newListing = await api.listBatches();
  await api.readBatch(oldListing.head, batch.id); // an old commit-pinned answer arrives later
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(oldListing)));
  const lateListing = await api.listBatches();
  expect(lateListing.index.batches[0].revision).toBe(newListing.index.batches[0].revision);
  expect(lateListing.index.batches[0].status).toBe('cancelled');
});


it('Upcoming never certifies old-head members at an overlaid revision, and reads them again', async () => {
  const { editorData, tooltip } = await import('../save/fixtures.testSupport');
  const old = { ...tooltip, text: { en: { ...tooltip.text.en!, text: 'Before save' } } };
  const next = { ...old, text: { en: { ...old.text.en, text: 'After save' } } };
  const fixture = createBatchFixture({
    current: { 123: old },
    user: { id: 1, login: 'm', role: 'maintainer' },
  });
  vi.stubGlobal('fetch', fixture.fetch);
  const api = await import('./api');
  const { batch } = await api.createBatch('Upcoming race');
  const saved = await api.saveToBatch(
    batch.id,
    batch.revision,
    'draft',
    [{ hash: 123, base: old, next: old }],
    'Initial',
  );
  const oldListing = await (await fixture.fetch('https://worker.example/batches')).json();
  const queued = await api.queueBatchSave(
    batch.id,
    saved.batch!.revision,
    [{ hash: 123, base: old, next }],
    'Queued',
  );
  fixture.completeRequest(queued.requestId);
  const status = await api.readBatchStatus(batch.id, undefined, queued.requestId);
  const { useDataStore } = await import('../../stores/data');
  const data = editorData();
  data.bundle.tooltips[123] = old;
  useDataStore.setState({ data, status: 'ready' });
  let lag = true;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (lag && new URL(request.url).pathname === '/batches')
      return Promise.resolve(Response.json(oldListing));
    return fixture.fetch(request);
  });
  const loader = await import('../../features/tooltip/UpcomingSwitch.load');
  const { upcomingStore } = await import('../../features/tooltip/UpcomingSwitch.store');
  await loader.refreshBatches();
  loader.ensureBatch(batch.id);
  await vi.waitFor(() => expect(upcomingStore().getState().loads[batch.id]?.state).toBe('ready'), {
    interval: 1,
  });
  const stale = upcomingStore().getState().loads[batch.id];
  // Read at the old head: the load keeps the older revision it read (code review round 2).
  expect(stale?.revision).toBeLessThan(status.batch.revision);
  lag = false;
  await loader.refreshBatches();
  loader.ensureBatch(batch.id);
  await vi.waitFor(() => {
    const load = upcomingStore().getState().loads[batch.id];
    expect(load?.revision).toBe(status.batch.revision);
  });
  const load = upcomingStore().getState().loads[batch.id];
  expect(load?.state === 'ready' && load.upcoming.members[123]?.proposed.text.en?.text).toBe(
    'After save',
  );
  loader.resetUpcoming();
});
});
