// Core exportLegacy (bundled into the publisher) keeps element tags for the export engine. What the
// engine lowers for the legacy files is byte for byte the hand-written lowered form, which is
// also what the Worker's push-live writes (`lowerElementTags`).
import { expect, test } from 'vitest';
import { exportLegacy } from '../src/exportLegacy.js';
import { exportWithInactiveMoves, type InactiveMoves } from '../src/inactiveMoves.js';
import { migrateLegacy } from '../src/migrateLegacy.js';
import { lowerConsumerMarkup, publishedMarkup } from '../src/markup/braces.js';
import { findElementTags, hasElementTags } from '../src/markup/elementTags.js';
import type { LegacyCatalog, LegacyPerk } from '../src/legacy.js';
import type { Tooltip } from '../src/schemas.js';
import { database, tooltip } from './helpers.js';
import { loweredFixtures, raiseTooltips } from './elementTagCorpus.js';

const unlowered = (value: unknown) =>
  JSON.stringify(value).match(
    /<(?:kinetic|arc|solar|void|stasis|strand|prismatic) [^<>]*\/>|[\uE000\uE001]/,
  );

/** Every text of an export as the export engine lowers it for the legacy files. */
function engineLowered<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), (_, field: unknown) =>
    typeof field === 'string' ? lowerConsumerMarkup(field) : field,
  ) as T;
}

function catalog(perks: Record<string, LegacyPerk>): LegacyCatalog {
  return Object.fromEntries(
    Object.entries(perks).map(([hash, perk]) => [hash, { name: perk.name, type: perk.type }]),
  );
}

test('real data: every existing pair raised to a tag exports byte for byte as today', () => {
  const live = database('live');
  const original = migrateLegacy(live);
  const { tooltips, raised } = raiseTooltips(original);
  // Real pairs in titles, imports, exports, enhanced sections, tables, and every language.
  expect(raised).toBeGreaterThan(1000);
  const facts = catalog(live.perks);
  const expected = JSON.stringify(exportLegacy(original, 0, facts));
  const exported = exportLegacy(tooltips, 0, facts);
  expect(unlowered(exported)).not.toBeNull();
  expect(JSON.stringify(engineLowered(exported))).toBe(expected);
  const pushed = JSON.stringify(exportLegacy(tooltips, 0, facts, {}, { lowerElementTags: true }));
  expect(pushed).toBe(expected);
  expect(unlowered(pushed)).toBeNull();
});

test("the Worker's direct push stays lowered when a removal is stored", () => {
  const base = tooltip();
  const tagged = { ...base, text: { en: { ...base.text.en!, text: '<solar Scorch />' } } };
  const moves = { 999: { inactive: true } } as unknown as InactiveMoves;
  const main = (options?: { lowerElementTags: boolean }) =>
    JSON.stringify(exportWithInactiveMoves([tagged], 0, undefined, {}, moves, options));
  expect(main({ lowerElementTags: true })).toContain('"<solar/>Scorch"');
  expect(main()).toContain('"<solar Scorch />"');
});

test.each(loweredFixtures)(
  '%s: keeps the tag, which lowers to exactly the hand-written form',
  (_, tagged, lowered) => {
    expect(findElementTags(tagged).length).toBeGreaterThan(0);
    const base = tooltip();
    const make = (text: string): Tooltip => ({
      ...base,
      text: {
        en: { ...base.text.en!, text },
        de: { ...base.text.en!, text: `de ${text}` },
      },
    });
    type Entry = { editor: Record<string, { main: string }> };
    const [kept] = Object.values(exportLegacy([make(tagged)], 0));
    expect((kept as Entry).editor.en!.main).toBe(tagged);
    const [entry] = Object.values(
      exportLegacy([make(tagged)], 0, undefined, {}, { lowerElementTags: true }),
    );
    expect(engineLowered(kept)).toEqual(entry);
    const [expected] = Object.values(exportLegacy([make(lowered)], 0));
    expect(JSON.stringify(entry)).toBe(JSON.stringify(expected));
    expect((entry as Entry).editor.en!.main).toBe(lowered);
    expect(unlowered(entry)).toBeNull();
  },
);

test('reserved globals (library 1, variables 2, titles 3) lower like any tooltip', () => {
  const doc = (hash: number, text: string): Tooltip => ({
    ...tooltip(),
    hash,
    text: { en: { ...tooltip().text.en!, text } },
  });
  const tagged = [
    doc(1, 'export Shared (\n<solar Scorch />\n)'),
    doc(2, 'var Slow = <stasis Slow />'),
    doc(3, 'title Jolt (\n<arc Jolt /> chains.\n)'),
    doc(42, 'import Shared from global\n#Slow and <title it [Jolt] />'),
  ];
  const lowered = [
    doc(1, 'export Shared (\n<solar/>Scorch\n)'),
    doc(2, 'var Slow = <stasis/>Slow'),
    doc(3, 'title Jolt (\n<arc/>Jolt chains.\n)'),
    doc(42, 'import Shared from global\n#Slow and <title it [Jolt] />'),
  ];
  expect(JSON.stringify(engineLowered(exportLegacy(tagged, 0)))).toBe(
    JSON.stringify(exportLegacy(lowered, 0)),
  );
});

test('a tag the engine would lower to other text is published lowered', () => {
  // Lowered on its own, `#{d}` before the space becomes `#d`, which then runs into the `x`.
  const text = 'var d = 5\nGain <solar #{d} />x and <arc Jolt />.';
  const published = publishedMarkup(text);
  expect(published).toBe(lowerConsumerMarkup(text));
  expect(hasElementTags(published)).toBe(false);
  // With a space after the tag both ways agree, and the tag stays.
  const spaced = text.replace('/>x', '/> x');
  expect(hasElementTags(publishedMarkup(spaced))).toBe(true);
  expect(lowerConsumerMarkup(publishedMarkup(spaced))).toBe(lowerConsumerMarkup(spaced));
});

test('untagged text is exported as the same string (no copy, no change)', () => {
  const text = 'Gain <solar/>Scorch and <solar /> stacks.';
  const base = tooltip();
  const [entry] = Object.values(
    exportLegacy([{ ...base, text: { en: { ...base.text.en!, text } } }], 0),
  );
  expect((entry as { editor: Record<string, { main: string }> }).editor.en!.main).toBe(text);
});
