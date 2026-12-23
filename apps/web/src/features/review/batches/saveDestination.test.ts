import { expect, it } from 'vitest';
import { confirms } from './saveDestination';

/** "5" is related, "5k" key context. */
const linked = (list: string) => ({
  hash: 10,
  text: {},
  associated: (list.match(/\d+k?/g) ?? []).map((entry) => ({
    hash: parseInt(entry),
    kind: entry.endsWith('k') ? ('key-context' as const) : ('related' as const),
  })),
});
const says = (base: string, next: string, stored: string) =>
  confirms(
    {
      hash: 10,
      base: linked(base),
      proposed: linked(stored),
      baseCommit: 'a'.repeat(40),
      updatedAt: '2026-11-01T00:00:00.000Z',
      updatedBy: 'a',
    },
    { hash: 10, base: linked(base), next: linked(next) },
  );

it.each([
  ['added', '1', '1 2', '1 2 3'],
  ['removed', '1 2', '1', '1 3'],
  ['another kind, and they moved it', '1 2', '1k 2', '2 1k'],
  ['moved', '1 2', '2 1', '2 1 3'],
])('confirms my association beside theirs: %s', (_, base, next, stored) => {
  expect(says(base, next, stored)).toBe(true);
});

it.each([
  ['an addition', '1', '1 2', '1 3'],
  ['one of two additions', '1', '1 2 4', '1 2 3'],
  ['a removal', '1 2', '1', '1 2 3'],
  ['another kind', '1', '1k', '1 3'],
  ['a move', '1 2', '2 1', '1 2 3'],
  ['the order of my additions', '', '1 2', '2 1'],
])('never confirms while something of mine is missing: %s', (_, base, next, stored) => {
  expect(says(base, next, stored)).toBe(false);
});
