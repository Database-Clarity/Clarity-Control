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
    gid: 1,
    rowKey: 'Row',
    snapshot: { plain: fetchedAt, runs: [{ text: fetchedAt }] },
  }) as unknown as Tooltip['compendium'];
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
    { hash: 4, base: withText(4, 'Same'), next: { ...withText(4, 'Same'), associated: [9] } },
  ];
  const groups = saveGroups(changes);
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
  const groups = saveGroups([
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
  ]);
  expect(autoMessage(groups, nameOf)).toBe(
    'Updated 2 Rampage tooltips and reviewed 2 Compendium changes',
  );
  const one = saveGroups([{ hash: 3, base: withText(3, 'Old'), next: withText(3, 'New') }]);
  expect(autoMessage(one, nameOf)).toBe('Updated Air Trigger');
  const many = saveGroups([
    { hash: 3, base: withText(3, 'Old', 'Alt'), next: withText(3, 'New', 'Neu') },
    { hash: 4, base: withText(4, 'Old'), next: withText(4, 'New') },
    { hash: 5, base: withText(5, 'Same'), next: { ...withText(5, 'Same'), associated: [1] } },
    {
      hash: 6,
      base: { ...withText(6, 'Same'), compendium: link('a') },
      next: { ...withText(6, 'Same'), compendium: link('b') },
    },
  ]);
  // Four groups: three clauses, then the rest counted.
  expect(autoMessage(many, nameOf)).toBe(
    'Updated 2 tooltips, updated 1 German translation, reviewed 1 Compendium change, and 1 other change',
  );
});
