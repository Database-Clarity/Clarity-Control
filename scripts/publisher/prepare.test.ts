import { activateGlobalsFixture } from './testGlobals.js';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  currentSavePackedPartBytes,
  currentSavePartBytes,
  currentSaveStagePaths as currentPaths,
  currentSaveStageLifetime,
  currentSaveStagingCapability,
  exportLegacy,
  globalsInPlaceCapability,
  globalsInPlacePath,
  globalsSaveCapability,
  pinVersion,
  publishableHash,
  stableStringify,
  type Tooltip,
} from '@clarity/core';
import {
  batchSchema,
  savedChangesApprovalDigest,
  schedulePaths,
  scheduleIntentPaths,
  scheduleRequestSchema,
  type Batch,
  type ScheduleIntent,
  type ScheduleRequest,
} from '@clarity/core/schedule';
import {
  buildLegacy,
  deployedLegacyPresets,
  type LegacyInput,
} from '../../packages/export/src/legacy.js';
import { SchedulePreparer } from '../schedule-prepare/prepare.js';
import { bundleGlobals, GlobalsPublisher, globalTreeOid } from './globals.js';
import { migrateInPlace } from './globalsInPlace.js';
import { inventoryGlobals } from '../../packages/core/src/globals/projection.js';
import { LocalRepository, RefRace, type Tree, type Repository } from './git.js';
import { Publisher, paths, type Options } from './publisher.js';
import { json } from './batch.js';
import { exporter } from '../../apps/worker/src/elementTags.js';
import { stampUploads } from '../../apps/worker/src/stamp.js';
import { runPipeline } from './pipeline.js';
import { newUlid, withIndexEntry } from '../../apps/worker/src/schedule/store.js';
import { createRequest } from './request.js';
import { drainCurrentSaves } from './currentSave.js';
import type { SaveInput } from '../../apps/worker/src/save.js';

const D = 'refs/heads/editor-data',
  L = 'refs/heads/converter-v2-test';
const B = '01K95H000000000000000000B1',
  R = '01K95H000000000000000000S1',
  S = '01K95H000000000000000000S2';
const NOW = Date.parse('2030-03-17T18:00:00.000Z');
const AT = new Date(NOW).toISOString(),
  DUE = '2030-03-17T17:55:00.000Z';
const user = { id: 1, login: 'alice' };
const tip = (text = 'reviewed'): Tooltip => ({
  hash: 123,
  associated: [],
  text: { en: { text, updatedAt: '2030-01-01T00:00:00.000Z', updatedBy: 'alice' } },
});
const sha = (s: string) => createHash('sha1').update(s).digest('hex');

/** In-memory refs with immutable commit snapshots; real exporter/validators still execute. */
class Memory implements Repository {
  beforeAtomic?: () => void;
  refs = new Map<string, string>();
  blobs = new Map<string, string>();
  commits = new Map<string, { parent?: string; tree: Tree }>();
  head(ref: string) {
    return this.refs.get(ref);
  }
  commitParents(commit: string) {
    const parent = this.commits.get(commit)?.parent;
    return parent ? [parent] : [];
  }
  tree(commit: string) {
    const c = this.commits.get(commit);
    if (!c) throw new Error('Missing commit');
    return { ...c.tree };
  }
  blob(oid: string) {
    const b = this.blobs.get(oid);
    if (b === undefined) throw new Error('Missing blob');
    return b;
  }
  writeBlob(s: string) {
    const oid = sha(`blob ${Buffer.byteLength(s)}\0${s}`);
    this.blobs.set(oid, s);
    return oid;
  }
  commit(parent: string | undefined, tree: Tree, message: string) {
    const oid = sha(stableStringify({ parent: parent ?? null, tree, message }));
    this.commits.set(oid, { parent, tree: { ...tree } });
    return oid;
  }
  cas(ref: string, old: string | undefined, next: string | undefined) {
    if (this.head(ref) !== old) throw new RefRace('raced');
    if (next) this.refs.set(ref, next);
    else this.refs.delete(ref);
  }
  casMany(updates: { ref: string; old: string; next: string }[]) {
    const callback = this.beforeAtomic;
    this.beforeAtomic = undefined;
    callback?.();
    if (updates.some(({ ref, old }) => this.head(ref) !== old)) throw new RefRace('atomic race');
    for (const { ref, next } of updates) this.refs.set(ref, next);
  }
  history(ref: string) {
    const result: string[] = [];
    let h = this.commits.has(ref) ? ref : this.head(ref);
    while (h) {
      result.unshift(h);
      h = this.commits.get(h)?.parent;
    }
    return result;
  }
  ancestor(a: string, b: string) {
    let h: string | undefined = b;
    while (h) {
      if (h === a) return true;
      h = this.commits.get(h)?.parent;
    }
    return false;
  }
  additions(head: string, prefix: string) {
    const commits: string[] = [];
    let h: string | undefined = head;
    while (h) {
      commits.unshift(h);
      h = this.commits.get(h)?.parent;
    }
    return commits.flatMap((commit) => {
      const c = this.commits.get(commit)!,
        before = c.parent ? this.tree(c.parent) : {};
      return Object.keys(c.tree)
        .filter((p) => p.startsWith(prefix) && !before[p])
        .map((path) => ({ commit, path }));
    });
  }
}

