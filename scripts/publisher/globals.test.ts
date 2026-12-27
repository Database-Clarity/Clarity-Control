import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { inventoryGlobals, projectGlobals } from '../../packages/core/src/globals/projection.js';
import { reconcileGlobalStore } from '../../packages/core/src/globalsRelease/index.js';
import { globalDocument, removedGlobalDocument } from '../../packages/core/src/globals/document.js';
import { exportLegacy } from '../../packages/core/src/exportLegacy.js';
import {
  baseEnhancedPublishMessage,
  exportEngineCapabilitiesPath,
  exportEnginePath,
  exportEnginePinPath,
  legacyEnhancedArrowGlobalId,
  lowerElementTags,
  stableStringify,
  testNativeBaseEnhancedCapability,
  translationBeforeDigest,
  translationEnglishDigest,
  translationExpectedDigest,
  translationPublishCapability,
  translationPublishIntentDigest,
  type TranslationPublishPayload,
  type TranslationPublishRow,
} from '../../packages/core/src/index.js';
import { compile, newStyleFile } from '../../packages/export/src/index.js';
import { buildLegacy, type LegacyInput } from '../../packages/export/src/legacy.js';
import { descriptionConverter, expandAliases } from '../../packages/export/src/converter/index.js';
import {
  globalsInPlaceCapability,
  globalsInPlacePath,
  type GlobalsPending,
} from '../../packages/core/src/globals/inPlaceReview.js';
import {
  clearedReviewHash,
  inactivePublishableHash,
  inactiveRemovalHash,
} from '../../packages/core/src/inactiveMoves.js';
import { publishableHash } from '../../packages/core/src/publishableHash.js';
import type { Tooltip } from '../../packages/core/src/schemas.js';
import {
  batchSchema,
  batchStatusSchema,
  type Batch,
  type BatchStatus,
} from '../../packages/core/src/schedule/schemas.js';
import { bundleGlobals, GlobalsPublisher, globalTreeOid } from './globals.js';
import { migrateInPlace, planInPlaceRelease, withdrawalIssue } from './globalsInPlace.js';
import { dryRunGlobalsMigration, restoreGlobalsMigration } from './globalsMigration.js';
import { Publisher, paths, type Options } from './publisher.js';
import {
  bundleTranslations,
  planTranslations,
  translationCheckRefusal,
  translationRootsPath,
} from './translations.js';
import { createTranslationWork } from './translationWork.js';
import { createRequest } from './request.js';
import { HttpError } from '../../apps/worker/src/http.js';
import { LocalRepository, RefRace, type Repository, type Tree } from './git.js';
import { RemoteRepository, TransportUnresolved } from './remote.js';
import { globalEntryPaths, planDirectGlobals } from '../../apps/worker/src/globals/save.js';
import type { Access } from '../../apps/worker/src/permissions.js';

const D = 'refs/heads/editor-data',
  L = 'refs/heads/converter-v2-test';
const A = '01K95H00000000000000000001';
const now = [...A.slice(0, 10)].reduce(
  (value, character) => value * 32 + '0123456789ABCDEFGHJKMNPQRSTVWXYZ'.indexOf(character),
  0,
);
const cell = (text: string) => ({ text, updatedAt: '2026-01-01T00:00:00Z', updatedBy: 'alice' });
const tooltip = (hash: number, text: string): Tooltip => ({
  hash,
  associated: [],
  text: { en: cell(text) },
});
const encode = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

it('blocks the protected arrow withdrawal while any authored or historical source uses e', () => {
  const library = tooltip(2, 'var e = 🡅');
  const store = inventoryGlobals(
    [library],
    {
      repository: 'owner/data',
      revision: 'initial',
      locate: () => ({ path: 'tooltips/2.json', selector: ['text', 'en', 'text'] }),
    },
    () => legacyEnhancedArrowGlobalId,
  );
  const [previous] = store.entries;
  const selected = { ...previous, tombstone: { by: 'alice', at: '2026-01-02T00:00:00Z' } };
  const native = tooltip(40, '<enhanced/> Faster.\n// #e');
  const nativeLive = {
    perks: exportLegacy([library, native], 0),
    databaseSettings: {},
  } as LegacyInput;
  const issue = (docs: Tooltip[], input = nativeLive) =>
    withdrawalIssue(selected, previous, store, store, docs, input);
  expect(issue([native])).toBeUndefined();
  expect(issue([tooltip(40, '<link #{e} [https://example.test] />')])).toContain('still uses e');
  const historical = structuredClone(nativeLive);
  const row = historical.perks[40];
  if ('aliasOf' in row) throw new Error('Expected the published tooltip');
  row.editor.en!.secondary = '#e Historical.';
  expect(issue([native], historical)).toContain('Published tooltip 40 still uses e');
});

class Memory implements Repository {
  blobs = new Map<string, string>();
  trees = new Map<string, Tree>();
  parents = new Map<string, string | undefined>();
  refs = new Map<string, string>();
  sequence = 0;
  beforeAtomic?: () => void;
  beforeCas?: () => void;
  blob(oid: string) {
    const value = this.blobs.get(oid);
    if (value === undefined) throw new Error('Missing blob');
    return value;
  }
  writeBlob(bytes: string) {
    const oid = createHash('sha1')
      .update(`blob ${Buffer.byteLength(bytes)}\0`)
      .update(bytes)
      .digest('hex');
    this.blobs.set(oid, bytes);
    return oid;
  }
  tree(commit: string) {
    const tree = this.trees.get(commit);
    if (!tree) throw new Error('Missing commit');
    return { ...tree };
  }
  head(ref: string) {
    return this.refs.get(ref);
  }
  commitParents(commit: string) {
    const parent = this.parents.get(commit);
    return parent ? [parent] : [];
  }
  commit(parent: string | undefined, tree: Tree) {
    const oid = (++this.sequence).toString(16).padStart(40, '0');
    this.trees.set(oid, { ...tree });
    this.parents.set(oid, parent);
    return oid;
  }
  cas(ref: string, old: string | undefined, next: string | undefined) {
    const callback = this.beforeCas;
    this.beforeCas = undefined;
    callback?.();
    if (this.head(ref) !== old) throw new RefRace();
    if (next) this.refs.set(ref, next);
    else this.refs.delete(ref);
  }
  casMany(updates: { ref: string; old: string; next: string }[]) {
    const callback = this.beforeAtomic;
    this.beforeAtomic = undefined;
    callback?.();
    if (updates.some(({ ref, old }) => this.head(ref) !== old)) throw new RefRace();
    for (const { ref, next } of updates) this.refs.set(ref, next);
  }
  ancestor(a: string, b: string) {
    return this.history(b).includes(a);
  }
  history(ref: string) {
    const result: string[] = [];
    let oid = this.head(ref) ?? ref;
    while (oid) {
      result.push(oid);
      oid = this.parents.get(oid)!;
    }
    return result;
  }
  additions(head: string, path: string) {
    if (path === '.publish/receipts')
      return this.history(head)
        .reverse()
        .flatMap((commit) => {
          const parent = this.parents.get(commit);
          const previous = parent ? this.tree(parent) : {};
          return Object.keys(this.tree(commit))
            .filter((file) => file.startsWith(`${path}/`) && !previous[file])
            .map((file) => ({ commit, path: file }));
        });
    return this.history(head)
      .filter(
        (commit) => this.tree(commit)[path] && !this.tree(this.parents.get(commit) ?? commit)[path],
      )
      .map((commit) => ({ commit, path }));
  }
}

async function fixture(titleSource = '', exports = false, translatedVariables = false, offset = 0) {
  const git = new Memory();
  const docs = [
    tooltip(1, exports ? 'export Barrier (\nOld\n)' : ''),
    tooltip(2, '// ordered\nvar Alpha = 10\n\nvar Beta = 20\n'),
    tooltip(3, titleSource),
    tooltip(40 + offset, exports ? 'import Barrier from global' : '#Alpha'),
    tooltip(41 + offset, '#Beta'),
    tooltip(42 + offset, 'unrelated'),
  ];
  if (translatedVariables) {
    docs[1].text.de = {
      ...cell('var Alpha = 10\nvar Beta = 80'),
      sourceUpdatedAt: '2026-01-01T00:00:00Z',
    };
    docs[4].text.de = cell('#Beta');
  }
  let id = 0;
  const published = inventoryGlobals(
    docs.filter(
      (document) => (exports && document.hash === 1) || document.hash === 2 || document.hash === 3,
    ),
    {
      repository: 'owner/data',
      revision: 'initial',
      locate: (hash, lang) => ({ path: `tooltips/${hash}.json`, selector: ['text', lang, 'text'] }),
    },
    () => `g_fixture${++id}000`,
  );
  const saved = structuredClone(published);
  for (const entry of saved.entries) {
    entry.revision = `${entry.name}2`;
    entry.definitions.en!.revision = entry.revision;
    entry.definitions.en!.body += '0';
  }
  const keys = generateKeyPairSync('ed25519');
  const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const options: Options = {
    repo: 'owner/data',
    dataBranch: 'editor-data',
    liveBranch: 'converter-v2-test',
    publisherSha: 'a'.repeat(40),
    publisherDigest: 'c'.repeat(64),
    generatorSha: 'b'.repeat(40),
    publicKey,
    keyFingerprint: createHash('sha256')
      .update(keys.publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex'),
    aliases: {},
    facts: Object.fromEntries(
      docs.map((document) => [document.hash, { name: String(document.hash), type: 'Weapon Perk' }]),
    ),
    now: () => now,
    runUrl: '',
  };
  const tree: Tree = {};
  const write = (path: string, value: unknown) => (tree[path] = git.writeBlob(encode(value)));
  for (const document of docs) {
    write(`tooltips/${document.hash}.json`, document);
    write(`live/tooltips/${document.hash}.json`, document);
  }
  write('config/permissions.json', {
    users: {
      '1': { login: 'alice', role: 'maintainer' },
      '2': { login: 'translator', role: 'translator', languages: ['de'] },
    },
  });
  write('live/pushed.json', {});
  write('globals/layout.json', { version: 1, aggregates: published.aggregates });
  write('globals/live/converter-v2-test.json', {
    version: 1,
    destination: options.liveBranch,
    store: published,
  });
  for (const entry of saved.entries) write(`globals/entries/${entry.id}.json`, entry);
  write('globals/sync.json', {
    version: 1,
    status: 'current',
    causeIds: [],
    causeEntries: {},
    lastFailure: null,
  });
  write('.publisher/PIN', {
    sourceSha: options.publisherSha,
    sha256: options.publisherDigest,
    capabilities: ['globalsRelease', ...(exports ? ['globalsExportsV1'] : [])],
  });
  write('.publisher/config.json', {
    generatorSha: options.generatorSha,
    aliases: options.aliases,
    facts: options.facts,
  });
  git.refs.set(D, git.commit(undefined, tree));
  git.refs.set(
    L,
    git.commit(undefined, {
      'liveDescriptions.json': git.writeBlob(
        encode({ perks: exportLegacy(docs, 0, options.facts), databaseSettings: {} }),
      ),
    }),
  );
  const pub = new Publisher(git, options),
    globals = new GlobalsPublisher(pub);
  const current = () => git.tree(git.head(D)!);
  const read = (path: string) => JSON.parse(git.blob(current()[path]));
  const change = (changes: Record<string, unknown>) => {
    const tree = current();
    for (const [path, value] of Object.entries(changes)) {
      if (value === undefined) delete tree[path];
      else tree[path] = git.writeBlob(encode(value));
    }
    git.refs.set(D, git.commit(git.head(D), tree));
  };
  const request = async (
    hashes: number[],
    opId = A,
    globals?: { id: string; expected: string }[],
    reviewed: Record<number, string> = {},
    selection?: 'whole',
  ) => {
    const aliases = pub.aliasesAt(current());
    const expected = Object.fromEntries(
      await Promise.all(
        hashes.map(async (hash) => [
          hash,
          await inactivePublishableHash(tooltipSchemaRead(hash), aliases, pub.movesAt(current())),
        ]),
      ),
    );
    await createRequest(
      git,
      {
        opId,
        kind: 'push',
        repo: options.repo,
        dataBranch: options.dataBranch,
        liveBranch: options.liveBranch,
        requester: { id: 1, login: 'alice' },
        hashes,
        expected: { ...expected, ...reviewed },
        ...(globals ? { globals } : {}),
        ...(selection ? { selection } : {}),
      },
      () => now,
      (payload) => sign(null, Buffer.from(payload), keys.privateKey).toString('base64'),
    );
  };
  const tooltipSchemaRead = (hash: number) =>
    (current()[`tooltips/${hash}.json`]
      ? read(`tooltips/${hash}.json`)
      : { hash, text: {}, associated: [] }) as Tooltip;
  return {
    git,
    pub,
    globals,
    saved,
    published,
    options,
    current,
    read,
    change,
    request,
    sign: (bytes: string) => sign(null, Buffer.from(bytes), keys.privateKey).toString('base64'),
  };
}

async function inPlaceFixture(
  titleSource = '',
  exports = false,
  secondary?: string,
  secondaryLang: 'de' | 'en' = 'en',
) {
  const f = await fixture(titleSource, exports, true, 100);
  const legacyData = f.pub.head(f.options.dataBranch);
  let legacyLive = f.pub.head(f.options.liveBranch);
  if (secondary !== undefined) {
    const tree = f.git.tree(legacyLive);
    const input = f.pub.read<LegacyInput>(tree, 'liveDescriptions.json')!;
    const row = input.perks[141];
    if (!('editor' in row) || !row.editor[secondaryLang]) throw new Error('Missing test tooltip');
    row.editor[secondaryLang]!.secondary = secondary;
    const historical = f.git.commit(legacyLive, {
      ...tree,
      'liveDescriptions.json': f.git.writeBlob(encode(input)),
    });
    f.git.cas(L, legacyLive, historical);
    legacyLive = historical;
  }
  const tree = f.git.tree(legacyLive);
  const before = f.pub.read<LegacyInput>(tree, 'liveDescriptions.json')!;
  const migratedLive = f.git.commit(legacyLive, {
    ...tree,
    'liveDescriptions.json': f.git.writeBlob(encode(migrateInPlace(before))),
  });
  f.git.cas(L, legacyLive, migratedLive);
  const entry = f.saved.entries.find(({ name }) => name === 'Beta')!;
  entry.definitions.en!.updatedAt = '2026-06-01T00:00:00Z';
  const entryPath = `globals/entries/${entry.id}.json`;
  const pin = f.read('.publisher/PIN');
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
    [entryPath]: entry,
  });
  return { ...f, entry, entryPath };
}

