import { expect, it } from 'vitest';
import { bungieDrift, publishableHash, type Tooltip } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { driftedEntries, matchesDrift, reviewedChanges, sameNameEntry } from './review';

const at = '2026-01-01T00:00:00Z';
const saved = (hash: number, name?: string, description = 'Reloads.'): Tooltip => ({
  hash,
  associated: [],
  text: { en: { text: `English ${hash}`, updatedAt: at, updatedBy: 'editor' } },
  bungieSnapshot: { ...(name ? { name } : {}), description, snapshotAt: at },
});
const item = (hash: number, name: string, more = {}) => ({
  hash,
  name,
  icon: '',
  categoryId: 'weapon-trait',
  inGameDescription: 'Reloads.',
  ...more,
});

// 10 (enhanced: 11) was Underdog and is now Pulse Monitor, the name 20 already has.
const data = {
  categories: [],
  items: {
    10: item(10, 'Pulse Monitor', { enhancedHash: 11 }),
    11: item(11, 'Pulse Monitor', {
      categoryId: 'enhanced-weapon-trait',
      baseHash: 10,
      isEnhanced: true,
    }),
    5: item(5, 'Rampage', { inGameDescription: 'New words.' }),
    15: item(15, 'Pulse Monitor'),
    20: item(20, 'Pulse Monitor'),
    21: item(21, 'Pulse Monitor', { categoryId: 'armor-mod' }),
  },
  aliases: { 22: { to: 20, kind: 'name' } },
  bundle: {
    tooltips: {
      5: saved(5, 'Rampage'),
      10: saved(10, 'Underdog'),
      11: saved(11, 'Underdog'),
      20: saved(20, 'Pulse Monitor'),
      22: saved(22, 'Old member'),
    },
  },
} as unknown as EditorData;

it('lists one row per entry, renamed ones first, and finds them by the old name', () => {
  const { entries } = driftedEntries(data);
  expect(
    entries.map(({ hash, renamed, changes }) => [
      hash,
      renamed,
      changes.map((c) => c.tooltip.hash),
    ]),
  ).toEqual([
    [10, true, [10, 11]],
    [5, false, [5]],
  ]);
  expect(entries.filter((entry) => matchesDrift(entry, 'underdog'))).toEqual([entries[0]]);
});

it('links the entry that already has the new name in the category, one with text first', () => {
  expect(sameNameEntry(10, data)).toBe(20);
  expect(sameNameEntry(5, data)).toBeUndefined();
});

it('Mark reviewed changes only the snapshots, and clears the name and the description', async () => {
  const base: Tooltip = {
    ...saved(10, 'Underdog', 'before'),
    associated: [{ hash: 456, kind: 'related' }],
  };
  const items = { 10: { name: 'Pulse Monitor', inGameDescription: 'after' } };
  const [change] = reviewedChanges(bungieDrift([base], items).changed, '2026-02-01T00:00:00Z');
  expect(change!.base).toBe(base);
  expect(change!.next).toEqual({
    ...base,
    bungieSnapshot: {
      name: 'Pulse Monitor',
      description: 'after',
      snapshotAt: '2026-02-01T00:00:00Z',
    },
  });
  expect(await publishableHash(change!.next)).toBe(await publishableHash(base));
  expect(bungieDrift([change!.next], items).changed).toEqual([]);
});
