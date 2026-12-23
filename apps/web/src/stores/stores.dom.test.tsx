// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSyncedSettings, type Tooltip } from '@clarity/core';
import { createDraftStore, useDraftStore } from './drafts';
import { createIndexedDbStorage, type Drafts, draftsSchema, draftStorage, type DraftStorage } from '../services/draftStorage';
import { reconcileDrafts } from '../features/conflicts/rebase';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useConflictStore, useOpenConflicts, usePausedForOtherTab } from './conflicts';
import { appliedUiScale, applyDeviceSettings, createSettingsStore, deviceKey, editorFontSizes, layoutKey, normalizeEditorFontSize, type SettingsStorage } from './settings';
import { fakeServer, memoryStorage } from './settings.testSupport';

describe("drafts", () => {
describe("drafts", () => {
  it.each(['addition', 'deletion', 'same-tooltip'] as const)(
    'review probe: failed account recovery preserves concurrent %s through real IndexedDB CAS',
    async (mode) => {
      const accountId = `review-recovery-${mode}`;
      const rawA = createIndexedDbStorage('tooltips', `review-tab-a-${mode}`);
      const accountA = rawA.forUser!(accountId);
      let fail = false;
      const a = createDraftStore({
        ...rawA,
        forUser: (id) =>
          id === accountId
            ? {
                ...accountA,
                write: async (drafts) => {
                  if (fail) throw new Error('Quota review probe');
                  await accountA.write(drafts);
                },
              }
            : rawA.forUser!(id),
      });
      await a.getState().activate(accountId);
      a.getState().edit(base, 'en', 'stored before switch', 'seed');
      await a.getState().flush();
      const b = createDraftStore(createIndexedDbStorage('tooltips', `review-tab-b-${mode}`));
      await b.getState().activate(accountId);
      fail = true;
      a.getState().edit({ ...base, hash: 20 }, 'en', 'unsaved local edit', 'alice');
      await a.getState().flush();
      expect(a.getState().error).toContain('Quota');
      await a.getState().activate(`review-other-${mode}`);
      if (mode !== 'deletion')
        b.getState().edit(
          { ...base, hash: mode === 'addition' ? 30 : 20 },
          'en',
          'other tab edit',
          'bob',
        );
      else b.getState().discard(10);
      await b.getState().flush();
      expect(b.getState().error).toBeNull();
      await a.getState().activate(accountId);
      expect(a.getState().drafts[20]?.next.text.en?.text).toContain('unsaved local edit');
      fail = false;
      expect(a.getState().external).toBe(mode === 'same-tooltip');
      if (mode === 'same-tooltip') await a.getState().reloadFromStorage(reconcileDrafts);
      a.getState().retry();
      await a.getState().flush();
      expect(a.getState().error).toBeNull();
      const disk = await createIndexedDbStorage().forUser!(accountId).read();
      if (mode === 'addition') expect(disk[30]?.next.text.en?.text).toBe('other tab edit');
      else if (mode === 'deletion') expect(disk[10]).toBeUndefined();
      else {
        expect(disk[20]?.next.text.en?.text).toContain('unsaved local edit');
        expect(disk[20]?.next.text.en?.text).toContain('other tab edit');
      }
    },
  );

  it('recovers against an earlier successful queued write before a later write failed', async () => {
    const raw = createIndexedDbStorage('tooltips', 'queued-recovery-a');
    const account = raw.forUser!('queued-recovery');
    const a = createDraftStore({
      ...raw,
      forUser: (id) =>
        id === 'queued-recovery'
          ? {
              ...account,
              write: async (drafts) => {
                if (drafts[20]) throw new Error('Quota');
                await account.write(drafts);
              },
            }
          : raw.forUser!(id),
    });
    await a.getState().activate('queued-recovery');
    a.getState().edit(base, 'en', 'stored by first queued write', 'alice');
    a.getState().edit({ ...base, hash: 20 }, 'en', 'unsaved second write', 'alice');
    await a.getState().flush();
    await a.getState().activate('elsewhere');
    const b = createDraftStore(createIndexedDbStorage('tooltips', 'queued-recovery-b'));
    await b.getState().activate('queued-recovery');
    b.getState().discard(10);
    await b.getState().flush();
    await a.getState().activate('queued-recovery');
    expect(a.getState().drafts[10]).toBeUndefined();
    expect(a.getState().drafts[20]?.next.text.en?.text).toBe('unsaved second write');
  });

  const base: Tooltip = {
    hash: 10,
    text: { en: { text: 'Original', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'owner' } },
    associated: [],
  };
  function memory(): DraftStorage {
    let value: Drafts = {};
    return {
      async read() {
        return structuredClone(value);
      },
      async write(drafts) {
        value = structuredClone(drafts);
      },
    };
  }

  describe('local drafts', () => {
    it('persists association-only drafts, preserves the base and retains them when text is undone', async () => {
      const storage = memory();
      const store = createDraftStore(storage);
      expect(() => store.getState().updateDraft(base, (next) => next)).toThrow('recovery');
      await store.getState().hydrate();
      store.getState().updateDraft(base, (next) => ({ ...next, associated: [{ hash: 30, kind: 'related' as const }, { hash: 20, kind: 'related' as const }] }));
      store.getState().edit(base, 'en', 'Changed', 'alice');
      store.getState().edit(base, 'en', 'Original', 'alice');
      await store.getState().flush();
      const recovered = createDraftStore(storage);
      await recovered.getState().hydrate();
      expect(recovered.getState().drafts[10]).toEqual({
        base,
        next: { ...base, associated: [{ hash: 30, kind: 'related' as const }, { hash: 20, kind: 'related' as const }] },
        changedAt: expect.any(String),
      });
      store
        .getState()
        .updateDraft({ ...base, associated: [{ hash: 99, kind: 'related' as const }] }, (next) => ({ ...next, associated: [] }));
      expect(store.getState().drafts).toEqual({});
      expect(() => store.getState().updateDraft(base, (next) => ({ ...next, hash: 11 }))).toThrow(
        'hash',
      );
      await store.getState().flush();
    });
    it('recovers drafts from IndexedDB after recreating the store and supports discard', async () => {
      const first = createDraftStore(draftStorage);
      await first.getState().hydrate();
      first.getState().edit(base, 'en', 'Local edit', 'alice');
      await first.getState().flush();
      const second = createDraftStore(draftStorage);
      await second.getState().hydrate();
      expect(second.getState().drafts[10]).toMatchObject({
        base,
        next: { text: { en: { text: 'Local edit' } } },
      });
      second.getState().discard(10);
      await second.getState().flush();
      const third = createDraftStore(draftStorage);
      await third.getState().hydrate();
      expect(third.getState().drafts).toEqual({});
    });
    it('keeps the original base when server data changes and serializes rapid writes', async () => {
      const storage = memory();
      const store = createDraftStore(storage);
      await store.getState().hydrate();
      store.getState().edit(base, 'en', 'one', 'alice');
      store.getState().edit({ ...base, associated: [{ hash: 30, kind: 'related' as const }] }, 'en', 'two', 'alice');
      await store.getState().flush();
      const saved = await storage.read();
      expect(saved[10].base).toEqual(base);
      expect(saved[10].next.text.en?.text).toBe('two');
      expect(store.getState().pending).toBe(0);
    });
    it('blocks editing before recovery and never overwrites unread drafts after a read failure', async () => {
      const write = vi.fn();
      const store = createDraftStore({ read: () => Promise.reject(new Error('blocked')), write });
      expect(() => store.getState().edit(base, 'en', 'oops', '')).toThrow('recovery');
      await store.getState().hydrate();
      expect(store.getState().hydrated).toBe(false);
      expect(store.getState().error).toContain('blocked');
      expect(write).not.toHaveBeenCalled();
    });
    it('retains memory and visibly reports write failure, then retries', async () => {
      const write = vi.fn().mockRejectedValueOnce(new Error('quota')).mockResolvedValue(undefined);
      const store = createDraftStore({ read: async () => ({}), write });
      await store.getState().hydrate();
      store.getState().edit(base, 'en', 'Do not lose this', '');
      await store.getState().flush();
      expect(store.getState().error).toContain('quota');
      expect(store.getState().drafts[10].next.text.en?.text).toBe('Do not lose this');
      store.getState().retry();
      await store.getState().flush();
      expect(store.getState().error).toBeNull();
    });
    it('restores base metadata when reverting a language while retaining other language edits', async () => {
      const store = createDraftStore(memory());
      await store.getState().hydrate();
      store.getState().edit(base, 'en', 'Changed', 'alice');
      store.getState().edit(base, 'de', 'Deutsch', 'alice');
      store.getState().edit(base, 'en', 'Original', 'alice');
      expect(store.getState().drafts[10].next.text.en).toEqual(base.text.en);
      store.getState().edit(base, 'de', '', 'alice');
      expect(store.getState().drafts).toEqual({});
      await store.getState().flush();
    });
    it('rejects corrupt/mismatched stored drafts with the core schema', () => {
      expect(draftsSchema.safeParse({ 11: { base, next: base } }).success).toBe(false);
      expect(
        draftsSchema.safeParse({ 10: { base, next: { ...base, text: { xx: {} } } } }).success,
      ).toBe(false);
    });
    it('refuses to overwrite drafts changed by another tab', async () => {
      const first = createIndexedDbStorage();
      const second = createIndexedDbStorage();
      await first.read();
      await second.read();
      await first.write({ 10: { base, next: base } });
      await expect(second.write({})).rejects.toThrow('Another tab');
      expect(await first.read()).toEqual({ 10: { base, next: base } });
      await first.write({});
    });
  });

  /** In-memory buckets mirroring IndexedDB: the storage is the unowned bucket, forUser gives accounts. */
  function buckets() {
    const values = new Map<string, Drafts>();
    const make = (key: string): DraftStorage => ({
      async read() {
        return structuredClone(values.get(key) ?? {});
      },
      async write(drafts) {
        values.set(key, structuredClone(drafts));
      },
      ...(key === 'unowned' ? { forUser: (id: string) => make(`user:${id}`) } : {}),
    });
    return { storage: make('unowned'), values };
  }
  const other: Tooltip = {
    hash: 20,
    text: { en: { text: 'Other', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'owner' } },
    associated: [],
  };

  describe('drafts belong to one account', () => {
    it.each(['discard', 'change'] as const)(
      'keeps identical unowned drafts when another tab does %s before adoption',
      async (action) => {
        sessionStorage.clear();
        const storage = createIndexedDbStorage();
        const identical = { 10: { base, next: { ...base, associated: [{ hash: 3, kind: 'related' as const }] } } };
        await storage.read();
        await storage.write(identical);
        const account = storage.forUser!('adoption-two-tabs');
        await account.read();
        await account.write(identical);
        const first = createDraftStore(storage);
        const second = createDraftStore(createIndexedDbStorage());
        await first.getState().activate('adoption-two-tabs');
        await second.getState().activate('adoption-two-tabs');
        if (action === 'discard') second.getState().discard(10);
        else second.getState().updateDraft(base, (next) => ({ ...next, associated: [{ hash: 4, kind: 'related' as const }] }));
        await second.getState().flush();

        expect(await first.getState().adopt()).toEqual({ adopted: 0, left: 1 });
        expect(first.getState()).toMatchObject({ error: null, external: false });
        expect(first.getState().unowned).toBe(1);
        expect(sessionStorage.getItem('clarity-drafts-keep-separate:adoption-two-tabs')).toBeNull();
        expect(await storage.read()).toEqual(identical);
        const disk = await account.read();
        expect(disk).toEqual(
          action === 'discard'
            ? {}
            : { 10: { base, next: { ...base, associated: [{ hash: 4, kind: 'related' as const }] }, changedAt: expect.any(String) } },
        );
        await account.write({});
        await storage.write({});
        sessionStorage.clear();
      },
    );

    it('hides, keeps and restores drafts per account without ever mixing them', async () => {
      const { storage, values } = buckets();
      const store = createDraftStore(storage);
      await store.getState().activate(1);
      store.getState().edit(base, 'en', 'alice draft', 'alice');
      await store.getState().flush();

      await store.getState().activate(2);
      expect(store.getState().drafts).toEqual({});
      store.getState().edit(other, 'en', 'bob draft', 'bob');
      await store.getState().flush();
      expect(Object.keys(store.getState().drafts)).toEqual(['20']);

      await store.getState().activate(null);
      expect(store.getState().drafts).toEqual({});
      expect(store.getState().unowned).toBe(0);

      await store.getState().activate(1);
      expect(store.getState().drafts[10].next.text.en?.text).toBe('alice draft');
      expect(store.getState().drafts[20]).toBeUndefined();
      expect(Object.keys(values.get('user:2') ?? {})).toEqual(['20']);
      expect(Object.keys(values.get('user:1') ?? {})).toEqual(['10']);
    });

    it('writes an in-flight edit to the account that made it, even after a switch', async () => {
      const { storage, values } = buckets();
      const slow = storage.forUser!('1');
      const write = slow.write.bind(slow);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const store = createDraftStore({
        ...storage,
        forUser: (id) =>
          id === '1'
            ? { ...slow, write: async (drafts) => (await gate, write(drafts)) }
            : storage.forUser!(id),
      });
      await store.getState().activate(1);
      store.getState().edit(base, 'en', 'late write', 'alice');
      const switched = store.getState().activate(2);
      release();
      await switched;
      await store.getState().flush();
      expect(store.getState().drafts).toEqual({});
      expect(Object.keys(values.get('user:1') ?? {})).toEqual(['10']);
      expect(values.get('user:2')).toBeUndefined();
    });

    it('never attributes unowned or legacy drafts silently, and adoption keeps every draft', async () => {
      const { storage, values } = buckets();
      values.set('unowned', {
        10: { base, next: { ...base, text: { en: { ...base.text.en!, text: 'legacy' } } } },
      });
      const store = createDraftStore(storage);
      await store.getState().activate(null);
      expect(Object.keys(store.getState().drafts)).toEqual(['10']); // still the signed-out view

      await store.getState().activate(7);
      expect(store.getState().drafts).toEqual({});
      expect(store.getState().unowned).toBe(1);
      expect(values.get('user:7')).toBeUndefined();

      const result = await store.getState().adopt();
      expect(result).toEqual({ adopted: 1, left: 0 });
      expect(store.getState().unowned).toBe(0);
      expect(store.getState().drafts[10].next.text.en?.text).toBe('legacy');
      expect(values.get('user:7')?.[10]).toBeDefined();
      expect(values.get('unowned')).toEqual({});
      sessionStorage.clear();
    });

    it('keeps conflicting drafts in both places instead of overwriting the account draft', async () => {
      const { storage, values } = buckets();
      values.set('unowned', {
        10: { base, next: { ...base, text: { en: { ...base.text.en!, text: 'signed out' } } } },
        20: { base: other, next: { ...other, text: { en: { ...other.text.en!, text: 'also' } } } },
      });
      values.set('user:7', {
        10: { base, next: { ...base, text: { en: { ...base.text.en!, text: 'mine' } } } },
      });
      const store = createDraftStore(storage);
      await store.getState().activate(7);
      expect(store.getState().unowned).toBe(2);
      expect(await store.getState().adopt()).toEqual({ adopted: 1, left: 1 });
      expect(store.getState().drafts[10].next.text.en?.text).toBe('mine');
      expect(store.getState().drafts[20].next.text.en?.text).toBe('also');
      expect(Object.keys(values.get('unowned') ?? {})).toEqual(['10']);
      sessionStorage.clear();
    });

    it('keeps unowned drafts untouched when the account copy cannot be stored', async () => {
      const { storage, values } = buckets();
      values.set('unowned', { 10: { base, next: { ...base, associated: [{ hash: 3, kind: 'related' as const }] } } });
      const account = storage.forUser!('7');
      const store = createDraftStore({
        ...storage,
        forUser: () => ({ ...account, write: () => Promise.reject(new Error('quota')) }),
      });
      await store.getState().activate(7);
      await store.getState().adopt();
      expect(store.getState().error).toContain('NOT safely stored');
      expect(values.get('unowned')?.[10]).toBeDefined();
      sessionStorage.clear();
    });

    it('can keep unowned drafts separate and does not ask again this session', async () => {
      const { storage, values } = buckets();
      values.set('unowned', { 10: { base, next: { ...base, associated: [{ hash: 3, kind: 'related' as const }] } } });
      const store = createDraftStore(storage);
      await store.getState().activate(7);
      expect(store.getState().unowned).toBe(1);
      store.getState().keepSeparate();
      expect(store.getState().unowned).toBe(0);
      await store.getState().activate(null);
      await store.getState().activate(7);
      expect(store.getState().unowned).toBe(0);
      expect(store.getState().drafts).toEqual({});
      expect(values.get('unowned')?.[10]).toBeDefined();
      sessionStorage.clear();
    });

    it('isolates accounts in IndexedDB and leaves the legacy key as the unowned bucket', async () => {
      const storage = createIndexedDbStorage();
      await storage.read();
      await storage.write({ 10: { base, next: { ...base, associated: [{ hash: 1, kind: 'related' as const }] } } });
      const alice = storage.forUser!('1');
      await alice.read();
      await alice.write({ 20: { base: other, next: { ...other, associated: [{ hash: 2, kind: 'related' as const }] } } });
      const fresh = createIndexedDbStorage();
      expect(Object.keys(await fresh.read())).toEqual(['10']);
      expect(Object.keys(await fresh.forUser!('1').read())).toEqual(['20']);
      expect(await fresh.forUser!('2').read()).toEqual({});
      await fresh.forUser!('1').write({});
      await fresh.write({});
    });

    it('refuses to adopt while draft storage is failing, so no only-copy is deleted', async () => {
      const { storage, values } = buckets();
      values.set('unowned', { 10: { base, next: { ...base, associated: [{ hash: 3, kind: 'related' as const }] } } });
      const account = storage.forUser!('7');
      const store = createDraftStore({
        ...storage,
        forUser: () => ({ ...account, write: () => Promise.reject(new Error('quota')) }),
      });
      await store.getState().activate(7);
      store.getState().updateDraft(base, (next) => ({ ...next, associated: [{ hash: 3, kind: 'related' as const }] }));
      await store.getState().flush();
      expect(store.getState().error).toContain('NOT safely stored');
      await expect(store.getState().adopt()).rejects.toThrow('Fix draft storage');
      expect(values.get('unowned')?.[10]).toBeDefined();
      sessionStorage.clear();
    });

    it('refuses to adopt when an account write queued before the click fails meanwhile', async () => {
      const { storage, values } = buckets();
      values.set('unowned', { 10: { base, next: { ...base, associated: [{ hash: 3, kind: 'related' as const }] } } });
      const account = storage.forUser!('7');
      let fail!: () => void;
      const gate = new Promise<void>((_, reject) => (fail = () => reject(new Error('quota'))));
      const store = createDraftStore({
        ...storage,
        forUser: () => ({ ...account, write: () => gate }),
      });
      await store.getState().activate(7);
      // Identical to the unowned draft, so adopting would delete the only on-disk copy.
      store.getState().updateDraft(base, (next) => ({ ...next, associated: [{ hash: 3, kind: 'related' as const }] }));
      const adopting = expect(store.getState().adopt()).rejects.toThrow('Fix draft storage');
      fail();
      await adopting;
      expect(values.get('unowned')?.[10]).toBeDefined();
      sessionStorage.clear();
    });

    it('keeps a failed write of the previous account separate from the next account', async () => {
      const { storage } = buckets();
      const alice = storage.forUser!('1');
      let fail!: () => void;
      const gate = new Promise<void>((_, reject) => (fail = () => reject(new Error('disk full'))));
      const store = createDraftStore({
        ...storage,
        forUser: (id) => (id === '1' ? { ...alice, write: () => gate } : storage.forUser!(id)),
      });
      await store.getState().activate(1);
      store.getState().edit(base, 'en', 'unsaved', 'alice');
      const switched = store.getState().activate(2);
      fail();
      await switched;
      await store.getState().flush();
      expect(store.getState().previousAccountError).toContain('disk full');
      expect(store.getState().previousAccountError).toContain('(1)');
      // The new account is healthy: its saves are not blocked and its load did not clear the notice.
      expect(store.getState().error).toBeNull();
      expect(store.getState().hydrated).toBe(true);
      store.getState().edit(other, 'en', 'bob draft', 'bob');
      await store.getState().flush();
      expect(store.getState().error).toBeNull();
      expect(store.getState().previousAccountError).toContain('disk full');
      store.getState().dismissPreviousAccountError();
      expect(store.getState().previousAccountError).toBeNull();
    });

    it('restores the latest failed snapshot on return, and clears recovery after retry', async () => {
      const { storage } = buckets();
      let fail = true;
      const account = storage.forUser!('1');
      const store = createDraftStore({
        ...storage,
        forUser: (id) =>
          id === '1'
            ? {
                ...account,
                write: async (drafts) => {
                  if (fail) throw new Error('quota');
                  await account.write(drafts);
                },
              }
            : storage.forUser!(id),
      });
      await store.getState().activate(1);
      store.getState().edit(base, 'en', 'first', 'alice');
      store.getState().edit(base, 'en', 'latest', 'alice');
      await store.getState().flush();
      await store.getState().activate(2);
      expect(store.getState().drafts).toEqual({});
      expect(store.getState().previousAccountError).toContain('quota');
      await store.getState().activate(1);
      expect(store.getState().drafts[10]?.next.text.en?.text).toBe('latest');
      expect(store.getState().error).toContain('quota');
      fail = false;
      store.getState().retry();
      await store.getState().flush();
      expect(store.getState().error).toBeNull();
      await store.getState().activate(2);
      // A later storage snapshot must be authoritative once recovery has been stored.
      await account.write({});
      await store.getState().activate(1);
      expect(store.getState().drafts).toEqual({});
    });
  });
});


describe("drafts.external", () => {
  const entry = (text: string) => ({
    text,
    updatedAt: '2026-10-01T00:00:00Z',
    updatedBy: 'owner',
  });
  const base: Tooltip = {
    hash: 10,
    text: { en: entry('one\ntwo\nthree\nfour\nfive') },
    associated: [],
  };

  /** A bucket two stores (two tabs) share, with the compare-and-set the IndexedDB storage has. */
  function sharedBucket() {
    let value: Drafts = {};
    const listeners = new Set<{ tab: number; run: () => void }>();
    const tab = (id: number): DraftStorage => {
      let expected = JSON.stringify({});
      return {
        async read() {
          expected = JSON.stringify(value);
          return structuredClone(value);
        },
        async write(drafts) {
          if (JSON.stringify(value) !== expected)
            throw new Error('Another tab changed local drafts. Keep this tab open.');
          value = structuredClone(drafts);
          expected = JSON.stringify(value);
          for (const other of listeners) if (other.tab !== id) other.run();
        },
        subscribe(run) {
          const entry = { tab: id, run };
          listeners.add(entry);
          return () => void listeners.delete(entry);
        },
      };
    };
    return { tab, current: () => value };
  }

  async function twoTabs() {
    const bucket = sharedBucket();
    const a = createDraftStore(bucket.tab(1));
    const b = createDraftStore(bucket.tab(2));
    await a.getState().hydrate();
    await b.getState().hydrate();
    return { bucket, a, b };
  }

  describe('drafts changed in another tab', () => {
    it('brings the edit to the other tab, which asks nothing', async () => {
      const { a, b } = await twoTabs();
      a.getState().edit(base, 'en', 'A edit', 'alice');
      await a.getState().flush();
      await b.getState().flush();
      expect(a.getState().external).toBe(false);
      expect(b.getState().external).toBe(false);
      expect(b.getState().drafts).toEqual(a.getState().drafts);
    });

    it('Reload merges the other tab with this tab, keeping both edits', async () => {
      const { bucket, a, b } = await twoTabs();
      // Both tabs start from the same stored draft.
      a.getState().edit(base, 'en', 'ONE\ntwo\nthree\nfour\nfive', 'alice');
      await a.getState().flush();
      await b.getState().reloadFromStorage(reconcileDrafts);
      expect(b.getState().external).toBe(false);
      // A edits the last line; B (unaware) edits the first line.
      a.getState().edit(base, 'en', 'ONE\ntwo\nthree\nfour\nFIVE', 'alice');
      b.getState().edit(base, 'en', 'First\ntwo\nthree\nfour\nfive', 'bob');
      await a.getState().flush();
      await b.getState().flush();
      expect(b.getState().error).toMatch(/Another tab changed/);
      await b.getState().reloadFromStorage(reconcileDrafts);
      expect(b.getState().error).toBeNull();
      expect(b.getState().drafts[10]!.next.text.en!.text).toBe('First\ntwo\nthree\nfour\nFIVE');
      expect(bucket.current()[10]!.next.text.en!.text).toBe('First\ntwo\nthree\nfour\nFIVE');
    });

    it('Keep mine overwrites what the other tab stored', async () => {
      const { bucket, a, b } = await twoTabs();
      a.getState().edit(base, 'en', 'from A', 'alice');
      await a.getState().flush();
      b.getState().edit(base, 'en', 'from B', 'bob');
      await b.getState().keepMine();
      expect(b.getState().external).toBe(false);
      expect(b.getState().error).toBeNull();
      expect(bucket.current()[10]!.next.text.en!.text).toBe('from B');
    });

    it('never writes while the answer is pending: the other tab text survives until chosen', async () => {
      const { bucket, a, b } = await twoTabs();
      a.getState().edit(base, 'en', 'from A', 'alice');
      b.getState().edit(base, 'en', 'from B', 'bob');
      await a.getState().flush();
      await b.getState().flush();
      expect(b.getState().external).toBe(true);
      expect(bucket.current()[10]!.next.text.en!.text).toBe('from A');
    });
  });
});


describe("drafts.review-regression", () => {
  it('review regression: preserves unowned copy when an identical account edit fails during adoption read', async () => {
    sessionStorage.clear();
    const base: Tooltip = {
      hash: 10,
      associated: [],
      text: { en: { text: 'Original', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'owner' } },
    };
    let unowned: Drafts = { 10: { base, next: { ...base, associated: [{ hash: 3, kind: 'related' as const }] } } };
    let release!: (drafts: Drafts) => void;
    let started!: () => void;
    const reading = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<Drafts>((resolve) => {
      release = resolve;
    });
    let delayRead = false;
    const account: DraftStorage = {
      read: async () => ({}),
      write: async () => {
        throw new Error('quota');
      },
    };
    const storage: DraftStorage = {
      read: async () => {
        if (delayRead) {
          started();
          return gate;
        }
        return structuredClone(unowned);
      },
      write: async (drafts) => {
        unowned = structuredClone(drafts);
      },
      forUser: () => account,
    };
    const store = createDraftStore(storage);
    await store.getState().activate(7);
    delayRead = true;
    const adopting = store.getState().adopt();
    await reading;
    store.getState().updateDraft(base, (next) => ({ ...next, associated: [{ hash: 3, kind: 'related' as const }] }));
    await store.getState().flush();
    expect(store.getState().error).toContain('quota');
    release(structuredClone(unowned));
    await adopting;
    // The account's identical copy only exists in memory; deleting this loses the only durable copy.
    expect(unowned[10]).toBeDefined();
  });

  it.each([false, true])(
    'waits for an identical edit queued during the read (failure: %s)',
    async (fail) => {
      sessionStorage.clear();
      const base: Tooltip = { hash: 10, associated: [], text: {} };
      let unowned: Drafts = { 10: { base, next: { ...base, associated: [{ hash: 3, kind: 'related' as const }] } } };
      let saved: Drafts = {};
      let releaseRead!: (drafts: Drafts) => void;
      let readStarted!: () => void;
      const reading = new Promise<void>((resolve) => {
        readStarted = resolve;
      });
      const readGate = new Promise<Drafts>((resolve) => {
        releaseRead = resolve;
      });
      let releaseWrite!: () => void;
      let writeStarted!: () => void;
      const writing = new Promise<void>((resolve) => {
        writeStarted = resolve;
      });
      const writeGate = new Promise<void>((resolve) => {
        releaseWrite = resolve;
      });
      let delayRead = false;
      const store = createDraftStore({
        read: async () => {
          if (delayRead) {
            readStarted();
            return readGate;
          }
          return structuredClone(unowned);
        },
        write: async (drafts) => {
          // Cleanup must never run ahead of the account write's acknowledgment.
          expect(saved[10]).toMatchObject(unowned[10]);
          unowned = structuredClone(drafts);
        },
        forUser: () => ({
          read: async () => ({}),
          write: async (drafts) => {
            writeStarted();
            await writeGate;
            if (fail) throw new Error('quota');
            saved = structuredClone(drafts);
          },
        }),
      });
      await store.getState().activate(7);
      delayRead = true;
      const adopting = store.getState().adopt();
      await reading;
      store.getState().updateDraft(base, (next) => ({ ...next, associated: [{ hash: 3, kind: 'related' as const }] }));
      await writing;
      releaseRead(structuredClone(unowned));
      // Drain microtasks while the account write is still blocked.
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(unowned[10]).toBeDefined();
      releaseWrite();
      await adopting;
      expect(Boolean(unowned[10])).toBe(fail);
      expect(Boolean(saved[10])).toBe(!fail);
    },
  );

  it.each([false, true])(
    'does not update a new account after delayed cleanup (failure: %s)',
    async (fail) => {
      sessionStorage.clear();
      const base: Tooltip = { hash: 10, associated: [], text: {} };
      let unowned: Drafts = { 10: { base, next: { ...base, associated: [{ hash: 3, kind: 'related' as const }] } } };
      const accounts = new Map<string, Drafts>();
      let release!: () => void;
      let started!: () => void;
      const writing = new Promise<void>((resolve) => {
        started = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const store = createDraftStore({
        read: async () => structuredClone(unowned),
        write: async (drafts) => {
          started();
          await gate;
          if (fail) throw new Error('cleanup failed');
          unowned = structuredClone(drafts);
        },
        forUser: (id) => ({
          read: async () => structuredClone(accounts.get(id) ?? {}),
          write: async (drafts) => {
            accounts.set(id, structuredClone(drafts));
          },
        }),
      });
      await store.getState().activate(7);
      const adopting = store.getState().adopt();
      await writing;
      expect(accounts.get('7')?.[10]).toBeDefined();
      const switching = store.getState().activate(8);
      release();
      await Promise.all([adopting, switching]);
      expect(store.getState().owner).toBe('8');
      expect(store.getState().error).toBeNull();
      expect(sessionStorage.getItem('clarity-drafts-keep-separate:7')).toBeNull();
      expect(Boolean(unowned[10])).toBe(fail);
    },
  );
});
});

describe("conflicts.selector", () => {
  it('shares conflict evidence across consumers and storage-only notifications', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const originals = { drafts: useDraftStore.getState(), conflicts: useConflictStore.getState() };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const readText = vi.fn(() => ({
      en: {
        text: '<<<<<<< mine\nA\n=======\nB\n>>>>>>> theirs',
        updatedAt: '2026-11-04T00:00:00Z',
        updatedBy: 'test',
      },
    }));
    const tip: Tooltip = {
      hash: 10,
      associated: [],
      get text() {
        return readText();
      },
    };
    function Consumer() {
      return <output>{useOpenConflicts()[0]?.total ?? 0}</output>;
    }
    try {
      useConflictStore.setState({ sessions: {} });
      useDraftStore.setState({ drafts: { 10: { base: tip, next: tip } } });
      await act(async () =>
        root.render(
          <>
            <Consumer />
            <Consumer />
          </>,
        ),
      );
      expect(host.textContent).toBe('11');
      const initialReads = readText.mock.calls.length;
      expect(initialReads).toBeGreaterThan(0);
      await act(async () => useDraftStore.setState({ pending: 1 }));
      await act(async () => useDraftStore.setState({ pending: 0, stored: {} }));
      expect(readText.mock.calls.length).toBe(initialReads);
      await act(async () =>
        root.render(
          <>
            <Consumer />
            <Consumer />
            <Consumer />
          </>,
        ),
      );
      expect(host.textContent).toBe('111');
      expect(readText.mock.calls.length).toBe(initialReads);
      await act(async () => useDraftStore.setState({ drafts: {} }));
      expect(host.textContent).toBe('000');
    } finally {
      await act(async () => root.unmount());
      host.remove();
      useDraftStore.setState(originals.drafts);
      useConflictStore.setState(originals.conflicts);
      vi.unstubAllGlobals();
    }
  });

  it('keeps ordinary typing out of conflict consumers and updates languages and other-tab pause', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const originals = { drafts: useDraftStore.getState(), conflicts: useConflictStore.getState() };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    let renders = 0;
    const tip = (en: string, de?: string): Tooltip => ({
      hash: 10,
      associated: [],
      text: {
        en: { text: en, updatedAt: '2026-11-04T00:00:00Z', updatedBy: 'test' },
        ...(de === undefined
          ? {}
          : { de: { text: de, updatedAt: '2026-11-04T00:00:00Z', updatedBy: 'test' } }),
      },
    });
    const update = (en: string, de?: string) =>
      act(async () => {
        useDraftStore.setState({ drafts: { 10: { base: tip('saved'), next: tip(en, de) } } });
      });
    function Consumer() {
      const summary = useOpenConflicts();
      const paused = usePausedForOtherTab();
      renders++;
      return <output>{JSON.stringify({ summary, paused })}</output>;
    }
    try {
      useDraftStore.setState({ drafts: {}, external: false });
      useConflictStore.setState({ sessions: {} });
      await act(async () => root.render(<Consumer />));
      const initial = renders;
      await update('ordinary typing');
      await update('ordinary typing continues');
      expect(renders).toBe(initial);
      const marked = '<<<<<<< mine\nA\n=======\nB\n>>>>>>> theirs';
      await update(marked);
      expect(host.textContent).toContain('"byLanguage":{"en":1}');
      await update(marked, marked);
      expect(host.textContent).toContain('"byLanguage":{"en":1,"de":1}');
      await act(async () => useDraftStore.setState({ external: true }));
      expect(host.textContent).toContain('"paused":true');
      await update('resolved');
      expect(host.textContent).toBe('{"summary":[],"paused":true}');
      await act(async () => useDraftStore.setState({ external: false }));
      expect(host.textContent).toBe('{"summary":[],"paused":false}');
    } finally {
      await act(async () => root.unmount());
      host.remove();
      useDraftStore.setState(originals.drafts);
      useConflictStore.setState(originals.conflicts);
      vi.unstubAllGlobals();
    }
  });
});


