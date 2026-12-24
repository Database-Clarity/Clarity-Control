import { currentCategoryKey, showcaseTooltipHash, type Tooltip } from '@clarity/core';
import { expect, it } from 'vitest';
import type { Item } from '../../services/generatorSchema';
import { reportItemFiles, type ReportItemsInput } from './reportItems';

const item = (hash: number, categoryId: string, baseHash?: number): Item => ({
  hash,
  name: `Item ${hash}`,
  icon: `/${hash}.png`,
  categoryId,
  inGameDescription: '',
  ...(baseHash === undefined ? {} : { baseHash }),
});
const tooltip = (hash: number, text: string, extra: Partial<Tooltip> = {}): Tooltip => ({
  hash,
  associated: [],
  text: { en: { text, updatedAt: '', updatedBy: '' } },
  ...extra,
});

const input: ReportItemsInput = {
  // The editor's (historical) category ids, as in the pinned alias facts.
  items: {
    1: item(1, 'weapon-perk'),
    2: item(2, 'weapon-perk-enhanced', 1),
    3: item(3, 'weapon-perk'),
    4: item(4, 'weapon-perk-enhanced', 3),
    5: item(5, 'armor-mod-general'),
    6: item(6, 'weapon-perk'),
    7: item(7, 'keyword'),
  },
  categories: [
    { id: 'weapon-part', legacyType: 'Weapon Perk' },
    { id: 'enhanced-weapon-part', legacyType: 'Weapon Trait Enhanced' },
    { id: 'armor-mod', legacyType: 'Armor Mod General' },
    { id: 'keyword' },
  ],
  aliases: {},
  tooltips: {
    1: tooltip(1, 'Base'),
    2: tooltip(2, 'Base'),
    3: tooltip(3, 'Base'),
    4: tooltip(4, 'Own text'),
    5: tooltip(5, 'Mod'),
    6: tooltip(6, 'Old', {
      archive: {
        removedAt: '2026-12-01T00:00:00Z',
        lastSeen: { name: 'Item 6', categoryId: 'weapon-part', manifestVersion: '1' },
      },
    }),
    7: tooltip(7, 'Word'),
    9: tooltip(9, 'Custom', { custom: { name: 'Custom', categoryId: 'none' } }),
    [showcaseTooltipHash]: tooltip(showcaseTooltipHash, 'Showcase'),
  },
  aliasGroups: undefined,
};

it('lists what each hash shows, with the generator category ids and legacy types', () => {
  const files = reportItemFiles(input, 'a'.repeat(40), 'b'.repeat(40));
  const picker = JSON.parse(files['report-items.json']!);
  const worker = JSON.parse(files['report-items.worker.json']!);
  expect(Object.keys(picker)).toEqual(['v', 'sourceCommit', 'generatorCommit', 'items']);
  expect(picker.items).toEqual({
    1: {
      owner: 1,
      langs: ['en'],
      variant: 'base',
      name: 'Item 1',
      icon: '/1.png',
      category: 'weapon-part',
      type: 'Weapon Perk',
    },
    2: {
      owner: 1,
      langs: ['en'],
      variant: 'enhanced',
      name: 'Item 2',
      icon: '/2.png',
      category: 'enhanced-weapon-part',
      type: 'Weapon Trait Enhanced',
    },
    3: {
      owner: 3,
      langs: ['en'],
      variant: 'base',
      name: 'Item 3',
      icon: '/3.png',
      category: 'weapon-part',
      type: 'Weapon Perk',
    },
    4: {
      owner: 3,
      langs: ['en'],
      variant: 'override:4',
      name: 'Item 4',
      icon: '/4.png',
      category: 'enhanced-weapon-part',
      type: 'Weapon Trait Enhanced',
    },
    5: {
      owner: 5,
      langs: ['en'],
      variant: 'base',
      name: 'Item 5',
      icon: '/5.png',
      category: 'armor-mod',
      type: 'Armor Mod General',
    },
    7: {
      owner: 7,
      langs: ['en'],
      variant: 'base',
      name: 'Item 7',
      icon: '/7.png',
      category: 'keyword',
      type: 'keyword',
    },
    9: {
      owner: 9,
      langs: ['en'],
      variant: 'base',
      name: 'Custom',
      icon: '',
      category: 'none',
      type: 'none',
    },
  });
  expect(worker.items[4]).toEqual({ owner: 3, langs: ['en'], variant: 'override:4' });
  expect(files['report-items.worker.json']).toBe(JSON.stringify(worker) + '\n');
});

it('passes on what apps show in English, only with the translation age rule', () => {
  const lists = (english?: ReportItemsInput['english']) =>
    Object.values(reportItemFiles({ ...input, english }, 'a'.repeat(40), 'b'.repeat(40)));
  for (const file of lists({ 1: ['de'] })) expect(JSON.parse(file).english).toEqual({ 1: ['de'] });
  // An empty list still says that the rule is on.
  for (const file of lists({})) expect(JSON.parse(file).english).toEqual({});
  expect(lists()).toEqual(Object.values(reportItemFiles(input, 'a'.repeat(40), 'b'.repeat(40))));
  for (const file of lists()) expect(JSON.parse(file)).not.toHaveProperty('english');
});

it('reads items in either category namespace the same way', () => {
  const current = Object.fromEntries(
    Object.entries(input.items).map(([hash, entry]) => [
      hash,
      { ...entry, categoryId: currentCategoryKey(entry.categoryId) },
    ]),
  );
  expect(reportItemFiles({ ...input, items: current }, 'a'.repeat(40), 'b'.repeat(40))).toEqual(
    reportItemFiles(input, 'a'.repeat(40), 'b'.repeat(40)),
  );
});

it('refuses an item without an icon, so the previous lists stay', () => {
  const items = { ...input.items, 3: { ...input.items[3]!, icon: undefined } };
  expect(() => reportItemFiles({ ...input, items }, 'a'.repeat(40), 'b'.repeat(40))).toThrow(
    'Generator item 3 has no icon',
  );
});
