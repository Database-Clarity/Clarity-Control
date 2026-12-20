import { expect, it } from 'vitest';
import { bungieDrift, publishableHash, type Tooltip } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { driftedEntries, entryDrift, matchesDrift, reviewedChanges, sameNameEntry } from './review';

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

it('orders the base first on the list and in the editor, also with a lower enhanced hash', () => {
  const enhanced = { categoryId: 'enhanced-weapon-trait', baseHash: 10, isEnhanced: true };
  const lower = {
    ...data,
    items: { 10: data.items[10], 7: item(7, 'Pulse Monitor', enhanced) },
    bundle: { ...data.bundle, tooltips: { 7: saved(7, 'Underdog'), 10: saved(10, 'Underdog') } },
  } as unknown as EditorData;
  const hashes = (changes: { tooltip: Tooltip }[]) => changes.map(({ tooltip }) => tooltip.hash);
  expect(hashes(driftedEntries(lower).entries[0]!.changes)).toEqual([10, 7]);
  expect(hashes(entryDrift(10, lower))).toEqual([10, 7]);
  expect(hashes(entryDrift(7, lower))).toEqual([10, 7]);
});

it('links the lowest active entry with the same name and category', () => {
  const twins = (items: object, bundle = {}) =>
    ({
      ...data,
      items: { 10: data.items[10], 11: data.items[11], ...items },
      aliases: { 3: { to: 500, kind: 'name' } },
      bundle: { ...data.bundle, ...bundle },
    }) as unknown as EditorData;
  expect(sameNameEntry(10, data)).toBe(15);
  // From the enhanced version too: the entry's own name and category count.
  expect(sameNameEntry(11, data)).toBe(15);
  expect(sameNameEntry(5, data)).toBeUndefined();

  // 3 belongs to 500, so 300 is the lowest entry.
  const grouped = { 3: item(3, 'Pulse Monitor'), 500: item(500, 'Pulse Monitor') };
  expect(sameNameEntry(10, twins({ ...grouped, 300: item(300, 'Pulse Monitor') }))).toBe(300);
  // Numerically: a key above the array index range comes in insertion order.
  expect(
    sameNameEntry(
      10,
      twins({ 4294967295: item(4294967295, 'Pulse Monitor'), 300: item(300, 'Pulse Monitor') }),
    ),
  ).toBe(300);
  // A maintainer moved 15 to Inactive.
  const inactiveMoves = { 15: { by: 1, at } };
  const twin = { 15: item(15, 'Pulse Monitor'), 20: item(20, 'Pulse Monitor') };
  expect(sameNameEntry(10, twins(twin, { inactiveMoves }))).toBe(20);
  // History-only entries and the showcase are never offered.
  const old = { categoryId: 'combat-mod' };
  const hidden = { 10: item(10, 'Pulse Monitor', old), 15: item(15, 'Pulse Monitor', old) };
  expect(sameNameEntry(10, twins(hidden))).toBeUndefined();
  expect(sameNameEntry(10, twins({ 49: item(49, 'Pulse Monitor') }))).toBeUndefined();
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
