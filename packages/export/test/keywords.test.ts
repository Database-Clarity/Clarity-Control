// Clarity's keywords, such as Devour (owner 2026-12-29): the seven files at the old URLs leave them
// out, and Clarity's new file has them. The hashes are the 35 real ones of the catalog fixture.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import {
  buildLegacy,
  compile,
  decodeV2,
  deployedLegacyPresets,
  newStyleFile,
  type Catalog,
  type LegacyInput,
} from '../src/index.js';
import { editorDataInput } from './helpers.js';

const catalog = JSON.parse(
  gunzipSync(readFileSync(new URL('./fixtures/catalog-c3fed8c.json.gz', import.meta.url))).toString(
    'utf8',
  ),
) as Catalog;
const keywords = Object.keys(catalog.items).filter(
  (hash) => catalog.items[hash]!.categoryId === 'verbs',
);
const { input: real, identical } = editorDataInput();

type Row = LegacyInput['perks'][string];
const row = (hash: number, main: string, extra: object = {}) =>
  ({
    hash,
    name: `Row ${hash}`,
    editor: { en: { main, secondary: main } },
    ...extra,
  }) as unknown as Row;

const reader = '4000000005';
/** The real export plus `rows`, with one more tooltip that reads `readerText`. */
const withRows = (
  rows: Record<string, Row>,
  readerText: string,
  extra: object = {},
): LegacyInput => ({
  ...real,
  perks: {
    ...real.perks,
    ...rows,
    [reader]: row(Number(reader), readerText, { type: 'Weapon Trait', ...extra }),
  },
});
// Both names of the category: `verbs` is what the published data says today.
const keywordRows = Object.fromEntries(
  keywords.map((hash, index) => [
    hash,
    row(Number(hash), `Keyword text ${hash}`, { type: index % 2 ? 'keyword' : 'verbs' }),
  ]),
);
const source = keywords[0]!;
const input = withRows(keywordRows, `import main from ${source}`, {
  associated: [Number(source)],
});
const parse = (bytes: Uint8Array) =>
  JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;

test.each(deployedLegacyPresets)(
  '%s has no keyword, and every other row keeps its bytes',
  (preset) => {
    expect(keywords).toHaveLength(35);
    const bytes = buildLegacy(input, preset, { identical });
    // The tooltip that takes over a keyword's text reads the same as one with that text written out.
    expect(bytes).toEqual(
      buildLegacy(withRows({}, `Keyword text ${source}`), preset, { identical }),
    );
    expect(parse(bytes)).toHaveProperty(reader);
    // The publisher's check still reads the keywords.
    const checked = Object.keys(parse(buildLegacy(input, preset, { identical, keywords: true })));
    expect(checked.filter((hash) => keywords.includes(hash))).toHaveLength(35);
    expect(() =>
      buildLegacy(withRows(keywordRows, 'import main from 999'), preset, { identical }),
    ).toThrow();
  },
  60_000,
);

test('the new files keep every keyword and the links to them', () => {
  expect(parse(buildLegacy(input, 'clarityV2', { identical }))).toMatchObject({
    ...Object.fromEntries(keywords.map((hash) => [hash, { hash: Number(hash) }])),
    [reader]: { associated: [Number(source)] },
  });
  const file = newStyleFile('all', 'structured', {
    categories: catalog.categories.map(({ id }) => id),
    sandboxPerks: [],
    languages: ['en'],
    keys: ['name', 'references'],
    languageFiles: 'combined',
    bungieIdentical: false,
  });
  const items = { ...catalog.items, [reader]: { categoryId: 'weapon-trait' } };
  const plan = compile(input, file, { catalog: { ...catalog, items }, identical });
  const decoded = decodeV2(parse(plan.bytes)) as Record<string, { references?: unknown }>;
  expect(keywords.filter((hash) => hash in decoded)).toHaveLength(35);
  expect(JSON.stringify(decoded[reader]!.references)).toContain(source);
});
