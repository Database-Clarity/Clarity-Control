import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { enhancedMarkupType, type GlobalKind, type GlobalRecord, globalReferenceSpans, type Lang, languages, type MarkupGlobals, parseMarkup, type Tooltip } from '@clarity/core';
import { type EditorData, withSandboxPicks } from '../../stores/data';
import { useGlobalIdentities } from '../../stores/globalIdentities';
import { importGlobals } from '../../services/tooltipImports';
import { definitionPath } from '../editor/definitionPath';
import { locateBlocks, locateVariables, referenceInLine, resolveReference, tooltipTextSources } from '../editor/references';
import { canonicalHash } from '../navigation/catalog';
import { buildGlobalUsageIndex, globalUsageIndex } from './usages';

describe("usages.census", () => {
/**
 * Real-data census (local only): CLARITY_CENSUS_DIR holds bundle.json (editor-data-bundle),
 * items.json, aliases.json, categories.json, and sandboxConflicts.json (generator v2 templates).
 * (a) the usage index against a removal oracle: a tooltip uses a global when deleting that one
 * declaration from the published aggregate changes what the real parser renders, in any
 * language and condition type (independent of the index's markers); (b) every authored
 * reference's go-to-definition through the editor's resolver.
 */
const dir = process.env.CLARITY_CENSUS_DIR;

const read = (name: string) => JSON.parse(readFileSync(join(dir!, name), 'utf8'));

const aggregates = [
  [2, 'variables'],
  [3, 'titles'],
  [1, 'exports'],
] as const;

const locate = (text: string, kind: GlobalKind) =>
  kind === 'variables'
    ? locateVariables(text)
    : locateBlocks(text, kind === 'titles' ? 'title' : 'export');


function load() {
  const bundle = read('bundle.json');
  const base = {
    categories: read('categories.json'),
    items: read('items.json'),
    aliases: read('aliases.json'),
    bundle: { ...bundle, inactiveMoves: bundle.inactiveMoves ?? {} },
  } as EditorData;
  const data = withSandboxPicks(
    { ...base, generatorAliases: base.aliases },
    bundle.sandboxPointers,
    read('sandboxConflicts.json'),
  );
  // Entries as the catalogue holds them, from the published aggregates, in every language.
  const entries = new Map<string, GlobalRecord>();
  for (const [hash, kind] of aggregates)
    for (const lang of languages) {
      const text = (data.bundle.tooltips[hash]?.text[lang]?.text ?? '').replace(/\r/g, '');
      for (const located of locate(text, kind).values()) {
        const key = `${kind}:${located.name}`;
        const entry =
          entries.get(key) ??
          ({
            version: 1,
            id: `g_${kind}_${located.name.replace(/[^A-Za-z0-9_-]/g, '-')}`,
            kind,
            name: located.name,
            revision: 'r',
            definitions: {},
            nameHistory: [],
          } as unknown as GlobalRecord);
        (entry.definitions as Record<string, { body: string }>)[lang] = { body: located.value };
        entries.set(key, entry);
      }
    }
  return { data, entries: [...entries.values()] };
}


const conditionTypes = [
  undefined,
  enhancedMarkupType,
  'Weapon Catalyst Exotic',
  'Weapon Perk Exotic',
];


describe.skipIf(!dir)('globals census on real data', () => {
  it('(a) usages equal the removal oracle, (b) definitions open the right entry', async () => {
    const { data, entries } = load();
    const started = performance.now();
    const index = await buildGlobalUsageIndex(data, entries);
    const buildMs = performance.now() - started;
    const docs = Object.values(data.bundle.tooltips)
      .filter((tooltip) => tooltip.hash > 3)
      .flatMap((tooltip) =>
        languages
          .filter((lang) => tooltip.text[lang]?.text)
          .map((lang) => ({ hash: tooltip.hash, lang, text: tooltip.text[lang]!.text })),
      );
    const docLanguages = [...new Set(docs.map((doc) => doc.lang))];
    const real = new Map(docLanguages.map((lang) => [lang, importGlobals(data, {}, lang)]));
    const render = (text: string, globals: MarkupGlobals) =>
      conditionTypes.map((type) => JSON.stringify(parseMarkup(text, { ...globals, type }).lines));
    const baseline = docs.map((doc) => render(doc.text, real.get(doc.lang)!));
    /** The real globals of `lang` without one declaration. */
    const without = (entry: GlobalRecord, lang: Lang): MarkupGlobals => {
      const globals = real.get(lang)!;
      const hash = aggregates.find(([, kind]) => kind === entry.kind)![0];
      const text = (globals.imports?.[String(hash)] ?? '').replace(/\r/g, '');
      const raw = locate(text, entry.kind).get(entry.name)?.raw;
      const removed = raw === undefined ? text : text.replace(raw, '');
      if (entry.kind === 'variables') return { ...globals, variables: removed };
      if (entry.kind === 'titles') return { ...globals, titles: removed };
      const imports = new Proxy<Record<string, string>>(
        {},
        {
          get: (_target, key) =>
            key === '1' || key === 'global' ? removed : globals.imports?.[key as string],
        },
      );
      return { ...globals, imports };
    };
    const mismatches: string[] = [];
    const unused: string[] = [];
    let total = 0;
    for (const entry of entries) {
      const expected = new Set<number>();
      const changed = new Map(docLanguages.map((lang) => [lang, without(entry, lang)]));
      docs.forEach((doc, at) => {
        const after = render(doc.text, changed.get(doc.lang)!);
        if (after.some((value, type) => value !== baseline[at][type]))
          expected.add(canonicalHash(doc.hash, data));
      });
      const found = new Set(index.of(entry.id).tooltips.map((use) => use.hash));
      total += found.size;
      if (!found.size) unused.push(`${entry.kind}:${entry.name}`);
      const extra = [...found].filter((hash) => !expected.has(hash));
      const missing = [...expected].filter((hash) => !found.has(hash));
      if (extra.length || missing.length)
        mismatches.push(
          `${entry.kind}:${entry.name} index ${found.size} oracle ${expected.size} extra [${extra.join(',')}] missing [${missing.join(',')}]`,
        );
    }
    const spot = Object.fromEntries(
      entries.map((entry) => [
        `${entry.kind}:${entry.name}`,
        {
          tooltips: index
            .of(entry.id)
            .tooltips.map((use) => [
              use.hash,
              use.members,
              use.direct,
              use.via.join('; '),
              `${use.open.variant}:${use.open.lang}:${use.open.line ?? ''}`,
            ]),
          globals: index.of(entry.id).globals.length,
        },
      ]),
    );

    // (b) Every authored global reference, through the editor's own resolver and navigation.
    useGlobalIdentities.setState({
      identities: Object.fromEntries(
        entries.map((entry) => [entry.id, { kind: entry.kind, name: entry.name, definitions: {} }]),
      ),
      status: 'ready',
    });
    const ids = new Map(entries.map((entry) => [`${entry.kind}:${entry.name}`, entry.id]));
    const sources = tooltipTextSources(data.bundle.tooltips, {}, data.aliases);
    const wrong: string[] = [];
    let references = 0;
    const documents = [
      ...docs.map((doc) => ({ id: String(doc.hash), lang: doc.lang, text: doc.text })),
      ...entries.flatMap((entry) =>
        Object.entries(entry.definitions).map(([lang, definition]) => ({
          id: entry.id,
          lang: lang as Lang,
          text: definition!.body,
        })),
      ),
    ];
    for (const { id, lang, text: raw } of documents) {
      const text = raw.replace(/\r/g, '');
      for (const kind of ['variables', 'titles', 'exports'] as const)
        for (const span of globalReferenceSpans(text, kind)) {
          const target = ids.get(`${kind}:${span.name}`);
          if (!target) continue;
          references++;
          const lineStart = text.lastIndexOf('\n', span.from - 1) + 1;
          const lineEnd = text.indexOf('\n', span.from);
          const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
          const ref = referenceInLine(line, span.from - lineStart);
          const resolved =
            ref &&
            resolveReference(ref, {
              doc: text,
              lang,
              globals: real.get(lang) ?? importGlobals(data, {}, lang),
              sources,
            });
          const path =
            resolved?.target?.type === 'tooltip' ? definitionPath(resolved.target, data, true) : '';
          if (!path.startsWith(`/globals/${target}?`))
            wrong.push(
              `${id}/${lang} ${kind}:${span.name} -> ${path || resolved?.status || 'none'}`,
            );
        }
    }
    // Written next to the data (the test output hides console logs of passing tests).
    writeFileSync(
      join(dir!, 'census.json'),
      JSON.stringify(
        {
          buildMs: Math.round(buildMs),
          globals: entries.length,
          languages: docLanguages,
          documents: docs.length,
          unused,
          tooltipUses: total,
          mismatches,
          references,
          wrongDefinitions: wrong,
          spot,
        },
        null,
        1,
      ),
    );
    expect(wrong).toEqual([]);
    expect(mismatches).toEqual([]);
  }, 600_000);
});
});

