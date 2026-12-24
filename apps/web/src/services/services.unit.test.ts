import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest';
import { type AliasGroups, type CompendiumData, exportLegacy, isLegacyAliasStub, migrateLegacy, parseMarkup, publishableHash, type Tooltip } from '@clarity/core';
import { database } from '../../../../packages/core/test/helpers';
import { previewNumberGlobals, tooltipImports } from './tooltipImports';
import { bundleSchema } from './bundleSchema';
import { itemSchema, itemsSchema } from './generatorSchema';
import { type EditorData, useDataStore, withSandboxPicks } from '../stores/data';
import { canonicalHash, navigationGroups, variantHashes } from '../features/navigation/catalog';
import { tooltipTextSources } from '../features/editor/references';
import { bundleUrl, inactiveMovesUrl, loadBundle } from './bundle';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { categoryGroups, categorySpecs, nonEmptyCategories, presentCategories, previousCategoryLabel, unknownCategoryLabel } from './categoryLabels';
import { createDraftStore } from '../stores/drafts';
import { createIndexedDbStorage, type Drafts } from './draftStorage';
import { editorDraft, type EditorDraft, editorDraftIndex, editorDraftSchema, knownDraft, knownDraftIndex, rangeText, setEditorDraftFetch, sourceChanged } from './editorDrafts';
import { z } from 'zod';
import { errorMessage, fetchJson, fetchOptionalJson } from './http';
import { requestData } from './dataRequests';
import { validateJsonBytes } from './jsonValidation';
import { plainError, requestError, serverError } from './httpError';
import { getLegacyHistory, type LegacyLane, legacyRevisionCache } from './legacyHistory';
import { rememberReturnPath, safeReturnPath, takeReturnPath } from './returnPath';

describe("aliasGroups", () => {
const at = '2026-11-15T00:00:00Z';

const group = (members: number[], categoryId = 'weapon-trait') => ({
  members,
  kind: 'S' as const,
  basis: { name: 'Twin', categoryId },
  by: { id: '1', login: 'maintainer' },
  at,
});

const groups: AliasGroups = {
  version: 1,
  groups: { 10: group([10, 20]), 11: group([11, 21], 'weapon-trait-enhanced') },
  rejected: {},
};

function fixture(): EditorData {
  const item = (hash: number, baseHash?: number) =>
    itemSchema.parse({
      hash,
      name: 'Twin',
      icon: '',
      inGameDescription: 'Same text',
      categoryId: baseHash ? 'weapon-trait-enhanced' : 'weapon-trait',
      plugCategoryHash: 100,
      isEnhanced: baseHash !== undefined,
      exotic: false,
      baseHash,
    });
  return {
    categories: [{ id: 'weapon-trait', label: 'Traits', group: 'Weapons', order: 1 }],
    items: { 10: item(10), 20: item(20), 11: item(11, 10), 21: item(21, 20) },
    aliases: {},
    sandboxConflicts: {},
    bundle: bundleSchema.parse({
      sourceCommit: 'a'.repeat(40),
      generatedAt: at,
      tooltips: {
        10: {
          hash: 10,
          text: { en: { text: 'Canonical', updatedAt: at, updatedBy: '1' } },
          associated: [],
        },
      },
      permissions: { users: {} },
      pushed: {},
      aliasGroups: groups,
    }),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  useDataStore.setState({ status: 'idle', data: null, error: null });
});


it('preserves the real tooltip census and import lookup when group config is absent', () => {
  const tooltips = Object.fromEntries(
    migrateLegacy(database('intermediate')).map((t) => [t.hash, t]),
  );
  expect(Object.keys(tooltips)).toHaveLength(2761);
  const original = fixture();
  const bundle = bundleSchema.parse({ ...original.bundle, tooltips, aliasGroups: undefined });
  const data = withSandboxPicks({ ...original, bundle }, undefined);
  expect(data.aliases).toBe(original.aliases);
  const before = tooltipImports(tooltips, {}, 'en', original.aliases);
  const after = tooltipImports(data.bundle.tooltips, {}, 'en', data.aliases);
  for (const hash of Object.keys(tooltips)) expect(after[hash], hash).toBe(before[hash]);
});


it('loads the snapshot groups, routes member searches once, and preserves enhanced identity', () => {
  const data = withSandboxPicks(fixture(), undefined);
  expect(data.aliases).toEqual({ 20: { to: 10, kind: 'name' }, 21: { to: 11, kind: 'name' } });
  expect(canonicalHash(20, data)).toBe(10);
  expect(canonicalHash(21, data)).toBe(10);
  expect(variantHashes(10, data)).toEqual([10, 11]);
  expect(
    navigationGroups(data, '20').flatMap((g) =>
      g.sections.flatMap((s) => s.items.map((i) => i.hash)),
    ),
  ).toEqual([10]);
  expect(tooltipTextSources(data.bundle.tooltips, {}, data.aliases).textFor(20, 'en')).toEqual({
    hash: 10,
    text: 'Canonical',
  });
  expect(data.bundle.sourceCommit).toBe('a'.repeat(40));
});


it.each([[11], [11, 21]])(
  'routes proven enhanced groups when these pointers are absent: %j',
  (...missing) => {
    const original = fixture();
    for (const hash of missing)
      original.items[hash] = { ...original.items[hash]!, baseHash: undefined };
    const data = withSandboxPicks(original, undefined);
    expect(data.aliasGroupIssues).toEqual([]);
    expect(canonicalHash(21, data)).toBe(10);
    expect(variantHashes(10, data)).toEqual([10, 11]);
    expect(
      navigationGroups(data, '21').flatMap((g) =>
        g.sections.flatMap((s) => s.items.map((i) => i.hash)),
      ),
    ).toEqual([10]);
  },
);


it('recomposes from generated aliases on pick refresh, removal, and repeated refresh', async () => {
  const original = fixture();
  const grouped = withSandboxPicks(original, undefined);
  const pointers = {
    version: 1 as const,
    pointers: { 90: { to: 20, candidates: [20, 30], by: 1, at } },
  };
  const picked = withSandboxPicks(grouped, pointers, { 90: [20, 30] });
  expect(picked.aliases[90]).toEqual({ to: 10, kind: 'sandbox' });
  const refreshed = withSandboxPicks(picked, undefined);
  expect(refreshed.aliases).toEqual(grouped.aliases);
  expect(withSandboxPicks(refreshed, undefined).aliases).toEqual(grouped.aliases);
  const tooltip = original.bundle.tooltips[10]!;
  expect(await publishableHash(tooltip, refreshed.aliases)).toBe(
    await publishableHash(tooltip, grouped.aliases),
  );
  expect(await publishableHash(tooltip, grouped.aliases)).not.toBe(
    await publishableHash(tooltip, {}),
  );
  const restored = withSandboxPicks(
    { ...refreshed, bundle: { ...refreshed.bundle, aliasGroups: undefined } },
    undefined,
  );
  expect(restored.aliases).toEqual({});
});


it('preserves explicit flags, reports drift, and rejects malformed groups without fallback', () => {
  const data = fixture();
  expect(data.items[21]).toMatchObject({ isEnhanced: true, exotic: false });
  data.items[20] = { ...data.items[20]!, categoryId: 'armor-mod' };
  const drifted = withSandboxPicks(data, undefined);
  expect(drifted.aliases[20]).toBeUndefined();
  expect(drifted.aliasGroupIssues?.length).toBeGreaterThan(0);
  expect(() =>
    bundleSchema.parse({ ...data.bundle, aliasGroups: { ...groups, version: 2 } }),
  ).toThrow();
  expect(() => withSandboxPicks({ ...fixture(), sandboxConflicts: undefined }, undefined)).toThrow(
    'conflicts unavailable',
  );
});


it('preserves the unavailable-sandbox-facts degrade for empty groups and active picks', () => {
  const original = fixture();
  const data = {
    ...original,
    sandboxConflicts: undefined,
    bundle: { ...original.bundle, aliasGroups: { version: 1 as const, groups: {}, rejected: {} } },
  };
  const pointers = {
    version: 1 as const,
    pointers: {
      90: { to: 20, candidates: [20, 30], by: 1, at },
    },
  };
  const unavailable = withSandboxPicks(data, pointers);
  expect(unavailable.aliases).toEqual({});
  expect(unavailable.bundle.sandboxPointers).toEqual(pointers);
  expect(withSandboxPicks(unavailable, pointers, { 90: [20, 30] }).aliases[90]).toEqual({
    to: 20,
    kind: 'sandbox',
  });
  expect(() =>
    withSandboxPicks({ ...data, bundle: { ...data.bundle, aliasGroups: groups } }, pointers),
  ).toThrow('conflicts unavailable');
});


it('renders nested and global imports through the real resolver, ignoring stale alias text', () => {
  const data = withSandboxPicks(fixture(), undefined);
  const tooltip = (hash: number, text: string) => ({
    hash,
    text: { en: { text, updatedAt: at, updatedBy: '1' } },
    associated: [],
  });
  const saved = {
    ...data.bundle.tooltips,
    1: tooltip(1, 'export Shared (\nimport main from 20\n)'),
    20: tooltip(20, 'Archived member must never render'),
    30: tooltip(30, 'import Shared from global'),
    40: tooltip(40, 'import main from 41'),
    41: tooltip(41, 'import main from 40'),
  };
  for (const lookupOnly of [false, true]) {
    const imports = tooltipImports(saved, {}, 'en', data.aliases, { lookupOnly });
    const render = (text: string) => parseMarkup(text, { imports, variables: '', titles: '' });
    const direct = render('import main from 20');
    expect(JSON.stringify(direct.lines)).toContain('Canonical');
    expect(JSON.stringify(render('import main from 30').lines)).toContain('Canonical');
    expect(JSON.stringify(direct)).not.toContain('Archived member');
    expect(render('import main from 40').diagnostics.length).toBeGreaterThan(0);
    expect(render('import main from 999').diagnostics.length).toBeGreaterThan(0);
  }
});


it('loads, reloads, fails closed, and restores through the real bundle and generator readers', async () => {
  const data = fixture();
  let malformed = false;
  let empty = false;
  let sandboxUnavailable = true;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/bundle.json'))
        return Response.json({
          ...data.bundle,
          ...(empty
            ? {
                aliasGroups: { version: 1, groups: {}, rejected: {} },
                sandboxPointers: {
                  version: 1,
                  pointers: {
                    90: { to: 20, candidates: [20, 30], by: 1, at },
                  },
                },
              }
            : {}),
          ...(malformed ? { aliasGroups: {} } : {}),
        });
      if (url.endsWith('/sandboxConflicts.json') && sandboxUnavailable)
        return new Response('', { status: 503 });
      if (url.includes('/config/inactive.json')) return new Response('', { status: 404 });
      if (url.endsWith('/categories.json')) return Response.json(data.categories);
      if (url.endsWith('/items.json')) return Response.json(data.items);
      return Response.json({});
    }),
  );
  await useDataStore.getState().load();
  expect(useDataStore.getState().status).toBe('error');
  expect(useDataStore.getState().error).toContain('conflicts unavailable');
  empty = true;
  await useDataStore.getState().load();
  expect(useDataStore.getState().status).toBe('ready');
  expect(useDataStore.getState().data?.aliases).toEqual({});
  empty = false;
  sandboxUnavailable = false;
  await useDataStore.getState().load();
  expect(useDataStore.getState().data?.aliases[20]).toEqual({ to: 10, kind: 'name' });
  await useDataStore.getState().load();
  expect(useDataStore.getState().data?.aliases[21]).toEqual({ to: 11, kind: 'name' });
  malformed = true;
  await useDataStore.getState().load();
  expect(useDataStore.getState().status).toBe('error');
  malformed = false;
  await useDataStore.getState().load();
  expect(useDataStore.getState().status).toBe('ready');
});
});


