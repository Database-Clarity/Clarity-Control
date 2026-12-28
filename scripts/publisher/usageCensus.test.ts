import { expect, it, vi } from 'vitest';
import type { AliasGroups, Aliases, GlobalRecord, Tooltip } from '../../packages/core/src/index.js';
import * as usages from '../../apps/web/src/features/globals/usages.js';
import { usageCensus } from './usageCensus.js';

const cell = (text: string) => ({
  text,
  updatedAt: '2026-01-01T00:00:00.000Z',
  updatedBy: 'alice',
});
const tip = (hash: number, text: string): Tooltip => ({
  hash,
  associated: [],
  text: { en: cell(text) },
});
const entry = (id: string, name: string, body: string) =>
  ({ id, kind: 'variables', name, definitions: { en: { body } } }) as unknown as GlobalRecord;

it('keeps the census while every input is the same, and builds it again when any one changes', () => {
  const count = usages.bundleGlobalUsages;
  const build = vi.spyOn(usages, 'bundleGlobalUsages');
  const items = { 10: { name: 'Ten' }, 11: { name: 'Eleven' } } as never;
  const state = {
    tooltips: { 10: tip(10, 'Deals #damage.'), 11: tip(11, 'Nothing.') } as Record<string, Tooltip>,
    entries: [entry('g1', 'damage', '5')],
    aliases: {} as Aliases,
    aliasGroups: undefined as AliasGroups | undefined,
    items,
  };
  const ask = () => {
    const { tooltips, aliases, aliasGroups, entries } = state;
    const data = () => ({ bundle: { tooltips, aliasGroups }, aliases, items: state.items });
    // The path and content stand for the blob ID.
    const files = Object.values(tooltips).map((t): [string, string] => [
      `tooltips/${t.hash}.json`,
      JSON.stringify(t),
    ]);
    const answer = usageCensus(data(), entries, files);
    // Always what a new count would say.
    expect(answer).toEqual(count(data(), entries));
    return build.mock.calls.length;
  };
  const first = ask();
  expect(ask()).toBe(first);
  const steps: (() => void)[] = [
    () => (state.tooltips = { ...state.tooltips, 11: tip(11, 'Also #damage.') }),
    () => (state.tooltips = { 10: state.tooltips[10]! }),
    () => (state.entries = [entry('g1', 'damage', '')]),
    () => (state.entries = [entry('g1', 'harm', '5')]),
    () => (state.entries = [...state.entries, entry('g2', 'damage', '5')]),
    () => (state.aliases = { 11: { to: 10, kind: 'frame' } }),
    () => (state.aliasGroups = { version: 1, groups: {}, rejected: {} }),
    () => (state.items = { 10: { name: 'Ten', baseHash: 11 }, 11: { name: 'Eleven' } } as never),
  ];
  let calls = first;
  for (const step of steps) {
    step();
    expect(ask()).toBe(++calls);
    expect(ask()).toBe(calls);
  }
});
