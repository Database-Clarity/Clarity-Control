import { expect, it } from 'vitest';
import { rawDiff, rawTokens } from './rawDiff';

it('keeps a whole tag as one token', () => {
  expect(rawTokens('<stasis/>Slow ${4.5} #name x')).toEqual([
    '<stasis/>',
    'Slow',
    ' ',
    '${4.5}',
    ' ',
    '#name',
    ' ',
    'x',
  ]);
});

it('marks whole tags and numbers aligned source lines', () => {
  const diff = rawDiff('Apply <stasis/>Slow\nSame', 'Apply <stasis Slow />\nSame');
  const after = diff.after[0].parts.filter((part) => part.kind).map((part) => part.text);
  const before = diff.before[0].parts.filter((part) => part.kind).map((part) => part.text);
  expect(before).toEqual(['<stasis/>Slow']);
  expect(after).toEqual(['<stasis Slow />']);
  expect(diff.rows).toEqual([
    [0, 0],
    [1, 1],
  ]);
  expect(diff.after.map((line) => line.number)).toEqual([1, 2]);
});

it('marks a removed line break on the line it joins, and one-sided texts have one side', () => {
  const joined = rawDiff('One\nTwo', 'One Two');
  expect(joined.before[0].breakKind).toBe('delete');
  expect(rawDiff('', 'New\nText').before).toEqual([]);
  expect(rawDiff('', 'New\nText').rows).toEqual([
    [null, 0],
    [null, 1],
  ]);
});
