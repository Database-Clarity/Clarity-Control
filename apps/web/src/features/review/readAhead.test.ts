// @vitest-environment jsdom
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { getPushedVersion } from '../../services/history';
import { pendingCell } from '../../services/pendingCopy';
import type { EditorData } from '../../stores/data';
import { classifyRows, kindOf, useKinds } from './kinds';
import type { PendingTooltip } from './model';
import {
  loadPublished,
  publishedFor,
  publishedRows,
  resetPublished,
  usePublished,
} from './published';
import { pageRests, readAhead } from './readAhead';

vi.mock('../../services/history', () => ({ getPushedVersion: vi.fn() }));

const make = (hash: number, text: string): Tooltip => ({
  hash,
  text: { en: { text, updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'fixture' } },
  associated: [],
});
const row = (tooltip: Tooltip, more: Partial<PendingTooltip> = {}): PendingTooltip => ({
  tooltip,
  name: `Perk ${tooltip.hash}`,
  category: 'Perks',
  categoryId: 'perk',
  categoryOrder: 1,
  markerOnly: false,
  isNew: false,
  pushed: 'm',
  ...more,
});
const snapshot = (entries: PendingTooltip[]) =>
  ({
    bundle: {
      tooltips: Object.fromEntries(entries.map(({ tooltip }) => [tooltip.hash, tooltip])),
      pushed: {},
    },
    items: {},
    aliases: {},
    categories: [],
  }) as unknown as EditorData;
const word = (entry: PendingTooltip) => {
  const published = publishedFor(usePublished.getState().byHash, entry.tooltip.hash, entry.pushed);
  return kindOf(entry, published, useKinds.getState().byHash)?.kind;
};
const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// Every second row reads the same as what is published.
const many = (count: number) =>
  Array.from({ length: count }, (_, at) => row(make(100 + at, at % 2 ? 'Live' : 'Saved')));

let controller: AbortController;
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  resetPublished();
  useKinds.setState({ byHash: {} });
  controller = new AbortController();
  vi.mocked(getPushedVersion)
    .mockReset()
    .mockImplementation(async (hash) => ({ pushedHash: 'm', tooltip: make(hash, 'Live') }));
});
afterEach(async () => {
  controller.abort();
  await rest(0);
  vi.unstubAllGlobals();
});

it('leaves nothing for the page to ask for or to check', async () => {
  const entries = [...many(30), row(make(900, 'Leftover'), { markerOnly: true })];
  const data = snapshot(entries);
  readAhead(entries, data, controller.signal);
  await vi.waitFor(() => expect(word(entries[29]!)).toBeDefined());
  expect(entries.slice(0, 30).map(word)).toEqual(
    entries.slice(0, 30).map((_, at) => (at % 2 ? 'No visible change' : 'Text changed')),
  );
  // One request for each row, none for the leftover, and none when the page opens.
  expect(getPushedVersion).toHaveBeenCalledTimes(30);
  const words = useKinds.getState();
  await loadPublished(publishedRows(entries), true);
  const { byHash } = usePublished.getState();
  classifyRows(
    entries.map((entry) => ({ entry, published: publishedFor(byHash, entry.tooltip.hash, 'm') })),
    data,
  );
  await rest(150);
  expect(getPushedVersion).toHaveBeenCalledTimes(30);
  expect(useKinds.getState()).toBe(words);
});

it('stops when a person does something, and goes on when they rest', async () => {
  const entries = many(40);
  readAhead(entries, snapshot(entries), controller.signal);
  await vi.waitFor(() => expect(getPushedVersion).toHaveBeenCalled());
  window.dispatchEvent(new Event('keydown'));
  await rest(60);
  // At most the rows of the turn that was running.
  const asked = vi.mocked(getPushedVersion).mock.calls.length;
  expect(asked).toBeLessThanOrEqual(8);
  await rest(100);
  expect(getPushedVersion).toHaveBeenCalledTimes(asked);
  await vi.waitFor(() => expect(getPushedVersion).toHaveBeenCalledTimes(40), 3000);
});

