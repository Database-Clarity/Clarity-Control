import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { inventoryGlobals, projectGlobals } from '../../packages/core/src/globals/projection.js';
import {
  reconcileGlobalStore,
  observeGlobalSources,
} from '../../packages/core/src/globalsRelease/index.js';
import { exportLegacy } from '../../packages/core/src/exportLegacy.js';
import {
  baseEnhancedPublishMessage,
  exportEngineCapabilitiesPath,
  exportEnginePath,
  exportEnginePinPath,
  legacyEnhancedArrowGlobalId,
  parseMarkup,
  stableStringify,
  testNativeBaseEnhancedCapability,
  translationBeforeDigest,
  translationEnglishDigest,
  translationExpectedDigest,
  translationPublishCapability,
  translationAgeCapability,
  translationFallbacksPath,
  translationReadinessDeadlinePath,
  translationMaxAge,
  translationPublishIntentDigest,
  type TranslationPublishPayload,
  type TranslationPublishRow,
  type FallbackReview,
  type Lang,
  type TranslationFallbacks,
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
import { GlobalsPublisher, globalTreeOid } from './globals.js';
import { migrateInPlace, withdrawalIssue } from './globalsInPlace.js';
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
import { LocalRepository, RefRace, type Repository, type Tree } from './git.js';
import { RemoteRepository, TransportUnresolved } from './remote.js';
import {
  globalsHandler,
  namePaths,
  type GlobalsContext,
} from '../../apps/worker/src/globals/handlers.js';
import type { GlobalsStorage } from '../../apps/worker/src/globals/storage.js';
import { globalKey, publishedCell, publishedGlobals } from '../../apps/web/src/features/review/globalsPending.js';
import { laneComparison, laneEntries } from '../../apps/web/src/features/review/lanes.js';
import { presentGeneratorCatalog } from '../../apps/web/src/services/generatorCatalog.js';
import type { EditorData } from '../../apps/web/src/stores/data.js';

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
    fallbackReview?: FallbackReview,
    createdAt = now,
  ) => {
    const aliases = pub.aliasesAt(current());
    const expected = Object.fromEntries(
      await Promise.all(
        hashes.map(async (hash) => [
          hash,
          await inactivePublishableHash(
            tooltipSchemaRead(hash),
            aliases,
            pub.movesAt(current()),
            fallbackReview ? 'validation' : undefined,
          ),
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
        ...(fallbackReview ? { fallbackReview } : {}),
      },
      () => createdAt,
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
  const opAt = (suffix: string, time: number) => {
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    const prefix = Math.abs(time - now) <= 86_400_000
      ? A.slice(0, 10)
      : Array.from({ length: 10 }, (_, i) =>
          alphabet[Math.floor(time / 32 ** (9 - i)) % 32],
        ).join('');
    return prefix + A.slice(10, -1) + suffix;
  };

  const arm = (f: Awaited<ReturnType<typeof inPlaceFixture>>) => {
    const pin = f.read('.publisher/PIN');
    pin.capabilities.push(translationPublishCapability, translationAgeCapability);
    f.change({
      '.publisher/PIN': pin,
      [globalsInPlacePath]: { ...f.read(globalsInPlacePath), translationAge: true },
    });
  };
  const pushArmed = async (
    f: Awaited<ReturnType<typeof inPlaceFixture>>,
    suffix: string,
    hashes: number[],
    tooltips: FallbackReview['tooltips'] = {},
    globals?: ReturnType<typeof selection>,
    expected: 'done' | 'unchanged' = 'done',
  ) => {
    const time = f.options.now();
    const op = opAt(suffix, time);
    await f.request(hashes, op, globals, {}, undefined, { tooltips, globals: {} }, time);
    await f.pub.run(false);
    const outcome = f.read(paths(op).log).result;
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: expected });
  };
  const namedReader = (from = 140) => {
    const source = tooltip(140, 'English source\nexport Info (\nEnglish line\n)');
    source.text.de = cell('Deutsche Quelle\nexport Info (\nDeutsche Zeile\n)');
    const reader = tooltip(142, `English introduction\nimport Info from ${from}`);
    reader.text.de = cell(`Deutsche Einleitung\nimport Info from ${from}`);
    return { source, reader };
  };
  const agedSource = (source: Tooltip, firstChangeAt = now - translationMaxAge - 1): Tooltip => {
    const en = source.text.en!;
    return {
      ...source,
      englishSuccessors: { [en.updatedAt]: new Date(firstChangeAt).toISOString() },
      text: {
        ...source.text,
        en: { ...en, updatedAt: new Date(now).toISOString() },
        de: { ...source.text.de!, sourceUpdatedAt: en.updatedAt },
      },
    };
  };

  it('refuses a mixed-language selection and directs the editor to publish the source first', async () => {
    const f = await inPlaceFixture();
    arm(f);
    const { source } = namedReader();
    const bridge = tooltip(141, 'English bridge\nexport Clean (\nEnglish Clean\n)\nexport hidden Extra (\nimport Info from 140\n)');
    bridge.text.de = cell('Deutsche Brücke\nexport Clean (\nDeutsches Clean\n)\nexport hidden Extra (\nimport Info from 140\n)');
    const reader = tooltip(142, 'English outer\nimport Clean from 141');
    reader.text.de = cell('Deutsche Einleitung außen\nimport Clean from 141');
    f.change({ 'tooltips/140.json': source, 'tooltips/141.json': bridge, 'tooltips/142.json': reader });
    await pushArmed(f, '1', [140, 141, 142]);
    expect(formatV2Text(live(f), 142, 'de')).toContain('Deutsches Clean');
    f.change({
      'tooltips/140.json': agedSource(source),
      'tooltips/142.json': { ...reader, text: {
        ...reader.text, de: cell('Neue deutsche Einleitung außen\nimport Clean from 141'),
      } },
    });
    const previous = f.git.head(L);
    const marker = f.read('live/pushed.json');
    const op = A.replace(/1$/, '2');
    await f.request([140, 142], op, undefined, {}, undefined, { tooltips: {}, globals: {} });
    await f.pub.run(false);
    expect(f.read(paths(op).log).result).toMatchObject({
      status: 'rejected',
      error: expect.stringMatching(/Publish .*#140.* first, then review .*#142/),
    });
    expect(f.git.head(L)).toBe(previous);
    expect(f.read('live/pushed.json')).toEqual(marker);
    await pushArmed(f, '3', [140], { 140: ['de'] });
    const reviewed = A.replace(/1$/, '4');
    await f.request([142], reviewed, undefined, {}, undefined, {
      tooltips: { 142: ['de'] }, globals: {},
    });
    await f.pub.run(false);
    // The source-only publish already refilled the reader. Its dormant German edit is invisible.
    expect(f.read(paths(reviewed).log).result).toMatchObject({ status: 'unchanged' });
    expect(live(f).perks[142]).toMatchObject({ editor: { de: { englishFallback: true } } });
    expect(formatV2Text(live(f), 142, 'de')).toContain('English Clean');
    expect(formatV2Text(live(f), 142, 'de')).not.toContain('deutsche Einleitung');
  });

  it('names the source that changes the reader when another selected source adds an export', async () => {
    const f = await inPlaceFixture();
    arm(f);
    const { source } = namedReader();
    const anchor = tooltip(139, 'English anchor\nexport Anchor (\nEnglish anchor line\n)');
    anchor.text.de = cell('Deutscher Anker\nexport Anchor (\nDeutscher Ankertext\n)');
    f.options.facts[139] = { name: 'Other edited source', type: 'Weapon Perk' };
    const bridge = tooltip(141, 'English bridge\nexport Clean (\nEnglish Clean\n)\nexport hidden Extra (\nimport Info from 140\n)');
    bridge.text.de = cell('Deutsche Brücke\nexport Clean (\nDeutsches Clean\n)\nexport hidden Extra (\nimport Info from 140\n)');
    const reader = tooltip(142, 'English outer\nimport Clean from 141\nimport Anchor from 139');
    reader.text.de = cell('Deutsche Einleitung außen\nimport Clean from 141\nimport Anchor from 139');
    f.change(
      Object.fromEntries([anchor, source, bridge, reader].map((doc) => [`tooltips/${doc.hash}.json`, doc])),
    );
    await pushArmed(f, '1', [139, 140, 141, 142]);
    expect(formatV2Text(live(f), 142, 'de')).toContain('Deutsches Clean');
    f.change({
      'tooltips/139.json': {
        ...anchor,
        text: { ...anchor.text, de: cell(`${anchor.text.de.text}\nexport Extra (\nZusätzlicher Text\n)`) },
      },
      'tooltips/140.json': agedSource(source),
      'tooltips/142.json': {
        ...reader,
        text: { ...reader.text, en: cell(`Revised ${reader.text.en!.text}`) },
      },
    });
    const previous = f.git.head(L);
    const op = A.replace(/1$/, '2');
    await f.request([139, 140, 142], op, undefined, {}, undefined, { tooltips: {}, globals: {} });
    await f.pub.run(false);
    expect(f.read(paths(op).log).result).toMatchObject({
      status: 'rejected',
      error: expect.stringMatching(/Publish .*#140.* first, then review .*#142/),
    });
    expect(f.git.head(L)).toBe(previous);
    await pushArmed(f, '3', [140], { 140: ['de'] });
    await pushArmed(f, '4', [139, 142], { 142: ['de'] });
    expect(formatV2Text(live(f), 142, 'de')).toContain('Revised English outer');
    expect(formatV2Text(live(f), 142, 'de')).toContain('English Clean');
  });

  it.each([
    { used: ['en'] as const, names: 'English \\(#142\\)' },
    { used: ['en', 'de'] as const, names: 'English \\(#142\\) and German \\(#142\\)' },
  ])('names the remaining $used uses when a named export is withdrawn', async ({ used, names }) => {
    const f = await inPlaceFixture();
    arm(f);
    const { source } = namedReader();
    const reader = tooltip(142, 'English introduction');
    reader.text.de = cell('Deutsche Einleitung');
    for (const lang of used) reader.text[lang]!.text += '\nimport Info from 140';
    f.change({ 'tooltips/140.json': source, 'tooltips/142.json': reader });
    await pushArmed(f, '1', [140, 142]);
    f.change({ 'tooltips/140.json': { ...source, text: {
      en: cell('English source without Info'), de: cell('Deutsche Quelle ohne Info'),
    } } });
    const previous = f.git.head(L);
    const op = A.replace(/1$/, '2');
    await f.request([140], op, undefined, {}, undefined, { tooltips: {}, globals: {} });
    await f.pub.run(false);
    expect(f.read(paths(op).log).result).toMatchObject({
      status: 'rejected',
      error: expect.stringMatching(new RegExp(`export Info.*${names}.*Remove`, 'i')),
    });
    expect(f.git.head(L)).toBe(previous);
    for (const lang of used) reader.text[lang]!.text = reader.text[lang]!.text.replace('\nimport Info from 140', '');
    f.change({ 'tooltips/142.json': reader });
    await pushArmed(f, '3', [142]);
    await pushArmed(f, '4', [140]);
  });

  it('names the languages and published tooltips still using a withdrawn global', async () => {
    const f = await inPlaceFixture();
    arm(f);
    f.change({
      'tooltips/142.json': tooltip(142, '#Beta'),
      'tooltips/140.json': tooltip(140, '#Beta'),
    });
    await pushArmed(f, '1', [140, 142]);
    delete f.entry.definitions.en;
    f.change({ [f.entryPath]: f.entry });
    const row = pending(f).find(({ id }) => id === f.entry.id)!;
    const message = /Cannot remove Beta.*English.*#140.*#142.*Remove the English uses first/;
    expect(row.refusal).toMatch(message);
    const previous = f.git.head(L);
    const op = A.replace(/1$/, '2');
    await f.request([], op, selection(row), {}, undefined, { tooltips: {}, globals: {} });
    await f.pub.run(false);
    expect(f.read(paths(op).log).result).toMatchObject({
      status: 'rejected', error: expect.stringMatching(message),
    });
    expect(f.git.head(L)).toBe(previous);
  });

  it('names current and historical users together when a global withdrawal is refused', async () => {
    const f = await inPlaceFixture('', false, 'Historisch #Beta', 'de');
    arm(f);
    f.change({ 'tooltips/140.json': tooltip(140, 'Current English #Beta') });
    await pushArmed(f, '1', [140]);
    delete f.entry.definitions.en;
    f.change({ [f.entryPath]: f.entry });
    const row = pending(f).find(({ id }) => id === f.entry.id)!;
    const message = /Beta.*English.*#140.*Remove.*#141.*Beta.*German/;
    expect(row.refusal).toMatch(message);
    const previous = f.git.head(L);
    const op = A.replace(/1$/, '2');
    await f.request([], op, selection(row), {}, undefined, { tooltips: {}, globals: {} });
    await f.pub.run(false);
    expect(f.read(paths(op).log).result).toMatchObject({
      status: 'rejected', error: expect.stringMatching(message),
    });
    expect(f.git.head(L)).toBe(previous);
  });

  it.each(['cleanup', 'deadline'] as const)('completes a pending global withdrawal on %s', async (completion) => {
    const f = await inPlaceFixture();
    arm(f);
    let time = now;
    f.options.now = () => time;
    const user = tooltip(141, 'English no longer uses the variable');
    user.text.de = cell('Wert #Beta');
    f.change({ 'tooltips/141.json': user });
    await pushArmed(f, '1', [141]);
    delete f.entry.definitions.en;
    f.change({ [f.entryPath]: f.entry });
    const review = () => pending(f).find(({ id }) => id === f.entry.id)!;
    await pushArmed(f, '2', [], {}, selection(review()));
    const withdrawal = () => f.read(translationFallbacksPath).globalWithdrawals[f.entry.id];
    expect(withdrawal()).toMatchObject({ withdrawnAt: now, languages: ['de'] });
    expect(formatV2Text(live(f), 141, 'de')).toContain('Wert 80');
    time += translationMaxAge;
    await pushArmed(f, '3', [], {}, selection(review()), 'unchanged');
    expect(withdrawal().languages).toEqual(['de']);
    if (completion === 'cleanup') {
      user.text.de = cell('Ohne die Variable');
      f.change({ 'tooltips/141.json': user });
      await pushArmed(f, '4', [141]);
      expect(formatV2Text(live(f), 141, 'de')).toContain('Ohne die Variable');
    } else {
      time++;
      f.change({ 'tooltips/142.json': tooltip(142, 'Unrelated edit') });
      await pushArmed(f, '4', [142]);
      expect(withdrawal().languages).toEqual(['de']);
      await pushArmed(f, '5', [], {}, selection(review()));
      expect(live(f).perks[141]).toMatchObject({ editor: { de: { englishFallback: true } } });
      expect(formatV2Text(live(f), 141, 'de')).toContain(user.text.en!.text);
      expect(f.read('live/tooltips/141.json').text.de).toEqual(user.text.de);
    }
    expect(withdrawal()).toMatchObject({ withdrawnAt: now, languages: [] });
  });

  it.each(['cleanup', 'deadline'] as const)('completes a named export withdrawal on %s', async (completion) => {
    const f = await inPlaceFixture();
    arm(f);
    let time = now;
    f.options.now = () => time;
    const { source, reader } = namedReader();
    reader.text.en = cell('English does not import Info');
    f.change({ 'tooltips/140.json': source, 'tooltips/142.json': reader });
    await pushArmed(f, '1', [140, 142]);
    const authored = { ...source, text: {
      en: cell('English source without Info'), de: cell('Deutsche Quelle ohne Info'),
    } };
    f.change({ 'tooltips/140.json': authored });
    await pushArmed(f, '2', [140]);
    const withdrawal = () => f.read(translationFallbacksPath).exportWithdrawals[140].Info;
    expect(withdrawal()).toEqual({ withdrawnAt: now, retained: {
      de: {
        main: 'export Info (\nDeutsche Zeile\n)',
        secondary: 'export Info (\nDeutsche Zeile\n)',
      },
    } });
    expect(formatV2Text(live(f), 142, 'de')).toContain('Deutsche Zeile');
    expect(f.read('live/tooltips/140.json')).toEqual(authored);
    time += translationMaxAge;
    if (completion === 'cleanup') {
      reader.text.de = cell('Deutsche Einleitung ohne Info');
      f.change({ 'tooltips/142.json': reader });
      await pushArmed(f, '3', [142]);
      expect(formatV2Text(live(f), 142, 'de')).toContain('Deutsche Einleitung ohne Info');
    } else {
      await pushArmed(f, '3', [140], {}, undefined, 'unchanged');
      expect(withdrawal().retained).toHaveProperty('de');
      const parent = f.git.head(L)!;
      const input = live(f);
      const oldReader = input.perks[142];
      if (!('editor' in oldReader)) throw new Error('Missing published reader');
      oldReader.editor.en!.secondary = 'Independent historical English secondary';
      oldReader.editor.de!.secondary = 'Unabhängiger älterer Text';
      const older = f.git.commit(parent, {
        ...f.git.tree(parent),
        'liveDescriptions.json': f.git.writeBlob(encode(input)),
      });
      f.git.cas(L, parent, older);
      time++;
      await pushArmed(f, '4', [140]);
      expect(live(f).perks[142]).toMatchObject({
        editor: {
          en: { secondary: 'Independent historical English secondary' },
          de: { englishFallback: true, secondary: 'Independent historical English secondary' },
        },
      });
      expect(formatV2Text(live(f), 142, 'de')).toContain(reader.text.en.text);
      expect(f.read('live/tooltips/142.json').text.de).toEqual(reader.text.de);
    }
    expect(withdrawal()).toEqual({ withdrawnAt: now, retained: {} });
  });

  it('refills a historical secondary that reaches an expired export through a nested import', async () => {
    const f = await inPlaceFixture();
    arm(f);
    let time = now;
    f.options.now = () => time;
    const { source, reader: bridge } = namedReader();
    bridge.text.en = cell('English bridge');
    const historical = tooltip(141, 'English outer');
    historical.text.de = cell('Deutscher Haupttext');
    f.change({ 'tooltips/140.json': source, 'tooltips/141.json': historical, 'tooltips/142.json': bridge });
    await pushArmed(f, '1', [140, 141, 142]);
    const input = live(f);
    const row = input.perks[141];
    if (!('editor' in row)) throw new Error('Missing published reader');
    row.editor.en!.secondary = 'Independent historical English secondary';
    row.editor.de!.secondary = 'Unabhängiger älterer Text\nimport main from 142';
    const parent = f.git.head(L)!;
    f.git.cas(L, parent, f.git.commit(parent, {
      ...f.git.tree(parent), 'liveDescriptions.json': f.git.writeBlob(encode(input)),
    }));
    source.text.en = cell('English without Info');
    source.text.de = cell('Deutsch ohne Info');
    f.change({ 'tooltips/140.json': source });
    await pushArmed(f, '2', [140]);
    const retained = () => f.read(translationFallbacksPath).exportWithdrawals[140].Info.retained;
    expect(retained()).toHaveProperty('de');
    const consumer = tooltip(143, 'English secondary reader\nimport secondary from 141');
    consumer.text.de = cell('Deutscher Sekundärleser\nimport secondary from 141');
    f.options.facts[143] = { name: 'Historical secondary reader', type: 'Weapon Perk' };
    f.change({ 'tooltips/143.json': consumer });
    await pushArmed(f, '3', [143]);
    const legacy = (current: LegacyInput, hash: number) =>
      JSON.stringify(JSON.parse(Buffer.from(buildLegacy(current, 'clarity')).toString())[hash].descriptions.de);
    const before = live(f);
    expect(legacy(before, 143)).toContain('Deutsche Zeile');
    expect(formatV2Text(before, 141, 'de')).toContain('Deutscher Haupttext');

    time += translationMaxAge + 1;
    await pushArmed(f, '4', [140]);
    expect(retained()).not.toHaveProperty('de');
    const after = live(f);
    expect(legacy(after, 141)).toContain('English outer');
    expect(formatV2Text(after, 141, 'de')).toContain('English outer');
    expect(legacy(after, 143)).toContain('English secondary reader');
    expect(legacy(after, 143)).toContain('Independent historical English secondary');
    expect(legacy(after, 143)).not.toContain('Deutscher Sekundärleser');
    expect(formatV2Text(after, 143, 'de')).toContain('English secondary reader');
  });

  it.each([false, true])('holds only blocked export withdrawals in a whole publish, English use %s', async (englishUse) => {
    const f = await inPlaceFixture();
    arm(f);
    const { source, reader } = namedReader();
    if (!englishUse) reader.text.en = cell('English does not import Info');
    f.change({ 'tooltips/140.json': source, 'tooltips/142.json': reader });
    await pushArmed(f, '1', [140, 142]);
    f.change({
      'tooltips/140.json': {
        ...source,
        text: { en: cell('Source without Info'), de: cell('Quelle ohne Info') },
      },
      'tooltips/141.json': tooltip(141, 'Independent change'),
    });
    const op = opAt('2', now);
    await f.request([140, 141], op, undefined, {}, 'whole', { tooltips: {}, globals: {} });
    await f.pub.run(false);
    const outcome = f.read(paths(op).log).result;
    expect(outcome).toMatchObject({ status: 'done' });
    expect(formatV2Text(live(f), 141, 'en')).toContain('Independent change');
    if (englishUse) {
      expect(outcome.held).toMatchObject([{
        hash: 140,
        code: 'refused',
        reason: expect.stringMatching(/export Info.*English.*#142/),
      }]);
      expect(f.read(translationFallbacksPath).exportWithdrawals).toBeUndefined();
    } else {
      expect(outcome.held).toBeUndefined();
      expect(f.read(translationFallbacksPath).exportWithdrawals[140].Info.retained)
        .toHaveProperty('de.main', expect.stringContaining('Deutsche Zeile'));
      expect(formatV2Text(live(f), 142, 'de')).toContain('Deutsche Zeile');
    }
  });

  it.each([1, 2])('completes only the signed lane when a translator clears %s pending uses', async (count) => {
    const f = await inPlaceFixture();
    arm(f);
    const { source, reader } = namedReader();
    source.text.fr = cell('Source\nexport Info (\nLigne française\n)');
    reader.text.en = cell('English no longer uses the export');
    reader.text.fr = cell('Introduction française\nimport Info from 140');
    const readers = count === 1 ? [reader] : [reader, {
      ...reader, hash: 141, text: structuredClone(reader.text),
    }];
    f.change({
      'tooltips/140.json': source,
      ...Object.fromEntries(readers.map((doc) => [`tooltips/${doc.hash}.json`, doc])),
    });
    await pushArmed(f, '1', [140, ...readers.map(({ hash }) => hash)]);
    const removed = { ...source, text: {
      ...source.text,
      en: cell('English source without Info'),
    } };
    f.change({ 'tooltips/140.json': removed });
    await pushArmed(f, '2', [140]);
    const frenchBefore = live(f).perks[142];
    for (const doc of readers) doc.text.de = cell('Deutsche Einleitung ohne Info');
    f.change(Object.fromEntries(readers.map((doc) => [`tooltips/${doc.hash}.json`, doc])));
    const summary = await bundleTranslations(f.pub, f.current(), f.pub.head(f.options.liveBranch), {
      140: removed, ...Object.fromEntries(readers.map((doc) => [doc.hash, doc])),
    });
    const rows = readers.map(({ hash }) => {
      const row = summary.lanes.de?.find((row) => row.kind === 'tooltip' && row.hash === hash);
      if (row?.status !== 'ready' || row.kind !== 'tooltip')
        throw new Error(`Expected German cleanup to be ready: ${JSON.stringify(row)}`);
      return {
        kind: 'tooltip' as const, hash, lang: 'de' as const,
        expected: row.expected, english: row.english, before: row.before, effects: row.effects,
        expectedEnglishFallback: row.englishFallback,
      };
    });
    const request = {
      kind: 'push' as const,
      scope: 'translations' as const,
      opId: opAt('3', now),
      repo: f.options.repo,
      dataBranch: f.options.dataBranch,
      liveBranch: f.options.liveBranch,
      requester: { id: 2, login: 'translator' },
      createdAt: new Date(now).toISOString(),
      rows,
    };
    const payload = stableStringify({
      ...request, intentDigest: await translationPublishIntentDigest(request),
    });
    f.change({ [paths(request.opId).request]: { payload, sig: f.sign(payload) } });
    await f.pub.run(false);
    expect(f.read(paths(request.opId).log).result).toMatchObject({ status: 'done' });
    expect(f.read(translationFallbacksPath).exportWithdrawals[140].Info.retained).toEqual({
      fr: {
        main: expect.stringContaining('Ligne française'),
        secondary: expect.stringContaining('Ligne française'),
      },
    });
    for (const { hash } of readers)
      expect(formatV2Text(live(f), hash, 'de')).toContain('Deutsche Einleitung ohne Info');
    expect(live(f).perks[142]).toMatchObject({
      editor: { fr: 'editor' in frenchBefore ? frenchBefore.editor.fr : undefined },
    });
  });

  it('retaining a translated export declared with a local variable', async () => {
    const f = await inPlaceFixture();
    arm(f);
    const { source, reader } = namedReader();
    source.text.de = cell('Deutsche Quelle\nvar Beta = 35\nexport Info (\nDeutscher Wert #Beta\n)');
    reader.text.en = cell('English introduction without Info');
    f.change({ 'tooltips/140.json': source, 'tooltips/142.json': reader });
    await pushArmed(f, '1', [140, 142]);
    expect(formatV2Text(live(f), 142, 'de')).toContain('Deutscher Wert 35');
    expect(Buffer.from(buildLegacy(live(f), 'clarity')).toString()).toContain('Deutscher Wert 35');
    const changed = { ...source, text: {
      en: cell('English source without Info'),
      de: cell('Deutsche Quelle ohne Info und mit anderer lokaler Zahl'),
    } };
    f.change({ 'tooltips/140.json': changed });
    await pushArmed(f, '2', [140]);
    const v2 = formatV2Text(live(f), 142, 'de');
    const legacy = Buffer.from(buildLegacy(live(f), 'clarity')).toString();
    expect(v2).toContain('Deutscher Wert 35');
    expect(legacy).toContain('Deutscher Wert 35');
    expect(v2).not.toContain('Deutscher Wert 80');
    expect(legacy).not.toContain('Deutscher Wert 80');
  });

  it('clock starts when an older saved English export removal first publishes', async () => {
    const f = await inPlaceFixture();
    arm(f);
    const { source, reader } = namedReader();
    const previousEnglish = new Date(now - 130 * 86400000).toISOString();
    const savedWithdrawal = new Date(now - 100 * 86400000).toISOString();
    source.text.en!.updatedAt = previousEnglish;
    source.text.de!.sourceUpdatedAt = previousEnglish;
    reader.text.en = cell('English introduction without Info');
    f.change({ 'tooltips/140.json': source, 'tooltips/142.json': reader });
    await pushArmed(f, '1', [140, 142]);
    expect(formatV2Text(live(f), 142, 'de')).toContain('Deutsche Zeile');
    const changed = { ...source,
      text: { ...source.text, en: { ...cell('English source without Info'), updatedAt: savedWithdrawal } },
      englishSuccessors: { [previousEnglish]: savedWithdrawal },
    };
    f.change({ 'tooltips/140.json': changed });
    const op = opAt('2', now);
    await f.request([140], op, undefined, {}, undefined, { tooltips: { 140: ['de'] }, globals: {} }, now);
    await f.pub.run(false);
    const outcome = f.read(paths(op).log).result;
    expect(outcome).toMatchObject({ status: 'done' });
    expect(f.read(translationFallbacksPath).exportWithdrawals[140].Info.withdrawnAt).toBe(now);
    expect({ v2: formatV2Text(live(f), 142, 'de').includes('Deutsche Zeile'), legacy: Buffer.from(buildLegacy(live(f), 'clarity')).toString().includes('Deutsche Zeile') }).toEqual({ v2: true, legacy: true });
  });

  it.each(['unused', 'also read'])('does not expire direct readers when retargeting an alias that is %s', async (uses) => {
    const f = await inPlaceFixture();
    arm(f);
    let time = now;
    f.options.now = () => time;
    const { source, reader } = namedReader();
    reader.text.en = cell('English does not import Info');
    f.options.aliases = { 999: { to: 140, kind: 'sandbox' } };
    f.options.facts[999] = { name: 'Alias', type: 'Weapon Perk' };
    const aliasReader = tooltip(143, 'English does not import Info');
    aliasReader.text.de = cell('Deutsche Einleitung\nimport Info from 999');
    const sharedRead = uses === 'also read';
    if (sharedRead) f.options.facts[143] = { name: 'Alias reader', type: 'Weapon Perk' };
    f.change({
      'tooltips/140.json': source,
      'tooltips/142.json': reader,
      ...(sharedRead && { 'tooltips/143.json': aliasReader }),
    });
    await pushArmed(f, '1', sharedRead ? [140, 142, 143] : [140, 142]);
    source.text.en = cell('English source without Info');
    f.change({ 'tooltips/140.json': source });
    await pushArmed(f, '2', [140]);
    const withdrawal = () => f.read(translationFallbacksPath).exportWithdrawals[140].Info;
    const rendered = () => {
      const input = live(f);
      const legacy = JSON.parse(Buffer.from(buildLegacy(input, 'clarity')).toString());
      return {
        v2: formatV2Text(input, 142, 'de'),
        legacy: JSON.stringify(legacy[142].descriptions.de),
      };
    };
    const before = withdrawal();
    const beforeRendered = rendered();
    expect(before.retained).toHaveProperty('de');
    expect(beforeRendered.v2).toContain('Deutsche Zeile');
    expect(beforeRendered.legacy).toContain('Deutsche Zeile');

    time += translationMaxAge + 1;
    f.options.aliases = { 999: { to: 141, kind: 'sandbox' } };
    const replacement = tooltip(141, sharedRead
      ? 'Replacement\nexport Info (\nReplacement line\n)'
      : 'Replacement unrelated to Info');
    if (sharedRead) replacement.text.de = cell('Ersatz\nexport Info (\nNeue Zeile\n)');
    f.change({ 'tooltips/141.json': replacement });
    await pushArmed(f, '3', [141]);
    expect(live(f).perks[999]).toMatchObject({ aliasOf: 141 });
    expect({ withdrawal: withdrawal(), rendered: rendered() })
      .toEqual({ withdrawal: before, rendered: beforeRendered });
    if (sharedRead) expect(formatV2Text(live(f), 143, 'de')).toContain('Neue Zeile');
  });

  it.each(['en', 'de'] as const)('checks nested %s reads for German withdrawal completion', async (lang) => {
    const f = await inPlaceFixture();
    arm(f);
    let time = now;
    f.options.now = () => time;
    const { source, reader } = namedReader();
    reader.text.en = cell('English does not import Info');
    const replacement = tooltip(141, 'Replacement');
    replacement.text.de = cell('Ersatz ohne Import');
    replacement.text[lang] = cell('Replacement\nimport main from 142');
    f.options.aliases = { 999: { to: 140, kind: 'sandbox' } };
    f.options.facts[999] = { name: 'Alias', type: 'Weapon Perk' };
    f.change({
      'tooltips/140.json': source,
      'tooltips/141.json': replacement,
      'tooltips/142.json': reader,
    });
    await pushArmed(f, '1', [140, 141, 142]);
    source.text.en = cell('English source without Info');
    f.change({ 'tooltips/140.json': source });
    await pushArmed(f, '2', [140]);
    const retained = () => f.read(translationFallbacksPath).exportWithdrawals[140].Info.retained;
    const rendered = () => {
      const input = live(f);
      const legacy = JSON.parse(Buffer.from(buildLegacy(input, 'clarity')).toString());
      return {
        v2: formatV2Text(input, 142, 'de'),
        legacy: JSON.stringify(legacy[142].descriptions.de),
      };
    };
    const before = { ledger: retained(), output: rendered() };
    expect(before.ledger).toHaveProperty('de');
    expect(before.output.v2).toContain('Deutsche Zeile');
    expect(before.output.legacy).toContain('Deutsche Zeile');

    time += translationMaxAge + 1;
    f.options.aliases = { 999: { to: 141, kind: 'sandbox' } };
    replacement.text[lang] = cell('Updated replacement\nimport main from 142');
    f.change({ 'tooltips/141.json': replacement });
    await pushArmed(f, '3', [141], lang === 'de' ? { 141: ['de'] } : {});
    expect(live(f).perks[999]).toMatchObject({ aliasOf: 141 });
    const after = { ledger: retained(), output: rendered() };
    if (lang === 'en') {
      expect(after).toEqual(before);
    } else {
      expect(after.ledger).toEqual({});
      expect(after.output.v2).toContain('English does not import Info');
      expect(after.output.legacy).toContain('English does not import Info');
    }
  });

  it('source aliases retargeted to a new tooltip clear their last pending use', async () => {
    const f = await inPlaceFixture();
    arm(f);
    const { source, reader } = namedReader(999);
    reader.text.en = cell('English introduction without Info');
    f.options.aliases = { 999: { to: 140, kind: 'sandbox' } };
    f.options.facts[999] = { name: 'Alias', type: 'Weapon Perk' };
    f.change({ 'tooltips/140.json': source, 'tooltips/142.json': reader });
    await pushArmed(f, '1', [140, 142]);
    f.change({ 'tooltips/140.json': {
      ...source, text: { ...source.text, en: cell('English source without Info') },
    } });
    await pushArmed(f, '2', [140]);
    const replacement = { ...source, hash: 141 };
    f.options.aliases = { 999: { to: 141, kind: 'sandbox' } };
    f.change({ 'tooltips/141.json': replacement });
    await pushArmed(f, '3', [141]);
    expect(live(f).perks[999]).toMatchObject({ aliasOf: 141 });
    expect(f.read(translationFallbacksPath).exportWithdrawals[140].Info.retained).toEqual({});
  });

  type WithdrawalLanguage = 'de' | 'fr' | 'es';
  type WithdrawalCase = {
    label: string;
    select: 'source' | 'direct' | 'nested' | 'other' | 'retarget' | 'first retarget' | 'reader retarget';
    pending?: 'de only' | 'same reader' | 'no French reader';
    when?: 'before' | 'deadline';
    scope?: 'de' | 'fr';
    alias?: 'source' | 'nested' | 'unused' | 'shared' | 'last' | 'mixed' | 'nested away' | 'nested onto';
    outerLanguage?: 'en' | 'fr';
    newLink?: boolean;
    staleDraft?: boolean;
    dependencyFallback?: boolean;
    unselectedDraft?: 'saved' | 'unsaved';
    englishCopy?: boolean;
    removesRead?: boolean;
    extra?: 'names' | 'sources' | 'historical secondary';
    retired?: WithdrawalLanguage[];
  };

  it.each<WithdrawalCase>([
    { label: 'source before its deadline', select: 'source', when: 'before' },
    { label: 'the shared reader at exact equality', select: 'direct', pending: 'same reader', when: 'deadline' },
    { label: 'the source just after its deadline', select: 'source', retired: ['de', 'fr'] },
    { label: 'one direct reader of one pending language', select: 'direct', pending: 'de only', retired: ['de'] },
    { label: 'one direct aliased reader of two pending languages', select: 'direct', alias: 'source', retired: ['de'] },
    { label: 'one direct reader shared by both languages', select: 'direct', pending: 'same reader', retired: ['de', 'fr'] },
    { label: 'a declaration with no French use at withdrawal', select: 'direct', pending: 'no French reader', retired: ['de'] },
    { label: 'selecting the last German reader to remove its import before the deadline', select: 'direct', when: 'before', removesRead: true, retired: ['de'] },
    { label: 'the last selected German reader falls back for an independent dependency', select: 'direct', when: 'before', dependencyFallback: true, retired: ['de'] },
    { label: 'a German nested reader with a separate French reader', select: 'nested', retired: ['de'] },
    { label: 'a German nested reader through an alias with a separate French reader', select: 'nested', alias: 'nested', retired: ['de'] },
    { label: 'a newly selected German nested reader before the deadline', select: 'nested', newLink: true, when: 'before' },
    { label: 'a newly selected German nested reader at the deadline through an unchanged alias', select: 'nested', newLink: true, alias: 'nested', when: 'deadline' },
    { label: 'a newly selected German nested reader after the deadline keeps existing readers German', select: 'nested', newLink: true },
    { label: 'a new German path through an alias concurrently retargeted away (P1a)', select: 'nested', newLink: true, alias: 'nested away' },
    { label: 'a new German path through an alias concurrently retargeted onto the path', select: 'nested', newLink: true, alias: 'nested onto' },
    { label: 'a stale draft with a new German nested import (P1b)', select: 'nested', newLink: true, staleDraft: true },
    { label: 'a stale draft with an existing published German path', select: 'nested', staleDraft: true, retired: ['de'] },
    { label: 'a saved but unselected new German path', select: 'other', newLink: true, unselectedDraft: 'saved' },
    { label: 'an unsaved new German path', select: 'other', newLink: true, unselectedDraft: 'unsaved' },
    { label: 'an English-only nested link and a missing German cell', select: 'nested', outerLanguage: 'en' },
    { label: 'an English-only nested link copied into an English-flagged German cell', select: 'nested', outerLanguage: 'en', englishCopy: true },
    { label: 'a French-only link to a German reader', select: 'nested', outerLanguage: 'fr' },
    { label: 'an unrelated tooltip with two pending languages', select: 'other' },
    { label: 'retargeting an unused alias', select: 'retarget', alias: 'unused' },
    { label: 'retargeting an alias with a second direct reader in the same language', select: 'retarget', alias: 'shared' },
    { label: 'retargeting the last French use before the deadline', select: 'retarget', alias: 'last', when: 'before', retired: ['fr'] },
    { label: 'keeping related German and removing the last French use before the deadline', select: 'retarget', alias: 'mixed', when: 'before', retired: ['fr'] },
    { label: 'retiring German, removing the last French use, and leaving Spanish pending in one publish', select: 'retarget', alias: 'mixed', retired: ['de', 'fr'] },
    { label: 'a German translation publish on a reader shared with French', select: 'direct', pending: 'same reader', scope: 'de', retired: ['de'] },
    { label: 'a French translation publish on a German-only reader', select: 'direct', scope: 'fr' },
    { label: 'two withdrawn names on the same source', select: 'direct', extra: 'names', retired: ['de'] },
    { label: 'two withdrawn sources, with a related reader for only one', select: 'direct', extra: 'sources', retired: ['de'] },
    { label: 'independent historical secondaries in two languages', select: 'nested', extra: 'historical secondary', retired: ['de'] },
    { label: 'a retarget alongside the first withdrawal from its new target', select: 'first retarget', alias: 'last' },
    { label: 'a selected old reader retargeted away from a pending expired export', select: 'reader retarget', alias: 'source', retired: ['de'] },
  ])('publishes the named withdrawal matrix for $label', async (scenario) => {
    const f = await inPlaceFixture();
    arm(f);
    let time = now;
    f.options.now = () => time;
    const { select, pending, scope, alias, outerLanguage, extra, retired = [] } = scenario;
    const firstRetarget = select === 'first retarget';
    const readerRetarget = select === 'reader retarget';
    const retarget = select === 'retarget' || firstRetarget || readerRetarget;
    const nestedRetarget = alias === 'nested away' || alias === 'nested onto';
    const nestedAlias = nestedRetarget || alias === 'nested';
    const declaration = (name: string, marker: string) => `export hidden ${name} (\n${marker}\n)`;
    const marker = (name: string, lang: Lang, hash: number) => `Line${name}${lang}${hash}`;
    const names = extra === 'names' ? ['Info', 'Note'] : ['Info'];
    const lanes: WithdrawalLanguage[] = pending === 'de only' ? ['de'] : ['de', 'fr'];
    if (alias === 'mixed') lanes.push('es');
    const makeSource = (hash: number, labels: string[]) => {
      const source = tooltip(hash, `LineSourceen${hash}`);
      for (const lang of ['en', ...lanes] as const)
        source.text[lang] = cell([`LineSource${lang}${hash}`, ...labels.map((name) =>
          declaration(name, marker(name, lang, hash)))].join('\n'));
      return source;
    };
    const source = makeSource(140, names);
    const outer = retarget ? makeSource(141, ['Info']) : tooltip(141, 'LineOuteren141');
    const unrelated = tooltip(147, 'LineOtheren147');
    const newTarget = tooltip(148, 'LineTargeten148');
    const german = tooltip(142, 'LineReaderen142');
    const french = pending === 'same reader' ? german : tooltip(143, 'LineReaderen143');
    const spanish = tooltip(144, 'LineReaderen144');
    const aliasReader = tooltip(146, 'LineReaderen146');
    const readers: { doc: Tooltip; lang: WithdrawalLanguage; target: number; source: number; name: string }[] = [];
    const addRead = (doc: Tooltip, lang: WithdrawalLanguage, target: number, name = 'Info', sourceHash = 140) => {
      doc.text[lang] = cell(`LineReader${lang}${doc.hash}\nimport ${name} from ${target}`);
      readers.push({ doc, lang, target, source: sourceHash, name });
    };
    addRead(german, 'de', alias === 'source' || firstRetarget ? 999 : 140);
    if (lanes.includes('fr') && pending !== 'no French reader' && !firstRetarget)
      addRead(french, 'fr', alias === 'last' || alias === 'mixed' ? 999 : 140, names.at(-1));
    if (alias === 'shared') addRead(aliasReader, 'de', 999);
    if (alias === 'mixed') addRead(spanish, 'es', 140);
    if (extra === 'names') addRead(aliasReader, 'de', 140, 'Note');
    const sources = [source];
    const docs = new Map([source, outer, ...readers.map(({ doc }) => doc)].map((doc) => [doc.hash, doc]));
    if (scenario.unselectedDraft || scenario.dependencyFallback) docs.set(unrelated.hash, unrelated);
    if (nestedRetarget) {
      docs.set(unrelated.hash, unrelated);
      unrelated.text.de = cell('LineOtherde147');
    }
    if (alias === 'nested onto') docs.set(newTarget.hash, newTarget);
    if (extra === 'sources') {
      const other = makeSource(145, ['Info']);
      sources.push(other);
      addRead(aliasReader, 'fr', 145, 'Info', 145);
      docs.set(145, other);
      docs.set(146, aliasReader);
    }
    const addNestedRead = () => {
      const lang = outerLanguage ?? 'de';
      const text = `LineOuter${lang}141\nimport main from ${nestedAlias ? 999 : 142}`;
      outer.text[lang] = cell(outer.text[lang] ? `${outer.text[lang].text}\n${text}` : text);
    };
    if ((select === 'nested' && !scenario.newLink) || alias === 'mixed') addNestedRead();
    if (alias) {
      f.options.aliases = { 999: { to: alias === 'nested onto' ? unrelated.hash : nestedAlias ? 142 : 140, kind: 'sandbox' } };
      f.options.facts[999] = { name: 'Alias', type: 'Weapon Perk' };
    }
    for (const hash of docs.keys()) f.options.facts[hash] = { name: String(hash), type: 'Weapon Perk' };
    if (scope === 'fr') {
      const permissions = f.read('config/permissions.json');
      permissions.users['2'].languages.push('fr');
      f.change({ 'config/permissions.json': permissions });
      german.text.fr = cell('LineReaderfr142');
    }
    if (scenario.staleDraft) {
      const stamp = new Date(now - 2000).toISOString();
      outer.text.en!.updatedAt = stamp;
      outer.text.de = { ...(outer.text.de ?? cell('LineOuterde141')), updatedAt: stamp, sourceUpdatedAt: stamp };
    }
    const save = (...saved: Tooltip[]) =>
      f.change(Object.fromEntries(saved.map((doc) => [`tooltips/${doc.hash}.json`, doc])));
    save(...docs.values());
    await pushArmed(f, '1', [...docs.keys()], outerLanguage === 'fr' ? { 141: ['fr'] } : {});

    const withdraw = (doc: Tooltip) => {
      for (const lang of ['en', ...lanes] as const) doc.text[lang] = cell(`LineSource${lang}${doc.hash}`);
    };
    const ledger = () => f.pub.read<TranslationFallbacks>(f.current(), translationFallbacksPath)?.exportWithdrawals ?? {};
    if (!firstRetarget) {
      sources.forEach(withdraw);
      save(...sources);
      await pushArmed(f, '2', sources.map(({ hash }) => hash));
      for (const { hash } of sources) {
        const labels = hash === 140 ? names : ['Info'];
        for (const name of labels) {
          const languages = readers.filter((read) => read.source === hash && read.name === name).map(({ lang }) => lang);
          expect(ledger()[hash][name]).toEqual({ withdrawnAt: now, retained: Object.fromEntries(languages.map((lang) => {
            const block = declaration(name, marker(name, lang, hash));
            return [lang, { main: block, secondary: block }];
          })) });
        }
      }
    }

    if (scenario.englishCopy || extra === 'historical secondary') {
      const input = live(f);
      const editorOf = (hash: number) => {
        const row = input.perks[hash];
        if (!('editor' in row)) throw new Error(`Missing editor for ${hash}`);
        return row.editor;
      };
      if (scenario.englishCopy) {
        const editor = editorOf(141);
        editor.de = { ...editor.en!, englishFallback: true };
      } else {
        for (const { doc, lang } of readers) {
          const editor = editorOf(doc.hash);
          editor.en!.secondary = `LineHistoricen${doc.hash}`;
          editor[lang]!.secondary = `LineHistoric${lang}${doc.hash}\nimport Info from 140`;
        }
      }
      const parent = f.git.head(L)!;
      f.git.cas(L, parent, f.git.commit(parent, {
        ...f.git.tree(parent), 'liveDescriptions.json': f.git.writeBlob(encode(input)),
      }));
    }

    const before = firstRetarget ? {} : ledger();
    const previousInput = live(f);
    if (!firstRetarget)
      time += translationMaxAge + (scenario.when === 'before' ? -1 : scenario.when === 'deadline' ? 0 : 1);
    const selected = select === 'source' ? source : select === 'direct' ? german
      : scenario.unselectedDraft ? unrelated : outer;
    if (retarget) f.options.aliases = { 999: { to: outer.hash, kind: 'sandbox' } };
    if (nestedRetarget)
      f.options.aliases = { 999: { to: alias === 'nested away' ? unrelated.hash : newTarget.hash, kind: 'sandbox' } };
    if (firstRetarget) withdraw(outer);
    if (scenario.newLink) addNestedRead();
    if (alias === 'nested onto') newTarget.text.de = cell('LineTargetde148\nimport main from 142');
    if (scenario.staleDraft) {
      const old = outer.text.en!.updatedAt;
      const current = new Date(now).toISOString();
      outer.text.de!.sourceUpdatedAt = old;
      outer.text.en!.updatedAt = current;
      outer.englishSuccessors = { [old]: current };
    }
    if (scenario.removesRead) german.text.de = cell(`LineReaderde${german.hash}`);
    if (scenario.dependencyFallback) german.text.de = cell(`${german.text.de!.text}\nimport main from ${unrelated.hash}`);
    const edit = (doc: Tooltip, lang: Lang) => {
      doc.text[lang] = cell(`${doc.text[lang]?.text ?? ''}\nLineEdit${lang}${doc.hash}`.trimStart());
    };
    edit(selected, scope ?? (select === 'direct' ? 'de' : outerLanguage ?? 'en'));
    if (scenario.staleDraft) outer.text.en!.updatedAt = new Date(now).toISOString();
    if (firstRetarget || readerRetarget) edit(german, 'de');
    const picked = firstRetarget || readerRetarget ? [outer, german]
      : alias === 'nested away' ? [outer, unrelated]
      : alias === 'nested onto' ? [outer, newTarget] : [selected];
    save(...picked);
    if (scenario.unselectedDraft === 'saved') save(outer);

    const sourceCommit = f.pub.head(f.options.dataBranch);
    const scoped = scope && await bundleTranslations(f.pub, f.current(), f.pub.head(f.options.liveBranch),
      Object.fromEntries(docs));
    f.pub.bundle(scoped ? { sourceCommit, value: scoped } : undefined);
    const bundle = f.pub.read<EditorData['bundle']>(f.git.tree(f.pub.head('editor-data-bundle')), 'bundle.json')!;
    const review: EditorData = { ...presentGeneratorCatalog([], {}), aliases: f.options.aliases, bundle };
    const selectedHashes = new Set(picked.map(({ hash }) => hash));
    const ready = scope ? scoped && scoped.lanes[scope]?.find((row) => row.kind === 'tooltip' && row.hash === selected.hash) : undefined;
    const markers = (value: string) => value.match(/Line[A-Za-z]+\d+/g) ?? [];
    const next = picked.flatMap((doc) => (scope ? [scope] : ['en', ...lanes] as const).map((lang) => {
      const lane = scope && laneEntries(review, [scope], new Set()).find(({ lane }) => lane.hash === doc.hash);
      const rendered = lane
        ? laneComparison(review, lane, f.read(`live/tooltips/${doc.hash}.json`)).after
        : publishedCell(review, doc, lang, 'next', selectedHashes, time);
      const globals = publishedGlobals({ variables: '', titles: '' }, review, rendered.language, 'next',
        selectedHashes, doc.hash, time);
      return { doc, lang, language: rendered.language, lines: markers(JSON.stringify(parseMarkup(rendered.text, globals).lines)) };
    }));
    if (scope) {
      if (ready?.status !== 'ready' || ready.kind !== 'tooltip')
        throw new Error(`Expected ${scope} ready: ${JSON.stringify(ready)}`);
      const request = {
        kind: 'push' as const, scope: 'translations' as const, opId: opAt('3', time),
        repo: f.options.repo, dataBranch: f.options.dataBranch, liveBranch: f.options.liveBranch,
        requester: { id: 2, login: 'translator' }, createdAt: new Date(time).toISOString(),
        rows: [{ kind: 'tooltip' as const, hash: selected.hash, lang: scope, expected: ready.expected,
          english: ready.english, before: ready.before, effects: ready.effects,
          expectedEnglishFallback: ready.englishFallback }],
      };
      const payload = stableStringify({ ...request, intentDigest: await translationPublishIntentDigest(request) });
      f.change({ [paths(request.opId).request]: { payload, sig: f.sign(payload) } });
      await f.pub.run(false);
      expect(f.read(paths(request.opId).log).result).toMatchObject({ status: 'done' });
    } else {
      const fallback: FallbackReview['tooltips'] = {};
      for (const { doc, lang, language } of next)
        if (lang !== 'en' && doc.text[lang] && language === 'en') (fallback[doc.hash] ??= []).push(lang);
      await pushArmed(f, '3', [...selectedHashes], fallback);
    }

    const expected = structuredClone(before);
    if (firstRetarget) {
      const block = declaration('Info', marker('Info', 'de', 141));
      expected[141] = { Info: { withdrawnAt: now, retained: { de: { main: block, secondary: block } } } };
    } else {
      for (const lang of retired) delete expected[140].Info.retained[lang];
    }
    const input = live(f);
    if (retarget || nestedRetarget)
      expect(input.perks[999]).toMatchObject({ aliasOf: alias === 'nested away' ? unrelated.hash
        : alias === 'nested onto' ? newTarget.hash : outer.hash });
    expect(ledger()).toEqual(expected);
    for (const { hash } of firstRetarget ? [outer] : sources) {
      const row = input.perks[hash];
      if (!('editor' in row)) throw new Error(`Missing source ${hash}`);
      for (const lang of lanes) {
        for (const name of hash === 140 ? names : ['Info']) {
          const block = expected[hash][name].retained[lang];
          for (const part of ['main', 'secondary'] as const) {
            const hidden = row.editor[lang]?.[part] ?? '';
            if (block?.[part]) expect(hidden).toContain(block[part]);
            else expect(hidden).not.toMatch(new RegExp(`^export (?:hidden )?${name} \\(`, 'm'));
          }
        }
      }
    }

    const legacy = JSON.parse(Buffer.from(buildLegacy(input, 'clarity')).toString());
    const legacyText = (hash: number, lang: Lang) => JSON.stringify(legacy[hash].descriptions[lang]);
    for (const { doc, lang, target, name, source: hash } of readers) {
      const redirected = target === 999 && retarget;
      const cleanup = scenario.removesRead && doc === german && lang === 'de';
      const fallback = !redirected && !cleanup && hash === 140 && name === 'Info' && retired.includes(lang);
      const imported = marker(name, lang, redirected ? 141 : hash);
      const line = fallback ? `LineReaderen${doc.hash}` : cleanup ? `LineReaderde${doc.hash}` : imported;
      for (const rendered of [legacyText(doc.hash, lang), formatV2Text(input, doc.hash, lang)]) {
        expect(rendered).toContain(line);
        if (fallback || cleanup) expect(rendered).not.toContain(imported);
      }
      if (extra === 'historical secondary') {
        const previous = previousInput.perks[doc.hash];
        const row = input.perks[doc.hash];
        if (!('editor' in previous) || !('editor' in row)) throw new Error(`Missing reader ${doc.hash}`);
        expect(row.editor[lang]?.secondary).toBe(fallback ? previous.editor.en?.secondary : previous.editor[lang]?.secondary);
      }
    }
    for (const { doc, lang, language, lines } of next) {
      if (!doc.text[lang]) continue;
      const row = input.perks[doc.hash];
      if (!('editor' in row)) throw new Error(`Missing published selection ${doc.hash}`);
      expect(row.editor[lang]?.englishFallback ? 'en' : lang).toBe(language);
      expect(markers(formatV2Text(input, doc.hash, lang))).toEqual(lines);
      expect(markers(legacyText(doc.hash, lang))).toEqual(lines);
    }
    if (alias === 'nested away') {
      expect(formatV2Text(input, outer.hash, 'de')).toContain('LineOtherde147');
      expect(legacyText(outer.hash, 'de')).toContain('LineOtherde147');
    }
    if (select === 'nested' && scenario.newLink && alias !== 'nested away') {
      const expectedLanguage = scenario.when ? 'de' : 'en';
      expect(next.find(({ doc, lang }) => doc === outer && lang === 'de')?.language)
        .toBe(expectedLanguage);
    }
  });

  it('retains a global for a never-published reader in its first withdrawal', async () => {
    const f = await inPlaceFixture();
    arm(f);
    f.change({ 'tooltips/141.json': tooltip(141, 'English control') });
    await pushArmed(f, '0', [141]);
    f.options.facts[145] = { name: 'New reader', type: 'Weapon Perk' };
    expect(live(f).perks[145]).toBeUndefined();
    const reader = tooltip(145, 'English without Beta');
    reader.text.de = cell('Wert #Beta');
    delete f.entry.definitions.en;
    f.change({ 'tooltips/145.json': reader, [f.entryPath]: f.entry });
    const row = pending(f).find(({ id }) => id === f.entry.id)!;
    const bundle = f.pub.read<EditorData['bundle']>(f.git.tree(f.pub.head('editor-data-bundle')), 'bundle.json')!;
    const review = { ...presentGeneratorCatalog([], {}), aliases: f.options.aliases, bundle };
    const next = publishedCell(review, reader, 'de', 'next', new Set([145, globalKey(row.id)]), now);
    expect(next).toEqual({ text: 'Wert 80', language: 'de' });
    await pushArmed(f, '1', [145], {}, selection(row));
    expect(f.read(translationFallbacksPath).globalWithdrawals[f.entry.id]).toMatchObject({
      withdrawnAt: now, languages: ['de'],
    });
    const input = live(f);
    const legacy = JSON.parse(Buffer.from(buildLegacy(input, 'clarity')).toString());
    expect(JSON.stringify(legacy[145].descriptions.de)).toContain('Wert 80');
    expect(formatV2Text(input, 145, 'de')).toContain('Wert 80');
  });

  it.each([
    { label: 'a related German tooltip after the deadline', existing: true, offset: 1, remaining: ['fr'], language: 'en' },
    { label: 'a new German tooltip at the deadline', existing: false, offset: 0, remaining: ['de', 'fr'], language: 'de' },
    { label: 'a new German tooltip after the deadline', existing: false, offset: 1, remaining: ['de', 'fr'], language: 'en' },
    { label: 'a related nested German tooltip after the deadline', existing: true, nested: true, offset: 1, remaining: ['fr'], language: 'en' },
    { label: 'a new nested German tooltip after the deadline', existing: false, nested: true, offset: 1, remaining: ['de', 'fr'], language: 'en' },
  ])('publishes the shared global withdrawal matrix for $label', async (scenario) => {
    const f = await inPlaceFixture();
    arm(f);
    let time = now;
    f.options.now = () => time;
    const german = tooltip(141, 'LineReaderen141');
    german.text.de = cell('LineReaderde141 #Beta');
    const french = tooltip(142, 'LineReaderen142');
    french.text.fr = cell('LineReaderfr142 #Beta');
    const added = tooltip(140, 'LineReaderen140');
    added.text.de = cell(scenario.existing && scenario.nested ? 'LineReaderde140\nimport main from 141' : 'LineReaderde140');
    f.entry.definitions.fr = { ...f.entry.definitions.de!, body: '95', provenance: undefined };
    const global = () => pending(f).find(({ id }) => id === f.entry.id)!;
    const catalogPath = 'globals/live/converter-v2-test.json';
    const save = (...docs: Tooltip[]) => f.change(Object.fromEntries(
      docs.map((doc) => [`tooltips/${doc.hash}.json`, doc]),
    ));
    f.change({ [f.entryPath]: f.entry });
    save(added, german, french);
    await pushArmed(f, '1', [140, 141, 142], {}, selection(global()));
    delete f.entry.definitions.en;
    f.change({ [f.entryPath]: f.entry });
    await pushArmed(f, '2', [], {}, selection(global()));
    const withdrawal = () => f.read(translationFallbacksPath).globalWithdrawals[f.entry.id];
    expect(withdrawal()).toMatchObject({ withdrawnAt: now, languages: ['de', 'fr'] });
    const before = live(f);
    const legacy = (current: LegacyInput, hash: number, lang: Lang) =>
      JSON.stringify(JSON.parse(Buffer.from(buildLegacy(current, 'clarity')).toString())[hash].descriptions[lang]);
    time += translationMaxAge + scenario.offset;
    const chosen = scenario.existing && !scenario.nested ? german : added;
    const usage = scenario.nested ? '\nimport main from 141' : ' #Beta';
    chosen.text.de = cell(`LineReaderde${chosen.hash}${usage}\nLineEditedde${chosen.hash}`);
    save(chosen);
    f.pub.bundle();
    const bundle = f.pub.read<EditorData['bundle']>(f.git.tree(f.pub.head('editor-data-bundle')), 'bundle.json')!;
    const review: EditorData = { ...presentGeneratorCatalog([], {}), aliases: f.options.aliases, bundle };
    const next = publishedCell(review, chosen, 'de', 'next', new Set([chosen.hash]), time);
    expect(next.language).toBe(scenario.language);
    await pushArmed(f, '3', [chosen.hash], next.language === 'en' ? { [chosen.hash]: ['de'] } : {});
    expect(withdrawal()).toMatchObject({ withdrawnAt: now, languages: scenario.remaining });
    const catalog = f.read(catalogPath).store.entries.find(({ id }: { id: string }) => id === f.entry.id);
    expect(Object.keys(catalog.definitions)).toEqual(scenario.remaining);
    const after = live(f);
    const line = `LineReader${next.language}${chosen.hash}`;
    expect(legacy(after, chosen.hash, 'de')).toContain(line);
    expect(formatV2Text(after, chosen.hash, 'de')).toContain(line);
    for (const [hash, lang] of [[german.hash, 'de'], [french.hash, 'fr']] as const) {
      if (hash === chosen.hash) continue;
      if (lang === 'de' && scenario.existing) {
        expect(legacy(after, hash, lang)).toContain('LineReaderen141');
        expect(formatV2Text(after, hash, lang)).toContain('LineReaderen141');
      } else {
        expect(legacy(after, hash, lang)).toBe(legacy(before, hash, lang));
        expect(formatV2Text(after, hash, lang)).toBe(formatV2Text(before, hash, lang));
      }
    }
  });

  it('retires a global when its last reader falls back through another dependency', async () => {
    const f = await inPlaceFixture();
    arm(f);
    let time = now;
    f.options.now = () => time;
    const reader = tooltip(141, 'English reader');
    reader.text.de = cell('Wert #Beta');
    const dependency = tooltip(142, 'English-only dependency');
    f.change({ 'tooltips/141.json': reader, 'tooltips/142.json': dependency });
    await pushArmed(f, '1', [141, 142]);
    delete f.entry.definitions.en;
    f.change({ [f.entryPath]: f.entry });
    const row = pending(f).find(({ id }) => id === f.entry.id)!;
    await pushArmed(f, '2', [], {}, selection(row));
    const withdrawal = () => f.read(translationFallbacksPath).globalWithdrawals[f.entry.id];
    expect(withdrawal()).toMatchObject({ withdrawnAt: now, languages: ['de'] });

    time += translationMaxAge - 1;
    reader.text.de = cell('Wert #Beta\nimport main from 142');
    f.change({ 'tooltips/141.json': reader });
    f.pub.bundle();
    const bundle = f.pub.read<EditorData['bundle']>(f.git.tree(f.pub.head('editor-data-bundle')), 'bundle.json')!;
    const review = { ...presentGeneratorCatalog([], {}), aliases: f.options.aliases, bundle };
    expect(publishedCell(review, reader, 'de', 'next', new Set([141]), time).language).toBe('en');
    await pushArmed(f, '3', [141], { 141: ['de'] });
    const input = live(f);
    const legacy = JSON.parse(Buffer.from(buildLegacy(input, 'clarity')).toString());
    expect(JSON.stringify(legacy[141].descriptions.de)).toContain('English reader');
    expect(formatV2Text(input, 141, 'de')).toContain('English reader');
    expect(withdrawal()).toMatchObject({ withdrawnAt: now, languages: [] });
  });

  it.each([
    { row: 1, language: 'en', initialUse: true, cleanup: false, accepted: false },
    { row: 2, language: 'en', initialUse: true, cleanup: true, accepted: true },
    { row: 3, language: 'en', initialUse: false, cleanup: false, accepted: true },
    { row: 4, language: 'de', initialUse: true, cleanup: false, accepted: false },
    { row: 5, language: 'de', initialUse: true, cleanup: true, accepted: true },
    { row: 17, language: 'en', initialUse: false, cleanup: false, accepted: true },
    { row: 18, language: 'en', initialUse: false, cleanup: false, accepted: true },
  ] as const)('publishes source transition matrix row $row', async ({
    row, language, initialUse, cleanup, accepted,
  }) => {
    const f = await inPlaceFixture();
    const armed = row !== 18;
    if (armed) arm(f);
    let time = now;
    f.options.now = () => time;
    const { source, reader } = namedReader();
    const original = structuredClone(source);
    if (language === 'de' || !initialUse) reader.text.en = cell('English without a use');
    if (row === 3 || !armed) reader.text.de = cell('Deutsch ohne Import');
    const save = (...docs: Tooltip[]) => f.change(Object.fromEntries(
      docs.map((doc) => [`tooltips/${doc.hash}.json`, doc]),
    ));
    const publish = async (id: string, hashes: number[], status = 'done') => {
      const op = opAt(id, time);
      await f.request(hashes, op, undefined, {}, undefined,
        armed ? { tooltips: {}, globals: {} } : undefined, time);
      await f.pub.run(false);
      expect(f.read(paths(op).log).result).toMatchObject({ status });
    };
    const outcomes = (input: LegacyInput, hash: number, lang: Lang) => [
      JSON.stringify(JSON.parse(Buffer.from(buildLegacy(input, 'clarity')).toString())[hash].descriptions[lang]),
      formatV2Text(input, hash, lang),
    ];
    const pending = () => f.pub.read<TranslationFallbacks>(f.current(), translationFallbacksPath)
      ?.exportWithdrawals?.[140]?.Info;
    save(source, reader);
    await publish('1', [140, 142]);
    const previous = live(f);
    source.text[language] = cell(language === 'en' ? 'English without Info' : 'Deutsch ohne Info');
    if (cleanup) reader.text[language] = cell(language === 'en' ? 'English cleaned up' : 'Deutsch aufgeräumt');
    save(source, ...(cleanup ? [reader] : []));
    await publish('2', cleanup ? [140, 142] : [140], accepted ? 'done' : 'rejected');
    if (accepted && armed && language === 'en') {
      const entry = pending();
      expect(entry?.withdrawnAt).toBe(now);
      expect(Object.keys(entry?.retained ?? {})).toEqual(row === 3 ? [] : ['de']);
    } else {
      expect(pending()).toBeUndefined();
    }
    if (!accepted) {
      const message = f.read(paths(opAt('2', time)).log).result.error;
      expect(message).toMatch(language === 'en' ? /English.*#142/ : /German.*#142/);
      expect(outcomes(live(f), 142, language)).toEqual(outcomes(previous, 142, language));
    } else {
      const expected = row === 2 ? 'English cleaned up'
        : row === 5 ? 'Deutsch aufgeräumt' : 'English without a use';
      for (const rendered of outcomes(live(f), 142, language)) expect(rendered).toContain(expected);
      const sourceRow = live(f).perks[140];
      if (!('editor' in sourceRow)) throw new Error('Missing published source');
      expect(sourceRow.editor[language]?.main).not.toContain('export Info');
    }
    if (row === 17) {
      time += translationMaxAge + 1;
      save(original, reader);
      f.pub.bundle();
      const bundle = f.pub.read<EditorData['bundle']>(f.git.tree(f.pub.head('editor-data-bundle')), 'bundle.json')!;
      const review: EditorData = { ...presentGeneratorCatalog([], {}), aliases: f.options.aliases, bundle };
      expect(publishedCell(review, reader, 'de', 'next', new Set([140, 142]), time).language).toBe('de');
      await publish('3', [140, 142]);
      expect(pending()).toBeUndefined();
      for (const rendered of outcomes(live(f), 142, 'de')) expect(rendered).toContain('Deutsche Zeile');
      time++;
      save(source);
      await publish('4', [140]);
      expect(pending()?.withdrawnAt).toBe(time);
    }
  });

  it('a related tooltip publish completes a pending whole-global tombstone', async () => {
    const f = await inPlaceFixture();
    arm(f);
    const user = tooltip(141, 'English no longer uses the variable');
    user.text.de = cell('Wert #Beta');
    f.change({ 'tooltips/141.json': user });
    await pushArmed(f, '1', [141]);
    f.entry.tombstone = { at: new Date(now).toISOString(), by: 'alice' };
    f.change({ [f.entryPath]: f.entry });
    const review = () => pending(f).find(({ id }) => id === f.entry.id)!;
    expect(review()).toMatchObject({ change: 'removed', retainsTranslation: true });
    await pushArmed(f, '2', [], {}, selection(review()));
    expect(f.read(translationFallbacksPath).globalWithdrawals[f.entry.id].languages).toEqual(['de']);
    user.text.de = cell('Kein Wert');
    f.change({ 'tooltips/141.json': user });
    await pushArmed(f, '3', [141]);
    expect(f.read(translationFallbacksPath).globalWithdrawals[f.entry.id].languages).toEqual([]);
    const release = f.read('globals/live/converter-v2-test.json');
    expect(release.store.entries.find(({ id }: { id: string }) => id === f.entry.id).tombstone)
      .toEqual(f.entry.tombstone);
  });

  it('allows a scoped global removal when the dormant reader already renders English', async () => {
    const f = await inPlaceFixture();
    arm(f);
    const reader = tooltip(141, 'English reader without Beta');
    reader.text.de = cell('Wert #Beta\nimport main from 142');
    const dependency = tooltip(142, 'English-only dependency');
    f.change({ 'tooltips/141.json': reader, 'tooltips/142.json': dependency });
    await pushArmed(f, '1', [141, 142], { 141: ['de'] });
    const before = live(f);
    const legacy = (input: LegacyInput) =>
      JSON.stringify(JSON.parse(Buffer.from(buildLegacy(input, 'clarity')).toString())[141].descriptions.de);
    expect(legacy(before)).toContain('English reader without Beta');
    expect(formatV2Text(before, 141, 'de')).toContain('English reader without Beta');

    const global = structuredClone(f.published.entries.find(({ id }) => id === f.entry.id)!);
    delete global.definitions.de;
    f.change({ [f.entryPath]: global });
    const summary = await bundleTranslations(f.pub, f.current(), f.pub.head(f.options.liveBranch), {
      141: reader, 142: dependency,
    });
    const ready = summary.lanes.de?.find((row) => row.kind === 'global' && row.id === global.id);
    expect(ready).toMatchObject({ status: 'ready' });
    if (ready?.status !== 'ready' || ready.kind !== 'global') throw new Error('Expected Beta ready');
    const request = {
      kind: 'push' as const, scope: 'translations' as const, opId: opAt('2', now),
      repo: f.options.repo, dataBranch: f.options.dataBranch, liveBranch: f.options.liveBranch,
      requester: { id: 2, login: 'translator' }, createdAt: new Date(now).toISOString(),
      rows: [{ kind: 'global' as const, id: global.id, lang: 'de' as const,
        expected: ready.expected, english: ready.english, before: ready.before,
        effects: ready.effects, affected: ready.affected,
        expectedEnglishFallback: ready.englishFallback }],
    };
    const payload = stableStringify({ ...request, intentDigest: await translationPublishIntentDigest(request) });
    f.change({ [paths(request.opId).request]: { payload, sig: f.sign(payload) } });
    await f.pub.run(false);
    expect(f.read(paths(request.opId).log).result).toMatchObject({ status: 'done' });
    const released = f.read('globals/live/converter-v2-test.json').store.entries
      .find(({ id }: { id: string }) => id === global.id);
    expect(released.definitions).not.toHaveProperty('de');
    const after = live(f);
    expect(legacy(after)).toBe(legacy(before));
    expect(formatV2Text(after, 141, 'de')).toBe(formatV2Text(before, 141, 'de'));
  });

  it('a scoped global translation can clear the final use of a pending global', async () => {
    const f = await inPlaceFixture();
    arm(f);
    const user = tooltip(141, 'English no longer uses the variable');
    user.text.de = cell('Deutsch ohne direkte globale Verwendung');
    const alpha = structuredClone(f.published.entries.find(({ name }) => name === 'Alpha')!);
    const alphaPath = 'globals/entries/' + alpha.id + '.json';
    alpha.definitions.de!.body = '#Beta %';
    f.change({ 'tooltips/141.json': user, [alphaPath]: alpha });
    const row = pending(f).find(({ id }) => id === alpha.id)!;
    await pushArmed(f, '1', [141], {}, selection(row));
    delete f.entry.definitions.en;
    f.change({ [f.entryPath]: f.entry });
    await pushArmed(f, '2', [], {}, selection(pending(f).find(({ id }) => id === f.entry.id)!));
    expect(f.read(translationFallbacksPath).globalWithdrawals[f.entry.id].languages).toEqual(['de']);
    alpha.definitions.de!.body = '55%';
    f.change({ [alphaPath]: alpha });
    const summary = await bundleTranslations(f.pub, f.current(), f.pub.head(f.options.liveBranch), { 141: user });
    const translated = summary.lanes.de?.find((row) => row.kind === 'global' && row.id === alpha.id);
    expect(translated).toMatchObject({ status: 'ready' });
    if (translated?.status !== 'ready' || translated.kind !== 'global') throw new Error('Expected Alpha ready');
    const request = {
      kind: 'push' as const, scope: 'translations' as const, opId: opAt('3', now),
      repo: f.options.repo, dataBranch: f.options.dataBranch, liveBranch: f.options.liveBranch,
      requester: { id: 2, login: 'translator' }, createdAt: new Date(now).toISOString(),
      rows: [{ kind: 'global' as const, id: alpha.id, lang: 'de' as const,
        expected: translated.expected, english: translated.english, before: translated.before,
        effects: translated.effects, affected: translated.affected,
        expectedEnglishFallback: translated.englishFallback }],
    };
    const payload = stableStringify({ ...request, intentDigest: await translationPublishIntentDigest(request) });
    f.change({ [paths(request.opId).request]: { payload, sig: f.sign(payload) } });
    await f.pub.run(false);
    expect(f.read(paths(request.opId).log).result).toMatchObject({ status: 'done' });
    expect(f.read('globals/live/converter-v2-test.json').store.entries.find(({ id }: { id: string }) => id === alpha.id).definitions.de.body).toBe('55%');
    expect(f.read(translationFallbacksPath).globalWithdrawals[f.entry.id].languages).toEqual([]);
  });

  it('allows a scoped German global publish with English historical text and an unrelated pending export', async () => {
    const f = await inPlaceFixture('', false, 'Historic #Beta', 'en');
    arm(f);
    const catalogPath = 'globals/live/converter-v2-test.json';
    const changed = f.read(catalogPath).store.entries.find(({ id }: { id: string }) => id === f.entry.id);
    changed.definitions.de.body = '35';
    f.change({ [f.entryPath]: changed });
    const review = async () => {
      const summary = await bundleTranslations(f.pub, f.current(), f.pub.head(f.options.liveBranch), {});
      return summary.lanes.de?.find((row) => row.kind === 'global' && row.id === f.entry.id);
    };
    expect(await review()).toMatchObject({ status: 'ready' });

    const { source, reader } = namedReader();
    reader.text.en = cell('English does not import Info');
    f.change({ 'tooltips/140.json': source, 'tooltips/142.json': reader });
    await pushArmed(f, '1', [140, 142]);
    source.text.en = cell('English source without Info');
    f.change({ 'tooltips/140.json': source });
    await pushArmed(f, '2', [140]);
    const pending = f.read(translationFallbacksPath).exportWithdrawals;
    expect(pending[140].Info.retained).toHaveProperty('de');
    const row = await review();
    expect(row).toMatchObject({ status: 'ready' });
    if (row?.status !== 'ready' || row.kind !== 'global') throw new Error('Expected Beta ready');

    const request = {
      kind: 'push' as const, scope: 'translations' as const, opId: opAt('3', now),
      repo: f.options.repo, dataBranch: f.options.dataBranch, liveBranch: f.options.liveBranch,
      requester: { id: 2, login: 'translator' }, createdAt: new Date(now).toISOString(),
      rows: [{ kind: 'global' as const, id: f.entry.id, lang: 'de' as const,
        expected: row.expected, english: row.english, before: row.before,
        effects: row.effects, affected: row.affected, expectedEnglishFallback: row.englishFallback }],
    };
    const beforeEnglish = f.read(catalogPath).store.entries.find(({ id }: { id: string }) => id === f.entry.id).definitions.en;
    const beforeReader = live(f).perks[142];
    const payload = stableStringify({ ...request, intentDigest: await translationPublishIntentDigest(request) });
    f.change({ [paths(request.opId).request]: { payload, sig: f.sign(payload) } });
    await f.pub.run(false);
    expect(f.read(paths(request.opId).log).result).toMatchObject({ status: 'done' });
    expect(f.read(catalogPath).store.entries.find(({ id }: { id: string }) => id === f.entry.id).definitions)
      .toMatchObject({ en: beforeEnglish, de: { body: '35' } });
    expect(f.read(translationFallbacksPath).exportWithdrawals).toEqual(pending);
    expect(live(f).perks[142]).toEqual(beforeReader);
  });

  it('asks the German translator to publish removal of the reader before withdrawing an export', async () => {
    const f = await inPlaceFixture();
    arm(f);
    const source = tooltip(140, 'English source');
    source.text.de = cell('Deutsche Quelle\nexport Info (\nDeutsche Zeile\n)');
    const reader = tooltip(142, 'English description');
    reader.text.de = cell('Deutsche Einleitung\nimport Info from 140');
    f.change({ 'tooltips/140.json': source, 'tooltips/142.json': reader });
    await pushArmed(f, '1', [140, 142]);
    const withdrawn = { ...source, text: { ...source.text, de: cell('Deutsche Quelle ohne Info') } };
    f.change({ 'tooltips/140.json': withdrawn });
    const previous = f.git.head(L)!;
    const summary = await bundleTranslations(f.pub, f.current(), previous, { 140: withdrawn, 142: reader });
    expect(summary.lanes.de?.find((row) => row.kind === 'tooltip' && row.hash === 140)).toMatchObject({
      status: 'refused',
      reason: expect.stringMatching(/export Info from tooltip #140.*German.*#142.*publish the updated tooltips first/),
    });
    expect(f.git.head(L)).toBe(previous);
  });

  it('refills a named reader when its source expires and its translation is restored', async () => {
    const f = await inPlaceFixture();
    arm(f);
    const { source, reader } = namedReader();
    f.change({ 'tooltips/140.json': source, 'tooltips/142.json': reader });
    await pushArmed(f, '1', [140, 142]);
    expect(formatV2Text(live(f), 142, 'de')).toContain('Deutsche Zeile');
    const liveReader = f.current()['live/tooltips/142.json'];
    const marker = f.read('live/pushed.json')[142];
    const aged = agedSource(source);
    f.change({ 'tooltips/140.json': aged });
    await pushArmed(f, '2', [140], { 140: ['de'] });
    expect(live(f).perks[142]).toMatchObject({ editor: { de: { englishFallback: true } } });
    expect(formatV2Text(live(f), 142, 'de')).toContain('English line');
    aged.text.de!.sourceUpdatedAt = aged.text.en!.updatedAt;
    f.change({ 'tooltips/140.json': aged });
    await pushArmed(f, '3', [140]);
    expect(formatV2Text(live(f), 142, 'de')).toContain('Deutsche Zeile');
    expect(f.read(translationFallbacksPath).tooltips[142].languages).toEqual({});
    expect(f.current()['live/tooltips/142.json']).toBe(liveReader);
    expect(f.read('live/pushed.json')[142]).toBe(marker);
  });

  it.each([false, true])('uses transitive flags for an armed nested import, global refill %s', async (refill) => {
    const f = await inPlaceFixture();
    arm(f);
    const beta = structuredClone(f.published.entries.find(({ id }) => id === f.entry.id)!);
    const expireGerman = async (suffix: string) => {
      const source = beta.definitions.de!.sourceRevision = 'earlier-beta';
      beta.englishSuccessors = { [source]: new Date(now - translationMaxAge - 1).toISOString() };
      f.change({ [f.entryPath]: beta });
      const op = A.replace(/1$/, suffix);
      const row = pending(f).find(({ id }) => id === beta.id)!;
      await f.request([], op, selection(row), {}, undefined, {
        tooltips: {}, globals: { [beta.id]: ['de'] },
      });
      await f.pub.run(false);
      expect(f.read(paths(op).log).result).toMatchObject({ status: 'done' });
    };
    if (!refill) await expireGerman('1');
    const leaf = tooltip(140, 'English #{Beta}');
    leaf.text.de = cell('Deutsch #{Beta}');
    const { source, reader } = namedReader(141);
    source.hash = 141;
    for (const lang of ['en', 'de'] as const)
      source.text[lang]!.text += '\nexport hidden Extra (\nimport main from 140\n)';
    f.change({ 'tooltips/140.json': leaf, 'tooltips/141.json': source, 'tooltips/142.json': reader });
    await pushArmed(f, '2', [140, 141, 142], refill ? {} : { 140: ['de'], 141: ['de'], 142: ['de'] });
    if (refill) await expireGerman('3');
    for (const hash of [140, 141, 142])
      expect(live(f).perks[hash]).toMatchObject({ editor: { de: { englishFallback: true } } });
    expect(formatV2Text(live(f), 142, 'de')).toContain('English line');
  });

  it('refills a reader when its alias is published with a different canonical', async () => {
    const f = await inPlaceFixture();
    arm(f);
    const { source, reader } = namedReader(999);
    f.options.aliases = { 999: { to: 140, kind: 'sandbox' } };
    f.change({ 'tooltips/140.json': source, 'tooltips/142.json': reader });
    await pushArmed(f, '1', [140, 142]);
    expect(formatV2Text(live(f), 142, 'de')).toContain('Deutsche Zeile');
    const replacement = { ...source, hash: 141, text: { ...source.text, de: cell('Andere Quelle') } };
    f.options.aliases = { 999: { to: 141, kind: 'sandbox' } };
    f.change({ 'tooltips/141.json': replacement });
    await pushArmed(f, '2', [141]);
    expect(live(f).perks[999]).toMatchObject({ aliasOf: 141 });
    expect(live(f).perks[142]).toMatchObject({ editor: { de: { englishFallback: true } } });
    expect(formatV2Text(live(f), 142, 'de')).toContain('English line');
  });

  it('prepares and publishes German export expiry and recovery in a translator-only lane', async () => {
    const f = await inPlaceFixture();
    arm(f);
    const { source: fresh, reader } = namedReader();
    const source = agedSource(fresh, now - translationMaxAge);
    let time = now;
    f.options.now = () => time;
    reader.text.fr = cell('Introduction française');
    f.change({ 'tooltips/140.json': source, 'tooltips/142.json': reader });
    await pushArmed(f, '1', [140, 142]);
    const initial = live(f).perks[142];
    time++;
    for (const [suffix, de] of [['2', source.text.de!], ['3', {
      ...source.text.de!, sourceUpdatedAt: source.text.en!.updatedAt,
    }]] as const) {
      const saved = { ...source, text: { ...source.text, de } };
      f.change({ 'tooltips/140.json': saved });
      const summary = await bundleTranslations(f.pub, f.current(), f.pub.head(f.options.liveBranch), {
        140: saved, 142: reader,
      });
      const row = summary.lanes.de?.find((row) => row.kind === 'tooltip' && row.hash === 140);
      expect(row).toMatchObject({ status: 'ready', affectedHashes: [142] });
      if (row?.status !== 'ready' || row.kind !== 'tooltip') throw new Error('Expected ready source');
      const request = {
        kind: 'push' as const,
        scope: 'translations' as const,
        opId: A.replace(/1$/, suffix),
        repo: f.options.repo,
        dataBranch: f.options.dataBranch,
        liveBranch: f.options.liveBranch,
        requester: { id: 2, login: 'translator' },
        createdAt: new Date(time).toISOString(),
        rows: [{
          kind: 'tooltip' as const, hash: 140, lang: 'de' as const,
          expected: row.expected, english: row.english, before: row.before, effects: row.effects,
          expectedEnglishFallback: row.englishFallback,
        }],
      };
      const payload = stableStringify({
        ...request,
        intentDigest: await translationPublishIntentDigest(request),
      });
      f.change({ [paths(request.opId).request]: { payload, sig: f.sign(payload) } });
      await f.pub.run(false);
      const outcome = f.read(paths(request.opId).log).result;
      expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done' });
      expect(formatV2Text(live(f), 142, 'de')).toContain(suffix === '2' ? 'English line' : 'Deutsche Zeile');
      expect(live(f).perks[142]).toMatchObject({ editor: {
        en: 'editor' in initial ? initial.editor.en : undefined,
        fr: 'editor' in initial ? initial.editor.fr : undefined,
      } });
    }
  });

  it('lists the actual affected tooltips when an otherwise unchanged global crosses its deadline', async () => {
    const f = await inPlaceFixture();
    arm(f);
    const releasePath = 'globals/live/converter-v2-test.json';
    const release = f.read(releasePath);
    const beta = structuredClone(f.published.entries.find(({ id }) => id === f.entry.id)!);
    const old = 'older';
    beta.definitions.de!.sourceRevision = old;
    beta.englishSuccessors = { [old]: new Date(now - translationMaxAge).toISOString() };
    release.store.entries = release.store.entries.map((entry: typeof beta) => entry.id === beta.id ? beta : entry);
    f.change({
      [releasePath]: release,
      [f.entryPath]: beta,
      [translationFallbacksPath]: { tooltips: {}, globals: { [beta.id]: now } },
    });
    expect(pending(f).find(({ id }) => id === beta.id)).toBeUndefined();
    f.options.now = () => now + 1;
    f.pub.bundle({
      sourceCommit: f.pub.head(f.options.dataBranch),
      value: await bundleTranslations(f.pub, f.current(), f.pub.head(f.options.liveBranch), {}),
    });
    expect(pending(f).find(({ id }) => id === beta.id)).toMatchObject({
      affected: [141],
      languages: { de: { beforeAvailable: true, afterAvailable: false } },
    });
  });

  it('keeps the legacy nested named-import fallback before the translation age fence', async () => {
    const f = await inPlaceFixture();
    const pin = f.read('.publisher/PIN');
    pin.capabilities.push('translationAgeV1');
    const beta = structuredClone(f.published.entries.find(({ id }) => id === f.entry.id)!);
    delete beta.definitions.de;
    f.change({ [f.entryPath]: beta, '.publisher/PIN': pin });
    const publish = async (n: string, hashes: number[], globals?: ReturnType<typeof selection>) => {
      const op = A.replace(/1$/, n);
      await f.request(hashes, op, globals);
      await f.pub.run(false);
      const outcome = f.read(paths(op).log).result;
      expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done' });
    };
    await publish('1', [], selection(pending(f).find(({ id }) => id === beta.id)!));
    const byLanguage = (hash: number, en: string, de: string): Tooltip => ({
      ...tooltip(hash, en),
      text: { en: cell(en), de: cell(de) },
    });
    const leaf = byLanguage(140, 'English value #{Beta}', 'Deutscher Wert #{Beta}');
    const source = byLanguage(
      141,
      'Source\nexport Clean (\nEnglish details\n)\nexport hidden Extra (\nimport main from 140\n)',
      'Quelle\nexport Clean (\nDeutsche Details\n)\nexport hidden Extra (\nimport main from 140\n)',
    );
    const reader = byLanguage(
      142,
      'English intro\nimport Clean from 141',
      'Deutsche Einleitung\nimport Clean from 141',
    );
    f.change({ 'tooltips/140.json': leaf, 'tooltips/141.json': source, 'tooltips/142.json': reader });
    await publish('2', [140, 141]);
    expect(live(f).perks[141]).toMatchObject({ editor: { de: { englishFallback: true } } });
    await publish('3', [142]);
    expect(live(f).perks[142]).toMatchObject({
      editor: { de: { main: expect.stringContaining('English intro'), englishFallback: true } },
    });
  });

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
    language: Lang,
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

  it('pins the signed UTC boundary across a replan, and refills only readers of the expired import', async () => {
    const f = await inPlaceFixture();
    const pin = f.read('.publisher/PIN');
    pin.capabilities.push(translationAgeCapability);
    const priorEnglish = new Date(now - 140 * 86_400_000).toISOString();
    const successor = new Date(now - translationMaxAge).toISOString();
    const source = tooltip(140, 'English source\nexport Info (\nEnglish line\n)');
    source.text.en!.updatedAt = successor;
    source.text.de = {
      ...cell('Deutsche Quelle\nexport Info (\nDeutsche Zeile\n)'),
      sourceUpdatedAt: priorEnglish,
    };
    source.englishSuccessors = { [priorEnglish]: successor };
    const reader = tooltip(142, 'English introduction\nimport Info from 140');
    reader.text.de = cell('Deutsche Einleitung\nimport Info from 140');
    const unrelated = f.read('live/tooltips/141.json') as Tooltip;
    unrelated.text.en!.updatedAt = successor;
    unrelated.text.de!.sourceUpdatedAt = priorEnglish;
    unrelated.englishSuccessors = { [priorEnglish]: successor };
    f.change({
      '.publisher/PIN': pin,
      [globalsInPlacePath]: { ...f.read(globalsInPlacePath), translationAge: true },
      'tooltips/140.json': source,
      'tooltips/142.json': reader,
      'live/tooltips/141.json': unrelated,
    });

    await f.request([140, 142], A, undefined, {}, undefined, { tooltips: {}, globals: {} });
    f.git.beforeAtomic = () => {
      f.options.now = () => now + 86_400_000;
      f.change({ 'tooltips/141.json': unrelated });
    };
    await f.pub.run(false);
    expect(f.read(paths(A).log).result).toMatchObject({ status: 'done' });
    expect(formatV2Text(live(f), 142, 'de')).toContain('Deutsche Zeile');
    expect(f.read(translationFallbacksPath).tooltips[140]).toEqual({
      evaluatedAt: now,
      languages: {},
    });
    const before = live(f);
    const unrelatedSource = f.current()['live/tooltips/141.json'];
    const late = A.replace(/1$/, '2');
    await f.request(
      [140],
      late,
      undefined,
      {},
      undefined,
      { tooltips: { 140: ['de'] }, globals: {} },
      now + 1,
    );
    await f.pub.run(false);

    expect(f.read(paths(late).log).result).toMatchObject({ status: 'done' });
    const after = live(f);
    expect(after.perks[142]).toMatchObject({ editor: { de: { englishFallback: true } } });
    expect(formatV2Text(after, 142, 'de')).toContain('English line');
    expect(formatV2Text(after, 142, 'de')).not.toContain('Deutsche Einleitung');
    expect(Buffer.from(buildLegacy(after, 'clarity')).toString()).toContain('English introduction');
    expect(encode(after.perks[141])).toBe(encode(before.perks[141]));
    expect(formatV2Text(after, 141, 'de')).toBe(formatV2Text(before, 141, 'de'));
    expect(f.current()['live/tooltips/141.json']).toBe(unrelatedSource);
    expect(f.read('live/tooltips/142.json').text.de.text).toBe(reader.text.de.text);
    expect(f.read(translationFallbacksPath).tooltips).toMatchObject({
      140: { evaluatedAt: now + 1, languages: { de: 'age' } },
      142: { evaluatedAt: now, languages: { de: 'dependency' } },
    });
  });

  it('rejects a stale reviewed flag and expires a shared definition only when selected', async () => {
    const f = await inPlaceFixture();
    const pin = f.read('.publisher/PIN');
    pin.capabilities.push(translationAgeCapability);
    const prior = f.published.entries.find(({ id }) => id === f.entry.id)!;
    const marked = structuredClone(f.entry);
    marked.definitions.de!.sourceRevision = prior.definitions.en!.revision;
    marked.englishSuccessors = {
      [prior.definitions.en!.revision]: new Date(now - translationMaxAge - 1).toISOString(),
    };
    f.change({
      '.publisher/PIN': pin,
      [globalsInPlacePath]: { ...f.read(globalsInPlacePath), translationAge: true },
      [f.entryPath]: marked,
    });
    const row = pending(f).find(({ id }) => id === f.entry.id)!;
    const before = f.git.head(L);
    await f.request([], A, selection(row), {}, undefined, { tooltips: {}, globals: {} });
    await f.pub.run(false);
    expect(f.git.head(L)).toBe(before);
    expect(f.read(paths(A).log).result.error).toContain('Translation fallback changed');
    const accepted = A.replace(/1$/, '2');
    await f.request([], accepted, selection(row), {}, undefined, {
      tooltips: {},
      globals: { [row.id]: ['de'] },
    });
    await f.pub.run(false);
    expect(f.read(paths(accepted).log).result).toMatchObject({ status: 'done' });
    expect(live(f).perks[141]).toMatchObject({ editor: { de: { englishFallback: true } } });
    expect(f.read(translationFallbacksPath).globals[row.id]).toBe(now);
  });

  it('pins a scoped German deadline without changing the French LIVE cell or its clock', async () => {
    const f = await inPlaceFixture();
    const pin = f.read('.publisher/PIN');
    pin.capabilities.push(translationPublishCapability, translationAgeCapability);
    const old = new Date(now - 140 * 86_400_000).toISOString();
    const successor = new Date(now - translationMaxAge).toISOString();
    const doc = tooltip(142, 'English wording');
    doc.text.en!.updatedAt = successor;
    doc.text.de = { ...cell('Deutscher Text'), sourceUpdatedAt: old };
    doc.text.fr = { ...cell('Texte français'), sourceUpdatedAt: old };
    doc.englishSuccessors = { [old]: successor };
    f.change({
      '.publisher/PIN': pin,
      [globalsInPlacePath]: { ...f.read(globalsInPlacePath), translationAge: true },
      'tooltips/142.json': doc,
    });
    await f.request([142], A, undefined, {}, undefined, { tooltips: {}, globals: {} });
    await f.pub.run(false);
    const before = live(f).perks[142];
    expect(before).toMatchObject({
      editor: { de: { main: 'Deutscher Text' }, fr: { main: 'Texte français' } },
    });
    await f.pub.refreshTranslationBundle();
    const bundleTree = () => f.git.tree(f.pub.head('editor-data-bundle'));
    const summary = () => f.pub.read<{ translationPublish: Awaited<ReturnType<typeof bundleTranslations>> }>(
      bundleTree(), 'bundle.json',
    )!.translationPublish;
    const dataBefore = f.git.head(D);
    const liveBefore = f.git.head(L);
    expect(summary().lanes.de?.some((row) => row.kind === 'tooltip' && row.hash === 142)).not.toBe(true);
    expect(f.pub.read(bundleTree(), translationReadinessDeadlinePath)).toMatchObject({
      nextEvaluationAt: now + 1,
      destination: f.options.liveBranch,
    });
    const bundleBefore = f.pub.head('editor-data-bundle');
    await f.pub.refreshTranslationBundle();
    expect(f.pub.head('editor-data-bundle')).toBe(bundleBefore);
    f.options.now = () => now + 1;
    await f.pub.refreshTranslationBundle();
    expect(f.git.head(D)).toBe(dataBefore);
    expect(f.git.head(L)).toBe(liveBefore);
    expect(bundleTree()[translationReadinessDeadlinePath]).toBeUndefined();
    const bundle = summary();
    const ready = bundle.lanes.de?.find((row) => row.kind === 'tooltip' && row.hash === 142);
    if (ready?.status !== 'ready') throw new Error('Expected German fallback to be due');
    const request = {
      kind: 'push' as const,
      scope: 'translations' as const,
      opId: A.replace(/1$/, '2'),
      repo: f.options.repo,
      dataBranch: f.options.dataBranch,
      liveBranch: f.options.liveBranch,
      requester: { id: 2, login: 'translator' },
      createdAt: new Date(now + 1).toISOString(),
      rows: [
        {
          kind: 'tooltip' as const,
          hash: 142,
          lang: 'de' as const,
          expected: ready.expected,
          english: ready.english,
          before: ready.before,
          effects: ready.effects,
          expectedEnglishFallback: true,
        },
      ],
    };
    const payload = stableStringify({
      ...request,
      intentDigest: await translationPublishIntentDigest(request),
    });
    f.change({ [paths(request.opId).request]: { payload, sig: f.sign(payload) } });
    f.options.now = () => now + 86_400_000;
    await f.pub.run(false);
    const outcome = f.read(paths(request.opId).log).result;
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done' });
    expect(live(f).perks[142]).toMatchObject({
      editor: {
        de: { englishFallback: true, main: 'English wording' },
        fr: { main: 'Texte français' },
      },
    });
    expect(f.read(translationFallbacksPath).tooltips[142]).toEqual({
      evaluatedAt: now,
      laneEvaluatedAt: { de: now + 1 },
      languages: { de: 'age' },
    });
  });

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

  it('undoes a saved rename through Worker intake before the global goes live', async () => {
    const f = await inPlaceFixture('title G_refill (\nHelp content\n)');
    const original = f.published.entries.find(({ name }) => name === 'G_refill')!;
    const path = `globals/entries/${original.id}.json`;
    f.change({ [path]: original, 'tooltips/142.json': tooltip(142, '<title Help [G_refill] />') });
    const port = await mutationPort(f);
    const rename = (name: string) =>
      port.post(`/${original.id}/rename`, {
        operation: 'rename',
        id: original.id,
        revision: f.read(path).revision,
        name,
      });
    const baseline = f.git.head(L);
    expect((await rename('G_refills')).status).toBe(202);
    await f.globals.maintainAuthored();
    expect((await rename('G_refills')).status).toBe(200);
    await f.globals.maintainAuthored();
    expect(f.read(path).name).toBe('G_refills');
    expect(f.read('tooltips/142.json').text.en.text).toContain('[G_refills]');
    const oldName = await namePaths('titles', original.name);
    expect(f.current()[oldName.claim]).toBeUndefined();
    expect(f.read(oldName.proof).occupiedBy).toBe(original.id);

    expect((await rename(original.name)).status).toBe(202);
    await f.globals.maintainAuthored();
    expect((await rename(original.name)).status).toBe(200);
    await f.globals.maintainAuthored();
    expect(f.read(path).name).toBe(original.name);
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
    const port = await mutationPort(f, {
      role: 'translator',
      login: 'translator',
      languages: ['de'],
    });
    const remove = (lang?: string) =>
      port.post(`/${original.id}/remove`, {
        operation: 'remove',
        id: original.id,
        revision: f.read(f.entryPath).revision,
        lang,
      });
    const draft = f.read('tooltips/141.json') as Tooltip;
    draft.text.en!.text = 'English 6.5 #Beta';
    draft.text.de!.text = 'Unveröffentlicht 6,5 #Beta';
    f.change({ [f.entryPath]: original, 'tooltips/141.json': draft });
    const before = live(f);
    for (const lang of ['fr', 'en', undefined]) expect((await remove(lang)).status).toBe(403);
    expect((await remove('de')).status).toBe(200);
    expect(live(f)).toEqual(before);
    expect(pending(f).find(({ id }) => id === original.id)?.languages.de?.after).toBeNull();
    const originalTranslation = original.definitions.de!.body;
    await f.globals.maintainAuthored();
    expect((await port.edit(original.id, originalTranslation, 'de')).status).toBe(200);
    expect(pending(f).find(({ id }) => id === original.id)).toBeUndefined();

    expect((await remove('de')).status).toBe(200);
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

    expect((await port.edit(original.id, originalTranslation, 'de')).status).toBe(200);
    const restore = A.replace(/1$/, '3');
    await f.request([], restore, selection(pending(f).find(({ id }) => id === original.id)!));
    await f.pub.run(false);
    const restored = live(f).perks[141];
    expect('editor' in restored && restored.editor.de).toEqual({
      main: 'Unveröffentlicht 6,5 80',
      secondary: 'Unveröffentlicht 6,5 80',
    });
  });

  it('keeps proof and role checks for whole removals and for withdrawals before activation', async () => {
    const f = await inPlaceFixture();
    const translator = await mutationPort(f, {
      role: 'translator',
      login: 'translator',
      languages: ['de'],
    });
    const editor = await mutationPort(f, { role: 'editor', login: 'bob' });
    const maintainer = await mutationPort(f);
    const id = f.entry.id;
    const withdraw = (port: typeof maintainer, lang?: string) =>
      port.post(`/${id}/remove`, {
        operation: 'remove',
        id,
        revision: f.read(f.entryPath).revision,
        lang,
      });
    expect((await withdraw(maintainer)).status).toBe(503);
    expect((await withdraw(maintainer, 'en')).status).toBe(503);
    expect((await withdraw(editor)).status).toBe(403);
    expect((await withdraw(editor, 'en')).status).toBe(403);
    f.change({ [globalsInPlacePath]: undefined });
    expect((await withdraw(translator, 'de')).status).toBe(403);
    expect((await withdraw(maintainer, 'de')).status).toBe(503);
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

  it('names the English user at removal admission and allows removal with only a German user', async () => {
    const f = await inPlaceFixture();
    arm(f);
    const port = await mutationPort(f);
    const entry = f.entry;
    const remove = () => port.post(`/${entry.id}/remove`, {
      operation: 'remove',
      id: entry.id,
      revision: f.read(f.entryPath).revision,
      lang: 'en',
    });
    await f.globals.maintainAuthored();
    const refused = await remove();
    expect(refused.status).toBe(422);
    expect(await refused.text()).toMatch(/Beta.*English.*#141/);
    const doc = tooltip(141, 'English with no shared variable');
    doc.text.de = cell('Wert #Beta');
    f.change({ 'tooltips/141.json': doc });
    await pushArmed(f, '1', [141]);
    expect((await remove()).status).toBe(200);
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
      'Published snapshots differ from actual live inputs',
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
async function mutationPort(
  f: Awaited<ReturnType<typeof fixture>>,
  access: GlobalsContext['access'] = { role: 'maintainer', login: 'alice' },
) {
  for (const entry of f.saved.entries)
    f.change({
      [(await namePaths(entry.kind, entry.name)).claim]: {
        id: entry.id,
        kind: entry.kind,
        name: entry.name,
      },
    });
  const storage: GlobalsStorage = {
    async readFiles(paths, head) {
      const tree = f.git.tree(head);
      return paths.map((path) =>
        tree[path]
          ? { sha: tree[path], bytes: new TextEncoder().encode(f.git.blob(tree[path])) }
          : null,
      );
    },
    async commit(head, files) {
      if (head !== f.git.head(D)) throw new RefRace();
      f.change(files);
      return f.git.head(D)!;
    },
  };
  const load = async (): Promise<GlobalsContext> => ({
    storage,
    head: f.git.head(D)!,
    sources: await f.globals.sources(f.current(), f.git.head(L)!),
    access,
    user: { id: access.login === 'alice' ? 1 : 2, login: access.login },
    repository: f.options.repo,
    destinations: [f.options.liveBranch],
  });
  const post = (path: string, mutation: object) =>
    globalsHandler(
      new Request(`https://api.invalid/globals${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedHead: f.git.head(D),
          mutation,
        }),
      }),
      load,
    );
  const edit = (id: string, body: string, lang = 'en') =>
    post(`/${id}/body`, {
      operation: 'edit',
      id,
      revision: f.read(`globals/entries/${id}.json`).revision,
      lang,
      body,
    });
  return { load, edit, post };
}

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

  it.each(['enqueue', 'drain', 'round trip'] as const)(
    'records the signed tooltip during a name-proof %s',
    async (action) => {
      const f = await inPlaceFixture();
      if (action === 'round trip')
        f.change({ 'tooltips/142.json': tooltip(142, 'var NeverUsed = 42\n#NeverUsed') });
      await f.globals.maintainAuthored();
      const proofId = '3283270b-d921-468b-8d09-6b4a90659d30';
      const proofPath = 'globals/retries/' + proofId + '.json';
      const proofRequest = {
        version: 1,
        type: 'name-proof',
        id: proofId,
        operation: 'create',
        kind: 'variables',
        name: 'NeverUsed',
        globalId: null,
        revision: null,
        expectedHead: f.git.head(D),
        sources: await f.globals.sources(f.current(), f.git.head(L)!),
        by: 'alice',
        at: new Date(now).toISOString(),
      };
      if (action === 'drain') f.change({ [proofPath]: proofRequest });
      await f.request([142]);
      const originalHead = f.git.head(D);
      const originalTree = f.current();
      const record = f.pub.record.bind(f.pub);
      const completed = '01K95H00000000000000000003';
      vi.spyOn(f.pub, 'record').mockImplementationOnce(async (...args) => {
        expect(args[6]).toBeDefined();
        if (action === 'round trip') {
          f.change({ [proofPath]: proofRequest });
          await f.globals.maintainAuthored();
          expect(f.git.head(D)).not.toBe(originalHead);
          expect(f.current()).toEqual(originalTree);
        } else {
          await f.request([142], sibling);
          f.change({
            [siblingKick]: { opId: sibling },
            ['publish/kicks/batch-' + sibling + '-12345.json']: {},
            ['publish/kicks/current-save-' + sibling + '.json']: {},
            'publish/kicks/due-202611231625-12345.json': {},
            [paths(completed).log]: { result: {} },
          });
          if (action === 'drain') await f.globals.maintainAuthored();
          else f.change({ [proofPath]: proofRequest });
        }
        return record(...args);
      });
      await f.pub.operation(A);
      expect(f.read(paths(A).log).result.status).toMatch(/done|unchanged/);
      expect(f.current()[proofPath] !== undefined).toBe(action === 'enqueue');
      const clashProof = (await namePaths('variables', 'NeverUsed')).proof;
      if (action === 'round trip') {
        expect(f.current()[clashProof]).toBeUndefined();
      } else {
        expect(f.current()[paths(sibling).request]).toBeDefined();
        expect(f.current()[paths(completed).log]).toBeDefined();
        expect(f.read(clashProof).name).toBe('NeverUsed');
      }
    },
  );

  it.each([
    ['upload markers', { 'live/pushed.json': { 142: 'tampered' } }],
    ['a non-proof retry', { 'globals/retries/3283270b-d921-468b-8d09-6b4a90659d30.json': {} }],
    ['an unrelated addition', { toString: { other: true } }],
    ['a retired release certificate', { 'globals/proofs/publication/test/142-en.json': {} }],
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
      error: expect.stringContaining('Global receipt identity mismatch'),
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
      error: expect.stringContaining('Global receipt identity mismatch'),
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
    const port = await mutationPort(f);
    const record = f.pub.record.bind(f.pub);
    vi.spyOn(f.pub, 'record').mockImplementationOnce(async (...args) => {
      expect(args[6]).toBeDefined();
      expect((await port.edit(f.entry.id, '999')).status).toBe(200);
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

  it('preserves a pending request when the published store becomes inconsistent during landing', async () => {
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
    await expect(f.pub.operation(A)).rejects.toThrow('Invalid or duplicate projection entry');
    expect(f.git.head(L)).toBe(live);
    expect(f.current()[paths(A).request]).toBeDefined();
    expect(f.current()[paths(A).log]).toBeUndefined();
  });
});

describe('authored globals maintenance', () => {
  it('pins identities to exact OIDs and changes them on layout, alias, fallback, or resolver drift', async () => {
    const input = {
      authored: 'a'.repeat(40),
      definitions: 'b'.repeat(40),
      projections: 'c'.repeat(40),
      layout: 'd'.repeat(40),
      published: '5'.repeat(40),
      config: 'e'.repeat(40),
      live: 'f'.repeat(40),
      upcoming: '1'.repeat(40),
      aliasGroups: null,
      sandboxPointers: null,
      generator: '2'.repeat(40),
      resolverRevision: '3'.repeat(40),
    };
    const a = await observeGlobalSources(input);
    expect((await observeGlobalSources({ ...input, layout: '4'.repeat(40) })).projections).not.toBe(
      a.projections,
    );
    expect(
      (await observeGlobalSources({ ...input, resolverRevision: '4'.repeat(40) })).fallback,
    ).not.toBe(a.fallback);
    expect(globalTreeOid({}, 'tooltips')).toBe('4b825dc642cb6eb9a060e54bf8d69288fbee4904');
    expect(globalTreeOid({ 'tooltips/a.json': 'a'.repeat(40) }, 'tooltips')).not.toBe(
      globalTreeOid({ 'tooltips/a.json': 'b'.repeat(40) }, 'tooltips'),
    );
  });
  it('keeps all consecutive causes, atomically drains them, and retains their Git audit', async () => {
    const f = await inPlaceFixture();
    const entry = structuredClone(f.saved.entries[0]);
    const causeIds: string[] = [];
    for (let n = 0; n < 2; n++) {
      const head = f.git.head(D)!,
        tree = f.current(),
        before = structuredClone(entry);
      const sources = await f.globals.sources(tree, f.git.head(L)!);
      entry.revision = `edit${n}`;
      entry.definitions.en!.revision = entry.revision;
      entry.definitions.en!.body += '0';
      const causeId = `cause${n}`;
      causeIds.push(causeId);
      const blob = f.git.writeBlob(encode(entry));
      f.change({
        [`globals/entries/${entry.id}.json`]: entry,
        [`globals/causes/${causeId}.json`]: {
          version: 1,
          id: causeId,
          operation: 'edit',
          globalId: entry.id,
          lang: 'en',
          beforeSources: sources,
          expectedHead: head,
          at: new Date(now).toISOString(),
          by: 'alice',
          before: {
            path: `globals/entries/${entry.id}.json`,
            blob: tree[`globals/entries/${entry.id}.json`],
            revision: before.revision,
          },
          after: { path: `globals/entries/${entry.id}.json`, blob, revision: entry.revision },
          intentId: null,
        },
        'globals/sync.json': {
          version: 1,
          status: 'sync-pending',
          causeIds: [...causeIds],
          causeEntries: Object.fromEntries(causeIds.map((id) => [id, entry.id])),
          lastFailure: null,
        },
      });
    }
    await f.globals.maintainAuthored();
    expect(f.read('globals/sync.json').causeIds).toEqual([]);
    expect(f.current()['globals/causes/cause0.json']).toBeUndefined();
    expect(f.git.additions(f.git.head(D)!, 'globals/causes/cause0.json')).toHaveLength(1);
    expect(f.read('globals/entries/' + entry.id + '.json').revision).toBe('edit1');
  });
  it('applies one rename intent per revision and releases every superseded name claim', async () => {
    const f = await inPlaceFixture(),
      entry = f.saved.entries[0],
      head = f.git.head(D)!;
    const sources = await f.globals.sources(f.current(), f.git.head(L)!);
    for (const [id, name] of [
      ['intent1', 'First'],
      ['intent2', 'Second'],
    ]) {
      f.change({
        [`globals/intents/${id}.json`]: {
          version: 1,
          id,
          operation: 'rename',
          globalId: entry.id,
          revision: entry.revision,
          expectedHead: head,
          sources,
          name,
          by: 'alice',
          at: new Date(now).toISOString(),
        },
        [(await namePaths(entry.kind, name)).claim]: {
          id: entry.id,
          kind: entry.kind,
          name,
          intentId: id,
        },
      });
    }
    await f.globals.maintainAuthored();
    expect(f.read(`globals/entries/${entry.id}.json`)).toMatchObject({
      name: 'First',
      revision: 'intent1',
      nameHistory: [{ name: 'Alpha', revision: 'Alpha2', by: 'alice' }],
    });
    expect(f.read('tooltips/140.json').text.en.text).toBe('#First');
    expect(Object.keys(f.current()).filter((path) => path.startsWith('globals/intents/'))).toEqual(
      [],
    );
    expect(f.current()[(await namePaths(entry.kind, 'Second')).claim]).toBeUndefined();
    expect(f.read((await namePaths(entry.kind, 'First')).claim)).not.toHaveProperty('intentId');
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

it('withholds a title-local name proof and keeps real S2 from creating a conflicting entry', async () => {
  const f = await inPlaceFixture('title Info (\nvar Local = 1\n#Local\nText\n)');
  const port = await mutationPort(f);
  f.change({
    'globals/catalog.json': { version: 1, lastPage: 0 },
    'globals/pages/p0.json': { version: 1, ids: [], nextCursor: null },
  });
  const sources = await f.globals.sources(f.current(), f.git.head(L)!);
  f.change({
    'globals/retries/local.json': {
      version: 1,
      type: 'name-proof',
      id: 'local',
      operation: 'create',
      kind: 'variables',
      name: 'Local',
      globalId: null,
      revision: null,
      expectedHead: f.git.head(D),
      sources,
      by: 'alice',
      at: new Date(now).toISOString(),
    },
  });
  await f.globals.maintainAuthored();
  const response = await globalsHandler(
    new Request('https://api.invalid/globals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedHead: f.git.head(D),
        mutation: {
          operation: 'create',
          kind: 'variables',
          name: 'Local',
          lang: 'en',
          body: '999',
        },
      }),
    }),
    port.load,
  );
  expect(f.current()[(await namePaths('variables', 'Local')).proof]).toBeUndefined();
  expect(response.status).toBe(202);
  expect(f.globals.store(f.current()).entries.some((entry) => entry.name === 'Local')).toBe(false);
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
      'Published snapshots differ',
    );
    actual.perks[hash].editor.en.main = main;
    actual.perks[hash].editor.en.unexpected = 'still strict';
    expect(() => f.globals.capture(f.current(), f.git.head(D)!, write())).toThrow(
      'Published snapshots differ',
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

  it('keeps removal and name proofs away until a batch is final, and stales them if it changes', async () => {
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
    const beta = f.saved.entries.find((entry) => entry.name === 'Beta')!;
    const removal = `globals/proofs/removal/${beta.id}-all.json`,
      name = (await namePaths('variables', 'Local')).proof;
    const drain = async () => {
      f.change({
        'globals/retries/local.json': {
          version: 1,
          type: 'name-proof',
          id: 'local',
          operation: 'create',
          kind: 'variables',
          name: 'Local',
          globalId: null,
          revision: null,
          expectedHead: f.git.head(D),
          sources: await f.globals.sources(f.current(), f.git.head(L)!),
          by: 'alice',
          at: new Date(now).toISOString(),
        },
      });
      await f.globals.maintainAuthored();
      return [removal, name].map((path) => f.current()[path] !== undefined);
    };
    f.change({ [memberPath(141)]: member(proposed, plain) });
    for (const status of ['draft', 'scheduled', 'publishing', 'needs_attention'] as const) {
      f.change({ [batchPath]: batch(status) });
      expect(await drain()).toEqual([false, false]);
    }
    // Published with an activation conflict: the resolve route can still write the proposal.
    f.change({ [batchPath]: batch('published'), [conflictPath(141)]: { hash: 141 } });
    expect(await drain()).toEqual([false, false]);
    f.change({ [conflictPath(141)]: undefined });
    expect(await drain()).toEqual([true, true]);
    // A proof names the exact schedule tree, so no later batch write can use it.
    const stored = f.read(removal).sources;
    expect((await f.globals.sources(f.current(), f.git.head(L)!)).upcoming).toBe(stored.upcoming);
    f.change({ [batchPath]: batch('draft') });
    expect((await f.globals.sources(f.current(), f.git.head(L)!)).upcoming).not.toBe(
      stored.upcoming,
    );
    expect(await drain()).toEqual([false, false]);
  });
});