describe("bundle", () => {
const bundle = {
  sourceCommit: 'a'.repeat(40),
  generatedAt: '2026-11-14T00:00:00Z',
  tooltips: {},
  permissions: { users: {} },
  pushed: {},
};

afterEach(() => vi.unstubAllGlobals());

function serve(moves: unknown, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url === bundleUrl
        ? Response.json(bundle)
        : url.startsWith(inactiveMovesUrl + '?at=')
          ? Response.json(moves, { status })
          : new Response('', { status: 404 }),
    ),
  );
}


it('loads authoritative moves for every role without waiting for a rebuilt bundle', async () => {
  const moves = { 123: { by: 1, at: '2026-11-14T00:00:00Z' } };
  serve(moves);
  expect((await loadBundle()).inactiveMoves).toEqual(moves);
  serve({});
  expect((await loadBundle()).inactiveMoves).toEqual({});
  expect(vi.mocked(fetch).mock.calls[1][1]).toMatchObject({ cache: 'no-store' });
});


it('treats an absent file as empty, and fails closed on malformed data or upstream failure', async () => {
  serve({}, 404);
  expect((await loadBundle()).inactiveMoves).toEqual({});
  serve({ 123: { by: 'injected' } });
  await expect(loadBundle()).rejects.toThrow();
  serve({}, 502);
  await expect(loadBundle()).rejects.toThrow('502');
});


it('ignores legacy embedded usages while preserving the catalogue', () => {
  const id = 'g_aaaaaaaa';
  const globals = {
    entries: [
      {
        version: 1,
        id,
        kind: 'variables',
        name: 'Damage',
        revision: 'r1',
        definitions: {
          en: { body: '10%', revision: 'r1', updatedAt: bundle.generatedAt, updatedBy: 'a' },
        },
        nameHistory: [],
      },
    ],
    sync: { status: 'current', causeIds: [], lastFailure: null, causeEntries: {} },
  };
  expect(
    bundleSchema.parse({ ...bundle, globals: { ...globals, usages: { [id]: {} } } }).globals,
  ).toEqual(globals);
});
});


