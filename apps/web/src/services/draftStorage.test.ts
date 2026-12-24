import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, expect, it, vi } from 'vitest';
import type { CompendiumCell, Tooltip } from '@clarity/core';
import { browserIO, clearMoved, collectSnapshot } from '../features/migrate/storage';
import { createDraftStore } from '../stores/drafts';
import {
  createIndexedDbStorage,
  draftsSchema,
  sameDraftContent,
  userDraftKey,
  type Drafts,
} from './draftStorage';
import { pendingCell } from './pendingCopy';

// Drafts of globals sit in the tooltip buckets, under `g_<id>`.
const tooltip = (hash: number, text: string): Tooltip => ({
  hash,
  text: { en: { text, updatedAt: '2026-12-01T00:00:00Z', updatedBy: 'alice' } },
  associated: [],
});
const draft = (hash: number, text = 'Draft') => ({
  base: tooltip(hash, 'Saved'),
  next: tooltip(hash, text),
});
const account = userDraftKey('7');

/** Reads a bucket, after storing `value` in it; `null` deletes it. */
function bucket(key: string, value?: object | null): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('clarity-editor-v2', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('drafts');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const transaction = open.result.transaction('drafts', 'readwrite');
      const store = transaction.objectStore('drafts');
      if (value) store.put(value, key);
      if (value === null) store.delete(key);
      const read = store.get(key);
      transaction.oncomplete = () => {
        open.result.close();
        resolve(read.result);
      };
    };
  });
}
const tab = (origin: string) => createDraftStore(createIndexedDbStorage(undefined, origin));

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem() {} });
});

const globalId = 'g_damage0001';
const variable = (text: string): Tooltip => ({
  ...tooltip(2, text),
  custom: { name: 'damage', categoryId: 'globals' },
});
const global = { [globalId]: { base: variable('Saved'), next: variable('Draft') } };

it('keeps a global’s draft over a reload, and its discard too', async () => {
  const first = tab('a').getState;
  await first().activate(7);
  first().editAt(globalId, variable('Saved'), 'en', 'Edited', 'alice');
  first().edit(draft(10).base, 'en', 'Edited', 'alice');
  await first().flush();

  const second = tab('b').getState;
  await second().activate(7);
  expect(second().error).toBeNull();
  expect(second().drafts[globalId]?.next.text.en?.text).toBe('Edited');

  second().discard(globalId);
  second().edit(draft(10).base, 'en', 'Edited again', 'alice');
  await second().flush();
  const third = tab('c').getState;
  await third().activate(7);
  expect(Object.keys(third().drafts)).toEqual(['10']);
  expect(Object.keys(await bucket(account))).toEqual(['10']);
});

it('adopts a global’s signed-out draft like a tooltip’s', async () => {
  await bucket('tooltips', { 10: draft(10), ...global });
  await bucket(account, { 11: draft(11) });
  const state = tab('a').getState;
  await state().activate(7);
  expect(state().unowned).toBe(2);
  expect(await state().adopt()).toEqual({ adopted: 2, left: 0 });
  expect(Object.keys(await bucket(account))).toEqual(['10', '11', globalId]);
});

it('keeps a global’s draft another tab stored, next to an edit made here', async () => {
  await bucket(account, { 10: draft(10) });
  const state = tab('a').getState;
  await state().activate(7);
  await bucket(account, { 10: draft(10), ...global });
  state().edit(draft(10).base, 'en', 'Edited', 'alice');
  await state().flush();
  expect(state()).toMatchObject({ error: null, external: false });
  expect(Object.keys(state().drafts)).toEqual(['10', globalId]);
  expect(Object.keys(await bucket(account))).toEqual(['10', globalId]);
});

it('still refuses a bucket with any other key that does not match', async () => {
  for (const wrong of [{ 12: draft(10) }, { gx: draft(10) }, { g_damage0002: draft(10) }]) {
    await bucket(account, { 10: draft(10), ...global, ...wrong });
    const state = tab('a').getState;
    await state().activate(7);
    expect(state()).toMatchObject({ hydrated: false, error: expect.stringContaining('recover') });
  }
});

it('moves a global’s draft to the new address with the others', async () => {
  vi.stubGlobal('localStorage', { length: 0, key: () => null, getItem: () => null });
  const stored = { 10: draft(10), ...global };
  await bucket(account, stored);
  const io = browserIO();
  const { snapshot, unreadable } = await collectSnapshot(io);
  expect(snapshot.buckets).toEqual({ [account]: stored });
  expect(unreadable).toEqual([]);
  expect(await clearMoved(snapshot, { [account]: ['10', globalId] }, io)).toBe(2);
  expect(await bucket(account)).toEqual({});
});

/** One message from another tab, delivered now; the tab then looks at what is stored. */
function messages() {
  const open = new Set<{ onmessage?: (event: { data: unknown }) => void }>();
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      onmessage?: (event: { data: unknown }) => void;
      constructor() {
        open.add(this);
      }
      postMessage() {}
      close() {
        open.delete(this);
      }
    },
  );
  return () =>
    open.forEach((channel) => channel.onmessage?.({ data: { key: account, origin: 'x' } }));
}
const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
};

