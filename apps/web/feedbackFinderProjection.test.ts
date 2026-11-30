import { currentCategoryKey } from '@clarity/core';
import { afterEach, expect, it, vi } from 'vitest';
import { projectFeedbackFinder } from './feedbackFinderProjection';
import { finderCategoryId } from './src/features/navigation/finderCategories';
import { finderSections, pickerEntries } from './src/features/reports/public/feedbackFinderCatalog';
import { reportCatalogUrl, type ReportCatalog } from './src/services/reportCatalog';

const frame = 34498892;
const armour = 8507332;
const sourceCommit = 'a'.repeat(40);
const generators = {
  historical: '8b10cb988b3db5adaef26353907977344bf55ec7',
  renamed: 'f7c98f1a76aa121cbaacba2518cd9f05cc0d8ac9',
};
const armourIcon = '/common/destiny2_content/icons/b667fa414b7d70ed4fe8b34296c76cbb.jpg';

afterEach(() => vi.unstubAllGlobals());

it.each(['historical', 'renamed'] as const)(
  'projects the published exotic rows and reconciles live category filters (%s keys)',
  async (spelling) => {
    const key = spelling === 'renamed' ? currentCategoryKey : (id: string) => id;
    const generatorCommit = generators[spelling];
    const frameId = key('weapon-frame-exotic');
    const armourId = key('armor-trait-exotic');
    const items = {
      [frame]: {
        hash: frame,
        name: 'The Right Choice',
        icon: '/frame.png',
        categoryId: frameId,
        inGameDescription: 'Ricochet.',
        itemHash: 4129629253,
        itemName: 'Khvostov 7G-0X',
      },
      [armour]: {
        hash: armour,
        name: 'Chaotic Exchanger',
        icon: '/perk.png',
        categoryId: armourId,
        inGameDescription: 'Charge a Void grenade.',
        itemHash: 3261527845,
        itemName: 'Contraverse Hold',
        owners: [1906093346, 3261527845],
        ownerNames: { 1906093346: 'Contraverse Hold', 3261527845: 'Contraverse Hold' },
      },
    };
    const report: ReportCatalog = {
      v: 1,
      sourceCommit,
      generatorCommit,
      items: Object.fromEntries(
        Object.values(items).map(({ hash, name, icon, categoryId }) => [
          hash,
          {
            owner: hash,
            name,
            icon,
            category: categoryId,
            langs: ['en'],
            variant: 'base',
            type: '',
          },
        ]),
      ),
    };
    const categories = [
      { id: frameId, label: 'Raw frames', group: 'Weapons', order: 1 },
      { id: armourId, label: 'Raw armour', group: 'Armor', order: 2 },
    ];
    const root =
      'https://raw.githubusercontent.com/Database-Clarity/Description-data-generator/' +
      generatorCommit +
      '/templates/v2';
    const replies = new Map<string, unknown>([
      [reportCatalogUrl, report],
      [root + '/items.json', items],
      [root + '/categories.json', categories],
      [root + '/aliases.json', {}],
    ]);
    const fetch = vi.fn(async (url: string) => {
      expect(replies.has(url), url).toBe(true);
      return Response.json(replies.get(url));
    });
    vi.stubGlobal('fetch', fetch);
    const projection = await projectFeedbackFinder();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      reportCatalogUrl,
      root + '/categories.json',
      root + '/items.json',
      root + '/aliases.json',
    ]);
    expect(projection).toMatchObject({
      generatorCommit,
      sourceCommit,
      sections: [
        {
          id: 'exotic-weapons',
          heading: 'Weapons',
          label: 'Exotic Weapons',
          groupLabel: 'Weapon',
          groups: [
            {
              id: '4129629253',
              label: 'Khvostov 7G-0X',
              rows: [{ hash: frame, context: 'Frame' }],
            },
          ],
        },
        {
          id: 'armor-trait-exotic',
          heading: 'Armor',
          label: 'Exotic Armor',
          rows: [
            {
              hash: armour,
              name: 'Contraverse Hold',
              context: 'Chaotic Exchanger',
              icon: armourIcon,
            },
          ],
        },
      ],
    });

    const newArmour = 8507333;
    const newFrame = 34498893;
    const live: ReportCatalog = {
      ...report,
      sourceCommit: 'b'.repeat(40),
      items: {
        ...report.items,
        [newArmour]: { ...report.items[armour]!, owner: newArmour, name: 'New armor perk' },
        [newFrame]: { ...report.items[frame]!, owner: newFrame, name: 'New exotic frame' },
      },
    };
    const entries = pickerEntries(live);
    expect(entries.find(({ hash }) => hash === armour)).toMatchObject({
      hash: armour,
      name: 'Chaotic Exchanger',
      categoryId: armourId,
    });
    const sections = finderSections(entries, live, projection);
    expect(sections.map(({ id }) => id)).toEqual(['exotic-weapons', 'armor-trait-exotic']);
    const sectionFor = (id: string) =>
      sections.find((section) => section.id === finderCategoryId(id));
    expect(sectionFor(frameId)).toMatchObject({
      rows: [{ hash: newFrame }],
      groups: [{ label: 'Khvostov 7G-0X', rows: [{ hash: frame, context: 'Frame' }] }],
    });
    expect(sectionFor(armourId)?.rows).toEqual([
      { hash: armour, name: 'Contraverse Hold', context: 'Chaotic Exchanger', icon: armourIcon },
      { hash: newArmour },
    ]);
  },
);
