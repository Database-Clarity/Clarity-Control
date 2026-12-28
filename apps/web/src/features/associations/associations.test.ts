import { describe, expect, it } from 'vitest';
import type { Association } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { navigationGroups, prepareNavigationGroups } from '../navigation/catalog';
import { associationTargetItems, associationStep, placeAssociation } from './associations';

const item = (hash: number, name: string) => ({
  hash,
  name,
  categoryId: 'verbs',
  icon: '',
  inGameDescription: '',
});
const data: EditorData = {
  categories: [],
  items: {
    2: item(2, 'Reserved'),
    10: item(10, 'Self'),
    20: item(20, 'Scorch'),
    21: { ...item(21, 'Enhanced Scorch'), baseHash: 20 },
    30: item(30, 'Blind'),
    40: item(40, 'Gone'),
    41: item(41, 'Moved inactive'),
    42: item(42, 'Restored active'),
    99: item(99, 'Alias scorch'),
  },
  aliases: {
    99: { to: 20, kind: 'sandbox' },
    100: { to: 99, kind: 'frame' },
    101: { to: 200, kind: 'sandbox' },
  },
  bundle: {
    sourceCommit: 'test',
    generatedAt: '2026-10-27T00:00:00Z',
    tooltips: {
      40: {
        hash: 40,
        text: {},
        associated: [],
        archive: {
          removedAt: '2026-10-01T00:00:00.000Z',
          lastSeen: { name: 'Gone', categoryId: 'weapon-frame', manifestVersion: 'v1' },
        },
      },
      50: { hash: 50, text: {}, associated: [] },
    },
    inactiveMoves: {
      41: { by: 1, at: '2026-10-01T00:00:00.000Z' },
      42: { by: 1, at: '2026-10-01T00:00:00.000Z', inactive: false },
    },
    pushed: {},
    permissions: { users: {} },
  },
};

describe('association picker', () => {
  it('keeps textless, stored-only, and unaliased enhanced targets, excluding invalid targets', () => {
    const targets = associationTargetItems(data);
    expect(associationTargetItems(data)).toBe(targets);
    expect(targets.map(({ hash }) => hash)).toEqual([10, 20, 21, 30, 42, 50]);
    expect(targets.at(-1)?.name).toBe('Tooltip 50');
  });

  it('keeps the same targets and categories when sharing the prepared header catalogue', () => {
    const unprepared = { ...data };
    const prepared = { ...data };
    prepareNavigationGroups(prepared);
    const browse = (source: EditorData) =>
      navigationGroups(source, '', [], false, false, associationTargetItems(source));
    expect(browse(prepared)).toEqual(browse(unprepared));
  });

  it('finds canonical targets by alias names and hashes through Finder search', () => {
    const find = (query: string) =>
      navigationGroups(data, query, [], false, false, associationTargetItems(data)).flatMap(
        (group) => group.sections.flatMap(({ items }) => items.map(({ hash }) => hash)),
      );
    expect(find('ALIAS')).toEqual([20]);
    expect(find(' 100 ')).toEqual([20]);
    expect(find('blind')).toEqual([30]);
    expect(find('50')).toEqual([50]);
    expect(find('Gone')).toEqual([]);
    expect(find('41')).toEqual([]);
    expect(find('42')).toEqual([42]);
  });
});

describe('stored order', () => {
  /** 'a' and so on as hashes; an upper-case letter builds on, a lower-case one is a reference. */
  const list = (text: string): Association[] =>
    [...text].map((letter) => ({
      hash: letter.toLowerCase().charCodeAt(0),
      kind: letter === letter.toLowerCase() ? 'related' : 'key-context',
    }));
  const text = (entries: readonly Association[]) =>
    entries
      .map(({ hash, kind }) =>
        kind === 'related' ? String.fromCharCode(hash) : String.fromCharCode(hash).toUpperCase(),
      )
      .join('');
  const hash = (letter: string) => letter.charCodeAt(0);

  it.each([
    // Inside a group: only that group's places change hands.
    ['aBcDe', 'e', 'related', 0, 'eBaDc'],
    ['aBcDe', 'd', 'key-context', 0, 'aDcBe'],
    ['aBcDe', 'c', 'related', 1, 'aBcDe'],
    // To the other group: between its new neighbours, as near to the old place as they allow.
    ['aBcDe', 'c', 'key-context', 1, 'aBCDe'],
    ['aBcDe', 'c', 'key-context', 0, 'aCBDe'],
    ['aBcDe', 'c', 'key-context', 2, 'aBDCe'],
    ['aBcDe', 'b', 'related', 3, 'acDeb'],
    ['abc', 'b', 'key-context', 0, 'aBc'],
    ['aB', 'a', 'key-context', 9, 'BA'],
    ['aB', 'z', 'related', 0, 'aB'],
  ] as const)('%s: %s to %s %i is %s', (before, moved, kind, index, after) => {
    const entries = list(before);
    expect(text(placeAssociation(entries, hash(moved), { kind, index }))).toBe(after);
    expect(text(entries)).toBe(before);
  });

  it('steps through the shown list, over the border between the groups', () => {
    const entries = list('aBcD');
    expect(associationStep(entries, hash('b'), -1)).toBeUndefined();
    expect(associationStep(entries, hash('b'), 1)).toEqual({ kind: 'key-context', index: 1 });
    expect(associationStep(entries, hash('d'), 1)).toEqual({ kind: 'related', index: 0 });
    expect(associationStep(entries, hash('a'), -1)).toEqual({ kind: 'key-context', index: 2 });
    expect(associationStep(entries, hash('c'), 1)).toBeUndefined();
  });
});
