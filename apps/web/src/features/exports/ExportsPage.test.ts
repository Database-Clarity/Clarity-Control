import { expect, it } from 'vitest';
import { partnerLogins } from './ExportsPage';

it('reads names, @names, and profile links, each once', () => {
  expect(
    partnerLogins('dim-dev, @other https://github.com/Third/,github.com/dim-dev\nOTHER'),
  ).toEqual(['dim-dev', 'OTHER', 'Third']);
  expect(partnerLogins(' ')).toEqual([]);
});

it.each([
  'someone@example.com',
  'https://github.com/',
  'https://github.com/DestinyItemManager/DIM',
  'https://example.com/name',
  '-name',
  'name_1',
  'a'.repeat(40),
])('refuses %s, which cannot be a GitHub username', (text) => {
  expect(partnerLogins(`good, ${text}`)).toBeNull();
});
