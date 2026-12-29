import { expect, test } from 'vitest';
import { showcaseGlobals, showcaseId, showcaseText } from '@clarity/core/markup/showcase';
import type { AssociationInput } from '@clarity/core';
import {
  buildLegacy,
  compile,
  decodeV2,
  deployedLegacyPresets,
  legacyPresets,
  newStyleFile,
  showcaseText as engineShowcaseText,
  styles,
  type LegacyInput,
} from '../src/index.js';
import { dataSchema, fileSchema } from '../src/config.js';
import { fixtureInput } from './helpers.js';

const input = fixtureInput().input;
const catalog = { items: {}, categories: [] };

test.each(styles)('%s compiles the published sample only into opted-in outputs', (style) => {
  const file = newStyleFile('example', style);
  file.data.languages = ['en', 'de'];
  file.data.languageFiles = 'perLanguage';
  const published = { ...input, showcase: { name: 'Feature showcase', text: 'Updated sample.' } };
  expect(compile(published, file, { catalog }).outputs!.map(({ bytes }) => bytes)).toEqual(
    compile(input, file, { catalog }).outputs!.map(({ bytes }) => bytes),
  );
  file.data.includeShowcase = true;
  for (const { languages, expanded } of compile(published, file, { catalog }).outputs!) {
    expect(Object.keys(expanded!)).toEqual([showcaseId]);
    expect(JSON.stringify(expanded![showcaseId].descriptions[languages[0]!])).toContain('Updated sample.');
  }
});

test('absent setting stays absent, and new files are off', () => {
  const file = newStyleFile('example', 'structured');
  expect(file.data.includeShowcase).toBeUndefined();
  expect(dataSchema.parse(file.data)).not.toHaveProperty('includeShowcase');
  expect(dataSchema.safeParse({ ...file.data, includeShowcase: 'true' }).success).toBe(false);
});

for (const style of styles) {
  test.each([false, true])(`${style}: showcase and a normal row compile identical descriptions (elementTags=%s)`, (elementTags) => {
    const perk = (hash: number, main: string): LegacyInput['perks'][string] => ({
      hash,
      name: 'Example',
      type: 'Weapon Trait Enhanced',
      uploadedBy: 'test',
      lastUpload: 1,
      updateTracker: { descriptions: {} },
      inLiveDatabase: true,
      uploadToLive: true,
      editor: { en: { main, secondary: '' } },
    });
    const sameText: LegacyInput = {
      perks: {
        1: perk(1, ''),
        2: perk(2, showcaseGlobals.variables),
        3: perk(3, showcaseGlobals.titles),
        100: perk(100, showcaseText),
      },
    };
    const file = newStyleFile('example', style);
    file.format.elementTags = elementTags;
    file.data.categories = ['example'];
    file.data.includeShowcase = true;
    const plan = compile(sameText, file, {
      catalog: {
        items: { 100: { categoryId: 'example' } },
        categories: [{ id: 'example' }],
      },
    });
    expect(Object.keys(plan.expanded!)).toEqual(['100', showcaseId]);
    expect(plan.expanded![showcaseId].descriptions).toEqual(plan.expanded!['100'].descriptions);
    if (style === 'structured')
      expect(JSON.stringify(plan.expanded![showcaseId].descriptions).includes('"element":')).toBe(elementTags);
  });
  test(`${style}: opt-in adds exactly one reserved entry, with fixed output bytes`, async () => {
    const file = newStyleFile('example', style);
    const before = compile(input, file, { catalog });
    const off = compile(
      input,
      { ...file, data: { ...file.data, includeShowcase: false } },
      { catalog },
    );
    expect(off.bytes).toEqual(before.bytes);
    const on = compile(
      input,
      { ...file, data: { ...file.data, includeShowcase: true } },
      { catalog },
    );
    expect(Object.keys(on.expanded!)).toEqual([showcaseId]);
    expect(decodeV2(on.file!)).toEqual(on.expanded);
    expect(Number(showcaseId)).toBeLessThan(0);
    await expect(new TextDecoder().decode(on.bytes)).toMatchFileSnapshot(
      `./fixtures/showcase-${style}.json`,
    );
  });
}

