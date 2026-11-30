import { expect, test } from 'vitest';
import {
  currentCategoryKey,
  exportLegacy,
  withEnhancedOriginFacts,
  type Tooltip,
} from '@clarity/core';
import {
  buildLegacy,
  compile,
  legacyPresets,
  newStyleFile,
  type LegacyInput,
} from '../src/index.js';
import { fixtureInput } from './helpers.js';

const origin = 'Weapon Trait Origin';
const enhanced = 'Weapon Trait Enhanced';
const text = 'Base paragraph.\n\nenhanced (\n<enhanced/> Adds ${2+3}% damage.\n)';
const tooltip = (hash: number): Tooltip => ({
  hash,
  associated: [],
  text: { en: { text, updatedAt: '2026-11-29T00:00:00Z', updatedBy: 'tester' } },
});
const items = {
  100: { categoryId: 'weapon-trait-origin' },
  101: { categoryId: 'weapon-trait-origin-enhanced', baseHash: 100 },
  102: { categoryId: 'weapon-trait-origin-enhanced' },
  103: { categoryId: 'weapon-trait-enhanced' },
  104: { categoryId: 'weapon-trait-origin-enhanced', baseHash: 100 },
  105: { categoryId: 'weapon-trait-origin-enhanced' },
  106: { categoryId: 'weapon-trait-origin-enhanced' },
};
const rawFacts = Object.fromEntries(
  Object.keys(items).map((hash) => [
    hash,
    { name: 'Test perk', type: ['103', '104'].includes(hash) ? enhanced : origin },
  ]),
);
const facts = withEnhancedOriginFacts(rawFacts, items);

test('current and historical category keys yield identical variant facts', () => {
  const renamed = Object.fromEntries(
    Object.entries(items).map(([hash, item]) => [
      hash,
      { ...item, categoryId: currentCategoryKey(item.categoryId) },
    ]),
  );
  expect(withEnhancedOriginFacts(rawFacts, renamed)).toEqual(facts);
});

const source = () => {
  const docs = [100, 101, 102, 103, 104].map(tooltip);
  const entries = exportLegacy(docs, 0, facts, {
    105: { kind: 'name', to: 104 }, // Preserve existing pointer until the canonical type is refreshed.
    106: { kind: 'name', to: 101 },
    107: { kind: 'sandbox', to: 101 }, // No item facts, so this inherits the canonical type and variant.
  });
  expect(entries[101]).toMatchObject({ type: origin, isEnhancedOrigin: true });
  expect(entries[105]).toMatchObject({ type: origin, isEnhancedOrigin: true });
  for (const hash of [100, 103, 104, 107])
    expect(entries[hash]).not.toHaveProperty('isEnhancedOrigin');
  const { input } = fixtureInput();
  return {
    ...input,
    perks: {
      1: input.perks[1],
      2: input.perks[2],
      3: input.perks[3],
      ...entries,
    },
  } as LegacyInput;
};

test.each(legacyPresets)(
  '%s renders enhanced origin text without exporting its marker',
  (preset) => {
    const output = new TextDecoder().decode(buildLegacy(source(), preset));
    const rows = JSON.parse(output);
    const type = preset === 'dim' || preset === 'lightGG' ? undefined : origin;
    expect(rows[100].type).toBe(type);
    expect(JSON.stringify(rows[100].descriptions.en)).not.toContain('Adds');
    for (const hash of preset === 'clarityV2' ? [101, 102] : [101, 102, 105]) {
      expect(rows[hash].type).toBe(type);
      expect(rows[hash].descriptions).toEqual(rows[103].descriptions);
      expect(JSON.stringify(rows[hash].descriptions.en)).toContain('Adds 5% damage.');
    }
    expect(rows[104].descriptions).toEqual(rows[103].descriptions);
    if (preset === 'clarityV2') {
      expect(rows[104].type).toBe(enhanced);
      expect(rows[105]).toEqual({ hash: 105, aliasOf: 104 });
      expect(rows[106]).toEqual({ hash: 106, aliasOf: 101 });
      expect(rows[107]).toEqual({ hash: 107, aliasOf: 101 });
    } else {
      expect(rows[106].type).toBe(type);
      expect(rows[107]).toBeUndefined();
    }
    expect(output).not.toContain('isEnhancedOrigin');
  },
);

test('configurable output preserves the generator category and enhanced numeric text', () => {
  const categories = [...new Set(Object.values(items).map(({ categoryId }) => categoryId))];
  const file = newStyleFile('origins', 'structured', {
    categories,
    sandboxPerks: [],
    frameAliases: true,
    languages: ['en'],
    languageFiles: 'combined',
    keys: ['category'],
    bungieIdentical: false,
  });
  const { expanded, bytes } = compile(source(), file, {
    catalog: { items, categories: categories.map((id) => ({ id })) },
  });
  expect(expanded?.[101]?.category).toBe('enhanced-origin-trait');
  expect(expanded?.[101]?.descriptions).toEqual(expanded?.[103]?.descriptions);
  expect(JSON.stringify(expanded?.[100]?.descriptions)).not.toContain('Adds');
  expect(JSON.stringify(expanded?.[101]?.descriptions)).toContain('Adds 5% damage.');
  expect(new TextDecoder().decode(bytes)).not.toContain('isEnhancedOrigin');
});
