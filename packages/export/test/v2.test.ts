import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseMarkup, type MarkupLine } from '@clarity/core/markup/parse';
import { describe, expect, test } from 'vitest';
import {
  buildLegacy,
  bungieIdentical,
  categoryAvailability,
  type InventoryItems,
  compile,
  compileStages,
  decodeV2,
  exportLanguages,
  filePath,
  fileUrls,
  isValidId,
  itemKeys,
  legacyPresets,
  markerChange,
  markerSet,
  newStyleFile,
  outputTokens,
  projectIndex,
  standsIn,
  styleFormats,
  styles,
  symbolIds,
  validateV2,
  type Catalog,
  type ExportConfig,
  type LanguageFiles,
  type LegacyInput,
  type SymbolRule,
  type Line,
  type StyleFile,
} from '../src/index.js';
import { configSchema, immutableChanges, migrateConfig, unknownCategories } from '../src/config.js';
import { emptyNotes, transform } from '../src/v2/transform.js';
import { lowerInput } from '../src/elementTags.js';
import { formatChange, formatMarkers } from '../src/site/format-change.js';
import { featureTable, formatSchema } from '../src/site/reference/features.js';
import { referenceDecoderSource } from '../decoder/decode-v2.mjs';
import { editorDataInput, fixtureInput, heldBytes, liveInput, sha256 } from './helpers.js';

// Config edits for the rejection table; the shapes are checked by the schema under test.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const decoder = new TextDecoder();
const json = (bytes: Uint8Array) => JSON.parse(decoder.decode(bytes));

// ---------------------------------------------------------------- small inputs
const perk = (hash: number, main: string, extra: Record<string, unknown> = {}) => ({
  hash,
  name: `Perk ${hash}`,
  type: 'Weapon Perk',
  uploadedBy: 'test',
  lastUpload: 1,
  updateTracker: { descriptions: { en: { lastUpdate: 5, updatedBy: 'a' } } },
  editor: { en: { main, secondary: main } },
  inLiveDatabase: true,
  uploadToLive: true,
  ...extra,
});
const globalsRows = {
  1: perk(1, 'export Shared (\nfrom global\n)'),
  2: perk(2, 'var C = 5'),
  3: perk(3, 'title Help (\nHelp text\n)'),
};
const catalog: Catalog = {
  categories: [
    { id: 'weapon-trait' },
    { id: 'weapon-trait-enhanced' },
    { id: 'verbs' },
    { id: 'armor-trait-exotic' },
    { id: 'weapon-frame' },
  ],
  items: {
    100: { categoryId: 'armor-trait-exotic' },
    101: { categoryId: 'verbs' },
    102: { categoryId: 'verbs' },
    200: { categoryId: 'weapon-trait' },
    201: { categoryId: 'weapon-trait-enhanced' },
    300: { categoryId: 'weapon-frame' },
    301: { categoryId: 'weapon-frame' },
    400: { categoryId: 'weapon-trait' },
  },
};
const refsInput = {
  perks: {
    ...globalsRows,
    100: perk(100, 'Exotic <arc/>uses #C <bold verbs />', {
      associated: [101, 102],
      type: 'Armor Trait Exotic',
    }),
    101: perk(101, 'Verb one\nimport main from 400'),
    102: perk(102, 'Verb two'),
    200: perk(200, 'Trait {{base}{enhanced}} 🡅', { type: 'Weapon Trait' }),
    201: {
      hash: 201,
      aliasOf: 200,
      aliasKind: 'frame',
      name: 'Trait Enhanced',
      type: 'Weapon Trait Enhanced',
    },
    250: { hash: 250, aliasOf: 200, aliasKind: 'sandbox' },
    300: perk(300, 'Frame <link Docs [https://x.example] /> <title Help [Help] />', {
      type: 'Weapon Frame',
    }),
    301: { hash: 301, aliasOf: 300, aliasKind: 'frame', name: 'Frame alias', type: 'Weapon Frame' },
    400: perk(400, 'Imported body\nimport Shared from global'),
    500: perk(500, 'No catalog item'),
  },
} as unknown as LegacyInput;

const file = (
  patch: Partial<StyleFile['data']> = {},
  style: (typeof styles)[number] = 'structured',
  shape?: 'lines' | 'text',
) =>
  newStyleFile(
    'main',
    style,
    {
      categories: [
        'armor-trait-exotic',
        'verbs',
        'weapon-trait',
        'weapon-trait-enhanced',
        'weapon-frame',
      ],
      sandboxPerks: ['weapon-trait'],
      languages: ['en'],
      keys: ['name', 'references'],
      languageFiles: 'combined',
      bungieIdentical: false,
      ...patch,
    },
    shape,
  );

const text = (plan: ReturnType<typeof compile>, hash: number) =>
  plan.expanded![hash]?.descriptions.en;

// ---------------------------------------------------------------- AC1 schema
const validConfig = (): ExportConfig => ({
  schema: 1,
  id: 'dim',
  name: 'Destiny Item Manager',
  files: [file(), { id: 'legacy', formatVersion: 1, preset: 'dim' }],
});

