import { expect, it } from 'vitest';
import type { CompendiumLink, Tooltip } from '../../packages/core/src/index.js';
import { splitCompendiumCopies } from './compendiumCopies.js';

const link = (text: string, rowKey: string): CompendiumLink => ({
  gid: '1',
  rowKey,
  snapshot: { plain: text, runs: [{ text, bold: true }] },
  snapshotAt: '2026-10-01T00:00:00Z',
});
const tooltip = (hash: number, compendium?: CompendiumLink): Tooltip => ({
  hash,
  text: {},
  associated: [],
  ...(compendium && { compendium }),
});

it('writes each copy once, named by its content, and loses nothing', () => {
  const tooltips = {
    1: tooltip(1, link('Shared', 'A')),
    2: tooltip(2, link('Shared', 'B')),
    3: tooltip(3, link('Other', 'A')),
    4: tooltip(4),
  };
  const before = structuredClone(tooltips);
  const split = splitCompendiumCopies(tooltips);
  expect(tooltips).toEqual(before);
  expect(JSON.stringify(split.tooltips)).not.toContain('compendium');
  expect(Object.keys(split.links)).toEqual(['1', '2', '3']);
  expect(Object.keys(split.copies)).toHaveLength(2);
  expect(split.links[1]!.copy).toBe(split.links[2]!.copy);
  const joined = Object.fromEntries(
    Object.entries(split.tooltips).map(([hash, rest]) => {
      const ref = split.links[hash];
      if (!ref) return [hash, rest];
      const { copy, ...fields } = ref;
      return [hash, { ...rest, compendium: { ...fields, snapshot: split.copies[copy] } }];
    }),
  );
  expect(joined).toEqual(before);
  // The same content has the same name, whatever the key order or the commit it comes from.
  const { plain, runs } = link('Shared', 'A').snapshot;
  const again = splitCompendiumCopies({
    9: tooltip(9, { ...link('', 'C'), snapshot: { runs, plain } }),
  });
  expect(again.links[9]!.copy).toBe(split.links[1]!.copy);
});