it('judges a message that arrives during its own write by what is stored', async () => {
  const message = messages();
  await bucket(account, { 10: draft(10) });
  const state = tab('a').getState;
  await state().activate(7);

  // About something this tab already has, before, during, and after the write.
  state().edit(draft(10).base, 'en', 'Mine', 'alice');
  message();
  await state().flush();
  message();
  await settle();
  expect(state()).toMatchObject({ error: null, external: false });

  // About a newer change, stored right behind this tab's write, while that write still runs.
  const newer = { 10: draft(10, 'Theirs') };
  let theirs: Promise<unknown> | undefined;
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (
    this: IDBObjectStore,
    ...args
  ) {
    const request = this.put(...args);
    theirs = bucket(account, newer);
    message();
    return request;
  });
  state().edit(draft(10).base, 'en', 'Mine again', 'alice');
  await state().flush();
  await theirs;
  await settle();
  put.mockRestore();
  await state().flush();
  expect(state()).toMatchObject({ error: null, external: false, drafts: newer });

  // A change this tab has not heard of: its next write is a conflict and replaces nothing.
  const unheard = { 10: draft(10, 'Theirs again') };
  await bucket(account, unheard);
  state().edit(draft(10).base, 'en', 'Mine once more', 'alice');
  await state().flush();
  expect(state()).toMatchObject({ error: expect.stringContaining('Another tab'), external: true });
  expect(await bucket(account)).toEqual(unheard);
});

it('replaces nothing when the stored drafts are gone or cannot be read', async () => {
  for (const stored of [undefined, { 10: draft(10), g_a: new Date() }, { g_a: 1n }]) {
    await bucket(account, { 10: draft(10) });
    const state = tab('a').getState;
    await state().activate(7);
    await bucket(account, stored ?? null);
    state().edit(draft(10).base, 'en', 'Mine', 'alice');
    await state().flush();
    // Gone: another tab discarded the draft that was edited here. Unreadable: no retry can help.
    if (!stored) expect(state()).toMatchObject({ external: true, clashes: ['10'] });
    else {
      expect(state()).toMatchObject({ external: false, canRetry: false });
      expect(state().error).toContain('Copy the text you changed here');
      await state().keepMine();
    }
    expect(await bucket(account)).toEqual(stored);
    expect(state().drafts[10]!.next.text.en!.text).toBe('Mine');
  }
});

it('reads only plain objects as drafts', () => {
  for (const value of [new Date(), new Map(), new Set(), [], 'x'])
    expect(draftsSchema.safeParse(value).success).toBe(false);
  expect(draftsSchema.parse(global)).toEqual(global);
});

it('writes drafts without turning any into text, and still sees every change of another tab', async () => {
  const drafts = Object.fromEntries(
    Array.from({ length: 50 }, (_, at) => [at + 10, draft(at + 10)]),
  );
  await bucket(account, drafts);
  const mine = createIndexedDbStorage(account, 'a');
  await mine.read();
  const texts = vi.spyOn(JSON, 'stringify');
  await mine.write({ ...drafts, 10: draft(10, 'Edited') });
  await mine.write({ ...drafts, 10: draft(10, 'Edited again') });
  expect(texts).not.toHaveBeenCalled();
  texts.mockRestore();

  // One word, one field, one draft more, one less: none is ever written over.
  const last = { ...drafts, 10: draft(10, 'Edited again') };
  const fewer = Object.fromEntries(Object.entries(last).slice(1));
  for (const theirs of [
    { ...last, 59: draft(59, 'draft') },
    { ...last, 59: { ...draft(59), changedAt: '2026-12-01T00:00:00Z' } },
    { ...last, 60: draft(60) },
    fewer,
    {},
  ]) {
    await bucket(account, theirs);
    await expect(mine.write({ ...last, 11: draft(11, 'Mine') })).rejects.toThrow('Another tab');
    expect(await bucket(account)).toEqual(theirs);
  }
});

it('takes a draft whose link was filled in after a write for its own', async () => {
  const link = (snapshot: CompendiumCell) => ({
    gid: '1',
    rowKey: 'Row',
    snapshot,
    snapshotAt: '2026-10-01T00:00:00Z',
  });
  const pending: Drafts[string] = {
    base: { ...tooltip(10, 'Saved'), compendium: link(pendingCell('0'.repeat(32))) },
    next: { ...tooltip(10, 'Draft'), compendium: link({ plain: 'Restored', runs: [] }) },
  };
  const mine = createIndexedDbStorage(account, 'a');
  await mine.read();
  await mine.write({ 10: pending });
  // As fillDraftCopies does when the saved tooltip has no link any more.
  pending.base.compendium = undefined;
  pending.next.compendium = undefined;
  await mine.write({ 10: pending });
  expect(await mine.read()).toEqual({ 10: draft(10) });
});

it('tries a write again when another tab changed only the time of a draft', async () => {
  const stored = (changedAt: string) => ({ 10: { ...draft(10), changedAt } });
  await bucket(account, stored('2026-12-01T00:00:00Z'));
  const state = tab('a').getState;
  await state().activate(7);
  await bucket(account, stored('2026-12-02T00:00:00Z'));
  state().edit(draft(11).base, 'en', 'Mine', 'alice');
  await state().flush();
  expect(state()).toMatchObject({ error: null, external: false });
  expect(await bucket(account)).toMatchObject({
    10: { changedAt: '2026-12-02T00:00:00Z' },
    11: { next: { text: { en: { text: 'Mine' } } } },
  });
});

it('takes drafts that mark different translations as correct for different ones', () => {
  const marked = (of: string): Drafts[string] => ({
    ...draft(10),
    translationRevisions: { de: { of } } as unknown as Drafts[string]['translationRevisions'],
  });
  expect(sameDraftContent(marked('a'), marked('a'))).toBe(true);
  expect(sameDraftContent(marked('a'), marked('b'))).toBe(false);
  expect(sameDraftContent(marked('a'), draft(10))).toBe(false);
});
