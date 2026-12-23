import { beforeEach, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { getHistory, getVersion, type HistoryCommit } from '../../services/history';
import type { PublishOp } from '../../services/publisher/opStore';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import { clearSavedOverlay, rememberSaved } from '../../stores/savedOverlay';
import {
  followRefusals,
  newerSavesText,
  newestSave,
  showChanged,
  useNewerSaves,
} from './newerSave';

vi.mock('../../services/history', () => ({ getHistory: vi.fn(), getVersion: vi.fn() }));

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const make = (hash: number, text: string, minute = 0): Tooltip => ({
  hash,
  associated: [],
  text: { en: { text, updatedAt: at(minute), updatedBy: 'fixture' } },
});
const commit = (id: string, minute: number): HistoryCommit => ({
  commit: id.repeat(40),
  author: 'second',
  date: at(minute),
  message: 'Save',
});
const shown = (hash: number) => useDataStore.getState().data!.bundle.tooltips[hash];
const put = (...tooltips: Tooltip[]) =>
  useDataStore.setState({
    status: 'ready',
    data: {
      bundle: {
        generatedAt: at(1),
        tooltips: Object.fromEntries(tooltips.map((tooltip) => [tooltip.hash, tooltip])),
      },
    } as never,
  });
const names = () => [...useNewerSaves.getState().names.values()];
const signal = () => new AbortController().signal;
/** What the server holds: the newest commit of each tooltip, and its text then. */
const server = (saved: Record<number, { commit: HistoryCommit; tooltip: Tooltip | null }>) => {
  vi.mocked(getHistory).mockImplementation(async (hash) => ({
    page: 1,
    commits: saved[hash] ? [saved[hash].commit] : [],
  }));
  vi.mocked(getVersion).mockImplementation(async (hash, id) => {
    const { tooltip } = saved[hash]!;
    if (!tooltip) throw new Error('API HTTP 404: {"error":"Tooltip did not exist at that commit"}');
    return { commit: id, tooltip };
  });
};
const op = (patch: Partial<PublishOp>): PublishOp =>
  ({
    opId: crypto.randomUUID(),
    userId: '1',
    createdAt: 0,
    updatedAt: 0,
    hashes: [10],
    expected: {},
    previous: {},
    status: 'stale',
    whole: true,
    ...(patch as object),
  }) as PublishOp;

beforeEach(() => {
  vi.resetAllMocks();
  clearSavedOverlay();
  useNewerSaves.getState().clear();
  useAuthStore.setState({ user: { id: 1, login: 'fixture', role: 'maintainer' } });
  put(make(10, 'Old'), make(20, 'Other'));
});

it('replaces an older text, and only that one', async () => {
  const other = shown(20);
  const newer = make(10, 'New', 5);
  server({ 10: { commit: commit('c', 5), tooltip: newer } });
  expect(await newestSave(10, 'Ten', signal())).toEqual(commit('c', 5));
  expect(shown(10)).toEqual(newer);
  expect(shown(20)).toBe(other);
  expect(names()).toEqual(['Ten']);
});

it('says nothing and changes nothing where the text is the same or the save is old', async () => {
  const before = useDataStore.getState().data;
  server({ 10: { commit: commit('c', 5), tooltip: make(10, 'Old') } });
  expect(await newestSave(10, 'Ten', signal())).toEqual(commit('c', 5));
  expect(getVersion).toHaveBeenCalledTimes(1);
  // The list was built an hour or more after that save: it holds it.
  server({ 10: { commit: commit('d', -61), tooltip: make(10, 'Old') } });
  expect(await newestSave(10, 'Ten', signal())).toEqual(commit('d', -61));
  server({});
  expect(await newestSave(10, 'Ten', signal())).toBeNull();
  expect(getVersion).toHaveBeenCalledTimes(1);
  expect(useDataStore.getState().data).toBe(before);
  expect(names()).toEqual([]);
});

it('never puts an older text over a save of this tab', async () => {
  const mine = make(10, 'Mine', 6);
  rememberSaved([mine], [], Date.now(), undefined, 'f'.repeat(40));
  put(mine);
  server({ 10: { commit: commit('c', 5), tooltip: make(10, 'Theirs before', 5) } });
  // The history does not list this tab's save yet: no name stands beside the text.
  expect(await newestSave(10, 'Ten', signal())).toBeNull();
  await showChanged([{ hash: 10, name: 'Ten' }]);
  expect(shown(10)).toBe(mine);

  expect(names()).toEqual([]);
});

it("follows a newer save where the remembered commit is another tooltip's", async () => {
  // A Retry that wrote nothing, or a 409, answers with the newest commit of the repository.
  const mine = make(10, 'Mine', 2);
  rememberSaved([mine], [], Date.now(), undefined, 'f'.repeat(40));
  put(mine);
  server({ 10: { commit: commit('c', 2), tooltip: structuredClone(mine) } });
  expect(await newestSave(10, 'Ten', signal())).toEqual(commit('c', 2));
  expect(names()).toEqual([]);
  const newer = make(10, 'Newer', 5);
  server({ 10: { commit: commit('d', 5), tooltip: newer } });
  await showChanged([{ hash: 10, name: 'Ten' }]);
  expect(shown(10)).toEqual(newer);
  expect(names()).toEqual(['Ten']);
});

it("keeps this tab's removal of the newest translation while the history does not list it", async () => {
  const mine = make(10, 'Old');
  rememberSaved([mine], [], Date.now(), undefined, 'f'.repeat(40));
  put(mine);
  const before = make(10, 'Old');
  before.text.de = { text: 'Alt', updatedAt: at(5), updatedBy: 'b' };
  server({ 10: { commit: commit('c', 5), tooltip: before } });
  expect(await newestSave(10, 'Ten', signal())).toBeNull();
  expect(shown(10)).toBe(mine);
});

it("keeps this tab's save of the associations while the history does not list it", async () => {
  const mine = { ...make(10, 'Old'), associated: [{ hash: 20, kind: 'related' as const }] };
  rememberSaved([mine], [], Date.now(), undefined, 'f'.repeat(40));
  put(mine);
  server({ 10: { commit: commit('c', 5), tooltip: make(10, 'Old') } });
  expect(await newestSave(10, 'Ten', signal())).toBeNull();
  expect(shown(10)).toBe(mine);
});

it('follows a newer save of anything else once this tab knows when it saved', async () => {
  const mine = make(10, 'Mine', 2);
  mine.text.de = { text: 'Alt', updatedAt: at(2), updatedBy: 'b' };
  const changed = (change: (tooltip: Tooltip) => void) => {
    const next = structuredClone(mine);
    change(next);
    return next;
  };
  for (const theirs of [
    changed((next) => (next.text.de!.text = 'Neu')),
    changed((next) => (next.associated = [{ hash: 20, kind: 'related' }])),
    changed((next) => (next.custom = { categoryId: 'c', name: 'Renamed' })),
    null,
  ]) {
    // A save at minute 6 that wrote nothing, so its commit is another tooltip's.
    const shownNow = structuredClone(mine);
    rememberSaved([shownNow], [], Date.parse(at(6)), Date.parse(at(6)), 'f'.repeat(40));
    put(shownNow);
    // A version from before it may only mean that the history does not list this save yet.
    server({ 10: { commit: commit('c', 5), tooltip: theirs } });
    expect(await newestSave(10, 'Ten', signal())).toBeNull();
    expect(shown(10)).toBe(shownNow);
    server({ 10: { commit: commit('d', 7), tooltip: theirs } });
    await showChanged([{ hash: 10, name: 'Ten' }]);
    expect(shown(10)).toEqual(theirs ?? undefined);
  }
});

it.each([
  ['the history', getHistory],
  ['the text', getVersion],
])('leaves a text alone that arrived while %s was being read', async (_, read) => {
  const landed = make(10, 'Landed meanwhile', 6);
  const run = [
    () => newestSave(10, 'Ten', signal()),
    () => showChanged([{ hash: 10, name: 'Ten' }]),
  ];
  for (const ask of run) {
    put(make(10, 'Old'));
    server({ 10: { commit: commit('c', 5), tooltip: make(10, 'Theirs before', 5) } });
    const answer = vi.mocked(read).getMockImplementation() as (...args: unknown[]) => unknown;
    vi.mocked(read).mockImplementation((async (...args: unknown[]) => {
      put(landed);
      return answer(...args);
    }) as never);
    expect((await ask()) ?? null).toBeNull();
    expect(shown(10)).toBe(landed);
  }
  expect(names()).toEqual([]);
});

it('shows a removal, but keeps the text when the answer is any other error', async () => {
  server({ 10: { commit: commit('c', 5), tooltip: null } });
  await showChanged([{ hash: 10, name: 'Ten' }]);
  expect(shown(10)).toBeUndefined();
  vi.mocked(getVersion).mockRejectedValue(
    new Error('API HTTP 404: {"error":"Endpoint not found"}'),
  );
  vi.mocked(getHistory).mockResolvedValue({ page: 1, commits: [commit('c', 5)] });
  await expect(showChanged([{ hash: 20, name: 'Twenty' }])).rejects.toThrow('Endpoint not found');
  expect(shown(20)).toBeDefined();
});

it('drops an answer that arrives after another account signed in', async () => {
  server({ 10: { commit: commit('c', 5), tooltip: make(10, 'New', 5) } });
  const reading = showChanged([{ hash: 10, name: 'Ten' }]);
  useAuthStore.setState({ user: { id: 2, login: 'other', role: 'editor' } });
  await reading;
  expect(shown(10)!.text.en!.text).toBe('Old');
});

it('reads the changed rows of a refused publish once, and again after a failed read', async () => {
  server({ 10: { commit: commit('c', 5), tooltip: make(10, 'New', 5) } });
  const refused = op({
    hashes: [10, 20],
    held: [
      { hash: 10, name: 'Ten', reason: 'Saved text changed after review.' },
      { hash: 20, name: 'Twenty', reason: 'Depends on Ten.' },
    ],
  });
  vi.mocked(getHistory).mockRejectedValueOnce(new Error('offline'));
  followRefusals([refused]);
  await vi.waitFor(() => expect(getHistory).toHaveBeenCalledTimes(1));
  await new Promise((resolve) => setTimeout(resolve));
  followRefusals([refused]);
  await vi.waitFor(() => expect(shown(10)!.text.en!.text).toBe('New'));
  followRefusals([refused]);
  expect(vi.mocked(getHistory).mock.calls.map(([hash]) => hash)).toEqual([10, 10]);
});

it('names up to three tooltips and counts more', () => {
  expect(newerSavesText(['Frenzy'])).toBe(
    'Frenzy changed after this list loaded. Review the new text before you publish it.',
  );
  expect(newerSavesText(['A', 'B', 'C'])).toBe(
    'A, B, and C changed after this list loaded. Review the new texts before you publish them.',
  );
  expect(newerSavesText(['A', 'B', 'C', 'D'])).toMatch(/^4 tooltips changed/);
});
