import { activateGlobalsFixture, pinGlobalsFixture } from './testGlobals.js';
// Scheduled changes P4 (spec .agents/reports/scheduled-changes/spec.md "Tests and gates",
// publisher fixtures): the publisher's claim, publication, RECORD activation, and failure paths
// for `batch` requests, in the local simulator (and the local bare remote for the core path).
// The Worker's batch writes (schedule, saves, unschedule, resolve) are simulated here exactly as
// P2 commits them: one CAS commit on editor-data each.
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  approvedDigest,
  batchIntentDigest,
  batchSchema,
  missingSnapshotReason,
  resolveActivation,
  type ActivationConflict,
  type Batch,
  type BatchPublishIntent,
  type Due,
  type ScheduleIndex,
} from '@clarity/core/schedule';
import {
  baseEnhancedPublishMessage,
  exportEngineCapabilitiesPath,
  exportEnginePath,
  exportEnginePinPath,
  exportLegacy,
  parsePublishRequestPayload,
  publishIntentDigest,
  publishRequestIntentDigest,
  publishableHash,
  inactivePublishableHash,
  inactiveRemovalHash,
  currentSaveStagePaths,
  currentSaveStagingCapability,
  stableStringify,
  withReplacedEnglish,
  type PublishPayload,
  type Tooltip,
} from '../../packages/core/src/index.js';
import * as converter from '../../packages/export/src/legacy.js';
import { LocalRepository, RefRace, type Tree } from './git.js';
import { RemoteRepository } from './remote.js';
import { Publisher, paths, type Options } from './publisher.js';
import { drainCurrentSaves } from './currentSave.js';
import { maxBuffer } from './childProcess.mjs';
import { eventsArchive, resolveActivationMessage, supersededMessage } from './batch.js';
import { GlobalsPublisher } from './globals.js';
import { cancelledLog } from '../../apps/worker/src/schedule/lifecycle.js';
import { scheduleIntentPaths, schedulePaths } from '../../packages/core/src/schedule/index.js';

vi.setConfig({ testTimeout: 300_000 });

const D = 'refs/heads/editor-data',
  L = 'refs/heads/converter-v2-test';
const BATCH = '01K95H000000000000000000B1',
  OP = '01K95H000000000000000000S1',
  OP2 = '01K95H000000000000000000S2',
  PUSH1 = '01K95H000000000000000000P1',
  PUSH2 = '01K95H000000000000000000P2';
const encode = (v: unknown) => JSON.stringify(v, null, 2) + '\n';
const START = Date.parse('2030-03-17T18:00:00.000Z');
const DUE = '2030-03-17T17:55:00.000Z',
  LATER = '2030-03-17T19:00:00.000Z';
const alice = { id: 1, login: 'alice' };
const entry = (text: string, updatedAt = '2030-01-01T00:00:00.000Z') => ({
  text,
  updatedAt,
  updatedBy: 'alice',
});
const tip = (over: Partial<Tooltip> = {}, hash = 123): Tooltip => ({
  hash,
  text: { en: entry('reviewed') },
  associated: [],
  ...over,
});
const roots: string[] = [];
const sharedKeys = generateKeyPairSync('ed25519');
const sharedPublicKey = sharedKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const sharedKeyFingerprint = createHash('sha256')
  .update(sharedKeys.publicKey.export({ type: 'spki', format: 'der' }))
  .digest('hex');
let seededTemplate: string | undefined;
afterAll(() => {
  if (seededTemplate) rmSync(seededTemplate, { recursive: true, force: true });
  seededTemplate = undefined;
});
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

interface MemberSpec {
  hash: number;
  base: Tooltip | null;
  proposed: Tooltip;
}

async function getSeededTemplate(options: Options) {
  if (seededTemplate) return seededTemplate;
  const dir = mkdtempSync(join(tmpdir(), 'batch-template-'));
  seededTemplate = dir;
  execFileSync('git', ['init', '--bare', dir], { stdio: 'pipe', maxBuffer });
  execFileSync('git', ['--git-dir', dir, 'config', 'publisher.simulator', 'true'], { maxBuffer });
  const seedGit = new LocalRepository(dir);
  const seedPub = new Publisher(seedGit, options);
  const published = tip();
  const initial: Tree = {};
  for (const [p, v] of Object.entries({
    'config/permissions.json': { users: { '1': { login: 'alice', role: 'editor' } } },
    'tooltips/123.json': published,
    'live/tooltips/123.json': published,
    'live/pushed.json': { 123: await publishableHash(published) },
    'schedule/due.json': { entries: [] },
    'schedule/index.json': { batches: [] },
  }))
    initial[p] = seedGit.writeBlob(encode(v));
  seedGit.cas(D, undefined, seedGit.commit(undefined, initial, 'Seed data'));
  seedGit.cas(
    L,
    undefined,
    seedGit.commit(
      undefined,
      {
        'liveDescriptions.json': seedGit.writeBlob(
          encode({
            perks: Object.fromEntries(
              [1, 2, 3].map((hash) => [
                hash,
                { hash, editor: { en: { main: '', secondary: '' } } },
              ]),
            ),
            databaseSettings: {},
          }),
        ),
      },
      'Seed live',
    ),
  );
  activateGlobalsFixture(seedPub);
  return dir;
}

async function setup(transport: 'simulator' | 'remote' = 'simulator') {
  const keys = sharedKeys;
  const clock = { now: START };
  const options: Options = {
    repo: 'test/local',
    dataBranch: 'editor-data',
    liveBranch: 'converter-v2-test',
    publicKey: sharedPublicKey,
    keyFingerprint: sharedKeyFingerprint,
    publisherSha: 'a'.repeat(40),
    publisherDigest: 'c'.repeat(64),
    generatorSha: 'b'.repeat(40),
    aliases: {},
    facts: {
      123: { name: 'Thing', type: 'perk' },
      124: { name: 'Other', type: 'perk' },
      125: { name: 'New', type: 'perk' },
    },
    now: () => clock.now,
    runUrl: 'local://fixture',
  };
  const template = await getSeededTemplate(options);
  const root = mkdtempSync(join(tmpdir(), 'batch-fixture-'));
  roots.push(root);
  cpSync(template, root, { recursive: true });
  let cache = '';
  if (transport === 'remote') {
    cache = mkdtempSync(join(tmpdir(), 'batch-cache-'));
    roots.push(cache);
    cpSync(template, cache, { recursive: true });
  }
  const git =
    transport === 'simulator'
      ? new LocalRepository(root)
      : new RemoteRepository(cache, { fileUrl: pathToFileURL(root).href });
  const pub = new Publisher(git, options);
  const signEnvelope = (payload: object) => {
    const bytes = stableStringify(payload);
    return {
      payload: bytes,
      sig: sign(null, Buffer.from(bytes), keys.privateKey).toString('base64'),
    };
  };
  const head = () => git.head(D)!;
  const tree = () => git.tree(head());
  const read = <T>(path: string, t = tree()) => pub.read<T>(t, path);
  function change(ref: string, files: Record<string, unknown>, remove: string[] = []) {
    const h = git.head(ref)!,
      t = git.tree(h);
    for (const [p, v] of Object.entries(files)) t[p] = git.writeBlob(encode(v));
    for (const p of remove) delete t[p];
    const c = git.commit(h, t, 'Fixture write');
    git.cas(ref, h, c);
    return c;
  }
  /** A signed manual push request as the Worker's /publish writes it. */
  async function push(id: string, hashes = [123], createdAt = '2030-03-17T17:00:00.000Z') {
    const t = tree();
    const expected: Record<string, string> = {};
    for (const h of hashes)
      expected[h] = await publishableHash(pub.read<Tooltip>(t, `tooltips/${h}.json`)!);
    const payload: PublishPayload = {
      opId: id,
      kind: 'push',
      repo: options.repo,
      dataBranch: options.dataBranch,
      liveBranch: options.liveBranch,
      requester: alice,
      createdAt,
      hashes,
      expected,
      intentDigest: '0'.repeat(64),
    };
    payload.intentDigest = await publishIntentDigest(payload);
    change(D, { [paths(id).request]: signEnvelope(payload) });
  }
  const batchFile = (): Batch => batchSchema.parse(read(`schedule/batches/${BATCH}/batch.json`));
  const batchAt = (commit: string) =>
    batchSchema.safeParse(pub.read(git.tree(commit), `schedule/batches/${BATCH}/batch.json`)).data;
  const memberFiles = (members: MemberSpec[]) =>
    Object.fromEntries(
      members.map((m) => [
        `schedule/batches/${BATCH}/tooltips/${m.hash}.json`,
        {
          hash: m.hash,
          base: m.base,
          baseCommit: head(),
          proposed: m.proposed,
          updatedAt: '2030-03-17T12:00:00.000Z',
          updatedBy: 'alice',
        },
      ]),
    );
  async function signedBatch(
    opId: string,
    members: MemberSpec[],
    notBefore: string,
    contentRevision: number,
    createdAt: string,
    batchId = BATCH,
  ) {
    const intent: BatchPublishIntent = {
      kind: 'batch',
      opId,
      repo: options.repo,
      dataBranch: options.dataBranch,
      liveBranch: options.liveBranch,
      requester: alice,
      batchId,
      contentRevision,
      notBefore,
      hashes: members.map((m) => m.hash).sort((a, b) => a - b),
      approvedDigest: await approvedDigest(members),
    };
    return signEnvelope({ ...intent, createdAt, intentDigest: await batchIntentDigest(intent) });
  }
  const dueWith = (entries: Due['entries']) => ({ entries });
  const indexWith = (batch: Batch, hashes: number[]): ScheduleIndex => ({
    batches: [
      {
        id: batch.id,
        name: batch.name,
        status: batch.status,
        notBefore: batch.notBefore,
        opId: batch.opId,
        revision: batch.revision,
        hashes,
        updatedAt: '2030-03-17T12:00:00.000Z',
      },
    ],
  });
  /** The Worker's schedule commit (spec step 1): request, batch.json, members, due, and index. */
  async function schedule(
    members: MemberSpec[],
    {
      opId = OP,
      notBefore = DUE,
      createdAt = '2030-03-17T12:00:00.000Z',
      events = 1,
    }: { opId?: string; notBefore?: string; createdAt?: string; events?: number } = {},
  ) {
    const hashes = members.map((m) => m.hash).sort((a, b) => a - b);
    const batch: Batch = batchSchema.parse({
      id: BATCH,
      name: 'Spring update',
      createdBy: alice,
      createdAt: '2030-03-17T11:00:00.000Z',
      revision: events + 1,
      contentRevision: 1,
      status: 'scheduled',
      notBefore,
      zone: 'Europe/Berlin',
      opId,
      scheduledContentRevision: 1,
      claim: null,
      result: null,
      events: Array.from({ length: events }, (_, i) => ({
        at: '2030-03-17T12:00:00.000Z',
        by: alice,
        action: i === events - 1 ? 'schedule' : 'save',
        revision: i + 2,
        contentRevision: 1,
      })),
    });
    const files: Record<string, unknown> = {
      ...memberFiles(members),
      [`schedule/batches/${BATCH}/batch.json`]: batch,
      [paths(opId).request]: await signedBatch(opId, members, notBefore, 1, createdAt),
      'schedule/due.json': dueWith([{ batchId: BATCH, opId, notBefore, claimed: false }]),
      'schedule/index.json': indexWith(batch, hashes),
    };
    change(D, files);
    return batch;
  }
  /** A translation save on a scheduled batch: revision +1, contentRevision unchanged (R1). */
  function translationSave(hash: number, lang: 'de' | 'fr', text: string) {
    const path = `schedule/batches/${BATCH}/tooltips/${hash}.json`;
    const member = read<{ proposed: Tooltip }>(path)!;
    const batch = batchFile();
    change(D, {
      [path]: {
        ...member,
        proposed: {
          ...member.proposed,
          text: { ...member.proposed.text, [lang]: entry(text, '2030-03-17T13:00:00.000Z') },
        },
      },
      [`schedule/batches/${BATCH}/batch.json`]: {
        ...batch,
        revision: batch.revision + 1,
        events: [
          ...batch.events,
          {
            at: '2030-03-17T13:00:00.000Z',
            by: alice,
            action: 'save',
            revision: batch.revision + 1,
            contentRevision: batch.contentRevision,
          },
        ],
      },
    });
  }
  /** The Worker's unschedule commit (unclaimed only): request out, cancelled log, draft batch. */
  function unscheduleCommit(base: string, opId = OP) {
    const t = git.tree(base);
    const batch = batchSchema.parse(pub.read(t, `schedule/batches/${BATCH}/batch.json`));
    if (batch.claim) throw new Error('409 Publishing started');
    const draft = {
      ...batch,
      status: 'draft',
      opId: null,
      scheduledContentRevision: null,
      notBefore: null,
      zone: null,
      revision: batch.revision + 1,
    };
    t[`schedule/batches/${BATCH}/batch.json`] = git.writeBlob(encode(draft));
    t[paths(opId).log] = git.writeBlob(encode({ result: { status: 'cancelled' } }));
    delete t[paths(opId).request];
    t['schedule/due.json'] = git.writeBlob(encode({ entries: [] }));
    return git.commit(base, t, 'Unschedule');
  }
  const receipts = (opId = OP) =>
    git
      .history(git.head(L)!)
      .filter(
        (c, i, all) =>
          git.tree(c)[paths(opId).receipt] && (!i || !git.tree(all[i - 1])[paths(opId).receipt]),
      );
  const live = () =>
    pub.read<{ perks: Record<string, unknown> }>(git.tree(git.head(L)!), 'liveDescriptions.json')!;
  return {
    root,
    git,
    pub,
    options,
    clock,
    change,
    push,
    schedule,
    translationSave,
    unscheduleCommit,
    signedBatch,
    signEnvelope,
    memberFiles,
    batchFile,
    batchAt,
    head,
    tree,
    read,
    receipts,
    live,
  };
}
type Fixture = Awaited<ReturnType<typeof setup>>;