describe("categoryLabels", () => {
// Every category id in Description-data-generator templates/v2/categories.json (2026-11-12).
const generatorIds = [
  'armor-trait-exotic',
  'armor-trait-exotic-class-item',
  'armor-mod-general',
  'armor-set-bonus',
  'armor-mod-combat',
  'armor-mod-activity',
  'armor-mod-seasonal',
  'weapon-perk',
  'weapon-perk-exotic',
  'weapon-trait',
  'weapon-trait-exotic',
  'weapon-trait-origin',
  'weapon-trait-origin-exotic',
  'weapon-trait-enhanced',
  'weapon-trait-enhanced-exotic',
  'weapon-frame',
  'weapon-frame-exotic',
  'weapon-frame-enhanced',
  'weapon-frame-enhanced-exotic',
  'weapon-catalyst-exotic',
  'weapon-mod',
  'weapon-perk-enhanced',
  'weapon-perk-enhanced-exotic',
  'weapon-trait-origin-enhanced',
  'weapon-trait-origin-enhanced-exotic',
  'weapon-mod-enhanced',
  'weapon-mod-enhanced-exotic',
  'subclass-fragment',
  'subclass-aspect',
  'subclass-super',
  'subclass-grenade',
  'subclass-melee',
  'subclass-class',
  'subclass-movement',
  'verbs',
  'ghost-mod',
];

const derivedIds = ['weapon-attachment', 'attachment-effect', 'inactive-placeholder'];


describe('category registry', () => {
  it('labels, groups, and orders every generator and derived category', () => {
    for (const id of [...generatorIds, ...derivedIds]) {
      expect(categorySpecs[id], id).toBeDefined();
      expect(categoryGroups).toContain(categorySpecs[id].group);
    }
    const orders = Object.values(categorySpecs).map((entry) => entry.order);
    expect(new Set(orders).size).toBe(orders.length);
  });

  it('follows the approved rules: plural labels, Ghost on its own, groups in order', () => {
    expect(categorySpecs['ghost-mod'].group).toBe('Ghost');
    expect(categorySpecs['weapon-trait-origin-enhanced'].label).toBe('Enhanced Origin Traits');
    expect(categorySpecs['armor-mod-seasonal'].label).toBe('Artifact Perks');
    expect(categorySpecs['armor-trait-exotic'].label).toBe('Exotic Armor');
    expect(categorySpecs['armor-trait-exotic-class-item']).toMatchObject({
      label: 'Exotic Class Items',
      group: 'Armor',
    });
    // Directly after Exotic Armor in the Armor area.
    const armour = Object.entries(categorySpecs)
      .filter(([, entry]) => entry.group === 'Armor')
      .sort(([, a], [, b]) => a.order - b.order)
      .map(([id]) => id);
    expect(armour.slice(0, 2)).toEqual(['armor-trait-exotic', 'armor-trait-exotic-class-item']);
    const rank = (id: string) => categoryGroups.indexOf(categorySpecs[id].group);
    const byOrder = Object.keys(categorySpecs).sort(
      (a, b) => categorySpecs[a].order - categorySpecs[b].order,
    );
    const ranks = byOrder.map(rank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(
      Math.max(...Object.values(categorySpecs).map((entry) => entry.label.length)),
    ).toBeLessThan(32);
  });

  it('presents generator categories without touching ids or legacy types', () => {
    const [presented] = presentCategories([
      {
        id: 'weapon-trait',
        label: 'Weapon Trait',
        group: 'Weapons',
        order: 120,
        legacyType: 'Weapon Trait',
      },
    ]);
    expect(presented).toEqual({
      id: 'weapon-trait',
      label: 'Weapon Traits',
      group: 'Weapons',
      order: 100,
      legacyType: 'Weapon Trait',
    });
  });

  it('lists presented categories in the editor order, not the generator order', () => {
    const presented = presentCategories([
      { id: 'ghost-mod', label: 'Ghost Mod', group: 'Ghost', order: 400 },
      { id: 'subclass-super', label: 'Subclass Super', group: 'Subclasses', order: 320 },
      { id: 'armor-mod-general', label: 'Armor Mod General', group: 'Armor', order: 20 },
      { id: 'weapon-perk', label: 'Weapon Perk', group: 'Weapons', order: 100 },
    ]);
    expect(presented.map((entry) => entry.label)).toEqual([
      'Weapon Parts',
      'Armor Mods',
      'Ghost Mods',
      'Supers',
    ]);
  });

  it('keeps an unknown id as a visible warning', () => {
    const [presented] = presentCategories([
      { id: 'brand-new', label: 'Brand New', group: 'X', order: 1 },
    ]);
    expect(presented).toMatchObject({ label: unknownCategoryLabel('brand-new'), group: 'Other' });
    expect(presented.label).toBe('Other: brand-new');
  });

  it('keeps old names as search aliases', () => {
    expect(previousCategoryLabel('weapon-trait')).toBe('Weapon Trait');
    expect(previousCategoryLabel('armor-set-bonus')).toBe('');
    expect(previousCategoryLabel('nope')).toBe('');
  });

  it('hides categories without items from pickers', () => {
    const items = { 1: { categoryId: 'a' } };
    const categories = [{ id: 'a' }, { id: 'b' }];
    expect(nonEmptyCategories({ categories, items })).toEqual([{ id: 'a' }]);
  });

  it('leaves no old category label in UI code', () => {
    const old = Object.values(categorySpecs)
      .map((entry) => entry.was)
      .filter((label): label is string => !!label);
    const root = join(__dirname, '..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(tsx?|scss)$/.test(name) && !/\.test\./.test(name)) files.push(path);
      }
    };
    walk(root);
    const offenders: string[] = [];
    for (const file of files) {
      if (file.endsWith('categoryLabels.ts')) continue;
      const text = readFileSync(file, 'utf8')
        .split(String.fromCharCode(10))
        .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
        .join(String.fromCharCode(10));
      for (const label of old) {
        // The usage index passes these legacy protocol values to core's condition resolver;
        // they are not category labels shown in the UI. Keep every other literal checked.
        if (
          file === join(root, 'features', 'globals', 'usages.ts') &&
          ['Weapon Catalyst Exotic', 'Weapon Perk Exotic'].includes(label)
        )
          continue;
        // The Feature showcase preview passes this legacy parser type to core's markup parser.
        // Exempt only the exact parser options object.
        const scanned =
          file === join(root, 'features', 'tooltip', 'TooltipPage.tsx') && label === 'Weapon Trait'
            ? text.replace(
                "{ ...showcaseGlobals, type: 'Weapon Trait', allowBaseEnhanced: true }",
                '',
              )
            : text;
        if (new RegExp(`(['"\`])${label.replace(/[&]/g, '\\$&')}\\1`).test(scanned)) {
          offenders.push(`${file}: ${label}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
});


describe("draftStorage.channel", () => {
const base: Tooltip = {
  hash: 10,
  text: { en: { text: 'one', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'owner' } },
  associated: [],
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));


describe('draft storage channel (real IndexedDB, real BroadcastChannel)', () => {
  it('tells other tabs about a write, never the tab that made it', async () => {
    const mine = createIndexedDbStorage('tooltips:channel-a', 'tab-a');
    const other = createIndexedDbStorage('tooltips:channel-a', 'tab-b');
    const heardByMe = vi.fn();
    const heardByOther = vi.fn();
    const stopMine = mine.subscribe!(heardByMe);
    const stopOther = other.subscribe!(heardByOther);
    await mine.read();
    await mine.write({ 10: { base, next: base } });
    await settle();
    expect(heardByOther).toHaveBeenCalledTimes(1);
    expect(heardByMe).not.toHaveBeenCalled();
    stopMine();
    stopOther();
  });

  it('a store writing its own drafts (a conflict rebase, Reload, Keep mine) is never flagged external', async () => {
    const store = createDraftStore(createIndexedDbStorage('tooltips:channel-b', 'tab-c'));
    await store.getState().hydrate();
    store.getState().edit(base, 'en', 'two', 'alice');
    await store.getState().flush();
    await store.getState().keepMine();
    await store.getState().reloadFromStorage((_ancestor, mine) => mine);
    await settle();
    expect(store.getState().external).toBe(false);
    expect(store.getState().error).toBeNull();
  });

  it('brings a write of a second tab to the first', async () => {
    const first = createDraftStore(createIndexedDbStorage('tooltips:channel-c', 'tab-d'));
    const second = createDraftStore(createIndexedDbStorage('tooltips:channel-c', 'tab-e'));
    await first.getState().hydrate();
    await second.getState().hydrate();
    second.getState().edit(base, 'en', 'from the second tab', 'bob');
    await second.getState().flush();
    await settle();
    expect(first.getState().drafts).toEqual(second.getState().drafts);
    expect(first.getState().external).toBe(false);
    expect(second.getState().external).toBe(false);
  });
});
});


describe("editorDrafts", () => {
const draftFixture = (hash: number, text = 'Old source'): EditorDraft => ({
  schemaVersion: 1,
  hash,
  english: `Draft for ${hash}`,
  sourceCommit: 'a'.repeat(40),
  source: { tab: 'Weapon Perks', gid: '7', range: 'C3:D3', text },
  styleGuide: 'v1',
  createdAt: '2026-11-11T00:00:00Z',
  model: 'claude-opus-5-5',
});

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });


afterEach(() => setEditorDraftFetch(undefined));


it('asks for the index once per session and treats a failure as no drafts', async () => {
  const fetcher = vi.fn(async () => json({ schemaVersion: 1, hashes: [10, 11] }));
  setEditorDraftFetch(fetcher);
  expect(knownDraftIndex()).toBeUndefined();
  const [a, b] = await Promise.all([editorDraftIndex(), editorDraftIndex()]);
  expect(a).toBe(b);
  expect([...a]).toEqual([10, 11]);
  expect(knownDraftIndex()).toBe(a);
  await editorDraftIndex();
  expect(fetcher).toHaveBeenCalledTimes(1);

  for (const failing of [
    async () => json({}, 404),
    async () => json({ schemaVersion: 2, hashes: [] }),
    async () => {
      throw new TypeError('Failed to fetch');
    },
  ]) {
    setEditorDraftFetch(failing);
    expect((await editorDraftIndex()).size).toBe(0);
  }
});


it('takes the update fields together only, and keeps older files valid', () => {
  const update = {
    ...draftFixture(10),
    basedOn: 'Saved text',
    mismatchNote: 'Numbers.',
    styleGuideSha: 'a'.repeat(40),
  };
  const valid = (value: object) => editorDraftSchema.safeParse(value).success;
  expect(valid(draftFixture(10))).toBe(true);
  expect(valid(update)).toBe(true);
  for (const field of ['basedOn', 'mismatchNote', 'styleGuideSha'])
    expect(valid({ ...update, [field]: undefined }), field).toBe(false);
  expect(valid({ ...update, english: 'Saved text' })).toBe(false);
});

it('reads one draft per tooltip, rejects another hash, and retries a failure', async () => {
  let fail = true;
  const fetcher = vi.fn(async (path: string) => {
    if (fail) throw new TypeError('Failed to fetch');
    if (path === 'drafts/10.json') return json(draftFixture(10));
    if (path === 'drafts/12.json') return json(draftFixture(99));
    return json({}, 404);
  });
  setEditorDraftFetch(fetcher);
  expect(await editorDraft(10)).toBeNull();
  fail = false;
  expect((await editorDraft(10))?.english).toBe('Draft for 10');
  await editorDraft(10);
  expect(fetcher.mock.calls.filter(([path]) => path === 'drafts/10.json')).toHaveLength(2);
  expect(await editorDraft(12)).toBeNull();
  expect(await editorDraft(13)).toBeNull();
});


it('knows a draft without a request only once it arrived, and only the one the index lists', async () => {
  const newer = '2026-11-12T00:00:00Z';
  const update = { basedOn: 'Saved', mismatchNote: 'Numbers.', styleGuideSha: 'a'.repeat(40) };
  const fetcher = vi.fn(async (path: string) => {
    if (path === 'index.json')
      return json({
        schemaVersion: 1,
        hashes: [10],
        // The branch moved on after this index was read: 12's file is newer than its entry.
        updates: [11, 12].map((hash) => ({
          hash,
          basedOnSha: 'b'.repeat(40),
          createdAt: draftFixture(hash).createdAt,
        })),
      });
    const hash = Number(/\d+/.exec(path)![0]);
    if (hash === 14) return json({}, 404);
    return json({
      ...draftFixture(hash),
      ...(hash === 11 || hash === 12 ? update : {}),
      ...(hash === 12 ? { createdAt: newer } : {}),
    });
  });
  setEditorDraftFetch(fetcher);
  const all = [10, 11, 12, 13, 14];
  const known = () => all.filter((hash) => knownDraft(hash));
  const pending = all.map(editorDraft);
  expect(known()).toEqual([]);
  await Promise.all(pending);
  // Without an index nothing is listed yet.
  expect(known()).toEqual([]);
  await editorDraftIndex();
  const asked = fetcher.mock.calls.length;
  expect(known()).toEqual([10, 11]);
  expect(knownDraft(10)).toBe(await editorDraft(10));
  expect(fetcher).toHaveBeenCalledTimes(asked);
  // A new source starts from nothing, also when an answer of the old one comes late.
  let answer!: (response: Response) => void;
  setEditorDraftFetch(() => new Promise((resolve) => (answer = resolve)));
  const late = editorDraft(10);
  setEditorDraftFetch(async () => json({ schemaVersion: 1, hashes: [10] }));
  await editorDraftIndex();
  answer(json(draftFixture(10)));
  await late;
  expect(known()).toEqual([]);
});


it('reads ordered references and rejects malformed reference lists', async () => {
  const draft = draftFixture(10);
  setEditorDraftFetch(async () =>
    json({ ...draft, references: [14, { hash: 12, kind: 'key-context' }, { hash: 13 }] }),
  );
  expect((await editorDraft(10))?.references).toEqual([
    { hash: 14, kind: 'related' },
    { hash: 12, kind: 'key-context' },
    { hash: 13, kind: 'related' },
  ]);
  for (const references of [
    [12, { hash: 12, kind: 'key-context' }],
    [{ hash: 12, kind: 'unknown' }],
    [-1],
    [4294967296],
    ['12'],
    null,
  ]) {
    setEditorDraftFetch(async () => json({ ...draft, references }));
    expect(await editorDraft(10)).toBeNull();
  }
});


it('compares the range text of the current Compendium with the draft source', () => {
  const cell = (row: number, col: number, plain: string) => ({
    row,
    col,
    cell: { plain, runs: [{ text: plain }] },
  });
  const data = {
    fetchedAt: '2026-11-11T00:00:00Z',
    tabs: [
      {
        gid: '7',
        name: 'Weapon Perks',
        rows: [],
        grid: [cell(3, 3, 'source'), cell(3, 2, 'Old'), cell(4, 2, 'outside'), cell(3, 4, 'E3')],
      },
    ],
  } as unknown as CompendiumData;
  expect(rangeText(data, '7', 'C3:D3')).toBe('Old\nsource');
  expect(rangeText(data, '7', 'C3, C4')).toBe('Old\noutside');
  expect(rangeText(data, '8', 'C3')).toBeUndefined();
  expect(rangeText(data, '7', 'Z9')).toBeUndefined();
  expect(sourceChanged(draftFixture(10), null)).toBeUndefined();
  expect(sourceChanged(draftFixture(10, 'Old  source'), data)).toBe(false);
  expect(sourceChanged(draftFixture(10, 'Older source'), data)).toBe(true);
  expect(
    sourceChanged({ ...draftFixture(10), source: { ...draftFixture(10).source, gid: '9' } }, data),
  ).toBe(true);
});
});


describe("http", () => {
afterEach(() => vi.unstubAllGlobals());


it('offloads known large schemas while preserving validation and custom schemas', async () => {
  const posted = vi.fn();
  class ValidationWorker {
    onmessage?: (event: { data: unknown }) => void;
    postMessage(message: { id: number; kind: 'items'; bytes: ArrayBuffer }) {
      posted(message.kind);
      queueMicrotask(() => {
        try {
          this.onmessage?.({
            data: { id: message.id, bytes: validateJsonBytes(message.kind, message.bytes) },
          });
        } catch (error) {
          this.onmessage?.({ data: { id: message.id, error: String(error) } });
        }
      });
    }
  }
  vi.stubGlobal('Worker', ValidationWorker);
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation(async () => Response.json({ 42: { hash: 43 } })),
  );
  await expect(fetchJson('/items.json', itemsSchema)).rejects.toThrow();
  expect(posted).toHaveBeenCalledWith('items');
  // The URL alone must never select a different schema.
  await expect(fetchJson('/items.json', z.object({ custom: z.string() }))).rejects.toThrow();
  expect(posted).toHaveBeenCalledTimes(1);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 404 })));
  await expect(fetchOptionalJson('/optional', itemsSchema)).resolves.toBeUndefined();
});


it('takes an early answer once, asks again on Retry, and never gives it to a fresh load', async () => {
  const answers = [new TypeError('Failed to fetch'), { items: 1 }, { items: 2 }];
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      asked.push(url);
      if (!url.startsWith(bundleUrl)) return Response.json({});
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return Response.json(answer);
    }),
  );
  const schema = z.object({ items: z.number() });
  const count = () => asked.filter((url) => url.startsWith(bundleUrl)).length;
  requestData();
  expect(count()).toBe(1);
  // A load that asks past GitHub's cache never gets the early answer.
  await expect(fetchJson(`${bundleUrl}?at=1`, schema)).resolves.toEqual({ items: 1 });
  // The first load uses it, without a second request, and reports its failure.
  await expect(fetchJson(bundleUrl, schema)).rejects.toThrow('Failed to fetch');
  expect(count()).toBe(2);
  await expect(fetchJson(bundleUrl, schema)).resolves.toEqual({ items: 2 });
  expect(count()).toBe(3);
});


it('opens the worker before the answer is there', async () => {
  const opened = vi.fn();
  class ValidationWorker {
    onmessage?: (event: { data: unknown }) => void;
    constructor() {
      opened();
    }
    postMessage({ id, bytes }: { id: number; bytes: ArrayBuffer }) {
      queueMicrotask(() => this.onmessage?.({ data: { id, bytes } }));
    }
  }
  vi.resetModules();
  const http = await import('./http');
  const { itemsSchema: schema } = await import('./generatorSchema');
  vi.stubGlobal('Worker', ValidationWorker);
  let answer!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => (answer = resolve))));
  const loading = http.fetchJson('/items.json', schema);
  expect(opened).toHaveBeenCalledTimes(1);
  answer(Response.json({}));
  await expect(loading).resolves.toEqual({});
  expect(opened).toHaveBeenCalledTimes(1);
});


it('turns raw browser fetch failures into a plain retry message', () => {
  for (const raw of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch']) {
    expect(errorMessage(new TypeError(raw))).toMatch(/Could not reach the server/);
  }
  expect(errorMessage(new Error('HTTP 500'))).toBe('HTTP 500');
  expect(errorMessage(new TypeError('x is not a function'))).toBe('x is not a function');
});
});


describe("httpError", () => {
describe('request errors people can read', () => {
  it("keeps the server's sentence and drops the JSON around it", () => {
    const error = requestError('Permissions request', 404, '{"error":"Endpoint not found"}');
    expect(error.message).toBe('Permissions request: Endpoint not found');
    expect(error.cause).toBe('{"error":"Endpoint not found"}');
  });

  it('names only the status when the body is not a JSON error', () => {
    expect(requestError('Compendium refresh', 502, '<html>Bad gateway</html>').message).toBe(
      'Compendium refresh failed (the server answered 502).',
    );
    expect(serverError('{"error":""}')).toBeUndefined();
    expect(serverError('{"error":"Bad","details":["one",2,"two"]}')).toBe('Bad; one; two');
  });

  it('makes the older "<what> HTTP <status>: <body>" messages plain', () => {
    expect(plainError(new Error('Permissions HTTP 404: {"error":"not mocked"}'))).toBe(
      'Permissions: not mocked',
    );
    expect(plainError('API HTTP 404: {"error":"Tooltip did not exist at that commit"}')).toBe(
      'Tooltip did not exist at that commit',
    );
    expect(plainError('API HTTP 403: Forbidden')).toBe('Forbidden');
    expect(plainError('API HTTP 500: {"unexpected":true}')).toBe(
      'The request failed (the server answered 500).',
    );
    expect(plainError('Tooltip 123: HTTP 404')).toBe(
      'Tooltip 123 failed (the server answered 404).',
    );
    expect(plainError('Snippets could not load: Snippets are unavailable')).toBe(
      'Snippets could not load: Snippets are unavailable',
    );
  });

  it('drops an HTML page or JSON that a message carries, keeping its own words', () => {
    expect(plainError('<html><body>Bad gateway</body></html>')).toBe(
      'The server sent a reply this page cannot read. Retry, or reload the page.',
    );
    expect(plainError('Cannot load Compendium: <!DOCTYPE html><p>oops</p>')).toBe(
      'Cannot load Compendium: the server sent a reply this page cannot read.',
    );
    expect(plainError('Save failed: {"issues":[1]}')).toBe(
      'Save failed: the server sent a reply this page cannot read.',
    );
    // Markup in a sentence (not a page) and braces in a field reference stay.
    expect(plainError('Unknown markup tag <shiny>')).toBe('Unknown markup tag <shiny>');
    expect(plainError('Fill {1:text} first')).toBe('Fill {1:text} first');
  });

  it('turns a schema check failure into a plain message', () => {
    const failed = z.object({ permissions: z.object({}) }).safeParse({ permissions: null });
    expect(failed.success).toBe(false);
    expect(plainError(failed.error)).toBe(
      'The server sent data in an unexpected shape. Retry, or reload the page.',
    );
  });
});
});


describe("jsonValidation", () => {
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).buffer;

const decode = (value: ArrayBuffer) => JSON.parse(new TextDecoder().decode(value));


it('preserves item schema output and rejects key/hash mismatches', () => {
  const item = {
    hash: 42,
    name: 'Test',
    icon: '',
    categoryId: 'weapon-perk',
    inGameDescription: '',
    extra: 'strip me',
  };
  expect(decode(validateJsonBytes('items', bytes({ 42: item })))).toEqual(
    itemsSchema.parse({ 42: item }),
  );
  expect(() => validateJsonBytes('items', bytes({ 43: item }))).toThrow(/keys must match/);
  expect(() => validateJsonBytes('items', bytes({ 42: { ...item, name: 1 } }))).toThrow();
});


it('preserves bundle schema output, including optional malformed queue handling', () => {
  const input = {
    sourceCommit: 'test',
    generatedAt: '2026-11-04T08:00:00Z',
    tooltips: {},
    permissions: { users: {} },
    pushed: {},
    publishQueue: 'bad',
    extra: true,
  };
  expect(decode(validateJsonBytes('bundle', bytes(input)))).toEqual(
    JSON.parse(JSON.stringify(bundleSchema.parse(input))),
  );
  expect(() => validateJsonBytes('bundle', bytes({ ...input, sourceCommit: '' }))).toThrow();
});


it('rejects malformed JSON before returning a validated payload', () => {
  expect(() => validateJsonBytes('items', new TextEncoder().encode('{bad').buffer)).toThrow();
});
});


describe("legacyHistory", () => {
afterEach(() => vi.unstubAllGlobals());

it('aborts obsolete navigation only after its last consumer leaves', async () => {
  let upstream: AbortSignal | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init: RequestInit) => {
      upstream = init.signal as AbortSignal;
      return new Promise((_resolve, reject) =>
        upstream!.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        ),
      );
    }),
  );
  const first = new AbortController(),
    second = new AbortController();
  const request = getLegacyHistory(44, first.signal);
  expect(getLegacyHistory(44, second.signal)).toBe(request);
  first.abort();
  expect(upstream?.aborted).toBe(false);
  second.abort();
  expect(upstream?.aborted).toBe(true);
  await expect(request).rejects.toThrow('Aborted');
  await expect(getLegacyHistory(44, first.signal)).rejects.toThrow('Aborted');
});

const sha = 'a'.repeat(40);

it('keeps an unsignalled consumer alive when a panel navigates away', async () => {
  let upstream: AbortSignal | undefined;
  let complete!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init: RequestInit) => {
      upstream = init.signal as AbortSignal;
      return new Promise<Response>((resolve) => {
        complete = resolve;
      });
    }),
  );
  const controller = new AbortController();
  const request = getLegacyHistory(45, controller.signal);
  expect(getLegacyHistory(45)).toBe(request);
  controller.abort();
  expect(upstream?.aborted).toBe(false);
  complete(new Response('', { status: 404 }));
  expect(await request).toBeNull();
});

const lane: LegacyLane = {
  hash: 42,
  sourceHash: 42,
  verified: true,
  revisions: [
    {
      commit: sha,
      author: 'Author',
      date: '2024-01-01T00:00:00Z',
      message: 'First',
      text: { en: 'Old' },
    },
    {
      commit: 'b'.repeat(40),
      author: 'Author',
      date: '2024-02-01T00:00:00Z',
      message: 'Delete',
      text: null,
    },
  ],
};

it('compares each publish with the publish before it', async () => {
  const cache = legacyRevisionCache(lane);
  const entries = cache.peekPage(1)!;
  // Newest first: the deletion, then the older text.
  const deletion = await cache.load(entries, 0, 1, false);
  expect(deletion.revision).toBeNull();
  expect(deletion.previous?.text.en?.text).toBe('Old');
  expect(deletion.hasPredecessor).toBe(true);
  expect(deletion.previousCommit?.commit).toBe(sha);
  const earliest = await cache.load(entries, 1, 1, false);
  expect(earliest.revision?.text.en?.text).toBe('Old');
  expect(earliest.hasPredecessor).toBe(false);
});

it('shares concurrent immutable loads, rejects wrong identity, and retries failures', async () => {
  const fetch = vi.fn().mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          schemaVersion: 1,
          hash: 42,
          cutoff: sha,
          mappingCommit: sha,
          lanes: [lane],
        }),
      ),
  );
  vi.stubGlobal('fetch', fetch);
  const first = getLegacyHistory(42);
  expect(getLegacyHistory(42)).toBe(first);
  expect((await first)?.hash).toBe(42);
  expect(fetch).toHaveBeenCalledTimes(1);
  await expect(getLegacyHistory(43)).rejects.toThrow('identity mismatch');
  fetch.mockResolvedValue(new Response('', { status: 404 }));
  expect(await getLegacyHistory(43)).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(3);
});
});

describe("returnPath", () => {
describe('safeReturnPath', () => {
  it('keeps in-app routes with a query', () => {
    expect(safeReturnPath('/t/12345')).toBe('/t/12345');
    expect(safeReturnPath('/t/12345?lang=de')).toBe('/t/12345?lang=de');
  });
  it('rejects protocol-relative and absolute URLs', () => {
    expect(safeReturnPath('//evil.example')).toBe('/');
    expect(safeReturnPath('https://evil.example')).toBe('/');
    expect(safeReturnPath('/\\evil.example')).toBe('/');
  });
  it('rejects the auth routes', () => {
    expect(safeReturnPath('/auth/callback')).toBe('/');
    expect(safeReturnPath('/auth/callback?session=x')).toBe('/');
    expect(safeReturnPath('/auth')).toBe('/');
  });
  it('rejects auth routes however the router would normalise them', () => {
    expect(safeReturnPath('/%61uth/callback?session=secret')).toBe('/');
    expect(safeReturnPath('/%41UTH/callback?session=secret')).toBe('/');
    expect(safeReturnPath('/AUTH/callback')).toBe('/');
    expect(safeReturnPath('/Auth')).toBe('/');
    expect(safeReturnPath('/auth/')).toBe('/');
    expect(safeReturnPath('/t/../auth/callback?session=secret')).toBe('/');
    expect(safeReturnPath('/t/%2e%2e/auth/callback')).toBe('/');
    expect(safeReturnPath('/./auth/callback')).toBe('/');
    expect(safeReturnPath('/t/1/../../auth')).toBe('/');
    expect(safeReturnPath('/auth#fragment')).toBe('/');
    expect(safeReturnPath('/t/..//auth/callback?session=secret')).toBe('/');
    expect(safeReturnPath('/.//auth/callback?session=secret')).toBe('/');
    expect(safeReturnPath('/t//../auth/callback')).toBe('/');
  });
  it('keeps ordinary routes that merely resemble auth or contain dot segments', () => {
    expect(safeReturnPath('/authors')).toBe('/authors');
    expect(safeReturnPath('/t/1/../2?lang=de')).toBe('/t/1/../2?lang=de');
    expect(safeReturnPath('/t/1?next=/auth/callback')).toBe('/t/1?next=/auth/callback');
  });
  it('rejects encoded slashes, backslashes, controls and malformed escapes', () => {
    expect(safeReturnPath('/t%2f..%2fauth/callback')).toBe('/');
    expect(safeReturnPath('/t%2F1')).toBe('/');
    expect(safeReturnPath('/t%5cevil')).toBe('/');
    expect(safeReturnPath('/t%5Cevil')).toBe('/');
    expect(safeReturnPath('/t/%0a1')).toBe('/');
    expect(safeReturnPath('/t/%00')).toBe('/');
    expect(safeReturnPath('/t/%7f')).toBe('/');
    expect(safeReturnPath('/t/%zz')).toBe('/');
    expect(safeReturnPath('/t/%')).toBe('/');
    expect(safeReturnPath('/t/%e0%a4%a')).toBe('/');
  });
  it('rejects missing and malformed values', () => {
    expect(safeReturnPath(null)).toBe('/');
    expect(safeReturnPath(undefined)).toBe('/');
    expect(safeReturnPath('')).toBe('/');
    expect(safeReturnPath('t/1')).toBe('/');
    expect(safeReturnPath(42)).toBe('/');
    expect(safeReturnPath('/t/1\n/evil')).toBe('/');
    expect(safeReturnPath(`/${'a'.repeat(3000)}`)).toBe('/');
  });
});


describe('remembered return path', () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('returns the remembered path once, then clears it', () => {
    rememberReturnPath({ pathname: '/t/12345', search: '?lang=de' });
    expect(takeReturnPath()).toBe('/t/12345?lang=de');
    expect(takeReturnPath()).toBe('/');
  });
  it('does not store auth routes', () => {
    rememberReturnPath({ pathname: '/auth/callback', search: '?session=secret' });
    expect(takeReturnPath()).toBe('/');
  });
  it('never stores or returns an encoded callback with its session value', () => {
    rememberReturnPath({ pathname: '/%61uth/callback', search: '?session=secret' });
    expect(takeReturnPath()).toBe('/');
    rememberReturnPath({ pathname: '/t/../auth/callback', search: '?session=secret' });
    expect(takeReturnPath()).toBe('/');
    sessionStorage.setItem('clarity-editor-return-path', '/%61uth/callback?session=secret');
    expect(takeReturnPath()).toBe('/');
    rememberReturnPath({ pathname: '/t/..//auth/callback', search: '?session=secret' });
    expect(takeReturnPath()).toBe('/');
    sessionStorage.setItem('clarity-editor-return-path', '/.//auth/callback?session=secret');
    expect(takeReturnPath()).toBe('/');
  });
  it('falls back to / when storage throws', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    });
    expect(() => rememberReturnPath({ pathname: '/t/1', search: '' })).not.toThrow();
    expect(takeReturnPath()).toBe('/');
  });
});
});


describe("tooltipImports", () => {
const tooltip = (hash: number, text: string): Tooltip => ({
  hash,
  text: { en: { text, updatedAt: '2026-10-27T00:00:00Z', updatedBy: 'owner' } },
  associated: [],
});


test('Review uses the exported dependency language and authored lookup keeps its own cell', () => {
  const translated = (
    hash: number,
    en: string,
    de: string,
    sourceUpdatedAt = '2025-01-01T00:00:00Z',
  ) => {
    const doc = tooltip(hash, en);
    doc.text.de = { ...doc.text.en!, text: de, sourceUpdatedAt };
    return doc;
  };
  const retired = translated(14, 'New 7.', 'Alt #{=1}.', '2026-10-27T00:00:00Z');
  retired.text.en!.numbers = { ids: [2], next: 3, retired: { 1: null } };
  const saved = {
    2: translated(2, 'var damage = 10', 'var damage = 5'),
    3: translated(3, 'title Detail (\nimport main from 11\n)', 'title Detail (\nAlt\n)'),
    11: translated(11, 'Nested', ''),
    12: translated(12, 'Fresh', '', '2026-10-27T00:00:00Z'),
    13: tooltip(13, 'Missing German'),
    14: retired,
  };
  const live = tooltipImports(saved, {}, 'de', {}, { lookupOnly: true, live: true });
  const authored = tooltipImports(saved, {}, 'de', {}, { lookupOnly: true });
  const exported = exportLegacy(Object.values(saved), 0);
  for (const key of Object.keys(saved)) {
    const entry = exported[key];
    expect(isLegacyAliasStub(entry)).toBe(false);
    if (!isLegacyAliasStub(entry)) expect(live[key]).toBe(entry.editor.de?.main ?? '');
  }
  expect(authored[2]).toBe('var damage = 5');
  expect(authored[11]).toBe('');
  const text = '#damage damage\n<title Info [Detail] />';
  const render = (imports: typeof live) =>
    JSON.stringify(parseMarkup(text, { variables: imports[2], titles: imports[3], imports }).lines);
  expect(render(live)).toContain('10 damage');
  expect(render(live)).toContain('Nested');
  expect(render(authored)).toContain('5 damage');
  expect(render(authored)).toContain('Alt');
});


test('constructing editor globals never reads translation text; fallback inspection waits for parsing', () => {
  const owner = tooltip(10, 'Value 4.5.');
  let reads = 0;
  owner.text.de = {
    ...owner.text.en!,
    get text() {
      reads++;
      return 'Wert #{=1}.';
    },
    sourceUpdatedAt: owner.text.en!.updatedAt,
  };
  const globals = previewNumberGlobals(owner, 'de', { variables: '', titles: '' });
  expect(reads).toBe(0);
  expect(JSON.stringify(parseMarkup('Wert #{=1}.', globals))).toContain('Wert 4,5.');
  expect(reads).toBeGreaterThan(0);
});


test('fallback remains isolated between translations with the same English number map', () => {
  const owner = tooltip(10, 'Value 4.5.');
  const fresh: Tooltip = {
    ...owner,
    text: {
      ...owner.text,
      de: { ...owner.text.en!, text: 'Wert #{=1}.', sourceUpdatedAt: owner.text.en!.updatedAt },
    },
  };
  const old: Tooltip = {
    ...fresh,
    text: { ...fresh.text, de: { ...fresh.text.de!, sourceUpdatedAt: '2025-01-01T00:00:00Z' } },
  };
  const globals = { variables: '', titles: '' };
  expect(
    JSON.stringify(parseMarkup(fresh.text.de!.text, previewNumberGlobals(fresh, 'de', globals))),
  ).toContain('Wert 4,5.');
  expect(
    JSON.stringify(parseMarkup(old.text.de!.text, previewNumberGlobals(old, 'de', globals))),
  ).toContain('Value 4.5.');
});


test('resolves nested alias imports inside titles and preserves the real cycle diagnostic', () => {
  const translated = (hash: number, english: string, german: string): Tooltip => {
    const base = tooltip(hash, english);
    return {
      ...base,
      text: {
        ...base.text,
        de: { ...base.text.en!, text: german, sourceUpdatedAt: base.text.en!.updatedAt },
      },
    };
  };
  const owner = translated(
    10,
    'Value 1.',
    'title Info (\nimport main from 12\n)\n<title Detail [Info] />',
  );
  const inner = translated(11, 'Value 4.5.', 'Schaden #{=1}.');
  const middle = translated(12, 'Value 9.', 'import main from 20');
  const a = translated(40, 'Value 2.', 'Wert #{=1}.\nimport main from 41');
  const b = translated(41, 'Value 3.', 'Wert #{=1}.\nimport main from 40');
  for (const lookupOnly of [false, true]) {
    const imports = tooltipImports(
      { 10: owner, 11: inner, 12: middle, 40: a, 41: b },
      {},
      'de',
      { 20: { to: 11, kind: 'name' } },
      { lookupOnly },
    );
    const globals = previewNumberGlobals(owner, 'de', { variables: '', titles: '', imports });
    expect(JSON.stringify(parseMarkup(owner.text.de!.text, globals))).toContain('Schaden 4,5.');
    const cycle = parseMarkup('import main from 40', globals);
    expect(cycle.diagnostics.some((issue) => issue.message.includes('possible cycle'))).toBe(true);
    expect(JSON.stringify(cycle)).not.toContain('#{=');
    expect(JSON.stringify(cycle)).toContain('Wert 2.');
    expect(JSON.stringify(cycle)).toContain('Wert 3.');
  }
});


test('resolves each imported document with its own English map, in both import modes', () => {
  const translated = (hash: number, english: string, german: string): Tooltip => {
    const base = tooltip(hash, english);
    return {
      ...base,
      text: {
        ...base.text,
        de: { ...base.text.en!, text: german, sourceUpdatedAt: base.text.en!.updatedAt },
      },
    };
  };
  const owner = translated(10, 'Value 1.5.', 'Wert #{=1}.\nimport main from 11');
  const imported = translated(11, 'Value ${2.5*2}.', 'Schaden #{=1}.');
  for (const lookupOnly of [false, true]) {
    const imports = tooltipImports({ 10: owner, 11: imported }, {}, 'de', {}, { lookupOnly });
    expect(imports[10]).toBe('Wert 1.5.\nimport main from 11');
    expect(imports[11]).toBe('Schaden ${2.5*2}.');
    const globals = previewNumberGlobals(owner, 'de', { variables: '', titles: '', imports });
    const parsed = parseMarkup(owner.text.de!.text, globals);
    expect(
      parsed.lines.flatMap((line) => line.linesContent?.map((part) => part.text) ?? []).join(' '),
    ).toBe('Wert 1,5. Schaden 5.');
  }
});


test('formats an actual token-bearing import and keeps a wholly token-free preview unchanged', () => {
  const owner = tooltip(10, 'Original 9.');
  const imported: Tooltip = {
    ...tooltip(11, 'Value ${0.5*0.5}.'),
    text: {
      en: tooltip(11, 'Value ${0.5*0.5}.').text.en!,
      de: {
        text: 'Schaden #{=1}.',
        updatedAt: '2026-10-27T00:00:00Z',
        sourceUpdatedAt: '2026-10-27T00:00:00Z',
        updatedBy: 'translator',
      },
    },
  };
  const globals = {
    variables: '',
    titles: '',
    imports: tooltipImports({ 10: owner, 11: imported }, {}, 'de', {}),
  };
  const rendered = parseMarkup('import main from 11', previewNumberGlobals(owner, 'de', globals));
  expect(rendered.lines[0].linesContent?.[0].text).toBe('Schaden 0,25.');
  expect(parseMarkup('Literal 4.5.', previewNumberGlobals(owner, 'de', globals))).toEqual(
    parseMarkup('Literal 4.5.', globals),
  );
});


test('cached saved imports stay isolated from draft edits, removal, languages and new aliases', () => {
  const saved = { 10: tooltip(10, 'saved') };
  const aliases = { 20: { to: 10, kind: 'frame' as const } };
  const draft = (text: string) => ({ 10: { base: saved[10], next: tooltip(10, text) } });
  expect(tooltipImports(saved, draft('first'), 'en', aliases)[20]).toBe('first');
  expect(tooltipImports(saved, draft('second'), 'en', aliases)[20]).toBe('second');
  expect(tooltipImports(saved, {}, 'en', aliases)[20]).toBe('saved');
  expect(tooltipImports(saved, {}, 'de', aliases)[20]).toBe('');
  expect(tooltipImports(saved, {}, 'en', {})[20]).toBeUndefined();
  expect(tooltipImports({ 10: tooltip(10, 'new saved') }, {}, 'en', aliases)[20]).toBe('new saved');
});

test('editor and preview imports resolve aliases to canonical draft text, not stale alias drafts', () => {
  const imports = tooltipImports(
    { 10: tooltip(10, 'saved') },
    {
      10: { base: tooltip(10, 'saved'), next: tooltip(10, 'canonical draft') },
      20: { base: tooltip(20, 'old'), next: tooltip(20, 'stale alias draft') },
    },
    'en',
    { 20: { to: 10, kind: 'frame' }, 99: { to: 20, kind: 'sandbox' } },
  );
  expect(imports).toEqual({ 10: 'canonical draft', 20: 'canonical draft', 99: 'canonical draft' });
});


test('lookup-only imports match indexed aliases, draft snapshots, missing languages, and nested imports', () => {
  const saved = {
    1: tooltip(1, 'Global body'),
    2: tooltip(2, 'var amount = 10'),
    3: tooltip(3, 'title Detail (\nSaved title\n)'),
    10: tooltip(10, 'import main from 31\n#amount damage\n<title Info [Detail] />'),
    11: tooltip(11, '<pve Nested />'),
    40: tooltip(40, 'import main from 41'),
    41: tooltip(41, 'import main from 40'),
  };
  const aliases = {
    20: { to: 10, kind: 'frame' as const },
    30: { to: 20, kind: 'sandbox' as const },
    31: { to: 11, kind: 'name' as const },
  };
  const draft = (hash: keyof typeof saved, text: string) => ({
    base: saved[hash],
    next: tooltip(hash, text),
  });
  const snapshots: Drafts[] = [
    {},
    {
      2: draft(2, 'var amount = 20'),
      3: draft(3, 'title Detail (\nDraft title\n)'),
      11: draft(11, '<pvp Draft nested />'),
      20: { base: tooltip(20, 'stale'), next: tooltip(20, 'stale alias draft') },
      50: { base: tooltip(50, ''), next: tooltip(50, 'draft only') },
    },
    { 10: { base: saved[10], next: { ...saved[10], text: {} } } },
  ];
  for (const drafts of snapshots)
    for (const lang of ['en', 'de'] as const) {
      const indexed = tooltipImports(saved, drafts, lang, aliases);
      const lookup = tooltipImports(saved, drafts, lang, aliases, { lookupOnly: true });
      for (const key of [...Object.keys(indexed), '999', '01', 'bad', '1.1']) {
        expect(lookup[key], `${lang}:${key}`).toEqual(indexed[key]);
        expect(key in lookup).toBe(key in indexed);
      }
      const resolve = (imports: Record<string, string>, text: string) =>
        parseMarkup(text, {
          imports,
          variables: imports[2] ?? '',
          titles: imports[3] ?? '',
        });
      for (const text of [
        'import main from 30',
        'import main from 40',
        'import main from global',
        'title Ref (\nimport main from 31\n)\n<title Info [Ref] />',
      ]) {
        expect(resolve(lookup, text)).toEqual(resolve(indexed, text));
      }
      if (lang === 'en') {
        expect(JSON.stringify(resolve(lookup, 'import main from global'))).toContain('Global body');
        if (drafts === snapshots[1]) {
          const result = JSON.stringify(resolve(lookup, 'import main from 30'));
          expect(result).toContain('Draft nested');
          expect(result).toContain('20 damage');
          expect(result).toContain('Draft title');
          expect(result).not.toContain('stale alias draft');
        }
      }
    }
});


test('lookup-only resolution reads requested documents without enumerating the catalogue', () => {
  const saved = new Proxy(
    { 10: tooltip(10, 'saved') },
    {
      ownKeys() {
        throw Error('Unexpected catalogue enumeration');
      },
    },
  );
  const imports = tooltipImports(saved, {}, 'en', {}, { lookupOnly: true });
  expect(imports[10]).toBe('saved');
  expect(imports[99]).toBeUndefined();
});
});