describe("usages", () => {
const tooltip = (hash: number, text: string): Tooltip => ({
  hash,
  text: { en: { text, updatedAt: '2026-01-01T00:00:00Z', updatedBy: 'fixture' } },
  associated: [],
});

const entry = (id: string, kind: GlobalRecord['kind'], name: string, body: string) =>
  ({
    version: 1,
    id,
    kind,
    name,
    revision: 'r1',
    definitions: { en: { body } },
    nameHistory: [],
  }) as unknown as GlobalRecord;

const item = (hash: number, extra = {}) => ({
  hash,
  name: `Item ${hash}`,
  icon: '',
  categoryId: 'perk',
  ...extra,
});


const entries = [
  entry('g_damage0001', 'variables', 'Damage', '10%'),
  entry('g_arrow00001', 'variables', 'e', '🡅'),
  entry('g_nativeA001', 'variables', 'A', '{{#B}{other}}'),
  entry('g_nativeB001', 'variables', 'B', 'bee'),
  entry('g_title00001', 'titles', 'Reload', 'Reloads by #Damage.'),
  entry('g_export0001', 'exports', 'anti_barrier', 'Pierces shields.'),
];

const chain = Object.fromEntries(
  [30, 31, 32, 33, 34, 35].map((hash) => [hash, tooltip(hash, `import main from ${hash + 1}`)]),
);

const data = {
  categories: [],
  items: {
    ...Object.fromEntries([10, 11, 12, 13, 14, 15, 16, 17, 20, 40, 51].map((h) => [h, item(h)])),
    50: item(50, { baseHash: 51 }),
  },
  aliases: { 20: { to: 10, kind: 'sandbox' } },
  bundle: {
    tooltips: {
      10: tooltip(10, 'Deals #Damage more.'),
      11: tooltip(11, 'Intro\nimport Perk from 12'),
      12: tooltip(12, 'export Perk (\nSee <title Reload [Reload] />.\n)'),
      13: tooltip(13, '// #Damage is only a comment\n/* [Reload] */ Plain'),
      14: tooltip(14, '<enhanced/> Better\nimport anti_barrier from global'),
      15: tooltip(15, 'Uses #{Damage}x and #Damage'),
      16: tooltip(16, '<link #Damage [https://example.com] />'),
      17: tooltip(17, '#A'),
      18: tooltip(18, '#e Legacy arrow'),
      ...chain,
      36: tooltip(36, '#Damage'),
      40: tooltip(40, '/*\nimport main from 10\n*/ Text'),
      // An override (50) listed under its base (51); only the base writes the reference.
      50: tooltip(50, 'import main from 51\nvar pve = 410\nmore'),
      51: tooltip(51, 'One\nTwo\n#Damage'),
    },
  },
} as unknown as EditorData;

const hashes = (uses: { hash: number }[]) => uses.map((use) => use.hash).sort((a, b) => a - b);


describe('global usages, observed from the resolver', () => {
  it('lists the tooltips an unedited global is used by, direct and through what renders it', async () => {
    const index = await buildGlobalUsageIndex(data, entries);
    const damage = index.of('g_damage0001').tooltips;
    const row = (hash: number) => damage.find((use) => use.hash === hash);
    // 13 only mentions it in comments; 40's import is inside a block comment; 30 needs six
    // import passes (the resolver stops at five) while 31 needs five.
    expect(hashes(damage)).toEqual([10, 11, 12, 15, 16, 31, 32, 33, 34, 35, 36, 51]);
    expect(row(10)).toMatchObject({ direct: true, via: [] });
    // A link label renders the value: it is written there.
    expect(row(16)).toMatchObject({ direct: true });
    expect(row(12)).toMatchObject({ direct: false, via: ['[Reload]'] });
    expect(row(11)).toMatchObject({ direct: false, via: ['import Perk from 12'] });
    expect(index.of('g_damage0001').globals).toEqual([
      { id: 'g_title00001', langs: ['en'], direct: true, via: [] },
    ]);
    expect(hashes(index.of('g_title00001').tooltips)).toEqual([11, 12]);
  });

  it('follows a variable whose value is a native pair into the variable it renders', async () => {
    const index = await buildGlobalUsageIndex(data, entries);
    expect(index.of('g_nativeB001').tooltips).toMatchObject([
      { hash: 17, direct: false, via: ['#A'] },
    ]);
    expect(index.of('g_nativeB001').globals).toMatchObject([{ id: 'g_nativeA001', direct: true }]);
  });

  it('shows an alias group once, and opens the member and line of the written use', async () => {
    const index = await buildGlobalUsageIndex(data, entries);
    const damage = index.of('g_damage0001').tooltips;
    expect(damage.filter((use) => use.hash === 10)).toEqual([
      {
        hash: 10,
        open: { variant: 10, lang: 'en', line: 1 },
        members: 2,
        langs: ['en'],
        direct: true,
        via: [],
      },
    ]);
    // The override (50) is met first and only imports; the row still opens the base's line 3.
    expect(damage.find((use) => use.hash === 51)).toMatchObject({
      open: { variant: 51, lang: 'en', line: 3 },
      members: 2,
      direct: true,
    });
  });

  it('counts uses of the legacy variable and global export, independently of the arrow symbol', async () => {
    const index = await buildGlobalUsageIndex(data, entries);
    expect(hashes(index.of('g_arrow00001').tooltips)).toEqual([18]);
    expect(index.of('g_export0001').tooltips).toMatchObject([
      { hash: 14, direct: true, open: { line: 2 } },
    ]);
  });
});


it('reuses one index per data and catalogue content, so reopening a global never rebuilds it', () => {
  const first = globalUsageIndex(data, entries);
  expect(globalUsageIndex(data, structuredClone(entries))).toBe(first);
  const renamed = entries.map((item) =>
    item.id === 'g_damage0001' ? { ...item, name: 'Harm' } : item,
  );
  expect(globalUsageIndex(data, renamed)).not.toBe(first);
});


describe('global usages the resolver reaches through math and nested imports', () => {
  const n = entry('g_number0001', 'variables', 'N', '10');
  const nested = [
    n,
    entry('g_wrapped001', 'exports', 'Wrapped', 'import Payload from 42'),
    entry('g_detail0001', 'titles', 'Detail', 'import Payload from 42'),
  ];
  const german = tooltip(63, 'Plain');
  german.text.de = { text: 'Mit #N', updatedAt: '2026-01-01T00:00:00Z', updatedBy: 'fixture' };
  const nestedData = {
    categories: [],
    items: Object.fromEntries([42, 60, 61, 62, 63].map((hash) => [hash, item(hash)])),
    aliases: {},
    bundle: {
      tooltips: {
        42: tooltip(42, 'export Payload (\n#N\n)'),
        60: tooltip(60, 'Math: ${#N*2}'),
        61: tooltip(61, 'import Wrapped from global'),
        62: tooltip(62, '<title Details [Detail] />'),
        63: german,
      },
    },
  } as unknown as EditorData;

  it('counts math, an export or title body that imports, and a translation-only use', async () => {
    const index = await buildGlobalUsageIndex(nestedData, nested);
    const uses = index.of(n.id).tooltips;
    const row = (hash: number) => uses.find((use) => use.hash === hash);
    expect(hashes(uses)).toEqual([42, 60, 61, 62, 63]);
    expect(row(60)).toMatchObject({ direct: true, open: { line: 1 } });
    expect(row(61)).toMatchObject({ direct: false, via: ['import Wrapped from global'] });
    expect(row(62)).toMatchObject({ direct: false, via: ['[Detail]'] });
    // Used only in German: German is the language listed, and the row opens there.
    expect(row(63)).toMatchObject({ langs: ['de'], direct: true, open: { lang: 'de', line: 1 } });
    expect(index.of(n.id).globals.map((use) => [use.id, use.direct, use.via])).toEqual([
      ['g_wrapped001', false, ['import Payload from 42']],
      ['g_detail0001', false, ['import Payload from 42']],
    ]);
  });
});
});