const proposedEn = (text = 'batch text') =>
  tip({ text: { en: entry(text, '2030-03-17T12:00:00.000Z') } });

/** Publication succeeded exactly once and the batch's whole terminal state is consistent. */
function assertPublished(f: Fixture, opId = OP) {
  const t = f.tree();
  expect(t[paths(opId).request]).toBeUndefined();
  expect(f.receipts(opId)).toHaveLength(1);
  const log = f.read<{
    result: { status: string };
    liveCommit: string;
    times: Record<string, unknown>;
  }>(paths(opId).log)!;
  expect(log.result.status).toMatch(/done|unchanged/);
  const batch = f.batchFile();
  expect(batch.status).toBe('published');
  expect(batch.opId).toBe(opId);
  expect(batch.claim?.opId).toBe(opId);
  expect(batch.result?.opId).toBe(opId);
  expect(f.read<Due>('schedule/due.json')!.entries.filter((e) => e.opId === opId)).toEqual([]);
  const index = f.read<ScheduleIndex>('schedule/index.json')!;
  expect(index.batches.find((b) => b.id === BATCH)).toMatchObject({
    status: 'published',
    revision: batch.revision,
  });
  const receipt = f.pub.receipt(log.liveCommit, opId)!;
  expect(receipt).toMatchObject({ batchId: BATCH, contentRevision: 1 });
  for (const e of receipt.entries) {
    expect(t[`live/tooltips/${e.hash}.json`]).toBe(e.tooltipBlob);
    expect(f.read<Record<string, string>>('live/pushed.json')![e.hash]).toBe(e.digest);
  }
  return { batch, log, receipt };
}

describe('request union (publishRequest.ts)', () => {
  it('parses both kinds, keeps the push digest byte-identical, and dispatches the batch digest', async () => {
    const push: PublishPayload = {
      opId: PUSH1,
      kind: 'push',
      repo: 'test/local',
      dataBranch: 'editor-data',
      liveBranch: 'converter-v2-test',
      requester: alice,
      createdAt: '2026-11-03T12:00:00.000Z',
      hashes: [123],
      expected: { 123: 'a'.repeat(64) },
      intentDigest: '0'.repeat(64),
    };
    expect(await parsePublishRequestPayload(push)).toEqual(push);
    expect(await publishRequestIntentDigest(push)).toBe(await publishIntentDigest(push));
    const intent: BatchPublishIntent = {
      kind: 'batch',
      opId: OP,
      repo: 'test/local',
      dataBranch: 'editor-data',
      liveBranch: 'converter-v2-test',
      requester: alice,
      batchId: BATCH,
      contentRevision: 1,
      notBefore: DUE,
      hashes: [123],
      approvedDigest: 'c'.repeat(64),
    };
    const batch = { ...intent, createdAt: DUE, intentDigest: '0'.repeat(64) };
    expect(await parsePublishRequestPayload(batch)).toEqual(batch);
    expect(await publishRequestIntentDigest(batch)).toBe(await batchIntentDigest(intent));
    await expect(parsePublishRequestPayload({ ...batch, expected: {} })).rejects.toThrow();
    await expect(parsePublishRequestPayload({ ...push, kind: 'other' })).rejects.toThrow();
  });
});

describe.each(['simulator', 'remote'] as const)('%s: scheduled batch core path', (transport) => {
  it.each([true, false])(
    'inactive: refuses an unreviewed move saved after text approval (inactive=%s)',
    async (inactive) => {
      const f = await setup(transport);
      await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
      f.change(D, {
        'config/inactive.json': {
          123: { by: 1, at: '2026-11-14T00:00:00Z', ...(!inactive ? { inactive: false } : {}) },
        },
        ...(!inactive ? { 'live/pushed.json': { 123: await inactiveRemovalHash(123) } } : {}),
      });
      const before = f.git.head(L);
      const markers = f.read('live/pushed.json');
      await f.pub.run();
      expect(f.git.head(L)).toBe(before);
      expect(f.read('live/pushed.json')).toEqual(markers);
      expect(f.batchFile().status).toBe('draft');
      expect(f.read(paths(OP).log)).toMatchObject({
        result: {
          status: 'stale',
          outcomes: [{ hash: 123, reason: expect.stringContaining('inactive move decisions') }],
        },
      });
      expect(f.git.head(paths(OP).candidate)).toBeUndefined();
    },
  );

  it.each(['clears it', 'was cleared and removed before'] as const)(
    'cleared: never publishes a batch without English that %s',
    async (kind) => {
      const f = await setup(transport);
      const german = { ...tip().text.en!, text: 'Deutsch' };
      const published = { ...tip(), text: { ...tip().text, de: german } };
      const empty = {
        ...published,
        text: {
          de: german,
          en: { ...published.text.en!, text: '', updatedAt: '2026-11-20T00:00:00Z' },
        },
      };
      const removed = kind !== 'clears it';
      const base = removed ? empty : published;
      f.change(D, {
        'tooltips/123.json': base,
        'live/tooltips/123.json': base,
        'live/pushed.json': {
          123: removed ? await inactiveRemovalHash(123) : await publishableHash(published),
        },
      });
      const proposed = removed
        ? { ...empty, text: { ...empty.text, de: { ...german, text: 'Neu' } } }
        : empty;
      await f.schedule([{ hash: 123, base, proposed }]);
      const before = f.git.head(L);
      await f.pub.run();
      expect(f.git.head(L)).toBe(before);
      expect(f.read(paths(OP).log)).toMatchObject({
        result: { status: 'rejected', error: expect.stringContaining('no text') },
      });
    },
  );

  it('inactive: allows an already published alias exclusion without restoring its pick stub', async () => {
    const f = await setup(transport);
    f.options.sandboxConflicts = { 700: [123, 124] };
    const moves = { 700: { by: 1, at: '2026-11-14T00:00:00Z' } };
    f.change(D, {
      'config/sandbox-pointers.json': {
        version: 1,
        pointers: { 700: { to: 123, candidates: [123, 124], by: 1, at: '2026-11-14T00:00:00Z' } },
      },
      'config/inactive.json': moves,
    });
    const aliases = f.pub.aliasesAt(f.tree());
    f.change(D, {
      'live/pushed.json': { 123: await inactivePublishableHash(tip(), aliases, moves) },
    });
    const live = f.live();
    f.change(L, {
      'liveDescriptions.json': {
        ...live,
        perks: { ...live.perks, ...exportLegacy([tip()], START, f.options.facts) },
      },
    });
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    await f.pub.run();
    assertPublished(f);
    expect(f.live().perks[123]).toBeDefined();
    expect(f.live().perks[700]).toBeUndefined();
  });

  it('records an output refusal without claiming the batch and drains the next push', async () => {
    const f = await setup(transport);
    f.change(D, { 'tooltips/124.json': tip({}, 124) });
    await f.schedule([
      { hash: 123, base: tip(), proposed: tip({ text: { en: entry('import main from 124') } }) },
    ]);
    await f.push(PUSH1, [123]);
    await f.pub.run();
    expect(f.batchFile()).toMatchObject({
      status: 'draft',
      claim: null,
      result: { status: 'rejected', error: expect.stringContaining("can't be published") },
    });
    expect(f.git.git(['log', D, '--format=%s', '--grep=^Claim batch'])).toBe('');
    expect(f.git.head(paths(OP).candidate)).toBeUndefined();
    expect(f.receipts(PUSH1)).toHaveLength(1);
  });

  it.each([false, true])(
    'gates a signed native batch on the bound TEST engine (%s)',
    async (bound) => {
      const f = await setup(transport);
      f.options.repo = 'Database-Clarity/Live-Clarity-Database';
      const publisher = f.read<object>('.publisher/PIN')!;
      f.change(D, {
        '.publisher/PIN': { ...publisher, publisherVersion: 1 },
      });
      const base = f.git.head(L)!;
      const engineOid = f.git.writeBlob('export const engine = true;');
      const pinOid = f.git.writeBlob('a'.repeat(40) + '\n');
      const live = f.git.commit(
        base,
        {
          ...f.git.tree(base),
          [exportEnginePath]: engineOid,
          [exportEnginePinPath]: pinOid,
          [exportEngineCapabilitiesPath]: f.git.writeBlob(
            JSON.stringify({
              version: 1,
              nativeBaseEnhanced: true,
              engineOid: bound ? engineOid : 'b'.repeat(40),
              pinOid,
            }),
          ),
        },
        'Stage TEST converter fixture',
      );
      f.git.cas(L, base, live);
      await f.schedule([
        { hash: 123, base: tip(), proposed: proposedEn('Duration: {{10 seconds}{11 seconds}}.') },
      ]);
      await f.pub.run();
      if (!bound) {
        expect(f.git.head(L)).toBe(live);
        expect(f.batchFile().result).toMatchObject({
          status: 'rejected',
          error: baseEnhancedPublishMessage,
        });
        return;
      }
      assertPublished(f);
      const input = f.live() as converter.LegacyInput;
      for (const preset of converter.legacyPresets) {
        const rows = JSON.parse(new TextDecoder().decode(converter.buildLegacy(input, preset)));
        expect(JSON.stringify(rows[123].descriptions.en)).toContain('10 seconds');
        expect(JSON.stringify(rows[123].descriptions.en)).not.toContain('11 seconds');
      }
    },
  );

  it('publishes a due batch through the claim, activates it, and records cas landedAt', async () => {
    const f = await setup(transport);
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    const before = f.head();
    const convert = vi.spyOn(converter, 'buildLegacy');
    try {
      await f.pub.run();
      expect(convert).toHaveBeenCalledTimes(2 * converter.deployedLegacyPresets.length);
    } finally {
      convert.mockRestore();
    }
    const { batch, log, receipt } = assertPublished(f);
    // The claim commit S' is the receipt's source: the scheduled head plus only schedule files.
    const claim = f.git.tree(receipt.sourceCommit);
    const scheduled = f.git.tree(before);
    const moved = Object.keys({ ...claim, ...scheduled }).filter((p) => claim[p] !== scheduled[p]);
    expect(moved.sort()).toEqual(
      [
        'schedule/batches/' + BATCH + '/batch.json',
        'schedule/due.json',
        'schedule/index.json',
      ].sort(),
    );
    expect(f.read<Due>('schedule/due.json', claim)!.entries).toEqual([
      { batchId: BATCH, opId: OP, notBefore: DUE, claimed: true },
    ]);
    expect(f.read<Tooltip>('tooltips/123.json')!.text.en!.text).toBe('batch text');
    expect(f.read<Tooltip>('live/tooltips/123.json')!.text.en!.text).toBe('batch text');
    expect(JSON.stringify(f.live().perks[123])).toContain('batch text');
    expect(batch.result).toMatchObject({
      status: 'published',
      landedAtSource: 'cas',
      landedAt: new Date(START).toISOString(),
      recordedAt: new Date(START).toISOString(),
      exportNow: new Date(START).toISOString(),
      liveCommit: log.liveCommit,
    });
    expect(batch.events.slice(-2).map((e) => e.action)).toEqual(['claim', 'published']);
    expect(batch.revision).toBe(4);
    expect(batch.contentRevision).toBe(1);
    expect(log.times).toMatchObject({ landedAtSource: 'cas', recordedAt: expect.any(String) });
  });

  it('recovers a legacy split LIVE write once with observed landedAt', async () => {
    const f = await setup(transport);
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    const atomic = f.git.casMany.bind(f.git);
    f.git.casMany = (updates) => {
      const live = updates.find(({ ref }) => ref === L)!;
      f.git.cas(L, live.old, live.next);
      throw new Error('runner crash');
    };
    await expect(f.pub.run()).rejects.toThrow('runner crash');
    expect(f.read<Due>('schedule/due.json')!.entries[0].claimed).toBe(true);
    f.git.casMany = atomic;
    f.clock.now = START + 600_000;
    await f.pub.run();
    const { batch } = assertPublished(f);
    expect(batch.result).toMatchObject({
      landedAtSource: 'observed',
      landedAt: new Date(START + 600_000).toISOString(),
    });
  });
});

