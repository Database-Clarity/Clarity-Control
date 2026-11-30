import { expect, it } from 'vitest';
import type { Tooltip } from '@clarity/core';
import type { Change } from '../api';
import { autoMessage, saveGroups } from './saveGroups';
import { english, tooltip } from './fixtures.testSupport';

const withText = (hash: number, en: string, de?: string): Tooltip => ({
  ...tooltip,
  hash,
  text: {
    en: { ...english, text: en },
    ...(de ? { de: { ...english, text: de } } : {}),
  },
});
const link = (fetchedAt: string) =>
  ({
    gid: '1',
    rowKey: 'Row',
    snapshotAt: '2026-11-29T04:00:00Z',
    snapshot: { plain: fetchedAt, runs: [{ text: fetchedAt }] },
  }) satisfies NonNullable<Tooltip['compendium']>;
const names: Record<number, string> = {
  1: 'Rampage',
  2: 'Rampage',
  3: 'Air Trigger',
  4: 'Chill Clip',
};
const nameOf = (hash: number) => names[hash] ?? `Tooltip ${hash}`;

it('groups text, translations, staged Compendium reviews, and other changes in order', () => {
  const changes: Change[] = [
    { hash: 1, base: withText(1, 'Old'), next: withText(1, 'New', 'Neu') },
    {
      hash: 3,
      base: { ...withText(3, 'Same'), compendium: link('a') },
      next: { ...withText(3, 'Same'), compendium: link('b') },
    },
    { hash: 4, base: withText(4, 'Same'), next: { ...withText(4, 'Same'), associated: [{ hash: 9, kind: 'related' as const }] } },
  ];
  const groups = saveGroups(changes, new Set([3]));
  expect(groups.map((group) => [group.title, group.rows.length])).toEqual([
    ['Tooltip text', 1],
    ['German translations', 1],
    ['Compendium marked as reviewed', 1],
    ['Other changes', 1],
  ]);
  expect(groups[2].rows[0].word).toBe('Marked as reviewed');
  expect(groups[3].rows[0].word).toBe('Associations changed');
});

it('writes one clause per group, largest first, with the shared name and an Oxford comma', () => {
  const groups = saveGroups(
    [
      { hash: 1, base: withText(1, 'Old'), next: withText(1, 'New') },
      { hash: 2, base: withText(2, 'Old'), next: withText(2, 'New') },
      {
        hash: 3,
        base: { ...withText(3, 'Same'), compendium: link('a') },
        next: { ...withText(3, 'Same'), compendium: link('b') },
      },
      {
        hash: 4,
        base: { ...withText(4, 'Same'), compendium: link('a') },
        next: { ...withText(4, 'Same'), compendium: link('b') },
      },
    ],
    new Set([3, 4]),
  );
  expect(autoMessage(groups, nameOf)).toBe(
    'Updated 2 Rampage tooltips and reviewed 2 Compendium changes',
  );
  const one = saveGroups([{ hash: 3, base: withText(3, 'Old'), next: withText(3, 'New') }]);
  expect(autoMessage(one, nameOf)).toBe('Updated Air Trigger');
  const many = saveGroups(
    [
      { hash: 3, base: withText(3, 'Old', 'Alt'), next: withText(3, 'New', 'Neu') },
      { hash: 4, base: withText(4, 'Old'), next: withText(4, 'New') },
      { hash: 5, base: withText(5, 'Same'), next: { ...withText(5, 'Same'), associated: [{ hash: 1, kind: 'related' as const }] } },
      {
        hash: 6,
        base: { ...withText(6, 'Same'), compendium: link('a') },
        next: { ...withText(6, 'Same'), compendium: link('b') },
      },
    ],
    new Set([6]),
  );
  // Four groups: three clauses, then the rest counted.
  expect(autoMessage(many, nameOf)).toBe(
    'Updated 2 tooltips, updated 1 German translation, reviewed 1 Compendium change, and 1 other change',
  );
});

it('groups a relink as a field change and keeps associations visible alongside a staged review', () => {
  const base = { ...tooltip, compendium: link('a') };
  const relink = { ...base, compendium: { ...link('b'), rowKey: 'Another row' } };
  const change = { hash: base.hash, base, next: relink };
  expect(saveGroups([change]).map(({ kind }) => kind)).toEqual(['other']);
  expect(
    saveGroups(
      [{ ...change, next: { ...base, compendium: link('b'), associated: [{ hash: 1, kind: 'related' as const }] } }],
      new Set([base.hash]),
    ).map(({ kind, rows }) => [kind, rows[0].word]),
  ).toEqual([
    ['review', 'Marked as reviewed'],
    ['other', 'Associations changed'],
  ]);
});