describe('in-place shared text publication', () => {
  it('refuses ordinary publication before the migration and leaves every ref unchanged', async () => {
    const f = await fixture();
    await f.request([40]);
    const refs = new Map(f.git.refs);
    const inactive = 'Publication requires an active config/globals-in-place.json migration.';
    await expect(f.pub.run()).rejects.toThrow(inactive);
    await expect(f.pub.operation(A)).rejects.toThrow(inactive);
    expect(() => f.pub.bundle()).toThrow(inactive);
    expect(f.git.refs).toEqual(refs);
  });
  const pending = (f: Awaited<ReturnType<typeof inPlaceFixture>>): GlobalsPending => {
    f.pub.bundle();
    return f.pub.read<{ globalsPending: GlobalsPending }>(
      f.git.tree(f.pub.head('editor-data-bundle')),
      'bundle.json',
    )!.globalsPending;
  };
  const selection = (row: GlobalsPending[number]) => [{ id: row.id, expected: row.digest }];
  const live = (f: Awaited<ReturnType<typeof inPlaceFixture>>) =>
    f.pub.read<LegacyInput>(f.git.tree(f.pub.head(f.options.liveBranch)), 'liveDescriptions.json')!;

  it.each([
    'verified TEST',
    'no publisher capability',
    'no engine record',
    'mismatched engine',
    'mismatched engine PIN',
    'production',
  ])('plans a shared change alongside published native variants with %s', async (target) => {
    const f = await inPlaceFixture();
    const doc = tooltip(142, 'Duration: {{10 seconds}{11 seconds}}.');
    const pin = f.read('.publisher/PIN');
    if (target !== 'no publisher capability')
      pin.capabilities.push(testNativeBaseEnhancedCapability);
    const destination = target === 'production' ? 'converter' : 'converter-v2-test';
    const store = f.read('globals/live/converter-v2-test.json');
    f.change({
      '.publisher/PIN': pin,
      [globalsInPlacePath]: { ...f.read(globalsInPlacePath), destination },
      [`globals/live/${destination}.json`]: { ...store, destination },
      'tooltips/142.json': doc,
      'live/tooltips/142.json': doc,
    });
    const previous = f.git.head(L)!;
    const input = live(f);
    const native = exportLegacy([doc], 0, f.options.facts, {}, { testNativeBaseEnhanced: true });
    const engineOid = f.git.writeBlob('export const engine = true;');
    const pinOid = f.git.writeBlob('a'.repeat(40));
    const next = f.git.commit(previous, {
      ...f.git.tree(previous),
      'liveDescriptions.json': f.git.writeBlob(
        encode({ ...input, perks: { ...input.perks, ...native } }),
      ),
      [exportEnginePath]:
        target === 'mismatched engine' ? f.git.writeBlob('other engine') : engineOid,
      [exportEnginePinPath]:
        target === 'mismatched engine PIN' ? f.git.writeBlob('b'.repeat(40)) : pinOid,
      ...(target !== 'no engine record' && {
        [exportEngineCapabilitiesPath]: f.git.writeBlob(
          encode({ version: 1, nativeBaseEnhanced: true, engineOid, pinOid }),
        ),
      }),
    });
    f.options.repo = 'Database-Clarity/Live-Clarity-Database';
    f.options.liveBranch = destination;
    f.git.refs.set(`refs/heads/${destination}`, next);
    const review = pending(f).find(({ id }) => id === f.entry.id)!;
    if (target === 'verified TEST') {
      expect(review.refusal).toBeUndefined();
      expect(review.affected).toEqual([141]);
    } else {
      expect(review.refusal).toBe(baseEnhancedPublishMessage);
      expect(review.affected).toEqual([]);
    }
  });

  it('drains ordinary work while sustained saves race the optional translation summary', async () => {
    const f = await inPlaceFixture();
    const pin = f.read('.publisher/PIN');
    pin.capabilities.push(translationPublishCapability);
    f.change({ '.publisher/PIN': pin });
    await f.pub.publishBundle();
    await f.request([142]);
    let saves = 0;
    const bundle = f.pub.bundle.bind(f.pub);
    const churn = vi.spyOn(f.pub, 'bundle').mockImplementation((scoped) => {
      if (scoped) {
        expect(f.read(paths(A).log).result.status).toBe('done');
        f.change({ 'tooltips/140.json': tooltip(140, `Unrelated save ${++saves}`) });
      }
      return bundle(scoped);
    });
    await f.pub.run(false);
    churn.mockRestore();
    expect(saves).toBeGreaterThan(0);
    expect(f.read(paths(A).log).result).toMatchObject({ status: 'done' });
    const readBundle = () =>
      f.pub.read<{ sourceCommit: string; translationPublish?: unknown }>(
        f.git.tree(f.pub.head('editor-data-bundle')),
        'bundle.json',
      )!;
    const dataHead = f.git.head(D);
    expect(readBundle()).toMatchObject({ sourceCommit: dataHead });
    expect(readBundle().translationPublish).toBeUndefined();
    await f.pub.publishBundle();
    expect(readBundle()).toMatchObject({
      sourceCommit: dataHead,
      translationPublish: { liveCommit: f.git.head(L) },
    });
    expect(f.git.head(D)).toBe(dataHead);
  });
  it('terminates an isolated translation check that never returns', async () => {
    const f = await inPlaceFixture();
    const root = mkdtempSync(resolve(tmpdir(), 'publisher-translation-check-'));
    try {
      const path = resolve(root, 'cache.git');
      execFileSync('git', ['init', '--bare', path]);
      execFileSync('git', ['--git-dir', path, 'config', 'publisher.simulator', 'true']);
      const runtime = resolve(root, 'stuck.mjs');
      const started = resolve(root, 'started');
      writeFileSync(
        runtime,
        "import { appendFileSync } from 'node:fs';\n" +
          `process.on('message', () => { appendFileSync(${JSON.stringify(started)}, 'started\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); });\n`,
      );
      const git = new LocalRepository(path);
      const work = createTranslationWork(runtime, 750, 750);
      const source = 'a'.repeat(40);
      const live = 'b'.repeat(40);
      const payload: TranslationPublishPayload = {
        kind: 'push',
        scope: 'translations',
        opId: A,
        rows: [
          {
            kind: 'tooltip',
            hash: 142,
            lang: 'de',
            english: '',
            before: '',
            expected: '',
            effects: '',
          },
        ],
        repo: f.options.repo,
        dataBranch: f.options.dataBranch,
        liveBranch: f.options.liveBranch,
        requester: { id: 2, login: 'translator' },
        createdAt: new Date(now).toISOString(),
        intentDigest: '',
      };
      await expect(work.preview(git, f.options, source, live)).resolves.toBeUndefined();
      await expect(work.plan(git, f.options, source, live, payload)).rejects.toMatchObject({
        rows: [
          {
            kind: 'tooltip',
            hash: 142,
            lang: 'de',
            status: 'rejected',
            reason: 'translation-check-limit',
          },
        ],
      });
      expect(readFileSync(started, 'utf8')).toBe('started\nstarted\n');
      expect(git.git(['for-each-ref'])).toBe('');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('refuses expensive scoped renders and still publishes the following ordinary request', async () => {
    const f = await inPlaceFixture();
    const raw = (hash: number, de: string): Tooltip => ({
      ...tooltip(hash, 'Published English'),
      text: { en: cell('Published English'), de: cell(de) },
    });
    const imports = (hash: number) => `import main from ${hash}\n`.repeat(60);
    const measuredShapes = [' ', '${', '${1+', 'title A (\n', '#a', '#a[', '<\n', '<a \n'];
    const drafts = [
      raw(201, '<'.repeat(64_000)),
      raw(202, imports(203)),
      ...measuredShapes.map((token, index) =>
        raw(index + 205, `x${token.repeat(Math.floor(16_000 / token.length))}x`),
      ),
      raw(213, imports(214)),
    ];
    const sources = [
      ...drafts.map(({ hash }) => raw(hash, 'Vorher')),
      raw(203, imports(204)),
      raw(204, 'x'.repeat(2_000)),
      // Short inputs also need the guard once their imports have been expanded.
      raw(214, `x${' '.repeat(400)}x`),
    ];
    const pin = f.read('.publisher/PIN');
    pin.capabilities.push(translationPublishCapability);
    const changes: Record<string, unknown> = { '.publisher/PIN': pin };
    const markers: Record<number, string> = {};
    for (const source of sources) {
      const { hash } = source;
      f.options.facts[hash] = { name: String(hash), type: 'Weapon Perk' };
      markers[hash] = await inactivePublishableHash(source, {});
      changes[`live/tooltips/${hash}.json`] = source;
      changes[`tooltips/${hash}.json`] = drafts.find((draft) => draft.hash === hash) ?? source;
    }
    f.change({ ...changes, 'live/pushed.json': markers });
    const parent = f.git.head(L)!;
    const input = live(f);
    Object.assign(input.perks, exportLegacy(sources, 0, f.options.facts));
    f.git.cas(
      L,
      parent,
      f.git.commit(parent, {
        ...f.git.tree(parent),
        'liveDescriptions.json': f.git.writeBlob(encode(input)),
      }),
    );
    const reason = 'This text is too large to check here. Ask an editor to publish it.';
    const preview = await bundleTranslations(
      f.pub,
      f.current(),
      f.git.head(L)!,
      Object.fromEntries(drafts.map((draft) => [draft.hash, draft])),
    );
    expect(preview.lanes.de).toMatchObject(
      drafts.map(({ hash }) => ({ hash, status: 'refused', reason })),
    );
    const rows = await Promise.all(
      drafts.map(async (draft, index) => ({
        kind: 'tooltip' as const,
        hash: draft.hash,
        lang: 'de' as const,
        english: await translationEnglishDigest(sources[index].text.en!),
        before: await translationBeforeDigest(sources[index].text.de),
        expected: await translationExpectedDigest(draft.text.de),
        effects: 'a'.repeat(64),
      })),
    );
    const payload: TranslationPublishPayload = {
      kind: 'push',
      scope: 'translations',
      opId: A,
      rows,
      repo: f.options.repo,
      dataBranch: f.options.dataBranch,
      liveBranch: f.options.liveBranch,
      requester: { id: 2, login: 'translator' },
      createdAt: new Date(now).toISOString(),
      intentDigest: '',
    };
    payload.intentDigest = await translationPublishIntentDigest(payload);
    const bytes = stableStringify(payload);
    f.change({ [paths(A).request]: { payload: bytes, sig: f.sign(bytes) } });
    const ordinary = '01K95H00000000000000000002';
    await f.request([142], ordinary);
    await f.pub.run(false);
    expect(f.read(paths(A).log).result).toMatchObject({
      status: 'rejected',
      rows: drafts.map(({ hash }) => ({
        hash,
        status: 'rejected',
        reason: 'translation-check-limit',
        message: reason,
      })),
    });
    expect(f.read(paths(ordinary).log).result.status).toBe('done');
    for (const { hash } of drafts) expect(live(f).perks[hash]).toEqual(input.perks[hash]);
  });
  const scopedPartQueueCases = [
    'timeout',
    'ready',
    'one save',
    'replacement before timeout',
    'replacement after a valid plan',
    'replacement during a rebuild',
  ] as const;
  it.each(scopedPartQueueCases)(
    'drains ordinary work behind a scoped part with %s',
    async (kind) => {
      const f = await inPlaceFixture();
      const published = f
        .read('globals/live/converter-v2-test.json')
        .store.entries.find(({ id }: { id: string }) => id === f.entry.id);
      const pin = f.read('.publisher/PIN');
      pin.capabilities.push(translationPublishCapability);
      const draft = {
        ...published,
        definitions: { ...published.definitions, de: { ...published.definitions.de, body: '35' } },
      };
      f.change({ '.publisher/PIN': pin, [f.entryPath]: draft });
      const preview = await bundleTranslations(f.pub, f.current(), f.git.head(L)!, {});
      const row = preview.lanes.de?.find((item) => item.kind === 'global' && item.id === draft.id);
      if (row?.kind !== 'global' || row.status !== 'ready') throw new Error('Missing review');
      const { id, lang, expected, english, before, effects, affected } = row;
      const payload: TranslationPublishPayload = {
        kind: 'push',
        scope: 'translations',
        opId: A,
        rows: [{ kind: 'global', id, lang, expected, english, before, effects, affected }],
        repo: f.options.repo,
        dataBranch: f.options.dataBranch,
        liveBranch: f.options.liveBranch,
        requester: { id: 2, login: 'translator' },
        createdAt: new Date(now).toISOString(),
        intentDigest: '',
      };
      payload.intentDigest = await translationPublishIntentDigest(payload);
      const bytes = stableStringify(payload);
      const signed = { payload: bytes, sig: f.sign(bytes) };
      const replacement = {
        ...payload,
        rows: payload.rows.map((item) => ({ ...item, expected: 'f'.repeat(64) })),
      };
      replacement.intentDigest = await translationPublishIntentDigest(replacement);
      const replacementBytes = stableStringify(replacement);
      const replacementSigned = { payload: replacementBytes, sig: f.sign(replacementBytes) };
      f.change({ [paths(A).request]: signed });
      const ordinary = '01K95H00000000000000000002';
      await f.request([142], ordinary);
      const beforeLive = live(f);
      const replacesRequest = kind.startsWith('replacement');
      const replaceOnPlan = kind === 'replacement during a rebuild' ? 2 : 1;
      let plans = 0;
      const publisher = new Publisher(f.git, f.options, {
        preview: async () => undefined,
        plan: async (_git, _options, source, parent, part) => {
          plans++;
          if (kind !== 'one save' || plans === 1)
            f.change({ 'tooltips/140.json': tooltip(140, `Unrelated save ${plans}`) });
          const replacing = replacesRequest && plans === replaceOnPlan;
          if (replacing) f.change({ [paths(A).request]: replacementSigned });
          if (kind === 'timeout' || (replacing && kind !== 'replacement after a valid plan'))
            throw translationCheckRefusal(part.rows);
          return planTranslations(f.pub, f.git.tree(source), parent, part);
        },
      });
      await publisher.run(false);
      expect(f.read(paths(ordinary).log).result.status).toBe('done');
      if (kind === 'one save') {
        expect(plans).toBe(3); // One superseded proposal, one rebuild, and one independent proof.
        expect(f.read(paths(A).log).result.status).toBe('done');
        expect(live(f).perks[141]).not.toEqual(beforeLive.perks[141]);
        return;
      }
      expect(plans).toBe(kind === 'ready' || kind === 'replacement during a rebuild' ? 2 : 1);
      expect(live(f).perks[141]).toEqual(beforeLive.perks[141]);
      if (replacesRequest) {
        expect(f.current()[paths(A).log]).toBeUndefined();
        expect(f.read(paths(A).request)).toEqual(replacementSigned);
        const next = '01K95H00000000000000000003';
        f.change({ 'tooltips/142.json': tooltip(142, 'Second ordinary edit') });
        await f.request([142], next);
        await publisher.run(false);
        expect(f.read(paths(A).log)).toMatchObject({
          request: replacementSigned,
          result: { status: 'rejected', rows: [{ id, reason: 'review-changed' }] },
        });
        expect(f.read(paths(next).log).result.status).toBe('done');
        expect(f.git.head(paths(A).candidate)).toBeUndefined();
        return;
      }
      expect(f.read(paths(A).log)).toMatchObject({
        request: signed,
        result: {
          status: 'rejected',
          rows: [{ id, reason: kind === 'timeout' ? 'translation-check-limit' : 'review-changed' }],
        },
      });
      expect(f.current()[paths(A).request]).toBeUndefined();
      expect(f.git.head(paths(A).candidate)).toBeUndefined();
      expect(f.read('tooltips/140.json').text.en.text).toBe(`Unrelated save ${plans}`);
    },
  );
  it('refuses a part whose combined edits affect an unreviewed reader', async () => {
    const f = await inPlaceFixture();
    const pin = f.read('.publisher/PIN');
    pin.capabilities.push(translationPublishCapability);
    const sources: Record<number, Tooltip> = {
      201: {
        ...tooltip(201, 'Left'),
        text: { en: cell('Left'), de: cell('export A (\nvar a = 0\n)\nLinks #a') },
      },
      202: {
        ...tooltip(202, 'Right'),
        text: { en: cell('Right'), de: cell('export B (\nvar b = 0\n)\nRechts #b') },
      },
      203: {
        ...tooltip(203, 'Result'),
        text: {
          en: cell('Result'),
          de: cell('import A from 201\nimport B from 202\nErgebnis ${#a*#b}'),
        },
      },
    };
    const current = structuredClone(sources);
    current[201].text.de!.text = current[201].text.de!.text.replace(' = 0', ' = 2');
    current[202].text.de!.text = current[202].text.de!.text.replace(' = 0', ' = 3');
    const changes: Record<string, unknown> = { '.publisher/PIN': pin };
    const markers: Record<string, string> = {};
    for (const { hash } of Object.values(sources)) {
      changes[`live/tooltips/${hash}.json`] = sources[hash];
      changes[`tooltips/${hash}.json`] = current[hash];
      markers[hash] = await inactivePublishableHash(sources[hash], {});
      f.options.facts[hash] = { name: String(hash), type: 'Weapon Perk' };
    }
    changes['live/pushed.json'] = markers;
    f.change(changes);
    const parent = f.git.head(L)!;
    const old = f.pub.read<LegacyInput>(f.git.tree(parent), 'liveDescriptions.json')!;
    Object.assign(old.perks, exportLegacy(Object.values(sources), 0, f.options.facts));
    f.git.cas(
      L,
      parent,
      f.git.commit(parent, {
        ...f.git.tree(parent),
        'liveDescriptions.json': f.git.writeBlob(encode(old)),
      }),
    );
    const preview = await bundleTranslations(f.pub, f.current(), f.git.head(L)!, current);
    const ready = (preview.lanes.de ?? []).filter(
      (row) => row.status === 'ready' && row.kind === 'tooltip',
    );
    expect(ready.map((row) => row.affectedHashes)).toEqual([[], []]);
    const rows: TranslationPublishRow[] = ready.map(
      ({ kind, hash, lang, expected, english, before, effects }) => ({
        kind,
        hash,
        lang,
        expected,
        english,
        before,
        effects,
      }),
    );
    const payload: TranslationPublishPayload = {
      kind: 'push',
      scope: 'translations',
      opId: A,
      rows,
      repo: f.options.repo,
      dataBranch: f.options.dataBranch,
      liveBranch: f.options.liveBranch,
      requester: { id: 2, login: 'translator' },
      createdAt: new Date(now).toISOString(),
      intentDigest: '',
    };
    payload.intentDigest = await translationPublishIntentDigest(payload);
    const bytes = stableStringify(payload);
    f.change({ [paths(A).request]: { payload: bytes, sig: f.sign(bytes) } });
    await f.pub.operation(A);
    const after = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
    const rendered = (input: LegacyInput) => {
      const database = expandAliases(input.perks);
      return descriptionConverter({
        database,
        language: 'de',
        editorType: 'main',
        hash: 203,
        descriptionString: database[203].editor.de!.main,
      });
    };
    const log = f.read(paths(A).log);
    expect(log.result).toMatchObject({ status: 'rejected', rows: [{ hash: 201 }, { hash: 202 }] });
    expect(rendered(after)).toEqual(rendered(old));
  });
  it('reviews a historical alias marker and folds rows with only translation changes', async () => {
    const f = await inPlaceFixture();
    const hash = 141;
    const previous = f.read(`live/tooltips/${hash}.json`) as Tooltip;
    f.options.aliases = { 999: { to: hash, kind: 'frame' } };
    const parent = f.git.head(L)!;
    const input = live(f);
    input.perks[999] = { hash: 999, aliasOf: hash, aliasKind: 'frame' };
    const candidate = f.git.commit(parent, {
      ...f.git.tree(parent),
      'liveDescriptions.json': f.git.writeBlob(encode(input)),
    });
    f.git.cas(L, parent, candidate);
    const marker = await inactivePublishableHash(previous, {});
    expect(await inactivePublishableHash(previous, f.options.aliases)).not.toBe(marker);
    const saved = {
      ...previous,
      text: { ...previous.text, de: cell('Neue Übersetzung') },
      legacy: { ...previous.legacy, lastUpload: 100, uploadedBy: 'editor' },
    };
    f.change({ 'live/pushed.json': { [hash]: marker }, [`tooltips/${hash}.json`]: saved });
    const preview = await bundleTranslations(f.pub, f.current(), candidate, { [hash]: saved });
    expect(preview.lanes.de).toContainEqual(expect.objectContaining({ hash, status: 'ready' }));
    expect(preview.only.tooltips).toEqual([hash]);
    f.options.aliases = {};
    const pendingAlias = await bundleTranslations(f.pub, f.current(), candidate, { [hash]: saved });
    expect(pendingAlias.only.tooltips).toEqual([]);
    f.change({ 'live/pushed.json': {} });
    const unverified = await bundleTranslations(f.pub, f.current(), candidate, { [hash]: saved });
    expect(unverified.lanes.de).toContainEqual(
      expect.objectContaining({
        hash,
        status: 'waiting',
        reason: expect.stringContaining('could not be verified'),
      }),
    );
  });
  it('binds alias copies and their LIVE facts to the scoped global preview', async () => {
    const f = await inPlaceFixture();
    const source = f
      .read('globals/live/converter-v2-test.json')
      .store.entries.find((entry: { id: string }) => entry.id === f.entry.id);
    const migratedLive = f.git.head(L)!;
    const migratedTree = f.git.tree(migratedLive);
    const previouslyLive = live(f);
    previouslyLive.perks[999] = { hash: 999, aliasOf: 141, aliasKind: 'frame' };
    const row = previouslyLive.perks[141];
    if (!('editor' in row) || !row.editor.de) throw new Error('Missing German fixture');
    row.editor.de.secondary = 'Historisch 80';
    const after = f.git.commit(migratedLive, {
      ...migratedTree,
      'liveDescriptions.json': f.git.writeBlob(encode(previouslyLive)),
    });
    f.git.cas(L, migratedLive, after);

    const pin = f.read('.publisher/PIN');
    pin.capabilities.push(translationPublishCapability);
    const selected = {
      ...source,
      definitions: { ...source.definitions, de: { ...source.definitions.de, body: '35' } },
    };
    f.change({ '.publisher/PIN': pin, [f.entryPath]: selected });
    const bundle = await bundleTranslations(f.pub, f.current(), after, {});
    const preview = bundle.lanes.de?.find((row) => row.kind === 'global' && row.id === f.entry.id);
    expect(preview).toMatchObject({ status: 'ready', affectedHashes: [141, 999] });
  });
  it('rebuilds an ordinary request after a scoped RECORD lands at its fence', async () => {
    const f = await inPlaceFixture();
    const source = f
      .read('globals/live/converter-v2-test.json')
      .store.entries.find((entry: { id: string }) => entry.id === f.entry.id);
    const pin = f.read('.publisher/PIN');
    pin.capabilities.push(translationPublishCapability);
    const desired = {
      ...source,
      definitions: { ...source.definitions, de: { ...source.definitions.de, body: '35' } },
    };
    f.change({ '.publisher/PIN': pin, [f.entryPath]: desired });
    const preview = await bundleTranslations(f.pub, f.current(), f.git.head(L)!, {});
    const row = preview.lanes.de?.find((row) => row.kind === 'global' && row.id === f.entry.id);
    if (!row || row.status !== 'ready' || row.kind !== 'global')
      throw new Error(JSON.stringify(row));
    const { kind, id, lang, expected, english, before, effects, affected } = row;
    const payload: TranslationPublishPayload = {
      kind: 'push',
      scope: 'translations',
      opId: A,
      rows: [{ kind, id, lang, expected, english, before, effects, affected }],
      repo: f.options.repo,
      dataBranch: f.options.dataBranch,
      liveBranch: f.options.liveBranch,
      requester: { id: 2, login: 'translator' },
      createdAt: new Date(now).toISOString(),
      intentDigest: '',
    };
    payload.intentDigest = await translationPublishIntentDigest(payload);
    const bytes = stableStringify(payload);
    f.change({ [paths(A).request]: { payload: bytes, sig: f.sign(bytes) } });
    const ordinary = A.slice(0, -1) + '2';
    await f.request([141], ordinary);
    const earlierData = f.git.head(D)!;
    const earlierLive = f.git.head(L)!;
    await f.pub.operation(A);
    expect(f.read(paths(A).log).result.status).toBe('done');
    const advancedData = f.git.head(D)!;
    const advancedLive = f.git.head(L)!;
    f.git.refs.set(D, earlierData);
    f.git.refs.set(L, earlierLive);
    f.git.beforeAtomic = () => {
      f.git.refs.set(D, advancedData);
      f.git.refs.set(L, advancedLive);
    };
    await f.pub.operation(ordinary);
    expect(f.read(paths(ordinary).log).result.status).toBe('done');
  });
  it('refuses a global change used by a historical German secondary', async () => {
    const f = await inPlaceFixture('', false, 'Historisch #Beta', 'de');
    const source = f
      .read('globals/live/converter-v2-test.json')
      .store.entries.find((entry: { id: string }) => entry.id === f.entry.id);
    const pin = f.read('.publisher/PIN');
    pin.capabilities.push(translationPublishCapability);
    const selected = {
      ...source,
      definitions: { ...source.definitions, de: { ...source.definitions.de, body: '35' } },
    };
    f.change({ '.publisher/PIN': pin, [f.entryPath]: selected });
    const bundle = await bundleTranslations(f.pub, f.current(), f.git.head(L)!, {});
    const preview = bundle.lanes.de?.find((row) => row.kind === 'global' && row.id === f.entry.id);
    expect(preview).toMatchObject({
      status: 'refused',
      reason: expect.stringContaining('older text still uses Beta'),
    });
  });
  it('refills only the reviewed global language, then withdraws it with the same scope', async () => {
    const f = await inPlaceFixture();
    const { id } = f.entry;
    const catalogPath = 'globals/live/converter-v2-test.json';
    const source = f
      .read(catalogPath)
      .store.entries.find((entry: { id: string }) => entry.id === id);
    const pin = f.read('.publisher/PIN');
    pin.capabilities.push(translationPublishCapability);
    f.change({ '.publisher/PIN': pin });
    const initialData = f.git.head(D);
    await f.pub.publishBundle(false);
    expect(f.git.head(D)).toBe(initialData);
    expect(f.current()[translationRootsPath]).toBeUndefined();
    await f.pub.publishBundle();
    expect(f.current()[translationRootsPath]).toBeDefined();
    const publish = async (opId: string, entry: typeof f.entry, revokedAtFence = false) => {
      f.change({ [f.entryPath]: entry, '.publisher/PIN': pin });
      const preview = await bundleTranslations(f.pub, f.current(), f.git.head(L)!, {});
      const review = preview.lanes.de?.find((row) => row.kind === 'global' && row.id === id);
      expect(review).toMatchObject({ status: 'ready', affectedHashes: [141] });
      if (!review || review.status !== 'ready' || review.kind !== 'global')
        throw new Error('Expected a reviewable German global');
      const { expected, english, before, effects, affected } = review;
      const row: TranslationPublishRow = {
        kind: 'global',
        id,
        lang: 'de',
        expected,
        english,
        before,
        effects,
        affected,
      };
      const payload: TranslationPublishPayload = {
        kind: 'push',
        opId,
        scope: 'translations',
        rows: [row],
        repo: f.options.repo,
        dataBranch: f.options.dataBranch,
        liveBranch: f.options.liveBranch,
        requester: { id: 2, login: 'translator' },
        createdAt: new Date(now).toISOString(),
        intentDigest: '',
      };
      payload.intentDigest = await translationPublishIntentDigest(payload);
      const bytes = stableStringify(payload);
      f.change({ [paths(opId).request]: { payload: bytes, sig: f.sign(bytes) } });
      if (revokedAtFence)
        f.git.beforeAtomic = () =>
          f.change({
            'config/permissions.json': { users: { 1: { login: 'alice', role: 'maintainer' } } },
          });
      await f.pub.operation(opId);
      if (revokedAtFence)
        expect(f.read(paths(opId).log).result).toMatchObject({
          status: 'rejected',
          error: expect.stringContaining('revoked'),
        });
      else
        expect(f.read(paths(opId).log).result).toMatchObject({
          status: 'done',
          rows: [{ id, lang: 'de', status: 'published' }],
        });
      return review;
    };
    const initial = live(f);
    const { provenance, ...definition } = source.definitions.en;
    expect(provenance.lang).toBe('en');
    const selected = {
      ...source,
      definitions: { ...source.definitions, de: { ...definition, body: '35' } },
    };
    let kicks = 0;
    const queueMovement = () => {
      f.change({ [`publish/kicks/${A}-${++kicks}.json`]: {} });
      if (kicks < 3) f.git.beforeAtomic = queueMovement;
    };
    f.git.beforeAtomic = queueMovement;
    await publish(A, selected);
    expect(kicks).toBe(3);
    const landed = f.git.head(L)!;
    const receipt = f.pub.receipt(landed, A)!;
    const frozen = receipt.sourceCommit;
    const wrongParent = f.git.commit(receipt.liveParent, {
      ...f.git.tree(receipt.liveParent),
      'unrelated.json': f.git.writeBlob(encode({ kept: true })),
    });
    const wrongCandidate = f.git.commit(wrongParent, f.git.tree(landed));
    await expect(f.pub.verifyTranslationReceipt(receipt, wrongCandidate)).rejects.toThrow(
      'Translation receipt does not match its candidate LIVE parent.',
    );
    const tainted = f.git.commit(receipt.liveParent, {
      ...f.git.tree(landed),
      'unreviewed.json': f.git.writeBlob(encode({ surprise: true })),
    });
    await expect(f.pub.verifyTranslationReceipt(receipt, tainted)).rejects.toThrow(
      'unexpected bytes at unreviewed.json',
    );
    const permissions = f.read('config/permissions.json');
    f.git.refs.set(D, frozen);
    f.change({
      'config/permissions.json': { users: { 1: { login: 'alice', role: 'maintainer' } } },
    });
    await f.pub.operation(A);
    expect(f.git.head(L)).toBe(landed);
    expect(f.read(paths(A).log).result).toMatchObject({ status: 'done' });
    f.change({ 'config/permissions.json': permissions });
    const filled = live(f);
    expect(filled.perks[141]).toMatchObject({
      ...initial.perks[141],
      editor: { en: { main: '20' }, de: { main: '35' } },
    });
    for (const [hash, perk] of Object.entries(initial.perks))
      if (hash !== '141') expect(filled.perks[hash]).toEqual(perk);
    expect(
      f.read(catalogPath).store.entries.find((entry: { id: string }) => entry.id === id),
    ).toEqual(selected);
    const removed = { ...source, definitions: { en: source.definitions.en } };
    const withdrawal = await publish(A.slice(0, -1) + '2', removed);
    expect(withdrawal).toMatchObject({ removed: true, englishFallback: true });
    expect(live(f).perks[141]).toMatchObject({
      editor: { en: { main: '20' }, de: { main: '20', englishFallback: true } },
    });
    const staleId = A.slice(0, -1) + '4';
    const stale: TranslationPublishPayload = JSON.parse(f.read(paths(A).log).request.payload);
    stale.opId = staleId;
    stale.intentDigest = await translationPublishIntentDigest(stale);
    const staleBytes = stableStringify(stale);
    const movedEnglish = {
      ...selected,
      definitions: {
        ...selected.definitions,
        en: { ...source.definitions.en, updatedAt: '2026-11-01T00:00:00Z' },
      },
    };
    f.change({
      [f.entryPath]: movedEnglish,
      [paths(staleId).request]: { payload: staleBytes, sig: f.sign(staleBytes) },
    });
    const record = f.pub.record.bind(f.pub);
    const kick = `publish/kicks/${staleId}-1.json`;
    vi.spyOn(f.pub, 'record').mockImplementationOnce(async (...args) => {
      f.change({ [kick]: {} });
      return record(...args);
    });
    await f.pub.operation(staleId);
    expect(f.current()[kick]).toBeDefined();
    expect(f.read(paths(staleId).log).result).toMatchObject({
      status: 'rejected',
      rows: [{ id, lang: 'de', reason: 'english-pending' }],
    });
    const beforeRevoked = f.git.head(L);
    await publish(A.slice(0, -1) + '3', selected, true);
    expect(f.git.head(L)).toBe(beforeRevoked);
  });
  const formatV2Text = (
    input: LegacyInput,
    hash: number,
    language: 'en' | 'de',
    languageFiles: 'combined' | 'perLanguage' = 'combined',
  ) => {
    const file = newStyleFile('reader', 'structured', {
      categories: ['Weapon Perk'],
      sandboxPerks: [],
      languages: [language],
      keys: ['name'],
      languageFiles,
      bungieIdentical: true,
    });
    const output = compile(input, file, {
      catalog: {
        items: { [hash]: { categoryId: 'Weapon Perk' } },
        categories: [{ id: 'Weapon Perk' }],
      },
    });
    return Buffer.from(output.bytes).toString('utf8');
  };

  it('refills published text only, preserves upload stamps and markers, and restores a translation', async () => {
    const f = await inPlaceFixture();
    const draft = f.read('tooltips/141.json') as Tooltip;
    draft.text.en!.text = 'Unpublished draft #Beta';
    f.change({ 'tooltips/141.json': draft });
    const before = live(f);
    const pushed = f.read('live/pushed.json');
    const published = f.read('live/tooltips/141.json');
    const row = pending(f).find(({ name }) => name === 'Beta')!;
    expect(row.affected).toEqual([141]);
    expect(row.languages.de).toEqual({
      before: '80',
      after: '80',
      beforeAvailable: true,
      afterAvailable: false,
    });
    await f.request([], A, selection(row));
    await f.pub.run(false);
    const result = f.read(paths(A).log).result;
    expect(result).toMatchObject({ status: 'done', globals: [f.entry.id] });
    expect(live(f).perks[141]).toMatchObject({
      ...before.perks[141],
      editor: {
        en: { main: '200', secondary: '200' },
        de: { main: '200', secondary: '200', englishFallback: true },
      },
    });
    expect(live(f).perks[140]).toEqual(before.perks[140]);
    expect(f.read('live/tooltips/141.json')).toEqual(published);
    expect(f.read('live/pushed.json')).toEqual(pushed);
    expect(f.pub.receipt(f.pub.head(f.options.liveBranch), A)).toMatchObject({
      entries: [],
      changed: [],
      inPlace: { globals: [f.entry.id], refills: [141] },
    });
    f.entry.definitions.de!.sourceUpdatedAt = f.entry.definitions.en!.updatedAt;
    f.change({ [f.entryPath]: f.entry });
    const restored = A.replace(/1$/, '2');
    const restoration = pending(f).find(({ name }) => name === 'Beta')!;
    expect(restoration.languages.de).toEqual({
      before: '80',
      after: '80',
      beforeAvailable: false,
      afterAvailable: true,
    });
    await f.request([], restored, selection(restoration));
    await f.pub.run(false);
    const localized = live(f).perks[141];
    expect('editor' in localized && localized.editor.de).toEqual({ main: '80', secondary: '80' });
  });

  it('removes a cleared tooltip that a shared text in the same part would refill', async () => {
    const f = await inPlaceFixture();
    const published = f.read('live/tooltips/141.json') as Tooltip;
    const marker = await publishableHash(published);
    const cleared = {
      ...published,
      text: { ...published.text, en: { ...published.text.en!, text: '' } },
    };
    f.change({ 'live/pushed.json': { 141: marker }, 'tooltips/141.json': cleared });
    const before = live(f);
    const row = pending(f).find(({ name }) => name === 'Beta')!;
    expect(row.affected).toEqual([141]);
    await f.request([141], A, selection(row), { 141: await clearedReviewHash(cleared, marker) });
    await f.pub.run(false);
    expect(f.read(paths(A).log).result).toMatchObject({ status: 'done', globals: [f.entry.id] });
    const perks = Object.fromEntries(
      Object.entries(before.perks).filter(([hash]) => hash !== '141'),
    );
    expect(live(f).perks).toEqual(perks);
    expect(f.read('live/pushed.json')).toEqual({ 141: await inactiveRemovalHash(141) });
    expect(f.read('live/tooltips/141.json')).toEqual(cleared);
  });

  it.each([false, true])(
    'removes a cleared tooltip while a rename of its shared text waits (same part=%s)',
    async (together) => {
      const f = await inPlaceFixture();
      const published = f.read('live/tooltips/141.json') as Tooltip;
      const cleared = {
        ...published,
        text: { ...published.text, en: { ...published.text.en!, text: '' } },
      };
      f.change({
        'live/pushed.json': { 141: await publishableHash(published) },
        'tooltips/141.json': cleared,
        [f.entryPath]: { ...f.entry, name: 'Renamed' },
      });
      const before = live(f);
      const row = pending(f).find(({ name }) => name === 'Renamed')!;
      // As Review computes it, from the bundle.
      const bundle = f.pub.read<{
        pushed: Record<string, string>;
        tooltips: Record<string, Tooltip>;
      }>(f.git.tree(f.pub.head('editor-data-bundle')), 'bundle.json')!;
      const reviewed = await clearedReviewHash(bundle.tooltips[141]!, bundle.pushed[141]);
      await f.request([141], A, together ? selection(row) : undefined, { 141: reviewed });
      await f.pub.run(false);
      expect(f.read(paths(A).log).result).toMatchObject({ status: 'done' });
      expect(live(f).perks[141]).toBeUndefined();
      expect(live(f).perks[140]).toEqual(before.perks[140]);
      expect(f.read('live/pushed.json')).toEqual({ 141: await inactiveRemovalHash(141) });
    },
  );

  it('uses published bodies for ordinary requests and requires approvals for new names', async () => {
    const f = await inPlaceFixture();
    const doc = f.read('tooltips/141.json') as Tooltip;
    doc.text.en!.text = 'Approved #Beta';
    f.change({ 'tooltips/141.json': doc });
    await f.request([141]);
    await f.pub.run(false);
    expect(live(f).perks[141]).toMatchObject({ editor: { en: { main: 'Approved 20' } } });

    const extra = { ...structuredClone(f.entry), id: 'g_newfixture000', name: 'Extra' };
    doc.text.en!.text = 'Approved #Extra';
    f.change({ 'tooltips/141.json': doc, [`globals/entries/${extra.id}.json`]: extra });
    const refused = A.replace(/1$/, '2');
    await f.request([141], refused);
    await f.pub.run(false);
    expect(f.read(paths(refused).log).result.error).toContain(
      'Publish the shared change for Extra first',
    );
    const approved = A.replace(/1$/, '3');
    await f.request([141], approved, selection(pending(f).find(({ id }) => id === extra.id)!));
    await f.pub.run(false);
    expect(live(f).perks[141]).toMatchObject({ editor: { en: { main: 'Approved 200' } } });
  });

  it('falls back to the whole English tooltip when a shared note uses a stale variable', async () => {
    const f = await inPlaceFixture('title Help (\nValue #Beta\n)');
    const store = structuredClone(f.published);
    const note = store.entries.find(({ name }) => name === 'Help')!;
    note.definitions.de = {
      body: 'Wert #Beta',
      revision: note.revision,
      updatedAt: '2026-01-01T00:00:00Z',
      updatedBy: 'alice',
    };
    store.aggregates = reconcileGlobalStore(store.aggregates, store.entries).aggregates;
    const doc = f.read('tooltips/141.json') as Tooltip;
    doc.text.en!.text = 'English 6.5 <title Details [Help] />';
    doc.text.de!.text = 'Deutsch 6,5 <title Details [Help] />';
    f.change({
      'tooltips/141.json': doc,
      'globals/live/converter-v2-test.json': {
        version: 1,
        destination: f.options.liveBranch,
        store,
      },
      [`globals/entries/${note.id}.json`]: note,
    });
    await f.request([141]);
    await f.pub.run(false);
    const op = A.replace(/1$/, '2');
    await f.request([], op, selection(pending(f).find(({ name }) => name === 'Beta')!));
    await f.pub.run(false);
    expect(f.read(paths(op).log).result.status).toBe('done');
    const row = live(f).perks[141];
    expect('editor' in row && row.editor.de?.englishFallback).toBe(true);
    expect('editor' in row && row.editor.de?.main).toContain('English 6.5');
  });

  it('uses English for a missing named shared export and keeps the saved translation', async () => {
    const f = await inPlaceFixture('', true);
    const doc = f.read('tooltips/141.json') as Tooltip;
    doc.text.en!.text = 'English 6.5\nimport Barrier from global';
    doc.text.de!.text = 'Deutsch 6,5\nimport Barrier from global';
    f.change({ 'tooltips/141.json': doc });
    await f.request([141]);
    await f.pub.run(false);
    const row = live(f).perks[141];
    expect('editor' in row && row.editor.de).toMatchObject({
      englishFallback: true,
      main: 'English 6.5\nOld',
    });
    expect(f.read('tooltips/141.json')).toEqual(doc);
  });

  it('keeps a pure rename neutral in LIVE and in authored pending state', async () => {
    const f = await inPlaceFixture();
    const prior = f.read('live/tooltips/141.json') as Tooltip;
    const doc = structuredClone(prior);
    const entry = structuredClone(f.published.entries.find(({ id }) => id === f.entry.id)!);
    for (const lang of ['Tempo', 'Magnitude']) {
      const from = entry.name;
      entry.name = lang;
      for (const cell of Object.values(doc.text))
        cell.text = cell.text.replace(`#${from}`, `#${lang}`);
      f.change({ [f.entryPath]: entry, 'tooltips/141.json': doc });
    }
    const mark = await inactivePublishableHash(prior, {});
    const expected = await inactivePublishableHash(doc, {});
    const saved = structuredClone(doc);
    saved.text.en!.updatedBy = 'an unrelated save stamp';
    f.change({ 'live/pushed.json': { 141: mark }, 'tooltips/141.json': saved });
    const row = pending(f).find(({ id }) => id === entry.id)!;
    const bundle = f.pub.read<{ pushed: Record<number, string> }>(
      f.git.tree(f.pub.head('editor-data-bundle')),
      'bundle.json',
    )!;
    expect(bundle.pushed[141]).toBe(expected);
    expect(f.read('live/pushed.json')[141]).toBe(mark);
    const before = live(f);
    await f.request([141], A, selection(row));
    await f.pub.run(false);
    expect(f.read(paths(A).log).result).toMatchObject({ status: 'unchanged', globals: [entry.id] });
    expect(live(f)).toEqual(before);
    expect(f.pub.receipt(f.pub.head(f.options.liveBranch), A)?.changed).toEqual([]);
    expect(f.read('live/tooltips/141.json')).toEqual(doc);
    expect(f.read('live/pushed.json')[141]).toBe(expected);

    const reused = { ...structuredClone(f.entry), id: 'g_reusedfixture0', name: 'Beta' };
    f.change({ [`globals/entries/${reused.id}.json`]: reused });
    const returned = pending(f).find(({ id }) => id === reused.id)!;
    const reuse = A.replace(/1$/, '2');
    await f.request([], reuse, selection(returned));
    await f.pub.run(false);
    expect(f.read(paths(reuse).log).result).toMatchObject({
      status: 'unchanged',
      globals: [reused.id],
    });
    expect(live(f)).toEqual(before);
  });

  it.each([
    ['Beta', 'Magnitude', 'Before #Magnitude'],
    ['Beta', 'Magnitude', 'var Magnitude = 10\nBefore #Beta'],
    ['Help', 'LocalNote', 'Before <title Details [LocalNote] />'],
    ['Help', 'LocalNote', 'title LocalNote (\nLocal content\n)\nBefore <title Details [Help] />'],
  ])(
    'refuses renaming %s to %s when its new name is already used in published text: %s',
    async (from, to, source) => {
      const f = await inPlaceFixture('title Help (\nHelp content\n)');
      const document = tooltip(142, source);
      f.change({ 'tooltips/142.json': document });
      await f.request([142]);
      await f.pub.run(false);
      expect(f.read(paths(A).log).result.status).toBe('done');
      const before = f.pub.head(f.options.liveBranch);
      const snapshot = f.read('live/tooltips/142.json');
      const original = f.published.entries.find(({ name }) => name === from)!;
      f.change({ [`globals/entries/${original.id}.json`]: { ...original, name: to } });
      const row = pending(f).find(({ id }) => id === original.id)!;
      expect(row.refusal).toBe(
        `Tooltip 142 already uses or declares ${to}. Choose a different name.`,
      );
      const rename = A.replace(/1$/, '2');
      await f.request([], rename, selection(row));
      await f.pub.run(false);
      expect(f.read(paths(rename).log).result).toMatchObject({ status: 'rejected' });
      expect(f.pub.head(f.options.liveBranch)).toBe(before);
      expect(f.read('live/tooltips/142.json')).toEqual(snapshot);
    },
  );

  it('allows a shared note to return to the name still in its filled LIVE text', async () => {
    const f = await inPlaceFixture('title G_refill (\nHelp content\n)');
    const doc = tooltip(142, 'Before <title Details [G_refill] />');
    f.change({ 'tooltips/142.json': doc });
    await f.request([142]);
    await f.pub.run(false);
    expect(f.read(paths(A).log).result.status).toBe('done');
    const before = live(f);
    const original = f.published.entries.find(({ name }) => name === 'G_refill')!;
    const path = `globals/entries/${original.id}.json`;
    const history = (entry: typeof original) => ({
      name: entry.name,
      revision: entry.revision,
      at: new Date(now).toISOString(),
      by: 'alice',
    });
    const moved = {
      ...original,
      name: 'G_newrefill',
      nameHistory: [history(original)],
    };
    f.change({
      [path]: moved,
      'tooltips/142.json': tooltip(142, 'Before <title Details [G_newrefill] />'),
    });
    const first = A.replace(/1$/, '2');
    await f.request([], first, selection(pending(f).find(({ id }) => id === original.id)!));
    await f.pub.run(false);
    expect(f.read(paths(first).log).result.status).toBe('unchanged');
    expect(live(f)).toEqual(before);

    f.change({
      [path]: { ...original, nameHistory: [...moved.nameHistory, history(moved)] },
      'tooltips/142.json': doc,
    });
    const row = pending(f).find(({ id }) => id === original.id)!;
    expect(row).toMatchObject({ renameOnly: true });
    expect(row.refusal).toBeUndefined();
    const back = A.replace(/1$/, '3');
    await f.request([], back, selection(row));
    await f.pub.run(false);
    expect(f.read(paths(back).log).result.status).toBe('unchanged');
    expect(live(f)).toEqual(before);
    expect(f.read('live/tooltips/142.json')).toEqual(doc);
  });

  it.each([false, true])(
    'reports a refused pending note rename with tombstone present: %s',
    async (tombstone) => {
      const f = await inPlaceFixture('title G_refill (\nHelp content\n)');
      f.change({ 'tooltips/142.json': tooltip(142, 'Before <title Details [G_refills] />') });
      await f.request([142]);
      await f.pub.run(false);
      expect(f.read(paths(A).log).result.status).toBe('done');
      const before = f.pub.head(f.options.liveBranch);
      const original = f.published.entries.find(({ name }) => name === 'G_refill')!;
      f.change({
        ...(tombstone && {
          'globals/entries/g_00000000.json': {
            ...original,
            id: 'g_00000000',
            name: 'G_refills',
            definitions: {},
            tombstone: { at: new Date(now).toISOString(), by: 'alice' },
          },
        }),
        [`globals/entries/${original.id}.json`]: { ...original, name: 'G_refills' },
        'tooltips/142.json': tooltip(142, 'After <title Details [G_refills] />'),
      });
      const row = pending(f).find(({ id }) => id === original.id)!;
      expect(row.refusal).toBe(
        'Tooltip 142 already uses or declares G_refills. Choose a different name.',
      );
      const edit = A.replace(/1$/, '2');
      await f.request([142], edit);
      await f.pub.run(false);
      expect(f.read(paths(edit).log).result).toMatchObject({
        status: 'rejected',
        error: expect.stringContaining(row.refusal!),
      });
      expect(f.pub.head(f.options.liveBranch)).toBe(before);
    },
  );

  it('undoes a saved rename before the global goes live', async () => {
    const f = await inPlaceFixture('title G_refill (\nHelp content\n)');
    const original = f.published.entries.find(({ name }) => name === 'G_refill')!;
    const path = `globals/entries/${original.id}.json`;
    f.change({ [path]: original, 'tooltips/142.json': tooltip(142, '<title Help [G_refill] />') });
    const baseline = f.git.head(L);
    expect(await saveGlobal(f, original.id, named('G_refills'))).toBe('staged');
    expect(f.read(path)).toMatchObject({
      name: 'G_refills',
      nameHistory: [{ name: 'G_refill', by: 'alice' }],
    });
    expect(f.read('tooltips/142.json').text.en.text).toContain('[G_refills]');
    expect(f.read('tooltips/3.json').text.en.text).toContain('title G_refills (');

    expect(await saveGlobal(f, original.id, named(original.name))).toBe('staged');
    expect(f.read('tooltips/142.json').text.en.text).toContain('[G_refill]');
    expect(pending(f).find(({ id }) => id === original.id)).toBeUndefined();
    expect(f.git.head(L)).toBe(baseline);
  });

  it('drops a reversed rename, but publishes a rename and body edit without the tooltip draft', async () => {
    const f = await inPlaceFixture();
    const original = f.published.entries.find(({ id }) => id === f.entry.id)!;
    const prior = f.read('live/tooltips/141.json') as Tooltip;
    const renamed = structuredClone(prior);
    for (const cell of Object.values(renamed.text)) cell.text = '#Magnitude';
    const moved = { ...original, name: 'Magnitude' };
    f.change({ [f.entryPath]: moved, 'tooltips/141.json': renamed });
    expect(pending(f)).toContainEqual(
      expect.objectContaining({ id: original.id, name: 'Magnitude' }),
    );
    f.change({ [f.entryPath]: { ...original, revision: 'reverted' }, 'tooltips/141.json': prior });
    expect(pending(f).some(({ id }) => id === original.id)).toBe(false);

    const draft = structuredClone(renamed);
    draft.text.en!.text = 'An unpublished edit #Magnitude';
    const changed = { ...structuredClone(f.entry), name: 'Magnitude' };
    const marker = await inactivePublishableHash(prior, {});
    f.change({
      [f.entryPath]: changed,
      'tooltips/141.json': draft,
      'live/pushed.json': { 141: marker },
    });
    const row = pending(f).find(({ id }) => id === changed.id)!;
    await f.request([141]);
    await f.pub.run(false);
    expect(f.read(paths(A).log).result.error).toContain(
      'Publish the shared change for Magnitude first',
    );
    const approved = A.replace(/1$/, '2');
    await f.request([], approved, selection(row));
    await f.pub.run(false);
    expect(live(f).perks[141]).toMatchObject({ editor: { en: { main: '200' } } });
    expect(f.read('live/tooltips/141.json')).toEqual(renamed);
    expect(f.read('tooltips/141.json')).toEqual(draft);
    expect(f.read('live/pushed.json')[141]).toBe(await inactivePublishableHash(renamed, {}));
  });

  it('waits on a renamed withdrawal while the published source still refers to it', async () => {
    const f = await inPlaceFixture();
    const entry = {
      ...f.entry,
      name: 'Magnitude',
      tombstone: { at: new Date(now).toISOString(), by: 'alice' },
    };
    const saved = f.read('tooltips/141.json') as Tooltip;
    for (const cell of Object.values(saved.text)) cell.text = 'Saved without the global';
    f.change({ [f.entryPath]: entry, 'tooltips/141.json': saved });
    const row = pending(f).find(({ id }) => id === entry.id)!;
    expect(row.refusal).toContain('still uses Magnitude');
    const before = live(f);
    await f.request([], A, selection(row));
    await f.pub.run(false);
    expect(f.read(paths(A).log).result.status).toBe('rejected');
    expect(live(f)).toEqual(before);
    const alpha = pending(f).find(({ name }) => name === 'Alpha')!;
    const other = A.replace(/1$/, '2');
    await f.request([], other, [...selection(row), ...selection(alpha)]);
    await f.pub.run(false);
    expect(f.read(paths(other).log).result).toMatchObject({
      status: 'done',
      globals: [alpha.id],
      globalRefusals: [{ id: row.id, error: expect.stringContaining('still uses') }],
    });
    expect(live(f).perks[141]).toEqual(before.perks[141]);
  });

  it('refuses raw compatibility library roots', async () => {
    const f = await inPlaceFixture();
    const before = live(f);
    await f.request([2]);
    await f.pub.run(false);
    expect(f.read(paths(A).log).result.error).toContain('Review → Globals');
    expect(live(f)).toEqual(before);
  });

  it('counts a refused global of a whole selection in the account index', async () => {
    const f = await inPlaceFixture();
    const at = new Date(now).toISOString();
    f.change({
      'tooltips/140.json': tooltip(140, 'Approved edit'),
      [f.entryPath]: { ...f.entry, tombstone: { at, by: 'alice' } },
      'publish/accounts/1.json': {
        entries: [
          {
            opId: A,
            createdAt: at,
            rows: 1,
            globals: 1,
            status: 'pending',
            held: 0,
            updatedAt: at,
          },
        ],
      },
    });
    const beta = pending(f).find(({ id }) => id === f.entry.id)!;
    await f.request([140], A, selection(beta), {}, 'whole');
    await f.pub.run(false);
    expect(f.read(paths(A).log).result).toMatchObject({
      status: 'done',
      globalRefusals: [{ id: beta.id }],
    });
    expect(f.read('publish/accounts/1.json')).toMatchObject({
      entries: [{ opId: A, status: 'done', held: 1 }],
    });
  });

  it('publishes an independent tooltip when a selected global cannot be removed', async () => {
    const f = await inPlaceFixture();
    const before = live(f);
    const doc = tooltip(140, 'Approved edit');
    f.change({
      'tooltips/140.json': doc,
      [f.entryPath]: { ...f.entry, tombstone: { at: new Date(now).toISOString(), by: 'alice' } },
    });
    const beta = pending(f).find(({ id }) => id === f.entry.id)!;
    await f.request([140], A, selection(beta));
    await f.pub.run(false);
    expect(f.read(paths(A).log).result).toMatchObject({
      status: 'done',
      globalRefusals: [{ id: beta.id, error: expect.stringContaining('still uses Beta') }],
    });
    expect(live(f).perks[140]).toMatchObject({ editor: { en: { main: 'Approved edit' } } });
    expect(live(f).perks[141]).toEqual(before.perks[141]);
  });

  it('ignores unpublished global names in inline and block comments', async () => {
    const f = await inPlaceFixture('', true);
    const extra = { ...structuredClone(f.entry), id: 'g_newfixture000', name: 'Extra' };
    const named = {
      ...extra,
      id: 'g_namedfixture00',
      kind: 'exports',
      definitions: { en: { ...extra.definitions.en!, provenance: undefined } },
    };
    const doc = tooltip(140, 'Approved text // #Extra\n/*\nimport Extra from global\n*/');
    f.change({
      'tooltips/140.json': doc,
      [`globals/entries/${extra.id}.json`]: extra,
      [`globals/entries/${named.id}.json`]: named,
    });
    await f.request([140]);
    await f.pub.run(false);
    expect(f.read(paths(A).log).result.status).toBe('done');
    const before = live(f);
    const beta = pending(f).find(({ id }) => id === f.entry.id)!;
    expect(beta.refusal).toBeUndefined();
    const op = A.replace(/1$/, '2');
    await f.request([], op, selection(beta));
    await f.pub.run(false);
    expect(f.read(paths(op).log).result.status).toBe('done');
    expect(live(f).perks[140]).toEqual(before.perks[140]);
  });

  it('refills existing published text independently of unrelated saved-only names', async () => {
    const f = await inPlaceFixture();
    f.change({ 'tooltips/140.json': tooltip(140, 'Literal #Extra') });
    await f.request([140]);
    await f.pub.run(false);
    expect(f.read(paths(A).log).result.status).toBe('done');
    const extra = { ...structuredClone(f.entry), id: 'g_newfixture000', name: 'Extra' };
    f.change({ [`globals/entries/${extra.id}.json`]: extra });
    const before = live(f).perks[140];
    const beta = pending(f).find(({ id }) => id === f.entry.id)!;
    expect(beta.refusal).toBeUndefined();
    const op = A.replace(/1$/, '2');
    await f.request([], op, selection(beta));
    await f.pub.run(false);
    expect(f.read(paths(op).log).result.status).toBe('done');
    expect(live(f).perks[140]).toEqual(before);
  });

  it('publishes a tooltip edit when a published note contains a saved-only name', async () => {
    const f = await inPlaceFixture('title Help (\nValue #Extra\n)');
    const original = tooltip(141, 'See <title Details [Help] />');
    f.change({ 'tooltips/141.json': original });
    await f.request([141]);
    await f.pub.run(false);
    expect(f.read(paths(A).log).result.status).toBe('done');

    const pendingExtra = { ...structuredClone(f.entry), id: 'g_extraoriginal1', name: 'Extra' };
    f.change({
      [`globals/entries/${pendingExtra.id}.json`]: pendingExtra,
      'tooltips/141.json': tooltip(141, 'Open <title Details [Help] />'),
    });
    const next = A.replace(/1$/, '2');
    await f.request([141], next);
    await f.pub.run(false);
    expect(f.read(paths(next).log).result).toMatchObject({ status: 'done' });
    expect(live(f).perks[141]).toMatchObject({
      editor: { en: { main: 'title Help (\nValue #Extra\n)\nOpen <title Details [Help] />' } },
    });
  });

  it.each([
    ['published', 'Beta', '<title Up to #Beta [Local] />\ntitle Local (\nNote\n)'],
    ['saved', 'Newvar', '<link Up to #{Newvar} [https://example.com] />'],
    ['nested destination', 'Beta', '<link Up to #Beta [https://example.com/?q=a[b]] />'],
    ['nested line marker', 'Beta', '<link <bold/> Up to #Beta [https://example.com] />'],
    ['comment opens a tag', 'Beta', '/* <title foo */ #Beta <link b [https://example.com] />'],
  ])('refuses a %s variable in a tooltip label', async (state, name, text) => {
    const f = await inPlaceFixture();
    const saved = { ...structuredClone(f.entry), id: 'g_savedlabelcase00', name: 'Newvar' };
    f.change({
      [`globals/entries/${saved.id}.json`]: saved,
      'tooltips/142.json': tooltip(142, text),
    });
    const before = f.git.head(L);
    await f.request([142]);
    await f.pub.run(false);
    expect(f.read(paths(A).log).result).toMatchObject({
      status: 'rejected',
      error: expect.stringContaining(
        `Shared variables can't be used inside a title or link label: #${name}.`,
      ),
    });
    expect(f.git.head(L)).toBe(before);
    if (state === 'published') {
      f.change({
        'tooltips/142.json': tooltip(
          142,
          'var Beta = 10\n<link Up to #Beta [https://example.com] />\n// <link #Missing [https://example.com] />',
        ),
      });
      const next = A.replace(/1$/, '2');
      await f.request([142], next);
      await f.pub.run(false);
      expect(f.read(paths(next).log).result.status).toBe('done');
      expect(formatV2Text(live(f), 142, 'en')).toContain('Up to 10');
      expect(Buffer.from(buildLegacy(live(f), 'clarity')).toString()).toContain('Up to 10');
      const affected = pending(f).find(({ id }) => id === f.entry.id)!;
      expect(affected.affected).not.toContain(142);
      const change = A.replace(/1$/, '3');
      await f.request([], change, selection(affected));
      await f.pub.run(false);
      expect(f.read(paths(change).log).result.status).toBe('done');
      expect(formatV2Text(live(f), 142, 'en')).toContain('Up to 10');
    }
  });

  it.each([
    ['titles', '<title Up to #Beta [Local] />'],
    ['exports', '<link Up to #{Beta} [https://example.com] />'],
    ['titles', '<link Up to #Later [https://example.com] />'],
  ])('refuses a nonlocal variable in an approved %s label (%s)', async (kind, body) => {
    const f = await inPlaceFixture('title Help (\nRead\n)', kind === 'exports');
    const entry = structuredClone(f.published.entries.find((record) => record.kind === kind)!);
    entry.definitions.en!.body = body;
    f.change({ [`globals/entries/${entry.id}.json`]: entry });
    const changed = pending(f).find(({ id }) => id === entry.id)!;
    expect(changed.refusal).toContain(
      "Shared variables can't be used inside a title or link label",
    );
    const before = f.git.head(L);
    await f.request([], A, selection(changed));
    await f.pub.run(false);
    expect(f.read(paths(A).log).result.status).toBe('rejected');
    expect(f.git.head(L)).toBe(before);
  });

  it('refuses a label that uses the old variable name in a joint rename and approval', async () => {
    const f = await inPlaceFixture('title Help (\nRead\n)');
    const note = structuredClone(f.published.entries.find(({ name }) => name === 'Help')!);
    note.definitions.en!.body = '<link Up to #Beta [https://example.com] />';
    const renamed = {
      ...f.published.entries.find(({ name }) => name === 'Beta')!,
      name: 'Magnitude',
    };
    f.change({ [f.entryPath]: renamed, [`globals/entries/${note.id}.json`]: note });
    const rows = pending(f);
    await f.request(
      [],
      A,
      rows.filter(({ id }) => id === note.id || id === renamed.id).flatMap(selection),
    );
    await f.pub.run(false);
    expect(f.read(paths(A).log).result.globalRefusals).toEqual(
      expect.arrayContaining([{ id: note.id, error: expect.stringContaining('label: #Beta') }]),
    );
  });

  it.each(['rename', 'remove'] as const)(
    'refuses a %s when a published source uses an untracked variable',
    async (operation) => {
      const f = await inPlaceFixture();
      const source = tooltip(141, 'See https://example.com/#Beta now');
      const entry =
        operation === 'rename'
          ? { ...f.entry, name: 'Magnitude' }
          : { ...f.entry, tombstone: { by: 'alice', at: new Date(now).toISOString() } };
      f.change({
        [f.entryPath]: entry,
        'live/tooltips/141.json': source,
        'tooltips/141.json': source,
      });
      const row = pending(f).find(({ id }) => id === entry.id)!;
      expect(row.refusal).toContain('Tooltip 141');
      expect(row.refusal).toContain(operation === 'rename' ? 'Move #Beta' : 'still uses Beta');
      const liveBefore = f.git.head(L);
      await f.request([], A, selection(row));
      await f.pub.run(false);
      expect(f.read(paths(A).log).result.status).toBe('rejected');
      expect(f.git.head(L)).toBe(liveBefore);
    },
  );

  it('lands a tooltip edit when a published variable supplies a note whose definition is only saved', async () => {
    const f = await inPlaceFixture();
    const variable = structuredClone(f.published.entries.find(({ name }) => name === 'Alpha')!);
    variable.definitions.en!.body = 'A <title q [Extra] />';
    f.change({ [`globals/entries/${variable.id}.json`]: variable });
    await f.request([], A, selection(pending(f).find(({ id }) => id === variable.id)!));
    await f.pub.run(false);
    const source = A.replace(/1$/, '2');
    f.change({ 'tooltips/142.json': tooltip(142, 'Start #Alpha') });
    await f.request([142], source);
    await f.pub.run(false);
    expect(f.read(paths(source).log).result.status).toBe('done');
    const extra = {
      ...structuredClone(variable),
      id: 'g_fixtureextra99',
      kind: 'titles',
      name: 'Extra',
    };
    extra.definitions = {
      en: {
        body: 'A saved-only note',
        revision: 'new-note',
        updatedAt: extra.definitions.en!.updatedAt,
        updatedBy: extra.definitions.en!.updatedBy,
      },
    };
    f.change({
      [`globals/entries/${extra.id}.json`]: extra,
      'tooltips/142.json': tooltip(142, 'Edited #Alpha'),
    });
    const later = A.replace(/1$/, '3');
    await f.request([142], later);
    await f.pub.run(false);
    expect(f.read(paths(later).log).result.status).toBe('done');
    expect(live(f).perks[142]).toMatchObject({
      editor: { en: { main: 'Edited A <title q [Extra] />' } },
    });
  });

  it.each(['change', 'rename', 'create'] as const)(
    'reads whole-variable link destinations in both readers and catches an unsafe %s',
    async (operation) => {
      const f = await inPlaceFixture();
      const entry = structuredClone(f.published.entries.find(({ name }) => name === 'Beta')!);
      entry.definitions.en!.body = 'https://example.com/old';
      f.change({ [f.entryPath]: entry });
      await f.request([], A, selection(pending(f).find(({ id }) => id === entry.id)!));
      await f.pub.run(false);
      const next = A.replace(/1$/, '2');
      f.change({
        'tooltips/142.json': tooltip(142, '<link Reference [#{Beta}] /> <link Anchor [#Known] />'),
      });
      await f.request([142], next);
      await f.pub.run(false);
      expect(f.read(paths(next).log).result.status).toBe('done');
      expect(JSON.stringify(formatV2Text(live(f), 142, 'en'))).toContain('https://example.com/old');
      expect(Buffer.from(buildLegacy(live(f), 'clarity')).toString()).toContain(
        'https://example.com/old',
      );
      const proposed =
        operation === 'change'
          ? {
              ...entry,
              definitions: { en: { ...entry.definitions.en!, body: 'https://example.com/#Beta' } },
            }
          : {
              ...entry,
              name: 'Known',
              ...(operation === 'create' ? { id: 'g_fixtureknown99' } : {}),
            };
      f.change({ [`globals/entries/${proposed.id}.json`]: proposed });
      const row = pending(f).find(({ id }) => id === proposed.id);
      expect(row?.refusal).toContain('Tooltip 142');
      expect(row?.refusal).toContain(
        operation === 'change' ? 'plain, single-line destination' : 'Choose a different name',
      );
    },
  );

  it.each(['import self', 'Independent older text'])(
    'preserves the LIVE secondary %s in a refill',
    async (secondary) => {
      const f = await inPlaceFixture('', false, secondary);
      const row = pending(f).find(({ id }) => id === f.entry.id)!;
      expect(row.refusal).toBeUndefined();
      await f.request([], A, selection(row));
      await f.pub.run(false);
      expect(f.read(paths(A).log).result.status).toBe('done');
      expect(live(f).perks[141]).toMatchObject({ editor: { en: { main: '200', secondary } } });
    },
  );

  it.each([
    ['a tag in a shared variable', 'Beta', 'Applies #Beta now.', '<arc Jolt />', 'arc', 'Jolt'],
    ['a tag in a shared note', 'Help', 'See <title Help [Help] />', '<arc Jolt />s.', 'arc', 'Jolt'],
    [
      'a tag around a shared variable',
      'Beta',
      'Gives <solar #{Beta} Scorch />.',
      '60',
      'solar',
      '60 Scorch',
    ],
  ])('publishes and refills %s', async (_, name, text, body, element, words) => {
    for (const lowered of [false, true]) {
      const f = await inPlaceFixture('title Help (\nOld #Alpha\n)');
      const commitLive = (change: (input: LegacyInput) => void, extra: Record<string, string>) => {
        const head = f.git.head(L)!;
        const input = live(f);
        change(input);
        f.git.refs.set(
          L,
          f.git.commit(head, {
            ...f.git.tree(head),
            ...extra,
            'liveDescriptions.json': f.git.writeBlob(encode(input)),
          }),
        );
      };
      const engineOid = f.git.writeBlob('export const engine = true;');
      const pinOid = f.git.writeBlob('a'.repeat(40));
      commitLive(() => {}, {
        [exportEnginePath]: engineOid,
        [exportEnginePinPath]: pinOid,
        [exportEngineCapabilitiesPath]: f.git.writeBlob(
          encode({ version: 1, elementTags: true, engineOid, pinOid }),
        ),
      });
      f.change({ 'tooltips/142.json': tooltip(142, text) });
      await f.request([142]);
      await f.pub.run(false);
      expect(f.read(paths(A).log).result.status).toBe('done');
      // A row published before tags were kept holds their lowered form.
      if (lowered)
        commitLive((input) => {
          const row = input.perks[142]!;
          if (!('editor' in row)) throw new Error('Missing test tooltip');
          for (const cell of Object.values(row.editor))
            cell.main = cell.secondary = lowerElementTags(cell.main);
        }, {});
      const entry = structuredClone(f.published.entries.find((entry) => entry.name === name)!);
      entry.revision = `${name}Tag`;
      Object.assign(entry.definitions.en!, { body, revision: entry.revision });
      f.change({ [`globals/entries/${entry.id}.json`]: entry });
      const row = pending(f).find(({ id }) => id === entry.id)!;
      expect(row.refusal).toBeUndefined();
      const next = A.replace(/1$/, '2');
      await f.request([], next, selection(row));
      await f.pub.run(false);
      expect(f.read(paths(next).log).result.status).toBe('done');
      expect(formatV2Text(live(f), 142, 'en')).toContain(
        JSON.stringify({ text: words, element }),
      );
      expect(Buffer.from(buildLegacy(live(f), 'clarity')).toString()).toContain(words);
    }
  });

  it('waits while an independent historical secondary uses the selected global', async () => {
    const f = await inPlaceFixture('', false, 'Older #Beta');
    const blocked = pending(f).find(({ id }) => id === f.entry.id)!;
    expect(blocked.refusal).toContain('older text still uses Beta');
    await f.request([141]);
    await f.pub.run(false);
    expect(f.read(paths(A).log).result.status).toBe('done');
    const next = pending(f).find(({ id }) => id === f.entry.id)!;
    expect(next.refusal).toBeUndefined();
    const op = A.replace(/1$/, '2');
    await f.request([], op, selection(next));
    await f.pub.run(false);
    expect(f.read(paths(op).log).result.status).toBe('done');
  });

  it('refuses unsupported markup introduced by a refilled definition', async () => {
    const f = await inPlaceFixture();
    f.entry.definitions.en!.body = '#{ x';
    f.change({ [f.entryPath]: f.entry });
    const row = pending(f).find(({ id }) => id === f.entry.id)!;
    expect(row.refusal).toContain('still holds unlowered markup');
    await f.request([], A, selection(row));
    await f.pub.run(false);
    expect(f.read(paths(A).log).result.status).toBe('rejected');
  });

  it.each(['note', 'export', 'rename'] as const)(
    'waits for the unpublished shared name in an approved %s definition',
    async (kind) => {
      const isExport = kind === 'export';
      const f = await inPlaceFixture(isExport ? '' : 'title Help (\nValue #Beta\n)', isExport);
      if (!isExport) {
        f.change({ 'tooltips/141.json': tooltip(141, 'See <title Details [Help] />') });
        await f.request([141], A);
        await f.pub.run(false);
        expect(f.read(paths(A).log).result.status).toBe('done');
      }
      const approved = structuredClone(
        f.published.entries.find((entry) =>
          isExport ? entry.kind === 'exports' : entry.name === 'Help',
        )!,
      );
      const name = kind === 'rename' ? 'Magnitude' : 'Newvar';
      const dependency =
        kind === 'rename'
          ? { ...structuredClone(f.published.entries.find(({ id }) => id === f.entry.id)!), name }
          : { ...structuredClone(f.entry), id: 'g_zznewvarfixture0', name };
      approved.definitions.en!.body = `Changed value #${name}`;
      approved.revision = approved.definitions.en!.revision = 'new-shared-reference';
      f.change({
        [`globals/entries/${approved.id}.json`]: approved,
        [`globals/entries/${dependency.id}.json`]: dependency,
      });
      const before = f.git.head(L);
      const rows = pending(f);
      const changed = rows.find(({ id }) => id === approved.id)!;
      expect(changed.refusal).toContain(`Publish the shared change for ${name} first.`);
      const blocked = A.replace(/1$/, '2');
      await f.request([], blocked, selection(changed));
      await f.pub.run(false);
      expect(f.read(paths(blocked).log).result).toMatchObject({ status: 'rejected' });
      expect(f.git.head(L)).toBe(before);
      const selected = A.replace(/1$/, '3');
      await f.request([], selected, [
        ...selection(changed),
        ...selection(rows.find(({ id }) => id === dependency.id)!),
        ...(kind === 'note' ? [{ id: f.entry.id, expected: '0'.repeat(64) }] : []),
      ]);
      await f.pub.run(false);
      const result = f.read(paths(selected).log).result;
      expect(result).toMatchObject({
        status: 'done',
        globals: expect.arrayContaining([approved.id, dependency.id]),
      });
      if (kind === 'note')
        expect(result.globalRefusals).toEqual([
          { id: f.entry.id, error: expect.stringContaining('changed. Review it again.') },
        ]);
      const filled = `Changed value ${dependency.definitions.en!.body}`;
      expect(Buffer.from(buildLegacy(live(f), isExport ? 'dim' : 'clarity')).toString()).toContain(
        filled,
      );
      expect(formatV2Text(live(f), isExport ? 140 : 141, 'en')).toContain(filled);
    },
  );

  it('keeps independent publication available with a missing published snapshot and a pending rename', async () => {
    const f = await inPlaceFixture();
    f.change({
      'live/tooltips/141.json': undefined,
      'tooltips/140.json': tooltip(140, 'Independent edit'),
      [f.entryPath]: { ...f.entry, name: 'Magnitude' },
    });
    const row = pending(f).find(({ id }) => id === f.entry.id)!;
    expect(row.refusal).toContain('Missing the published source for tooltip 141');
    await f.request([140]);
    await f.pub.run();
    expect(f.read(paths(A).log).result.status).toBe('done');
    expect(live(f).perks[140]).toMatchObject({ editor: { en: { main: 'Independent edit' } } });
  });

  it.each([false, true])(
    'refreshes the bundle and flags a pending rename when a published snapshot is unreadable (imported=%s)',
    async (imported) => {
      const f = await inPlaceFixture();
      f.change({
        [f.entryPath]: { ...f.entry, name: 'Magnitude' },
        ...(imported && { 'tooltips/140.json': tooltip(140, 'import main from 141') }),
      });
      const data = f.pub.head(f.options.dataBranch);
      const path = 'live/tooltips/141.json';
      const damaged = f.git.commit(data, { ...f.git.tree(data), [path]: f.git.writeBlob('{') });
      f.git.cas(D, data, damaged);

      expect(pending(f).find(({ id }) => id === f.entry.id)?.refusal).toContain(path);
      const bundle = f.pub.read<{ sourceCommit: string; globalsReviewImports: object }>(
        f.git.tree(f.pub.head('editor-data-bundle')),
        'bundle.json',
      )!;
      expect(bundle.sourceCommit).toBe(damaged);
      expect(bundle.globalsReviewImports).not.toHaveProperty('141');
    },
  );

  it('falls back and restores the whole importing tooltip with its shared translation', async () => {
    const f = await inPlaceFixture();
    const source = tooltip(140, 'English source\nexport Info (\nEnglish info #Beta\n)');
    source.text.de = cell('Deutsche Quelle\nexport Info (\nDeutsche Info #Beta\n)');
    const independent = tooltip(141, 'Other source\nexport Details (\nEnglish details\n)');
    independent.text.de = cell('Andere Quelle\nexport Details (\nDeutsche Details\n)');
    const imports = '\nimport Info from 140\nimport Details from 141';
    const reader = tooltip(142, `English introduction${imports}`);
    reader.text.de = cell(`Deutsche Einleitung${imports}`);
    f.change({
      'tooltips/140.json': source,
      'tooltips/141.json': independent,
      'tooltips/142.json': reader,
    });
    await f.request([140, 141, 142]);
    await f.pub.run(false);
    expect(f.read(paths(A).log).result.status).toBe('done');
    const renderedGerman = () => {
      const database = expandAliases(live(f).perks);
      return JSON.stringify(
        descriptionConverter({
          database,
          hash: 142,
          language: 'de',
          editorType: 'main',
          descriptionString: database[142].editor.de!.main,
        }),
      );
    };
    expect(renderedGerman()).toContain('Deutsche Details');

    const original = f.published.entries.find(({ id }) => id === f.entry.id)!;
    const withdrawn = structuredClone(original);
    delete withdrawn.definitions.de;
    f.change({ [f.entryPath]: withdrawn });
    const row = pending(f).find(({ id }) => id === original.id)!;
    expect(row.affected).toContain(142);
    const withdraw = A.replace(/1$/, '2');
    await f.request([], withdraw, selection(row));
    await f.pub.run(false);
    expect(f.read(paths(withdraw).log).result.status).toBe('done');
    expect(live(f).perks[142]).toMatchObject({
      editor: {
        de: {
          main: `English introduction${imports}`,
          englishFallback: true,
        },
      },
    });
    expect(renderedGerman()).toContain('English details');
    expect(renderedGerman()).not.toContain('Deutsche Details');
    for (const languageFiles of ['combined', 'perLanguage'] as const) {
      const text = formatV2Text(live(f), 142, 'de', languageFiles);
      expect(text).toContain('English details');
      expect(text).not.toContain('Deutsche Details');
    }

    reader.text.en!.text = `Updated English introduction${imports}`;
    f.change({ 'tooltips/142.json': reader });
    const republish = A.replace(/1$/, '3');
    await f.request([142], republish);
    await f.pub.run(false);
    expect(f.read(paths(republish).log).result.status).toBe('done');
    expect(live(f).perks[142]).toMatchObject({
      editor: {
        de: {
          main: `Updated English introduction${imports}`,
          englishFallback: true,
        },
      },
    });
    f.change({ [f.entryPath]: original });
    const restore = A.replace(/1$/, '4');
    await f.request([], restore, selection(pending(f).find(({ id }) => id === original.id)!));
    await f.pub.run(false);
    expect(f.read(paths(restore).log).result.status).toBe('done');
    const restored = live(f).perks[142];
    expect('editor' in restored && restored.editor.de).toEqual({
      main: `Deutsche Einleitung${imports}`,
      secondary: `Deutsche Einleitung${imports}`,
    });

    reader.text.en!.text = 'English text with a different import\nimport Details from 141';
    f.change({ 'tooltips/142.json': reader });
    const independentEnglish = A.replace(/1$/, '5');
    await f.request([142], independentEnglish);
    await f.pub.run(false);
    expect(f.read(paths(independentEnglish).log).result.status).toBe('done');
    f.change({ [f.entryPath]: withdrawn });
    const again = A.replace(/1$/, '6');
    await f.request([], again, selection(pending(f).find(({ id }) => id === original.id)!));
    await f.pub.run(false);
    expect(renderedGerman()).toContain('English details');
    const marker = f.read('live/pushed.json')[142];
    const authored = f.read('live/tooltips/142.json');
    source.text.de!.text = 'Deutsche Quelle\nexport Info (\nDeutsche Info ohne geteilten Wert\n)';
    f.change({ 'tooltips/140.json': source });
    const sourceOnly = A.replace(/1$/, '7');
    await f.request([140], sourceOnly);
    await f.pub.run(false);
    expect(f.read(paths(sourceOnly).log).result.status).toBe('done');
    expect(f.pub.receipt(f.pub.head(f.options.liveBranch), sourceOnly)).toMatchObject({
      changed: [140],
      inPlace: { refills: [142] },
    });
    expect(renderedGerman()).toContain('Deutsche Einleitung');
    expect(renderedGerman()).toContain('Deutsche Info ohne geteilten Wert');
    expect(renderedGerman()).toContain('Deutsche Details');
    expect(f.read('live/pushed.json')[142]).toBe(marker);
    expect(f.read('live/tooltips/142.json')).toEqual(authored);
  });

  it.each(['main', 'named'] as const)(
    'publishes English changes through a %s import after fallback',
    async (kind) => {
      const f = await inPlaceFixture();
      const withdrawn = structuredClone(f.published.entries.find(({ id }) => id === f.entry.id)!);
      delete withdrawn.definitions.de;
      f.change({ [f.entryPath]: withdrawn });
      const publish = async (
        number: string,
        hashes: number[],
        globals?: ReturnType<typeof selection>,
      ) => {
        const op = A.replace(/1$/, number);
        await f.request(hashes, op, globals);
        await f.pub.run(false);
        expect(f.read(paths(op).log).result).toMatchObject({ status: 'done' });
      };
      await publish('1', [], selection(pending(f).find(({ id }) => id === withdrawn.id)!));
      const source = (english: string, german: string) => {
        const text = (body: string) =>
          kind === 'named' ? `Source\nexport Info (\n${body}\n)` : body;
        const doc = tooltip(140, text(english));
        doc.text.de = cell(text(german));
        return doc;
      };
      const imported = kind === 'named' ? 'Info' : 'main';
      const reader = tooltip(142, `English introduction\nimport ${imported} from 140`);
      reader.text.de = cell(`Deutsche Einleitung\nimport ${imported} from 140`);
      f.change({
        'tooltips/140.json': source('English info', 'Deutsche Info'),
        'tooltips/142.json': reader,
      });
      await publish('2', [140, 142]);
      f.change({ 'tooltips/140.json': source('English info #Beta', 'Deutsche Info #Beta') });
      await publish('3', [140]);
      expect(live(f).perks[142]).toMatchObject({ editor: { de: { englishFallback: true } } });
      f.change({
        'tooltips/140.json': source('Updated English info #Beta', 'Deutsche Info #Beta'),
      });
      await publish('4', [140]);
      withdrawn.definitions.en!.body = '25';
      withdrawn.revision = withdrawn.definitions.en!.revision = 'beta-25';
      f.change({ [f.entryPath]: withdrawn });
      await publish('5', [], selection(pending(f).find(({ id }) => id === withdrawn.id)!));
      const database = expandAliases(live(f).perks);
      const rendered = descriptionConverter({
        database,
        hash: 142,
        language: 'de',
        editorType: 'main',
        descriptionString: database[142].editor.de!.main,
      });
      expect(JSON.stringify(rendered)).toContain('Updated English info 25');
      expect(formatV2Text(live(f), 142, 'de')).toContain('Updated English info 25');
      if (kind === 'main') {
        const prior = f.git.head(L);
        f.change({ 'tooltips/140.json': source('import main from 999', 'Deutsche Info #Beta') });
        const refused = A.replace(/1$/, '6');
        await f.request([140], refused);
        await f.pub.run(false);
        expect(f.read(paths(refused).log).result).toMatchObject({ status: 'rejected' });
        expect(f.git.head(L)).toBe(prior);
      }
    },
  );

  it('validates inactive removal without reading its discarded markup', async () => {
    const f = await inPlaceFixture();
    f.change({
      'config/inactive.json': { 141: { by: 1, at: new Date(now).toISOString() } },
      'tooltips/141.json': tooltip(141, 'import main from 2'),
    });
    await f.request([141]);
    await f.pub.run(false);
    expect(f.read(paths(A).log).result.status).toBe('done');
    expect(live(f).perks[141]).toBeUndefined();
  });

  it('lets authorized translators withdraw and restore only their own translations', async () => {
    const f = await inPlaceFixture();
    const original = f.published.entries.find(({ id }) => id === f.entry.id)!;
    const translator: Access = { role: 'translator', login: 'translator', languages: ['de'] };
    const remove = (lang: 'de' | 'en' | 'fr') => (next: Tooltip) => {
      delete next.text[lang];
    };
    const draft = f.read('tooltips/141.json') as Tooltip;
    draft.text.en!.text = 'English 6.5 #Beta';
    draft.text.de!.text = 'Unveröffentlicht 6,5 #Beta';
    const french = { ...original.definitions.de!, body: 'français', provenance: undefined };
    f.change({
      [f.entryPath]: { ...original, definitions: { ...original.definitions, fr: french } },
      'tooltips/141.json': draft,
    });
    const before = live(f);
    for (const edit of [remove('fr'), remove('en'), removed, named('Gamma'), body('1')])
      await expect(saveGlobal(f, original.id, edit, translator)).rejects.toThrow(
        'Permission denied',
      );
    f.change({ [f.entryPath]: original });
    expect(await saveGlobal(f, original.id, remove('de'), translator)).toBe('direct');
    expect(live(f)).toEqual(before);
    expect(pending(f).find(({ id }) => id === original.id)?.languages.de?.after).toBeNull();
    const translation = body(original.definitions.de!.body, 'de');
    await f.globals.maintainAuthored();
    expect(await saveGlobal(f, original.id, translation, translator)).toBe('direct');
    expect(pending(f).find(({ id }) => id === original.id)).toBeUndefined();

    expect(await saveGlobal(f, original.id, remove('de'), translator)).toBe('direct');
    await f.request([], A, selection(pending(f).find(({ id }) => id === original.id)!));
    await f.pub.run();
    expect(live(f).perks[141]).toMatchObject({
      editor: { en: { main: '20' }, de: { main: '20', englishFallback: true } },
    });
    expect(f.read('tooltips/141.json')).toEqual(draft);
    const publishDraft = A.replace(/1$/, '2');
    await f.request([141], publishDraft);
    await f.pub.run(false);
    expect(live(f).perks[141]).toMatchObject({
      editor: { de: { main: 'English 6.5 20', englishFallback: true } },
    });

    expect(await saveGlobal(f, original.id, translation, translator)).toBe('direct');
    const restore = A.replace(/1$/, '3');
    await f.request([], restore, selection(pending(f).find(({ id }) => id === original.id)!));
    await f.pub.run(false);
    const restored = live(f).perks[141];
    expect('editor' in restored && restored.editor.de).toEqual({
      main: 'Unveröffentlicht 6,5 80',
      secondary: 'Unveröffentlicht 6,5 80',
    });
  });

  it('rechecks use of a withdrawn English definition when its global is approved', async () => {
    const f = await inPlaceFixture();
    const before = live(f);
    delete f.entry.definitions.en;
    f.change({ [f.entryPath]: f.entry });
    const beta = pending(f).find(({ id }) => id === f.entry.id)!;
    expect(beta.refusal).toContain('still uses Beta');
    await f.request([], A, selection(beta));
    await f.pub.run(false);
    expect(f.read(paths(A).log).result.status).toBe('rejected');
    expect(live(f)).toEqual(before);
  });

  it('rejects a released catalogue that disagrees with legacy LIVE before writing the hold', async () => {
    const f = await fixture('', false, true, 100);
    const published = structuredClone(f.published);
    published.entries.find(({ name }) => name === 'Beta')!.definitions.en!.body = '999';
    const pin = f.read('.publisher/PIN');
    pin.capabilities.push(globalsInPlaceCapability);
    f.change({
      '.publisher/PIN': pin,
      'globals/live/converter-v2-test.json': {
        version: 1,
        destination: f.options.liveBranch,
        store: published,
      },
    });
    mkdirSync('.agents', { recursive: true });
    const root = mkdtempSync(resolve('.agents/globals-in-place-migration-'));
    execFileSync('git', ['init', '--bare', root], { stdio: 'pipe' });
    execFileSync('git', ['--git-dir', root, 'config', 'publisher.simulator', 'true']);
    const git = new LocalRepository(root);
    const copy = (ref: string) =>
      git.commit(
        undefined,
        Object.fromEntries(
          Object.entries(f.git.tree(f.git.head(ref)!)).map(([path, blob]) => [
            path,
            git.writeBlob(f.git.blob(blob)),
          ]),
        ),
        'Legacy fixture',
      );
    const data = copy(D),
      currentLive = copy(L);
    git.cas(D, undefined, data);
    git.cas(L, undefined, currentLive);
    const inputs = {
      catalog: { items: {}, categories: [] },
      inventoryItems: {},
      sandboxPerks: {},
    };
    const publisher = new Publisher(git, f.options);
    await expect(dryRunGlobalsMigration(publisher, inputs)).rejects.toThrow(
      'do not match the published data',
    );
    expect(git.head(D)).toBe(data);
    expect(git.head(L)).toBe(currentLive);

    const aligned = git.commit(
      data,
      {
        ...git.tree(data),
        'globals/live/converter-v2-test.json': git.writeBlob(
          encode({
            version: 1,
            destination: f.options.liveBranch,
            store: f.published,
          }),
        ),
      },
      'Use the aligned catalogue',
    );
    git.cas(D, data, aligned);
    const legacy = publisher.read<LegacyInput>(git.tree(currentLive), 'liveDescriptions.json')!;
    const library = legacy.perks[2];
    if (!('editor' in library) || !library.editor.en) throw new Error('Missing variable library');
    library.editor.en.secondary = 'var Beta = 999';
    const overriding = git.commit(
      currentLive,
      {
        ...git.tree(currentLive),
        'liveDescriptions.json': git.writeBlob(encode(legacy)),
      },
      'Secondary library overrides the catalogue',
    );
    git.cas(L, currentLive, overriding);
    await expect(dryRunGlobalsMigration(publisher, inputs)).rejects.toThrow(
      'Published definitions differ from the effective LIVE libraries',
    );
    expect(git.head(D)).toBe(aligned);
    expect(git.head(L)).toBe(overriding);

    const stale = structuredClone(f.published);
    stale.entries.find(({ name }) => name === 'Beta')!.definitions.en!.updatedAt =
      '2026-06-01T00:00:00Z';
    const staleCatalogue = git.commit(
      aligned,
      {
        ...git.tree(aligned),
        'globals/live/converter-v2-test.json': git.writeBlob(
          encode({
            version: 1,
            destination: f.options.liveBranch,
            store: stale,
          }),
        ),
      },
      'Keep legacy output while recording stale German shared text',
    );
    git.cas(D, aligned, staleCatalogue);
    git.cas(L, overriding, currentLive);
    await expect(dryRunGlobalsMigration(publisher, inputs)).rejects.toThrow(
      'Published availability for Beta (de) differs from LIVE',
    );
    expect(git.head(D)).toBe(staleCatalogue);
    expect(git.head(L)).toBe(currentLive);

    const staleAggregate = structuredClone(f.published);
    staleAggregate.aggregates.find(
      ({ document }) => document.hash === 2,
    )!.languages.en!.metadata.updatedAt = '2026-06-01T00:00:00Z';
    const projected = projectGlobals(staleAggregate);
    const fallbackLibrary = exportLegacy(Object.values(projected), 0, f.options.facts)[2];
    expect(fallbackLibrary).toMatchObject({ editor: { de: { englishFallback: true } } });
    const fallbackLive = git.commit(
      currentLive,
      {
        ...git.tree(currentLive),
        'liveDescriptions.json': git.writeBlob(
          encode({
            ...legacy,
            perks: { ...legacy.perks, 2: fallbackLibrary },
          }),
        ),
      },
      'Fallback for the whole German variable library',
    );
    const fallbackCatalogue = git.commit(
      aligned,
      {
        ...git.tree(aligned),
        'globals/layout.json': git.writeBlob(
          encode({ version: 1, aggregates: staleAggregate.aggregates }),
        ),
        'live/tooltips/2.json': git.writeBlob(encode(projected[2])),
        'tooltips/2.json': git.writeBlob(encode(projected[2])),
        'globals/live/converter-v2-test.json': git.writeBlob(
          encode({
            version: 1,
            destination: f.options.liveBranch,
            store: staleAggregate,
          }),
        ),
      },
      'Catalogue with current German definitions but an older aggregate',
    );
    git.cas(D, staleCatalogue, fallbackCatalogue);
    git.cas(L, currentLive, fallbackLive);
    const migrationInputs = {
      catalog: { items: { 140: { categoryId: 'perk' } }, categories: [{ id: 'perk' }] },
      inventoryItems: { 140: { displayProperties: { description: 'Fixture game text' } } },
      sandboxPerks: {},
    };
    await expect(dryRunGlobalsMigration(publisher, migrationInputs)).rejects.toThrow(
      /library 2.*de.*falls back/i,
    );
    expect(git.head(D)).toBe(fallbackCatalogue);
    expect(git.head(L)).toBe(fallbackLive);
    git.cas(D, fallbackCatalogue, aligned);
    git.cas(L, fallbackLive, currentLive);
    const label = '<link Up to #{Beta} [https://example.com] />';
    const labelledDraft = git.commit(
      aligned,
      {
        ...git.tree(aligned),
        'tooltips/142.json': git.writeBlob(encode(tooltip(142, label))),
      },
      'Keep a legacy shared variable label in an authored draft',
    );
    git.cas(D, aligned, labelledDraft);
    await expect(dryRunGlobalsMigration(publisher, migrationInputs)).rejects.toThrow(
      "Tooltip 142 (en): Shared variables can't be used inside a title or link label: #Beta.",
    );
    expect(git.head(D)).toBe(labelledDraft);
    expect(git.head(L)).toBe(currentLive);
    git.cas(D, labelledDraft, aligned);

    const labelledLive = publisher.read<LegacyInput>(
      git.tree(currentLive),
      'liveDescriptions.json',
    )!;
    const row = labelledLive.perks[142];
    if (!('editor' in row) || !row.editor.en) throw new Error('Missing fixture tooltip');
    row.editor.en.secondary = label;
    const labelledSecondary = git.commit(
      currentLive,
      {
        ...git.tree(currentLive),
        'liveDescriptions.json': git.writeBlob(encode(labelledLive)),
      },
      'Keep a legacy shared variable label in a historical secondary',
    );
    git.cas(L, currentLive, labelledSecondary);
    await expect(dryRunGlobalsMigration(publisher, migrationInputs)).rejects.toThrow(
      "LIVE tooltip 142 (en): Shared variables can't be used inside a title or link label: #Beta.",
    );
    expect(git.head(D)).toBe(aligned);
    expect(git.head(L)).toBe(labelledSecondary);
    git.cas(L, labelledSecondary, currentLive);

    for (const step of ['hold', 'live', 'record'] as const) {
      await expect(
        dryRunGlobalsMigration(publisher, migrationInputs, (checkpoint) => {
          if (checkpoint === step) throw new Error(`Interrupted after ${step}`);
        }),
      ).rejects.toThrow(`Interrupted after ${step}`);
      const resumed = await dryRunGlobalsMigration(publisher, migrationInputs);
      expect(resumed.files).toHaveLength(34);
      expect(resumed.olderSecondaries).toEqual([]);
      restoreGlobalsMigration(publisher);
      expect(git.head(D)).toBe(aligned);
      expect(git.head(L)).toBe(currentLive);
    }
  }, 90_000);

  it('exchanges the TEST fence and Review markers from the pinned production rows', async () => {
    const f = await fixture();
    const productionRef = 'refs/heads/converter';
    const bundleRef = 'refs/heads/editor-data-bundle';
    mkdirSync('.agents', { recursive: true });
    const root = mkdtempSync(resolve('.agents/globals-in-place-migration-'));
    try {
      execFileSync('git', ['init', '--bare', root], { stdio: 'pipe' });
      execFileSync('git', ['--git-dir', root, 'config', 'publisher.simulator', 'true']);
      const git = new LocalRepository(root);
      const put = (value: unknown) => git.writeBlob(encode(value));
      const before = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
      before.databaseSettings = { folders: {}, enhancedPerks: {} };
      const testOnly = tooltip(40, '{{new|enhanced}}');
      const live = git.commit(undefined, { 'liveDescriptions.json': put(before) }, 'Production');
      const test = git.commit(
        undefined,
        { 'liveDescriptions.json': put(migrateInPlace(before)) },
        'TEST',
      );
      const tree = Object.fromEntries(
        Object.entries(f.current()).map(([path, blob]) => [path, git.writeBlob(f.git.blob(blob))]),
      );
      const prior = git.commit(undefined, tree, 'Previous TEST data');
      const testFence = {
        state: 'active',
        destination: 'converter-v2-test',
        legacyData: prior,
        legacyLive: test,
        migratedLive: test,
      };
      const data = git.commit(
        prior,
        {
          ...tree,
          [globalsInPlacePath]: put(testFence),
          '.publisher/PIN': put({ capabilities: [globalsInPlaceCapability] }),
          'tooltips/40.json': put(testOnly),
          'live/tooltips/40.json': put(testOnly),
          'live/pushed.json': put({ 40: await publishableHash(testOnly) }),
        },
        'Active TEST data',
      );
      const bundle = git.commit(
        undefined,
        { 'bundle.json': put({ sourceCommit: data }) },
        'Bundle',
      );
      for (const [ref, head] of [
        [D, data],
        [L, test],
        [productionRef, live],
        [bundleRef, bundle],
      ])
        git.cas(ref, undefined, head);
      const publisher = new Publisher(git, { ...f.options, liveBranch: 'converter' });
      const productionFence = { data, live, test };
      const inputs = {
        catalog: { items: { 40: { categoryId: 'perk' } }, categories: [{ id: 'perk' }] },
        inventoryItems: { 40: { displayProperties: { description: 'Fixture game text' } } },
        sandboxPerks: {},
        productionFence,
      };
      await expect(
        dryRunGlobalsMigration(publisher, {
          ...inputs,
          productionFence: { ...productionFence, test: live },
        }),
      ).rejects.toThrow('requires the pinned DATA, production, and TEST branches');
      expect([git.head(D), git.head(L), git.head(productionRef)]).toEqual([data, test, live]);

      const peer = new LocalRepository(root);
      const aheadTest = git.commit(test, git.tree(test), 'Concurrent TEST publication');
      const aheadBundle = git.commit(
        bundle,
        { 'bundle.json': put({ sourceCommit: prior }) },
        'Concurrent stale bundle',
      );
      const transact = git.casMany.bind(git);
      for (const [ref, old, next] of [
        [L, test, aheadTest],
        [bundleRef, bundle, aheadBundle],
      ]) {
        const intercepted = vi.spyOn(git, 'casMany').mockImplementationOnce((updates, verify) => {
          peer.cas(ref, old, next);
          transact(updates, verify);
        });
        await expect(dryRunGlobalsMigration(publisher, inputs)).rejects.toThrow(RefRace);
        intercepted.mockRestore();
        expect([git.head(D), git.head(productionRef), git.head(ref)]).toEqual([data, live, next]);
        peer.cas(ref, next, old);
      }

      const migration = await dryRunGlobalsMigration(publisher, inputs);
      expect(migration.files).toHaveLength(34);
      expect(git.commitParents(migration.record)).toEqual([data]);
      expect(git.head(L)).toBe(test);
      const published = git.tree(migration.record);
      expect(publisher.read(published, globalsInPlacePath)).toMatchObject({
        destination: 'converter',
        legacyData: data,
      });
      const snapshot = publisher.read<Tooltip>(published, 'live/tooltips/40.json')!;
      expect(snapshot.text.en?.text).toBe('#Alpha');
      expect(publisher.read(published, 'tooltips/40.json')).toEqual(testOnly);
      expect(publisher.read(published, 'live/pushed.json')).toMatchObject({
        40: await publishableHash(snapshot),
      });
      expect(published['globals/live/converter-v2-test.json']).toBe(
        tree['globals/live/converter-v2-test.json'],
      );
      restoreGlobalsMigration(publisher, productionFence);
      expect([git.head(D), git.head(L), git.head(productionRef)]).toEqual([data, test, live]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
const maintainer: Access = { role: 'maintainer', login: 'alice' };
/** One global saved as the product sends it: directly, or through the Action when it must. */
async function saveGlobal(
  f: Awaited<ReturnType<typeof fixture>>,
  id: string,
  edit: (next: Tooltip) => Tooltip | void,
  access = maintainer,
) {
  const base = globalDocument(f.read(`globals/entries/${id}.json`));
  const next = structuredClone(base);
  return saveGlobals(f, [{ id, base, next: edit(next) ?? next }], access);
}
async function saveGlobals(
  f: Awaited<ReturnType<typeof fixture>>,
  globals: Parameters<typeof planDirectGlobals>[0],
  access = maintainer,
) {
  const tree = f.current();
  const head = f.git.head(D)!;
  const files = globalEntryPaths(globals).map((path) =>
    tree[path] ? { sha: tree[path], value: f.read(path) } : null,
  );
  try {
    const plan = await planDirectGlobals(globals, files, access, access.login, head, {});
    if ('conflicts' in plan) return plan.conflicts;
    f.change(plan.files);
    return 'direct';
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 409) throw error;
  }
  const plan = f.globals.planSave(tree, globals, access, access.login, {});
  if ('conflicts' in plan) return plan.conflicts;
  f.globals.applySave(tree, head, f.git.head(L)!, plan.plans);
  f.git.refs.set(D, f.git.commit(head, tree));
  return 'staged';
}
const named = (name: string) => (next: Tooltip) => {
  next.custom!.name = name;
};
const body = (text: string, lang: 'de' | 'en' = 'en') => (next: Tooltip) => {
  next.text[lang] = { ...cell(text), updatedAt: new Date(now).toISOString() };
};
const removed = (next: Tooltip) => removedGlobalDocument(next, new Date(now).toISOString());

describe('in-place atomic landing fences', () => {
  const sibling = '01K95H00000000000000000002';
  const siblingKick = 'publish/kicks/' + sibling + '-12345.json';

  async function pendingTooltip() {
    const f = await inPlaceFixture();
    f.change({ 'tooltips/142.json': tooltip(142, 'Edited tooltip') });
    await f.globals.maintainAuthored();
    await f.request([142]);
    return f;
  }

  it.each(['beforeCas', 'beforeAtomic'] as const)(
    'publishes the signed 28 rows when its own kick advances DATA at %s',
    async (race) => {
      const f = await inPlaceFixture();
      const hashes = [142, ...Array.from({ length: 27 }, (_, index) => 200 + index)];
      f.change(
        Object.fromEntries(
          hashes.map((hash) => {
            f.options.facts[hash] = { name: String(hash), type: 'Weapon Perk' };
            return ['tooltips/' + hash + '.json', tooltip(hash, 'Edited ' + hash)];
          }),
        ),
      );
      await f.globals.maintainAuthored();
      await f.request(hashes);
      const kick = 'publish/kicks/' + A + '-12345.json';
      f.git[race] = () => f.change({ [kick]: { opId: A } });
      await f.pub.operation(A);
      expect(f.read(paths(A).log).result.status).toBe('done');
      expect(f.read(kick)).toEqual({ opId: A });
      const output = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
      for (const hash of hashes)
        expect(output.perks[hash]).toMatchObject({ editor: { en: { main: 'Edited ' + hash } } });
    },
  );

  it('records the signed tooltip while another request and its kicks arrive', async () => {
    const f = await pendingTooltip();
    const record = f.pub.record.bind(f.pub);
    const completed = '01K95H00000000000000000003';
    vi.spyOn(f.pub, 'record').mockImplementationOnce(async (...args) => {
      expect(args[6]).toBeDefined();
      await f.request([142], sibling);
      f.change({
        [siblingKick]: { opId: sibling },
        ['publish/kicks/batch-' + sibling + '-12345.json']: {},
        ['publish/kicks/current-save-' + sibling + '.json']: {},
        'publish/kicks/due-202611231625-12345.json': {},
        [paths(completed).log]: { result: {} },
      });
      return record(...args);
    });
    await f.pub.operation(A);
    expect(f.read(paths(A).log).result.status).toBe('done');
    expect(f.current()[paths(sibling).request]).toBeDefined();
    expect(f.current()[paths(completed).log]).toBeDefined();
  });

  it.each([
    ['upload markers', { 'live/pushed.json': { 142: 'tampered' } }],
    ['an unrelated addition', { toString: { other: true } }],
    ['a frozen LIVE snapshot', { 'live/tooltips/141.json': tooltip(141, 'Changed snapshot') }],
  ] as const)('rejects a sibling kick accompanied by %s', async (_label, changes) => {
    const f = await pendingTooltip();
    const live = f.git.head(L);
    let pushed: string | undefined;
    f.git.beforeAtomic = () => {
      f.change({ [siblingKick]: {}, ...changes });
      pushed = f.current()['live/pushed.json'];
    };
    await f.pub.operation(A);
    expect(f.read(paths(A).log).result).toMatchObject({
      status: 'rejected',
      error: expect.stringContaining('Something else changed while this publish was being built.'),
    });
    expect(f.git.head(L)).toBe(live);
    expect(f.read('live/tooltips/142.json')).toEqual(tooltip(142, 'unrelated'));
    expect(pushed).toBeDefined();
    expect(f.current()['live/pushed.json']).toBe(pushed);
  });

  it.each(['100755', undefined])('rejects a retry kick with file mode %s', async (mode) => {
    const f = await pendingTooltip();
    const git: Repository = f.git;
    git.treeModes = (head) => {
      const modes = Object.fromEntries(Object.keys(git.tree(head)).map((path) => [path, '100644']));
      if (Object.hasOwn(modes, siblingKick)) {
        if (mode) modes[siblingKick] = mode;
        else delete modes[siblingKick];
      }
      return modes;
    };
    const live = f.git.head(L);
    f.git.beforeAtomic = () => f.change({ [siblingKick]: { opId: sibling } });
    await f.pub.operation(A);
    expect(f.read(paths(A).log).result).toMatchObject({
      status: 'rejected',
      error: expect.stringContaining('Something else changed while this publish was being built.'),
    });
    expect(f.git.head(L)).toBe(live);
  });

  it('detects an explicit empty config subtree alongside an otherwise valid kick', async () => {
    const f = await pendingTooltip();
    const root = mkdtempSync(resolve(tmpdir(), 'globals-empty-config-'));
    try {
      execFileSync('git', ['init', '--bare', root], { stdio: 'pipe' });
      execFileSync('git', ['--git-dir', root, 'config', 'publisher.simulator', 'true']);
      const git = new LocalRepository(root);
      const pub = new Publisher(git, f.options);
      const tree = Object.fromEntries(
        Object.entries(f.current()).map(([path, oid]) => [path, git.writeBlob(f.git.blob(oid))]),
      );
      const source = git.commit(undefined, tree, 'Freeze active editor data');
      const kicked = git.commit(
        source,
        { ...tree, [siblingKick]: git.writeBlob('{}') },
        'Kick sibling',
      );
      expect(pub['sourceAdvance'](source, kicked, git.tree(kicked), A)).toBe('bookkeeping');

      const empty = git.git(['mktree'], '').trim();
      const config = git.git(['rev-parse', kicked + ':config']).trim();
      const changedConfig = git
        .git(['mktree'], git.git(['ls-tree', config]) + '040000 tree ' + empty + '\tempty\n')
        .trim();
      const changedRoot = git
        .git(['mktree'], git.git(['ls-tree', kicked]).replace(config, changedConfig))
        .trim();
      const changed = git
        .git(['commit-tree', changedRoot, '-p', source], 'Kick and change config identity')
        .trim();
      expect(git.tree(changed)).toEqual(git.tree(kicked));
      expect(git.treeModes(changed)['config/empty']).toBe('040000');
      expect(pub['sourceAdvance'](source, changed, git.tree(changed), A)).toBe('blocked');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('records the candidate that wins its exact replacement lease', async () => {
    const f = await pendingTooltip();
    f.git.beforeAtomic = () =>
      f.change({ 'tooltips/141.json': tooltip(141, 'Saved concurrently') });
    const create = f.pub.createCandidate.bind(f.pub);
    let winner: string | undefined;
    vi.spyOn(f.pub, 'createCandidate').mockImplementation((opId, blob, live, receipt, previous) => {
      if (previous) {
        winner = f.pub.buildCandidate(live, receipt);
        f.git.beforeCas = () => f.git.cas(paths(opId).candidate, previous, winner);
      }
      return create(opId, blob, live, receipt, previous);
    });
    await f.pub.operation(A);
    expect(winner).toBeDefined();
    expect(f.read(paths(A).log).candidateCommit).toBe(winner);
    expect(f.git.head(L)).toBe(winner);
  });

  it('reconciles another publisher completing recovery during authored upkeep', async () => {
    const f = await pendingTooltip();
    f.git.beforeAtomic = () =>
      f.change({ 'tooltips/141.json': tooltip(141, 'Saved concurrently') });
    const maintain = GlobalsPublisher.prototype.maintainAuthored;
    const spy = vi
      .spyOn(GlobalsPublisher.prototype, 'maintainAuthored')
      .mockImplementationOnce(async function (this: GlobalsPublisher, head) {
        const checked = await maintain.call(this, head);
        await new Publisher(f.git, f.options).operation(A);
        return checked;
      });
    try {
      await f.pub.operation(A);
    } finally {
      spy.mockRestore();
    }
    expect(f.read(paths(A).log).candidateCommit).toBe(f.git.head(L));
    expect(f.git.additions(f.git.head(D)!, paths(A).log)).toHaveLength(1);
    expect(f.git.head(paths(A).candidate)).toBeUndefined();
  });

  it.each([true, false])(
    'reconciles a candidate removed after observation only if recorded (recorded=%s)',
    async (recorded) => {
      const f = await pendingTooltip();
      f.pub.record = async () => {
        throw new RefRace('Runner interrupted');
      };
      await expect(f.pub.operation(A)).rejects.toThrow('Runner interrupted');
      expect(f.git.head(paths(A).candidate)).toBeDefined();
      f.change({ 'tooltips/141.json': tooltip(141, 'Saved before recovery') });
      const pending = new Map(f.git.refs);
      await new Publisher(f.git, f.options).operation(A);
      const completed = new Map(f.git.refs);
      expect(f.read(paths(A).log).candidateCommit).toBe(completed.get(L));
      f.git.refs = pending;

      const runner = new Publisher(f.git, f.options);
      const lookup = runner.candidate.bind(runner);
      vi.spyOn(runner, 'candidate').mockImplementationOnce((...args) => {
        const observed = lookup(...args);
        expect(observed).toBeDefined();
        if (recorded) f.git.refs = completed;
        else f.git.refs.delete(paths(A).candidate);
        return observed;
      });
      if (recorded) {
        await expect(runner.operation(A)).resolves.toBeUndefined();
        expect(f.git.head(D)).toBe(completed.get(D));
        expect(f.git.head(L)).toBe(completed.get(L));
        expect(f.git.additions(f.git.head(D)!, paths(A).log)).toHaveLength(1);
      } else {
        await expect(runner.operation(A)).rejects.toThrow('Candidate disappeared');
        expect(f.current()[paths(A).request]).toBeDefined();
        expect(f.current()[paths(A).log]).toBeUndefined();
      }
    },
  );

  it('rebuilds around a saved global and its projection without publishing its draft', async () => {
    const f = await pendingTooltip();
    const record = f.pub.record.bind(f.pub);
    vi.spyOn(f.pub, 'record').mockImplementationOnce(async (...args) => {
      expect(args[6]).toBeDefined();
      expect(await saveGlobal(f, f.entry.id, body('999'))).toBe('direct');
      return record(...args);
    });
    await f.pub.operation(A);
    const output = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
    expect(output.perks[141]).toMatchObject({ editor: { en: { main: '20' } } });
    expect(output.perks[142]).toMatchObject({ editor: { en: { main: 'Edited tooltip' } } });
    expect(f.read(f.entryPath).definitions.en.body).toBe('999');
    expect(f.read('tooltips/2.json').text.en.text).toContain('var Beta = 999');
    expect(f.read(paths(A).log).result.status).toBe('done');
  });

  it('rejects a request when the published store becomes inconsistent during landing', async () => {
    const f = await inPlaceFixture();
    f.change({ 'tooltips/142.json': tooltip(142, 'reads #Beta') });
    await f.globals.maintainAuthored();
    await f.request([142]);
    const publishedPath = 'globals/live/converter-v2-test.json';
    f.git.beforeAtomic = () => {
      const published = f.read(publishedPath) as { store: typeof f.published };
      published.store.entries = published.store.entries.filter(({ name }) => name !== 'Beta');
      f.change({ [publishedPath]: published });
    };
    const live = f.git.head(L);
    await f.pub.operation(A);
    expect(f.git.head(L)).toBe(live);
    expect(f.read(paths(A).log).result).toMatchObject({
      status: 'rejected',
      error: expect.stringContaining('Invalid or duplicate projection entry'),
    });
  });
});

describe('authored globals maintenance', () => {
  it('refreshes the compatibility documents once for all pending saves, and drops old leftovers', async () => {
    const f = await inPlaceFixture();
    const [alpha] = f.saved.entries;
    f.change({
      'globals/proofs/removal/old.json': {},
      'globals/projections/old.json': {},
      'globals/names/variables/old.json': {},
    });
    for (const text of ['11', '12']) expect(await saveGlobal(f, alpha.id, body(text))).toBe('direct');
    const { causeIds } = f.read('globals/sync.json');
    expect(causeIds).toHaveLength(2);
    expect(f.read('tooltips/2.json').text.en.text).toContain('var Alpha = 10\n');
    await f.globals.maintainAuthored();
    expect(f.read('globals/sync.json')).toMatchObject({ status: 'current', causeIds: [] });
    expect(f.read('tooltips/2.json').text.en.text).toContain('var Alpha = 12\n');
    expect(f.git.additions(f.git.head(D)!, `globals/causes/${causeIds[0]}.json`)).toHaveLength(1);
    expect(
      Object.keys(f.current()).filter((path) =>
        /^globals\/(?:causes|intents|names|projections|proofs|retries)\//.test(path),
      ),
    ).toEqual(['globals/names/variables/old.json']);
    const settled = f.git.head(D);
    await f.globals.maintainAuthored();
    expect(f.git.head(D)).toBe(settled);
  });
  it.each(['intents', 'retries'])('stops instead of dropping a file left in %s', async (folder) => {
    const f = await inPlaceFixture();
    const path = `globals/${folder}/accepted.json`;
    f.change({ [path]: {} });
    expect(await saveGlobal(f, f.entry.id, body('11'))).toBe('direct');
    const head = f.git.head(D);
    await expect(f.globals.maintainAuthored()).rejects.toThrow(`is unfinished (${path})`);
    expect(f.git.head(D)).toBe(head);
  });
  it('refuses missing live snapshots and drift in actual destination inputs', async () => {
    const f = await fixture();
    f.change({ 'live/tooltips/40.json': undefined });
    expect(() => f.globals.capture(f.current(), f.git.head(D)!, f.git.head(L)!)).toThrow(
      'last-published consumer snapshot',
    );
    expect(f.current()['globals/reviews/40.json']).toBeUndefined();
  });
  it('uses effective canonical snapshots while preserving stored alias archives and removed live snapshots', async () => {
    const f = await fixture();
    f.options.aliases[140] = { to: 40, kind: 'sandbox' };
    f.options.facts[140] = { name: 'Archived alias', type: 'Weapon Perk' };
    f.options.facts[141] = { name: 'Removed live row', type: 'Weapon Perk' };
    f.change({
      'tooltips/140.json': tooltip(140, '#Beta'),
      'live/tooltips/140.json': tooltip(140, '#Beta'),
      'tooltips/141.json': tooltip(141, '#Alpha'),
      'live/tooltips/141.json': tooltip(141, '#Alpha'),
    });
    const captured = f.globals.capture(f.current(), f.git.head(D)!, f.git.head(L)!);
    expect(captured.authored.tooltips[140]).toBeUndefined();
    expect(captured.live.tooltips[140]).toBeUndefined();
    expect(captured.live.tooltips[141]).toBeUndefined();
    expect(f.read('tooltips/140.json').text.en.text).toBe('#Beta');
  });
  it('uses real Git transactions locally and remotely, including lost acknowledgements', () => {
    mkdirSync('.agents', { recursive: true });
    const root = mkdtempSync(resolve('.agents/globals-s4-atomic-'));
    const upstream = resolve(root, 'upstream.git'),
      cache = resolve(root, 'cache.git');
    execFileSync('git', ['init', '--bare', upstream], { stdio: 'pipe' });
    execFileSync('git', ['--git-dir', upstream, 'config', 'publisher.simulator', 'true']);
    const local = new LocalRepository(upstream);
    const initial = local.commit(
      undefined,
      { 'globals/entries/g_fixture000.json': local.writeBlob('{}\n') },
      'Initial',
    );
    local.cas(D, undefined, initial);
    local.cas(L, undefined, initial);
    expect(globalTreeOid(local.tree(initial), 'globals')).toBe(
      local.git(['rev-parse', `${initial}:globals`]).trim(),
    );
    const next = local.commit(
      initial,
      { ...local.tree(initial), updated: local.writeBlob('next') },
      'Next',
    );
    expect(() =>
      local.casMany([
        { ref: D, old: initial, next },
        { ref: L, old: 'f'.repeat(40), next },
      ]),
    ).toThrow(RefRace);
    expect(local.head(D)).toBe(initial);
    expect(local.head(L)).toBe(initial);
    execFileSync('git', ['clone', '--mirror', upstream, cache], { stdio: 'pipe' });
    execFileSync('git', ['--git-dir', cache, 'remote', 'remove', 'origin']);
    execFileSync('git', ['--git-dir', cache, 'config', 'publisher.simulator', 'true']);
    const remote = new RemoteRepository(cache, { fileUrl: pathToFileURL(upstream).href });
    const remoteNext = remote.commit(
      initial,
      { ...remote.tree(initial), updated: remote.writeBlob('remote') },
      'Remote next',
    );
    const original = remote.remoteGit.bind(remote);
    remote.remoteGit = (args) => {
      const result = original(args);
      if (args[0] === 'push') throw new TransportUnresolved('Lost acknowledgement');
      return result;
    };
    remote.casMany([
      { ref: D, old: initial, next: remoteNext },
      { ref: L, old: initial, next: remoteNext },
    ]);
    expect(local.head(D)).toBe(remoteNext);
    expect(local.head(L)).toBe(remoteNext);
  });
});

describe('globals of a staged save', () => {
  const creation = (id: string, name: string, text: string, hash = 2) => ({
    id,
    base: null,
    next: {
      hash,
      custom: { name, categoryId: 'globals' },
      associated: [],
      text: { en: cell(text) },
    } satisfies Tooltip,
  });
  async function catalogued(titles?: string) {
    const f = await inPlaceFixture(titles);
    f.change({
      'globals/catalog.json': { version: 1, lastPage: 0 },
      'globals/pages/p0.json': {
        version: 1,
        ids: f.saved.entries.map(({ id }) => id),
        nextCursor: null,
      },
    });
    return f;
  }

  it('creates several globals, also when the last catalogue page is full', async () => {
    const f = await catalogued();
    const added = ['One', 'Two', 'Three', 'Four'].map((name, n) =>
      creation(`g_created${n}`, name, `${n}`),
    );
    expect(await saveGlobals(f, added, { role: 'trial', login: 'bob' })).toBe('staged');
    const { entries } = bundleGlobals(f.current(), (tree, path) => f.pub.read(tree, path));
    expect(entries.map(({ name }) => name)).toEqual([
      'Alpha',
      'Beta',
      'One',
      'Two',
      'Three',
      'Four',
    ]);
    expect(entries.at(-1)!.definitions.en).toMatchObject({ updatedBy: 'bob' });
    expect(f.read('tooltips/2.json').text.en.text).toContain('var Four = 3');
    expect(f.read('globals/sync.json').status).toBe('current');
    // The reply was lost and the browser sends the same save again.
    const head = f.git.head(D);
    expect(await saveGlobals(f, added, { role: 'trial', login: 'bob' })).toBe('direct');
    expect(f.current()).toEqual(f.git.tree(head!));
  });

  it('refuses a name another global, or a text anywhere, already has', async () => {
    const f = await catalogued('title Info (\nvar Local = 1\n#Local\nText\n)');
    await expect(saveGlobals(f, [creation('g_created1', 'Beta', '1')])).rejects.toMatchObject({
      message: 'Another global is already named Beta.',
      details: { global: 'g_created1' },
    });
    await expect(
      saveGlobals(f, [creation('g_created1', 'Same', '1'), creation('g_created2', 'Same', '2')]),
    ).rejects.toMatchObject({ details: { global: 'g_created2' } });
    await expect(saveGlobals(f, [creation('g_created1', 'Local', '1')])).rejects.toThrow(
      'already defined inside',
    );
    // Two browsers creating one name: the first one lands, the second is told.
    expect(await saveGlobals(f, [creation('g_created1', 'Twice', '1')])).toBe('staged');
    await expect(saveGlobals(f, [creation('g_created2', 'Twice', '1')])).rejects.toMatchObject({
      message: 'Another global is already named Twice.',
      details: { global: 'g_created2' },
    });
    await expect(saveGlobal(f, f.entry.id, named('Twice'))).rejects.toThrow('already named Twice');
  });

  it('renames in every saved text and global, and refuses a name still in use elsewhere', async () => {
    const f = await catalogued('title Info (\nUses #Beta.\n)');
    expect(await saveGlobal(f, f.entry.id, named('Gamma'), { role: 'editor', login: 'bob' })).toBe(
      'staged',
    );
    expect(f.read('tooltips/141.json').text.en.text).toBe('#Gamma');
    expect(f.read('tooltips/141.json').text.de.text).toBe('#Gamma');
    expect(f.read('live/tooltips/141.json').text.en.text).toBe('#Beta');
    expect(f.read('tooltips/3.json').text.en.text).toContain('Uses #Gamma');
    // Beta is still the published name.
    await expect(saveGlobals(f, [creation('g_created1', 'Beta', '1')])).rejects.toThrow(
      'Beta was renamed, but the rename is not published yet. Publish it in Review, or use another name.',
    );
    await expect(
      saveGlobal(f, f.entry.id, named('Delta'), { role: 'trial', login: 'eve' }),
    ).rejects.toThrow('Permission denied');
  });

  it('removes only an unused global, and tells a saved use from a published one', async () => {
    const f = await catalogued();
    await expect(saveGlobal(f, f.entry.id, removed)).rejects.toMatchObject({
      message: 'Tooltip 141 still uses Beta.',
      details: { global: f.entry.id },
    });
    f.change({ 'tooltips/141.json': tooltip(141, 'unrelated') });
    await expect(saveGlobal(f, f.entry.id, removed)).rejects.toThrow(
      'Tooltip 141 still uses Beta. This is its published or scheduled version.',
    );
    for (const role of ['editor', 'trial'] as const)
      await expect(saveGlobal(f, f.entry.id, removed, { role, login: 'bob' })).rejects.toThrow(
        'Permission denied',
      );
    expect(await saveGlobals(f, [creation('g_created1', 'Unused', '1')])).toBe('staged');
    expect(await saveGlobal(f, 'g_created1', removed)).toBe('staged');
    expect(f.read('globals/entries/g_created1.json').tombstone).toMatchObject({ by: 'alice' });
    expect(f.read('tooltips/2.json').text.en.text).not.toContain('Unused');
    // Never published: its name is free at once. The name of a published one is not.
    expect(await saveGlobals(f, [creation('g_created2', 'Unused', '1')])).toBe('staged');
    // A removal of a published global, saved but not published yet.
    const alpha = f.saved.entries.find(({ name }) => name === 'Alpha')!;
    f.change({
      [`globals/entries/${alpha.id}.json`]: { ...alpha, tombstone: { at: '2026-01-01T00:00:00Z', by: 'a' } },
    });
    await expect(saveGlobals(f, [creation('g_created3', 'Alpha', '1')])).rejects.toMatchObject({
      message:
        'Alpha was removed, but the removal is not published yet. Publish it in Review, or use another name.',
      details: { global: 'g_created3' },
    });
  });

  it('checks a text like a tooltip’s, but only a text this save changes', async () => {
    const f = await catalogued();
    for (const [text, message] of [
      ['1.#{g}', 'New (en): '],
      ['import main from global', 'New (en): Use a shared export by name'],
      ['5 #New', 'New: a variable cannot use itself'],
    ])
      await expect(saveGlobals(f, [creation('g_created1', 'New', text)])).rejects.toMatchObject({
        message: expect.stringContaining(message),
        details: { global: 'g_created1' },
      });
    const path = `globals/entries/${f.entry.id}.json`;
    const entry = f.read(path);
    entry.definitions.en.body = '1.#{g}';
    f.change({ [path]: entry });
    expect(await saveGlobal(f, f.entry.id, body('20', 'de'))).toBe('direct');
    expect(await saveGlobal(f, f.entry.id, named('Gamma'))).toBe('staged');
    await expect(saveGlobal(f, f.entry.id, body('1.#{h}'))).rejects.toThrow('Gamma (en): ');
  });

  it('keeps at most 200 new globals waiting for their first publication', async () => {
    const f = await catalogued();
    const many = (from: number, count: number) =>
      Array.from({ length: count }, (_, n) =>
        creation(`g_created${from + n}`, `New${from + n}`, '1'),
      );
    expect(await saveGlobals(f, many(0, 199))).toBe('staged');
    const refusal = {
      message:
        'New200: 200 new globals already wait to be published. Publish some in Review or remove some first.',
      details: { global: 'g_created200' },
    };
    await expect(saveGlobals(f, many(199, 2))).rejects.toMatchObject(refusal);
    await expect(saveGlobals(f, many(199, 4000))).rejects.toMatchObject(refusal);
    expect(await saveGlobals(f, many(199, 1))).toBe('staged');
    await expect(saveGlobals(f, many(200, 1))).rejects.toMatchObject(refusal);
    // Everything but a new one still saves, and a removal makes room.
    expect(await saveGlobal(f, 'g_created0', body('2'))).toBe('direct');
    expect(await saveGlobal(f, 'g_created0', named('Other'))).toBe('staged');
    expect(await saveGlobal(f, 'g_created1', removed)).toBe('staged');
    expect(await saveGlobals(f, many(200, 1))).toBe('staged');
  });

  /** The Review rows of a fresh bundle, each checked against a full plan of that global alone. */
  function reviewRows(f: Awaited<ReturnType<typeof catalogued>>) {
    f.pub.bundle();
    const tree = f.current();
    const rows = f.pub.read<{ globalsPending: GlobalsPending }>(
      f.git.tree(f.pub.head('editor-data-bundle')),
      'bundle.json',
    )!.globalsPending;
    const liveHead = f.pub.head(f.options.liveBranch);
    const input = f.pub.read<LegacyInput>(f.git.tree(liveHead), 'liveDescriptions.json')!;
    const native = f.pub.testNativeBaseEnhancedAt(tree, liveHead);
    const full = (row: GlobalsPending[number]) => {
      try {
        const plan = planInPlaceRelease(
          f.pub,
          tree,
          input,
          [{ id: row.id, expected: row.digest }],
          true,
          false,
          false,
          native,
        );
        const refilled = Object.keys(plan.refills).map(Number);
        return { affected: [...new Set([...refilled, ...plan.rewritten.keys()])] };
      } catch (error) {
        return { affected: [], refusal: (error as Error).message };
      }
    };
    for (const row of rows)
      expect({ name: row.name, affected: row.affected, refusal: row.refusal }).toEqual({
        name: row.name,
        refusal: undefined,
        ...full(row),
      });
    return rows;
  }
  const rowOf = (rows: GlobalsPending, id: string) => rows.find((row) => row.id === id)!;
  /** Publishes one new global as a maintainer would, through Review. */
  async function publishGlobal(
    f: Awaited<ReturnType<typeof catalogued>>,
    id: string,
    opId: string,
  ) {
    const row = rowOf(reviewRows(f), id);
    await f.request([], opId, [{ id, expected: row.digest }]);
    await f.pub.run();
  }
  async function publishTooltip(
    f: Awaited<ReturnType<typeof catalogued>>,
    doc: Tooltip,
    opId: string,
  ) {
    f.change({ [`tooltips/${doc.hash}.json`]: doc });
    await f.globals.maintainAuthored();
    await f.request([doc.hash], opId);
    await f.pub.run();
  }
  const translated = (hash: number, text: string, de = text) => {
    const doc = tooltip(hash, text);
    doc.text.de = cell(de);
    return doc;
  };

  it('reviews 200 waiting globals with the verdicts of a full plan of each', async () => {
    const f = await catalogued();
    const alpha = f.saved.entries.find(({ name }) => name === 'Alpha')!;
    expect(await saveGlobal(f, alpha.id, named('AlphaX'))).toBe('staged');
    const many = Array.from({ length: 199 }, (_, n) =>
      creation(`g_created${n}`, `New${n}`, `${n}`),
    );
    // A name a published tooltip's text contains, without reading it.
    many.push(creation('g_created199', 'unrelated', 'x'));
    expect(await saveGlobals(f, many)).toBe('staged');
    const rows = reviewRows(f);
    expect(rows).toHaveLength(202);
    expect(rowOf(rows, alpha.id).affected).toEqual([140]);
    expect(rowOf(rows, f.entry.id).affected).toEqual([141]);
  });

  it('reviews a change that reaches a tooltip through another global', async () => {
    const f = await catalogued('title Gamma (\nand #Beta\n)');
    await publishTooltip(
      f,
      translated(142, 'Note <title Gamma [Gamma] />'),
      '01K95H00000000000000000022',
    );
    expect(await saveGlobal(f, f.entry.id, body('99'))).toBe('direct');
    expect(rowOf(reviewRows(f), f.entry.id).affected).toEqual([141, 142]);
  });

  it('reviews a change that reaches a tooltip through a global importing a tooltip', async () => {
    const f = await inPlaceFixture('', true);
    f.change({
      'globals/catalog.json': { version: 1, lastPage: 0 },
      'globals/pages/p0.json': {
        version: 1,
        ids: f.saved.entries.map(({ id }) => id),
        nextCursor: null,
      },
    });
    const bridge = creation('g_bridge00', 'Bridge', 'import main from 141', 1);
    const next = {
      ...bridge.next,
      text: { ...bridge.next.text, de: cell('import main from 141') },
    };
    expect(await saveGlobals(f, [{ ...bridge, next }])).toBe('staged');
    await publishGlobal(f, 'g_bridge00', '01K95H00000000000000000031');
    await publishTooltip(
      f,
      translated(142, 'import Bridge from global'),
      '01K95H00000000000000000032',
    );
    // English only: Beta's German goes stale, so 142 falls back to English through Bridge.
    expect(await saveGlobal(f, f.entry.id, body('99'))).toBe('direct');
    expect(rowOf(reviewRows(f), f.entry.id).affected).toEqual([141, 142]);
  });

  it('reviews a change that reaches a tooltip through a retired maths formula', async () => {
    const f = await catalogued();
    const doc = translated(142, 'Plain now.', 'Wert #{=1}.');
    doc.text.en!.numbers = { ids: [], next: 2, retired: { 1: '${#Beta * 2}' } };
    await publishTooltip(f, doc, '01K95H00000000000000000041');
    expect(await saveGlobal(f, f.entry.id, body('90', 'de'))).toBe('direct');
    expect(rowOf(reviewRows(f), f.entry.id).affected).toContain(142);
  });

  it('reviews a change with the refusal of a published tooltip that fails already', async () => {
    const f = await catalogued();
    f.change({ 'live/tooltips/142.json': tooltip(142, 'import Missing from global') });
    expect(await saveGlobal(f, f.entry.id, body('99'))).toBe('direct');
    expect(rowOf(reviewRows(f), f.entry.id).refusal).toBeDefined();
  });

  it.each(['forward', 'reverse'])('reviews a %s chain of waiting variables', async (direction) => {
    const f = await catalogued();
    const name = (n: number) => `Chain${String(n).padStart(3, '0')}`;
    const chain = Array.from({ length: 30 }, (_, n) => {
      const next = direction === 'forward' ? n + 1 : n - 1;
      return creation(
        `g_chain${String(n).padStart(4, '0')}`,
        name(n),
        next >= 0 && next < 30 ? `#{${name(next)}} x` : 'x',
      );
    });
    expect(await saveGlobals(f, chain)).toBe('staged');
    // A published tooltip that names both ends before either is published.
    f.change({ 'live/tooltips/142.json': tooltip(142, `#{${name(0)}} and #{${name(29)}}`) });
    expect(reviewRows(f).filter((row) => row.name.startsWith('Chain'))).toHaveLength(30);
  });

  it('answers with a conflict for a global removed or changed since it was opened', async () => {
    const f = await catalogued();
    await saveGlobals(f, [creation('g_created1', 'Unused', '1')]);
    const base = globalDocument(f.read('globals/entries/g_created1.json'));
    const edit = structuredClone(base);
    body('2')(edit);
    expect(await saveGlobal(f, 'g_created1', body('3'))).toBe('direct');
    expect(await saveGlobals(f, [{ id: 'g_created1', base, next: edit }])).toMatchObject([
      { id: 'g_created1', fields: ['text.en'], head: { text: { en: { text: '3' } } } },
    ]);
    expect(await saveGlobals(f, [{ id: 'g_created1', base, next: removed(base) }])).toMatchObject([
      { fields: ['$exists'] },
    ]);
    expect(await saveGlobal(f, 'g_created1', removed)).toBe('staged');
    expect(await saveGlobals(f, [{ id: 'g_created1', base, next: edit }])).toMatchObject([
      { fields: ['$exists'], head: null },
    ]);
  });
});

it.each([2, 3, 40])(
  'ignores historical derived secondary without changing live bytes for %s',
  async (hash) => {
    const f = await fixture('title Help (\nDetails\n)');
    const currentLive = f.git.head(L)!;
    const tree = f.git.tree(currentLive);
    const actual = JSON.parse(f.git.blob(tree['liveDescriptions.json']));
    const write = () => {
      tree['liveDescriptions.json'] = f.git.writeBlob(encode(actual));
      return f.git.commit(currentLive, tree);
    };
    expect(() => f.globals.capture(f.current(), f.git.head(D)!, currentLive)).not.toThrow();
    actual.perks[hash].editor.en.secondary = '';
    expect(() => f.globals.capture(f.current(), f.git.head(D)!, write())).not.toThrow();
    actual.perks[hash].editor.en.secondary = 'different';
    const historical = write();
    const bytes = f.git.blob(f.git.tree(historical)['liveDescriptions.json']);
    expect(() => f.globals.capture(f.current(), f.git.head(D)!, historical)).not.toThrow();
    expect(f.git.blob(f.git.tree(historical)['liveDescriptions.json'])).toBe(bytes);
    const main = actual.perks[hash].editor.en.main;
    actual.perks[hash].editor.en.main = 'different main';
    expect(() => f.globals.capture(f.current(), f.git.head(D)!, write())).toThrow(
      'do not match the published data',
    );
    actual.perks[hash].editor.en.main = main;
    actual.perks[hash].editor.en.unexpected = 'still strict';
    expect(() => f.globals.capture(f.current(), f.git.head(D)!, write())).toThrow(
      'do not match the published data',
    );
  },
);

describe('upcoming batches', () => {
  const B = '01K95H00000000000000000B01',
    notBefore = '2026-01-02T00:00:00.000Z',
    at = '2026-01-01T00:00:00Z',
    alice = { id: 1, login: 'alice' };
  const batch = (status: BatchStatus): Batch => {
    const operation = ['scheduled', 'publishing', 'published'].includes(status),
      claimed = ['publishing', 'published'].includes(status);
    return batchSchema.parse({
      id: B,
      name: 'Batch',
      createdBy: alice,
      createdAt: at,
      revision: 1,
      contentRevision: 1,
      status,
      notBefore: operation ? notBefore : null,
      zone: operation ? 'UTC' : null,
      opId: operation ? A : null,
      scheduledContentRevision: operation ? 1 : null,
      claim: claimed ? { opId: A, claimedAt: at } : null,
      result:
        status === 'published'
          ? {
              opId: A,
              status: 'published',
              landedAt: at,
              landedAtSource: 'cas',
              recordedAt: at,
              exportNow: at,
              liveCommit: 'f'.repeat(40),
            }
          : null,
      events: [],
      ...(['preparing', 'needs_attention'].includes(status)
        ? {
            preparation: {
              requestId: A,
              kind: 'save',
              returnStatus: 'draft',
              requestedAt: at,
              attempt: 1,
            },
          }
        : {}),
    });
  };
  const member = (proposed: Tooltip, base: Tooltip | null = null) => ({
    hash: proposed.hash,
    base,
    baseCommit: 'f'.repeat(40),
    proposed,
    updatedAt: at,
    updatedBy: 'alice',
  });
  const batchPath = `schedule/batches/${B}/batch.json`,
    memberPath = (hash: number) => `schedule/batches/${B}/tooltips/${hash}.json`,
    conflictPath = (hash: number) => `schedule/activation-conflicts/${hash}.json`;

  it.each(batchStatusSchema.options)('counts a %s batch unless it is final', async (status) => {
    const f = await fixture();
    const proposed = tooltip(42, 'proposed');
    f.change({ [batchPath]: batch(status), [memberPath(42)]: member(proposed) });
    expect(f.globals.upcoming(f.current())).toEqual(
      ['cancelled', 'published'].includes(status) ? [] : [{ 42: proposed }],
    );
  });

  it('groups each side, and counts unproven final batches and open activation conflicts', async () => {
    const f = await fixture();
    const base = tooltip(41, 'base'),
      one = tooltip(41, 'one'),
      two = tooltip(42, 'two');
    f.change({
      [batchPath]: batch('draft'),
      [memberPath(41)]: member(one, base),
      [memberPath(42)]: member(two),
    });
    expect(f.globals.upcoming(f.current())).toEqual([{ 41: base }, { 41: one, 42: two }]);
    for (const status of ['published', 'cancelled'] as const) {
      f.change({ [batchPath]: batch(status), [conflictPath(41)]: {} });
      expect(f.globals.upcoming(f.current())).toEqual([{ 41: base }, { 41: one }]);
      f.change({ [conflictPath(41)]: undefined });
      expect(f.globals.upcoming(f.current())).toEqual([]);
      // Anything but this batch's own valid final record keeps counting.
      for (const unproven of [
        undefined,
        { status },
        { ...batch(status), id: A },
        { ...batch(status), claim: { opId: B, claimedAt: at } },
      ]) {
        f.change({ [batchPath]: unproven });
        expect(f.globals.upcoming(f.current())).toEqual([{ 41: base }, { 41: one, 42: two }]);
      }
    }
    f.change({ [batchPath]: batch('published'), [memberPath(42)]: { hash: 42 } });
    expect(() => f.globals.upcoming(f.current())).toThrow();
  });

  it('keeps removals and new names away from a batch until it is final', async () => {
    const f = await inPlaceFixture();
    const plain = tooltip(141, 'unrelated'),
      proposed = tooltip(141, '#Beta\nvar Local = 1\n#Local');
    const docs = Object.keys(f.current())
      .filter((path) => path.startsWith('live/tooltips/'))
      .map((path) => f.read(path) as Tooltip);
    f.git.refs.set(
      L,
      f.git.commit(f.git.head(L), {
        'liveDescriptions.json': f.git.writeBlob(
          encode(
            migrateInPlace({
              perks: exportLegacy(
                docs.map((document) => (document.hash === 141 ? plain : document)),
                0,
                f.options.facts,
              ) as LegacyInput['perks'],
              databaseSettings: {},
            }),
          ),
        ),
      }),
    );
    f.change({ 'tooltips/141.json': plain, 'live/tooltips/141.json': plain });
    const [alpha, beta] = ['Alpha', 'Beta'].map(
      (name) => f.saved.entries.find((entry) => entry.name === name)!,
    );
    const allowed = async () => {
      const head = f.git.head(D)!;
      const results: boolean[] = [];
      for (const [id, edit] of [
        [beta.id, removed],
        [alpha.id, named('Local')],
      ] as const) {
        results.push(
          await saveGlobal(f, id, edit).then(
            () => true,
            () => false,
          ),
        );
        f.git.refs.set(D, head);
      }
      return results;
    };
    f.change({ [memberPath(141)]: member(proposed, plain) });
    for (const status of ['draft', 'scheduled', 'publishing', 'needs_attention'] as const) {
      f.change({ [batchPath]: batch(status) });
      expect(await allowed()).toEqual([false, false]);
    }
    // Published with an activation conflict: the resolve route can still write the proposal.
    f.change({ [batchPath]: batch('published'), [conflictPath(141)]: { hash: 141 } });
    expect(await allowed()).toEqual([false, false]);
    f.change({ [conflictPath(141)]: undefined });
    expect(await allowed()).toEqual([true, true]);
  });
});
