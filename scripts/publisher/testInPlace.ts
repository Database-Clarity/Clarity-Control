import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { inventoryGlobals } from '../../packages/core/src/globals/projection.js';
import { exportLegacy } from '../../packages/core/src/exportLegacy.js';
import {
  currentSavePartBytes,
  currentSaveStagePaths,
  currentSaveStagingCapability,
  stableStringify,
} from '../../packages/core/src/index.js';
import {
  globalsInPlaceCapability,
  globalsInPlacePath,
} from '../../packages/core/src/globals/inPlaceReview.js';
import { inactivePublishableHash } from '../../packages/core/src/inactiveMoves.js';
import type { Lang } from '../../packages/core/src/languages.js';
import type { Tooltip } from '../../packages/core/src/schemas.js';
import { compile, newStyleFile } from '../../packages/export/src/index.js';
import type { LegacyInput } from '../../packages/export/src/legacy.js';
import { RefRace, type Repository, type Tree } from './git.js';
import { GlobalsPublisher } from './globals.js';
import { migrateInPlace } from './globalsInPlace.js';
import { Publisher, type Options } from './publisher.js';
import { createRequest } from './request.js';

/** The repository, data, and signed requests that the shared text tests publish with. */
export const D = 'refs/heads/editor-data',
  L = 'refs/heads/converter-v2-test';
export const A = '01K95H00000000000000000001';
export const now = [...A.slice(0, 10)].reduce(
  (value, character) => value * 32 + '0123456789ABCDEFGHJKMNPQRSTVWXYZ'.indexOf(character),
  0,
);
export const cell = (text: string) => ({
  text,
  updatedAt: '2026-01-01T00:00:00Z',
  updatedBy: 'alice',
});
export const tooltip = (hash: number, text: string): Tooltip => ({
  hash,
  associated: [],
  text: { en: cell(text) },
});
export const encode = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export class Memory implements Repository {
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

export async function fixture(
  titleSource = '',
  exports = false,
  translatedVariables = false,
  offset = 0,
) {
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
      () => options.now(),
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

export async function inPlaceFixture(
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

/** Uploads and queues a save as the Worker does; `drainCurrentSaves` decides about it. */
export function stageCurrentSave(f: Awaited<ReturnType<typeof inPlaceFixture>>, save: object) {
  const id = A;
  const requester = { id: 1, login: 'alice' };
  const bytes = Buffer.from(JSON.stringify({ message: 'Edit', ...save }));
  if (bytes.length > currentSavePartBytes) throw new Error('The test save needs one part');
  const pin = f.read('.publisher/PIN');
  const staged = { requester, updatedAt: new Date(now).toISOString(), parts: 1 };
  f.change({
    '.publisher/PIN': {
      ...pin,
      capabilities: [...pin.capabilities, currentSaveStagingCapability],
    },
    [currentSaveStagePaths.part(id, 0)]: bytes.toString('base64'),
    [currentSaveStagePaths.record(id)]: { ...staged, status: 'uploading' },
  });
  const payload = stableStringify({
    version: 1,
    requestId: id,
    requester,
    repo: f.options.repo,
    branch: f.options.dataBranch,
    sourceCommit: f.git.head(D),
    parts: 1,
    digest: createHash('sha256').update(bytes).digest('hex'),
  });
  f.change({
    [currentSaveStagePaths.record(id)]: {
      ...staged,
      status: 'queued',
      envelope: { payload, sig: f.sign(payload) },
    },
  });
  return currentSaveStagePaths.record(id);
}

/** The text of the second file format, format v2. */
export const formatV2Text = (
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
