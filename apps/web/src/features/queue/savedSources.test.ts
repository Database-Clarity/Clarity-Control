// @vitest-environment jsdom
import { useAuthStore } from '../../stores/auth';
const api = vi.hoisted(() => vi.fn());
vi.mock('../../services/apiAuth', () => ({ apiRequest: api }));
import { afterEach, expect, it, vi } from 'vitest';
import type { CompendiumData, Tooltip } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { blobSha } from '../ai/styleGuide';
import { setEditorDraftFetch } from '../../services/editorDrafts';
import {
  draftGroups,
  draftItems,
  draftUpdateItems,
  parityItems,
  savedItems,
  worklistAvailable,
} from './savedSources';
import { queueSources } from './sources';
import { startQueue } from './start';
import { useWorkQueues, resetWorkQueues } from './store';
import { useSavedWorklists } from './worklists';
const data = (): EditorData => ({
  items: {
    11: { hash: 11, name: 'Alpha', icon: '', categoryId: 'perks', inGameDescription: '' },
    12: { hash: 12, name: 'Beta', icon: '', categoryId: 'perks', inGameDescription: '' },
  },
  aliases: {},
  categories: [],
  bundle: {
    tooltips: {},
    sourceCommit: 'a',
    generatedAt: '',
    permissions: { users: {} },
    pushed: {},
  },
});
afterEach(() => {
  setEditorDraftFetch(undefined);
  resetWorkQueues();
});
const sessionToken = `${btoa(JSON.stringify({ exp: 4102444800 }))}.test`;
it('takes Drafts membership from the loader index and only saved English completes it', async () => {
  const current = data();
  setEditorDraftFetch(async () => Response.json({ schemaVersion: 1, hashes: [11, 12, 999] }));
  current.bundle.tooltips[12] = {
    hash: 12,
    text: { en: { text: 'Saved English' } },
    associated: [],
  } as unknown as Tooltip;
  const items = await draftItems(current, {});
  expect(items.map((item) => item.hash)).toEqual([11]);
  const test = queueSources.drafts.done({ data: current, user: null, decisions: {} });
  expect(test(items[0]!, {})).toBe(false);
  expect(test(items[0]!, { 11: { next: current.bundle.tooltips[12]! } } as never)).toBe(false);
  current.bundle.tooltips[11] = { ...current.bundle.tooltips[12]!, hash: 11 };
  expect(test(items[0]!, {})).toBe(true);
});
it('drops a first draft that was rejected in Review until a newer one is written', async () => {
  const current = data();
  const createdAt = '2026-12-22T10:00:00Z';
  setEditorDraftFetch(async () =>
    Response.json({ schemaVersion: 1, hashes: [11, 12], dates: { 11: createdAt } }),
  );
  const listed = async (rejected: Record<string, string>) =>
    (await draftItems(current, rejected)).map(({ hash }) => hash);
  expect(await listed({ 11: createdAt })).toEqual([12]);
  expect(await listed({ 11: '2026-12-01T10:00:00Z' })).toEqual([11, 12]);
  // Without a date in the index nothing tells which draft was rejected.
  expect(await listed({ 12: createdAt })).toEqual([11, 12]);
});
it('lists changed and unresolved links for Compendium parity until the saved link is current', async () => {
  const cell = (plain: string) => ({ plain, runs: [{ text: plain }] });
  const row = (name: string, plain: string, rowIndex: number) => ({
    name,
    nameNorm: name.toLowerCase(),
    rowIndex,
    cell: cell(plain),
  });
  const source = {
    fetchedAt: '2026-11-23T00:00:00Z',
    tabs: [
      {
        gid: '1',
        name: 'Weapon Perks',
        rows: [
          row('Alpha', 'New text', 1),
          row('Beta', 'Same', 2),
          row('Renamed', 'Moved text', 3),
        ],
      },
    ],
  } as CompendiumData;
  const linked = (hash: number, rowKey: string, plain: string): Tooltip => ({
    hash,
    text: {},
    associated: [],
    compendium: { gid: '1', rowKey, snapshot: cell(plain), snapshotAt: '2026-10-01T00:00:00Z' },
  });
  const current = data();
  for (const hash of [13, 14, 15])
    current.items[hash] = { ...current.items[11]!, hash, name: `Entry ${hash}` };
  current.bundle.tooltips = {
    11: linked(11, 'Alpha', 'Old text'),
    12: linked(12, 'Beta', 'Same'),
    13: linked(13, 'Gone', 'Nothing alike remains here'),
    // Moved with the same text: nothing to update.
    14: linked(14, 'Old name', 'Moved text'),
    // No entry any more.
    99: linked(99, 'Alpha', 'Old text'),
  };
  const items = parityItems(current, source);
  expect(items.map((item) => item.hash)).toEqual([11, 13]);
  const done = (tooltips: Record<string, Tooltip>, compendium: CompendiumData | null = source) => {
    const test = queueSources.parity.done({
      data: { ...current, bundle: { ...current.bundle, tooltips } },
      user: null,
      decisions: {},
      compendium,
    });
    return items.map((item) => test(item, {}));
  };
  expect(done(current.bundle.tooltips)).toEqual([false, false]);
  // Unknown until the sheet is loaded.
  expect(done(current.bundle.tooltips, null)).toEqual([false, false]);
  expect(
    done({
      ...current.bundle.tooltips,
      11: linked(11, 'Alpha', 'New text'),
      13: { hash: 13, text: {}, associated: [] },
    }),
  ).toEqual([true, true]);
  const queue = { origin: { path: '/', restore: {} } } as never;
  const context = { data: current, user: null, decisions: {} };
  expect(
    (await queueSources.parity.rebuild(queue, { ...context, compendium: source }, {})).length,
  ).toBe(2);
  await expect(queueSources.parity.rebuild(queue, context, {})).rejects.toThrow('not loaded');
});
it('reuses the queue, freezes membership, preserves the save baseline, and rebuilds explicitly', async () => {
  const current = data();
  sessionStorage.setItem('clarity-editor-session', sessionToken);
  useAuthStore.setState({
    user: { id: 1, login: 'one', role: 'editor' } as never,
    loading: false,
    token: sessionToken,
  });
  useSavedWorklists.setState({ scope: '1', index: {}, saving: [], failed: [] });
  const entry = { hash: 11, name: 'Alpha' };
  const items = savedItems([entry], current);
  useSavedWorklists.setState({
    lists: [{ id: 'b4d6ed22-4e98-4f25-a55f-11d529c9ae97', name: 'Weekend', items: [entry] }],
    loaded: ['list'],
  });
  useSavedWorklists.setState({ loaded: ['list'] });
  const target = startQueue({
    source: 'custom',
    scope: 'shown',
    items,
    first: items[0]!,
    origin: { path: '/drift', restore: { worklistId: 'list' } },
  });
  const queue = useWorkQueues.getState().queues[target.state.workThrough.id]!;
  const context = { data: current, user: null, decisions: {} };
  const done = queueSources.custom.done(context);
  expect(done(items[0]!, {})).toBe(false);
  current.bundle.tooltips[11] = {
    hash: 11,
    associated: [],
    text: { en: { text: 'Saved' } },
  } as unknown as Tooltip;
  expect(queueSources.custom.done({ ...context, data: { ...current } })(items[0]!, {})).toBe(true);
  useSavedWorklists.setState({
    lists: [{ id: 'list', name: 'Weekend', items: [entry, { hash: 12, name: 'Beta' }] }],
  });
  expect(queue.items).toHaveLength(1);
  api.mockResolvedValueOnce(
    Response.json({
      worklist: { id: 'b4d6ed22-4e98-4f25-a55f-11d529c9ae97', name: 'Weekend', hashes: [11, 12] },
      revision: 'a'.repeat(32),
    }),
  );
  const rebuilt = await queueSources.custom.rebuild(queue, context, {});
  expect(rebuilt).toHaveLength(2);
  expect(rebuilt[0]!.detail).toBe(items[0]!.detail);
  useSavedWorklists.setState({ lists: [] });
  await expect(queueSources.custom.rebuild(queue, context, {})).rejects.toThrow('deleted');
  expect(queue.items).toHaveLength(1);
});
it('groups the usable drafts by category when an alias cycle elsewhere breaks the finder sections', async () => {
  const current = data();
  current.items[13] = {
    hash: 13,
    name: 'Gamma',
    icon: '',
    categoryId: 'perks',
    inGameDescription: '',
  };
  current.aliases = { 12: { to: 13, kind: 'name' }, 13: { to: 12, kind: 'name' } };
  setEditorDraftFetch(async () => Response.json({ schemaVersion: 1, hashes: [11, 12, 13] }));
  const items = await draftItems(current, {});
  expect(items.map((item) => item.hash)).toEqual([11]);
  const groups = draftGroups(items, current);
  expect(groups.map((group) => [group.id, group.items.map((item) => item.hash)])).toEqual([
    ['perks', [11]],
  ]);
  // A category's Rebuild still resolves.
  const queue = { origin: { path: '/', restore: { category: 'perks' } } } as Parameters<
    typeof queueSources.drafts.rebuild
  >[0];
  const rebuilt = await queueSources.drafts.rebuild(
    queue,
    { data: current, user: null, decisions: {} },
    {},
  );
  expect(rebuilt.map((item) => item.hash)).toEqual([11]);
});

