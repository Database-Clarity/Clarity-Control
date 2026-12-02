import { expect, it, vi } from 'vitest';
import type { CompendiumCell, CompendiumData, Tooltip } from '@clarity/core';
import { compendiumChanges, prepareCompendiumChanges, preparedCompendiumCount } from './tracking';
import { guidedFixture } from '../../../test/guided-fixture';
const cell = { plain: 'text', runs: [{ text: 'text', color: '#6fa8dc' }] };
const data: CompendiumData = {
  fetchedAt: '2026-10-27T00:00:00Z',
  tabs: [
    {
      gid: '1',
      name: 'Weapon Perks',
      rows: [{ name: 'Test', nameNorm: 'test', rowIndex: 1, cell }],
    },
  ],
};
const tooltip = (
  hash: number,
  snapshot: CompendiumCell = cell,
  date = '2026-10-01T00:00:00Z',
): Tooltip => ({
  hash,
  text: {},
  associated: [],
  compendium: { gid: '1', rowKey: 'Test', snapshot, snapshotAt: date },
});
it('lists style/text changes and relinks distinctly, newest snapshots first, without unlinked/equal rows', () => {
  const missing = {
    ...tooltip(3),
    compendium: {
      ...tooltip(3).compendium!,
      rowKey: 'Gone',
      snapshot: { plain: 'unrelated', runs: [{ text: 'unrelated' }] },
    },
  };
  const { editor } = guidedFixture();
  editor.bundle.tooltips = {
    1: tooltip(1),
    2: tooltip(
      2,
      { plain: 'text', runs: [{ text: 'text', color: '#dd7e6b' }] },
      '2026-10-26T00:00:00Z',
    ),
    3: missing,
    4: { hash: 4, text: {}, associated: [] },
  };
  const result = compendiumChanges(editor, data);
  expect(result.map((entry) => [entry.hash, entry.resolution.status])).toEqual([
    [2, 'changed'],
    [3, 'missing'],
  ]);
});

it('prepares the same cached changes in later tasks and cancels superseded work', async () => {
  vi.useFakeTimers();
  try {
    const { editor } = guidedFixture();
    editor.bundle.tooltips = {
      1: tooltip(1),
      2: tooltip(2, { plain: 'Different', runs: [{ text: 'Different' }] }),
    };
    const ready = vi.fn();
    const failed = vi.fn();
    const cancel = prepareCompendiumChanges(editor, data, ready, failed);
    expect(preparedCompendiumCount(editor, data)).toBeUndefined();
    cancel();
    await vi.runAllTimersAsync();
    expect(ready).not.toHaveBeenCalled();
    expect(preparedCompendiumCount(editor, data)).toBeUndefined();

    prepareCompendiumChanges(editor, data, ready, failed);
    await vi.runAllTimersAsync();
    expect(ready).toHaveBeenCalledOnce();
    expect(failed).not.toHaveBeenCalled();
    expect(preparedCompendiumCount(editor, data)).toBe(1);
    expect(compendiumChanges(editor, data).map(({ hash }) => hash)).toEqual([2]);
  } finally {
    vi.useRealTimers();
  }
});