async function fixture(git: Repository = new Memory(), repository = 'test/local', active = true) {
  const keys = generateKeyPairSync('ed25519');
  const clock = { now: NOW };
  const options: Options = {
    repo: repository,
    dataBranch: 'editor-data',
    liveBranch: 'converter-v2-test',
    publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    keyFingerprint: createHash('sha256')
      .update(keys.publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex'),
    publisherSha: 'a'.repeat(40),
    publisherDigest: 'c'.repeat(64),
    generatorSha: 'b'.repeat(40),
    aliases: {},
    facts: { 123: { name: 'Thing', type: 'perk' }, 124: { name: 'Other', type: 'perk' } },
    now: () => clock.now,
    runUrl: 'https://github.com/test/local/actions/runs/1',
  };
  const pub = new Publisher(git, options),
    prep = new SchedulePreparer(pub);
  function change(files: Record<string, unknown>, remove: string[] = []) {
    const h = git.head(D),
      tree = h ? git.tree(h) : {};
    for (const [p, v] of Object.entries(files)) tree[p] = git.writeBlob(json(v));
    for (const p of remove) delete tree[p];
    const c = git.commit(h, tree, 'fixture write');
    git.cas(D, h, c);
    return c;
  }
  const read = <T = unknown>(p: string): T =>
    pub.read<T>(git.tree(pub.head(options.dataBranch)), p)!;
  const batch = () => batchSchema.parse(read(schedulePaths.batch(B)));
  const request = (id = R) => scheduleRequestSchema.parse(read(scheduleIntentPaths.request(id)));
  const base = tip(),
    proposed = tip('approved correction');
  proposed.text.en!.updatedAt = '2030-03-17T17:00:00.000Z';
  change({
    'config/permissions.json': {
      users: {
        1: { login: 'alice', role: 'editor' },
        2: { login: 'bob', role: 'translator', languages: ['fr'] },
      },
    },
    '.publisher/PIN': {
      sourceSha: options.publisherSha,
      sha256: options.publisherDigest,
      capabilities: [
        'scheduledBatches',
        'schedulePreparationV1',
        'elementTags',
        'markupBraces',
        'numberTokens',
      ],
    },
    'tooltips/123.json': base,
    'live/tooltips/123.json': base,
    'live/pushed.json': { 123: await publishableHash(base) },
    'schedule/due.json': { entries: [] },
    'schedule/index.json': { batches: [] },
    [schedulePaths.batch(B)]: {
      id: B,
      name: 'Reviewed',
      createdBy: user,
      createdAt: AT,
      revision: 1,
      contentRevision: 1,
      status: 'draft',
      notBefore: null,
      zone: null,
      opId: null,
      scheduledContentRevision: null,
      claim: null,
      result: null,
      events: [],
    },
    [schedulePaths.member(B, 123)]: {
      hash: 123,
      base,
      proposed,
      baseCommit: 'd'.repeat(40),
      updatedAt: AT,
      updatedBy: user.login,
    },
  });
  git.cas(
    L,
    undefined,
    git.commit(
      undefined,
      {
        'liveDescriptions.json': git.writeBlob(
          json({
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
      'live',
    ),
  );
  if (active) activateGlobalsFixture(pub);
  function admit(
    kind: 'schedule' | 'save',
    changes?: unknown[],
    actor = user,
    notBefore = DUE,
    id = kind === 'schedule' ? R : S,
    draftStaging?: { id: string; finish: boolean },
    savedChangesDigest?: string,
  ) {
    const sourceCommit = pub.head(options.dataBranch),
      sourceTree = git.tree(sourceCommit),
      before = batch();
    const priorPublication = before.opId ? read(paths(before.opId).request) : undefined;
    const input =
      kind === 'schedule'
        ? { requestId: id, revision: before.revision, notBefore, zone: 'UTC', savedChangesDigest }
        : {
            requestId: id,
            revision: before.revision,
            changes,
            message: 'Save reviewed translation',
            ...(draftStaging ? { draftStaging } : {}),
          };
    const body = JSON.stringify(input);
    const common = {
      version: 1 as const,
      requestId: id,
      batchId: B,
      repo: options.repo,
      dataBranch: options.dataBranch,
      liveBranch: options.liveBranch,
      requester: actor,
      expectedRevision: before.revision,
      contentRevision: before.contentRevision,
      sourceCommit,
      memberTreeOid: globalTreeOid(sourceTree, `schedule/batches/${B}/tooltips`),
      createdAt: AT,
      bodyDigest: createHash('sha256').update(body).digest('hex'),
    };
    const intent: ScheduleIntent =
      kind === 'schedule'
        ? {
            ...common,
            kind,
            notBefore,
            zone: 'UTC',
            ...(savedChangesDigest ? { savedChangesDigest } : {}),
          }
        : {
            ...common,
            kind,
            returnStatus: before.status as 'draft' | 'scheduled',
            ...(draftStaging ? { draftStaging } : {}),
            onValidationFailure:
              actor.id === 2 && before.status === 'scheduled'
                ? 'keep_scheduled'
                : 'needs_attention',
          };
    const payload = stableStringify(intent),
      envelope = {
        payload,
        sig: sign(null, Buffer.from(payload), keys.privateKey).toString('base64'),
      };
    const scheduled = kind === 'schedule' || before.status === 'scheduled';
    const next: Batch = {
      ...before,
      revision: before.revision + 1,
      status: 'preparing',
      preparedRequestId: null,
      preparation: {
        requestId: id,
        kind,
        returnStatus: scheduled ? 'scheduled' : 'draft',
        requestedAt: AT,
        attempt: 1,
      },
      ...(draftStaging
        ? { draftStaging: { id: draftStaging.id, ownerId: actor.id, updatedAt: AT } }
        : {}),
      ...(kind === 'schedule'
        ? { opId: id, notBefore, zone: 'UTC', scheduledContentRevision: null }
        : {}),
    };
    const req: ScheduleRequest = {
      envelope,
      requestId: id,
      batchId: B,
      requesterId: actor.id,
      bodyDigest: intent.bodyDigest,
      admissionRevision: next.revision,
      status: 'pending',
      attempt: 1,
      updatedAt: AT,
    };
    change(
      {
        [schedulePaths.batch(B)]: next,
        [scheduleIntentPaths.request(id)]: req,
        ...(scheduled
          ? {
              'schedule/due.json': {
                entries: [
                  { batchId: B, opId: next.opId, notBefore: next.notBefore, claimed: false },
                ],
              },
            }
          : {}),
        ...(priorPublication ? { [scheduleIntentPaths.publication(B)]: priorPublication } : {}),
      },
      priorPublication ? [paths(before.opId!).request] : [],
    );
    // Bodies are exact bytes, not a JSON string or a pretty-printed object.
    const h = pub.head(options.dataBranch),
      tree = git.tree(h);
    tree[scheduleIntentPaths.body(id)] = git.writeBlob(body);
    git.cas(D, h, git.commit(h, tree, 'fixture raw body'));
    return req;
  }
  return {
    git,
    pub,
    prep,
    options,
    read,
    change,
    batch,
    request,
    admit,
    base,
    proposed,
    clock,
    keys,
  };
}

async function stagedCurrentFixture(
  count = 2,
  correctDigest = true,
  amend?: (
    edits: SaveInput['changes'],
    f: Awaited<ReturnType<typeof fixture>>,
  ) => SaveInput['globals'] | void,
  /** A packed upload: what it holds. Its last part arrives with the signature. */
  pack?: (json: Buffer) => Buffer,
) {
  const f = await fixture();
  const text = ' Existing text.'.repeat(127);
  const edits = Array.from({ length: count }, (_, index) => {
    const hash = 123 + index;
    const template = index ? 'import TOKEN from 123\n' : 'export TOKEN (\nValue\n)\n';
    const base = { ...tip(template.replace('TOKEN', 'Old') + text), hash };
    const next = { ...tip(template.replace('TOKEN', 'New') + text), hash };
    next.text.en!.updatedAt = AT;
    return { hash, base, next };
  });
  const globals = amend?.(edits, f);
  const json = Buffer.from(
    JSON.stringify({
      changes: edits,
      message: 'Rename shared export',
      ...(globals && { globals }),
    }),
  );
  const bytes = pack ? pack(json) : json;
  const size = pack ? currentSavePackedPartBytes : currentSavePartBytes;
  const files: Record<string, unknown> = Object.fromEntries(
    edits.map(({ hash, base }) => [`tooltips/${hash}.json`, base]),
  );
  let parts = 0;
  for (let start = 0; start < bytes.length; start += size)
    files[currentPaths.part(S, parts++)] = bytes.subarray(start, start + size).toString('base64');
  const last: Record<string, unknown> = {};
  if (pack) {
    const path = currentPaths.part(S, parts - 1);
    last[path] = files[path];
    delete files[path];
  }
  const staged = { requester: user, updatedAt: AT, parts, status: 'uploading' };
  const before = pack ? parts - 1 : parts;
  f.change({
    ...files,
    ...(before && { [currentPaths.record(S)]: { ...staged, parts: before } }),
    '.publisher/PIN': {
      sourceSha: f.options.publisherSha,
      sha256: f.options.publisherDigest,
      capabilities: [currentSaveStagingCapability, globalsSaveCapability],
    },
  });
  const payload = stableStringify({
    version: 1,
    requestId: S,
    requester: user,
    repo: f.options.repo,
    branch: f.options.dataBranch,
    sourceCommit: f.pub.head(f.options.dataBranch),
    parts,
    digest: correctDigest ? createHash('sha256').update(bytes).digest('hex') : 'a'.repeat(64),
  });
  const envelope = {
    payload,
    sig: sign(null, Buffer.from(payload), f.keys.privateKey).toString('base64'),
  };
  f.change({ ...last, [currentPaths.record(S)]: { ...staged, status: 'queued', envelope } });
  return { ...f, edits, parts };
}

describe('the installed PIN', () => {
  it('keeps its version where a save or a schedule reads it', async () => {
    const f = await fixture();
    const pin = { ...f.read<object>('.publisher/PIN'), publisherVersion: 2 };
    f.change({ '.publisher/PIN': pin });
    const tree = f.git.tree(f.pub.head(f.options.dataBranch));
    expect(pinVersion(f.prep.pin(tree))).toBe(2);
  });

  it('is judged by that version for a staged Current save', async () => {
    const f = await stagedCurrentFixture(2, true, (edits) => {
      edits[1]!.next.text.en!.text += '\n<exotic Sunshot />';
    });
    // Only its version says that this publisher lowers the tag.
    const pin = f.read<object>('.publisher/PIN');
    f.change({ '.publisher/PIN': { ...pin, publisherVersion: 2 } });
    vi.spyOn(exporter, 'publisherEnabled').mockReturnValue(true);
    await drainCurrentSaves(f.pub);
    vi.restoreAllMocks();
    expect(f.read(currentPaths.record(S))).toMatchObject({ status: 'saved' });
  });
});

describe('offline staged Current saves', () => {
  it.each([
    { inHistory: true, status: 'saved' },
    { inHistory: false, status: 'failed' },
  ])(
    'checks the reviewed English history across staged parts ($status)',
    async ({ inHistory, status }) => {
      const f = await stagedCurrentFixture(36, true, (edits, fixture) => {
        const base = tip('English was reviewed');
        const old = '2029-01-01T00:00:00.000Z';
        base.text.de = {
          text: 'Geprüft.',
          updatedAt: old,
          updatedBy: 'alice',
          sourceUpdatedAt: old,
        };
        fixture.change({
          'tooltips/123.json': base,
          'config/permissions.json': {
            users: { 1: { login: 'alice', role: 'editor', languages: ['de'] } },
          },
        });
        const head = fixture.pub.head(fixture.options.dataBranch);
        const commit = inHistory
          ? head
          : fixture.git.commit(head, fixture.git.tree(head), 'Unmerged review');
        const next = structuredClone(base);
        const sourceUpdatedAt = base.text.en!.updatedAt;
        next.text.de = { ...base.text.de, updatedAt: AT, sourceUpdatedAt };
        edits[0] = {
          hash: 123,
          base,
          next,
          translationRevisions: {
            de: { commit, sourceUpdatedAt },
          },
        };
      });
      const newer = structuredClone(f.edits[0]!.base);
      newer.text.en = { text: 'New English', updatedAt: DUE, updatedBy: 'alice' };
      f.change({ 'tooltips/123.json': newer });
      await drainCurrentSaves(f.pub);
      expect(f.read(currentPaths.record(S))).toMatchObject({ status });
      expect(f.read('tooltips/123.json')).toEqual(
        inHistory
          ? {
              ...newer,
              text: { ...newer.text, de: f.edits[0]!.next.text.de },
            }
          : newer,
      );
    },
  );

  it('expires an abandoned Current upload and releases its account slot', async () => {
    const f = await fixture();
    const expired = NOW - currentSaveStageLifetime - 1;
    f.change({
      [currentPaths.record(S)]: {
        requester: user,
        status: 'uploading',
        parts: 1,
        updatedAt: new Date(expired).toISOString(),
      },
      [currentPaths.part(S, 0)]: 'YQ==',
      [currentPaths.usage(user.id)]: { active: { requestId: S, parts: 1 }, starts: [expired] },
    });
    await drainCurrentSaves(f.pub);
    expect(f.read(currentPaths.record(S))).toBeUndefined();
    expect(f.read(currentPaths.part(S, 0))).toBeUndefined();
    expect(f.read(currentPaths.usage(user.id))).toMatchObject({ active: null, starts: [expired] });
  });

  it('applies a 36-tooltip export rename and acknowledges its immutable commit through one CAS', async () => {
    const f = await stagedCurrentFixture(36);
    const update = vi.spyOn(f.git, 'cas');
    await drainCurrentSaves(f.pub);
    expect(update).toHaveBeenCalledTimes(1);
    const result = f.read(currentPaths.record(S)) as { status: string; commit: string };
    expect(result.status).toBe('saved');
    const commit = f.git.tree(result.commit);
    for (const { hash, next } of f.edits) {
      expect(f.read(`tooltips/${hash}.json`)).toEqual(next);
      expect(f.pub.read(commit, `tooltips/${hash}.json`)).toEqual(next);
    }
    expect(f.read(currentPaths.part(S, 0))).toBeUndefined();
    update.mockClear();
    await drainCurrentSaves(f.pub);
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ['one packed part', gzipSync, 1],
    // Stored without compression, so that it needs several parts.
    ['several packed parts', (json: Buffer) => gzipSync(json, { level: 0 }), 3],
  ])('lands the same commit from %s as from plain parts', async (_label, pack, parts) => {
    const landed = [];
    for (const form of [undefined, pack]) {
      const f = await stagedCurrentFixture(36, true, undefined, form);
      if (form) expect(f.parts).toBe(parts);
      const commit = vi.spyOn(f.git, 'commit');
      await drainCurrentSaves(f.pub);
      const result = f.read(currentPaths.record(S)) as { status: string; commit: string };
      expect(result.status).toBe('saved');
      expect(f.read(currentPaths.part(S, 0))).toBeUndefined();
      const files = Object.entries(f.git.tree(result.commit));
      // The commit of the save, and not the one with its receipt.
      const [, , message, credits] = commit.mock.calls[0]!;
      landed.push([files.filter(([path]) => path.startsWith('tooltips/')), message, credits]);
      for (const { hash, next } of f.edits) expect(f.read(`tooltips/${hash}.json`)).toEqual(next);
    }
    expect(landed[1]).toEqual(landed[0]);
  });

  const damaged = 'The uploaded save is damaged, or unpacks to more than 48 MiB';
  it.each<[string, boolean, (json: Buffer) => Buffer, string]>([
    ['another digest', false, gzipSync, 'Staged Current save content changed'],
    ['a cut gzip', true, (json) => gzipSync(json).subarray(0, -20), damaged],
    [
      'a gzip with a wrong checksum',
      true,
      (json) => Buffer.concat([gzipSync(json).subarray(0, -8), Buffer.alloc(8, 1)]),
      damaged,
    ],
    ['one byte too much inside', true, () => gzipSync(Buffer.alloc(48 * 2 ** 20 + 1, 32)), damaged],
    [
      'too much in two gzips together',
      true,
      () => {
        const half = gzipSync(Buffer.alloc(24 * 2 ** 20 + 1, 32));
        return Buffer.concat([half, half]);
      },
      damaged,
    ],
    ['no JSON inside', true, () => gzipSync('Hello'), 'JSON'],
    [
      'millions of bad rows',
      true,
      () => gzipSync(`{"message":"x","changes":[${'{},'.repeat(2 ** 21)}{}]}`),
      'changes 0: [',
    ],
    [
      'one endless row',
      true,
      () => gzipSync(`{"message":"x","changes":[{"next":[${'{},'.repeat(2 ** 20)}{}]}]}`),
      'changes 0 in the uploaded save is too large',
    ],
    [
      'a NUL character in its message',
      true,
      (json) => gzipSync(json.toString().replace('Rename shared', 'Rename\\u0000shared')),
      'NUL character',
    ],
    [
      'more conflicts than a file on GitHub can hold',
      true,
      () => {
        const associated = JSON.stringify(Array.from({ length: 1000 }, (_, index) => index + 4));
        const row = (hash: number) => {
          const tooltip = `{"hash":${hash},"text":{},"associated":${associated}}`;
          return `{"hash":${hash},"base":${tooltip},"next":${tooltip}}`;
        };
        const rows = Array.from({ length: 1000 }, (_, index) => row(5_000 + index));
        return gzipSync(`{"message":"x","changes":[${rows}]}`);
      },
      'Save fewer at once',
    ],
  ])('lands nothing from a packed upload with %s', async (_label, digest, pack, error) => {
    const f = await stagedCurrentFixture(2, digest, undefined, pack);
    await drainCurrentSaves(f.pub);
    expect(f.read(currentPaths.record(S))).toMatchObject({
      status: 'failed',
      error: expect.stringContaining(error),
    });
    for (const { hash, base } of f.edits) expect(f.read(`tooltips/${hash}.json`)).toEqual(base);
    expect(f.read(currentPaths.part(S, 0))).toBeUndefined();
  });

  it('records a refusal whose words cannot be read', async () => {
    const f = await stagedCurrentFixture();
    const error = new Error();
    Object.defineProperty(error, 'message', {
      get() {
        throw new RangeError('Invalid string length');
      },
    });
    vi.spyOn(f.pub, 'aliasesAt').mockImplementation(() => {
      throw error;
    });
    await drainCurrentSaves(f.pub);
    expect(f.read(currentPaths.record(S))).toMatchObject({
      status: 'failed',
      error: 'The uploaded save is not valid',
    });
  });

  it('lands nothing from packed parts in another order, or without one of them', async () => {
    for (const [change, error] of [
      ['swapped', 'Staged Current save content changed'],
      ['missing', 'Missing staged Current save part'],
    ]) {
      const f = await stagedCurrentFixture(36, true, undefined, (json) =>
        gzipSync(json, { level: 0 }),
      );
      const [first, second] = [currentPaths.part(S, 0), currentPaths.part(S, 1)];
      if (change === 'missing') f.change({}, [second]);
      else f.change({ [first]: f.read(second), [second]: f.read(first) });
      await drainCurrentSaves(f.pub);
      expect(f.read(currentPaths.record(S))).toMatchObject({ status: 'failed', error });
      expect(f.read('tooltips/123.json')).toEqual(f.edits[0]!.base);
    }
  });

  it('names the tooltip an in-place check refuses, so the rest can go ahead without it', async () => {
    const f = await stagedCurrentFixture(3, true, (edits) => {
      const next = structuredClone(edits[1]!.next);
      next.text.en!.text = 'import main from global';
      edits[1] = { ...edits[1]!, next };
    });
    await drainCurrentSaves(f.pub);
    expect(f.read(currentPaths.record(S))).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('Use a shared export by name'),
      details: { hash: f.edits[1]!.hash },
    });
  });

  it('keeps the whole closure unchanged on bad content or revoked permission', async () => {
    for (const revoked of [false, true]) {
      const f = await stagedCurrentFixture(2, revoked);
      if (revoked) f.change({ 'config/permissions.json': { users: {} } });
      await drainCurrentSaves(f.pub);
      expect(f.read(currentPaths.record(S))).toMatchObject({ status: 'failed' });
      for (const { hash, base } of f.edits) expect(f.read(`tooltips/${hash}.json`)).toEqual(base);
      expect(f.read(currentPaths.part(S, 0))).toBeUndefined();
    }
  });

  const newGlobal = (name: string, text: string): Tooltip => ({
    ...tip(text),
    hash: 2,
    custom: { name, categoryId: 'globals' },
  });
  const firstPage = {
    'globals/catalog.json': { version: 1, lastPage: 0 },
    'globals/pages/p0.json': { version: 1, ids: [], nextCursor: null },
  };

  it('lands tooltips with the globals they use as one commit of the person', async () => {
    const f = await stagedCurrentFixture(2, true, (edits, fixture) => {
      fixture.change(firstPage);
      edits[0]!.next.text.en!.text += ' #Shared';
      return [{ id: 'g_shared00', base: null, next: newGlobal('Shared', '+5') }];
    });
    const update = vi.spyOn(f.git, 'cas');
    await drainCurrentSaves(f.pub);
    expect(update).toHaveBeenCalledTimes(1);
    const result = f.read(currentPaths.record(S)) as { status: string; commit: string };
    expect(result.status).toBe('saved');
    const saved = f.git.tree(result.commit);
    expect(f.pub.read(saved, 'tooltips/123.json')).toEqual(f.edits[0]!.next);
    expect(f.pub.read(saved, 'tooltips/2.json')).toMatchObject({
      text: { en: { text: expect.stringContaining('var Shared = +5') } },
    });
    expect(bundleGlobals(saved, (tree, path) => f.pub.read(tree, path)).entries).toMatchObject([
      { id: 'g_shared00', definitions: { en: { body: '+5', updatedBy: 'alice' } } },
    ]);
  });

  it.each([
    ['global', 'bad name', { global: 'g_shared00' }],
    ['tooltip', 'Shared', { hash: 124 }],
  ])('lands nothing when one %s is refused, and names it', async (_label, name, details) => {
    const f = await stagedCurrentFixture(2, true, (edits, fixture) => {
      fixture.change(firstPage);
      if ('hash' in details) {
        edits[1]!.base!.text.de = { ...tip('Deutsch').text.en! };
        edits[1]!.next.text = { de: edits[1]!.base!.text.de };
      }
      return [{ id: 'g_shared00', base: null, next: newGlobal(name, '+5') }];
    });
    await drainCurrentSaves(f.pub);
    expect(f.read(currentPaths.record(S))).toMatchObject({ status: 'failed', details });
    for (const { hash, base } of f.edits) expect(f.read(`tooltips/${hash}.json`)).toEqual(base);
    expect(f.read('globals/entries/g_shared00.json')).toBeUndefined();
  });

  it('records a global conflict beside the tooltips and lands neither', async () => {
    const f = await stagedCurrentFixture(1, true, (_edits, fixture) => {
      fixture.change(firstPage);
      const base = newGlobal('Shared', '+5');
      return [{ id: 'g_shared00', base, next: { ...base, text: tip('+6').text } }];
    });
    await drainCurrentSaves(f.pub);
    expect(f.read(currentPaths.record(S))).toMatchObject({ status: 'conflicts' });
    expect(f.read(currentPaths.conflicts(S))).toMatchObject({
      conflicts: [],
      globalConflicts: [{ id: 'g_shared00', head: null, fields: ['$exists'] }],
    });
    expect(f.read('tooltips/123.json')).toEqual(f.edits[0]!.base);
  });

  it('rechecks a concurrent owner save at CAS and records conflicts without applying any part', async () => {
    const f = await stagedCurrentFixture();
    const cas = f.git.cas.bind(f.git);
    let raced = false;
    const external = { ...tip('Concurrent edit'), hash: 124 };
    vi.spyOn(f.git, 'cas').mockImplementation((ref, head, next) => {
      if (!raced && ref === D) {
        raced = true;
        f.change({ 'tooltips/124.json': external });
        throw new RefRace('A concurrent save won');
      }
      cas(ref, head, next);
    });
    await drainCurrentSaves(f.pub);
    expect(raced).toBe(true);
    expect(f.read('tooltips/123.json')).toEqual(f.edits[0]!.base);
    expect(f.read('tooltips/124.json')).toEqual(external);
    expect(f.read(currentPaths.record(S))).toMatchObject({ status: 'conflicts' });
    expect(f.read(currentPaths.conflicts(S))).toMatchObject({ conflicts: [{ hash: 124 }] });
  });
});

it.each(['Current save', 'scheduled preparation'] as const)(
  'keeps the pending %s when the migration hold wins the DATA lease',
  async (work) => {
    const f = work === 'Current save' ? await stagedCurrentFixture() : await fixture();
    const pendingPath =
      work === 'Current save' ? currentPaths.record(S) : scheduleIntentPaths.request(R);
    if (work === 'scheduled preparation') f.admit('schedule');
    const pending = f.read(pendingPath);
    const active = f.read<object>(globalsInPlacePath);
    const cas = f.git.cas.bind(f.git);
    let raced = false;
    let hold: string | undefined;
    const update = vi.spyOn(f.git, 'cas').mockImplementation((ref, head, next) => {
      if (!raced && ref === D) {
        raced = true;
        hold = f.change({ [globalsInPlacePath]: { ...active, state: 'hold' } });
      }
      cas(ref, head, next);
    });
    try {
      if (work === 'Current save') await drainCurrentSaves(f.pub);
      else await f.prep.drain();
      expect(hold).toBeDefined();
      expect(f.git.head(D)).toBe(hold);
      expect(f.read(pendingPath)).toEqual(pending);
    } finally {
      update.mockRestore();
    }
  },
);

async function withGlobals(
  f: Awaited<ReturnType<typeof fixture>>,
  body = '#Alpha',
  titles = '',
  exports = '',
) {
  const library = (hash: number, text: string) => ({ ...tip(text), hash });
  const docs = [
    library(1, exports),
    library(2, 'var Alpha = 10\nvar Beta = 20'),
    library(3, titles),
  ];
  for (const doc of docs) f.options.facts[doc.hash] = { name: String(doc.hash), type: 'perk' };
  let sequence = 0;
  const store = inventoryGlobals(
    exports ? docs : docs.slice(1),
    {
      repository: f.options.repo,
      revision: 'bootstrap',
      locate: (hash, lang) => ({ path: `tooltips/${hash}.json`, selector: ['text', lang, 'text'] }),
    },
    () => `g_schedule${++sequence}000`,
  );
  const proposed = {
    ...structuredClone(f.proposed),
    text: { ...f.proposed.text, en: { ...f.proposed.text.en!, text: body } },
  };
  const member = f.read<Record<string, unknown>>(schedulePaths.member(B, 123));
  f.change({
    '.publisher/config.json': {
      generatorSha: f.options.generatorSha,
      aliases: f.options.aliases,
      facts: f.options.facts,
    },
    '.publisher/PIN': {
      sourceSha: f.options.publisherSha,
      sha256: f.options.publisherDigest,
      capabilities: [
        'scheduledBatches',
        'schedulePreparationV1',
        'globalsRelease',
        'globalsExportsV1',
        'scheduledGlobalsV1',
      ],
    },
    'globals/layout.json': { version: 1, aggregates: store.aggregates },
    'globals/live/converter-v2-test.json': { version: 1, destination: f.options.liveBranch, store },
    'globals/sync.json': {
      version: 1,
      status: 'current',
      causeIds: [],
      causeEntries: {},
      lastFailure: null,
    },
    ...Object.fromEntries(
      store.entries.map((entry) => [`globals/entries/${entry.id}.json`, entry]),
    ),
    ...Object.fromEntries(
      docs.flatMap((doc) => [
        [`tooltips/${doc.hash}.json`, doc],
        [`live/tooltips/${doc.hash}.json`, doc],
      ]),
    ),
    [schedulePaths.member(B, 123)]: { ...member, proposed },
  });
  const old = f.git.head(L);
  f.git.cas(
    L,
    old,
    f.git.commit(
      old,
      {
        'liveDescriptions.json': f.git.writeBlob(
          json({
            perks: exportLegacy([...docs, f.base], 0, f.options.facts, {}),
            databaseSettings: {},
          }),
        ),
      },
      'globals bootstrap',
    ),
  );
  return { store, proposed };
}

it.each([
  { action: 'body change', rename: false },
  { action: 'rename', rename: true },
])('rechecks a shared $action at landing after a scheduled claim race', async ({ rename }) => {
  const f = await fixture(undefined, undefined, false);
  const { store } = await withGlobals(f, 'Fixed #Alpha');
  const legacyData = f.pub.head(f.options.dataBranch);
  const legacyLive = f.pub.head(f.options.liveBranch);
  const liveTree = f.git.tree(legacyLive);
  const input = f.pub.read<LegacyInput>(liveTree, 'liveDescriptions.json')!;
  const migratedLive = f.git.commit(
    legacyLive,
    {
      ...liveTree,
      'liveDescriptions.json': f.git.writeBlob(json(migrateInPlace(input))),
    },
    'In-place migration fixture',
  );
  f.git.cas(L, legacyLive, migratedLive);
  const pin = f.read<{ capabilities: string[] }>('.publisher/PIN');
  pin.capabilities.push(globalsInPlaceCapability);
  f.change({
    '.publisher/PIN': pin,
    [globalsInPlacePath]: {
      state: 'active',
      destination: f.options.liveBranch,
      legacyData,
      legacyLive,
      migratedLive,
    },
  });
  const change = (value: string, release = false) => {
    const alpha = structuredClone(store.entries.find(({ name }) => name === 'Alpha')!);
    if (release && rename) {
      alpha.nameHistory.push({
        name: alpha.name,
        revision: alpha.revision,
        at: new Date().toISOString(),
        by: 'alice',
      });
      alpha.name = 'Renamed';
    }
    alpha.revision = `alpha-${value}`;
    alpha.definitions.en!.revision = alpha.revision;
    alpha.definitions.en!.body = value;
    f.change({
      [`globals/entries/${alpha.id}.json`]: alpha,
      ...(release
        ? {
            'globals/live/converter-v2-test.json': {
              version: 1,
              destination: f.options.liveBranch,
              store: {
                ...store,
                entries: store.entries.map((item) => (item.id === alpha.id ? alpha : item)),
              },
            },
          }
        : {}),
    });
  };
  f.admit('schedule');
  change('11');
  await f.prep.drain();
  expect(f.batch().status).toBe('scheduled');
  change('12');
  (f.git as Memory).beforeAtomic = () => {
    expect(f.batch().status).toBe('publishing');
    expect(f.pub.head(f.options.liveBranch)).toBe(migratedLive);
    change(rename ? '10' : '13', true);
  };
  await f.pub.operation(R);
  const live = f.pub.head(f.options.liveBranch);
  if (rename) {
    expect(f.batch().status).toBe('needs_attention');
    expect(f.read(paths(R).log)).toMatchObject({
      result: { error: expect.stringContaining('former shared name Alpha') },
    });
    expect(live).toBe(migratedLive);
    return;
  }
  expect(f.batch().status).toBe('published');
  expect(f.pub.receipt(live, R)).toMatchObject({
    inPlace: { globals: [], refills: [] },
    changed: [123],
  });
  expect(f.pub.read(f.git.tree(live), 'liveDescriptions.json')).toMatchObject({
    perks: { 123: { editor: { en: { main: 'Fixed 13' } } } },
  });
});

it.each([false, true])(
  'keeps a published importer when a scheduled source switches to English (after preparation: %s)',
  async (afterPreparation) => {
    const f = await fixture(undefined, undefined, false);
    const { store } = await withGlobals(f, 'English source');
    const translated = (text: string) => ({
      ...f.base.text.en!,
      updatedAt: '2030-03-17T17:15:00.000Z',
      sourceUpdatedAt: f.base.text.en!.updatedAt,
      text,
    });
    const base = structuredClone(f.base);
    base.text.en!.text = 'English source';
    base.text.de = translated('Deutsche Quelle');
    const proposed = structuredClone(base);
    proposed.text.de = translated('Deutsche Quelle #Alpha');
    const reader = { ...tip('English reader\nimport main from 123'), hash: 124 };
    reader.text.de = translated('Deutscher Leser\nimport main from 123');
    const member = f.read<Record<string, unknown>>(schedulePaths.member(B, 123));
    const legacyLive = f.pub.head(f.options.liveBranch);
    const liveTree = f.git.tree(legacyLive);
    const input = f.pub.read<LegacyInput>(liveTree, 'liveDescriptions.json')!;
    Object.assign(input.perks, exportLegacy([base, reader], 0, f.options.facts, {}));
    const populatedLive = f.git.commit(
      legacyLive,
      {
        ...liveTree,
        'liveDescriptions.json': f.git.writeBlob(json(input)),
      },
      'Populate scheduled source and its importer',
    );
    f.git.cas(L, legacyLive, populatedLive);
    const migratedLive = f.git.commit(
      populatedLive,
      {
        ...liveTree,
        'liveDescriptions.json': f.git.writeBlob(json(migrateInPlace(input))),
      },
      'Migrate scheduled refill fixture',
    );
    f.git.cas(L, populatedLive, migratedLive);
    const pin = f.read<{ capabilities: string[] }>('.publisher/PIN');
    pin.capabilities.push(globalsInPlaceCapability);
    f.change({
      '.publisher/PIN': pin,
      [globalsInPlacePath]: {
        state: 'active',
        destination: f.options.liveBranch,
        legacyData: f.pub.head(f.options.dataBranch),
        legacyLive: populatedLive,
        migratedLive,
      },
      'live/pushed.json': { 123: await publishableHash(base), 124: await publishableHash(reader) },
      'tooltips/123.json': base,
      'live/tooltips/123.json': base,
      'tooltips/124.json': reader,
      'live/tooltips/124.json': reader,
      [schedulePaths.member(B, 123)]: { ...member, base, proposed },
    });
    const translatedStore = structuredClone(store);
    const alpha = translatedStore.entries.find(({ name }) => name === 'Alpha')!;
    const german = { ...alpha.definitions.en!, body: 'zehn' };
    delete german.provenance;
    alpha.definitions.de = german;
    const variables = translatedStore.aggregates.find(({ document }) => document.hash === 2)!;
    variables.languages.de = {
      metadata: variables.languages.en!.metadata,
      segments: [{ entryId: alpha.id, beforeName: 'var ', afterName: ' = ', afterBody: '' }],
    };
    const setDefinitions = (next: typeof store) =>
      f.change({
        'globals/layout.json': { version: 1, aggregates: next.aggregates },
        ...Object.fromEntries(
          next.entries.map((entry) => [`globals/entries/${entry.id}.json`, entry]),
        ),
        'globals/live/converter-v2-test.json': {
          version: 1,
          destination: f.options.liveBranch,
          store: next,
        },
      });
    if (afterPreparation) setDefinitions(translatedStore);
    f.admit('schedule');
    await f.prep.drain();
    expect(f.batch().status, JSON.stringify(f.request().reasons)).toBe('scheduled');
    if (afterPreparation) setDefinitions(store);
    const authoredReader = f.read('live/tooltips/124.json');
    const readerMarker = f.read<Record<number, string>>('live/pushed.json')[124];
    await f.pub.operation(R);
    const live = f.pub.head(f.options.liveBranch);
    expect(f.batch().status, JSON.stringify(f.read(paths(R).log))).toBe('published');
    expect(f.pub.receipt(live, R)).toMatchObject({
      entries: [{ hash: 123 }],
      changed: [123],
      inPlace: { refills: [124] },
      exported: { 124: { editor: { de: { englishFallback: true } } } },
    });
    expect(f.read('live/tooltips/124.json')).toEqual(authoredReader);
    expect(f.read<Record<number, string>>('live/pushed.json')[124]).toBe(readerMarker);
    expect(f.pub.read(f.git.tree(live), 'liveDescriptions.json')).toMatchObject({
      perks: { 124: { editor: { de: { main: reader.text.en!.text, englishFallback: true } } } },
    });
  },
);

describe('scheduled global closure', () => {
  it.each([{ source: 125, status: 'published' }])(
    'checks the candidate import from historical canonical $source',
    async ({ source, status }) => {
      const f = await fixture(undefined, undefined, false);
      await withGlobals(f, `import main from ${source}`);
      const canonical = { ...tip('Current canonical text'), hash: 124 };
      const formerMember = { ...tip('Historical member text'), hash: 125 };
      const frame = { ...tip('Historical frame text'), hash: 126 };
      f.options.facts[125] = f.options.facts[124];
      f.options.facts[126] = { name: 'Frame', type: 'perk' };
      f.options.aliases = { 126: { to: 124, kind: 'frame' } };
      f.options.aliasFacts = {
        generatorSha: f.options.generatorSha,
        items: Object.fromEntries(
          Object.entries(f.options.facts).map(([hash, { name }]) => [
            hash,
            {
              hash: Number(hash),
              name,
              categoryId: 'weapon-trait',
              inGameDescription: 'In game',
              plugCategoryHash: 20,
            },
          ]),
        ),
      };
      f.change({
        '.publisher/config.json': {
          ...f.read<Record<string, unknown>>('.publisher/config.json'),
          aliases: f.options.aliases,
          aliasFacts: f.options.aliasFacts,
          facts: f.options.facts,
        },
        'config/alias-groups.json': {
          version: 1,
          rejected: {},
          groups: {
            124: {
              members: [124, 125],
              kind: 'S',
              basis: { name: 'Other', categoryId: 'weapon-trait' },
              by: { id: '1', login: 'alice' },
              at: AT,
            },
          },
        },
        'tooltips/124.json': canonical,
        'live/tooltips/124.json': canonical,
        'live/tooltips/125.json': formerMember,
        'live/tooltips/126.json': frame,
      });
      const old = f.git.head(L)!;
      const live = f.pub.read<LegacyInput>(f.git.tree(old), 'liveDescriptions.json')!;
      const before = f.git.commit(
        old,
        {
          'liveDescriptions.json': f.git.writeBlob(
            json({
              ...live,
              perks: {
                ...live.perks,
                ...exportLegacy([canonical, formerMember, frame], 0, f.options.facts),
              },
            }),
          ),
        },
        'historical canonical snapshots',
      );
      f.git.cas(L, old, before);
      activateGlobalsFixture(f.pub);
      f.admit('schedule');
      await f.prep.drain();
      expect(f.batch().status).toBe('scheduled');
      await f.pub.operation(R);
      expect(f.batch().status).toBe(status);
      const output = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
      // This batch does not publish 124, so its grouped perk keeps its own published row.
      expect(output.perks[125]).toMatchObject({
        editor: { en: { main: 'Historical member text' } },
      });
      expect(output.perks[126]).toMatchObject({
        editor: { en: { main: 'Historical frame text' } },
      });
      expect(f.read('live/tooltips/125.json')).toEqual(formerMember);
    },
  );
  it('publishes a scheduled consumer of an existing shared export', async () => {
    const f = await fixture(undefined, undefined, false);
    await withGlobals(f, 'import Barrier from global', '', 'export Barrier (\nStuns Champions.\n)');
    activateGlobalsFixture(f.pub);
    f.admit('schedule');
    await f.prep.drain();
    expect(f.request().reasons).toEqual([]);
    expect(f.batch().status).toBe('scheduled');
    await f.pub.operation(R);
    expect(f.batch().status).toBe('published');
    const receipt = f.pub.receipt(f.pub.head('converter-v2-test'), R)!;
    expect(receipt.entries.map((entry) => entry.hash)).toEqual([123]);
    expect(receipt.inPlace?.globals).toEqual([]);
    expect(receipt.exported[123]).toMatchObject({ editor: { en: { main: 'Stuns Champions.' } } });
  });
  it.each([
    'missing body',
    'mismatched body',
    'key rotation',
    'missing record',
    'malformed record',
  ])('isolates %s in one ready batch and still publishes unrelated work', async (fault) => {
    const f = await fixture(undefined, undefined, false);
    await withGlobals(f);
    activateGlobalsFixture(f.pub);
    f.admit('schedule', undefined, user, '2030-03-17T18:30:00.000Z');
    await f.prep.drain();
    let keys = f.keys;
    if (fault === 'key rotation') {
      keys = generateKeyPairSync('ed25519');
      f.options.publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
      f.options.keyFingerprint = createHash('sha256')
        .update(keys.publicKey.export({ type: 'spki', format: 'der' }))
        .digest('hex');
    } else if (fault === 'missing body') f.change({}, [scheduleIntentPaths.body(R)]);
    else if (fault === 'mismatched body')
      f.change({ [scheduleIntentPaths.body(R)]: { tampered: true } });
    else if (fault === 'missing record') f.change({}, [scheduleIntentPaths.request(R)]);
    else f.change({ [scheduleIntentPaths.request(R)]: { malformed: true } });
    const manual = { ...tip('unrelated manual publication'), hash: 124 };
    f.change({ 'tooltips/124.json': manual });
    const opId = newUlid(NOW);
    await createRequest(
      f.git,
      {
        kind: 'push',
        opId,
        repo: f.options.repo,
        dataBranch: f.options.dataBranch,
        liveBranch: f.options.liveBranch,
        requester: user,
        hashes: [124],
        expected: { 124: await publishableHash(manual) },
      },
      () => NOW,
      (payload) => sign(null, Buffer.from(payload), keys.privateKey).toString('base64'),
    );
    await expect(f.pub.run()).resolves.toBeUndefined();
    expect(f.read(paths(opId).log)).toMatchObject({
      result: { status: expect.stringMatching(/done|unchanged/) },
    });
    expect(f.read('live/tooltips/124.json')).toEqual(manual);
    expect(f.batch().claim).toBeNull();
    if (fault === 'missing record' || fault === 'malformed record') {
      expect(f.batch().status).toBe('scheduled');
      expect(f.read(scheduleIntentPaths.request(R))).toEqual(
        fault === 'missing record' ? undefined : { malformed: true },
      );
    } else {
      expect(f.batch().status).toBe('needs_attention');
      expect(f.batch().preparedRequestId).toBeNull();
      expect(f.request().reasons?.[0].reason).toMatch(/signature|bytes/);
    }
  });
  it('does not invalidate an unrelated variable edit', async () => {
    const f = await fixture(undefined, undefined, false);
    const { store } = await withGlobals(f);
    activateGlobalsFixture(f.pub);
    f.admit('schedule');
    await f.prep.drain();
    const beta = structuredClone(store.entries.find((entry) => entry.name === 'Beta')!);
    beta.revision = 'saved';
    beta.definitions.en!.revision = 'saved';
    beta.definitions.en!.body = '21';
    f.change({ [`globals/entries/${beta.id}.json`]: beta });
    await new GlobalsPublisher(f.pub).maintainAuthored();
    await f.prep.drain(true);
    expect(f.request().reasons).toEqual([]);
    expect(f.batch().status).toBe('scheduled');
  });
  it.each(['import main from 999', 'import main from 123'])(
    'refuses incomplete resolver closure: %s',
    async (body) => {
      const f = await fixture(undefined, undefined, false);
      await withGlobals(f, body);
      activateGlobalsFixture(f.pub);
      f.admit('schedule');
      const live = f.pub.head('converter-v2-test');
      await f.prep.drain();
      expect(f.batch().status).toBe('needs_attention');
      expect(f.request().reasons?.[0].reason).toContain("can't be published");
      expect(f.pub.head('converter-v2-test')).toBe(live);
    },
  );
  it('pins imported globals, publishes the composed roots, and records LIVE atomically', async () => {
    const f = await fixture(undefined, undefined, false);
    const { store, proposed } = await withGlobals(f, 'import main from 124');
    const imported = { ...tip('#Alpha'), hash: 124 };
    f.change({ 'tooltips/124.json': imported, 'live/tooltips/124.json': imported });
    const old = f.git.head(L);
    const live = f.pub.read<{ perks: Record<string, unknown>; databaseSettings: unknown }>(
      f.git.tree(old!),
      'liveDescriptions.json',
    )!;
    f.git.cas(
      L,
      old,
      f.git.commit(
        old,
        {
          'liveDescriptions.json': f.git.writeBlob(
            json({
              ...live,
              perks: { ...live.perks, ...exportLegacy([imported], 0, f.options.facts, {}) },
            }),
          ),
        },
        'import library',
      ),
    );
    activateGlobalsFixture(f.pub);
    f.admit('schedule');
    await f.prep.drain();
    expect(f.request().reasons).toEqual([]);
    expect(f.batch().status).toBe('scheduled');
    const before = f.pub.head('converter-v2-test');
    let atomic = 0;
    const git = f.git as Memory;
    git.beforeAtomic = () => {
      atomic++;
      expect(f.pub.head('converter-v2-test')).toBe(before);
      expect(f.batch().status).toBe('publishing');
    };
    await f.pub.operation(R);
    expect(f.read<{ result: { error?: string } }>(paths(R).log).result.error).toBeUndefined();
    expect(f.read(paths(R).log)).toMatchObject({ result: { status: 'done' } });
    expect(f.batch().status).toBe('published');
    expect(atomic).toBe(1);
    const receipt = f.pub.receipt(f.pub.head('converter-v2-test'), R)!;
    expect(receipt.inPlace?.globals).toEqual([]);
    expect(receipt.entries.map((entry) => entry.hash)).toEqual([123]);
    expect(f.read('live/tooltips/123.json')).toEqual(proposed);
    expect(f.read('globals/live/converter-v2-test.json')).toMatchObject({ store });
  });
});

describe('offline schedule preparation', () => {
  it('finishes a retried draft stage whose new member already landed', async () => {
    const f = await fixture();
    f.change({
      'config/permissions.json': {
        users: { 1: { login: 'alice', role: 'editor', languages: ['de'] } },
      },
    });
    const next: Tooltip = {
      ...f.proposed,
      hash: 124,
      text: {
        ...f.proposed.text,
        de: {
          text: 'Langer Text. '.repeat(8400),
          updatedAt: AT,
          updatedBy: user.login,
          sourceUpdatedAt: f.proposed.text.en!.updatedAt,
        },
      },
    };
    const changes = [{ hash: next.hash, base: null, next }];
    f.admit('save', changes, user, DUE, S, { id: S, finish: false });
    await f.prep.drain();
    expect(f.request(S).status).toBe('completed');
    const memberPath = schedulePaths.member(B, next.hash);
    const landed = f.read(memberPath);
    expect(Buffer.byteLength(JSON.stringify(landed))).toBeGreaterThan(96 * 1024);
    expect(f.batch().draftStaging?.id).toBe(S);
    const previousRevision = f.batch().contentRevision;
    f.admit('save', changes, user, DUE, R, { id: S, finish: true });
    await f.prep.drain();
    expect(f.request(R).status).toBe('completed');
    expect(f.batch().draftStaging).toBeUndefined();
    expect(f.batch().contentRevision).toBe(previousRevision);
    expect(f.read(memberPath)).toEqual(landed);
  });

  async function stagedSchedule() {
    const f = await fixture();
    f.change({
      'config/permissions.json': {
        users: { 1: { login: 'alice', role: 'editor', languages: ['fr'] } },
      },
      'tooltips/124.json': { ...f.base, hash: 124 },
      'live/tooltips/124.json': { ...f.base, hash: 124 },
      'live/pushed.json': {
        123: await publishableHash(f.base),
        124: await publishableHash({ ...f.base, hash: 124 }),
      },
      [schedulePaths.member(B, 124)]: {
        hash: 124,
        base: { ...f.base, hash: 124 },
        baseCommit: 'd'.repeat(40),
        proposed: { ...f.proposed, hash: 124 },
        updatedAt: AT,
        updatedBy: user.login,
      },
    });
    const due = '2030-03-17T19:00:00.000Z';
    f.admit('schedule', undefined, user, due);
    await f.prep.drain();
    const accepted = f.batch();
    expect(accepted.status).toBe('scheduled');
    const stage = {
      id: S,
      ownerId: user.id,
      revision: accepted.revision,
      parts: 2,
      ready: false,
      updatedAt: AT,
    };
    f.change({
      [scheduleIntentPaths.stagedSave(B)]: stage,
      ...Object.fromEntries(
        [123, 124].map((hash, part) => {
          const base = { ...f.proposed, hash };
          const next = {
            ...base,
            text: {
              ...base.text,
              fr: {
                text: 'Traduit',
                updatedAt: AT,
                updatedBy: user.login,
                sourceUpdatedAt: base.text.en!.updatedAt,
              },
            },
          };
          return [
            scheduleIntentPaths.stagedPart(B, S, part),
            {
              requestId: S,
              revision: accepted.revision,
              part,
              message: 'Stage translations',
              changes: [{ hash, base, next }],
            },
          ];
        }),
      ),
    });
    const sourceCommit = f.pub.head(f.options.dataBranch);
    const body = JSON.stringify({ requestId: S, revision: accepted.revision, finish: true });
    const intent: ScheduleIntent = {
      version: 1,
      kind: 'save',
      requestId: S,
      batchId: B,
      repo: f.options.repo,
      dataBranch: f.options.dataBranch,
      liveBranch: f.options.liveBranch,
      requester: user,
      expectedRevision: accepted.revision,
      contentRevision: accepted.contentRevision,
      sourceCommit,
      memberTreeOid: globalTreeOid(f.git.tree(sourceCommit), `schedule/batches/${B}/tooltips`),
      createdAt: AT,
      bodyDigest: createHash('sha256').update(body).digest('hex'),
      returnStatus: 'scheduled',
      onValidationFailure: 'keep_scheduled',
      scheduledParts: 2,
    };
    const payload = stableStringify(intent);
    const request: ScheduleRequest = {
      envelope: {
        payload,
        sig: sign(null, Buffer.from(payload), f.keys.privateKey).toString('base64'),
      },
      requestId: S,
      batchId: B,
      requesterId: user.id,
      admissionRevision: accepted.revision + 1,
      bodyDigest: intent.bodyDigest,
      status: 'pending',
      attempt: 1,
      updatedAt: AT,
    };
    f.change({
      [scheduleIntentPaths.stagedSave(B)]: { ...stage, ready: true },
      [scheduleIntentPaths.request(S)]: request,
    });
    const head = f.pub.head(f.options.dataBranch);
    const tree = f.git.tree(head);
    tree[scheduleIntentPaths.body(S)] = f.git.writeBlob(body);
    f.git.cas(D, head, f.git.commit(head, tree, 'Confirm staged save'));
    expect(f.batch()).toEqual(accepted);
    return { ...f, accepted, due };
  }

  it('applies every staged edit together before the old version is claimed', async () => {
    const f = await stagedSchedule();
    await f.prep.drain();
    expect(f.request(S)).toMatchObject({ status: 'completed' });
    expect(f.batch()).toMatchObject({ status: 'scheduled', opId: R, preparedRequestId: S });
    for (const hash of [123, 124])
      expect(
        f.read<{ proposed: Tooltip }>(schedulePaths.member(B, hash)).proposed.text.fr?.text,
      ).toBe('Traduit');
    expect(f.read(scheduleIntentPaths.stagedSave(B))).toBeUndefined();
    expect(f.read(scheduleIntentPaths.stagedPart(B, S, 0))).toBeUndefined();
    // The publisher still verifies the immutable source after the hot staging files are gone.
    f.clock.now = Date.parse(f.due);
    await f.pub.run();
    expect(f.batch().status).toBe('published');
    expect(f.read<Tooltip>('live/tooltips/124.json').text.fr?.text).toBe('Traduit');
  });

  it('lets a concurrent claim win the CAS without applying any staged edit', async () => {
    const f = await stagedSchedule();
    const cas = f.git.cas.bind(f.git);
    let raced = false;
    const spy = vi.spyOn(f.git, 'cas').mockImplementation((ref, head, next) => {
      if (
        !raced &&
        ref === D &&
        next &&
        f.pub.read<ScheduleRequest>(f.git.tree(next), scheduleIntentPaths.request(S))?.status ===
          'completed'
      ) {
        raced = true;
        f.change({
          [schedulePaths.batch(B)]: {
            ...f.accepted,
            revision: f.accepted.revision + 1,
            status: 'publishing',
            claim: { opId: R, claimedAt: AT },
          },
        });
        throw new RefRace('Claim won the race');
      }
      cas(ref, head, next);
    });
    try {
      await f.prep.drain();
    } finally {
      spy.mockRestore();
    }
    expect(raced).toBe(true);
    expect(f.batch().status).toBe('publishing');
    expect(f.request(S)).toMatchObject({
      status: 'failed',
      reasons: [{ reason: 'Batch published before these edits landed' }],
    });
    expect(
      f.read<{ proposed: Tooltip }>(schedulePaths.member(B, 123)).proposed.text.fr,
    ).toBeUndefined();
    expect(f.read(scheduleIntentPaths.stagedSave(B))).toBeUndefined();
  });

  it('publishes the old accepted batch when it comes due before staging can apply', async () => {
    const f = await stagedSchedule();
    f.clock.now = Date.parse(f.due);
    await f.pub.run();
    expect(f.batch().status).toBe('published');
    expect(f.request(S)).toMatchObject({
      status: 'failed',
      reasons: [{ reason: 'Batch published before these edits landed' }],
    });
    expect(f.read<Tooltip>('live/tooltips/123.json').text.fr).toBeUndefined();
    expect(f.read(scheduleIntentPaths.stagedPart(B, S, 1))).toBeUndefined();
  });

  it('retires staged edits after the accepted version has already published', async () => {
    const f = await stagedSchedule();
    f.clock.now = Date.parse(f.due);
    await f.pub.operation(R);
    expect(f.batch().status).toBe('published');
    expect(f.request(S).status).toBe('pending');
    await f.prep.drain();
    expect(f.request(S)).toMatchObject({
      status: 'failed',
      reasons: [{ reason: 'Batch published before these edits landed' }],
    });
    expect(f.read<Tooltip>('live/tooltips/124.json').text.fr).toBeUndefined();
    expect(f.read(scheduleIntentPaths.stagedSave(B))).toBeUndefined();
  });

  it.each([false, true])(
    'replays a Compendium snapshot with a fresh timestamp and retains real conflicts (%s)',
    async (relinked) => {
      const f = await fixture();
      const snapshot = { plain: 'Stored cells', runs: [{ text: 'Stored cells' }] };
      const oldLink = { gid: '1', rowKey: 'Rampage', snapshot, snapshotAt: AT };
      const base = { ...f.base, compendium: oldLink };
      const proposed = {
        ...f.proposed,
        compendium: {
          ...oldLink,
          snapshot: { plain: 'Updated cells', runs: [{ text: 'Updated cells' }] },
          snapshotAt: '2030-03-17T17:00:00.000Z',
        },
      };
      const path = schedulePaths.member(B, 123);
      f.change({
        'tooltips/123.json': base,
        [path]: { ...f.read<object>(path), base, proposed },
      });
      f.admit('save', [
        {
          hash: 123,
          base,
          next: {
            ...proposed,
            compendium: {
              ...proposed.compendium,
              snapshotAt: '2030-03-17T17:01:00.000Z',
              ...(relinked ? { rowKey: 'A different row' } : {}),
            },
          },
        },
      ]);
      await f.prep.drain();
      expect(f.request(S)).toMatchObject({
        status: relinked ? 'needs_attention' : 'completed',
        reasons: relinked ? [{ hash: 123, fields: ['compendium'] }] : [],
      });
      expect(f.read<{ proposed: Tooltip }>(path).proposed).toEqual(proposed);
      expect(f.read<Tooltip>('tooltips/123.json')).toEqual(base);
      expect(f.batch().contentRevision).toBe(1);
    },
  );

  it.each([
    'none',
    'before preparation',
    'before claim',
    'after ready recheck',
    'stale current',
  ] as const)(
    'includes exactly acknowledged saved fields and rechecks changed values (%s)',
    async (drift) => {
      const f = await fixture();
      const path = schedulePaths.member(B, 123);
      const snapshotPath = 'live/tooltips/123.json';
      const link = {
        gid: '1',
        rowKey: 'Rampage',
        snapshot: { plain: 'Saved cells', runs: [{ text: 'Saved cells' }] },
        snapshotAt: AT,
      };
      const base = {
        ...tip('Saved-only English'),
        compendium: link,
        text: {
          ...tip('Saved-only English').text,
          de: { ...f.base.text.en!, text: 'Unrelated saved translation' },
        },
      };
      const proposed = {
        ...base,
        text: { ...base.text, en: f.proposed.text.en! },
        compendium: { ...link, snapshot: { plain: 'New cells', runs: [{ text: 'New cells' }] } },
      };
      f.change({ 'tooltips/123.json': base, [path]: { ...f.read<object>(path), base, proposed } });
      f.admit('schedule');
      await f.prep.drain();
      expect(f.batch().status).toBe('needs_attention');
      const digest = f.request().savedChangesDigest!;
      expect(digest).toMatch(/^[a-f0-9]{64}$/);
      const savedChanges = f.read<{
        members: { hash: number; fields: string[] }[];
        valuesDigest: string;
      }>(scheduleIntentPaths.savedChanges(R));
      expect(savedChanges).toMatchObject({
        digest,
        members: [{ hash: 123, fields: ['text.en', 'compendium'] }],
      });
      expect(
        await savedChangesApprovalDigest(B, savedChanges.members, savedChanges.valuesDigest),
      ).toBe(digest);
      expect(f.read(paths(R).request)).toBeUndefined();

      const movePublished = () => f.change({ [snapshotPath]: tip('Different published English') });
      f.admit('schedule', undefined, user, DUE, S, undefined, digest);
      if (drift === 'before preparation') movePublished();
      await f.prep.drain();
      if (drift === 'before preparation') {
        expect(f.batch().status).toBe('needs_attention');
        expect(f.request(S).savedChangesDigest).toMatch(/^[a-f0-9]{64}$/);
        expect(f.request(S).savedChangesDigest).not.toBe(digest);
        expect(f.read(paths(S).request)).toBeUndefined();
        return;
      }
      expect(f.batch().status).toBe('scheduled');
      if (drift === 'after ready recheck') {
        movePublished();
        await f.prep.drain(true);
        expect(f.batch().status).toBe('needs_attention');
        expect(f.read(paths(S).request)).toBeDefined();
        const nextDigest = f.request(S).savedChangesDigest;
        expect(nextDigest).toMatch(/^[a-f0-9]{64}$/);
        expect(nextDigest).not.toBe(digest);
        const retry = '01K95H000000000000000000S3';
        f.admit('schedule', undefined, user, DUE, retry, undefined, nextDigest);
        await f.prep.drain();
        expect(f.request(retry).status).toBe('completed');
        expect(f.batch()).toMatchObject({ status: 'scheduled', opId: retry });
        expect(f.read(paths(S).request)).toBeUndefined();
        expect(f.read(paths(retry).request)).toBeDefined();
        return;
      }
      if (drift === 'before claim') movePublished();
      if (drift === 'stale current')
        f.change({
          'tooltips/123.json': {
            ...base,
            text: { ...base.text, en: tip('Other English').text.en! },
            compendium: { ...link, rowKey: 'Another row' },
          },
        });
      if (drift === 'none') {
        const translationId = '01K95H000000000000000000S3';
        const next = {
          ...proposed,
          text: {
            ...proposed.text,
            fr: {
              text: 'Correction approuvée',
              updatedAt: AT,
              updatedBy: 'bob',
              sourceUpdatedAt: proposed.text.en.updatedAt,
            },
          },
        };
        f.admit(
          'save',
          [{ hash: 123, base: proposed, next }],
          { id: 2, login: 'bob' },
          DUE,
          translationId,
        );
        await f.prep.drain();
        expect(f.request(translationId).status).toBe('completed');
      }
      await f.pub.operation(S);
      if (drift !== 'none') {
        expect(f.pub.receipt(f.pub.head('converter-v2-test'), S)).toBeUndefined();
        if (drift === 'before claim')
          expect(f.read<Tooltip>(snapshotPath).text.en?.text).toBe('Different published English');
        else
          expect(f.batch().result?.outcomes).toEqual([
            expect.objectContaining({
              hash: 123,
              status: 'stale',
              fields: ['compendium', 'text.en'],
            }),
          ]);
        return;
      }
      expect(f.batch().status).toBe('published');
      const live = f.read<Tooltip>(snapshotPath);
      expect(live.text.en?.text).toBe(proposed.text.en.text);
      expect(live.text.fr?.text).toBe('Correction approuvée');
      expect(live.compendium).toEqual(proposed.compendium);
      expect(live.text.de).toBeUndefined();
      expect(f.read<Tooltip>('tooltips/123.json').text.de).toEqual(base.text.de);
    },
  );

  it('keeps an acknowledged translation schedule after refused edits and a Current translation save', async () => {
    const f = await fixture();
    const translation = (text: string) => ({
      text,
      updatedAt: AT,
      updatedBy: 'bob',
      sourceUpdatedAt: f.base.text.en!.updatedAt,
    });
    const base = { ...f.base, text: { ...f.base.text, fr: translation('Saved French') } };
    const proposed = { ...base, text: { ...base.text, fr: translation('Upcoming French') } };
    const path = schedulePaths.member(B, 123);
    f.change({ 'tooltips/123.json': base, [path]: { ...f.read<object>(path), base, proposed } });
    f.admit('schedule');
    await f.prep.drain();
    const digest = f.request().savedChangesDigest;
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    f.admit('schedule', undefined, user, DUE, S, undefined, digest);
    await f.prep.drain();
    expect(f.batch().status).toBe('scheduled');

    const refused = '01K95H000000000000000000S3';
    // Returning the proposal to the saved base removes the only acknowledged field.
    f.admit(
      'save',
      [{ hash: 123, base: proposed, next: base }],
      { id: 2, login: 'bob' },
      DUE,
      refused,
    );
    await f.prep.drain();
    expect(f.request(refused)).toMatchObject({
      status: 'failed',
      reasons: [
        { reason: 'The saved changes moved. Review the current fields and schedule again.' },
      ],
    });
    expect(f.batch().status).toBe('scheduled');
    expect(f.read(paths(S).request)).toBeDefined();

    f.change({
      'tooltips/123.json': {
        ...base,
        text: { ...base.text, fr: translation('Newer Current French') },
      },
    });
    await f.pub.operation(S);
    expect(f.batch().status).toBe('published');
    expect(f.read<Tooltip>('live/tooltips/123.json').text.fr?.text).toBe('Upcoming French');
  });

  it('prepares before publishing, and produces one receipt and real seven-file exporter parity', async () => {
    const f = await fixture();
    f.admit('schedule');
    expect(f.read(paths(R).request)).toBeUndefined();
    await f.prep.drain();
    expect(f.request().reasons).toEqual([]);
    expect(f.batch().preparedRequestId).toBe(R);
    expect(f.request().status).toBe('completed');
    const prepared = f.pub.head('editor-data');
    await f.prep.drain();
    expect(f.pub.head('editor-data')).toBe(prepared);
    await f.pub.run();
    await f.pub.run();
    expect(f.batch().status).toBe('published');
    expect(f.git.additions(f.pub.head('converter-v2-test'), paths(R).receipt)).toHaveLength(1);
    const receipt = f.pub.receipt(f.pub.head('converter-v2-test'), R)!;
    const expected = exportLegacy([f.proposed], receipt.now, f.options.facts, {});
    expect(receipt.exported).toEqual(expected);
    stampUploads(expected, new Set([123]), {}, receipt.now, 'alice');
    const live = f.pub.read<{ perks: Record<string, unknown>; databaseSettings: object }>(
      f.git.tree(f.pub.head('converter-v2-test')),
      'liveDescriptions.json',
    )!;
    for (const preset of deployedLegacyPresets) {
      const expectedLive = { ...live, perks: { ...live.perks, ...expected } };
      expect(buildLegacy(live as LegacyInput, preset)).toEqual(
        buildLegacy(expectedLive as LegacyInput, preset),
      );
    }
    expect(f.read<{ entries: unknown[] }>('schedule/due.json').entries).toEqual([]);
  });
  it('never publishes before notBefore, even when fully prepared', async () => {
    const f = await fixture();
    f.admit('schedule', undefined, user, '2030-03-17T19:00:00.000Z');
    await f.pub.run();
    expect(f.batch().status).toBe('scheduled');
    expect(f.pub.receipt(f.pub.head('converter-v2-test'), R)).toBeUndefined();
    await f.pub.operation(R);
    expect(f.batch().status).toBe('scheduled');
  });
  it.each(['body', 'signature', 'outer', 'source', 'target'])(
    'refuses %s tampering without publishing',
    async (what) => {
      const f = await fixture();
      const request = f.admit('schedule');
      if (what === 'body') f.change({ [scheduleIntentPaths.body(R)]: { changed: true } });
      if (what === 'signature')
        f.change({
          [scheduleIntentPaths.request(R)]: {
            ...request,
            envelope: { ...request.envelope, sig: 'A'.repeat(86) + '==' },
          },
        });
      if (what === 'outer')
        f.change({ [scheduleIntentPaths.request(R)]: { ...request, requesterId: 2 } });
      if (what === 'source' || what === 'target') {
        // Validly formatted but unsigned alteration.
        const intent = JSON.parse(request.envelope.payload);
        if (what === 'source') intent.memberTreeOid = 'f'.repeat(40);
        else intent.liveBranch = 'main';
        f.change({
          [scheduleIntentPaths.request(R)]: {
            ...request,
            envelope: { ...request.envelope, payload: stableStringify(intent) },
          },
        });
      }
      await f.prep.drain();
      expect(f.batch().status).toBe('needs_attention');
      expect(f.read(paths(R).request)).toBeUndefined();
      expect(f.read<{ entries: unknown[] }>('schedule/due.json').entries).toEqual([]);
    },
  );
  it('rechecks scheduling role and permission loss at claim', async () => {
    const f = await fixture();
    f.admit('schedule');
    await f.prep.drain();
    f.change({ 'config/permissions.json': { users: {} } });
    await f.pub.run();
    expect(f.pub.receipt(f.pub.head('converter-v2-test'), R)).toBeUndefined();
  });
  it('rejects publication-ID collisions at the materialization head', async () => {
    const f = await fixture();
    f.admit('schedule');
    f.change({ [paths(R).log]: { terminal: true } });
    await f.prep.drain();
    expect(f.batch().status).toBe('needs_attention');
    expect(f.read(paths(R).log)).toEqual({ terminal: true });
  });
  it('keeps accepted members intact on invalid editor saves, removes due, and retains submitted bytes', async () => {
    const f = await fixture();
    f.admit('schedule');
    await f.prep.drain();
    const stored = f.read(schedulePaths.member(B, 123));
    f.admit('save', [{ hash: 123, base: f.proposed, next: tip('forbidden English edit') }]);
    await f.prep.drain();
    expect(f.batch().status).toBe('needs_attention');
    expect(f.request(S).status).toBe('needs_attention');
    expect(f.read(schedulePaths.member(B, 123))).toEqual(stored);
    expect(f.read(paths(R).request)).toBeUndefined();
    expect(f.read<{ entries: unknown[] }>('schedule/due.json').entries).toEqual([]);
  });
  it('restores the exact accepted schedule after a rejected translator proposal and drains it in the same run', async () => {
    const f = await fixture();
    f.admit('schedule');
    await f.prep.drain();
    const original = f.read(paths(R).request),
      stored = f.read(schedulePaths.member(B, 123));
    f.admit('save', [{ hash: 123, base: f.proposed, next: tip('translator changed English') }], {
      id: 2,
      login: 'bob',
    });
    await f.prep.drain();
    expect(f.batch().status).toBe('scheduled');
    expect(f.batch().preparedRequestId).toBe(R);
    expect(f.request(S).status).toBe('failed');
    expect(f.request(S).result).toBeUndefined();
    expect(f.read(paths(R).request)).toEqual(original);
    expect(f.read(schedulePaths.member(B, 123))).toEqual(stored);
    await f.pub.run();
    expect(f.batch().status).toBe('published');
  });
  it('materializes a valid scheduled translation save and rechecks language loss at claim', async () => {
    const f = await fixture();
    f.admit('schedule');
    await f.prep.drain();
    const next = structuredClone(f.proposed);
    next.text.fr = {
      text: 'traduit',
      updatedAt: AT,
      updatedBy: 'bob',
      sourceUpdatedAt: next.text.en!.updatedAt,
    };
    f.admit('save', [{ hash: 123, base: f.proposed, next }], { id: 2, login: 'bob' });
    await f.prep.drain();
    expect(f.request(S).status).toBe('completed');
    expect(f.batch().preparedRequestId).toBe(S);
    f.change({
      'config/permissions.json': {
        users: {
          1: { login: 'alice', role: 'editor' },
          2: { login: 'bob', role: 'translator', languages: ['de'] },
        },
      },
    });
    await f.pub.run();
    expect(f.pub.receipt(f.pub.head('converter-v2-test'), R)).toBeUndefined();
  });
  it('keeps a real converter rejection of a translator proposal FAILED and restores accepted publication', async () => {
    const f = await fixture();
    f.admit('schedule');
    await f.prep.drain();
    const original = f.read(paths(R).request),
      stored = f.read(schedulePaths.member(B, 123));
    const next = structuredClone(f.proposed);
    next.text.fr = {
      text: 'import main from 124',
      updatedAt: AT,
      updatedBy: 'bob',
      sourceUpdatedAt: next.text.en!.updatedAt,
    };
    f.admit('save', [{ hash: 123, base: f.proposed, next }], { id: 2, login: 'bob' });
    await f.prep.drain();
    expect(f.request(S).status).toBe('failed');
    expect(f.request(S).retryable).toBe(false);
    expect(f.request(S).result).toBeUndefined();
    expect(f.batch().status).toBe('scheduled');
    expect(f.read(paths(R).request)).toEqual(original);
    expect(f.read(schedulePaths.member(B, 123))).toEqual(stored);
    await f.pub.run();
    expect(f.batch().status).toBe('published');
  });
  it('records converter content rejection of a schedule as non-retryable', async () => {
    const f = await fixture();
    const member = f.read<{ proposed: Tooltip }>(schedulePaths.member(B, 123));
    member.proposed.text.fr = {
      text: 'import main from 124',
      updatedAt: AT,
      updatedBy: 'alice',
      sourceUpdatedAt: member.proposed.text.en!.updatedAt,
    };
    f.change({ [schedulePaths.member(B, 123)]: member });
    f.admit('schedule');
    await f.prep.drain();
    expect(f.request().status).toBe('needs_attention');
    expect(f.request().retryable).toBe(false);
  });
  it('restores the accepted schedule when a translator proposal has native enhanced markup', async () => {
    const f = await fixture();
    f.admit('schedule');
    await f.prep.drain();
    const original = f.read(paths(R).request),
      stored = f.read(schedulePaths.member(B, 123));
    const next = structuredClone(f.proposed);
    next.text.fr = {
      text: '{{invalid native enhanced}}',
      updatedAt: AT,
      updatedBy: 'bob',
      sourceUpdatedAt: next.text.en!.updatedAt,
    };
    f.admit('save', [{ hash: 123, base: f.proposed, next }], { id: 2, login: 'bob' });
    await f.prep.drain();
    expect(f.request(S).status).toBe('failed');
    expect(f.request(S).retryable).toBe(false);
    expect(f.request(S).reasons?.[0].reason).toContain('Base/enhanced markup');
    expect(f.read(paths(R).request)).toEqual(original);
    expect(f.read(schedulePaths.member(B, 123))).toEqual(stored);
    expect(f.batch().preparedRequestId).toBe(R);
    expect(f.read<{ entries: { opId: string }[] }>('schedule/due.json').entries[0].opId).toBe(R);
    await f.pub.run();
    expect(f.batch().status).toBe('published');
  });
  it('keeps missing generator facts separate from a rejected translator proposal', async () => {
    const f = await fixture();
    f.admit('schedule');
    await f.prep.drain();
    f.admit('save', [{ hash: 123, base: f.proposed, next: f.proposed }], { id: 2, login: 'bob' });
    f.options.facts = {};
    await f.prep.drain();
    expect(f.request(S).status).toBe('needs_attention');
    expect(f.request(S).retryable).toBe(true);
    expect(f.request(S).result).toBeUndefined();
    expect(f.request(S).reasons?.[0].reason).toBe('Missing generator facts');
    expect(f.read(paths(R).request)).toBeUndefined();
  });
  it('matrix 3: a valid translation with corrupt inactive configuration stays retryable', async () => {
    const f = await fixture();
    f.admit('schedule');
    await f.prep.drain();
    const stored = f.read(schedulePaths.member(B, 123));
    const next = structuredClone(f.proposed);
    next.text.fr = {
      text: 'traduction valide',
      updatedAt: AT,
      updatedBy: 'bob',
      sourceUpdatedAt: next.text.en!.updatedAt,
    };
    f.admit('save', [{ hash: 123, base: f.proposed, next }], { id: 2, login: 'bob' });
    f.change({ 'config/inactive.json': [] });
    await f.prep.drain();
    expect(f.request(S).status).toBe('needs_attention');
    expect(f.request(S).retryable).toBe(true);
    expect(f.request(S).result).toBeUndefined();
    expect(f.read(schedulePaths.member(B, 123))).toEqual(stored);
    expect(f.read(paths(R).request)).toBeUndefined();
    expect(f.read<{ entries: unknown[] }>('schedule/due.json').entries).toHaveLength(0);
  });
  it.each(['merge', 'aliases', 'git', 'before'] as const)(
    'matrix 4: %s faults are infrastructure, not a FAILED translator proposal',
    async (fault) => {
      const f = await fixture();
      f.admit('schedule');
      await f.prep.drain();
      const next = structuredClone(f.proposed);
      next.text.fr = {
        text: 'traduction valide',
        updatedAt: AT,
        updatedBy: 'bob',
        sourceUpdatedAt: next.text.en!.updatedAt,
      };
      f.admit('save', [{ hash: 123, base: f.proposed, next }], { id: 2, login: 'bob' });
      if (fault === 'aliases') f.change({ 'config/sandbox-pointers.json': { invalid: true } });
      if (fault === 'merge')
        vi.spyOn(f.pub, 'pickRecomputeAt').mockImplementation(() => {
          throw new Error('Merge input unavailable');
        });
      if (fault === 'git') {
        const liveOid = f.git.tree(f.pub.head('converter-v2-test'))['liveDescriptions.json'];
        const blob = f.git.blob.bind(f.git);
        vi.spyOn(f.git, 'blob').mockImplementation((oid) => {
          if (oid === liveOid) throw new Error('Live blob unavailable');
          return blob(oid);
        });
      }
      if (fault === 'before') {
        const head = f.pub.head('converter-v2-test'),
          tree = f.git.tree(head);
        tree['liveDescriptions.json'] = f.git.writeBlob(json({ perks: {}, databaseSettings: {} }));
        f.git.cas(
          L,
          head,
          f.git.commit(head, tree, 'Missing canonical reserved globals in existing live'),
        );
      }
      await f.prep.drain();
      expect(f.request(S).status).toBe('needs_attention');
      expect(f.request(S).retryable).toBe(true);
      expect(f.request(S).result).toBeUndefined();
      expect(f.read(paths(R).request)).toBeUndefined();
      expect(f.read<{ entries: unknown[] }>('schedule/due.json').entries).toHaveLength(0);
    },
  );
  it.each(['member', 'digest', 'conflict', 'pushed', 'stale'] as const)(
    'matrix 7: %s validation keeps the existing default',
    async (fault) => {
      const f = await fixture();
      f.admit('schedule');
      if (fault === 'member') f.change({ [schedulePaths.member(B, 123)]: { invalid: true } });
      if (fault === 'digest') {
        const m = f.read<{ proposed: Tooltip }>(schedulePaths.member(B, 123));
        f.change({
          [schedulePaths.member(B, 123)]: { ...m, proposed: tip('changed after signed source') },
        });
      }
      if (fault === 'conflict') f.change({ [schedulePaths.conflict(123)]: {} });
      if (fault === 'pushed') f.change({ 'live/pushed.json': { 123: 'invalid digest' } });
      if (fault === 'stale') f.change({ 'tooltips/123.json': tip('concurrent saved English') });
      await f.prep.drain();
      expect(f.request().status).toBe('needs_attention');
      expect(f.request().retryable).toBe(false);
      expect(f.request().result).toBeUndefined();
      expect(f.read(paths(R).request)).toBeUndefined();
    },
  );
  it.each(['editor', 'maintainer'] as const)(
    'matrix: %s content refusals keep needs_attention with reasons',
    async (role) => {
      const f = await fixture();
      f.admit('schedule');
      await f.prep.drain();
      f.change({
        'config/permissions.json': { users: { 1: { login: 'alice', role, languages: ['fr'] } } },
      });
      const next = structuredClone(f.proposed);
      next.text.fr = {
        text: '{{invalid native enhanced}}',
        updatedAt: AT,
        updatedBy: 'alice',
        sourceUpdatedAt: next.text.en!.updatedAt,
      };
      f.admit('save', [{ hash: 123, base: f.proposed, next }]);
      await f.prep.drain();
      expect(f.request(S).status).toBe('needs_attention');
      expect(f.request(S).reasons?.[0].reason).toContain('Base/enhanced');
      expect(f.read(paths(R).request)).toBeUndefined();
      expect(f.read<{ entries: unknown[] }>('schedule/due.json').entries).toHaveLength(0);
    },
  );
  it.each(['revoked', 'collision', 'withdrawn'])(
    'isolates a failed translator restoration (%s) and commits its reasons',
    async (fault) => {
      const f = await fixture();
      f.admit('schedule');
      await f.prep.drain();
      f.admit('save', [{ hash: 123, base: f.proposed, next: tip('invalid translator English') }], {
        id: 2,
        login: 'bob',
      });
      if (fault === 'revoked')
        f.change({
          'config/permissions.json': {
            users: { 2: { login: 'bob', role: 'translator', languages: ['fr'] } },
          },
        });
      else if (fault === 'collision') f.change({ [paths(R).log]: { terminal: true } });
      else f.change({ [scheduleIntentPaths.publication(B)]: { invalid: true } });
      await expect(f.prep.drain()).resolves.toBeUndefined();
      expect(f.request(S).status).toBe('needs_attention');
      expect(f.request(S).reasons?.some((r) => r.reason.includes('could not be restored'))).toBe(
        true,
      );
      expect(f.batch().claim).toBeNull();
      expect(f.read<{ entries: unknown[] }>('schedule/due.json').entries).toHaveLength(0);
      await expect(f.pub.run()).resolves.toBeUndefined();
    },
  );
  it('commits failure and refreshes index after rejecting a malformed accepted member', async () => {
    const f = await fixture();
    f.admit('schedule');
    f.change({ [schedulePaths.member(B, 123)]: { invalid: true } });
    await f.prep.drain();
    expect(f.request().status).toBe('needs_attention');
    expect(f.batch().status).toBe('needs_attention');
    expect(f.read<{ entries: unknown[] }>('schedule/due.json').entries).toHaveLength(0);
    expect(
      f.read<{ batches: { hashes: number[] }[] }>('schedule/index.json').batches[0].hashes,
    ).toEqual([123]);
  });
  it('repairs malformed due metadata from accepted and preparing batch states in the output CAS', async () => {
    const f = await fixture();
    f.admit('schedule');
    const head = f.pub.head('editor-data'),
      tree = f.git.tree(head);
    tree['schedule/due.json'] = f.git.writeBlob('{');
    f.git.cas(D, head, f.git.commit(head, tree, 'malformed due trigger'));
    await f.prep.drain();
    expect(f.request().status).toBe('completed');
    expect(f.read<{ entries: { opId: string }[] }>('schedule/due.json').entries[0].opId).toBe(R);
  });
  it('does not report a corrupt PIN or repository snapshot as a rejected translator proposal', async () => {
    const f = await fixture();
    f.admit('schedule');
    await f.prep.drain();
    f.admit('save', [{ hash: 123, base: f.proposed, next: f.proposed }], { id: 2, login: 'bob' });
    f.change({ '.publisher/PIN': { invalid: true } });
    await f.prep.drain();
    expect(f.request(S).status).toBe('needs_attention');
    expect(f.request(S).result).toBeUndefined();
  });
  it('reconciles an acknowledged-late CAS without applying twice', async () => {
    const f = await fixture();
    f.admit('schedule');
    const cas = f.git.cas.bind(f.git);
    let once = true;
    vi.spyOn(f.git, 'cas').mockImplementation((ref, old, next) => {
      cas(ref, old, next);
      if (ref === D && once) {
        once = false;
        throw new Error('connection lost');
      }
    });
    await f.prep.drain();
    await f.prep.drain();
    expect(f.batch().events.filter((e) => e.action === 'prepared')).toHaveLength(1);
  });
  it('a cancellation winning the CAS prevents late materialization or restoration', async () => {
    const f = await fixture();
    f.admit('schedule');
    const cas = f.git.cas.bind(f.git);
    let once = true;
    vi.spyOn(f.git, 'cas').mockImplementation((ref, old, next) => {
      if (ref === D && once) {
        once = false;
        f.change({
          [schedulePaths.batch(B)]: {
            ...f.batch(),
            revision: f.batch().revision + 1,
            status: 'cancelled',
            preparation: null,
            opId: null,
            notBefore: null,
            zone: null,
            scheduledContentRevision: null,
          },
          [scheduleIntentPaths.request(R)]: { ...f.request(), status: 'cancelled' },
          'schedule/due.json': { entries: [] },
        });
        throw new RefRace('cancel won');
      }
      cas(ref, old, next);
    });
    await f.prep.drain();
    expect(f.batch().status).toBe('cancelled');
    expect(f.read(paths(R).request)).toBeUndefined();
  });
  it('does not tombstone or remove due for a stray old publication while preparing', async () => {
    const f = await fixture();
    f.admit('schedule');
    await f.prep.drain();
    const old = f.read(paths(R).request);
    f.admit('save', [{ hash: 123, base: f.proposed, next: f.proposed }]);
    f.change({ [paths(R).request]: old });
    await f.pub.operation(R);
    expect(f.read(paths(R).log)).toBeUndefined();
    expect(f.read<{ entries: unknown[] }>('schedule/due.json').entries).toHaveLength(1);
  });
  it('refreshes the advisory index after Worker-only cancellation, including an initially missing index', async () => {
    const f = await fixture();
    f.change({ [schedulePaths.batch(B)]: { ...f.batch(), status: 'cancelled', revision: 2 } }, [
      schedulePaths.index,
    ]);
    await f.prep.drain();
    expect(f.read<{ batches: Batch[] }>(schedulePaths.index).batches[0].status).toBe('cancelled');
  });
  it('materializes a draft save with matching content revisions and archived events', async () => {
    const f = await fixture();
    const next = structuredClone(f.proposed);
    next.text.en = { text: 'newer correction', updatedAt: AT, updatedBy: 'alice' };
    const events = Array.from({ length: 20 }, () => ({
      at: AT,
      by: user,
      action: 'save',
      revision: 1,
      contentRevision: 1,
    }));
    f.change({ [schedulePaths.batch(B)]: { ...f.batch(), events } });
    f.admit('save', [{ hash: 123, base: f.proposed, next }]);
    const cas = vi.spyOn(f.git, 'cas');
    await f.prep.drain();
    expect(cas).toHaveBeenCalledTimes(1);
    expect(f.batch().status).toBe('draft');
    expect(f.batch().contentRevision).toBe(2);
    expect(f.batch().events.at(-1)?.contentRevision).toBe(2);
    expect(f.batch().events).toHaveLength(20);
    expect(f.read(`schedule/batches/${B}/events/00000000.json`)).toBeDefined();
    expect(f.request(S).result?.status).toBe('draft');
    expect(f.read(paths(S).request)).toBeUndefined();
  });
  /** A draft save of `text` over `from`; returns what was sent. */
  const saveDraft = (
    f: Awaited<ReturnType<typeof fixture>>,
    id: string,
    from: Tooltip,
    text: string,
  ) => {
    const next = structuredClone(from);
    next.text.en = { text, updatedAt: '2030-03-17T17:30:00.000Z', updatedBy: 'alice' };
    f.admit('save', [{ hash: 123, base: from, next }], user, DUE, id);
    return next;
  };
  const toDraft = (f: Awaited<ReturnType<typeof fixture>>) =>
    f.change({
      [schedulePaths.batch(B)]: {
        ...f.batch(),
        status: 'draft',
        preparation: null,
        preparedRequestId: null,
        opId: null,
        notBefore: null,
        zone: null,
        scheduledContentRevision: null,
      },
    });
  it('says what a refused save clashes with, and clears that failure with the next good save', async () => {
    const f = await fixture();
    const before = tip('an older version of the batch text');
    saveDraft(f, S, before, 'clashing edit');
    await f.prep.drain();
    expect(f.batch().lastPreparationFailure?.requestId).toBe(S);
    expect(f.request(S).reasons).toEqual([
      {
        hash: 123,
        fields: ['text.en'],
        reason: expect.stringMatching(
          /^The batch already has another change here\. Copy your text/,
        ),
      },
    ]);
    toDraft(f);
    saveDraft(f, R, f.proposed, 'good edit');
    await f.prep.drain();
    expect(f.request(R).status).toBe('completed');
    expect(f.batch().lastPreparationFailure).toBeNull();
    expect(f.batch().events.map(({ action }) => action)).toEqual([
      'preparation_failed',
      'prepared',
    ]);
  });
  it('keeps a refused schedule through a draft save, until the batch really schedules', async () => {
    const f = await fixture();
    f.admit('schedule');
    f.change({ 'tooltips/123.json': tip('concurrent saved English') });
    await f.prep.drain();
    const failure = f.batch().lastPreparationFailure;
    expect(failure?.requestId).toBe(R);
    toDraft(f);
    const edited = saveDraft(f, S, f.proposed, 'another edit');
    await f.prep.drain();
    expect(f.request(S).status).toBe('completed');
    // The batch would still be refused: nothing was rebased.
    expect(f.batch().lastPreparationFailure).toEqual(failure);
    const again = '01K95H000000000000000000D4';
    f.admit('schedule', undefined, user, DUE, again);
    await f.prep.drain();
    expect(f.batch().lastPreparationFailure?.requestId).toBe(again);
    toDraft(f);
    f.change({ 'tooltips/123.json': f.base });
    const last = '01K95H000000000000000000D5';
    f.admit('schedule', undefined, user, DUE, last);
    await f.prep.drain();
    expect(f.batch().status).toBe('scheduled');
    expect(f.batch().lastPreparationFailure).toBeNull();
    expect(edited.text.en!.text).toBe('another edit');
  });
  it('keeps a refused schedule through a refused draft save and the good one after it', async () => {
    const f = await fixture();
    f.admit('schedule');
    f.change({ 'tooltips/123.json': tip('concurrent saved English') });
    await f.prep.drain();
    const failure = f.batch().lastPreparationFailure;
    toDraft(f);
    saveDraft(f, S, tip('an older batch text'), 'refused edit');
    await f.prep.drain();
    expect(f.batch().status).toBe('needs_attention');
    expect(f.request(S).reasons?.[0].reason).toContain('The batch already has another change');
    expect(f.batch().lastPreparationFailure).toEqual(failure);
    toDraft(f);
    const good = '01K95H000000000000000000D4';
    saveDraft(f, good, f.proposed, 'good edit');
    await f.prep.drain();
    expect(f.request(good).status).toBe('completed');
    expect(f.batch().lastPreparationFailure).toEqual(failure);
    toDraft(f);
    const again = '01K95H000000000000000000D5';
    f.admit('schedule', undefined, user, DUE, again);
    await f.prep.drain();
    expect(f.batch().lastPreparationFailure?.requestId).toBe(again);
  });
  it.each([
    ['moved', { rowKey: 'Other', plain: 'Other cells' }, true],
    ['removed', undefined, true],
    ['given new cells', { plain: 'New cells' }, true],
    ['copied again', {}, true],
    ['moved but not published', { rowKey: 'Other', plain: 'Other cells' }, false],
    ['left alone', { snapshotAt: '2030-01-01T00:00:00.000Z' }, true],
  ] as const)(
    'never puts an old Compendium link back live when the batch only took its copy again: %s',
    async (name, change, published) => {
      const f = await fixture();
      const link = ({
        rowKey = 'Rampage',
        plain = 'Cells',
        snapshotAt = '2030-03-17T17:10:00.000Z',
      }: {
        rowKey?: string;
        plain?: string;
        snapshotAt?: string;
      }) => ({ gid: '1', rowKey, snapshot: { plain, runs: [{ text: plain }] }, snapshotAt });
      const base = { ...f.base, compendium: link({ snapshotAt: '2030-01-01T00:00:00.000Z' }) };
      const mine = link({ snapshotAt: '2030-03-17T17:00:00.000Z' });
      const theirs = change && link(change);
      const fr = {
        text: 'Neu',
        updatedAt: '2030-03-17T17:10:00.000Z',
        updatedBy: 'bob',
        sourceUpdatedAt: f.base.text.en!.updatedAt,
      };
      const current: Tooltip = {
        ...f.base,
        text: { ...f.base.text, fr },
        ...(theirs && { compendium: theirs }),
      };
      const live: Tooltip = published ? current : base;
      const member = schedulePaths.member(B, 123);
      f.change({
        'tooltips/123.json': current,
        'live/tooltips/123.json': live,
        'live/pushed.json': { 123: await publishableHash(live) },
        [member]: {
          ...f.read<object>(member),
          base,
          proposed: { ...f.proposed, compendium: mine },
        },
      });
      f.admit('schedule');
      await f.prep.drain();
      expect(f.batch().status).toBe('scheduled');
      await f.pub.operation(R);
      await f.pub.run();
      expect(f.batch().status).toBe('published');
      const after = f.read<Tooltip>('live/tooltips/123.json');
      expect(after.text.en?.text).toBe('approved correction');
      expect(after.compendium).toEqual(published && name !== 'left alone' ? theirs : mine);
      const saved = f.read<Tooltip>('tooltips/123.json').compendium;
      expect(saved).toEqual(name === 'left alone' ? mine : theirs);
    },
  );
  it('rejects duplicate save hashes without applying the first edit', async () => {
    const f = await fixture();
    const change = { hash: 123, base: f.proposed, next: f.proposed };
    f.admit('save', [change, change]);
    await f.prep.drain();
    expect(f.request(S).status).toBe('needs_attention');
    expect(f.batch().contentRevision).toBe(1);
  });
  it('rejects duplicate membership even if the advisory index is stale', async () => {
    const f = await fixture();
    const other = '01K95H000000000000000000B2';
    f.change({
      [schedulePaths.batch(other)]: { ...f.batch(), id: other },
      [schedulePaths.member(other, 123)]: f.read(schedulePaths.member(B, 123)),
    });
    f.admit('schedule');
    await f.prep.drain();
    expect(f.request().reasons?.[0].reason).toContain('already belongs');
  });
  it('keeps an infrastructure failure retryable and never restores or confirms a translator proposal', async () => {
    const f = await fixture();
    f.admit('schedule');
    await f.prep.drain();
    f.admit('save', [{ hash: 123, base: f.proposed, next: f.proposed }], { id: 2, login: 'bob' });
    vi.spyOn(f.prep, 'validateSave').mockImplementation(() => {
      throw new Error('runner validation unavailable');
    });
    await f.prep.drain();
    expect(f.request(S).status).toBe('needs_attention');
    expect(f.request(S).retryable).toBe(true);
    expect(f.request(S).result).toBeUndefined();
    expect(f.read(paths(R).request)).toBeUndefined();
    expect(f.read<{ entries: unknown[] }>('schedule/due.json').entries).toHaveLength(0);
  });
  it('a newer Retry attempt fences off an old preparation and still prepares once', async () => {
    const f = await fixture();
    f.admit('schedule');
    const cas = f.git.cas.bind(f.git);
    let once = true;
    vi.spyOn(f.git, 'cas').mockImplementation((ref, old, next) => {
      if (ref === D && once) {
        once = false;
        const batch = f.batch(),
          request = f.request();
        f.change({
          [schedulePaths.batch(B)]: {
            ...batch,
            revision: batch.revision + 1,
            preparation: { ...batch.preparation, attempt: 2 },
          },
          [scheduleIntentPaths.request(R)]: {
            ...request,
            attempt: 2,
            admissionRevision: batch.revision + 1,
          },
        });
        throw new RefRace('retry won');
      }
      cas(ref, old, next);
    });
    await f.prep.drain();
    expect(f.request().attempt).toBe(2);
    expect(f.request().status).toBe('completed');
    expect(f.batch().events.filter((e) => e.action === 'prepared')).toHaveLength(1);
  });
  it('leaves requests pending after three real ref races, and recovers on a later kick', async () => {
    const f = await fixture();
    f.admit('schedule');
    const cas = f.git.cas.bind(f.git);
    let races = 0;
    // The fixture writes must bypass the injected race, which models a separate writer.
    const spy = vi.spyOn(f.git, 'cas').mockImplementation((ref, old, next) => {
      if (ref === D && races < 3) {
        races++;
        const tree = f.git.tree(old!);
        tree[`unrelated/${races}.json`] = f.git.writeBlob(json(races));
        cas(D, old, f.git.commit(old, tree, 'concurrent save'));
        throw new RefRace('concurrent save');
      }
      cas(ref, old, next);
    });
    await expect(f.prep.drain()).rejects.toThrow('CAS exhausted');
    expect(f.request().status).toBe('pending');
    expect(f.read(paths(R).request)).toBeUndefined();
    spy.mockRestore();
    await f.prep.drain();
    expect(f.request().status).toBe('completed');
  });
  it.each(['manifest', 'ready', 'members'])('rejects a tampered %s at claim', async (what) => {
    const f = await fixture();
    f.admit('schedule');
    await f.prep.drain();
    if (what === 'manifest') {
      const e = f.read<{ payload: string }>(paths(R).request),
        p = JSON.parse(e.payload);
      p.notBefore = '2030-03-17T17:00:00.000Z';
      f.change({ [paths(R).request]: { ...e, payload: stableStringify(p) } });
    } else if (what === 'ready')
      f.change({ [schedulePaths.batch(B)]: { ...f.batch(), preparedRequestId: S } });
    else {
      const m = f.read<{ proposed: Tooltip }>(schedulePaths.member(B, 123));
      f.change({ [schedulePaths.member(B, 123)]: { ...m, proposed: tip('tampered approval') } });
    }
    await f.pub.run();
    expect(f.pub.receipt(f.pub.head('converter-v2-test'), R)).toBeUndefined();
  });
  it('rejects an installed runtime without preparation capability', async () => {
    const f = await fixture();
    f.admit('schedule');
    f.change({
      '.publisher/PIN': {
        sourceSha: f.options.publisherSha,
        sha256: f.options.publisherDigest,
        capabilities: ['scheduledBatches'],
      },
    });
    await f.prep.drain();
    expect(f.request().retryable).toBe(false);
    expect(f.request().reasons?.[0].reason).toContain('PIN');
  });
  it('fails closed for unsupported PIN and globals publication', async () => {
    const f = await fixture();
    f.admit('schedule');
    const pin = f.read<{ capabilities: string[] }>('.publisher/PIN');
    f.change({
      '.publisher/PIN': {
        ...pin,
        capabilities: pin.capabilities.filter(
          (capability) => capability !== globalsInPlaceCapability,
        ),
      },
    });
    await f.prep.drain();
    expect(f.batch().status).toBe('needs_attention');
    expect(f.request().reasons?.[0].reason).toContain('Update the installed publisher');
    expect(f.batch().claim).toBeNull();
    expect(f.read(paths(R).request)).toBeUndefined();
  });
  it('uses real Git tree identities and resumes a crash after preparation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'schedule-preparation-'));
    try {
      execFileSync('git', ['init', '--bare', root], { stdio: 'pipe' });
      execFileSync('git', ['--git-dir', root, 'config', 'publisher.simulator', 'true']);
      const git = new LocalRepository(root),
        f = await fixture(git);
      f.admit('schedule');
      const source = JSON.parse(f.request().envelope.payload) as ScheduleIntent;
      expect(source.memberTreeOid).toBe(
        git.git(['rev-parse', `${source.sourceCommit}:schedule/batches/${B}/tooltips`]).trim(),
      );
      await f.prep.drain();
      await f.pub.run();
      expect(f.batch().status).toBe('published');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);
  it.each(['before', 'after'])(
    'leaves the deployed %s index byte-identical with no intents in real Git',
    async (version) => {
      const root = mkdtempSync(join(tmpdir(), 'schedule-idle-'));
      try {
        execFileSync('git', ['init', '--bare', root], { stdio: 'pipe' });
        execFileSync('git', ['--git-dir', root, 'config', 'publisher.simulator', 'true']);
        const git = new LocalRepository(root),
          f = await fixture(git);
        const draft = f.batch(),
          member = f.read(schedulePaths.member(B, 123));
        const index = JSON.parse(
          readFileSync(`scripts/schedule-prepare/fixtures/index-${version}.json`, 'utf8'),
        );
        const files: Record<string, unknown> = { [schedulePaths.index]: index };
        for (const entry of index.batches) {
          files[schedulePaths.batch(entry.id)] = JSON.parse(
            readFileSync(`scripts/schedule-prepare/fixtures/${entry.id}.json`, 'utf8'),
          );
          for (const hash of entry.hashes) files[schedulePaths.member(entry.id, hash)] = {};
        }
        f.change(files, [schedulePaths.batch(B), schedulePaths.member(B, 123)]);
        const head = git.head(D),
          blob = git.tree(head!)[schedulePaths.index];
        const commit = vi.spyOn(git, 'commit');
        await f.prep.drain();
        await f.prep.drain();
        expect(commit).not.toHaveBeenCalled();
        expect(git.head(D)).toBe(head);
        expect(git.tree(head!)[schedulePaths.index]).toBe(blob);
        const canonical = withIndexEntry(index, index.batches[0]);
        expect(canonical.batches.map((entry) => entry.id)).toEqual(
          index.batches.map((entry: { id: string }) => entry.id).sort(),
        );
        f.change({ [schedulePaths.index]: canonical });
        commit.mockClear();
        await f.prep.drain();
        expect(commit).not.toHaveBeenCalled();
        // A real new intent still materializes and refreshes the advisory index.
        f.change({ [schedulePaths.batch(B)]: draft, [schedulePaths.member(B, 123)]: member });
        f.admit('schedule');
        await f.prep.drain();
        expect(f.request().status).toBe('completed');
        expect(
          f.read<{ batches: { id: string; status: string }[] }>(schedulePaths.index).batches,
        ).toContainEqual(expect.objectContaining({ id: B, status: 'scheduled' }));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    300_000,
  );
  it('dry-run pipeline bundles only real source heads, while preparing and publishing in its artifact', async () => {
    const root = mkdtempSync(join(tmpdir(), 'schedule-pipeline-'));
    try {
      const remote = join(root, 'origin.git'),
        checkout = join(root, 'checkout'),
        out = join(root, 'out');
      execFileSync('git', ['init', '--bare', remote], { stdio: 'pipe' });
      execFileSync('git', ['--git-dir', remote, 'config', 'publisher.simulator', 'true']);
      const git = new LocalRepository(remote),
        f = await fixture(git, 'Database-Clarity/Live-Clarity-Database');
      f.admit('schedule');
      const before = f.pub.head('editor-data'),
        live = f.pub.head('converter-v2-test');
      execFileSync('git', ['clone', '--no-checkout', remote, checkout], { stdio: 'pipe' });
      vi.spyOn(Date, 'now').mockReturnValue(NOW);
      vi.stubGlobal('fetch', async () =>
        Response.json({
          algorithm: 'Ed25519',
          publicKey: f.options.publicKey,
          fingerprint: f.options.keyFingerprint,
        }),
      );
      await runPipeline(
        checkout,
        { ...f.options, keyEndpoint: 'https://worker.test/publish/key' },
        out,
      );
      expect(f.pub.head('editor-data')).toBe(before);
      expect(f.pub.head('converter-v2-test')).toBe(live);
      const bundle = f.pub.read<{ sourceCommit: string }>(
        git.tree(git.head('refs/heads/editor-data-bundle')!),
        'bundle.json',
      )!;
      expect(bundle.sourceCommit).toBe(before);
      expect(JSON.parse(readFileSync(join(out, 'result.json'), 'utf8')).error).toBeNull();
      expect(
        JSON.parse(readFileSync(join(out, 'would-be-commits.json'), 'utf8')).commits,
      ).toBeGreaterThan(0);
      execFileSync(
        'git',
        [
          '-C',
          checkout,
          'fetch',
          join(out, 'would-be-commits.bundle'),
          'refs/heads/editor-data:refs/simulation/data',
        ],
        { stdio: 'pipe' },
      );
      const simulated = JSON.parse(
        execFileSync(
          'git',
          ['-C', checkout, 'show', `refs/simulation/data:${schedulePaths.batch(B)}`],
          { encoding: 'utf8' },
        ),
      );
      expect(simulated.status).toBe('published');
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);
});