it('marks missing, archived, aliased, and cyclic entries unavailable through the real resolver', () => {
  const current = data();
  expect(worklistAvailable(11, current)).toBe(true);
  expect(worklistAvailable(999, current)).toBe(false);
  const archived = data();
  archived.bundle.tooltips[11] = {
    hash: 11,
    archive: {
      removedAt: '2026-01-01T00:00:00Z',
      lastSeen: { name: 'Alpha', categoryId: 'perks', manifestVersion: 'test' },
    },
    associated: [],
    text: {},
  } as Tooltip;
  expect(worklistAvailable(11, archived)).toBe(false);
  expect(worklistAvailable(11, { ...current, aliases: { 11: { to: 12, kind: 'name' } } })).toBe(
    false,
  );
  expect(
    worklistAvailable(11, {
      ...current,
      aliases: { 11: { to: 12, kind: 'name' }, 12: { to: 11, kind: 'name' } },
    }),
  ).toBe(false);
});

it('keeps cyclic orphan rows and live rows usable without false completion when stamps cannot resolve (F4)', () => {
  const current = data();
  delete current.items[11];
  current.aliases = { 11: { to: 13, kind: 'name' }, 13: { to: 11, kind: 'name' } };
  current.bundle.tooltips[11] = {
    hash: 11,
    text: { en: { text: 'Saved orphan', updatedAt: '2026-11-15T00:00:00Z', updatedBy: 'fixture' } },
    associated: [],
  } as Tooltip;
  current.bundle.tooltips[12] = {
    hash: 12,
    text: { en: { text: 'Live text', updatedAt: '2026-11-15T00:00:00Z', updatedBy: 'fixture' } },
    associated: [],
  } as Tooltip;
  const items = savedItems(
    [
      { hash: 11, name: 'Unavailable' },
      { hash: 12, name: 'Live' },
    ],
    current,
  );
  expect(items.map((item) => item.hash)).toEqual([11, 12]);
  expect(worklistAvailable(11, current)).toBe(false);
  expect(worklistAvailable(12, current)).toBe(true);
  const done = queueSources.custom.done({ data: current, user: null, decisions: {} });
  expect(done(items[0]!, {})).toBe(false);
  expect(done(items[1]!, {})).toBe(false);
  const resolved = { ...current, aliases: {} };
  expect(
    queueSources.custom.done({ data: resolved, user: null, decisions: {} })(items[1]!, {}),
  ).toBe(false);
});

