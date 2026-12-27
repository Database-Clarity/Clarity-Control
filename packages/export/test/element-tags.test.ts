// ELEMENT-TAGS-2 AC1, the export engine: from an input whose texts hold element-tagged spans
// (`<solar Scorch />`), a legacy file is byte for byte what the lowered form (`<solar/>Scorch`,
// today's format) builds, which the pinned hashes of the held converter fix. A configured file
// with element tags off is what the words without their tags build.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import {
  elementTagNames,
  findElementTags,
  lowerConsumerMarkup,
  publishedMarkup,
} from '@clarity/core';
import {
  buildAllLegacy,
  buildLegacy,
  bungieIdentical,
  compile,
  legacyPresets,
  newStyleFile,
  styles,
  type Catalog,
  type LegacyInput,
} from '../src/index.js';
import { lowerInput } from '../src/elementTags.js';
import { loweredFixtures, raiseElementPairs } from '../../core/test/elementTagCorpus.js';
import { editorDataInput, expected, fixtureInput, sha256 } from './helpers.js';

type Texts = Record<string, { main: string; secondary: string } | undefined>;

/** The input with every element pair raised into a tag, in every language; the count raised. */
function raised(input: LegacyInput): { input: LegacyInput; count: number } {
  let count = 0;
  const perks = Object.fromEntries(
    Object.entries(input.perks).map(([hash, perk]) => {
      if (!('editor' in perk)) return [hash, perk];
      const editor = Object.fromEntries(
        Object.entries(perk.editor as Texts).map(([language, text]) => {
          if (!text) return [language, text];
          const main = raiseElementPairs(text.main);
          const secondary = raiseElementPairs(text.secondary);
          count += main.raised;
          return [language, { ...text, main: main.text, secondary: secondary.text }];
        }),
      );
      return [hash, { ...perk, editor }];
    }),
  );
  return { input: { ...input, perks } as LegacyInput, count };
}

/** The input with every tag replaced by its bare words, as an app without tags would read it. */
function bareWords(input: LegacyInput): LegacyInput {
  const bare = (text: string) =>
    findElementTags(text).reduceRight(
      (out, tag) => out.slice(0, tag.from) + tag.text + out.slice(tag.to),
      text,
    );
  const perks = Object.fromEntries(
    Object.entries(input.perks).map(([hash, perk]) => {
      if (!('editor' in perk)) return [hash, perk];
      const editor = Object.fromEntries(
        Object.entries(perk.editor as Texts).map(([language, text]) => [
          language,
          text && { ...text, main: bare(text.main), secondary: bare(text.secondary) },
        ]),
      );
      return [hash, { ...perk, editor }];
    }),
  );
  return { ...input, perks } as LegacyInput;
}

const unlowered = /<(?:kinetic|arc|solar|void|stasis|strand|prismatic) [^<>]*\/>/;
const decoder = new TextDecoder();

const sharedEditorData = editorDataInput();
const sharedTaggedEditorData = raised(sharedEditorData.input);

describe('legacy files from tagged input', () => {
  const editorData = sharedEditorData;
  const fixture = fixtureInput();
  const tagged = sharedTaggedEditorData;
  const taggedFixture = raised(fixture.input);

  test('the tagged inputs hold real tags in every kind of text', () => {
    expect(tagged.count).toBeGreaterThan(1000);
    expect(taggedFixture.count).toBeGreaterThan(0);
  });

  test.each(legacyPresets)(
    'editor data, %s: byte for byte the held converter (as for the untagged input)',
    (preset) => {
      const bytes = buildLegacy(tagged.input, preset, { identical: editorData.identical });
      expect(sha256(bytes)).toBe(expected.editorData.files[preset]);
      expect(decoder.decode(bytes)).not.toMatch(unlowered);
    },
    60_000,
  );

  test.each(legacyPresets)('fixture, %s: byte for byte the untagged fixture', (preset) => {
    const identical = bungieIdentical(fixture.input, fixture.inventoryItem as never);
    expect(sha256(buildLegacy(taggedFixture.input, preset, { identical }))).toBe(
      sha256(buildLegacy(fixture.input, preset, { identical })),
    );
  });

  test('Bungie-identical detection reads the lowered text', () => {
    const items = fixture.inventoryItem as never;
    expect(bungieIdentical(taggedFixture.input, items)).toEqual(
      bungieIdentical(fixture.input, items),
    );
  });

  // The small fixture keeps this fast (the full data set runs per preset above); it holds tags in
  // perks, enhanced text, titles, and tables.
  test('the legacy job path (buildAllLegacy) with clarityV2', () => {
    const versions = { descriptions: 2.0625 };
    const identical = bungieIdentical(fixture.input, fixture.inventoryItem as never);
    const options = { identical, presets: legacyPresets };
    const a = buildAllLegacy(taggedFixture.input, versions, options);
    const b = buildAllLegacy(fixture.input, versions, options);
    expect(a.files.map((file) => file.ok && sha256(file.bytes))).toEqual(
      b.files.map((file) => file.ok && sha256(file.bytes)),
    );
    for (const file of a.files)
      if (file.ok) expect(decoder.decode(file.bytes)).not.toMatch(unlowered);
  });
});