describe('scheduled batches (simulator)', () => {
  it.each([
    ['tooltips/124.json', true],
    ['config/marks.json', false],
    ['config/marks.json', false, { compendium: { 123: { kind: 'no-match' } } }],
    ['glossary/de.json', false],
    ['snippets/de.json', false],
    ['config/snippets.json', true],
  ] as const)('publishes in the same run after a save to %s', async (path, rebuild, save?) => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    const atomic = f.git.casMany.bind(f.git);
    let saved: string | undefined;
    const value = save ?? (path.startsWith('tooltips/') ? tip({}, 124) : {});
    f.git.casMany = (updates) => {
      if (!saved) {
        f.change(D, { [path]: value });
        saved = f.head();
      }
      atomic(updates);
    };
    await f.pub.run();
    const { receipt } = assertPublished(f);
    expect(f.read(path)).toEqual(value);
    expect(receipt.sourceCommit === saved).toBe(rebuild);
    expect(f.git.head(paths(OP).candidate)).toBeUndefined();
  });

  it('publishes in the same run while the former entry marks file is deleted', async () => {
    const f = await setup();
    f.change(D, { 'config/marks.json': { types: [], entries: {} } });
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    const atomic = f.git.casMany.bind(f.git);
    let deleted = false;
    f.git.casMany = (updates) => {
      if (!deleted) f.change(D, {}, ['config/marks.json']);
      deleted = true;
      atomic(updates);
    };
    await f.pub.run();
    assertPublished(f);
    expect(f.read('config/marks.json')).toBeUndefined();
  });

  it.each([
    [
      'config/permissions.json',
      {
        users: {
          '1': { login: 'alice', role: 'editor' },
          '2': { login: 'bob', role: 'translator', languages: ['de'] },
        },
      },
    ],
    ['agent-guidance/compendium.json', { v: 1 }],
    ['.publisher/installed.json', { v: 1 }],
    ['live/pushed.json', { 125: 'a'.repeat(64) }],
  ] as const)('revalidates %s and drains the push behind the claim', async (path, value) => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    f.change(D, { 'tooltips/124.json': tip({}, 124) });
    await f.push(PUSH1, [124], new Date(START).toISOString());
    const atomic = f.git.casMany.bind(f.git);
    let changed = false;
    f.git.casMany = (updates) => {
      if (!changed) {
        changed = true;
        if (path === 'live/pushed.json')
          f.change(D, { [path]: { ...f.read<Record<string, string>>(path), ...value } });
        else f.change(D, { [path]: value });
      }
      atomic(updates);
    };
    await f.pub.run();
    assertPublished(f);
    expect(f.receipts(PUSH1)).toHaveLength(1);
  });

  it.each(['candidate', 'claim'] as const)(
    'recovers after a publisher install over a crashed %s',
    async (stage) => {
      const f = await setup();
      const currentPin = {
        sourceSha: f.options.publisherSha,
        sha256: f.options.publisherDigest,
        capabilities: ['globalsRelease', 'globalsInPlaceV1'],
      };
      f.change(D, { '.publisher/PIN': currentPin });
      await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
      const cas = f.git.cas.bind(f.git);
      if (stage === 'claim')
        f.git.cas = (ref, old, next) => {
          if (ref === paths(OP).candidate) throw new Error('runner stopped');
          cas(ref, old, next);
        };
      else
        f.git.casMany = () => {
          throw new Error('runner stopped');
        };
      await expect(f.pub.run()).rejects.toThrow();
      const upgraded = { ...currentPin, sourceSha: 'd'.repeat(40), sha256: 'd'.repeat(64) };
      f.change(D, { '.publisher/PIN': upgraded });
      await expect(new Publisher(new LocalRepository(f.root), f.options).run()).rejects.toThrow(
        'Installed publisher',
      );
      expect(f.batchFile().status).toBe('publishing');
      const clock = START + 600_000;
      await new Publisher(new LocalRepository(f.root), {
        ...f.options,
        publisherSha: upgraded.sourceSha,
        publisherDigest: upgraded.sha256,
        now: () => clock,
      }).run();
      const { batch, receipt } = assertPublished(f);
      expect(receipt.publisherSha).toBe(upgraded.sourceSha);
      expect(batch.result?.landedAt).toBe(new Date(clock).toISOString());
    },
  );

  it('rebuilds when a signed staged Current save consumes its kick during RECORD', async () => {
    const f = await setup();
    const id = PUSH2;
    const staged = currentSaveStagePaths;
    const at = new Date(START).toISOString();
    const upload = { requester: alice, parts: 1, updatedAt: at };
    const base = tip({}, 124);
    const next = tip({ text: { en: entry('Saved from a staged upload', at) } }, 124);
    const bytes = Buffer.from(
      JSON.stringify({
        changes: [{ hash: 124, base, next }],
        message: 'Save other tooltip',
      }),
    );
    f.options.publisherDigest = 'e'.repeat(64);
    f.change(D, {
      'tooltips/124.json': base,
      '.publisher/PIN': {
        sourceSha: f.options.publisherSha,
        sha256: f.options.publisherDigest,
        capabilities: [currentSaveStagingCapability, 'globalsRelease', 'globalsInPlaceV1'],
      },
      [staged.record(id)]: { ...upload, status: 'uploading' },
      [staged.part(id, 0)]: bytes.toString('base64'),
    });
    const envelope = f.signEnvelope({
      version: 1,
      requestId: id,
      repo: f.options.repo,
      branch: f.options.dataBranch,
      sourceCommit: f.head(),
      requester: alice,
      parts: 1,
      digest: createHash('sha256').update(bytes).digest('hex'),
    });
    f.change(D, {
      [staged.record(id)]: { ...upload, status: 'queued', envelope },
      [staged.kick(id)]: { requestId: id },
    });
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    const record = f.pub.record.bind(f.pub);
    const peer = new Publisher(new LocalRepository(f.root), f.options);
    let afterSave: string | undefined;
    f.pub.record = async (...args) => {
      if (args[6] && !afterSave) {
        await drainCurrentSaves(peer);
        afterSave = f.head();
      }
      return record(...args);
    };
    await f.pub.run(false);
    expect(afterSave).toBeDefined();
    expect(f.git.ancestor(afterSave!, assertPublished(f).receipt.sourceCommit)).toBe(true);
    expect(f.read(staged.record(id))).toMatchObject({ status: 'saved' });
    expect(f.read(staged.kick(id))).toBeUndefined();
    expect(f.read<Tooltip>('tooltips/124.json')?.text.en?.text).toBe(next.text.en?.text);
  });

  it('uses two rebuilds, leaves a claimed due entry, and publishes once on a later run', async () => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    const live = f.git.head(L);
    const atomic = f.git.casMany.bind(f.git);
    let saves = 0;
    f.git.casMany = (updates) => {
      f.change(D, { 'tooltips/124.json': tip({ text: { en: entry(`Save ${++saves}`) } }, 124) });
      atomic(updates);
    };
    await expect(f.pub.run()).rejects.toThrow('The batch is still due');
    expect(saves).toBe(3);
    expect(f.batchFile()).toMatchObject({ status: 'publishing', opId: OP });
    expect(f.read<Due>('schedule/due.json')?.entries).toEqual([
      { batchId: BATCH, opId: OP, notBefore: DUE, claimed: true },
    ]);
    expect(f.read(paths(OP).log)).toBeUndefined();
    expect(f.git.head(L)).toBe(live);
    f.git.casMany = atomic;
    f.clock.now = START + 600_000;
    await new Publisher(new LocalRepository(f.root), f.options).run();
    const { batch } = assertPublished(f);
    expect(batch.events.filter((event) => event.action === 'claim')).toHaveLength(1);
    expect(batch.result?.landedAt).toBe(new Date(f.clock.now).toISOString());
  });

  it('a peer with the same stale RECORD lease reconciles a single receipt', async () => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    const record = f.pub.record.bind(f.pub);
    const peer = new Publisher(new LocalRepository(f.root), f.options);
    let raced = false;
    f.pub.record = async (...args) => {
      if (f.batchFile().status === 'publishing' && !raced) {
        raced = true;
        await peer.operation(OP);
      }
      return record(...args);
    };
    await f.pub.run();
    expect(raced).toBe(true);
    expect(
      assertPublished(f).batch.events.filter((event) => event.action === 'claim'),
    ).toHaveLength(1);
  });

  it('publishes a claim when a sibling batch is cancelled during RECORD', async () => {
    const f = await setup();
    const members = [{ hash: 123, base: tip(), proposed: proposedEn() }];
    const a = await f.schedule(members);
    const other = '01K95H000000000000000000B2';
    const otherPath = `schedule/batches/${other}/batch.json`;
    const otherBase = tip({}, 124);
    const otherProposed = tip({ text: { en: entry('other batch') } }, 124);
    const otherMembers = [{ hash: 124, base: otherBase, proposed: otherProposed }];
    const request = await f.signedBatch(
      OP2,
      otherMembers,
      LATER,
      1,
      new Date(START).toISOString(),
      other,
    );
    const b = { ...a, id: other, opId: OP2, notBefore: LATER, name: 'Other scheduled batch' };
    const index = f.read<ScheduleIndex>('schedule/index.json')!;
    index.batches.push({
      ...index.batches[0],
      id: other,
      name: b.name,
      opId: OP2,
      notBefore: LATER,
      hashes: [124],
    });
    const due = f.read<Due>('schedule/due.json')!;
    due.entries.push({ batchId: other, opId: OP2, notBefore: LATER, claimed: false });
    f.change(D, {
      [otherPath]: b,
      'tooltips/124.json': otherBase,
      [`schedule/batches/${other}/tooltips/124.json`]: {
        hash: 124,
        base: otherBase,
        baseCommit: f.head(),
        proposed: otherProposed,
        updatedAt: new Date(START).toISOString(),
        updatedBy: alice.login,
      },
      [paths(OP2).request]: request,
      'schedule/index.json': index,
      'schedule/due.json': due,
    });
    const atomic = f.git.casMany.bind(f.git);
    let cancelled = false;
    f.git.casMany = (updates) => {
      if (!cancelled) {
        cancelled = true;
        const index = f.read<ScheduleIndex>('schedule/index.json')!;
        const row = index.batches.find(({ id }) => id === other)!;
        Object.assign(row, {
          status: 'cancelled',
          revision: b.revision + 1,
          opId: null,
          notBefore: null,
        });
        f.change(
          D,
          {
            [otherPath]: {
              ...b,
              status: 'cancelled',
              revision: b.revision + 1,
              opId: null,
              notBefore: null,
              zone: null,
              scheduledContentRevision: null,
              events: [
                ...b.events,
                {
                  at: new Date(START).toISOString(),
                  by: alice,
                  action: 'cancel',
                  revision: b.revision + 1,
                  contentRevision: b.contentRevision,
                },
              ],
            },
            [paths(OP2).log]: { request, result: { status: 'cancelled' } },
            'schedule/index.json': index,
            'schedule/due.json': {
              entries: f.read<Due>('schedule/due.json')!.entries.filter(({ opId }) => opId !== OP2),
            },
          },
          [paths(OP2).request],
        );
      }
      atomic(updates);
    };
    await f.pub.run();
    assertPublished(f);
    expect(f.read(otherPath)).toMatchObject({ status: 'cancelled', opId: null });
    expect(f.read(paths(OP2).log)).toMatchObject({ result: { status: 'cancelled' } });
    await new Publisher(new LocalRepository(f.root), f.options).run();
    expect(f.receipts()).toHaveLength(1);
  });

  describe('a waiting batch gives up its request while another publish is built', () => {
    const publication = scheduleIntentPaths.publication(BATCH);
    const batchPath = schedulePaths.batch(BATCH);
    const at = new Date(START).toISOString();
    const refused = 'Something else changed while this publish was being built.';
    /** A manual publish of 124 beside a batch with 123 that is due later. */
    async function beside(prepared = false) {
      const f = await setup();
      const members = [{ hash: 123, base: tip(), proposed: proposedEn() }];
      await f.schedule(members, { notBefore: LATER });
      f.change(D, { 'tooltips/124.json': tip({ text: { en: entry('my text') } }, 124) });
      await f.push(PUSH1, [124]);
      // The preparation signs nothing itself: it adds the approval it was made from.
      if (prepared)
        f.change(D, {
          [paths(OP).request]: {
            ...f.read<object>(paths(OP).request)!,
            sourceIntent: { payload: '{}', sig: 'approval' },
            preparedRequestId: OP,
          },
        });
      const request = f.read(paths(OP).request)!;
      const log = (reason: string, value: unknown = request) =>
        cancelledLog({ sha: f.head(), value }, { ...alice, email: '' } as never, at, reason);
      const ended = (status: 'draft' | 'cancelled') => {
        const batch = f.batchFile();
        return {
          ...batch,
          status,
          preparation: null,
          opId: null,
          notBefore: null,
          zone: null,
          scheduledContentRevision: null,
          revision: batch.revision + 1,
        };
      };
      const preparing = (over: Partial<Batch> = {}) => ({
        ...f.batchFile(),
        status: 'preparing',
        revision: f.batchFile().revision + 1,
        preparation: {
          requestId: OP2,
          kind: 'save',
          returnStatus: 'scheduled',
          requestedAt: at,
          attempt: 1,
        },
        ...over,
      });
      const noDue = { 'schedule/due.json': { entries: [] } };
      const steps = {
        save: () =>
          f.change(D, { [batchPath]: preparing(), [publication]: request }, [paths(OP).request]),
        end: (action: 'unschedule' | 'cancel') =>
          f.change(
            D,
            {
              [batchPath]: ended(action === 'cancel' ? 'cancelled' : 'draft'),
              [paths(OP).log]: log(action),
              ...noDue,
            },
            [paths(OP).request],
          ),
        /** Cancel or Unschedule after a save: the request is already in the batch's folder. */
        endPreparing: (action: 'unschedule' | 'cancel') =>
          f.change(D, {
            [batchPath]: ended(action === 'cancel' ? 'cancelled' : 'draft'),
            [paths(OP).log]: log(action, f.read(publication)),
            ...noDue,
          }),
        /** A new time through lifecycle.ts: the new signed request arrives in the same commit. */
        newTime: async () => {
          const notBefore = '2030-03-17T20:00:00.000Z';
          const next = await f.signedBatch(OP2, members, notBefore, 1, at);
          f.change(
            D,
            {
              [batchPath]: { ...f.batchFile(), opId: OP2, notBefore },
              [paths(OP2).request]: next,
              [paths(OP).log]: log('rescheduled'),
              'schedule/due.json': {
                entries: [{ batchId: BATCH, opId: OP2, notBefore, claimed: false }],
              },
            },
            [paths(OP).request],
          );
        },
        /** A new time through admission.ts: the new request is signed after its preparation. */
        prepareNewTime: () =>
          f.change(
            D,
            {
              [batchPath]: preparing({
                opId: OP2,
                scheduledContentRevision: null,
                preparation: {
                  requestId: OP2,
                  kind: 'schedule',
                  returnStatus: 'scheduled',
                  requestedAt: at,
                  attempt: 1,
                },
              }),
              [publication]: request,
              [paths(OP).log]: log('rescheduled'),
            },
            [paths(OP).request],
          ),
      };
      return { ...f, f, request, log, preparing, ended, steps };
    }
    type Beside = Awaited<ReturnType<typeof beside>>;
    /** Runs `step` once, right before the publish lands. */
    function whileBuilding(f: Beside, step: () => unknown) {
      const atomic = f.git.casMany.bind(f.git);
      let done = false;
      f.git.casMany = (updates) => {
        if (!done) {
          done = true;
          step();
        }
        atomic(updates);
      };
    }
    function assertLanded(f: Beside) {
      const log = f.read<{ result: { status: string }; liveCommit: string }>(paths(PUSH1).log)!;
      expect(log.result.status).toBe('done');
      const receipt = f.pub.receipt(log.liveCommit, PUSH1)!;
      expect(receipt.entries.map(({ hash }) => hash)).toEqual([124]);
      expect(f.receipts(PUSH1)).toHaveLength(1);
      expect(f.receipts(OP)).toHaveLength(0);
      // Only the text of this publish is live. The batch's text is not.
      expect(f.read<Tooltip>('live/tooltips/124.json')?.text.en?.text).toBe('my text');
      expect(f.read<Tooltip>('live/tooltips/123.json')?.text.en?.text).toBe('reviewed');
      return log;
    }

    it.each<[string, (f: Beside) => unknown]>([
      ['a save into the batch', (f) => f.steps.save()],
      ['Unschedule', (f) => f.steps.end('unschedule')],
      ['Cancel', (f) => f.steps.end('cancel')],
      ['a new time that waits for its preparation', (f) => f.steps.prepareNewTime()],
      [
        'a save, and then Cancel',
        (f) => {
          f.steps.save();
          f.steps.endPreparing('cancel');
        },
      ],
      [
        'a save, and then Unschedule',
        (f) => {
          f.steps.save();
          f.steps.endPreparing('unschedule');
        },
      ],
      [
        'a save whose preparation failed',
        (f) => {
          f.steps.save();
          f.change(D, { [batchPath]: { ...f.batchFile(), status: 'needs_attention' } });
        },
      ],
    ])('publishes after %s', async (_label, step) => {
      const f = await beside();
      whileBuilding(f, () => step(f));
      await f.pub.operation(PUSH1);
      expect(f.tree()[paths(OP).request]).toBeUndefined();
      assertLanded(f);
    });

    it.each(['save', 'end'] as const)('publishes after a prepared batch: %s', async (step) => {
      const f = await beside(true);
      expect(f.request).toMatchObject({ preparedRequestId: OP });
      whileBuilding(f, () => (step === 'save' ? f.steps.save() : f.steps.end('cancel')));
      await f.pub.operation(PUSH1);
      expect(f.tree()[paths(OP).request]).toBeUndefined();
      assertLanded(f);
    });

    it('publishes after a new time with its request', async () => {
      const f = await beside();
      const record = f.pub.record.bind(f.pub);
      let done = false;
      f.pub.record = async (...args) => {
        if (!done) {
          done = true;
          await f.steps.newTime();
        }
        return record(...args);
      };
      await f.pub.operation(PUSH1);
      assertLanded(f);
      expect(f.batchFile()).toMatchObject({ status: 'scheduled', opId: OP2 });
      expect(f.tree()[paths(OP2).request]).toBeDefined();
    });

    it.each<[string, (f: Beside) => unknown]>([
      ['a save into the batch', (f) => f.steps.save()],
      ['Cancel', (f) => f.steps.end('cancel')],
    ])('publishes when %s comes between the first and the second build', async (_label, step) => {
      for (const moment of ['after the first', 'before the second'] as const) {
        const f = await beside();
        whileBuilding(f, () =>
          f.change(D, { 'tooltips/125.json': tip({ text: { en: entry('new') } }, 125) }),
        );
        let builds = 0;
        const build = f.pub['publishOperation'].bind(f.pub);
        f.pub['publishOperation'] = async (...args: Parameters<typeof build>) => {
          builds++;
          try {
            return await build(...args);
          } catch (error) {
            // The first build found the saved text. The next one has not read the head yet.
            if (builds === 1 && moment === 'after the first') step(f);
            throw error;
          }
        };
        const maintain = GlobalsPublisher.prototype.maintainAuthored;
        const upkeep = vi
          .spyOn(GlobalsPublisher.prototype, 'maintainAuthored')
          .mockImplementation(async function (this: GlobalsPublisher, ...args) {
            const checked = await maintain.apply(this, args);
            if (moment === 'before the second' && f.tree()[paths(OP).request]) step(f);
            return checked;
          });
        try {
          await f.pub.operation(PUSH1);
        } finally {
          upkeep.mockRestore();
        }
        expect(builds).toBe(2);
        expect(f.tree()[paths(OP).request]).toBeUndefined();
        assertLanded(f);
      }
    });

    it.each<[string, (f: Beside) => unknown]>([
      ['is gone without a trace', (f) => f.change(D, {}, [paths(OP).request])],
      [
        'is gone, and its log holds another request',
        (f) =>
          f.change(
            D,
            {
              [batchPath]: f.ended('cancelled'),
              [paths(OP).log]: f.log('cancel', { ...(f.request as object), sig: 'other' }),
            },
            [paths(OP).request],
          ),
      ],
      [
        'is gone, and its log holds no request',
        (f) =>
          f.change(
            D,
            {
              [batchPath]: f.ended('cancelled'),
              [paths(OP).log]: { ...f.log('x'), request: null },
            },
            [paths(OP).request],
          ),
      ],
      [
        'is gone, and its log says done',
        (f) =>
          f.change(
            D,
            {
              [batchPath]: f.ended('cancelled'),
              [paths(OP).log]: { ...f.log('cancel'), result: { status: 'done' } },
            },
            [paths(OP).request],
          ),
      ],
      [
        'is gone, and its log names a commit',
        (f) =>
          f.change(
            D,
            {
              [batchPath]: f.ended('cancelled'),
              [paths(OP).log]: { ...f.log('cancel'), liveCommit: f.git.head(L) },
            },
            [paths(OP).request],
          ),
      ],
      [
        'is gone, and the kept copy differs',
        (f) =>
          f.change(
            D,
            {
              [batchPath]: f.preparing(),
              [publication]: { ...(f.request as object), sig: 'other' },
            },
            [paths(OP).request],
          ),
      ],
      [
        'is gone, and nothing was kept',
        (f) => f.change(D, { [batchPath]: f.preparing() }, [paths(OP).request]),
      ],
      [
        'is gone, and its log names no request at all',
        (f) =>
          f.change(
            D,
            {
              [batchPath]: f.ended('cancelled'),
              [paths(OP).log]: { ...f.log('cancel'), request: undefined },
            },
            [paths(OP).request],
          ),
      ],
      [
        'is gone, and the kept copy is unreadable',
        (f) => {
          f.change(D, { [batchPath]: f.preparing() }, [paths(OP).request]);
          const head = f.head();
          const broken = { ...f.tree(), [publication]: f.git.writeBlob('{"payload":') };
          f.git.cas(D, head, f.git.commit(head, broken, 'Half a file'));
        },
      ],
      [
        'is gone, and the batch still says scheduled',
        (f) => f.change(D, { [publication]: f.request }, [paths(OP).request]),
      ],
      [
        'is gone, and the batch has another operation',
        (f) =>
          f.change(D, { [batchPath]: f.preparing({ opId: OP2 }), [publication]: f.request }, [
            paths(OP).request,
          ]),
      ],
      [
        'has other content',
        (f) =>
          f.change(D, {
            [batchPath]: f.preparing(),
            [publication]: f.request,
            [paths(OP).request]: { ...(f.request as object), sig: 'other' },
          }),
      ],
      [
        'moved, but a live text changed too',
        (f) => {
          f.steps.save();
          f.change(D, { 'live/tooltips/123.json': tip({ text: { en: entry('tampered') } }) });
        },
      ],
    ])('still refuses when the request %s', async (_label, step) => {
      const f = await beside();
      const live = f.git.head(L);
      whileBuilding(f, () => step(f));
      await f.pub.operation(PUSH1);
      expect(f.read(paths(PUSH1).log)).toMatchObject({
        result: { status: 'rejected', error: expect.stringContaining(refused) },
      });
      expect(f.git.head(L)).toBe(live);
      expect(f.read('live/tooltips/124.json')).toBeUndefined();
    });

    it('still refuses when a manual request of somebody else is gone', async () => {
      const f = await beside();
      await f.push(PUSH2, [123]);
      const live = f.git.head(L);
      const value = f.read(paths(PUSH2).request);
      whileBuilding(f, () =>
        f.change(D, { [paths(PUSH2).log]: f.log('cancel', value) }, [paths(PUSH2).request]),
      );
      await f.pub.operation(PUSH1);
      expect(f.read(paths(PUSH1).log)).toMatchObject({ result: { status: 'rejected' } });
      expect(f.git.head(L)).toBe(live);
    });

    it('never lands when its own request is gone', async () => {
      const f = await beside();
      const live = f.git.head(L);
      whileBuilding(f, () => f.change(D, {}, [paths(PUSH1).request]));
      await f.pub.operation(PUSH1).catch(() => undefined);
      expect(f.git.head(L)).toBe(live);
      expect(f.receipts(PUSH1)).toHaveLength(0);
    });

    it('refuses a moved request beside a file with another mode', async () => {
      const f = await beside();
      const source = f.head();
      f.steps.save();
      const next = f.head();
      expect(f.pub['sourceAdvance'](source, next, f.tree(), PUSH1)).toBe('rebuild');
      const git = f.git as { treeModes?: (commit: string) => Record<string, string> };
      git.treeModes = (commit) =>
        Object.fromEntries(
          Object.keys(f.git.tree(commit)).map((path) => [
            path,
            path === paths(OP).request ? '100755' : '100644',
          ]),
        );
      expect(f.pub['sourceAdvance'](source, next, f.tree(), PUSH1)).toBe('blocked');
    });
  });

  it('a ready reschedule committed before claim RECORD keeps its new due date', async () => {
    const f = await setup();
    const members = [{ hash: 123, base: tip(), proposed: proposedEn() }];
    await f.schedule(members);
    const live = f.git.head(L);
    const record = f.pub.record.bind(f.pub);
    f.pub.record = async (...args) => {
      if (args[6] && f.batchFile().opId === OP) {
        const request = await f.signedBatch(OP2, members, LATER, 1, new Date(START).toISOString());
        f.change(
          D,
          {
            [paths(OP2).request]: request,
            [`schedule/batches/${BATCH}/batch.json`]: {
              ...f.batchFile(),
              opId: OP2,
              claim: null,
              status: 'scheduled',
              notBefore: LATER,
            },
            'schedule/due.json': {
              entries: [{ batchId: BATCH, opId: OP2, notBefore: LATER, claimed: false }],
            },
          },
          [paths(OP).request],
        );
      }
      return record(...args);
    };
    await f.pub.run();
    expect(f.git.head(L)).toBe(live);
    expect(f.git.head(paths(OP).candidate)).toBeUndefined();
    expect(f.batchFile()).toMatchObject({ status: 'scheduled', opId: OP2, notBefore: LATER });
    expect(f.read<Due>('schedule/due.json')?.entries[0].opId).toBe(OP2);
    f.clock.now = Date.parse(LATER);
    await f.pub.run();
    assertPublished(f, OP2);
    expect(f.receipts(OP)).toHaveLength(0);
  });

  it('a batch not yet due is neither drained nor pending; it publishes once due', async () => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }], { notBefore: LATER });
    expect(f.pub.queue(f.head())).toEqual([]);
    const before = f.head();
    await f.pub.run();
    expect(f.head()).toBe(before);
    expect(f.batchFile().status).toBe('scheduled');
    const bundle = f.pub.read<{ publishQueue: unknown[]; scheduledQueue: unknown[] }>(
      f.git.tree(f.git.head('refs/heads/editor-data-bundle')!),
      'bundle.json',
    )!;
    expect(bundle.publishQueue).toEqual([]);
    expect(bundle.scheduledQueue).toEqual([
      {
        opId: OP,
        kind: 'batch',
        batchId: BATCH,
        requester: alice,
        hashes: [123],
        createdAt: '2030-03-17T12:00:00.000Z',
        notBefore: LATER,
      },
    ]);
    f.clock.now = Date.parse(LATER);
    expect(f.pub.queue(f.head())).toEqual([OP]);
    await f.pub.run();
    assertPublished(f);
  });

  it('drains FIFO with manual pushes: the batch sits at its notBefore', async () => {
    const f = await setup();
    f.change(D, { 'tooltips/124.json': tip({}, 124) });
    await f.push(PUSH1, [124], '2030-03-17T17:00:00.000Z');
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    await f.push(PUSH2, [124], '2030-03-17T17:56:00.000Z');
    expect(f.pub.queue(f.head())).toEqual([PUSH1, OP, PUSH2]);
    const bundle = () =>
      f.pub.read<{ publishQueue: { opId: string; kind?: string }[] }>(
        f.git.tree(f.git.head('refs/heads/editor-data-bundle')!),
        'bundle.json',
      )!;
    f.pub.bundle();
    expect(bundle().publishQueue.map((e) => [e.opId, e.kind])).toEqual([
      [PUSH1, undefined],
      [OP, 'batch'],
      [PUSH2, undefined],
    ]);
    await f.pub.run();
    assertPublished(f);
    const history = f.git.history(L);
    const landed = (id: string) => history.findIndex((c) => f.git.tree(c)[paths(id).receipt]);
    expect(landed(PUSH1)).toBeGreaterThan(0);
    expect(landed(OP)).toBeGreaterThan(landed(PUSH1));
    expect(landed(PUSH2)).toBeGreaterThan(landed(OP));
    expect(f.pub.queue(f.head())).toEqual([]);
  });

  it('R1: translation saves after scheduling publish exactly once, with the latest translation', async () => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    f.translationSave(123, 'de', 'erste');
    f.translationSave(123, 'de', 'zweite');
    f.translationSave(123, 'fr', 'premier');
    await f.pub.run();
    await f.pub.run();
    assertPublished(f);
    const current = f.read<Tooltip>('tooltips/123.json')!;
    expect(current.text.de!.text).toBe('zweite');
    expect(current.text.fr!.text).toBe('premier');
    expect(JSON.stringify(f.live().perks[123])).toContain('zweite');
  });

  it('reschedule: the Worker swaps the request; the new opId publishes', async () => {
    const f = await setup();
    const members = [{ hash: 123, base: tip(), proposed: proposedEn() }];
    await f.schedule(members, { notBefore: LATER });
    const batch = f.batchFile();
    f.change(
      D,
      {
        [`schedule/batches/${BATCH}/batch.json`]: {
          ...batch,
          opId: OP2,
          notBefore: DUE,
          revision: batch.revision + 1,
        },
        [paths(OP2).request]: await f.signedBatch(OP2, members, DUE, 1, '2030-03-17T12:30:00.000Z'),
        [paths(OP).log]: { result: { status: 'cancelled' } },
        'schedule/due.json': {
          entries: [{ batchId: BATCH, opId: OP2, notBefore: DUE, claimed: false }],
        },
      },
      [paths(OP).request],
    );
    await f.pub.run();
    assertPublished(f, OP2);
    expect(f.read(paths(OP).log)).toEqual({ result: { status: 'cancelled' } });
  });

  it('superseded: a stale old request never touches the batch of a newer opId', async () => {
    const f = await setup();
    const members = [{ hash: 123, base: tip(), proposed: proposedEn() }];
    await f.schedule(members, { opId: OP, notBefore: '2030-03-17T17:50:00.000Z' });
    const batch = f.batchFile();
    // A reschedule whose old request lingered (e.g. restored by a buggy write).
    f.change(D, {
      [`schedule/batches/${BATCH}/batch.json`]: {
        ...batch,
        opId: OP2,
        notBefore: DUE,
        revision: batch.revision + 1,
      },
      [paths(OP2).request]: await f.signedBatch(OP2, members, DUE, 1, '2030-03-17T12:30:00.000Z'),
      'schedule/due.json': {
        entries: [{ batchId: BATCH, opId: OP2, notBefore: DUE, claimed: false }],
      },
    });
    expect(f.pub.queue(f.head())).toEqual([OP, OP2]);
    await f.pub.operation(OP);
    expect(f.read<{ result: { status: string; error: string } }>(paths(OP).log)!.result).toEqual({
      status: 'superseded',
      error: supersededMessage,
    });
    expect(f.batchFile()).toMatchObject({ status: 'scheduled', opId: OP2, result: null });
    expect(f.read<Due>('schedule/due.json')!.entries).toHaveLength(1);
    await f.pub.run();
    assertPublished(f, OP2);
    expect(f.receipts(OP)).toHaveLength(0);
  });

  it('R2: an unschedule landing before the claim wins; no candidate is ever built', async () => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    const live = f.git.head(L);
    const cas = f.git.cas.bind(f.git);
    let raced = false;
    f.git.cas = (ref, old, next) => {
      if (ref === D && !raced) {
        raced = true;
        cas(D, old, f.unscheduleCommit(old!));
      }
      cas(ref, old, next);
    };
    await f.pub.run();
    expect(raced).toBe(true);
    expect(f.git.head(L)).toBe(live);
    expect(f.git.head(paths(OP).candidate)).toBeUndefined();
    expect(f.batchFile()).toMatchObject({ status: 'draft', claim: null, result: null });
    expect(f.read(paths(OP).log)).toEqual({ result: { status: 'cancelled' } });
    expect(f.read<Tooltip>('tooltips/123.json')).toEqual(tip());
  });

  it('R2: an unschedule computed before the claim but landing after it loses its CAS', async () => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    const preClaim = f.head();
    const late = f.unscheduleCommit(preClaim);
    const cas = f.git.cas.bind(f.git);
    const atomic = f.git.casMany.bind(f.git);
    let refused = false;
    f.git.casMany = (updates) => {
      if (!refused) {
        expect(() => cas(D, preClaim, late)).toThrow(RefRace);
        // The Worker re-reads the head: the batch is claimed, so it refuses (409).
        expect(() => f.unscheduleCommit(f.head())).toThrow('Publishing started');
        refused = true;
      }
      atomic(updates);
    };
    await f.pub.run();
    expect(refused).toBe(true);
    assertPublished(f);
  });

  it.each(['after the claim', 'after the candidate', 'mid-RECORD'] as const)(
    'R11 crash %s: the cron alone finishes the same opId exactly once',
    async (when) => {
      const f = await setup();
      await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
      const cas = f.git.cas.bind(f.git);
      const atomic = f.git.casMany.bind(f.git);
      f.git.cas = (ref, old, next) => {
        if (when === 'after the claim' && ref === paths(OP).candidate) throw new Error('crash');
        cas(ref, old, next);
      };
      f.git.casMany = (updates) => {
        if (when === 'mid-RECORD') {
          atomic(updates);
          throw new Error('acknowledgement lost');
        }
        throw new Error('runner crash');
      };
      await expect(f.pub.run()).rejects.toThrow();
      const batch = f.batchFile();
      if (when === 'mid-RECORD') assertPublished(f);
      else {
        expect(batch.status).toBe('publishing');
        expect(f.receipts()).toHaveLength(0);
        expect(f.read<Due>('schedule/due.json')!.entries).toEqual([
          { batchId: BATCH, opId: OP, notBefore: DUE, claimed: true },
        ]);
      }
      expect(f.git.head(paths(OP).candidate) !== undefined).toBe(when !== 'after the claim');
      f.git.cas = cas;
      f.git.casMany = atomic;
      f.clock.now = START + 600_000;
      await f.pub.run();
      const { batch: done, receipt } = assertPublished(f);
      expect(done.events.filter((e) => e.action === 'claim')).toHaveLength(1);
      expect(done.result!.landedAtSource).toBe('cas');
      // The resumed run used S' (the original claim commit), never a later head.
      expect(receipt.sourceCommit).toBe(
        f.git.history(D).find((c) => f.batchAt(c)?.status === 'publishing'),
      );
      await f.pub.run();
      expect(f.receipts()).toHaveLength(1);
    },
  );

  it('rejects a batch candidate whose marker differs from its approved composition', async () => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    const create = f.pub.createCandidate.bind(f.pub);
    f.pub.createCandidate = (opId, blob, live, receipt) => {
      receipt.entries[0].digest = '0'.repeat(64);
      return create(opId, blob, live, receipt);
    };
    const before = f.git.head(L);
    await f.pub.run();
    expect(f.git.head(L)).toBe(before);
    expect(f.receipts()).toHaveLength(0);
    expect(f.batchFile().result).toMatchObject({
      status: 'rejected',
      error: expect.stringContaining('Tooltip 123 would publish a different revision'),
    });
  });

  it.each([false, true])(
    'fails closed for a batch receipt with the approved markers and a different export (landed=%s)',
    async (landed) => {
      const f = await setup();
      await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
      const create = f.pub.createCandidate.bind(f.pub);
      f.pub.createCandidate = (opId, blob, live, receipt) => {
        receipt.exported = exportLegacy(
          [proposedEn('different text')],
          receipt.now,
          f.options.facts,
        );
        const candidate = create(opId, blob, live, receipt);
        if (landed) f.git.cas(L, live, candidate.c);
        return candidate;
      };
      const before = f.git.head(L);
      if (landed) {
        await expect(f.pub.run()).rejects.toThrow('Publication already landed. Operator required');
        expect(f.batchFile().status).toBe('publishing');
        expect(f.receipts()).toHaveLength(1);
      } else {
        await f.pub.run();
        expect(f.git.head(L)).toBe(before);
        expect(f.receipts()).toHaveLength(0);
        expect(f.batchFile().result).toMatchObject({
          status: 'rejected',
          error: expect.stringContaining('Publication receipt export'),
        });
      }
    },
  );

  it('sec F1: a claimed batch drains before a push that landed after its claim (never overwritten)', async () => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    const cas = f.git.cas.bind(f.git);
    f.git.cas = (ref, old, next) => {
      if (ref === paths(OP).candidate) throw new Error('crash');
      cas(ref, old, next);
    };
    await expect(f.pub.run()).rejects.toThrow('Candidate create unresolved');
    f.git.cas = cas;
    expect(f.batchFile().status).toBe('publishing');
    // A French save and its manual push, signed before notBefore but committed after the claim
    // (Worker latency or clock skew): by createdAt alone it would sort ahead of the batch.
    f.change(D, {
      'tooltips/123.json': tip({ text: { en: entry('reviewed'), fr: entry('sauvé') } }),
    });
    await f.push(PUSH1, [123], '2030-03-17T17:54:00.000Z');
    expect(f.pub.queue(f.head())).toEqual([OP, PUSH1]);
    await f.pub.run();
    assertPublished(f);
    // The push now names a tooltip the batch activation moved: stale, never published over the
    // batch, and live never held the French text it would have dropped.
    expect(f.read<{ result: { status: string } }>(paths(PUSH1).log)!.result.status).toBe('stale');
    expect(f.receipts(PUSH1)).toHaveLength(0);
    expect(f.read<Tooltip>('tooltips/123.json')!.text).toMatchObject({
      en: { text: 'batch text' },
      fr: { text: 'sauvé' },
    });
  });

  it('sec F2: claimCommit fails closed when its walk ends inside the claimed run', async () => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    f.git.cas = ((cas) => (ref: string, old: string | undefined, next: string | undefined) => {
      if (ref === paths(OP).candidate) throw new Error('crash');
      cas(ref, old, next);
    })(f.git.cas.bind(f.git));
    await expect(f.pub.run()).rejects.toThrow();
    const history = f.git.history(D);
    const claimedOnly = history.filter((c) => f.batchAt(c)?.status === 'publishing');
    expect(f.pub.claimCommit(BATCH, OP)).toBe(claimedOnly[0]);
    f.git.history = () => claimedOnly;
    expect(() => f.pub.claimCommit(BATCH, OP)).toThrow('operator required');
  });

  it('code P1: a push admitted during the claim race drains first; a failed RECORD recovers the batch first', async () => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    // Sign the push now (createdAt 17:50 < notBefore 17:55) on a side commit; it lands mid-claim.
    const unsigned = f.head();
    await f.push(PUSH1, [123], '2030-03-17T17:50:00.000Z');
    const pending = f.head();
    f.git.cas(D, pending, unsigned);
    const cas = f.git.cas.bind(f.git);
    const atomic = f.git.casMany.bind(f.git);
    let raced = false,
      recordFailed = false;
    f.git.cas = (ref, old, next) => {
      if (ref === D && !raced) {
        // The Worker admits a manual request (signed before notBefore) while the batch plans.
        raced = true;
        f.change(D, {
          [paths(PUSH1).request]: f.read(paths(PUSH1).request, f.git.tree(pending)),
        });
      }
      cas(ref, old, next);
    };
    f.git.casMany = (updates) => {
      if (!recordFailed && f.batchFile().status === 'publishing') {
        recordFailed = true;
        throw new Error('record unavailable');
      }
      atomic(updates);
    };
    await expect(f.pub.run()).rejects.toThrow('record unavailable');
    expect(raced).toBe(true);
    expect(f.batchFile().status).toBe('publishing');
    expect(f.pub.queue(f.head())[0]).toBe(OP);
    f.git.cas = cas;
    f.git.casMany = atomic;
    await f.pub.run();
    assertPublished(f);
    const history = f.git.history(L);
    const landed = (id: string) => history.findIndex((c) => f.git.tree(c)[paths(id).receipt]);
    expect(landed(PUSH1)).toBeGreaterThan(0);
    expect(landed(OP)).toBeGreaterThan(landed(PUSH1));
    expect(f.read<Tooltip>('live/tooltips/123.json')!.text.en!.text).toBe('batch text');
    expect(JSON.stringify(f.live().perks[123])).toContain('batch text');
  });

  it('code P2: a claim resumed after more than 1,000 later commits still finds S', async () => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    const cas = f.git.cas.bind(f.git);
    f.git.cas = (ref, old, next) => {
      if (ref === paths(OP).candidate) throw new Error('crash');
      cas(ref, old, next);
    };
    await expect(f.pub.run()).rejects.toThrow();
    f.git.cas = cas;
    const real = f.git.history(D);
    const claim = real.find((c) => f.batchAt(c)?.status === 'publishing')!;
    // 1,500 later claimed commits (a long outage with saves), without building them.
    const long = [...real, ...Array<string>(1500).fill(real.at(-1)!)];
    const history = f.git.history.bind(f.git);
    f.git.history = (ref) => (ref === f.head() ? long : history(ref));
    expect(f.pub.claimCommit(BATCH, OP)).toBe(claim);
    await f.pub.run();
    f.git.history = history;
    const { receipt } = assertPublished(f);
    expect(receipt.sourceCommit).toBe(claim);
  });

  it('code P2: an identical concurrent English edit publishes the activated stamps (byte identity)', async () => {
    const proposed = proposedEn();
    const concurrent = tip({ text: { en: entry('batch text', '2030-03-17T13:00:00.000Z') } });
    const batched = await setup();
    await batched.schedule([{ hash: 123, base: tip(), proposed }]);
    batched.change(D, { 'tooltips/123.json': concurrent });
    await batched.pub.run();
    assertPublished(batched);
    expect(batched.read<Tooltip>('tooltips/123.json')).toEqual(concurrent);
    expect(batched.read<Tooltip>('live/tooltips/123.json')).toEqual(concurrent);
    const manual = await setup();
    manual.change(D, { 'tooltips/123.json': concurrent });
    await manual.push(PUSH1, [123]);
    await manual.pub.run();
    expect(manual.receipts(PUSH1)).toHaveLength(1);
    const bytes = (f: Fixture) => f.git.blob(f.git.tree(f.git.head(L)!)['liveDescriptions.json']);
    expect(bytes(batched)).toBe(bytes(manual));
    expect(batched.read('live/pushed.json')).toEqual(manual.read('live/pushed.json'));
  });

  it.each(['landed, acknowledgement lost', 'frozen candidate'] as const)(
    'sec N1: a push in flight (%s) drains before a "Publish now" batch committed after its run began',
    async (state) => {
      const f = await setup();
      f.clock.now = Date.parse('2030-03-17T17:55:20.000Z');
      const saved = tip({ text: { en: entry('reviewed'), fr: entry('sauvé') } });
      f.change(D, { 'tooltips/123.json': saved });
      await f.push(PUSH1, [123], '2030-03-17T17:55:10.000Z');
      const atomic = f.git.casMany.bind(f.git);
      f.git.casMany = (updates) => {
        if (state !== 'frozen candidate') atomic(updates);
        throw new Error('runner crash');
      };
      await expect(f.pub.run()).rejects.toThrow('runner crash');
      f.git.casMany = atomic;
      // "Publish now" signed at 17:55:00 (before the push) whose commit landed after run 1 began.
      await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }], {
        notBefore: '2030-03-17T17:55:00.000Z',
        createdAt: '2030-03-17T17:55:00.000Z',
      });
      f.clock.now = Date.parse('2030-03-17T17:56:00.000Z');
      expect(f.pub.queue(f.head())).toEqual(state === 'frozen candidate' ? [PUSH1, OP] : [OP]);
      await f.pub.run();
      assertPublished(f);
      // Root condition: live = the push, then the batch, each exactly once.
      expect(f.receipts(PUSH1)).toHaveLength(1);
      expect(f.receipts(OP)).toHaveLength(1);
      const history = f.git.history(L);
      const landed = (id: string) => history.findIndex((c) => f.git.tree(c)[paths(id).receipt]);
      expect(landed(PUSH1)).toBeGreaterThan(0);
      expect(landed(OP)).toBeGreaterThan(landed(PUSH1));
      expect(f.read<{ result: { status: string } }>(paths(PUSH1).log)!.result.status).toBe('done');
      // Live equals a manual publish of current: the batch English and the pushed French.
      const current = f.read<Tooltip>('tooltips/123.json')!;
      expect(current.text.en!.text).toBe('batch text');
      expect(current.text.fr!.text).toBe('sauvé');
      expect(f.read<Tooltip>('live/tooltips/123.json')).toEqual(current);
      const perk = JSON.stringify(f.live().perks[123]);
      expect(perk).toContain('batch text');
      expect(perk).toContain('sauvé');
    },
  );

  it.each(['schedule/due.json', 'schedule/index.json'])(
    'code P2: a malformed %s never stops the drain, and the derived index is refreshed',
    async (path) => {
      const f = await setup();
      await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
      const h = f.head(),
        t = f.git.tree(h);
      t[path] = f.git.writeBlob('{');
      f.git.cas(D, h, f.git.commit(h, t, 'Corrupt advisory file'));
      const broken = f.tree()[path];
      await f.pub.run();
      const batch = f.batchFile();
      expect(batch.status).toBe('published');
      expect(f.receipts()).toHaveLength(1);
      if (path === 'schedule/index.json')
        expect(f.read<ScheduleIndex>(path)!.batches[0].status).toBe('published');
      else expect(f.tree()[path]).toBe(broken);
    },
  );

  it('R14: a new tooltip absent at claim and RECORD is created; first publication is whole (C4)', async () => {
    const f = await setup();
    const created = tip({ text: { en: entry('brand new') } }, 125);
    await f.schedule([{ hash: 125, base: null, proposed: created }]);
    await f.pub.run();
    const { batch } = assertPublished(f);
    expect(f.read<Tooltip>('tooltips/125.json')).toEqual(created);
    expect(f.read<Tooltip>('live/tooltips/125.json')).toEqual(created);
    expect(batch.result!.outcomes).toEqual([{ hash: 125, status: 'created' }]);
  });

  it('R14: a tooltip created before the claim makes the batch stale ($exists), back to draft', async () => {
    const f = await setup();
    const created = tip({ text: { en: entry('brand new') } }, 125);
    await f.schedule([{ hash: 125, base: null, proposed: created }]);
    f.change(D, { 'tooltips/125.json': tip({ text: { en: entry('someone else') } }, 125) });
    await f.pub.run();
    expect(f.receipts()).toHaveLength(0);
    const batch = f.batchFile();
    expect(batch).toMatchObject({
      status: 'draft',
      opId: null,
      claim: null,
      scheduledContentRevision: null,
      result: {
        opId: OP,
        status: 'stale',
        outcomes: [{ hash: 125, status: 'stale', fields: ['$exists'] }],
      },
    });
    expect(batch.events.at(-1)!.action).toBe('stale');
    expect(f.read<Due>('schedule/due.json')!.entries).toEqual([]);
    expect(f.read<ScheduleIndex>('schedule/index.json')!.batches[0]).toMatchObject({
      status: 'draft',
      opId: null,
    });
  });

  it.each([
    { hash: 123, base: tip(), field: 'text.en', name: 'Thing' },
    { hash: 125, base: null, field: '$exists', name: 'New' },
  ])(
    'an edit after claim conflicting on $field needs attention without a receipt',
    async ({ hash, base, field, name }) => {
      const f = await setup();
      const path = `tooltips/${hash}.json`;
      const proposed = tip({ text: { en: entry('batch text') } }, hash);
      const theirs = tip({ text: { en: entry('someone else') } }, hash);
      await f.schedule([{ hash, base, proposed }]);
      const atomic = f.git.casMany.bind(f.git);
      let saved = false;
      f.git.casMany = (updates) => {
        if (!saved) {
          saved = true;
          f.change(D, { [path]: theirs });
        }
        atomic(updates);
      };
      await f.pub.run();
      expect(f.read<Tooltip>(path)).toEqual(theirs);
      expect(f.read(`live/${path}`)).toEqual(base ?? undefined);
      expect(f.receipts()).toHaveLength(0);
      expect(f.batchFile()).toMatchObject({
        status: 'needs_attention',
        result: {
          error: expect.stringContaining(`for ${name}`),
          outcomes: [{ hash, fields: [field] }],
        },
      });
    },
  );

  it('R15: failure returns to draft; a rebase and a reschedule with a new opId publish', async () => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    const moved = tip({ text: { en: entry('moved on', '2030-03-17T12:10:00.000Z') } });
    f.change(D, {
      'tooltips/123.json': moved,
      'live/tooltips/123.json': moved,
      'live/pushed.json': { 123: await publishableHash(moved) },
    });
    await f.pub.run();
    expect(f.batchFile()).toMatchObject({
      status: 'draft',
      result: { status: 'stale', outcomes: [{ hash: 123, status: 'stale', fields: ['text.en'] }] },
    });
    const oldDraft = f.head();
    await f.pub.run();
    expect(f.head()).toBe(oldDraft);
    // Rebase (base = current) and schedule again with a new opId.
    const members = [{ hash: 123, base: moved, proposed: proposedEn() }];
    const draft = f.batchFile();
    f.change(D, {
      ...f.memberFiles(members),
      [`schedule/batches/${BATCH}/batch.json`]: {
        ...draft,
        status: 'scheduled',
        opId: OP2,
        notBefore: DUE,
        scheduledContentRevision: 1,
        revision: draft.revision + 1,
      },
      [paths(OP2).request]: await f.signedBatch(OP2, members, DUE, 1, '2030-03-17T17:58:00.000Z'),
      'schedule/due.json': {
        entries: [{ batchId: BATCH, opId: OP2, notBefore: DUE, claimed: false }],
      },
    });
    await f.pub.run();
    assertPublished(f, OP2);
    expect(f.read<{ result: { status: string } }>(paths(OP).log)!.result.status).toBe('stale');
  });

  it('recovers an alias-only batch receipt interrupted before RECORD across the stamp upgrade', async () => {
    const f = await setup();
    const base = tip({ legacy: { lastUpload: START - 1000, uploadedBy: 'original' } });
    const previous = f.live();
    f.change(L, {
      'liveDescriptions.json': {
        ...previous,
        perks: { ...previous.perks, ...exportLegacy([base], START, f.options.facts) },
      },
    });
    f.change(D, { 'tooltips/123.json': base, 'live/tooltips/123.json': base });
    f.options.aliases = { 456: { to: 123, kind: 'sandbox' } };
    const proposed = tip({
      ...base,
      bungieSnapshot: { description: 'New Bungie snapshot', snapshotAt: DUE },
    });
    await f.schedule([{ hash: 123, base, proposed }]);

    const interrupted = vi
      .spyOn(f.pub, 'record')
      .mockImplementationOnce(async (_id, receipt, candidate) => {
        expect(receipt?.batchId).toBe(BATCH);
        expect(receipt?.changed).toEqual([123]);
        f.git.cas(L, f.git.head(L), candidate!);
        throw new Error('Record interrupted after batch LIVE landed');
      });
    await expect(f.pub.run()).rejects.toThrow('Record interrupted after batch LIVE landed');
    interrupted.mockRestore();
    const landed = f.git.head(L)!;
    expect(f.read(paths(OP).log)).toBeUndefined();
    const pin = f.read<{ capabilities: string[] }>('.publisher/PIN')!;
    const repin = {
      ...pin,
      sourceSha: 'd'.repeat(40),
      sha256: 'e'.repeat(64),
      capabilities: [...pin.capabilities, 'aliasUploadStampV1'],
    };
    f.change(D, { '.publisher/PIN': repin });
    await new Publisher(f.git, {
      ...f.options,
      publisherSha: repin.sourceSha,
      publisherDigest: repin.sha256,
    }).operation(OP);
    assertPublished(f);
    expect(f.git.head(L)).toBe(landed);
    expect(f.live().perks[123]).toMatchObject({ lastUpload: f.clock.now, uploadedBy: 'alice' });
  });

  it('R3 + R12: a legacy landed receipt still records and resolves an activation conflict', async () => {
    const f = await setup();
    const base = tip({ text: { en: entry('reviewed'), de: entry('alt') } });
    f.change(D, {
      'tooltips/123.json': base,
      'live/tooltips/123.json': base,
      'live/pushed.json': { 123: await publishableHash(base) },
    });
    const at = '2030-03-17T12:00:00.000Z';
    const proposed = tip({
      text: { en: entry('batch en', at), de: entry('batch de', at) },
      custom: { name: 'Batch name', categoryId: 'perks' },
    });
    await f.schedule([{ hash: 123, base, proposed }]);
    // A manual request created after notBefore, still queued behind the batch.
    await f.push(PUSH1, [123], '2030-03-17T17:58:00.000Z');
    const theirs = tip({
      text: { en: entry('their en', '2030-03-17T17:59:00.000Z'), de: base.text.de },
    });
    const cas = f.git.cas.bind(f.git);
    let saved = false;
    const atomic = f.git.casMany.bind(f.git);
    f.git.casMany = (updates) => {
      if (!saved) {
        saved = true;
        f.change(D, { 'tooltips/123.json': theirs });
        const live = updates.find(({ ref }) => ref === L)!;
        cas(L, live.old, live.next);
        throw new RefRace('Legacy LIVE landed by itself');
      }
      atomic(updates);
    };
    await f.pub.run();
    f.git.casMany = atomic;
    assertPublished(f);
    expect(f.read<Tooltip>('tooltips/123.json')).toEqual(theirs);
    const conflict = f.read<ActivationConflict>('schedule/activation-conflicts/123.json')!;
    expect(conflict).toMatchObject({
      batchId: BATCH,
      opId: OP,
      fields: ['text.en'],
      changed: ['text.en', 'text.de', 'custom'],
      base,
      proposed,
      currentAtRecord: theirs,
    });
    expect(f.batchFile().result!.outcomes).toEqual([
      { hash: 123, status: 'conflict', fields: ['text.en'] },
    ]);
    expect(f.read<{ result: unknown }>(paths(PUSH1).log)!.result).toEqual({
      status: 'rejected',
      error: `${resolveActivationMessage}: 123`,
    });
    expect(f.receipts(PUSH1)).toHaveLength(0);
    // R12 through the core resolver on the RECORD file: an edit between RECORD and resolution
    // makes `custom` conflict too (409 lists it); clean fields (the German Y) take the batch value.
    const edited = { ...theirs, custom: { name: 'Their name', categoryId: 'perks' } };
    f.change(D, { 'tooltips/123.json': edited });
    const input = { base: conflict.base, proposed: conflict.proposed, current: edited };
    expect(resolveActivation({ ...input, choices: { 'text.en': 'upcoming' } })).toEqual({
      ok: false,
      missing: ['custom'],
    });
    expect(
      resolveActivation({
        ...input,
        choices: { 'text.en': 'current', 'text.de': 'current', custom: 'current' },
      }),
    ).toEqual({ ok: true, tooltip: edited });
    const resolved = resolveActivation({
      ...input,
      choices: { 'text.en': 'upcoming', custom: 'current' },
    });
    if (!resolved.ok || !resolved.tooltip) throw new Error('unresolved');
    expect(resolved.tooltip.text.en!.text).toBe('batch en');
    expect(resolved.tooltip.text.de!.text).toBe('batch de');
    expect(resolved.tooltip.custom).toEqual(edited.custom);
    // The Worker's resolve commit writes the tooltip and deletes the file together.
    f.change(D, { 'tooltips/123.json': resolved.tooltip }, [
      'schedule/activation-conflicts/123.json',
    ]);
    await f.push(PUSH2, [123], '2030-03-17T18:05:00.000Z');
    await f.pub.run();
    expect(f.receipts(PUSH2)).toHaveLength(1);
    expect(f.read<Tooltip>('live/tooltips/123.json')).toEqual(resolved.tooltip);
  });

  it('unrelated saved work stays out of live and stays in current (I3)', async () => {
    const f = await setup();
    const current = tip({ text: { en: entry('reviewed'), de: entry('unpublished de') } });
    f.change(D, { 'tooltips/123.json': current });
    await f.schedule([
      {
        hash: 123,
        base: current,
        proposed: {
          ...current,
          text: { ...current.text, en: entry('batch en', '2030-03-17T12:00:00.000Z') },
        },
      },
    ]);
    await f.pub.run();
    assertPublished(f);
    expect(f.read<Tooltip>('live/tooltips/123.json')!.text).toEqual({
      en: entry('batch en', '2030-03-17T12:00:00.000Z'),
    });
    expect(JSON.stringify(f.live().perks[123])).not.toContain('unpublished de');
    expect(f.read<Tooltip>('tooltips/123.json')!.text.de!.text).toBe('unpublished de');
  });

  it('unpublished fields are refused at the claim (root ruling), back to draft', async () => {
    const f = await setup();
    const current = tip({
      text: { en: entry('saved, not published', '2030-03-17T10:00:00.000Z') },
    });
    f.change(D, { 'tooltips/123.json': current });
    await f.schedule([{ hash: 123, base: current, proposed: proposedEn() }]);
    await f.pub.run();
    expect(f.receipts()).toHaveLength(0);
    expect(f.batchFile()).toMatchObject({
      status: 'draft',
      result: {
        status: 'stale',
        outcomes: [{ hash: 123, status: 'unpublished', fields: ['text.en'] }],
      },
    });
  });

  it('C3: pushed without a snapshot is stale and never falls back to current', async () => {
    const f = await setup();
    f.change(D, {}, ['live/tooltips/123.json']);
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    await f.pub.run();
    expect(f.receipts()).toHaveLength(0);
    expect(f.batchFile().result).toMatchObject({
      status: 'stale',
      outcomes: [{ hash: 123, status: 'stale', reason: missingSnapshotReason }],
    });
  });

  it('C4: a never-published tooltip publishes the whole proposal', async () => {
    const f = await setup();
    const current = tip({ text: { en: entry('never published') }, associated: [] }, 124);
    f.change(D, { 'tooltips/124.json': current });
    const proposed = { ...current, text: { ...current.text, de: entry('neu') } };
    await f.schedule([{ hash: 124, base: current, proposed }]);
    await f.pub.run();
    assertPublished(f);
    expect(f.read<Tooltip>('live/tooltips/124.json')).toEqual(proposed);
  });

  it('R17: legacy and bungieSnapshot edits publish and activate', async () => {
    const f = await setup();
    const proposed = tip({
      bungieSnapshot: { description: 'Bungie text', snapshotAt: '2030-03-17T12:00:00.000Z' },
      legacy: { uploadToLive: true },
    });
    await f.schedule([{ hash: 123, base: tip(), proposed }]);
    await f.pub.run();
    assertPublished(f);
    for (const path of ['tooltips/123.json', 'live/tooltips/123.json'])
      expect(f.read<Tooltip>(path)).toMatchObject({
        bungieSnapshot: { description: 'Bungie text' },
        legacy: { uploadToLive: true },
      });
  });

  it('Q4: an upcoming translation wins a current edit saved after claim in the due second', async () => {
    const f = await setup();
    await f.schedule([
      {
        hash: 123,
        base: tip(),
        proposed: tip({ text: { en: entry('reviewed'), fr: entry('à venir') } }),
      },
    ]);
    f.clock.now = Date.parse(DUE);
    const atomic = f.git.casMany.bind(f.git);
    let saved = false;
    f.git.casMany = (updates) => {
      if (!saved) {
        saved = true;
        f.change(D, {
          'tooltips/123.json': tip({ text: { en: entry('reviewed'), fr: entry('courant', DUE) } }),
        });
      }
      atomic(updates);
    };
    await f.pub.run();
    assertPublished(f);
    expect(f.read<Tooltip>('tooltips/123.json')!.text.fr!.text).toBe('à venir');
    expect(f.read<Tooltip>('live/tooltips/123.json')!.text.fr!.text).toBe('à venir');
    expect(f.read('schedule/activation-conflicts/123.json')).toBeUndefined();
  });

  it('compacts legacy histories to 20 inline events in the same commit', async () => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }], { events: 199 });
    await f.pub.run();
    const { batch } = assertPublished(f);
    expect(batch.events).toHaveLength(20);
    expect(batch.events.at(-1)!.action).toBe('published');
    const archived = f.read<{ events: { action: string }[] }>(eventsArchive(BATCH, 0))!;
    expect(archived.events).toHaveLength(180);
    expect(archived.events[0].action).toBe('save');
  });

  it.each([
    ['fresh', 0],
    ['89 days old', 89],
    ['91 days old (English fallback)', 91],
  ] as const)(
    'CONSUMER OUTPUT: liveDescriptions.json is byte-identical to a manual publish (%s translation)',
    async (_, days) => {
      const enAt = '2030-03-17T12:00:00.000Z';
      const fr = {
        ...entry('traduction'),
        sourceUpdatedAt: new Date(Date.parse(enAt) - days * 86_400_000).toISOString(),
      };
      const base = tip({ text: { en: entry('reviewed', enAt), fr } });
      const proposed = tip({
        text: { en: entry('batch en', enAt), fr },
        associated: [{ hash: 124, kind: 'related' as const }],
      });
      const seed = async (f: Fixture) => {
        f.change(D, {
          'tooltips/123.json': base,
          'tooltips/124.json': tip({}, 124),
          'live/tooltips/123.json': base,
          'live/pushed.json': { 123: await publishableHash(base) },
        });
        // Associations require an already published target, not just its saved draft.
        const live = f.live();
        f.change(L, {
          'liveDescriptions.json': {
            ...live,
            perks: {
              ...live.perks,
              ...exportLegacy([tip({}, 124)], START, f.options.facts),
            },
          },
        });
      };
      const batched = await setup();
      await seed(batched);
      await batched.schedule([{ hash: 123, base, proposed }]);
      await batched.pub.run();
      assertPublished(batched);
      const manual = await setup();
      await seed(manual);
      manual.change(D, { 'tooltips/123.json': batched.read<Tooltip>('tooltips/123.json') });
      await manual.push(PUSH1, [123]);
      await manual.pub.run();
      expect(manual.receipts(PUSH1)).toHaveLength(1);
      const bytes = (f: Fixture) => f.git.blob(f.git.tree(f.git.head(L)!)['liveDescriptions.json']);
      expect(bytes(batched)).toBe(bytes(manual));
      expect(batched.read('live/pushed.json')).toEqual(manual.read('live/pushed.json'));
      expect(bytes(batched).includes('traduction')).toBe(days <= 89);
    },
  );

  it('rejects a batch whose approved content changed, and a revoked requester', async () => {
    const f = await setup();
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    const path = `schedule/batches/${BATCH}/tooltips/123.json`;
    f.change(D, { [path]: { ...f.read<object>(path), proposed: proposedEn('tampered') } });
    await f.pub.run();
    expect(f.batchFile().result).toMatchObject({
      status: 'rejected',
      error: 'Batch content differs from what was approved',
    });
    const g = await setup();
    await g.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }]);
    g.change(D, { 'config/permissions.json': { users: {} } });
    await g.pub.run();
    expect(g.batchFile().result).toMatchObject({
      status: 'rejected',
      error: expect.stringContaining('Requester revoked'),
    });
    expect(g.receipts()).toHaveLength(0);
  });

  it('the bundled runtime (lazy batch schema import) drains a batch and declares version 4', async () => {
    const dist = mkdtempSync(join(tmpdir(), 'batch-dist-'));
    roots.push(dist);
    execFileSync(process.execPath, ['scripts/publisher/build.mjs'], {
      stdio: 'pipe',
      maxBuffer,
      env: { ...process.env, PUBLISHER_DIST: dist },
    });
    const pin = JSON.parse(readFileSync(join(dist, 'PIN'), 'utf8'));
    expect(pin.publisherVersion).toBe(4);
    // The runtime still reads these names; the live install a7b4f31bb declares exactly these.
    expect(pin.capabilities).toEqual([
      'elementTags',
      'sandboxPointers',
      'scheduledBatches',
      'markupBraces',
      'prismaticTags',
      'inactiveMoves',
      'arrowSymbol',
      'numberTokens',
      'aliasGroups',
      'globalsRelease',
      'globalsExportsV1',
      'globalsConfigWithoutMarksV1',
      'globalsSaveV1',
      'scheduledGlobalsV1',
      'schedulePreparationV1',
      'savedChangesAcknowledgementV1',
      'draftBatchStagingV1',
      'scheduledBatchStagingV1',
      'currentSaveStagingV1',
      'exoticTags',
      'aliasGroupRemovals',
      'globalsInPlaceV1',
      'translationPublishV1',
      'clearedRemovals',
      'wholeSelectionV1',
      'enhancedSymbolV1',
      'enhancedPairPublishV1',
      'generatedPublishImpactV1',
      'stagedPublishV1',
      'aliasUploadStampV1',
      'testNativeBaseEnhancedV1',
      'dormantAssociationsV1',
      'editableShowcaseV1',
      'referenceUploadStampV1',
    ]);
    const f = await setup();
    // The dry-run CLI runs on the real clock: schedule a batch that is long due.
    await f.schedule([{ hash: 123, base: tip(), proposed: proposedEn() }], {
      notBefore: '2026-01-01T00:00:00.000Z',
      createdAt: '2025-12-31T00:00:00.000Z',
    });
    const dir = mkdtempSync(join(tmpdir(), 'batch-cli-'));
    roots.push(dir);
    pinGlobalsFixture(f.pub, dist);
    // Functions do not serialize: JSON drops now, as the CLI expects.
    writeFileSync(join(dir, 'config.json'), JSON.stringify(f.options));
    execFileSync(
      process.execPath,
      [
        join(dist, 'publisher.mjs'),
        '--dry-run',
        (f.git as LocalRepository).path,
        join(dir, 'config.json'),
        join(dir, 'out'),
      ],
      { stdio: 'pipe', maxBuffer },
    );
    const result = JSON.parse(readFileSync(join(dir, 'out', 'result.json'), 'utf8'));
    expect(result.error).toBeNull();
    const replay = join(dir, 'replay.git');
    execFileSync(
      'git',
      ['clone', '--mirror', join(dir, 'out', 'would-be-commits.bundle'), replay],
      { stdio: 'pipe', maxBuffer },
    );
    const batch = JSON.parse(
      execFileSync(
        'git',
        ['--git-dir', replay, 'show', `${result.dataHead}:schedule/batches/${BATCH}/batch.json`],
        { encoding: 'utf8', maxBuffer },
      ),
    );
    expect(batch.status).toBe('published');
  });
});

