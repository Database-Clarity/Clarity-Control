import { describe, expect, it } from 'vitest';
import { ignoreCopyTimes, merge3, type Tooltip } from '../../src/index.js';

const tooltip = (cell?: string, day = 1): Tooltip => ({
  hash: 1,
  text: {},
  associated: [],
  ...(cell && {
    compendium: {
      gid: '1',
      rowKey: 'Demo',
      snapshot: { plain: cell, runs: [{ text: cell }] },
      snapshotAt: `2026-12-0${day}T00:00:00Z`,
    },
  }),
});
const merge = (base: Tooltip, head: Tooltip, next: Tooltip) => {
  const sides = ignoreCopyTimes(base, head, next);
  const result = merge3(sides.base, head, sides.next);
  return result.ok ? result.merged : result.conflicts.map(({ field }) => field);
};

describe('ignoreCopyTimes', () => {
  it.each([
    ['the same cells taken three times', tooltip('a'), tooltip('a', 2), tooltip('a', 3), 'head'],
    ['the same new cells', tooltip('a'), tooltip('b', 2), tooltip('b', 3), 'head'],
    ['only theirs has new cells', tooltip('a'), tooltip('b', 2), tooltip('a', 3), 'head'],
    ['only mine has new cells', tooltip('a'), tooltip('a', 2), tooltip('b', 3), 'next'],
    ['mine removed the link', tooltip('a'), tooltip('a', 2), tooltip(), 'next'],
    ['theirs removed the link', tooltip('a'), tooltip(), tooltip('a', 3), 'head'],
    ['both added the same link', tooltip(), tooltip('a', 2), tooltip('a', 3), 'head'],
    ['nobody else saved', tooltip('a'), tooltip('a'), tooltip('a', 3), 'next'],
  ])('%s: merges', (_, base, head, next, kept) => {
    expect(merge(base, head, next)).toEqual(kept === 'head' ? head : next);
  });

  it.each([
    ['both have other new cells', tooltip('a'), tooltip('b', 2), tooltip('c', 3)],
    ['one removed the link and one has new cells', tooltip('a'), tooltip(), tooltip('c', 3)],
  ])('%s: asks', (_, base, head, next) => {
    expect(merge(base, head, next)).toEqual(['compendium']);
  });
});
