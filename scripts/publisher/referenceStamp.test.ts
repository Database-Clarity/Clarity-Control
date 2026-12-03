// Dormant reference changes keep the upload stamp only when the merged published references are
// unchanged (referenceUploadStampV1). Alias and inactive-move cases come from the stamp fix code
// review: a reference judged dormant before the merge can still change the merged output.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  exportLegacy,
  inactivePublishableHash,
  inventoryGlobals,
  publishableHash,
  type Aliases,
  type Tooltip,
} from '../../packages/core/src/index.js';
import type { LegacyInput } from '../../packages/export/src/legacy.js';
import { migrateInPlace } from './globalsInPlace.js';
import { Publisher } from './publisher.js';

const OLD_TIME = 1_700_000_000_000;
const NEW_TIME = 1_700_000_100_000;
const AT = '2026-12-03T10:00:00Z';
const LIVE = 'a'.repeat(40);
const SOURCE = 'b'.repeat(40);

const tip = (hash: number, text: string | null, associated: Tooltip['associated'] = []) =>
  ({
    hash,
    text: text === null ? {} : { en: { text, updatedAt: AT, updatedBy: 'alice' } },
    associated,
  }) as Tooltip;
const related = (hash: number) => [{ hash, kind: 'related' as const }];
const facts = Object.fromEntries(
  [1, 2, 3, 100, 200, 201, 300, 999].map((hash) => [hash, { name: `Row ${hash}`, type: 'perk' }]),
);

interface Case {
  live: Tooltip[];
  saved: Tooltip[];
  aliases?: Aliases;
  sandboxConflicts?: Record<number, number[]>;
  config?: Record<string, unknown>;
  publish?: number[];
  dormant?: false;
}

async function publish(c: Case) {
  const blobs = new Map<string, string>();
  const put = (value: unknown) => {
    const bytes = JSON.stringify(value, null, 2) + '\n';
    const oid = createHash('sha1').update(bytes).digest('hex');
    blobs.set(oid, bytes);
    return oid;
  };
  const engine = put('fixture engine');
  const enginePin = put('fixture engine pin');
  // The global library rows (1-3) every migrated live file carries.
  const libraries = [1, 2, 3].map((hash) => tip(hash, null));
  const historical = [...libraries, ...c.live].map((d) => ({
    ...d,
    legacy: { lastUpload: OLD_TIME, uploadedBy: 'original' },
  }));
  const perks = exportLegacy(historical, OLD_TIME, facts, c.aliases ?? {});
  const liveTree = {
    'liveDescriptions.json': put(migrateInPlace({ perks, databaseSettings: {} } as LegacyInput)),
    '.exports/engine.mjs': engine,
    '.exports/PIN': enginePin,
    '.exports/capabilities.json': put({
      version: 1,
      dormantAssociations: true,
      engineOid: engine,
      pinOid: enginePin,
    }),
  };
  const store = inventoryGlobals(
    libraries.slice(1),
    {
      repository: 'Database-Clarity/Live-Clarity-Database',
      revision: SOURCE,
      locate: (hash, lang) => ({ path: `tooltips/${hash}.json`, selector: ['text', lang, 'text'] }),
    },
    () => {
      throw new Error('unexpected id');
    },
  );
  const pushed: Record<number, string> = {};
  for (const d of c.live) pushed[d.hash] = await publishableHash(d, {});
  const sourceTree: Record<string, string> = {
    '.publisher/PIN': put({
      sourceSha: 'c'.repeat(40),
      sha256: 'd'.repeat(64),
      capabilities: [
        'elementTags',
        'sandboxPointers',
        'inactiveMoves',
        'clearedRemovals',
        'globalsRelease',
        'globalsInPlaceV1',
        'aliasUploadStampV1',
        ...(c.dormant === false ? [] : ['dormantAssociationsV1']),
        'referenceUploadStampV1',
      ],
    }),
    'config/permissions.json': put({ users: { 1: { login: 'alice', role: 'maintainer' } } }),
    'config/globals-in-place.json': put({
      state: 'active',
      destination: 'converter-v2-test',
      legacyData: SOURCE,
      legacyLive: LIVE,
      migratedLive: LIVE,
    }),
    'globals/layout.json': put({ version: 1, aggregates: store.aggregates }),
    'globals/live/converter-v2-test.json': put({
      version: 1,
      destination: 'converter-v2-test',
      store,
    }),
    'live/pushed.json': put(pushed),
    'live/translation-roots.json': put({
      version: 1,
      destination: 'converter-v2-test',
      liveCommit: LIVE,
      roots: {},
    }),
    ...Object.fromEntries(Object.entries(c.config ?? {}).map(([path, v]) => [path, put(v)])),
    ...Object.fromEntries(c.live.map((d) => [`live/tooltips/${d.hash}.json`, put(d)])),
    ...Object.fromEntries(c.saved.map((d) => [`tooltips/${d.hash}.json`, put(d)])),
  };
  const repo = {
    tree: (commit: string) => ({ ...(commit === SOURCE ? sourceTree : liveTree) }),
    blob: (oid: string) => blobs.get(oid)!,
    writeBlob: (bytes: string) => {
      const oid = createHash('sha1').update(bytes).digest('hex');
      blobs.set(oid, bytes);
      return oid;
    },
    ancestor: () => true,
  };
  const pub = new Publisher(
    repo as never,
    {
      repo: 'Database-Clarity/Live-Clarity-Database',
      dataBranch: 'editor-data',
      liveBranch: 'converter-v2-test',
      facts,
      aliases: c.aliases ?? {},
      sandboxConflicts: c.sandboxConflicts ?? {},
      generatorSha: 'e'.repeat(40),
      publisherSha: 'f'.repeat(40),
      now: () => NEW_TIME,
    } as never,
  );
  const chosen = c.publish ?? [100];
  const selected = c.saved.filter(({ hash }) => chosen.includes(hash));
  const aliases = pub.aliasesAt(sourceTree);
  const moves = pub.movesWithCleared(sourceTree, selected);
  const payload = { kind: 'push', hashes: chosen, requester: { id: 1, login: 'alice' } } as const;
  const inPlace = pub['inPlaceOptions'](sourceTree, payload as never, LIVE, false);
  const checked = pub.checkAndExport(sourceTree, selected, aliases, inPlace, moves, NEW_TIME);
  if ('error' in checked) throw new Error(checked.error);
  const digestOf = (d: Tooltip) => inactivePublishableHash(d, aliases, moves);
  const entries = await Promise.all(
    selected.map(async (d) => ({
      hash: d.hash,
      digest: await digestOf(d),
      tooltipBlob: sourceTree[`tooltips/${d.hash}.json`]!,
    })),
  );
  const stamps = pub['uploadStampHashes'](
    sourceTree,
    entries,
    selected,
    inPlace.baseline,
    checked.exported,
    digestOf,
  );
  const { bytes } = pub.merge(LIVE, {
    sourceCommit: SOURCE,
    generatorSha: 'e'.repeat(40),
    publisherSha: 'f'.repeat(40),
    entries,
    changed: await stamps,
    exported: checked.exported,
    now: checked.now,
    requester: payload.requester,
    inPlace: checked.inPlace,
  } as never);
  const row = JSON.parse(bytes).perks[100];
  return { associated: row.associated, kept: row.lastUpload === OLD_TIME };
}