it('S4: a translation of the same words follows the English stamps that current keeps', async () => {
  const f = await setup();
  const source = '2030-03-17T12:00:00.000Z';
  const proposed = tip({
    text: {
      en: entry('identical concurrent wording', source),
      de: { ...entry('Neu', source), sourceUpdatedAt: source },
    },
  });
  await f.schedule([{ hash: 123, base: tip(), proposed }]);
  const current = tip({
    text: { en: entry('identical concurrent wording', '2030-03-17T11:00:00.000Z') },
  });
  f.change(D, { 'tooltips/123.json': current });
  await f.pub.run();
  assertPublished(f);
  const live = f.read<Tooltip>('live/tooltips/123.json')!;
  expect(live.text.en).toEqual(current.text.en);
  expect(live.text.de!.sourceUpdatedAt).toBe(live.text.en!.updatedAt);
  expect(f.read<Tooltip>('tooltips/123.json')!.text.de).toEqual(live.text.de);
});

it('S5: publication keeps a translation of the convergent projected English current', async () => {
  const f = await setup();
  const source = '2030-03-17T13:00:00.000Z';
  const proposed = tip({
    text: {
      en: entry('identical concurrent wording', '2030-03-17T12:00:00.000Z'),
      de: { ...entry('Neu', source), sourceUpdatedAt: source },
    },
  });
  await f.schedule([{ hash: 123, base: tip(), proposed }]);
  const current = tip({ text: { en: entry('identical concurrent wording', source) } });
  f.change(D, { 'tooltips/123.json': current });
  await f.pub.run();
  assertPublished(f);
  const live = f.read<Tooltip>('live/tooltips/123.json')!;
  expect(live.text.en).toEqual(current.text.en);
  expect(live.text.de?.sourceUpdatedAt).toBe(source);
  expect(f.read<Tooltip>('tooltips/123.json')!.text.de).toEqual(live.text.de);
});