it('ends with its snapshot: rows of older saved data are not asked for or checked', async () => {
  const entries = many(40);
  let answer!: () => void;
  const gate = new Promise<void>((resolve) => (answer = resolve));
  vi.mocked(getPushedVersion).mockImplementation(async (hash) => {
    await gate;
    return { pushedHash: 'm', tooltip: make(hash, 'Live') };
  });
  readAhead(entries, snapshot(entries), controller.signal);
  await vi.waitFor(() => expect(getPushedVersion).toHaveBeenCalledTimes(4));
  controller.abort();
  answer();
  await rest(400);
  // The turn's own 8 texts at most, and no word from the old data.
  expect(vi.mocked(getPushedVersion).mock.calls.length).toBeLessThanOrEqual(8);
  expect(useKinds.getState().byHash).toEqual({});
});

it('gives up after a failed request, and the page asks for those rows again', async () => {
  const entries = many(24);
  vi.mocked(getPushedVersion).mockRejectedValue(new Error('API HTTP 500: upstream'));
  readAhead(entries, snapshot(entries), controller.signal);
  await rest(300);
  expect(getPushedVersion).toHaveBeenCalledTimes(8);
  vi.mocked(getPushedVersion).mockImplementation(async (hash) => ({
    pushedHash: 'm',
    tooltip: make(hash, 'Live'),
  }));
  await loadPublished(publishedRows(entries), true);
  await vi.waitFor(() =>
    expect(
      Object.values(usePublished.getState().byHash).filter(({ status }) => status === 'ready'),
    ).toHaveLength(24),
  );
});

it('asks again for a row that was published in between', async () => {
  const [entry] = many(1);
  readAhead([entry!], snapshot([entry!]), controller.signal);
  await vi.waitFor(() => expect(word(entry!)).toBe('Text changed'));
  // Someone published another text: the row now compares with a new marker.
  vi.mocked(getPushedVersion).mockResolvedValue({ pushedHash: 'n', tooltip: make(100, 'Saved') });
  const next = row(entry!.tooltip, { pushed: 'n' });
  expect(word(next)).toBeUndefined();
  readAhead([next], snapshot([next]), new AbortController().signal);
  await vi.waitFor(() => expect(word(next)).toBe('No visible change'));
});

it('says what only the Compendium copy can tell once that is there, and changed text at once', async () => {
  const snapshotCell = { plain: 'Copy', runs: [{ text: 'Copy' }] };
  const link = { gid: '1', rowKey: 'Perk', section: 'Traits', snapshotAt: '2026-11-01T00:00:00Z' };
  const live = { ...make(100, 'Live'), compendium: { ...link, snapshot: snapshotCell } };
  const saved = { ...make(100, 'Live'), compendium: { ...link, snapshot: pendingCell('c1') } };
  vi.mocked(getPushedVersion).mockResolvedValue({ pushedHash: 'm', tooltip: live });
  const entry = row(saved);
  const text = row({ ...saved, hash: 101, text: make(101, 'Saved').text });
  const data = snapshot([entry, text]);
  readAhead([entry, text], data, controller.signal);
  await vi.waitFor(() => expect(word(text)).toBe('Text changed'));
  await rest(300);
  // The stand-in differs from the published copy, and that is not a changed link.
  expect(word(entry)).toBeUndefined();
  // The copy is filled into the same object, as `fillCopies` does.
  (saved.compendium as { snapshot: unknown }).snapshot = snapshotCell;
  classifyRows([{ entry, published: usePublished.getState().byHash[100] }], data);
  await vi.waitFor(() => expect(word(entry)).toBe('No visible change'));
});

it('begins only when the page has stayed the same for two seconds', async () => {
  vi.useFakeTimers();
  try {
    let resting = false;
    void pageRests(controller.signal).then(() => (resting = true));
    await vi.advanceTimersByTimeAsync(1500);
    document.body.append('The site is still opening');
    await vi.advanceTimersByTimeAsync(1900);
    expect(resting).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(resting).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
