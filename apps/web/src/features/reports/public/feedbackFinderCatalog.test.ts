import { expect, it } from 'vitest';
import type { ReportCatalog } from '../../../services/reportCatalog';
import { finderSections, pickerEntries } from './feedbackFinderCatalog';
import type { FinderProjection } from './finderProjection';

const generatorCommit = 'a'.repeat(40);
const sourceCommit = 'b'.repeat(40);
const item = (owner: number, name: string, category: string) => ({
  owner,
  name,
  category,
  icon: '',
  type: '',
  langs: ['en'],
  variant: 'base',
});

it('keeps grouped aliases and reconciles a projection with the live selectable items', () => {
  const catalog: ReportCatalog = {
    v: 1,
    generatorCommit,
    sourceCommit,
    items: {
      100: item(100, 'A frame', 'weapon-frame-exotic'),
      101: item(100, 'A frame', 'weapon-frame-exotic'),
      102: item(102, 'New perk', 'weapon-trait'),
      103: item(103, 'Moved perk', 'weapon-perk'),
    },
  };
  const projection: FinderProjection = {
    generatorCommit,
    sourceCommit: 'c'.repeat(40),
    sections: [
      {
        id: 'exotic-weapons',
        label: 'Exotic Weapons',
        heading: 'Weapons',
        order: 102,
        groups: [
          { id: 'a', label: 'Weapon A', rows: [{ hash: 100, context: 'Frame' }, { hash: 101 }] },
          { id: 'b', label: 'Weapon B', rows: [{ hash: 100 }] },
          { id: 'c', label: 'Removed weapon', rows: [{ hash: 999 }] },
        ],
      },
      {
        id: 'attachment-effect',
        label: 'Parts with Effects',
        heading: 'Weapons',
        order: 155,
        rows: [{ hash: 103 }],
      },
    ],
  };
  const entries = pickerEntries(catalog);
  expect(entries.map(({ hash }) => hash)).toEqual([100, 103, 102]);
  const sections = finderSections(entries, catalog, projection);
  expect(sections.map(({ id }) => id)).toEqual([
    'weapon-trait',
    'exotic-weapons',
    'attachment-effect',
  ]);
  expect(sections[1].groups?.map(({ id, rows }) => [id, rows.map(({ hash }) => hash)])).toEqual([
    ['a', [100]],
    ['b', [100]],
  ]);
  expect(sections[2].label).toBe('Weapon parts');
  expect(sections[2].rows).toEqual([{ hash: 103 }]);
  expect(
    finderSections(entries, { ...catalog, generatorCommit: 'd'.repeat(40) }, projection)
      .flatMap(({ rows }) => rows?.map(({ hash }) => hash) ?? [])
      .sort(),
  ).toEqual([100, 102, 103]);
});