describe('translation age in a scheduled publish', () => {
  const day = 24 * 60 * 60_000;
  const iso = (at: number) => new Date(at).toISOString();
  const armed = async () => {
    const f = await setup();
    const path = 'config/globals-in-place.json';
    f.change(D, { [path]: { ...f.read<object>(path), translationAge: true } });
    return f;
  };
  const german = (f: Fixture, hash = 123) => {
    const row = f.live().perks[hash] as { editor: { de: { main: string } } };
    return row.editor.de.main;
  };

  it.each([
    ['at 90 days', 90 * day, 'Deutsch'],
    ['one moment after', 90 * day + 1, 'batch text again'],
  ])('counts from the moment the batch goes live: %s', async (_label, wait, shown) => {
    const f = await armed();
    const en = entry('reviewed');
    const base = tip({ text: { en, de: { ...entry('Deutsch'), sourceUpdatedAt: en.updatedAt } } });
    f.change(D, { 'tooltips/123.json': base });
    await f.push(PUSH1);
    await f.pub.run();
    // Written long before it goes live.
    const proposed = tip({
      text: { ...base.text, en: entry('batch text', '2030-01-02T00:00:00.000Z') },
    });
    f.clock.now += 40 * day;
    await f.schedule([{ hash: 123, base, proposed }]);
    await f.pub.run();
    assertPublished(f);
    const live = f.clock.now;
    expect(german(f)).toBe('Deutsch');
    const saved = f.read<Tooltip>('tooltips/123.json')!;
    expect(saved.text.en!.replaced).toEqual({ [en.updatedAt]: iso(live) });
    expect(f.read<Tooltip>('live/tooltips/123.json')).toEqual(saved);
    f.clock.now = live + wait;
    const again = entry('batch text again', iso(f.clock.now));
    f.change(D, { 'tooltips/123.json': withReplacedEnglish(saved, { ...saved, text: { ...saved.text, en: again } }, f.clock.now) });
    await f.push(PUSH2, [123], iso(f.clock.now));
    await f.pub.run();
    expect(german(f)).toBe(shown);
  });

  // 1 ms before an English is no revision: the translation is outdated beside it on purpose.
  it.each([
    // Written on day 2, live on day 200.
    ['beside the English of the batch', '2030-01-02T00:00:00.000Z', 'live'],
    // The English of Current was replaced on day 150, and the batch leaves it alone.
    ['beside the English of Current that was replaced', undefined, 'replaced'],
  ])('counts for a translation marked outdated %s', async (_label, written, from) => {
    const f = await armed();
    const en = entry('reviewed');
    let current = tip({ text: { en, de: { ...entry('Deutsch'), sourceUpdatedAt: en.updatedAt } } });
    f.change(D, { 'tooltips/123.json': current });
    await f.push(PUSH1);
    await f.pub.run();
    const save = (text: string) => {
      const next = { ...current, text: { ...current.text, en: entry(text, iso(f.clock.now)) } };
      current = withReplacedEnglish(current, next, f.clock.now);
      f.change(D, { 'tooltips/123.json': current });
    };
    f.clock.now += 150 * day;
    const replaced = f.clock.now;
    if (from === 'replaced') {
      save('reviewed again');
      await f.push(PUSH2, [123], iso(f.clock.now));
      await f.pub.run();
    }
    f.clock.now += 50 * day;
    const live = f.clock.now;
    const source = iso(Date.parse(written ?? en.updatedAt) - 1);
    const proposed = {
      ...current,
      text: {
        en: written ? entry('batch text', written) : current.text.en,
        de: { ...entry('Deutsch 12', iso(live)), sourceUpdatedAt: source },
      },
    };
    await f.schedule([{ hash: 123, base: current, proposed }]);
    await f.pub.run();
    assertPublished(f);
    expect(german(f)).toBe('Deutsch 12');
    current = f.read<Tooltip>('tooltips/123.json')!;
    expect(f.read<Tooltip>('live/tooltips/123.json')).toEqual(current);
    const end = (from === 'live' ? live : replaced) + 90 * day;
    for (const [at, id, shown] of [
      [end, '01K95H000000000000000000P3', 'Deutsch 12'],
      [end + 1, '01K95H000000000000000000P4', 'last text 1'],
    ] as const) {
      f.clock.now = at;
      save(`last text ${at - end}`);
      await f.push(id, [123], iso(at));
      await f.pub.run();
      expect(german(f)).toBe(shown);
    }
  });

  it('judges a batch by its claim when the run stopped after it and resumes a day later', async () => {
    const f = await armed();
    const en = entry('reviewed');
    const base = tip({ text: { en, de: { ...entry('Deutsch'), sourceUpdatedAt: en.updatedAt } } });
    f.change(D, { 'tooltips/123.json': base });
    await f.push(PUSH1);
    await f.pub.run();
    f.clock.now += day;
    const second = withReplacedEnglish(base, { ...base, text: { ...base.text, en: entry('second', iso(f.clock.now)) } }, f.clock.now);
    f.change(D, { 'tooltips/123.json': second });
    await f.push(PUSH2, [123], iso(f.clock.now));
    await f.pub.run();
    // Claimed at exactly 90 days, which still keeps the translation.
    f.clock.now += 90 * day;
    const claimed = f.clock.now;
    await f.schedule([{ hash: 123, base: second, proposed: { ...second, text: { ...second.text, en: entry('batch text', iso(claimed)) } } }]);
    const cas = f.git.cas.bind(f.git);
    f.git.cas = (ref, old, next) => {
      if (ref === paths(OP).candidate) throw new Error('crash');
      cas(ref, old, next);
    };
    await expect(f.pub.run()).rejects.toThrow();
    f.git.cas = cas;
    f.clock.now += day;
    await f.pub.run();
    assertPublished(f);
    expect(german(f)).toBe('Deutsch');
    const saved = f.read<Tooltip>('tooltips/123.json')!;
    expect(saved.text.en!.replaced).toMatchObject({ [second.text.en!.updatedAt]: iso(claimed) });
    expect(f.read<Tooltip>('live/tooltips/123.json')).toEqual(saved);
  });

  it('dates a removed line from the moment the batch goes live', async () => {
    const f = await armed();
    const en = entry('reviewed\nexport Info (\nLine\n)');
    const source = tip({
      text: { en, de: { ...entry('Quelle\nexport Info (\nZeile\n)'), sourceUpdatedAt: en.updatedAt } },
    });
    const reader = tip({
      text: { en: entry('other'), de: { ...entry('Leser\nimport Info from 123'), sourceUpdatedAt: en.updatedAt } },
    }, 124);
    f.change(D, { 'tooltips/123.json': source, 'tooltips/124.json': reader });
    await f.push(PUSH1, [123, 124]);
    await f.pub.run();
    const proposed = { ...source, text: { ...source.text, en: entry('no line', '2030-01-02T00:00:00.000Z') } };
    f.clock.now += 5 * day;
    await f.schedule([{ hash: 123, base: source, proposed }]);
    await f.pub.run();
    assertPublished(f);
    expect(f.read<{ lines: unknown[] }>('live/removed-lines.json')!.lines).toEqual([
      { kind: 'tooltip', hash: 123, name: 'Info', removedAt: iso(f.clock.now), kept: { de: 'Zeile' } },
    ]);
    expect(german(f, 124)).toBe('Leser\nimport Info from 123');

    // The last use goes: the next publish of that tooltip ends the removal, with no other step.
    // The name stays on record, so that no text can start to use it again.
    f.change(D, {
      'tooltips/124.json': { ...reader, text: { ...reader.text, de: { ...reader.text.de!, text: 'Leser' } } },
    });
    await f.push(PUSH2, [124]);
    await f.pub.run();
    assertPublished(f);
    expect(f.read<{ lines: unknown[] }>('live/removed-lines.json')!.lines).toMatchObject([
      { hash: 123, name: 'Info', kept: {} },
    ]);
    expect(german(f, 124)).toBe('Leser');
  });
});