describe('config schema 1 (AC1)', () => {
  test('accepts every style in both shapes and every legacy preset', () => {
    for (const style of styles) {
      for (const shape of ['lines', 'text'] as const) {
        expect(() =>
          configSchema.parse({ ...validConfig(), files: [file({}, style, shape)] }),
        ).not.toThrow();
      }
    }
    for (const preset of legacyPresets) {
      expect(() =>
        configSchema.parse({ ...validConfig(), files: [{ id: 'old', formatVersion: 1, preset }] }),
      ).not.toThrow();
    }
  });

  test('upgrades saved configurable files and retained paths while preserving legacy metadata', () => {
    const current = {
      ...file({ languageFiles: 'perLanguage', languages: ['en'] }),
      uid: 'styletest',
    };
    const old = { ...current, formatVersion: 1 };
    const legacy = {
      id: 'compatibility',
      formatVersion: 1,
      preset: 'clarityV2',
      arrowFallback: true,
    };
    const until = '2099-01-01T00:00:00.000Z';
    const snapshot = { ...old, data: { ...old.data, languages: ['de'] } };
    const stored = {
      ...validConfig(),
      files: [old, legacy],
      retained: [{ path: 'dim/v1/main', uid: current.uid, formatVersion: 1, snapshot, until }],
    };
    const migrated = migrateConfig(JSON.parse(JSON.stringify(stored)));
    expect(migrated.files).toEqual([current, legacy]);
    expect(migrated.retained).toEqual([
      {
        ...stored.retained[0],
        path: 'dim/v2/main',
        formatVersion: 2,
        snapshot: { ...snapshot, formatVersion: 2 },
      },
    ]);
    expect(migrateConfig(migrated)).toEqual(migrated);
    expect(() =>
      migrateConfig({ ...stored, retained: [{ ...stored.retained[0], path: 'dim/v2/main' }] }),
    ).toThrow();
  });

  test.each([
    ['unknown top-level key', (c: Loose) => ({ ...c, extra: 1 })],
    ['unknown file key', (c: Loose) => ({ ...c, files: [{ ...c.files[0], extra: 1 }] })],
    [
      'unknown data key',
      (c: Loose) => ({ ...c, files: [{ ...c.files[0], data: { ...c.files[0].data, x: 1 } }] }),
    ],
    [
      'unknown format key',
      (c: Loose) => ({
        ...c,
        files: [{ ...c.files[0], format: { ...c.files[0].format, weaponSections: 'labelled' } }],
      }),
    ],
    [
      'unknown symbol',
      (c: Loose) => ({
        ...c,
        files: [
          { ...c.files[0], format: { ...c.files[0].format, symbols: { blue: { mode: 'keep' } } } },
        ],
      }),
    ],
    ['__proto__ key', (c: Loose) => JSON.parse(JSON.stringify(c).replace('{', '{"__proto__":{},'))],
    [
      '__proto__ symbol',
      (c: Loose) => ({
        ...c,
        files: [
          {
            ...c.files[0],
            format: { ...c.files[0].format, symbols: JSON.parse('{"__proto__":{"mode":"keep"}}') },
          },
        ],
      }),
    ],
    [
      'extra key in a rule',
      (c: Loose) => ({
        ...c,
        files: [
          {
            ...c.files[0],
            format: { ...c.files[0].format, symbols: { bold: { mode: 'drop', before: 'x' } } },
          },
        ],
      }),
    ],
    [
      'four files',
      (c: Loose) => ({
        ...c,
        files: [0, 1, 2, 3].map((n) => ({ id: `f${n}x`, formatVersion: 1, preset: 'dim' })),
      }),
    ],
    ['duplicate file ids', (c: Loose) => ({ ...c, files: [c.files[1], c.files[1]] })],
    [
      'legacy preset with data',
      (c: Loose) => ({ ...c, files: [{ ...c.files[1], data: c.files[0].data }] }),
    ],
    [
      'format version 2 on a legacy preset',
      (c: Loose) => ({ ...c, files: [{ ...c.files[1], formatVersion: 2 }] }),
    ],
    ['schema 2', (c: Loose) => ({ ...c, schema: 2 })],
    ['path traversal id', (c: Loose) => ({ ...c, id: '../dim' })],
    ['reserved id', (c: Loose) => ({ ...c, id: 'index' })],
    ['v1 as id', (c: Loose) => ({ ...c, files: [{ ...c.files[1], id: 'v1' }] })],
    ['name over 64 characters', (c: Loose) => ({ ...c, name: 'x'.repeat(65) })],
    [
      'control character',
      (c: Loose) => ({
        ...c,
        files: [
          {
            ...c.files[0],
            format: {
              ...c.files[0].format,
              symbols: { bold: { mode: 'replace', before: '\n', after: '' } },
            },
          },
        ],
      }),
    ],
    [
      'keep in the text shape',
      (c: Loose) => ({
        ...c,
        files: [
          {
            ...file({}, 'markdown'),
            format: { ...file({}, 'markdown').format, symbols: { bold: { mode: 'keep' } } },
          },
        ],
      }),
    ],
    [
      'no languages',
      (c: Loose) => ({
        ...c,
        files: [{ ...c.files[0], data: { ...c.files[0].data, languages: [] } }],
      }),
    ],
    [
      'duplicate language',
      (c: Loose) => ({
        ...c,
        files: [{ ...c.files[0], data: { ...c.files[0].data, languages: ['en', 'en'] } }],
      }),
    ],
    [
      'unknown key name',
      (c: Loose) => ({
        ...c,
        files: [{ ...c.files[0], data: { ...c.files[0].data, keys: ['stats'] } }],
      }),
    ],
  ])('rejects %s', (_name, change) => {
    expect(configSchema.safeParse(change(structuredClone(validConfig()))).success).toBe(false);
  });

  test('ids are path-safe', () => {
    expect(['dim', 'light-gg', 'a1'].every(isValidId)).toBe(true);
    expect(
      ['_build', 'changelog', 'well-known', 'v12', 'Dim', 'a', 'a/b', '..', 'x'.repeat(33)].some(
        isValidId,
      ),
    ).toBe(false);
  });

  test('every row of every style stays customisable: each symbol can be kept, dropped, or replaced', () => {
    for (const style of styles) {
      const base = file({}, style, 'lines');
      for (const symbol of symbolIds) {
        for (const rule of [
          { mode: 'keep' },
          { mode: 'drop' },
          { mode: 'replace', before: '<', after: '>' },
        ]) {
          const changed = {
            ...base,
            format: { ...base.format, symbols: { ...base.format.symbols, [symbol]: rule } },
          };
          expect(configSchema.safeParse({ ...validConfig(), files: [changed] }).success).toBe(true);
        }
      }
    }
  });

  test('URL slots: active files plus retained entries stay within 6, 2 retained per file', () => {
    const entry = (n: number, uid = 'abcdefgh') => ({
      path: `dim/v1/old${n}.json`,
      uid,
      formatVersion: 1,
      snapshot: { id: `old${n}`, formatVersion: 1, preset: 'dim' },
      until: '2027-02-11T00:00:00Z',
    });
    const config = {
      ...validConfig(),
      retained: [entry(1), entry(2, 'bcdefghi'), entry(3, 'cdefghij'), entry(4, 'defghijk')],
    };
    expect(configSchema.safeParse(config).success).toBe(true);
    expect(
      configSchema.safeParse({ ...config, retained: [...config.retained, entry(5, 'efghijkl')] })
        .success,
    ).toBe(false);
    expect(
      configSchema.safeParse({ ...config, retained: [entry(1), entry(2), entry(3)] }).success,
    ).toBe(false);
  });

  test('migration hook n -> n+1: applied in order, then validated; newer or unmigratable schemas throw', () => {
    const v0 = { ...validConfig(), schema: 0 };
    expect(() => migrateConfig(v0)).toThrow(/positive integer/);
    expect(migrateConfig(validConfig())).toEqual(configSchema.parse(validConfig()));
    expect(() => migrateConfig({ ...validConfig(), schema: 2 })).toThrow(/newer/);
    // A schema 1 -> 2 step (renaming `name` to `title`), run against target 2.
    const table = {
      1: ({ name, ...rest }: Record<string, unknown>) => ({ ...rest, title: name, schema: 2 }),
    };
    const migrated = migrateConfig(validConfig(), table, 2) as unknown as Record<string, unknown>;
    expect(migrated.schema).toBe(2);
    expect(migrated.title).toBe('Destiny Item Manager');
    expect(() => migrateConfig(validConfig(), {}, 2)).toThrow(/No migration/);
    expect(() => migrateConfig(validConfig(), { 1: (c) => c }, 2)).toThrow(/must produce schema 2/);
    expect(() => migrateConfig([])).toThrow();
  });

  test('immutable ids and server-owned parts, unknown categories are a notice', () => {
    const before = configSchema.parse({
      ...validConfig(),
      files: [{ ...file(), uid: 'abcdefgh' }],
    });
    expect(immutableChanges(before, { ...before, id: 'other' })).toHaveLength(1);
    expect(
      immutableChanges(before, { ...before, files: [{ ...file(), uid: 'zzzzzzzz' }] }),
    ).toContain('File main has a uid the server did not assign');
    expect(
      immutableChanges(before, {
        ...before,
        files: [{ ...file(), id: 'renamed', uid: 'abcdefgh' }],
      }),
    ).toEqual([]);
    expect(immutableChanges(before, { ...before, retained: [] })).toEqual([]);
    expect(unknownCategories(validConfig(), ['verbs'])).toEqual([
      'armor-trait-exotic',
      'weapon-frame',
      'weapon-trait',
      'weapon-trait-enhanced',
    ]);
  });
});

