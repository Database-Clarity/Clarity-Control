import { expect, it } from 'vitest';
import { stableStringify } from '@clarity/core';
import { sameContent } from './sameContent';

/** The same numbers in every run. */
function random(seed: number) {
  return (below: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return (seed >> 8) % below;
  };
}
const names = ['a', 'b', 'constructor', '__proto__', 'toString', '0'];

it('gives the answer of comparing the stable texts', () => {
  const roll = random(7);
  const value = (depth: number): unknown => {
    const kind = roll(depth > 3 ? 5 : 8);
    if (kind < 5) return [null, 'text', roll(3), roll(2) === 1, ''][kind];
    if (kind === 5) return Array.from({ length: roll(3) }, () => value(depth + 1));
    const fields = Array.from({ length: roll(4) }, () => [
      names[roll(names.length)]!,
      roll(5) ? value(depth + 1) : undefined,
    ]);
    return Object.fromEntries(fields);
  };
  /** A copy with its fields in the opposite order, and sometimes one thing changed. */
  const vary = (from: unknown): unknown => {
    if (!roll(25)) return value(3);
    if (Array.isArray(from)) return from.map(vary);
    if (typeof from !== 'object' || !from) return from;
    return Object.fromEntries(
      Object.entries(from)
        .reverse()
        .map(([key, field]) => [key, vary(field)]),
    );
  };
  const seen = { same: 0, different: 0 };
  for (let round = 0; round < 5000; round++) {
    const a = value(0);
    const b = roll(4) ? vary(a) : value(0);
    const same = stableStringify(a) === stableStringify(b);
    expect([sameContent(a, b), sameContent(b, a)], JSON.stringify([a, b])).toEqual([same, same]);
    seen[same ? 'same' : 'different']++;
  }
  expect(Math.min(seen.same, seen.different)).toBeGreaterThan(1000);
});

it('never takes something that is no JSON for something else', () => {
  const days = [new Date(1), new Date(2)];
  expect(sameContent({ at: days[0] }, { at: days[1] })).toBe(false);
  expect(sameContent({ at: days[0] }, { at: {} })).toBe(false);
  expect(sameContent([], {})).toBe(false);
  expect(sameContent(undefined, {})).toBe(false);
});
