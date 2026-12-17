import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { reconcileDrafts } from '../features/conflicts/rebase';
import { browserIO, clearMoved, collectSnapshot } from '../features/migrate/storage';
import { createDraftStore } from '../stores/drafts';
import { createIndexedDbStorage, draftsSchema, userDraftKey } from './draftStorage';
import { reconcileSaved } from './save/drafts';

// A later version keeps drafts of globals in the tooltip buckets, under `g_<id>`. Whatever this
// version does with the bucket, they stay exactly as they were stored.
const tooltip = (hash: number, text: string): Tooltip => ({
  hash,
  text: { en: { text, updatedAt: '2026-12-01T00:00:00Z', updatedBy: 'alice' } },
  associated: [],
});
const draft = (hash: number, text = 'Draft') => ({
  base: tooltip(hash, 'Saved'),
  next: tooltip(hash, text),
});
const later = { shape: 'unknown here', next: { hash: 'x' }, list: [1, null, { b: 2, a: 1 }] };
const global = { g_damage0001: later };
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
/** The stored bucket: the global's draft byte for byte, and which tooltips have one. */
async function expectStored(key: string, hashes: string[]) {
  const { g_damage0001: kept, ...tooltips } = await bucket(key);
  expect(JSON.stringify(kept)).toBe(JSON.stringify(later));
  expect(Object.keys(tooltips)).toEqual(hashes);
}
const tab = (origin: string) => createDraftStore(createIndexedDbStorage(undefined, origin));

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem() {} });
});

it('loads, edits, saves, and discards tooltip drafts beside a global’s draft', async () => {
  await bucket(account, { 10: draft(10), 11: draft(11), ...global });
  const store = tab('a');
  const state = store.getState;
  await state().activate(7);
  expect(state().error).toBeNull();
  expect(Object.keys(state().drafts)).toEqual(['10', '11']);

  state().edit(draft(10).base, 'en', 'Edited', 'alice');
  await state().flush();
  await expectStored(account, ['10', '11']);

  // A finished save of 10, as acceptSaved stores it.
  const saved = reconcileSaved(
    state().drafts,
    { 10: state().drafts[10]! },
    () => state().drafts[10]!.next,
  );
  store.setState({ drafts: saved });
  state().retry();
  await state().flush();
  await expectStored(account, ['11']);

  state().discard(11);
  await state().flush();
  await expectStored(account, []);
  expect(state().error).toBeNull();
});

it('keeps a global’s draft when signed-out drafts are adopted', async () => {
  await bucket('tooltips', { 10: draft(10), ...global });
  await bucket(account, { 11: draft(11), ...global });
  const state = tab('a').getState;
  await state().activate(7);
  expect(state().unowned).toBe(1);
  expect(await state().adopt()).toEqual({ adopted: 1, left: 0 });
  await expectStored(account, ['10', '11']);
  await expectStored('tooltips', []);
});

it('keeps a global’s draft that another tab stored, after Reload and after Keep mine', async () => {
  for (const answer of ['reload', 'mine'] as const) {
    await bucket(account, { 10: draft(10) });
    const state = tab(answer).getState;
    await state().activate(7);
    await bucket(account, { 10: draft(10), 11: draft(11), ...global });
    state().edit(draft(10).base, 'en', `Edited ${answer}`, 'alice');
    await state().flush();
    expect(state().error).toContain('NOT safely stored');
    await (answer === 'mine' ? state().keepMine() : state().reloadFromStorage(reconcileDrafts));
    expect(state().error).toBeNull();
    await expectStored(account, answer === 'mine' ? ['10'] : ['10', '11']);
    expect(Object.keys(state().drafts)).not.toContain('g_damage0001');
  }
});

it('still refuses a bucket with any other key that does not match', async () => {
  for (const wrong of [{ 12: draft(10) }, { gx: draft(10) }, { G_a: later }]) {
    await bucket(account, { 10: draft(10), ...global, ...wrong });
    const state = tab('a').getState;
    await state().activate(7);
    expect(state()).toMatchObject({ hydrated: false, error: expect.stringContaining('recover') });
  }
});

it('names a global’s draft as left behind when the drafts move to the new address', async () => {
  vi.stubGlobal('localStorage', { length: 0, key: () => null, getItem: () => null });
  await bucket(account, { 10: draft(10), ...global });
  const io = browserIO();
  const { snapshot, unreadable } = await collectSnapshot(io);
  expect(snapshot.buckets).toEqual({ [account]: { 10: draft(10) } });
  expect(unreadable).toEqual([{ bucket: account, key: 'g_damage0001' }]);
  expect(await clearMoved(snapshot, { [account]: ['10'] }, io)).toBe(1);
  await expectStored(account, []);
  // The other side can already hold one, and still receives drafts.
  expect(await io.open(account).read()).toEqual({});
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
  expect(state()).toMatchObject({ error: null, external: true });

  // This tab has not seen it, so its next write is a conflict and replaces nothing.
  state().edit(draft(10).base, 'en', 'Mine once more', 'alice');
  await state().flush();
  expect(state()).toMatchObject({ error: expect.stringContaining('Another tab'), external: true });
  expect(await bucket(account)).toEqual(newer);
});

it('reports a conflict when the stored drafts are gone or are not JSON', async () => {
  for (const stored of [undefined, { 10: draft(10), g_a: new Date() }, { g_a: 1n }]) {
    await bucket(account, { 10: draft(10) });
    const state = tab('a').getState;
    await state().activate(7);
    await bucket(account, stored ?? null);
    state().edit(draft(10).base, 'en', 'Mine', 'alice');
    await state().flush();
    expect(state().error).toContain('Another tab changed local drafts');
  }
});

it('reads only plain objects as drafts', () => {
  for (const value of [new Date(), new Map(), new Set(), [], 'x'])
    expect(draftsSchema.safeParse(value).success).toBe(false);
  expect(draftsSchema.parse(global)).toEqual({});
});