test('the showcase carries its links by the rules of every other perk', () => {
  const perk = (hash: number, main = 'Text.', associated?: AssociationInput[]) => ({
    hash,
    name: `Perk ${hash}`,
    type: 'Weapon Trait',
    uploadedBy: 'test',
    lastUpload: 1,
    updateTracker: { descriptions: {} },
    inLiveDatabase: true,
    uploadToLive: true,
    editor: { en: { main, secondary: '' } },
    ...(associated ? { associated } : {}),
  });
  // 105 is the alias of 104, 106 is not published, 107 is empty, and 108 is not in this file.
  const saved: AssociationInput[] = [
    { hash: 103, kind: 'related' },
    { hash: 105, kind: 'key-context' },
    { hash: 104, kind: 'related' },
    { hash: 106, kind: 'key-context' },
    { hash: 107, kind: 'related' },
    { hash: 108, kind: 'related' },
    { hash: 102, kind: 'key-context' },
    { hash: 101, kind: 'related' },
  ];
  const linked: LegacyInput = {
    perks: {
      1: perk(1, ''),
      2: perk(2, ''),
      3: perk(3, ''),
      100: perk(100, 'Reader.', [
        { hash: 103, kind: 'related' },
        { hash: 104, kind: 'key-context' },
        { hash: 108, kind: 'related' },
        { hash: 102, kind: 'key-context' },
        { hash: 101, kind: 'related' },
      ]),
      101: perk(101),
      102: perk(102),
      103: perk(103),
      104: perk(104),
      105: { hash: 105, aliasOf: 104, aliasKind: 'frame', name: 'Alias', type: 'Weapon Trait' },
      107: perk(107, ''),
      108: perk(108),
    } as LegacyInput['perks'],
    showcase: { name: 'Feature showcase', text: 'Sample.', associated: saved },
  };
  const shown = {
    items: Object.fromEntries(
      [100, 101, 102, 103, 104, 105, 107].map((hash) => [hash, { categoryId: 'example' }]),
    ),
    categories: [{ id: 'example' }],
  };
  const file = newStyleFile('example', 'structured');
  file.data.categories = ['example'];
  file.data.includeShowcase = true;
  file.data.keys = ['name', 'references'];
  const { expanded, file: encoded } = compile(linked, file, { catalog: shown });
  const links = { buildsOn: [104, 102], references: [103, 101] };
  expect(expanded!['100']).toMatchObject(links);
  expect(expanded![showcaseId]).toMatchObject(links);
  expect(decodeV2(encoded!)).toEqual(expanded);

  // Without a list, or with the key switched off, the entry is as before. No other perk changes.
  const plain = { ...linked, showcase: { name: 'Feature showcase', text: 'Sample.' } };
  const without = compile(plain, file, { catalog: shown }).expanded!;
  expect(Object.keys(without[showcaseId])).toEqual(['hash', 'name', 'descriptions']);
  expect({ ...expanded, [showcaseId]: 0 }).toEqual({ ...without, [showcaseId]: 0 });
  file.data.keys = ['name'];
  expect(compile(linked, file, { catalog: shown }).expanded![showcaseId]).toEqual(without[showcaseId]);
  for (const preset of legacyPresets)
    expect(buildLegacy(linked, preset)).toEqual(buildLegacy({ perks: linked.perks }, preset));
});

test('the engine exports the showcase markup source it compiles', () => {
  expect(engineShowcaseText).toBe(showcaseText);
  expect(engineShowcaseText.length).toBeGreaterThan(0);
});

test('the seven frozen legacy file configs cannot opt in', () => {
  expect(deployedLegacyPresets).toHaveLength(7);
  for (const preset of legacyPresets) {
    const file = { id: 'legacy', preset, formatVersion: 1 };
    expect(fileSchema.safeParse({ ...file, data: { includeShowcase: true } }).success).toBe(false);
    const plan = compile(input, fileSchema.parse(file), { catalog });
    expect(new TextDecoder().decode(plan.bytes)).not.toContain('Feature showcase');
    expect(JSON.parse(new TextDecoder().decode(plan.bytes))).not.toHaveProperty(showcaseId);
  }
});