describe('a published row that keeps its tags', () => {
  // One case per element: a tag, a typed symbol before a tag, a repeated tag, and tags inside a
  // note, an export block, the enhanced part, and a table.
  const rowText = (e: string) =>
    `Gain <${e} Word One /> or <${e}/><${e} Two />, <${e} Two /><${e} Two />.
<pve/>Applies <${e} Three />: <title note [Info] /> 10%<arrow/>20%
title Info (
See <${e} Four />.
)
export Part (
<${e} Five />
)
enhanced (
<enhanced/> Longer <${e} Six />.
)
< table wide >
| <${e} Seven /> | 10%
<$>`;
  const base = fixtureInput().input;
  const donor = Object.values(base.perks).find((perk) => 'editor' in perk && perk.hash > 49)!;
  const withRow = (text: string) =>
    ({
      ...base,
      perks: {
        ...base.perks,
        [donor.hash]: { ...donor, editor: { en: { main: text, secondary: text } } },
      },
    }) as LegacyInput;

  test.each(elementTagNames)('%s: every legacy file is that of the lowered text', (element) => {
    const kept = publishedMarkup(rowText(element));
    expect(findElementTags(kept)).toHaveLength(9);
    for (const preset of legacyPresets) {
      const bytes = buildLegacy(withRow(kept), preset);
      expect(sha256(bytes)).toBe(
        sha256(buildLegacy(withRow(lowerConsumerMarkup(rowText(element))), preset)),
      );
    }
  });
});

describe('configured files (custom-export compiler) from tagged input', () => {
  const realCatalog = JSON.parse(
    gunzipSync(
      readFileSync(new URL('./fixtures/catalog-c3fed8c.json.gz', import.meta.url)),
    ).toString('utf8'),
  ) as Catalog;
  const { identical } = sharedEditorData;
  const tagged = sharedTaggedEditorData.input;
  // Element tags off: a tagged word is the bare word (new files default to on).
  const file = (style: (typeof styles)[number]) => {
    const made = newStyleFile('all', style, {
      categories: realCatalog.categories.map((c) => c.id),
      sandboxPerks: realCatalog.categories.map((c) => c.id),
      languages: ['en', 'de', 'fr', 'ja'],
      keys: ['name', 'references'],
      languageFiles: 'combined',
      bungieIdentical: false,
    });
    made.format.elementTags = false;
    return made;
  };

  test.each(styles)(
    '%s: the same bytes as the words without their tags',
    (style) => {
      const options = { catalog: realCatalog, identical };
      const bytes = compile(tagged, file(style), options).bytes;
      expect(sha256(bytes)).toBe(sha256(compile(bareWords(tagged), file(style), options).bytes));
    },
    120_000,
  );

  test('a legacy preset through compile is the held converter file', () => {
    // Every preset's real-data hash is checked above. Exercise compile's legacy dispatch with
    // vaultZero: its English-only plain text avoids DIM's costly multi-language HTML rendering.
    const plan = compile(
      tagged,
      { id: 'old', formatVersion: 1, preset: 'vaultZero' },
      {
        catalog: realCatalog,
        identical,
      },
    );
    expect(sha256(plan.bytes)).toBe(expected.editorData.files.vaultZero);
  });
});

describe('lowerInput', () => {
  test('untagged input comes back as the same object', () => {
    const { input } = sharedEditorData;
    expect(lowerInput(input)).toBe(input);
  });

  test.each(loweredFixtures)(
    '%s: main and secondary lower to the hand-written form',
    (_, tagged, lowered) => {
      expect(findElementTags(tagged).length).toBeGreaterThan(0);
      const perk = { hash: 100, editor: { en: { main: tagged, secondary: tagged } } };
      const input = { perks: { 100: perk } } as unknown as LegacyInput;
      const out = lowerInput(input).perks[100] as unknown as { editor: Texts };
      expect(out.editor.en).toEqual({ main: lowered, secondary: lowered });
      // The caller's input is never changed.
      expect(perk.editor.en.main).toBe(tagged);
    },
  );
});