it('lists draft updates while the saved English is their text and until they are rejected', async () => {
  const current = data();
  const saved = (hash: number, text: string) =>
    ({ hash, text: { en: { text } }, associated: [] }) as unknown as Tooltip;
  current.bundle.tooltips[11] = saved(11, 'Deals 10 damage…');
  current.bundle.tooltips[12] = saved(12, 'Reworded since');
  const createdAt = '2026-12-22T10:00:00Z';
  // `printf 'Deals 10 damage…' | git hash-object --stdin`
  const basedOnSha = 'ed29f24025beb095af429b61114635812e7f9132';
  setEditorDraftFetch(async () =>
    Response.json({
      schemaVersion: 1,
      hashes: [],
      updates: [11, 12, 999].map((hash) => ({ hash, basedOnSha, createdAt })),
    }),
  );
  expect(await draftItems(current, {})).toEqual([]);
  const items = await draftUpdateItems(current, {});
  expect(items.map((item) => item.hash)).toEqual([11]);
  expect(await draftUpdateItems(current, { 11: createdAt })).toEqual([]);
  // A newer draft than the rejected one is listed.
  expect(await draftUpdateItems(current, { 11: '2026-12-01T10:00:00Z' })).toHaveLength(1);
  const origin = { path: '/', restore: { category: 'other', updates: true } };
  const context = { data: current, user: null, decisions: {} };
  expect(queueSources.drafts.done(context, origin)(items[0]!, {})).toBe(false);
  expect(
    queueSources.drafts.done({ ...context, rejectedDrafts: { 11: createdAt } }, origin)(
      items[0]!,
      {},
    ),
  ).toBe(true);
  current.bundle.tooltips[11] = saved(11, 'Deals 20 damage…');
  expect(queueSources.drafts.done(context, origin)(items[0]!, {})).toBe(true);
});
it('hashes a draft update again only when its text or its draft changed, and never lists a stale one', async () => {
  const createdAt = '2026-12-22T10:00:00Z';
  const saved = (hash: number, text: string) =>
    ({ hash, text: { en: { text } }, associated: [] }) as unknown as Tooltip;
  /** The data after a save, by anybody: new objects for the bundle and what was saved. */
  const withTexts = (from: EditorData, texts: Record<number, string>): EditorData => ({
    ...from,
    bundle: {
      ...from.bundle,
      tooltips: {
        ...from.bundle.tooltips,
        ...Object.fromEntries(
          Object.entries(texts).map(([hash, text]) => [hash, saved(Number(hash), text)]),
        ),
      },
    },
  });
  const drafts = async (texts: Record<number, string>, at = createdAt) => {
    const updates = await Promise.all(
      Object.entries(texts).map(async ([hash, text]) => ({
        hash: Number(hash),
        basedOnSha: await blobSha(new TextEncoder().encode(text)),
        createdAt: at,
      })),
    );
    setEditorDraftFetch(async () => Response.json({ schemaVersion: 1, hashes: [], updates }));
  };
  const first = withTexts(data(), { 11: 'Alpha text', 12: 'Beta text' });
  await drafts({ 11: 'Alpha text', 12: 'Beta text' });
  const hashing = vi.spyOn(crypto.subtle, 'digest');
  const list = async (from: EditorData, rejected: Record<string, string> = {}) => {
    hashing.mockClear();
    const hashes = (await draftUpdateItems(from, rejected)).map((item) => item.hash);
    return [hashes, hashing.mock.calls.length];
  };
  try {
    expect(await list(first)).toEqual([[11, 12], 2]);
    expect(await list(first)).toEqual([[11, 12], 0]);
    // The same texts in new data (a refresh, or a save of something else).
    expect(await list(withTexts(first, { 11: 'Alpha text' }))).toEqual([[11, 12], 0]);
    // A save changes one text: only that one is hashed, and its draft no longer fits.
    const reworded = withTexts(first, { 11: 'Alpha text, reworded' });
    expect(await list(reworded)).toEqual([[12], 1]);
    expect(await list(reworded)).toEqual([[12], 0]);
    // Saved back to the old text: the draft fits again.
    expect(await list(withTexts(reworded, { 11: 'Alpha text' }))).toEqual([[11, 12], 1]);
    // Rejections belong to an account: they hide a draft and need no hashing either way.
    expect(await list(first, { 12: createdAt })).toEqual([[11], 0]);
    expect(await list(first)).toEqual([[11, 12], 0]);
    // New stored drafts: one written for another text, one for the text as it is.
    await drafts({ 11: 'Another text', 12: 'Beta text' }, '2026-12-24T10:00:00Z');
    expect(await list(first)).toEqual([[12], 1]);
    // The earlier rejection was of the older draft.
    expect(await list(first, { 12: createdAt })).toEqual([[12], 0]);
    // Two readings at once, with different data, each get their own answer.
    await drafts({ 11: 'Alpha text' });
    const both = await Promise.all([draftUpdateItems(first, {}), draftUpdateItems(reworded, {})]);
    expect(both.map((items) => items.map((item) => item.hash))).toEqual([[11], []]);
    expect((await list(first))[0]).toEqual([11]);
    expect((await list(reworded))[0]).toEqual([]);
  } finally {
    hashing.mockRestore();
  }
});