// ---------------------------------------------------------------- AC2 stages + references
describe('compiler stages and reference policy (AC2, G-REFS)', () => {
  test('a style runs all 7 stages in order; a legacy preset runs the held path byte for byte', () => {
    expect(compile(refsInput, file(), { catalog }).ran).toEqual([...compileStages]);
    const { input, inventoryItem } = fixtureInput();
    const identical = bungieIdentical(input, inventoryItem as InventoryItems);
    for (const preset of legacyPresets) {
      const plan = compile(
        input,
        { id: 'old', formatVersion: 1, preset },
        {
          catalog,
          identical,
          retained: true,
        },
      );
      expect(plan.legacy).toBe(true);
      // The set-bonus type name is the decided cut-over exception (set-bonus.test.ts).
      const text = new TextDecoder().decode(plan.bytes);
      // The fixture's element-tagged text is lowered first (element-tags.test.ts).
      expect(text.replaceAll('"Armor Set Bonus"', '"armor-set-bonus"')).toBe(
        heldBytes(lowerInput(input), preset, identical),
      );
    }
  });

  test('legacy presets resolve native base/enhanced pairs', () => {
    const plan = compile(refsInput, { id: 'old', formatVersion: 1, preset: 'dim' }, { catalog });
    const output = json(plan.bytes);
    expect(JSON.stringify(output[200].descriptions)).toContain('Trait base');
    expect(JSON.stringify(output[201].descriptions)).toContain('Trait enhanced');
    expect(decoder.decode(plan.bytes)).not.toContain('{{');
  });

  test('category-crossing associations are dropped only when their target is not in the file', () => {
    const both = compile(refsInput, file(), { catalog });
    expect(both.file!.perks[100]).toEqual({
      name: 'Perk 100',
      references: [101, 102],
      description: 0,
    });
    const only = compile(
      refsInput,
      file({ categories: ['armor-trait-exotic'], sandboxPerks: [] }),
      { catalog },
    );
    expect(only.expanded![100]).not.toHaveProperty('references');
    expect(only.expanded![100]).not.toHaveProperty('buildsOn');
    expect(Object.keys(only.expanded!)).toEqual(['100']);
  });

  test('classified rows emit both ordered lists and aliases reuse their canonical lists', () => {
    const source = refsInput.perks[100];
    if ('aliasOf' in source) throw new Error('Expected a canonical test row');
    const classified: LegacyInput = {
      perks: {
        ...refsInput.perks,
        100: {
          ...source,
          associated: [{ hash: 102, kind: 'key-context' as const }, 101],
        },
        150: { hash: 150, aliasOf: 100, aliasKind: 'frame' },
      },
    };
    const withFrame = { ...catalog, items: { ...catalog.items, 150: catalog.items[100] } };
    const both = compile(classified, file(), { catalog: withFrame });
    for (const hash of [100, 150]) {
      expect(both.file!.perks[hash]).toMatchObject({ buildsOn: [102], references: [101] });
      expect(both.file!.perks[hash]).not.toHaveProperty('related');
    }
    const onlyKey: LegacyInput = {
      perks: {
        ...classified.perks,
        100: { ...source, associated: [{ hash: 102, kind: 'key-context' as const }] },
      },
    };
    const context = compile(onlyKey, file(), { catalog }).file!.perks[100];
    expect(context.buildsOn).toEqual([102]);
    expect(context).not.toHaveProperty('references');
    const textless: LegacyInput = {
      perks: {
        ...classified.perks,
        102: { ...source, hash: 102, associated: undefined, editor: {} },
      },
    };
    const dormant = compile(textless, file(), { catalog }).file!.perks[100];
    expect(dormant.references).toEqual([101]);
    expect(dormant).not.toHaveProperty('buildsOn');
  });

  test('sandbox perks are selected by their item category even when the canonical is not', () => {
    const plan = compile(refsInput, file({ categories: [], sandboxPerks: ['weapon-trait'] }), {
      catalog,
    });
    expect(Object.keys(plan.expanded!)).toEqual(['250']);
    const decoded = decodeV2(json(plan.bytes));
    expect(decoded[250].descriptions).toEqual(plan.expanded![250].descriptions);
    const none = compile(refsInput, file({ sandboxPerks: [] }), { catalog });
    expect(none.expanded).not.toHaveProperty('250');
  });

  test('the category census distinguishes real definition types from authored rows', () => {
    const withSet = {
      perks: { ...refsInput.perks, 600: perk(600, 'Set bonus') },
    } as LegacyInput;
    const withParts: Catalog = {
      categories: [...catalog.categories, { id: 'armor-set-bonus' }, { id: 'empty' }],
      items: {
        ...catalog.items,
        600: { categoryId: 'armor-set-bonus', definitionType: 'DestinySandboxPerkDefinition' },
        601: { categoryId: 'empty', sandboxPerkHashes: [602] },
      },
    };
    expect(categoryAvailability(withParts, withSet.perks)).toEqual(
      expect.arrayContaining([
        { id: 'weapon-trait', inventoryItems: true, sandboxPerks: true, empty: false },
        { id: 'armor-set-bonus', inventoryItems: false, sandboxPerks: true, empty: false },
        { id: 'empty', inventoryItems: true, sandboxPerks: true, empty: true },
      ]),
    );
    for (const [categories, sandboxPerks] of [
      [[], ['armor-set-bonus']],
      [['armor-set-bonus'], []],
    ]) {
      const plan = compile(withSet, file({ categories, sandboxPerks }), { catalog: withParts });
      expect(Object.keys(plan.expanded!)).toEqual(['600']);
    }
  });

  test('a retained category vocabulary sees renamed keys without changing selection', () => {
    const oldFile = file({ categories: ['verbs'], sandboxPerks: [], keys: ['category'] });
    const currentFile = file({ categories: ['keyword'], sandboxPerks: [], keys: ['category'] });
    const oldConfig = compile(refsInput, oldFile, { catalog });
    const currentConfig = compile(refsInput, currentFile, { catalog });
    expect(oldConfig.bytes).toEqual(currentConfig.bytes);
    const current = currentConfig.file!;
    const historical = {
      ...current,
      perks: Object.fromEntries(
        Object.entries(current.perks).map(([hash, row]) => [hash, { ...row, category: 'verbs' }]),
      ),
    };
    expect(markerChange(markerSet(historical), markerSet(current))).toEqual({
      added: ['value $.perks.*.category=keyword'],
      removed: ['value $.perks.*.category=verbs'],
    });
    const extraCategory = {
      ...current,
      perks: {
        ...current.perks,
        900000: { ...Object.values(current.perks)[0], category: 'armor-mod' },
      },
    };
    expect(markerChange(markerSet(current), markerSet(extraCategory))).toBeUndefined();
    expect(markerChange(markerSet(extraCategory), markerSet(current))).toBeUndefined();
    expect(markerChange(markerSet(current), markerSet(historical))).toEqual({
      added: ['value $.perks.*.category=verbs'],
      removed: ['value $.perks.*.category=keyword'],
    });
  });

  test('frame aliases of excluded canonicals are still included with a stored off setting', () => {
    const plan = compile(
      refsInput,
      file({ categories: ['weapon-trait-enhanced'], sandboxPerks: [] }),
      { catalog },
    );
    expect(Object.keys(plan.expanded!)).toEqual(['201']);
    expect(plan.expanded![201].name).toBe('Trait Enhanced');
    const current = file({ keys: ['name', 'parentHash', 'parentItem'] });
    const old = {
      ...current,
      data: { ...current.data, frameAliases: false, keys: ['name', 'itemHash', 'itemName'] },
    };
    const stored = { ...validConfig(), files: [old] };
    expect(configSchema.safeParse(stored).success).toBe(false);
    const upgraded = migrateConfig(stored).files[0]!;
    expect(upgraded).toEqual(current);
    expect(compile(refsInput, upgraded, { catalog }).bytes).toEqual(
      compile(refsInput, current, { catalog }).bytes,
    );
    expect(compile(refsInput, upgraded, { catalog }).expanded).toHaveProperty('301');
  });

  test.each(['parentHash', 'parentItem'] as const)(
    'emits %s independently from the held input',
    (key) => {
      const source = refsInput.perks[101]!;
      if ('aliasOf' in source) throw new Error('Expected canonical tooltip');
      const input = {
        ...refsInput,
        perks: {
          ...refsInput.perks,
          101: { ...source, itemHash: 401, itemName: 'Owner' },
        },
      };
      const plan = compile(input, file({ keys: [key] }), { catalog });
      expect(plan.file?.perks[101]).toEqual({
        [key]: key === 'parentHash' ? 401 : 'Owner',
        description: expect.any(Number),
      });
      expect(plan.file?.perks[102]).toEqual({ description: expect.any(Number) });
    },
  );

  test('decodes verified historical parent names and detects a retained vocabulary change', () => {
    const current = {
      format: 2,
      shape: 'lines',
      languages: ['en'],
      descriptions: [{ en: [{ parts: [{ symbol: 'arc' }] }] }],
      perks: { 100: { parentHash: 401, parentItem: 'Owner', description: 0 } },
    };
    const historical = {
      ...current,
      perks: { 100: { itemHash: 401, itemName: 'Owner', description: 0 } },
    };
    const published = { source: 'published-reference' } as const;
    expect(() => decodeV2(historical)).toThrow(/parent keys/);
    expect(decodeV2(historical, published)).toEqual(decodeV2(current));
    expect(decodeV2(historical, { ...published, preserveParentKeys: true })[100]).toMatchObject({
      itemHash: 401,
      itemName: 'Owner',
    });
    expect(() =>
      decodeV2(
        {
          ...historical,
          perks: { ...historical.perks, 101: { parentItem: 'Mixed', description: 0 } },
        },
        published,
      ),
    ).toThrow(/parent keys/);
    expect(() =>
      decodeV2({
        ...current,
        perks: { 100: { parentHash: '401', description: 0 } },
      }),
    ).toThrow(/invalid parentHash/);
    expect(markerChange(markerSet(historical), markerSet(current))).toEqual({
      added: ['$.perks.*.parentHash:number', '$.perks.*.parentItem:string'],
      removed: ['$.perks.*.itemHash:number', '$.perks.*.itemName:string'],
    });
  });

  test('a kept format v2 URL breaks only on a removal, rename, retype, or respelling', () => {
    const input = {
      perks: {
        ...globalsRows,
        100: perk(100, 'Exotic', {
          type: 'Armor Trait Exotic',
          associated: [{ kind: 'key-context', hash: 101 }, 102],
          itemHash: 401,
          itemName: 'Owner',
          updateTracker: { descriptions: { en: { lastUpdate: 1, updatedBy: 'Clarity' } } },
        }),
        101: perk(101, '<yellow/>Verb one\n<pve/>Two\n<pvp/>Three'),
        102: perk(102, 'Verb two'),
      },
    } as unknown as LegacyInput;
    const written = new Set<string>();
    for (const shape of ['lines', 'text'] as const) {
      const full = file({ includeShowcase: true, keys: [...itemKeys] }, 'structured', shape);
      full.format.elementTags = true;
      const plain = file({ categories: ['verbs'], keys: [] }, 'structured', shape);
      const tokens = outputTokens(full);
      const rich = markerSet(compile(input, full, { catalog }).file, tokens);
      const bare = markerSet(compile(input, plain, { catalog }).file, tokens);
      for (const marker of rich) written.add(marker);
      expect(rich).toEqual(
        expect.arrayContaining([
          '$.perks.*.buildsOn[]:number',
          '$.perks.*.references[]:number',
          '$.perks.*.parentHash:number',
          '$.perks.*.edited.*.by:string',
          ...(shape === 'lines'
            ? [
                '$.descriptions[].*[].parts[].note[].parts[].text:string',
                'class $.descriptions[].*[].parts[].symbol=arc',
              ]
            : []),
        ]),
      );
      expect(formatChange(bare, rich, tokens)).toBeUndefined();
      expect(formatChange(rich, bare, tokens)).toBeUndefined();

      const retyped = rich.map((marker) =>
        marker.replace('parentHash:number', 'parentHash:string'),
      );
      expect(formatChange(rich, retyped, tokens)).toEqual({
        added: ['$.perks.*.parentHash:string'],
        removed: [],
      });
      expect(formatChange(rich, [...rich, '$.perks.*.parentHash:string'], tokens)).toBeDefined();
      for (const gone of [
        '$.perks.*.itemHash:number',
        'class $.descriptions[].*[].parts[].symbol=retired',
        'class $.descriptions[].*[].parts[].note[].parts[].style[]=retired',
        'token "(retired)"',
      ])
        expect(formatChange([...bare, gone], bare, tokens)?.removed).toHaveLength(1);
      const category = 'value $.perks.*.category=';
      expect(
        formatChange([...bare, `${category}verbs`], [...bare, `${category}keyword`], tokens),
      ).toEqual({ added: [`${category}keyword`], removed: [`${category}verbs`] });
    }
    // The rule trusts the schema, so it must not list anything the compiler no longer writes.
    const listed = [...formatMarkers()].filter((marker) => /\$\.(descriptions|perks)/.test(marker));
    expect(listed.filter((marker) => !written.has(marker))).toEqual([]);
  });

  test('imports across excluded rows and globals still resolve (filters never break imports)', () => {
    const plan = compile(refsInput, file({ categories: ['verbs'] }), { catalog });
    expect(text(plan, 101)).toEqual([
      { parts: [{ text: 'Verb one' }] },
      { parts: [{ text: 'Imported body' }] },
      { parts: [{ text: 'from global' }] },
    ]);
    expect(plan.expanded).not.toHaveProperty('400');
  });

  test('a row with no catalog item or an unknown category is excluded with a notice', () => {
    const plan = compile(refsInput, file(), { catalog });
    expect(plan.expanded).not.toHaveProperty('500');
    expect(plan.notices).toContainEqual({ kind: 'uncategorised', hashes: [500] });
  });

  test('every description index and relation resolves; a broken file is refused', () => {
    const plan = compile(refsInput, file(), { catalog });
    expect(() => validateV2(plan.file!)).not.toThrow();
    const header = { format: 2 as const, shape: 'lines' as const, languages: ['en' as const] };
    expect(() =>
      validateV2({ ...header, descriptions: [], perks: { 1: { description: 0 } } }),
    ).toThrow(/missing description/);
    expect(() =>
      validateV2({
        ...header,
        descriptions: [{}],
        perks: { 1: { description: 0, references: [2] } },
      }),
    ).toThrow(/not in the file/);
  });

  test('historical references keep their meaning and the held typed contract is refused', async () => {
    const historical = {
      format: 2,
      shape: 'lines',
      languages: ['en'],
      descriptions: [
        { en: [{ parts: [{ text: 'Refills', note: [{ parts: [{ icon: 'arc' }] }] }] }] },
      ],
      perks: { 100: { description: 0, references: [101] }, 101: { description: 0 } },
    };
    const old = { source: 'published-legacy' } as const;
    const published = { source: 'published-reference' } as const;
    const decoded = decodeV2(historical, old);
    const standalone = await import(
      `data:text/javascript,${encodeURIComponent(referenceDecoderSource())}`
    );
    expect(standalone.decodeV2(historical, old)).toEqual(decoded);
    expect(standalone.decodeV2(historical, published)).toEqual(decoded);
    expect(decoded[100]).toMatchObject({
      references: [101],
      descriptions: { en: [{ parts: [{ note: [{ parts: [{ symbol: 'arc' }] }] }] }] },
    });
    expect(decoded[100]).not.toHaveProperty('buildsOn');
    expect(decoded[100].descriptions).toBe(decoded[101].descriptions);
    expect(() => decodeV2(historical)).toThrow(/Part key icon/);
    const held = {
      ...historical,
      perks: { ...historical.perks, 100: { description: 0, references: [101], related: [] } },
    };
    expect(() => decodeV2(held)).toThrow(/different format v2 contract/);
    expect(() => decodeV2(held, old)).toThrow(/different format v2 contract/);
    expect(() => standalone.decodeV2(held, published)).toThrow(/different format v2 contract/);
    const forward = {
      ...historical,
      perks: { ...historical.perks, 100: { description: 0, buildsOn: [101] } },
    };
    expect(() => decodeV2(forward, old)).toThrow(/different format v2 contract/);
    expect(() => decodeV2(forward, published)).toThrow(/different format v2 contract/);
    const mixed = {
      ...historical,
      descriptions: [...historical.descriptions, { en: [{ parts: [{ symbol: 'arc' }] }] }],
    };
    expect(() => standalone.decodeV2(mixed, published)).toThrow(/Part key symbol/);
    const relatedOnly = { ...historical, shape: 'text', descriptions: [{ en: 'Text' }] };
    expect(decodeV2(relatedOnly)).toEqual(decodeV2(relatedOnly, old));
    expect(decodeV2(relatedOnly, published)).toEqual(decodeV2(relatedOnly));
    expect(() => decodeV2({ ...relatedOnly, perks: held.perks }, published)).toThrow(
      /different format v2 contract/,
    );
  });

  test('the format schema, feature examples, and README publish the same association contract', () => {
    const schema = formatSchema().$defs;
    expect(schema.perk.additionalProperties).toBe(false);
    expect(schema.perk.properties).not.toHaveProperty('related');
    expect(schema.perk.properties.buildsOn.description).toMatch(/context/);
    expect(schema.perk.properties.references.description).toMatch(/Further reading/);
    expect(schema.part.properties).not.toHaveProperty('icon');
    const { keys, parts } = featureTable();
    expect(parts.map(({ id }) => id)).toEqual(
      expect.arrayContaining(['symbol', 'symbol-arrow', 'symbol-enhanced-arrow']),
    );
    expect(keys.find(({ id }) => id === 'buildsOn')?.example).toEqual([4620383]);
    expect(keys.find(({ id }) => id === 'references')?.example).toEqual([4620383]);
    expect(keys.map(({ id }) => id)).not.toContain('related');
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    const sample = JSON.parse(readme.match(/### Format v2\s+```json\s+([\s\S]+?)```/)![1]);
    expect(decodeV2(sample)[123]).toMatchObject({ buildsOn: [124], references: [125] });
    expect(readme).toMatch(
      /`buildsOn` under \*\*Builds on:\*\*.*`references` under \*\*References:\*\*/,
    );
  });
});

// ---------------------------------------------------------------- keys, header, language files
describe('format v2 keys, header, and language files', () => {
  const day = Date.UTC(2026, 0, 1);
  const translated = {
    perks: {
      ...globalsRows,
      100: perk(100, 'Exotic <bold verbs />', {
        type: 'Armor Trait Exotic',
        editor: {
          en: { main: 'Exotic <bold verbs />', secondary: '' },
          de: { main: 'Exotisch <bold Verben />', secondary: '' },
          fr: { main: 'Exotic <bold verbs />', secondary: '', englishFallback: true },
        },
        updateTracker: {
          descriptions: {
            en: { lastUpdate: day, updatedBy: 'Ann' },
            de: { lastUpdate: day + 1000, updatedBy: 'Ben' },
            fr: { lastUpdate: day + 2000, updatedBy: 'Cy' },
          },
        },
      }),
      102: perk(102, 'Verb two', {
        updateTracker: { descriptions: { en: { lastUpdate: day, updatedBy: 'Ann' } } },
      }),
    },
  } as unknown as LegacyInput;
  const at = (ms: number) => new Date(ms).toISOString();
  const build = (patch: Partial<StyleFile['data']>) =>
    compile(
      translated,
      file({ categories: ['armor-trait-exotic', 'verbs'], sandboxPerks: [], ...patch }),
      { catalog },
    );

  test('new files default to one combined file with name and edited (no editor name)', () => {
    const data = newStyleFile('x', 'structured').data;
    expect(data.languageFiles).toBe('combined');
    expect(data.keys).toEqual(['name', 'edited']);
  });

  test('the header describes the file and perks use the readable keys', () => {
    const plan = build({ keys: [...itemKeys], languages: ['en', 'de'] });
    const parsed = json(plan.bytes);
    expect(Object.keys(parsed)).toEqual(['format', 'shape', 'languages', 'descriptions', 'perks']);
    expect(parsed).toMatchObject({ format: 2, shape: 'lines', languages: ['en', 'de'] });
    expect(parsed.perks[100]).toEqual({
      name: 'Perk 100',
      category: 'exotic-armor',
      edited: { en: { at: at(day), by: 'Ann' }, de: { at: at(day + 1000), by: 'Ben' } },
      description: 0,
    });
    expect(parsed.descriptions[0].de).toEqual([
      { parts: [{ text: 'Exotisch ' }, { text: 'Verben', style: ['bold'] }] },
    ]);
    // Combined files keep the existing English fallback and only list texts a perk has.
    expect(parsed.perks[102].edited).toEqual({ en: { at: at(day), by: 'Ann' } });
    expect(parsed.descriptions[parsed.perks[102].description]).not.toHaveProperty('de');
    expect(JSON.stringify(decodeV2(parsed))).toBe(JSON.stringify(plan.expanded));
  });

  test('edited and editedBy are independent: either one alone validates and decodes', () => {
    const time = build({ keys: ['edited'] });
    expect(json(time.bytes).perks[100]).toEqual({
      edited: { en: { at: at(day) } },
      description: 0,
    });
    // editedBy without edited (owner 2026-11-16): `edited.<lang>` holds only `by`.
    const name = build({ keys: ['editedBy'] });
    const parsed = json(name.bytes);
    expect(parsed.perks[100]).toEqual({ edited: { en: { by: 'Ann' } }, description: 0 });
    expect(() => validateV2(parsed)).not.toThrow();
    expect(decodeV2(parsed)[100]).toEqual({
      hash: 100,
      edited: { en: { by: 'Ann' } },
      descriptions: parsed.descriptions[0],
    });
    expect(JSON.stringify(decodeV2(parsed))).toBe(JSON.stringify(name.expanded));
    expect(json(build({ keys: ['name'] }).bytes).perks[100]).not.toHaveProperty('edited');
  });

  test('one file per language: complete, English stands in with edited.en', () => {
    const plan = build({
      keys: ['name', 'edited'],
      languages: ['en', 'de', 'fr'],
      languageFiles: 'perLanguage',
    });
    expect(plan.outputs!.map((output) => output.languages)).toEqual([['en'], ['de'], ['fr']]);
    const [en, de, fr] = plan.outputs!.map((output) => json(output.bytes));
    for (const [output, parsed] of plan.outputs!.map((o, i) => [o, [en, de, fr][i]] as const)) {
      expect(parsed.languages).toEqual(output.languages);
      expect(Object.keys(parsed.perks)).toEqual(['100', '102']);
      expect(JSON.stringify(decodeV2(parsed))).toBe(JSON.stringify(output.expanded));
      expect(() => validateV2(parsed)).not.toThrow();
    }
    expect(plan.bytes).toEqual(plan.outputs![0]!.bytes);
    // Own translation.
    expect(de.perks[100].edited).toEqual({ de: { at: at(day + 1000) } });
    expect(JSON.stringify(de.descriptions[de.perks[100].description])).toContain('Verben');
    // No German text: the English text stands in, under `de`, with its English edit time.
    expect(de.perks[102].edited).toEqual({ en: { at: at(day) } });
    expect(de.descriptions[de.perks[102].description]).toEqual({
      de: [{ parts: [{ text: 'Verb two' }] }],
    });
    // The 90-day English fallback is English text too: edited.en.
    expect(fr.perks[100].edited).toEqual({ en: { at: at(day) } });
    expect(JSON.stringify(fr.descriptions[fr.perks[100].description])).toContain('Exotic');
    // A language without a single translation is still a complete file.
    const ja = build({ languages: ['ja'], languageFiles: 'perLanguage' });
    expect(Object.keys(ja.file!.perks)).toEqual(['100', '102']);
    expect(ja.file!.languages).toEqual(['ja']);
  });

  test.each([0, undefined])(
    'unknown time %s is omitted, while known editor names remain independent',
    (lastUpdate) => {
      const input = structuredClone(translated) as Loose;
      input.perks[100].updateTracker.descriptions.en = { lastUpdate, updatedBy: 'Ann' };
      input.perks[102].updateTracker.descriptions.en = { lastUpdate, updatedBy: '' };
      for (const languageFiles of ['combined', 'perLanguage'] as const) {
        const plan = compile(
          input,
          file({
            categories: ['armor-trait-exotic', 'verbs'],
            sandboxPerks: [],
            keys: ['edited', 'editedBy'],
            languages: ['en', 'de', 'fr'],
            languageFiles,
          }),
          { catalog },
        );
        const first = plan.outputs![0].file;
        expect(first.perks[100].edited?.en).toEqual({ by: 'Ann' });
        expect(first.perks[102]).not.toHaveProperty('edited');
        if (languageFiles === 'perLanguage') {
          const [, de, fr] = plan.outputs!;
          expect(de.file.perks[102].edited).toEqual({ en: {} });
          expect(de.file.perks[100].edited).toEqual({ de: { at: at(day + 1000), by: 'Ben' } });
          expect(fr.file.perks[100].edited).toEqual({ en: { by: 'Ann' } });
        }
        for (const output of plan.outputs!) {
          expect(() => validateV2(output.file)).not.toThrow();
          expect(decodeV2(json(output.bytes))).toEqual(output.expanded);
        }
      }
    },
  );

  test.each(
    ([['edited'], ['editedBy'], ['name'], []] satisfies StyleFile['data']['keys'][]).map((keys) => [
      keys,
    ]),
  )('English stand-ins respect metadata selection with keys %j and no tracker', (keys) => {
    const input = structuredClone(translated) as Loose;
    delete input.perks[100].updateTracker;
    delete input.perks[102].updateTracker;
    const plan = compile(
      input,
      file({
        categories: ['armor-trait-exotic', 'verbs'],
        sandboxPerks: [],
        keys,
        languages: ['en', 'de', 'fr'],
        languageFiles: 'perLanguage',
      }),
      { catalog },
    );
    const [en, de, fr] = plan.outputs!;
    expect(en.file.perks[102]).not.toHaveProperty('edited');
    expect(de.file.perks[100]).not.toHaveProperty('edited');
    if (keys.some((key) => key === 'edited' || key === 'editedBy')) {
      expect(de.file.perks[102].edited).toEqual({ en: {} });
      expect(fr.file.perks[100].edited).toEqual({ en: {} });
    } else {
      for (const output of plan.outputs!)
        for (const perk of Object.values(output.file.perks))
          expect(perk).not.toHaveProperty('edited');
    }
    for (const output of plan.outputs!)
      expect(decodeV2(json(output.bytes))).toEqual(output.expanded);
  });

  test('the stand-in rule is exported: no own text or the English fallback means English', () => {
    const perk = {
      editor: { de: { main: 'x' }, fr: { main: 'x', englishFallback: true as const } },
    };
    const rows = { en: [], de: [], fr: [] };
    expect(standsIn(perk, 'de', rows)).toBe(false);
    expect(standsIn(perk, 'de', { en: [] })).toBe(true);
    expect(standsIn(perk, 'fr', rows)).toBe(true);
    expect(standsIn(perk, 'ja', rows)).toBe(true);
  });

  test('whole-English fallback reads English numeric imports in both export formats', () => {
    const intro = 'English introduction\nimport main from 400';
    const cell = (value: string) => ({ main: value, secondary: value });
    const render = (fallback: boolean) => {
      const input = {
        perks: {
          ...globalsRows,
          100: perk(100, intro, {
            type: 'Armor Trait Exotic',
            editor: {
              en: cell(intro),
              de: { ...cell(intro), ...(fallback ? { englishFallback: true } : {}) },
            },
          }),
          400: perk(400, 'English source', {
            editor: { en: cell('English source'), de: cell('Deutsche Quelle') },
          }),
        },
      } as unknown as LegacyInput;
      const legacy = json(buildLegacy(input, 'clarity'))[100].descriptions.de;
      const v2 = compile(
        input,
        file({ categories: ['armor-trait-exotic'], languages: ['de'], keys: ['name'] }),
        { catalog },
      ).expanded![100].descriptions.de;
      return { legacy, v2 };
    };
    const expected = (source: string) => {
      const lines = ['English introduction', source].map((text) => [{ text }]);
      return {
        legacy: lines.map((linesContent) => ({ linesContent })),
        v2: lines.map((parts) => ({ parts })),
      };
    };
    expect(render(false)).toEqual(expected('Deutsche Quelle'));
    expect(render(true)).toEqual(expected('English source'));
  });

  test('URLs: one per file, or one per language in a folder; legacy files hold every language', () => {
    const split = file({ languages: ['de', 'en'], languageFiles: 'perLanguage' });
    expect(filePath('p', split)).toBe('p/v2/main');
    expect(fileUrls('p', split)).toEqual([
      { path: 'p/v2/main/en.json', languages: ['en'] },
      { path: 'p/v2/main/de.json', languages: ['de'] },
    ]);
    const combined = file({ languages: ['de', 'en'] });
    expect(fileUrls('p', combined)).toEqual([{ path: 'p/v2/main.json', languages: ['en', 'de'] }]);
    const legacy = fileUrls('p', { id: 'old', formatVersion: 1, preset: 'dim' });
    expect(legacy).toEqual([{ path: 'p/v1/old.json', languages: [...exportLanguages] }]);
  });
});

// ---------------------------------------------------------------- AC3 styles + transforms
describe('styles and symbol transforms (AC3)', () => {
  const sample = (style: (typeof styles)[number], shape?: 'lines' | 'text') =>
    compile(refsInput, file({}, style, shape), { catalog });

  test('structured keeps every symbol, title, and link as structure', () => {
    const plan = sample('structured');
    expect(text(plan, 100)).toEqual([
      {
        parts: [
          { text: 'Exotic ' },
          { symbol: 'arc' },
          { text: 'uses 5 ' },
          { text: 'verbs', style: ['bold'] },
        ],
      },
    ]);
    expect(text(plan, 300)).toEqual([
      {
        parts: [
          { text: 'Frame ' },
          { text: 'Docs', link: 'https://x.example' },
          { text: ' ' },
          { text: 'Help', note: [{ parts: [{ text: 'Help text' }] }] },
        ],
      },
    ]);
  });

  test('markdown and plain', () => {
    expect(text(sample('markdown'), 100)).toBe('Exotic [Arc]uses 5 **verbs**');
    expect(text(sample('plain'), 100)).toBe('Exotic uses 5 verbs');
    expect(text(sample('markdown'), 300)).toBe('Frame [Docs](<https://x.example>) Help');
    expect(text(sample('plain'), 300)).toBe('Frame Docs Help');
    expect(text(sample('markdown'), 200)).toBe('Trait base [enh]');
    expect(text(sample('plain'), 200)).toBe('Trait base');
  });

  test('old Discord presets and glyph replacements migrate without changing their bytes', () => {
    const markdown = file({}, 'markdown');
    const saved = {
      ...markdown,
      preset: 'discord' as const,
      format: {
        ...markdown.format,
        symbols: {
          ...markdown.format.symbols,
          arc: { mode: 'replace' as const, before: 'a'.repeat(64), after: 'b'.repeat(64) },
          enhancedArrow: { mode: 'replace' as const, before: '[', after: 'enh]' },
          elementText: { mode: 'drop' as const },
        },
        links: {
          mode: 'replace' as const,
          pattern: ['[', ']', '(', ')'] as [string, string, string, string],
        },
      },
    };
    const config = migrateConfig({ ...validConfig(), files: [saved] });
    const migrated = config.files[0] as StyleFile;
    expect(styles).not.toContain('discord');
    expect(migrated.preset).toBe('markdown');
    expect(migrated.format.symbols.arc).toEqual({
      mode: 'replace',
      text: 'a'.repeat(64) + 'b'.repeat(64),
      legacySplit: 64,
    });
    expect(migrated.format.links).toEqual(saved.format.links);
    expect(migrateConfig(config)).toEqual(config);
    const original = compile(refsInput, { ...saved, preset: 'markdown' }, { catalog });
    expect(compile(refsInput, migrated, { catalog }).bytes).toEqual(original.bytes);
  });

  test('a legacy glyph marker split requires two nonempty parts of at most 64 characters', () => {
    const project = validConfig();
    const rule = { mode: 'replace' as const, text: 'x'.repeat(65) };
    const accepts = (legacySplit: number) => {
      const format = { ...styleFormats.markdown, symbols: { arc: { ...rule, legacySplit } } };
      return configSchema.safeParse({
        ...project,
        files: [{ ...newStyleFile('main', 'markdown'), format }],
      }).success;
    };
    expect(accepts(0)).toBe(false);
    expect(accepts(1)).toBe(true);
    expect(accepts(64)).toBe(true);
    expect(accepts(65)).toBe(false);
  });

  test.each(['lines', 'text'] as const)(
    'an enhanced arrow inside a styled span resolves like <arrow/> (%s)',
    (shape) => {
      const parse = (arrow: string) =>
        parseMarkup(
          `Grant <pve ${arrow}33% /> <pvp [${arrow}11%] /> and <bold ${arrow} 10 /> more.`,
          { variables: '', titles: '' },
        ).lines;
      const rules: SymbolRule[] = [
        { mode: 'keep' },
        { mode: 'replace', text: 'X' },
        { mode: 'drop' },
      ];
      for (const rule of rules) {
        const format = structuredClone(styleFormats[shape === 'lines' ? 'structured' : 'markdown']);
        format.symbols.arrow = rule;
        format.symbols.enhancedArrow = rule;
        const expected = JSON.stringify(transform(parse('<arrow/>'), format, shape, emptyNotes()))
          .replaceAll('"arrow"', '"enhancedArrow"')
          .replaceAll('→', '🡅');
        const actual = transform(parse('🡅'), format, shape, emptyNotes());
        expect(JSON.stringify(actual), rule.mode).toBe(expected);
        if (Array.isArray(actual))
          for (const line of actual)
            if ('parts' in line)
              for (const part of line.parts) expect(part.symbol ?? part.text).toBeDefined();
      }
    },
  );

  test.each(['arrow', 'enhancedArrow'] as const)(
    'a style tag split around a kept %s is wrapped once, and adjacent tags stay apart',
    (symbol) => {
      const glyph = symbol === 'arrow' ? '<arrow/>' : '🡅';
      const parse = (source: string) =>
        parseMarkup(source, { variables: '', titles: '', styleRuns: true }).lines;
      const lines = structuredClone(styleFormats.structured);
      lines.symbols.pve = { mode: 'replace', before: '(', after: ')' };
      lines.symbols.pvp = { mode: 'replace', before: '{', after: '}' };
      expect(
        transform(
          parse(`Grant <pve ${glyph}33% /> <pvp [${glyph}11%] /> damage.`),
          lines,
          'lines',
          emptyNotes(),
        ),
      ).toEqual([
        {
          parts: [
            { text: 'Grant (' },
            { symbol },
            { text: '33%) {[' },
            { symbol },
            { text: '11%]} damage.' },
          ],
        },
      ]);
      // Exotic arrives as `yellow` from the parser: its rule applies, and nothing is retired.
      const exotic = parse(`<exotic 10${glyph}20 />`);
      const kept = emptyNotes();
      transform(exotic, styleFormats.structured, 'lines', kept);
      expect([...kept.retired]).toEqual([]);
      lines.symbols.exotic = { mode: 'replace', before: '<', after: '>' };
      const notes = emptyNotes();
      expect(transform(exotic, lines, 'lines', notes)).toEqual([
        { parts: [{ text: '<10' }, { symbol }, { text: '20>' }] },
      ]);
      expect([...notes.retired]).toEqual([]);
      const text = structuredClone(styleFormats.markdown);
      text.pvpBrackets = { open: '(', close: ')' };
      text.symbols.pvp = { mode: 'replace', before: '{', after: '}' };
      const source = parse(`PvP: <pvp [${glyph}11%] /><pvp [5%] /> bonus damage.`);
      text.symbols[symbol] = { mode: 'replace', text: 'X' };
      expect(transform(source, text, 'text', emptyNotes())).toBe(
        'PvP: {(X11%)}{(5%)} bonus damage.',
      );
      text.symbols[symbol] = { mode: 'drop' };
      expect(transform(source, text, 'text', emptyNotes())).toBe(
        'PvP: {(11%)}{(5%)} bonus damage.',
      );
    },
  );

  test('PvP brackets apply inside the text wrapper and pass a leading enhanced arrow', () => {
    const source = [
      'Damage <pvp [20%] /> here',
      'Damage <pvp [20%] here />',
      '<pvp/>🡅 [30%]',
      '<pvp/>[<bold 10 /> damage]',
      '<pvp [10<arrow/>20] />',
      '<pvp/>[20%]<arrow/>',
    ].join('\n');
    const parsed = parseMarkup(source, { variables: '', titles: '', styleRuns: true }).lines;
    const format = structuredClone(styleFormats.markdown);
    format.symbols.pvp = { mode: 'replace', before: '{', after: '}' };
    expect(transform(parsed, format, 'text', emptyNotes())).toBe(
      'Damage {[20%]} here\nDamage {[20%] here}\n{[enh] [30%]}\n{[**10** damage]}\n{[10→20]}\n{[20%]→}',
    );
    format.pvpBrackets = { open: '(', close: ')', before: 'PvP ', after: '!' };
    expect(transform(parsed, format, 'text', emptyNotes())).toBe(
      'Damage {PvP (20%)!} here\nDamage {[20%] here}\n{[enh] PvP (30%)!}\n{PvP (**10** damage)!}\n{PvP (10→20)!}\n{[20%]→}',
    );
    const keep = { ...styleFormats.structured, pvpBrackets: { open: '', close: '' } };
    expect(transform(parsed.slice(2, 3), keep, 'lines', emptyNotes())).toEqual([
      {
        style: ['pvp'],
        parts: [{ symbol: 'enhancedArrow' }, { text: ' 30%' }],
      },
    ]);
  });

  test.each(['text', 'lines'] as const)(
    'PvP brackets respect adjacent tags in %s output',
    (shape) => {
      const source = [
        '<pvp [10] /><pvp <arrow/>20 />',
        '<pvp [10<arrow/> /><pvp 20] />',
        '<pvp [10<arrow/>20] />',
      ].join('\n');
      const input = {
        perks: { ...refsInput.perks, 100: perk(100, source) },
      } as LegacyInput;
      const chosen = file({}, 'structured', shape);
      chosen.format.pvpBrackets = { open: '(', close: ')' };
      const output = text(compile(input, chosen, { catalog }), 100);
      const rendered =
        shape === 'text'
          ? output
          : (output as Line[])
              .map((line) =>
                'parts' in line
                  ? line.parts.map((part) => (part.symbol === 'arrow' ? '→' : part.text)).join('')
                  : '',
              )
              .join('\n');
      expect(rendered).toBe('(10)→20\n[10→20]\n(10→20)');
      const split = parseMarkup(source).lines[2]!.linesContent!;
      expect(split).toHaveLength(3);
      expect(split.every((span) => !Object.hasOwn(span, 'styleRun'))).toBe(true);
    },
  );

  test('titles inline, line classes, spacers, and absent symbols', () => {
    const base = file({}, 'plain');
    const custom: StyleFile = {
      ...base,
      format: {
        ...base.format,
        titles: { mode: 'inline', pattern: ['', '', ' (', ')'] },
        symbols: { exotic: { mode: 'replace', before: '_', after: '_' } },
        spacer: 'drop',
      },
    };
    const lines = parseMarkup('<yellow/>Line one\n\nSee <title Help [Help] /> <arc/>', {
      variables: '',
      titles: 'title Help (\nInner <bold b />\n)',
    }).lines;
    const notes = emptyNotes();
    expect(transform(lines, custom.format, 'text', notes)).toBe('_Line one_\nSee Help (Inner b)');
    expect([...notes.unchosen].sort()).toEqual(['arc', 'bold']);
    const keepSpacer = { ...custom.format, spacer: 'keep' as const };
    expect(transform(lines, keepSpacer, 'text', emptyNotes())).toBe(
      '_Line one_\n\nSee Help (Inner b)',
    );
    const plan = compile(
      refsInput,
      { ...base, format: { ...base.format, symbols: {} } },
      { catalog },
    );
    expect(plan.notices.find((notice) => notice.kind === 'unchosen-symbol')).toEqual({
      kind: 'unchosen-symbol',
      symbols: ['arc', 'bold', 'enhancedArrow'],
    });
  });

  test('styles only start a file: the compiler reads the file alone', () => {
    const markdown = file({}, 'markdown');
    const asPlain = { ...markdown, format: structuredClone(styleFormats.plain) };
    expect(text(compile(refsInput, asPlain, { catalog }), 100)).toBe('Exotic uses 5 verbs');
  });
});

// ---------------------------------------------------------------- AC5 base/enhanced vs preview
const previewGlobals = (input: LegacyInput, type: string) => {
  const imports: Record<string, string> = {};
  for (const [hash, row] of Object.entries(input.perks)) {
    const target = 'aliasOf' in row ? input.perks[row.aliasOf] : row;
    imports[hash] = (target as { editor: { en?: { main: string } } }).editor.en?.main ?? '';
  }
  return { variables: imports[2], titles: imports[3], imports, type };
};
const all: StyleFile = {
  ...file(),
  format: {
    ...file().format,
    symbols: Object.fromEntries(symbolIds.map((s) => [s, { mode: 'keep' }])),
  },
};
const clean = (lines: MarkupLine[]) => transform(lines, all.format, 'lines', emptyNotes());

describe('base/enhanced pairs resolve per perk exactly as the editor preview (AC5)', () => {
  test('each row picks its own arm: base for the trait and its sandbox perk, enhanced for the enhanced alias', () => {
    const plan = compile(refsInput, file({}, 'plain'), { catalog });
    expect(text(plan, 200)).toBe('Trait base');
    expect(text(plan, 250)).toBe('Trait base');
    expect(text(plan, 201)).toBe('Trait enhanced');
  });

  const cases: [string, Record<number, string>, string][] = [
    ['inline pair', {}, 'Damage {{+10%}{+15%}} #e'],
    ['variables inside arms and around', {}, '{{#C}{20}}suffix and $' + '{{5}{10}} #C'],
    ['math across an arm', {}, '${1+{{2}{3}}}'],
    ['pair in an imported body', { 124: 'Body {{a}{b}}' }, 'Start\nimport main from 124'],
    [
      'nested import of a pair',
      { 124: '{{a}{b}}', 125: 'import main from 124' },
      '#e Other\nimport main from 125',
    ],
    ['pair inside a local title', {}, 'title T (\nInner {{x}{y}}\n)\n<title See [T] />'],
    ['enhanced block next to a pair', {}, 'enhanced (\nOnly enhanced {{p}{q}}\n)\nAlways {{p}{q}}'],
    // Security LOW (base-enh-native-sec-review.md): no raw `{{` anywhere, the pair forms only after
    // the mid-line import is replaced. The preview resolves it; the engine must show the same.
    [
      'mid-line import composes a pair',
      { 5: '{a}{b}}' },
      'x {import main from 5\nimport main from 5',
    ],
  ];
  test.each(cases)('%s', (_name, imports, source) => {
    const rows: Record<string, unknown> = { ...globalsRows };
    for (const [hash, body] of Object.entries(imports)) rows[hash] = perk(Number(hash), body);
    rows[200] = perk(200, source, { type: 'Weapon Trait' });
    rows[201] = {
      hash: 201,
      aliasOf: 200,
      aliasKind: 'frame',
      name: 'E',
      type: 'Weapon Trait Enhanced',
    };
    const input = { perks: rows } as unknown as LegacyInput;
    const items = {
      ...catalog.items,
      5: { categoryId: 'verbs' },
      124: { categoryId: 'verbs' },
      125: { categoryId: 'verbs' },
    };
    const plan = compile(input, all, { catalog: { ...catalog, items } });
    for (const [hash, type] of [
      [200, 'Weapon Trait'],
      [201, 'Weapon Trait Enhanced'],
    ] as const) {
      const preview = parseMarkup(source, previewGlobals(input, type)).lines;
      expect(text(plan, hash)).toEqual(clean(preview));
    }
    expect(JSON.stringify(text(plan, 200))).not.toContain('{{');
  });

  test('the mid-line import case prints the base arm, not literal braces (the preview then imports the line again)', () => {
    const input = {
      perks: {
        ...globalsRows,
        5: perk(5, '{a}{b}}'),
        200: perk(200, 'x {import main from 5\nimport main from 5', { type: 'Weapon Trait' }),
      },
    } as unknown as LegacyInput;
    const plan = compile(input, file({}, 'plain'), {
      catalog: { ...catalog, items: { ...catalog.items, 5: { categoryId: 'verbs' } } },
    });
    expect(text(plan, 200)).toBe('x a\n{a}{b}}');
  });
});

// ---------------------------------------------------------------- determinism, real data, G-SIZE
describe('determinism and real data', () => {
  const realCatalog = JSON.parse(
    gunzipSync(
      readFileSync(new URL('./fixtures/catalog-c3fed8c.json.gz', import.meta.url)),
    ).toString('utf8'),
  ) as Catalog;
  const { input, identical } = editorDataInput();
  const everything = (
    style: (typeof styles)[number],
    shape?: 'lines' | 'text',
    languageFiles: LanguageFiles = 'combined',
  ) =>
    newStyleFile(
      'all',
      style,
      {
        categories: realCatalog.categories.map((c) => c.id),
        sandboxPerks: realCatalog.categories.map((c) => c.id),
        languages: [
          'en',
          'de',
          'fr',
          'it',
          'pl',
          'ru',
          'es',
          'es-mx',
          'ko',
          'pt-br',
          'ja',
          'zh-cht',
          'zh-chs',
        ],
        keys: [...itemKeys],
        languageFiles,
        bungieIdentical: false,
      },
      shape,
    );

  test('same input and config give the same bytes, whatever the input key order', () => {
    const a = compile(refsInput, file(), { catalog }).bytes;
    const shuffled = {
      perks: Object.fromEntries(Object.entries(refsInput.perks).reverse()),
    } as LegacyInput;
    expect(compile(refsInput, file(), { catalog }).bytes).toEqual(a);
    expect(compile(shuffled, file(), { catalog }).bytes).toEqual(a);
  });

  test.each(
    styles.flatMap((style) => (['lines', 'text'] as const).map((shape) => [style, shape] as const)),
  )(
    'editor data, %s %s: builds, validates, round-trips through the reference decoder',
    (style, shape) => {
      const plan = compile(input, everything(style, shape), { catalog: realCatalog, identical });
      const parsed = json(plan.bytes);
      expect(() => validateV2(parsed)).not.toThrow();
      // String comparisons: deep equality on thousands of items is slow.
      expect(JSON.stringify(decodeV2(parsed))).toBe(JSON.stringify(plan.expanded));
      expect(Object.keys(parsed.perks).length).toBeGreaterThan(2000);
      expect(decoder.decode(plan.bytes)).not.toContain('{{');
      expect(
        sha256(compile(input, everything(style, shape), { catalog: realCatalog, identical }).bytes),
      ).toBe(sha256(plan.bytes));
    },
    60_000,
  );

  test.each(['structured', 'markdown'] as const)(
    'editor data, %s, 13 languages, one file per language: complete files that round-trip',
    (style) => {
      const plan = compile(input, everything(style, undefined, 'perLanguage'), {
        catalog: realCatalog,
        identical,
      });
      expect(plan.outputs!.map((output) => output.languages[0])).toEqual([...exportLanguages]);
      const english = plan.outputs![0]!;
      const hashes = Object.keys(english.file.perks);
      expect(hashes.length).toBeGreaterThan(2000);
      for (const output of plan.outputs!) {
        const parsed = json(output.bytes);
        expect(() => validateV2(parsed)).not.toThrow();
        expect(parsed.languages).toEqual(output.languages);
        expect(JSON.stringify(decodeV2(parsed))).toBe(JSON.stringify(output.expanded));
        // Every perk, in every language (the data has no translations yet: English stands in).
        expect(Object.keys(parsed.perks)).toEqual(hashes);
        const [language] = output.languages;
        for (const hash of hashes)
          expect(parsed.descriptions[parsed.perks[hash].description][language!]).toEqual(
            english.expanded[hash]!.descriptions.en,
          );
        // English stand-ins carry English edit times.
        const editedLanguages = new Set(
          Object.values(parsed.perks).flatMap((perk) =>
            Object.keys((perk as { edited?: object }).edited ?? {}),
          ),
        );
        expect([...editedLanguages]).toEqual(['en']);
      }
    },
    120_000,
  );

  test('the published input (i) builds every style as well', () => {
    const live = liveInput();
    for (const style of styles) {
      const plan = compile(live.input, everything(style), {
        catalog: realCatalog,
        identical: live.identical,
      });
      expect(() => validateV2(json(plan.bytes))).not.toThrow();
    }
  }, 60_000);

  test('a structured file of real data matches the editor preview row by row (English)', () => {
    const plan = compile(
      input,
      {
        ...everything('structured'),
        format: all.format,
        data: { ...everything('structured').data, languages: ['en'] },
      },
      { catalog: realCatalog, identical },
    );
    let compared = 0;
    const mismatches: string[] = [];
    const globals = previewGlobals(input, '');
    for (const [hash, item] of Object.entries(plan.expanded!)) {
      const row = input.perks[hash] as { aliasOf?: number; type?: string };
      const target = (row.aliasOf ? input.perks[row.aliasOf] : row) as {
        editor: { en: { main: string } };
        type: string;
      };
      const preview = parseMarkup(target.editor.en.main, {
        ...globals,
        type: row.type ?? target.type,
      }).lines;
      if (JSON.stringify(item.descriptions.en) !== JSON.stringify(clean(preview)))
        mismatches.push(hash);
      compared++;
    }
    expect(mismatches).toEqual([]);
    expect(compared).toBeGreaterThan(2000);
  }, 60_000);
});

describe('project index and legacy bytes', () => {
  test('index.json lists published URLs only, one entry per URL', () => {
    const config = configSchema.parse(validConfig());
    const numbers = (outcome: 'built' | 'carried' | 'frozen') => ({
      sha256: 'a'.repeat(64),
      bytes: 10,
      lastUpdate: '2026-11-11T00:00:00Z',
      outcome,
    });
    const entry = { sha256: 'a'.repeat(64), bytes: 10, updatedAt: '2026-11-11T00:00:00Z' };
    const index = projectIndex(config, { 'dim/v2/main.json': numbers('built') });
    expect(index.files).toEqual([
      {
        id: 'main',
        format: 2,
        path: 'dim/v2/main.json',
        languages: ['en'],
        ...entry,
        status: 'current',
      },
    ]);
    // A file split per language, a legacy file, and a retained URL.
    const split = structuredClone(config);
    const main = split.files[0] as StyleFile;
    main.data = { ...main.data, languages: ['en', 'de'], languageFiles: 'perLanguage' };
    split.retained = [
      {
        path: 'dim/v1/old.json',
        uid: 'uidold00',
        formatVersion: 1,
        snapshot: { id: 'old', formatVersion: 1, preset: 'dim' },
        until: '2027-02-11T00:00:00.000Z',
      },
    ];
    const built = projectIndex(configSchema.parse(split), {
      'dim/v2/main/en.json': numbers('built'),
      'dim/v2/main/de.json': numbers('carried'),
      'dim/v1/legacy.json': numbers('built'),
      'dim/v1/old.json': numbers('frozen'),
    });
    expect(
      built.files.map(({ path, languages, status, updatesUntil }) => ({
        path,
        languages,
        status,
        updatesUntil,
      })),
    ).toEqual([
      {
        path: 'dim/v2/main/en.json',
        languages: ['en'],
        status: 'current',
        updatesUntil: undefined,
      },
      { path: 'dim/v2/main/de.json', languages: ['de'], status: 'stale', updatesUntil: undefined },
      {
        path: 'dim/v1/legacy.json',
        languages: [...exportLanguages],
        status: 'current',
        updatesUntil: undefined,
      },
      {
        path: 'dim/v1/old.json',
        languages: [...exportLanguages],
        status: 'frozen',
        updatesUntil: '2027-02-11T00:00:00.000Z',
      },
    ]);
  });
});

test('the core markup code the engine bundles never evaluates text as code (P1a scan extended)', () => {
  const dir = new URL('../../core/src/markup/', import.meta.url);
  const bundled = [
    'parse',
    'prepare',
    'lines',
    'syntax',
    'baseEnhanced',
    'arithmetic',
    'weaponHeadings',
    'types',
  ];
  for (const name of bundled) {
    const source = readFileSync(new URL(`${name}.ts`, dir), 'utf8');
    expect(`${name}: ${/new\s+Function\b|\beval\s*\(/.test(source)}`).toBe(`${name}: false`);
  }
  const decoderSource = readFileSync(new URL('../decoder/decode-v2.mjs', import.meta.url), 'utf8');
  expect(/new\s+Function\b|\beval\s*\(/.test(decoderSource)).toBe(false);
});

// ---------------------------------------------------------------- code review round 1 (F1-F5)
describe('review fixes', () => {
  const withRow = (rows: Record<number, string>, selected = 101) => {
    const perks: Record<string, unknown> = { ...globalsRows };
    for (const [hash, body] of Object.entries(rows)) perks[hash] = perk(Number(hash), body);
    const items = Object.fromEntries(
      Object.keys(rows).map((hash) => [hash, { categoryId: 'verbs' }]),
    );
    const plan = () =>
      compile(
        { perks } as unknown as LegacyInput,
        file({ categories: ['verbs'], sandboxPerks: [] }),
        {
          catalog: { ...catalog, items: { ...items, [selected]: { categoryId: 'verbs' } } },
        },
      );
    return plan;
  };

  test.each([
    ['a missing import', { 101: 'Before\nimport main from 999\nAfter' }],
    ['a missing named export', { 101: 'import Gone from 102', 102: 'Body' }],
    ['a self-cycle', { 101: 'import main from 101' }],
    ['a nested missing import', { 101: 'import main from 102', 102: 'import main from 999' }],
    ['a missing global export', { 101: 'import Gone from global' }],
    [
      'a missing import inside a local title',
      { 101: 'title T (\nimport main from 999\n)\n<title See [T] />' },
    ],
    ['a malformed base/enhanced pair', { 101: 'Damage {{a}{b}' }],
  ])('F1: %s fails the file with the hash and language', (_name, rows) => {
    expect(withRow(rows)).toThrow(/^Tooltip 101 \(en\): /);
  });

  test('F1: an error in a row the file does not include does not fail it', () => {
    const perks = { ...refsInput.perks, 600: perk(600, 'import main from 999') };
    expect(() =>
      compile({ perks } as LegacyInput, file({ categories: ['verbs'] }), { catalog }),
    ).not.toThrow();
  });

  const owned = (): ExportConfig =>
    configSchema.parse({
      schema: 1,
      id: 'dim',
      name: 'DIM',
      files: [
        { ...file(), id: 'one', uid: 'uidone00' },
        { id: 'two', uid: 'uidtwo00', formatVersion: 1, preset: 'dim' },
      ],
      retained: [
        {
          path: 'dim/v1/old.json',
          uid: 'uidold00',
          formatVersion: 1,
          snapshot: { id: 'old', formatVersion: 1, preset: 'dim' },
          until: '2027-02-11T00:00:00Z',
        },
      ],
    });

  test('F2: URL ownership: strip, swap, takeover, and restore', () => {
    const before = owned();
    const [one, two] = before.files;
    const change = (files: ExportConfig['files']) => ({ ...before, files });
    expect(immutableChanges(before, before)).toEqual([]);
    expect(immutableChanges(before, change([{ ...one, uid: undefined }, two]))).not.toEqual([]);
    expect(
      immutableChanges(
        before,
        change([
          { ...one, uid: two.uid },
          { ...two, uid: one.uid },
        ]),
      ),
    ).not.toEqual([]);
    expect(
      immutableChanges(before, change([one, { ...two, id: 'old', uid: undefined }])),
    ).not.toEqual([]);
    expect(immutableChanges(before, change([one, { ...two, id: 'old' }]))).not.toEqual([]);
    const restore = change(
      [one, two]
        .slice(0, 1)
        .concat([{ id: 'old', uid: 'uidold00', formatVersion: 1, preset: 'dim' }]),
    );
    expect(immutableChanges(before, restore)).toContain('Only a maintainer can restore file old');
    expect(immutableChanges(before, restore, { maintainer: true })).toEqual([]);
    expect(immutableChanges(before, change([{ ...one, id: 'renamed' }, two]))).toEqual([]);
    expect(immutableChanges(before, change([one]))).toEqual([]);
    expect(immutableChanges(before, { ...before, retained: [] })).toEqual([
      'Retained URLs are server-owned',
    ]);
    expect(immutableChanges(before, { ...before, retained: [] }, { maintainer: true })).toEqual([]);
  });

  test.each([
    ['a path outside the project', { path: '../other/v1/old.json' }],
    ['an absolute path', { path: '/outside.json' }],
    ['another project', { path: 'other/v1/old.json' }],
    ['a path that is not its snapshot', { path: 'dim/v1/else.json' }],
    [
      'an active URL',
      { path: 'dim/v1/two.json', snapshot: { id: 'two', formatVersion: 1, preset: 'dim' } },
    ],
    [
      'a snapshot with another uid',
      { snapshot: { id: 'old', uid: 'uidelse0', formatVersion: 1, preset: 'dim' } },
    ],
  ])('F3: a retained entry with %s is refused', (_name, patch) => {
    const config = structuredClone(owned()) as Record<string, unknown> & { retained: object[] };
    config.retained = [{ ...config.retained[0], ...patch }];
    expect(configSchema.safeParse(config).success).toBe(false);
  });

  test('F3: two retained entries with one URL are refused', () => {
    const config = structuredClone(owned());
    config.retained = [config.retained![0], { ...config.retained![0], uid: 'uidold01' }];
    expect(configSchema.safeParse(config).success).toBe(false);
  });

  test('F4: a class the parser lists twice applies once', () => {
    const parsed = parseMarkup('<bold/>damage').lines;
    expect(transform(parsed, styleFormats.markdown, 'text', emptyNotes())).toBe('**damage**');
    expect(transform(parsed, styleFormats.structured, 'lines', emptyNotes())).toEqual([
      { style: ['bold'], parts: [{ text: 'damage' }] },
    ]);
    expect(transform(parsed, styleFormats.plain, 'text', emptyNotes())).toBe('damage');
  });

  test('F5: inline titles keep the spans the file keeps', () => {
    const source =
      'title T (\nBody <arc/> plus <bold strength />\n<yellow/>Second\n)\n<title Label [T] />';
    const parsed = parseMarkup(source).lines;
    const inline = {
      mode: 'inline' as const,
      pattern: ['', ' ', '(', ')'] as [string, string, string, string],
    };
    expect(
      transform(parsed, { ...styleFormats.structured, titles: inline }, 'lines', emptyNotes()),
    ).toEqual([
      {
        parts: [
          { text: 'Label (Body ' },
          { symbol: 'arc' },
          { text: ' plus ' },
          { text: 'strength', style: ['bold'] },
          { text: ' ' },
          { text: 'Second', style: ['exotic'] },
          { text: ')' },
        ],
      },
    ]);
    expect(
      transform(parsed, { ...styleFormats.markdown, titles: inline }, 'text', emptyNotes()),
    ).toBe('Label (Body [Arc] plus **strength** Second)');
    expect(transform(parsed, { ...styleFormats.plain, titles: inline }, 'text', emptyNotes())).toBe(
      'Label (Body  plus strength Second)',
    );
  });
});

test('format v2 uses exotic for inline, line, nested-note, and arrow styles and config keys', () => {
  const file = newStyleFile('exotic-test', 'structured');
  expect(file.format.symbols).toHaveProperty('exotic', { mode: 'keep' });
  expect(file.format.symbols).not.toHaveProperty('yellow');
  expect(
    configSchema.safeParse({
      ...validConfig(),
      files: [{ ...file, format: { ...file.format, symbols: { yellow: { mode: 'keep' } } } }],
    }).success,
  ).toBe(false);
  const parsed = parseMarkup(
    'title T (\n<exotic/>Note\n)\n<exotic/>Line\n<exotic Name<arrow/>Name /> <title Label [T] />',
  ).lines;
  const kept = transform(parsed, file.format, 'lines', emptyNotes());
  expect(JSON.stringify(kept)).toContain('"exotic"');
  expect(JSON.stringify(kept)).not.toContain('"yellow"');
  expect(kept).toMatchObject([
    { style: ['exotic'] },
    {
      parts: [
        { text: 'Name', style: ['exotic'] },
        { symbol: 'arrow', style: ['exotic'] },
        { text: 'Name', style: ['exotic'] },
        { text: ' ' },
        { text: 'Label', note: [{ style: ['exotic'], parts: [{ text: 'Note' }] }] },
      ],
    },
  ]);
  file.format.symbols.exotic = { mode: 'replace', before: '_', after: '_' };
  expect(transform(parseMarkup('<yellow/>Line').lines, file.format, 'lines', emptyNotes())).toEqual(
    [{ parts: [{ text: '_Line_' }] }],
  );
});