describe("settings.dom", () => {
  describe("settings.theme", () => {
    const make = (storage: SettingsStorage) =>
      createSettingsStore({
        storage,
        api: fakeServer().api,
        syncEnabled: true,
        now: () => '2026-11-03T10:00:00Z',
      });
    const stored = (values: Map<string, string>) => JSON.parse(values.get(deviceKey)!);

    afterEach(() => {
      document.documentElement.style.removeProperty('font-size');
      delete document.documentElement.dataset.uiScale;
      delete document.documentElement.dataset.theme;
      document.documentElement.style.colorScheme = '';
    });

    describe('device theme', () => {
      it('defaults to system when storage is missing, corrupt or holds an unknown value', () => {
        expect(make(memoryStorage().storage).getState().device.theme).toBe('system');
        expect(make(memoryStorage({ [deviceKey]: '{not json' }).storage).getState().device.theme).toBe(
          'system',
        );
        for (const theme of ['sepia', 3, null, {}]) {
          const { storage } = memoryStorage({ [deviceKey]: JSON.stringify({ theme }) });
          expect(make(storage).getState().device.theme).toBe('system');
        }
      });

      it('persists a choice on this device only and survives reload', () => {
        const { storage, values } = memoryStorage();
        const store = make(storage);
        store.getState().updateDevice({ theme: 'light' });
        expect(stored(values).theme).toBe('light');
        expect(store.getState().pending).toEqual([]);
        expect(make(storage).getState().device.theme).toBe('light');
        // The synced copy never learns about it.
        expect([...values.keys()].filter((key) => key !== deviceKey)).toEqual([]);
      });

      it('applies the resolved theme to the document, an explicit choice winning over the system', () => {
        const store = make(memoryStorage().storage);
        store.getState().updateDevice({ theme: 'light' });
        expect(document.documentElement.dataset.theme).toBe('light');
        expect(document.documentElement.style.colorScheme).toBe('light');
        store.getState().updateDevice({ theme: 'dark' });
        expect(document.documentElement.dataset.theme).toBe('dark');
        store.getState().updateDevice({ theme: 'system' });
        expect(document.documentElement.dataset.theme).toBe('dark'); // no matchMedia: app default
      });

      it('survives denied storage: the choice applies for this visit and a notice explains', () => {
        const { storage } = memoryStorage();
        const denied: SettingsStorage = {
          ...storage,
          set() {
            throw new Error('QuotaExceededError');
          },
        };
        const store = make(denied);
        store.getState().updateDevice({ theme: 'light' });
        expect(store.getState().device.theme).toBe('light');
        expect(document.documentElement.dataset.theme).toBe('light');
        expect(store.getState().notice).toContain('cannot be saved');
      });

      it('keeps valid old device fields when only the new ones are invalid', () => {
        const { storage } = memoryStorage({
          [deviceKey]: JSON.stringify({
            uiScale: 120,
            editorFont: 'fira-code',
            remembered: { markupToolbar: 'open' },
            theme: 'neon',
            panes: 7,
          }),
        });
        expect(make(storage).getState().device).toEqual({
          uiScale: 120,
          editorFontSize: null,
          theme: 'system',
          panes: {},
          compendiumScale: 100,
          touchSize: 'compact',
          remembered: { markupToolbar: 'open' },
        });
      });
    });

    describe('device panes', () => {
      const pane = { width: 400, collapsed: false };

      it('validates entry by entry: bad keys, widths and flags drop only their own pane', () => {
        const { storage } = memoryStorage({
          [deviceKey]: JSON.stringify({
            panes: {
              'editor:left': { width: 360, collapsed: true, lastExpanded: 336 },
              'review:list': { width: 300 },
              'bad key': pane,
              'editor:right': { width: Number.POSITIVE_INFINITY, collapsed: false },
              'compendium:main': { width: -5, collapsed: false },
              'batch:list': { width: 'wide', collapsed: false },
              'worklist:list': null,
              'editor:odd': { width: 320, collapsed: 'yes', lastExpanded: 'big' },
            },
          }),
        });
        expect(make(storage).getState().device.panes).toEqual({
          'editor:left': { width: 360, collapsed: true, lastExpanded: 336 },
          'review:list': { width: 300, collapsed: false },
          'editor:odd': { width: 320, collapsed: false },
        });
      });

      it('resets every pane key and the legacy split without touching theme, font or synced settings', () => {
        const { storage, values } = memoryStorage({ [layoutKey]: '70' });
        const store = make(storage);
        store.getState().update({ dateFormat: 'iso', editorFont: 'fira-code' });
        store.getState().updateDevice({
          theme: 'light',
          panes: { 'editor:left': pane, 'review:list': pane },
          compendiumScale: 70,
        });
        const before = store.getState().paneResets;
        expect(store.getState().resetPaneWidths()).toBe(true);
        expect(store.getState().device).toMatchObject({
          theme: 'light',
          panes: {},
          compendiumScale: 100,
        });
        expect(stored(values).panes).toEqual({});
        expect(values.has(layoutKey)).toBe(false);
        expect(store.getState().paneResets).toBe(before + 1);
        expect(store.getState().settings).toEqual({
          ...defaultSyncedSettings,
          dateFormat: 'iso',
          editorFont: 'fira-code',
        });
        expect(store.getState().notice).toBe('');
      });

      it('saves and forgets one pane at a time, ignoring bad keys, and keeps it across a reload', () => {
        const { storage, values } = memoryStorage();
        const store = make(storage);
        store.getState().setPane('editor:left', { width: 352, collapsed: false });
        store.getState().setPane('editor:right', { width: 400, collapsed: true, lastExpanded: 384 });
        store.getState().setPane('Not A Key', { width: 1, collapsed: false });
        expect(Object.keys(store.getState().device.panes).sort()).toEqual([
          'editor:left',
          'editor:right',
        ]);
        expect(make(storage).getState().device.panes['editor:left']).toEqual({
          width: 352,
          collapsed: false,
        });
        store.getState().setPane('editor:left', null);
        expect(Object.keys(stored(values).panes)).toEqual(['editor:right']);
        expect(store.getState().device.theme).toBe('system');
      });

      it('reports failure, with a notice, when storage refuses the reset', () => {
        const { storage } = memoryStorage({ [layoutKey]: '70' });
        const denied: SettingsStorage = {
          ...storage,
          remove() {
            throw new Error('SecurityError');
          },
        };
        const store = make(denied);
        store.getState().updateDevice({ panes: { 'editor:left': pane } });
        expect(store.getState().resetPaneWidths()).toBe(false);
        expect(store.getState().notice).toContain('Cannot reset pane widths');
        expect(store.getState().device.panes).toEqual({}); // mounted panes still snap back
      });

      it('never sends pane widths to the account', async () => {
        const { storage } = memoryStorage();
        const server = fakeServer();
        const store = createSettingsStore({ storage, api: server.api, syncEnabled: true });
        await store.getState().activate({ id: 7, role: 'editor' });
        store.getState().updateDevice({ panes: { 'editor:left': pane } });
        await store.getState().leaveSettings();
        expect(server.calls.put).toHaveLength(0);
      });
    });

    describe('interface scale on the page', () => {
      it('limits a large scale where it would squeeze a tablet-width window into the phone layout', () => {
        expect(appliedUiScale(125, 1280)).toBe(125);
        expect(appliedUiScale(125, 768)).toBe(108);
        expect(appliedUiScale(125, 701)).toBe(100);
        expect(appliedUiScale(125, 390)).toBe(125);
        expect(appliedUiScale(125, 320)).toBe(123);
        expect(appliedUiScale(75, 320)).toBe(75);
        expect(appliedUiScale(100, 320)).toBe(100);
      });

      it('sets the root font size and removes it again at 100 %', () => {
        const store = make(memoryStorage().storage);
        store.getState().updateDevice({ uiScale: 85 });
        expect(document.documentElement.style.fontSize).toBe('85%');
        store.getState().updateDevice({ uiScale: 100 });
        expect(document.documentElement.style.fontSize).toBe('');
      });
    });
  });

  describe("settings.editorFontSize", () => {
    const make = (storage: SettingsStorage) =>
      createSettingsStore({
        storage,
        api: fakeServer().api,
        syncEnabled: true,
        now: () => '2026-11-09T10:00:00Z',
      });
    const root = document.documentElement;
    const stored = (values: Map<string, string>) => JSON.parse(values.get(deviceKey)!);

    afterEach(() => {
      root.style.removeProperty('font-size');
      root.style.removeProperty('--editor-font-size');
      delete root.dataset.uiScale;
    });

    describe('editor text size device preference', () => {
      it('defaults to automatic (today’s size) when missing, corrupt or not a number', () => {
        expect(make(memoryStorage().storage).getState().device.editorFontSize).toBeNull();
        for (const editorFontSize of ['big', {}, NaN, null, true]) {
          const { storage } = memoryStorage({ [deviceKey]: JSON.stringify({ editorFontSize }) });
          expect(make(storage).getState().device.editorFontSize).toBeNull();
        }
      });

      it('snaps a stored size to the nearest offered size', () => {
        expect(normalizeEditorFontSize(17)).toBe(16);
        expect(normalizeEditorFontSize(200)).toBe(24);
        expect(normalizeEditorFontSize(1)).toBe(11);
        expect(editorFontSizes).toContain(normalizeEditorFontSize(14));
      });

      it('applies --editor-font-size in pixels, persists per device, and clears on automatic', () => {
        const { storage, values } = memoryStorage();
        const store = make(storage);
        expect(root.style.getPropertyValue('--editor-font-size')).toBe('');
        store.getState().updateDevice({ editorFontSize: 18 });
        expect(root.style.getPropertyValue('--editor-font-size')).toBe('18px');
        expect(stored(values).editorFontSize).toBe(18);
        expect(store.getState().pending).toEqual([]);
        // Reload on the same device keeps it; nothing reaches the synced copy.
        expect(make(storage).getState().device.editorFontSize).toBe(18);
        expect([...values.keys()].filter((key) => key !== deviceKey)).toEqual([]);
        store.getState().updateDevice({ editorFontSize: null });
        expect(root.style.getPropertyValue('--editor-font-size')).toBe('');
      });

      it('is independent of the interface scale', () => {
        const { storage } = memoryStorage();
        const store = make(storage);
        store.getState().updateDevice({ editorFontSize: 16 });
        store.getState().updateDevice({ uiScale: 125 });
        expect(store.getState().device.editorFontSize).toBe(16);
        expect(root.style.getPropertyValue('--editor-font-size')).toBe('16px');
        expect(root.style.fontSize).toBe(`${appliedUiScale(125, window.innerWidth)}%`);
        store.getState().updateDevice({ uiScale: 100 });
        expect(root.style.getPropertyValue('--editor-font-size')).toBe('16px');
        expect(store.getState().device.uiScale).toBe(100);
      });
    });
  });

  describe("settings.touchSize", () => {
    const make = (storage: SettingsStorage, server = fakeServer()) =>
      createSettingsStore({
        storage,
        api: server.api,
        syncEnabled: true,
        now: () => '2026-11-10T10:00:00Z',
      });
    const sizeOf = (raw: unknown) =>
      make(memoryStorage({ [deviceKey]: JSON.stringify({ touchSize: raw }) }).storage).getState().device
        .touchSize;

    describe('device touch control size', () => {
      it('defaults to compact and keeps a stored large; anything else is compact', () => {
        expect(make(memoryStorage().storage).getState().device.touchSize).toBe('compact');
        expect(sizeOf('large')).toBe('large');
        for (const bad of [undefined, null, 'huge', 44, {}, []]) expect(sizeOf(bad)).toBe('compact');
      });

      it('is saved on this device only: never in the synced copy, never sent, never pending', async () => {
        const { storage, values } = memoryStorage();
        const server = fakeServer();
        const store = make(storage, server);
        store.getState().updateDevice({ touchSize: 'large' });
        expect(JSON.parse(values.get(deviceKey)!).touchSize).toBe('large');
        expect('touchSize' in store.getState().settings).toBe(false);
        expect(store.getState().pending).toEqual([]);
        await store.getState().sync();
        expect(JSON.stringify(server.calls.put)).not.toContain('touchSize');
      });

      it('is written to the root as data-touch, which the touch size tokens read', () => {
        const device = make(memoryStorage().storage).getState().device;
        applyDeviceSettings({ ...device, touchSize: 'large' });
        expect(document.documentElement.dataset.touch).toBe('large');
        applyDeviceSettings({ ...device, touchSize: 'compact' });
        expect(document.documentElement.dataset.touch).toBe('compact');
      });
    });
  });
});