describe('reference-only upload stamps', () => {
  it('keeps the stamp for a dormant reference (textless target)', async () => {
    expect(
      await publish({
        live: [tip(100, 'Hello'), tip(999, null)],
        saved: [tip(100, 'Hello', related(999)), tip(999, null)],
      }),
    ).toEqual({ associated: undefined, kept: true });
  });
  it('stamps when the merge drops a reference to an alias moved inactive (1A)', async () => {
    expect(
      await publish({
        aliases: { 201: { to: 200, kind: 'name' } },
        live: [tip(100, 'Hello', related(200)), tip(200, 'Target 200')],
        saved: [tip(100, 'Hello', related(201)), tip(200, 'Target 200')],
        config: { 'config/inactive.json': { 201: { by: 1, at: AT } } },
        publish: [100, 200],
      }),
    ).toEqual({ associated: undefined, kept: false });
  });
  it('stamps when a picked alias makes a new reference visible in the merge (1D)', async () => {
    expect(
      await publish({
        sandboxConflicts: { 201: [200, 300] },
        live: [tip(100, 'Hello'), tip(200, 'Target 200')],
        saved: [tip(100, 'Hello', related(201)), tip(200, 'Target 200')],
        config: {
          'config/sandbox-pointers.json': {
            version: 1,
            pointers: { 201: { to: 200, candidates: [200, 300], by: 1, at: AT } },
          },
          'config/inactive.json': { 200: { by: 1, at: AT } },
        },
      }),
    ).toEqual({ associated: [200], kept: false });
  });
  it('stamps a visible reference without dormantAssociationsV1', async () => {
    expect(
      await publish({
        dormant: false,
        live: [tip(100, 'Hello'), tip(200, 'Target 200')],
        saved: [tip(100, 'Hello', related(200)), tip(200, 'Target 200')],
      }),
    ).toEqual({ associated: [200], kept: false });
  });
});
