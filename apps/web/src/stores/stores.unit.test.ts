import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSyncedSettings as serverDefaults, findConflictBlocks, syncedSettingsSchema, type GlobalRecord, type Tooltip } from '@clarity/core';
import type { SaveConflict } from '../services/api';
import type { Drafts, DraftStorage } from '../services/draftStorage';
import { editorData } from '../services/save/fixtures.testSupport';
import { applySavedOverlay, clearSavedOverlay, overlayClockSkewMs, overlayServerSkewMs, overlayTtlMs, rememberSaved, rememberSavedGlobal } from './savedOverlay';
import { applyHeadToData, conflictSessionKey, conflictsKey, createConflictStore } from './conflicts';
import { useDataStore } from './data';
import { createDraftStore, useDraftStore } from './drafts';
import { fakeServer, memoryStorage } from './settings.testSupport';
import { compendiumScales, createSettingsStore, defaultCompendiumScale, defaultSyncedSettings, deviceKey, legacySourceKey, legacyToolbarKey, normalizeCompendiumScale, settingsKey, type SettingsStorage } from './settings';
import { changedVariants, createPreviewReviewStore, reviewKey, reviewSignature } from './previewReview';
import type { Bundle } from '../services/bundle';

describe("conflicts", () => {
describe("conflicts", () => {
  const entry = (text: string, by = 'author') => ({
    text,
    updatedAt: '2026-01-01T10:00:00.000Z',
    updatedBy: by,
  });
  const tooltip = (en: string, extra: Partial<Tooltip> = {}): Tooltip => ({
    hash: 123,
    text: { en: entry(en) },
    associated: [],
    ...extra,
  });
  const base = tooltip('top\nshared\nbottom');
  const head = tooltip('top\ntheirs\nbottom', { associated: [{ hash: 7, kind: 'related' as const }] });
  const mine = tooltip('top\nmine\nbottom');
  const textConflict: SaveConflict = { hash: 123, base, head, next: mine, fields: ['text.en'] };

  const saved = new Map<string, string>();
  const memory = {
    get length() {
      return saved.size;
    },
    key: (index: number) => [...saved.keys()][index] ?? null,
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  };
  const make = () =>
    createConflictStore({
      drafts: useDraftStore,
      storage: () => memory,
      applyHead: applyHeadToData,
      applyGlobal: () => {},
    });
  let useConflictStore = make();
  let stop = () => {};

  function reset(drafts: Drafts = { 123: { base, next: mine } }) {
    saved.clear();
    clearSavedOverlay();
    stop();
    useConflictStore = make();
    useDataStore.setState({
      data: { ...editorData(), bundle: { ...editorData().bundle, tooltips: { 123: base } } },
    });
    useDraftStore.setState({
      drafts,
      hydrated: true,
      error: null,
      owner: '1',
      generation: 1,
      pending: 0,
      external: false,
      readStartedAt: 0,
      retry: () => undefined,
      flush: async () => undefined,
    });
    useConflictStore.setState({ scope: '1', sessions: {} });
    stop = useConflictStore.getState().start();
  }
  const draft = () => useDraftStore.getState().drafts[123];
  const bundle = () => useDataStore.getState().data!.bundle.tooltips[123];

  beforeEach(() => reset());
  afterEach(() => {
    stop();
    saved.clear();
  });

  describe('conflict store', () => {
    it('rebases the draft on the server version and writes the marker block', () => {
      const result = useConflictStore.getState().begin([textConflict]);
      expect(result).toEqual({ markers: 1, tooltips: 1, merged: 0, rows: 0 });
      expect(draft()!.base).toEqual(head);
      expect(draft()!.next.associated).toEqual([{ hash: 7, kind: 'related' as const }]);
      expect(findConflictBlocks(draft()!.next.text.en!.text)).toHaveLength(1);
      // The editor now shows the server's version as the saved one.
      expect(bundle()).toEqual(head);
      expect(useConflictStore.getState().open()).toEqual([
        { hash: 123, markers: 1, byLanguage: { en: 1 }, rows: 0, total: 1 },
      ]);
    });

    it('ends the session when the last block is resolved, by an edit of any kind', () => {
      useConflictStore.getState().begin([textConflict]);
      expect(useConflictStore.getState().sessions[123]).toBeDefined();
      useDraftStore.getState().edit(head, 'en', 'top\nmine\nbottom', 'alice');
      expect(useConflictStore.getState().sessions[123]).toBeUndefined();
      expect(useConflictStore.getState().open()).toEqual([]);
    });

    it('merges silently when the two sides touched different lines', () => {
      const result = useConflictStore.getState().begin([
        {
          hash: 123,
          base: tooltip('a\nb\nc\nd\ne'),
          head: tooltip('A\nb\nc\nd\ne'),
          next: tooltip('a\nb\nc\nd\nE'),
          fields: ['text.en'],
        },
      ]);
      expect(result).toEqual({ markers: 0, tooltips: 1, merged: 1, rows: 0 });
      expect(draft()!.next.text.en!.text).toBe('A\nb\nc\nd\nE');
      expect(useConflictStore.getState().open()).toEqual([]);
      expect(useConflictStore.getState().sessions).toEqual({});
    });

    it('keeps a non-text conflict as a row until chosen, either way', () => {
      const custom = (name: string) => ({ name, categoryId: 'perk' });
      const conflict: SaveConflict = {
        hash: 123,
        base: tooltip('x', { custom: custom('Base') }),
        head: tooltip('x', { custom: custom('Theirs') }),
        next: tooltip('x', { custom: custom('Mine') }),
        fields: ['custom'],
      };
      useConflictStore.getState().begin([conflict]);
      expect(useConflictStore.getState().open()[0]).toMatchObject({ rows: 1, markers: 0, total: 1 });
      expect(draft()!.next.custom).toEqual(custom('Mine'));
      useConflictStore.getState().choose(123, 'custom', 'theirs');
      expect(draft()!.next.custom).toEqual(custom('Theirs'));
      expect(useConflictStore.getState().open()).toEqual([]);
    });

    it('asks about a tooltip deleted on the server: keep mine brings it back as new', () => {
      const conflict: SaveConflict = { hash: 123, base, head: null, next: mine, fields: ['$exists'] };
      useConflictStore.getState().begin([conflict]);
      expect(useConflictStore.getState().open()[0]).toMatchObject({ rows: 1 });
      useConflictStore.getState().choose(123, '$exists', 'mine');
      expect(draft()!.next).toEqual(mine);
      // Saved as a new tooltip next: the editor no longer has it as saved text.
      expect(bundle()).toBeUndefined();
      expect(useConflictStore.getState().open()).toEqual([]);
    });

    it('accepting a server deletion discards the draft and the saved text', () => {
      const conflict: SaveConflict = { hash: 123, base, head: null, next: mine, fields: ['$exists'] };
      useConflictStore.getState().begin([conflict]);
      useConflictStore.getState().choose(123, '$exists', 'theirs');
      expect(draft()).toBeUndefined();
      expect(bundle()).toBeUndefined();
      expect(useConflictStore.getState().sessions).toEqual({});
    });

    describe('server time of the rejected save', () => {
      const deletion: SaveConflict = { hash: 123, base, head: null, next: mine, fields: ['$exists'] };
      const at = (time: number) => new Date(time).toISOString();
      /** A bundle that still has the pre-conflict text, built at `generatedAt`. */
      const stale = (generatedAt: number) => ({
        ...useDataStore.getState().data!.bundle,
        generatedAt: at(generatedAt),
        tooltips: { 123: base },
      });
      // Browser clock = server clock + skew: slow (-10) or fast (+10) by ten minutes.
      it.each([-10, 10])(
        'dates an adopted server version by server time with a %i minute browser skew',
        (minutes) => {
          const serverAt = Date.now() - minutes * 60 * 1000;
          useConflictStore.getState().begin([textConflict], [], serverAt);
          expect(useConflictStore.getState().sessions[123]?.serverAt).toBe(serverAt);
          expect(applySavedOverlay(stale(serverAt + overlayServerSkewMs)).tooltips[123]).toEqual(
            head,
          );
          const newer = stale(serverAt + overlayServerSkewMs + 1000);
          expect(applySavedOverlay(newer)).toBe(newer);
        },
      );
      it.each([-10, 10])(
        'dates an accepted server deletion by server time, also after a reload (%i minute skew)',
        (minutes) => {
          const serverAt = Date.now() - minutes * 60 * 1000;
          useConflictStore.getState().begin([deletion], [], serverAt);
          expect(JSON.parse(memory.getItem(conflictSessionKey('1', 123))!).serverAt).toBe(serverAt);
          // A reload restores the session from this device; the answer comes later.
          stop();
          useConflictStore = make();
          stop = useConflictStore.getState().start();
          useConflictStore.getState().choose(123, '$exists', 'theirs');
          expect(bundle()).toBeUndefined();
          expect(
            applySavedOverlay(stale(serverAt + overlayServerSkewMs)).tooltips[123],
          ).toBeUndefined();
          const newer = stale(serverAt + overlayServerSkewMs + 1000);
          expect(applySavedOverlay(newer)).toBe(newer);
        },
      );
      it('falls back to the browser clock when the server sent no time', () => {
        useConflictStore.getState().begin([textConflict]);
        expect(useConflictStore.getState().sessions[123]).not.toHaveProperty('serverAt');
        const now = Date.now();
        expect(applySavedOverlay(stale(now + overlayClockSkewMs - 1000), now).tooltips[123]).toEqual(
          head,
        );
        const newer = stale(now + overlayClockSkewMs + 1000);
        expect(applySavedOverlay(newer, now)).toBe(newer);
      });
    });

    it('handles a tooltip created on the server meanwhile', () => {
      const conflict: SaveConflict = { hash: 123, base: null, head, next: mine, fields: ['$exists'] };
      useConflictStore.getState().begin([conflict]);
      expect(bundle()).toEqual(head);
      useConflictStore.getState().choose(123, '$exists', 'mine');
      expect(draft()!.base).toEqual(head);
      expect(draft()!.next).toEqual(mine);
      reset();
      useConflictStore.getState().begin([conflict]);
      useConflictStore.getState().choose(123, '$exists', 'theirs');
      expect(draft()).toBeUndefined();
      expect(bundle()).toEqual(head);
    });

    it('keeps a new tooltip from a one-shot review with no server base', () => {
      reset({});
      const next = { ...tooltip('new'), hash: 456 };
      useConflictStore.getState().begin([textConflict], [{ hash: 456, base: null, next }]);
      expect(useDraftStore.getState().drafts[456]?.next).toEqual(next);
    });

    it('keeps the changes of a one-shot review that did not conflict as drafts', () => {
      reset({});
      const other = { ...tooltip('other'), hash: 456 };
      useConflictStore
        .getState()
        .begin([textConflict], [{ hash: 456, base: { ...tooltip('o'), hash: 456 }, next: other }]);
      expect(useDraftStore.getState().drafts[456]!.next).toEqual(other);
      // A draft already there is never replaced by the review's copy.
      useDraftStore.getState().edit({ ...tooltip('o'), hash: 456 }, 'en', 'newer', 'alice');
      useConflictStore.getState().begin([], [{ hash: 456, base: tooltip('o'), next: other }]);
      expect(useDraftStore.getState().drafts[456]!.next.text.en!.text).toBe('newer');
    });
  });

  describe('conflict store persistence', () => {
    it('saves the session per account and restores it with the drafts', () => {
      useConflictStore.getState().begin([
        {
          hash: 123,
          base: tooltip('x', { custom: { name: 'B', categoryId: 'perk' } }),
          head: tooltip('x', { custom: { name: 'T', categoryId: 'perk' } }),
          next: tooltip('x', { custom: { name: 'M', categoryId: 'perk' } }),
          fields: ['custom'],
        },
      ]);
      expect(memory.getItem(conflictSessionKey('1', 123))).toContain('"custom":null');
      const again = make();
      const stop = again.getState().start();
      expect(again.getState().open()[0]).toMatchObject({ hash: 123, rows: 1 });
      stop();
    });

    it('migrates the existing account snapshot without replacing newer sessions', () => {
      useConflictStore.getState().begin([textConflict]);
      const session = useConflictStore.getState().sessions[123]!;
      const other = { ...session, hash: 456, mine: { ...mine, hash: 456 }, rows: { $exists: null } };
      memory.setItem(
        conflictsKey('1'),
        JSON.stringify({ 123: { ...session, rows: { custom: null } }, 456: other }),
      );
      useDraftStore.setState(({ drafts }) => ({
        drafts: { ...drafts, 456: { base: other.head!, next: other.mine } },
      }));
      const again = make();
      const stop = again.getState().start();
      expect(again.getState().sessions[123]).toEqual(session);
      expect(again.getState().sessions[456]).toEqual(other);
      expect(memory.getItem(conflictsKey('1'))).toBeNull();
      expect(memory.getItem(conflictSessionKey('1', 456))).not.toBeNull();
      stop();
    });

    it('reads other sessions despite a damaged legacy snapshot or session', () => {
      useConflictStore.getState().begin([textConflict]);
      memory.setItem(conflictsKey('1'), '{not json');
      memory.setItem(conflictSessionKey('1', 456), '{not json');
      const again = make();
      const stop = again.getState().start();
      expect(again.getState().sessions[123]).toBeDefined();
      stop();
    });

    it('drops a session whose draft is gone, and ignores an unreadable copy', () => {
      useConflictStore.getState().begin([textConflict]);
      useDraftStore.getState().discard(123);
      expect(useConflictStore.getState().sessions).toEqual({});
      expect(memory.getItem(conflictSessionKey('1', 123))).toBeNull();
      memory.setItem(conflictsKey('1'), '{not json');
      const again = make();
      const stop = again.getState().start();
      expect(again.getState().sessions).toEqual({});
      stop();
    });

    it('follows the account: another account starts with none', () => {
      useConflictStore.getState().begin([textConflict]);
      const again = make();
      const stop = again.getState().start();
      expect(again.getState().sessions[123]).toBeDefined();
      useDraftStore.setState({ owner: '2', generation: 2, drafts: {} });
      expect(again.getState().scope).toBe('2');
      expect(again.getState().sessions).toEqual({});
      // The first account's session is still saved for it.
      expect(memory.getItem(conflictSessionKey('1', 123))).not.toBeNull();
      stop();
    });

    it('refresh keeps unresolved local rows when storing the session failed', () => {
      const fail = vi.spyOn(memory, 'setItem').mockImplementation(() => {
        throw new Error('Storage full');
      });
      try {
        useConflictStore.getState().begin([{ ...textConflict, fields: ['text.en', 'custom'] }]);
        expect(memory.getItem(conflictSessionKey('1', 123))).toBeNull();
        useConflictStore.getState().refresh();
        expect(useConflictStore.getState().sessions[123]?.rows.custom).toBeNull();
        expect(useConflictStore.getState().open()[0]).toMatchObject({ rows: 1, markers: 1 });
      } finally {
        fail.mockRestore();
      }
    });

    it.each(['pending', 'external'] as const)(
      'keeps imported sessions while drafts are %s, then prunes when settled',
      (waiting) => {
        useConflictStore.getState().begin([{ ...textConflict, fields: ['text.en', 'custom'] }]);
        stop();
        useDraftStore.setState({
          drafts: {},
          pending: waiting === 'pending' ? 1 : 0,
          external: waiting === 'external',
        });
        const again = make();
        const stopAgain = again.getState().start();
        try {
          expect(again.getState().sessions[123]).toBeDefined();
          expect(memory.getItem(conflictSessionKey('1', 123))).not.toBeNull();
          useDraftStore.setState({
            pending: 0,
            external: false,
            // Model the fresh storage read on Reload, rather than just clearing local flags.
            readStartedAt: again.getState().sessions[123]!.storedAt! + 1,
          });
          expect(again.getState().sessions).toEqual({});
          expect(memory.getItem(conflictSessionKey('1', 123))).toBeNull();
        } finally {
          stopAgain();
        }
      },
    );

    it('refresh merges the other tab choices without losing mine', () => {
      const custom = (name: string) => ({ name, categoryId: 'perk' });
      useConflictStore.getState().begin([
        {
          hash: 123,
          base: tooltip('top\nshared\nbottom', { custom: custom('B') }),
          head: tooltip('top\ntheirs\nbottom', { custom: custom('T') }),
          next: tooltip('top\nmine\nbottom', { custom: custom('M') }),
          fields: ['text.en', 'custom'],
        },
      ]);
      const stored = JSON.parse(memory.getItem(conflictSessionKey('1', 123))!);
      stored.rows.custom = 'theirs';
      memory.setItem(conflictSessionKey('1', 123), JSON.stringify(stored));
      useConflictStore.getState().refresh();
      // The text block keeps the session alive; the other tab's answer for the row is adopted.
      expect(useConflictStore.getState().sessions[123]!.rows.custom).toBe('theirs');
      // An answer given here is never overwritten by the other tab's open row.
      useConflictStore.getState().choose(123, 'custom', 'mine');
      stored.rows.custom = null;
      memory.setItem(conflictSessionKey('1', 123), JSON.stringify(stored));
      useConflictStore.getState().refresh();
      expect(useConflictStore.getState().sessions[123]!.rows.custom).toBe('mine');
    });
  });

  describe('independent tabs', () => {
    it('keeps both tabs rows when stale tabs begin and resolve conflicts', async () => {
      const tab = (loaded: Drafts = {}) => {
        const drafts = createDraftStore({ read: async () => ({}), write: async () => {} });
        drafts.setState({ hydrated: true, owner: '1', drafts: loaded });
        const conflicts = createConflictStore({ drafts, storage: () => memory, applyHead: () => {}, applyGlobal: () => {} });
        const stop = conflicts.getState().start();
        return { drafts, conflicts, stop };
      };
      const a = tab();
      const b = tab();
      const row = (hash: number): SaveConflict => ({
        hash,
        base: null,
        head: { ...head, hash },
        next: { ...mine, hash },
        fields: ['$exists'],
      });
      try {
        a.conflicts.getState().begin([row(123)]);
        b.conflicts.getState().begin([row(456)]);
        await Promise.all([a.drafts.getState().flush(), b.drafts.getState().flush()]);
        // The other tab's draft write has not been reloaded here yet.
        a.conflicts.getState().refresh();
        expect(
          a.conflicts
            .getState()
            .open()
            .map(({ hash }) => hash),
        ).toEqual([123, 456]);
        a.conflicts.getState().choose(123, '$exists', 'theirs');
        const reloaded = tab(b.drafts.getState().drafts);
        try {
          expect(
            reloaded.conflicts
              .getState()
              .open()
              .map(({ hash }) => hash),
          ).toEqual([456]);
        } finally {
          reloaded.stop();
        }
        b.conflicts.getState().refresh();
        expect(
          b.conflicts
            .getState()
            .open()
            .map(({ hash }) => hash),
        ).toEqual([456]);
      } finally {
        a.stop();
        b.stop();
      }
    });
  });

  describe('stale session regressions', () => {
    it('prunes a session whose rebase equals the server version (no draft left)', () => {
      reset({ 123: { base, next: head } });
      useConflictStore.getState().begin([{ hash: 123, base, head, next: head, fields: ['text.en'] }]);
      expect(draft()).toBeUndefined();
      expect(useConflictStore.getState().sessions).toEqual({});
      expect(memory.getItem(conflictSessionKey('1', 123))).toBeNull();
    });
    it.each(['pending', 'external'] as const)(
      'prunes an identical rebase even when drafts are %s',
      (waiting) => {
        reset({ 123: { base, next: head } });
        useDraftStore.setState({
          pending: waiting === 'pending' ? 1 : 0,
          external: waiting === 'external',
        });
        useConflictStore
          .getState()
          .begin([{ hash: 123, base, head, next: head, fields: ['text.en'] }]);
        expect(draft()).toBeUndefined();
        expect(useConflictStore.getState().sessions).toEqual({});
        expect(memory.getItem(conflictSessionKey('1', 123))).toBeNull();
      },
    );
    it('prunes an orphan session at startup when its draft is gone', () => {
      useConflictStore.getState().begin([{ ...textConflict, fields: ['text.en', 'custom'] }]);
      stop();
      // The startup snapshot must have been read after the session was published.
      useDraftStore.setState({
        drafts: {},
        readStartedAt: useConflictStore.getState().sessions[123]!.storedAt! + 1,
      });
      const again = make();
      const s = again.getState().start();
      const open = again.getState().open();
      s();
      expect(open).toEqual([]);
      expect(memory.getItem(conflictSessionKey('1', 123))).toBeNull();
    });
  });
});


describe("conflicts.racecheck", () => {
  it('review probe: Keep mine reconciles deletion even when read timestamps tie', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(10);
    memory.setItem(
      conflictSessionKey('read-tie', 123),
      JSON.stringify({ hash: 123, base: null, head, mine, rows: { $exists: null }, storedAt: 10 }),
    );
    const drafts = createDraftStore({ read: async () => ({}), write: async () => {} });
    await drafts.getState().activate('read-tie');
    const conflicts = conflictsFor(drafts);
    expect(conflicts.getState().sessions[123]).toBeDefined();
    memory.removeItem(conflictSessionKey('read-tie', 123));
    await drafts.getState().keepMine();
    expect(conflicts.getState().sessions).toEqual({});
  });

  const entry = (text: string) => ({ text, updatedAt: '2026-01-01T10:00:00.000Z', updatedBy: 'a' });
  const t = (en: string, extra: Partial<Tooltip> = {}): Tooltip => ({
    hash: 123,
    text: { en: entry(en) },
    associated: [],
    ...extra,
  });
  const base = t('top\nshared\nbottom');
  const head = t('top\ntheirs\nbottom', { associated: [{ hash: 7, kind: 'related' as const }] });
  const mine = t('top\nmine\nbottom');
  const saved = new Map<string, string>();
  const memory = {
    get length() {
      return saved.size;
    },
    key: (i: number) => [...saved.keys()][i] ?? null,
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => void saved.set(k, v),
    removeItem: (k: string) => void saved.delete(k),
  };
  const stops: (() => void)[] = [];
  const conflictsFor = (drafts: typeof useDraftStore) => {
    const conflicts = createConflictStore({ drafts, storage: () => memory, applyHead: () => {}, applyGlobal: () => {} });
    stops.push(conflicts.getState().start());
    return conflicts;
  };
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    saved.clear();
    vi.restoreAllMocks();
  });

  describe('cross-tab conflict session race regressions', () => {
    it('answering one session does not import or prune another tabs unread legacy session', async () => {
      const drafts = createDraftStore({ read: async () => ({}), write: async () => {} });
      await drafts.getState().activate('1');
      const conflicts = conflictsFor(drafts);
      conflicts.getState().begin([{ hash: 123, base, head: null, next: mine, fields: ['$exists'] }]);
      await drafts.getState().flush();
      const other = {
        hash: 789,
        base: null,
        head: { ...head, hash: 789 },
        mine: { ...mine, hash: 789 },
        rows: { $exists: null },
      };
      memory.setItem(conflictSessionKey('1', 789), JSON.stringify(other));
      expect(conflicts.getState().sessions[123]?.rows.$exists).toBeNull();
      conflicts.getState().choose(123, '$exists', 'theirs');
      expect(drafts.getState().drafts[123]).toBeUndefined();
      expect(JSON.parse(memory.getItem(conflictSessionKey('1', 789))!)).toEqual(other);
      drafts.setState({ external: true });
      conflicts.getState().refresh();
      expect(conflicts.getState().sessions[789]?.rows.$exists).toBeNull();
    });

    it.each(['pending', 'failed', 'signed-out', 'pending-failed'] as const)(
      'retains unpublished choices and their drafts across an account switch (%s)',
      async (mode) => {
        const buckets = new Map<string, Drafts>();
        let finish!: () => void;
        const waiting = new Promise<void>((resolve) => {
          finish = resolve;
        });
        let fail = mode === 'failed' || mode === 'pending-failed';
        const bucket = (id: string): import('../services/draftStorage').DraftStorage => ({
          read: async () => structuredClone(buckets.get(id) ?? {}),
          write: async (drafts) => {
            if (mode !== 'failed') await waiting;
            if (fail) throw new Error('Quota');
            buckets.set(id, structuredClone(drafts));
          },
        });
        const drafts = createDraftStore({ ...bucket('signed-out'), forUser: bucket });
        await drafts.getState().activate('A');
        const conflicts = conflictsFor(drafts);
        conflicts
          .getState()
          .begin([{ hash: 123, base: null, head, next: mine, fields: ['$exists'] }]);
        if (mode === 'failed') await drafts.getState().flush();
        const switching = drafts.getState().activate(mode === 'signed-out' ? null : 'B');
        finish();
        await switching;
        expect(conflicts.getState().sessions).toEqual({});
        expect(memory.getItem(conflictSessionKey('B', 123))).toBeNull();
        expect(memory.getItem(conflictSessionKey('signed-out', 123))).toBeNull();
        if (mode === 'failed' || mode === 'pending-failed')
          expect(drafts.getState().previousAccountError).toContain('Quota');
        else expect(memory.getItem(conflictSessionKey('A', 123))).not.toBeNull();
        await drafts.getState().activate('A');
        expect(drafts.getState().drafts[123]?.next).toEqual(mine);
        expect(conflicts.getState().sessions[123]?.rows.$exists).toBeNull();
        fail = false;
        drafts.getState().retry();
        await drafts.getState().flush();
        expect(memory.getItem(conflictSessionKey('A', 123))).not.toBeNull();
      },
    );

    it('Keep mine reconciles an imported session deleted elsewhere on its next storage read', async () => {
      let time = 10;
      vi.spyOn(Date, 'now').mockImplementation(() => time);
      memory.setItem(
        conflictSessionKey('1', 123),
        JSON.stringify({
          hash: 123,
          base: null,
          head,
          mine,
          rows: { $exists: null },
          storedAt: 20,
        }),
      );
      const drafts = createDraftStore({ read: async () => ({}), write: async () => {} });
      await drafts.getState().activate('1');
      const conflicts = conflictsFor(drafts);
      expect(conflicts.getState().sessions[123]).toBeDefined();
      memory.removeItem(conflictSessionKey('1', 123));
      time = 30;
      await drafts.getState().keepMine();
      expect(conflicts.getState().sessions).toEqual({});
      conflicts.getState().choose(123, '$exists', 'mine');
      expect(drafts.getState().drafts).toEqual({});
      expect(memory.getItem(conflictSessionKey('1', 123))).toBeNull();
    });

    it('binds pending publication to A through an A to B to A switch', async () => {
      let finish!: () => void;
      const waiting = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const disk = new Map<string, Drafts>();
      const bucket = (id: string): import('../services/draftStorage').DraftStorage => ({
        read: async () => structuredClone(disk.get(id) ?? {}),
        write: async (drafts) => {
          await waiting;
          disk.set(id, structuredClone(drafts));
        },
      });
      const drafts = createDraftStore({ ...bucket('signed-out'), forUser: bucket });
      await drafts.getState().activate('A');
      const conflicts = conflictsFor(drafts);
      conflicts.getState().begin([{ hash: 123, base: null, head, next: mine, fields: ['$exists'] }]);
      const toB = drafts.getState().activate('B');
      const toA = drafts.getState().activate('A');
      finish();
      await Promise.all([toB, toA]);
      expect(conflicts.getState().sessions[123]?.rows.$exists).toBeNull();
      expect(drafts.getState().drafts[123]?.next).toEqual(mine);
      expect(memory.getItem(conflictSessionKey('B', 123))).toBeNull();
    });

    it('a stale tab cannot answer and resurrect a session another tab resolved', async () => {
      memory.setItem(
        conflictSessionKey('1', 123),
        JSON.stringify({
          hash: 123,
          base: null,
          head,
          mine,
          rows: { $exists: null },
          storedAt: 20,
        }),
      );
      const drafts = createDraftStore({
        read: async () => ({ 123: { base, next: mine } }),
        write: async () => {},
      });
      await drafts.getState().activate('1');
      const conflicts = conflictsFor(drafts);
      memory.removeItem(conflictSessionKey('1', 123));
      conflicts.getState().choose(123, '$exists', 'theirs');
      expect(drafts.getState().drafts[123]?.next).toEqual(mine);
      expect(conflicts.getState().sessions).toEqual({});
      expect(memory.getItem(conflictSessionKey('1', 123))).toBeNull();
    });

    it('retains a session when localStorage quota fails across an account switch', async () => {
      const disk = new Map<string, Drafts>();
      const bucket = (id: string): import('../services/draftStorage').DraftStorage => ({
        read: async () => structuredClone(disk.get(id) ?? {}),
        write: async (drafts) => {
          disk.set(id, structuredClone(drafts));
        },
      });
      const drafts = createDraftStore({ ...bucket('signed-out'), forUser: bucket });
      await drafts.getState().activate('A');
      const conflicts = conflictsFor(drafts);
      const fail = vi.spyOn(memory, 'setItem').mockImplementation(() => {
        throw new Error('Quota');
      });
      conflicts.getState().begin([{ hash: 123, base: null, head, next: mine, fields: ['$exists'] }]);
      await drafts.getState().flush();
      await drafts.getState().activate('B');
      expect(drafts.getState().previousAccountError).toBeTruthy();
      fail.mockRestore();
      await drafts.getState().activate('A');
      expect(conflicts.getState().sessions[123]?.rows.$exists).toBeNull();
      expect(drafts.getState().drafts[123]?.next).toEqual(mine);
      expect(memory.getItem(conflictSessionKey('A', 123))).not.toBeNull();
    });

    it('keeps two tabs on different accounts isolated for the same hash', async () => {
      const aDrafts = createDraftStore({ read: async () => ({}), write: async () => {} });
      const bDrafts = createDraftStore({ read: async () => ({}), write: async () => {} });
      await Promise.all([aDrafts.getState().activate('A'), bDrafts.getState().activate('B')]);
      const a = conflictsFor(aDrafts);
      const b = conflictsFor(bDrafts);
      a.getState().begin([{ hash: 123, base: null, head, next: mine, fields: ['$exists'] }]);
      b.getState().begin([{ hash: 123, base: null, head, next: t('B mine'), fields: ['$exists'] }]);
      await Promise.all([aDrafts.getState().flush(), bDrafts.getState().flush()]);
      a.getState().choose(123, '$exists', 'theirs');
      b.getState().refresh();
      expect(b.getState().sessions[123]?.rows.$exists).toBeNull();
      expect(bDrafts.getState().drafts[123]?.next.text.en?.text).toBe('B mine');
      expect(memory.getItem(conflictSessionKey('A', 123))).toBeNull();
      expect(memory.getItem(conflictSessionKey('B', 123))).not.toBeNull();
    });

    it('a tab starting while the other tab draft write is in flight keeps its session', () => {
      // Reviewer probe: this tab's settled flags say nothing about the writer's draft.
      useDraftStore.setState({
        hydrated: true,
        owner: '1',
        drafts: { 123: { base, next: mine } },
        pending: 0,
        external: false,
        error: null,
        retry: () => undefined,
        flush: async () => undefined,
      });
      const b = conflictsFor(useDraftStore);
      b.getState().begin([{ hash: 123, base, head, next: mine, fields: ['text.en', 'custom'] }]);
      expect(b.getState().sessions[123]?.rows.custom).toBeNull();
      expect(memory.getItem(conflictSessionKey('1', 123))).not.toBeNull();
      const aDrafts = createDraftStore({ read: async () => ({}), write: async () => {} });
      aDrafts.setState({ hydrated: true, owner: '1', drafts: {} });
      conflictsFor(aDrafts);
      expect(memory.getItem(conflictSessionKey('1', 123))).not.toBeNull();
    });

    it('publishes after the draft write, and keeps it against reads begun before publication', async () => {
      let time = 10;
      vi.spyOn(Date, 'now').mockImplementation(() => time);
      let disk: Drafts = {};
      let finishWrite!: () => void;
      const writing = new Promise<void>((resolve) => {
        finishWrite = resolve;
      });
      const bDrafts = createDraftStore({
        read: async () => structuredClone(disk),
        write: async (drafts) => {
          await writing;
          disk = structuredClone(drafts);
        },
      });
      await bDrafts.getState().activate('1');
      const b = conflictsFor(bDrafts);
      b.getState().begin([{ hash: 123, base: null, head, next: mine, fields: ['$exists'] }]);
      expect(bDrafts.getState().pending).toBeGreaterThan(0);
      expect(memory.getItem(conflictSessionKey('1', 123))).toBeNull();
      time = 20;
      const aDrafts = createDraftStore({
        read: async () => structuredClone(disk),
        write: async () => {},
      });
      await aDrafts.getState().activate('1');
      const a = conflictsFor(aDrafts);
      await aDrafts.getState().reloadFromStorage((_ancestor, _mine, theirs) => theirs);
      expect(aDrafts.getState().drafts).toEqual({});
      time = 30;
      finishWrite();
      await bDrafts.getState().flush();
      expect(memory.getItem(conflictSessionKey('1', 123))).not.toBeNull();
      a.getState().refresh();
      expect(a.getState().sessions[123]?.rows.$exists).toBeNull();
      expect(memory.getItem(conflictSessionKey('1', 123))).not.toBeNull();
      time = 40;
      await aDrafts.getState().reloadFromStorage((_ancestor, _mine, theirs) => theirs);
      a.getState().refresh();
      expect(a.getState().open()).toMatchObject([{ hash: 123, rows: 1 }]);
    });

    it('refresh removes imported sessions resolved elsewhere and choose cannot recreate them', async () => {
      const bDrafts = createDraftStore({ read: async () => ({}), write: async () => {} });
      await bDrafts.getState().activate('1');
      const b = conflictsFor(bDrafts);
      b.getState().begin([{ hash: 123, base: null, head, next: mine, fields: ['$exists'] }]);
      await bDrafts.getState().flush();
      const aDrafts = createDraftStore({
        read: async () => bDrafts.getState().drafts,
        write: async () => {},
      });
      await aDrafts.getState().activate('1');
      const a = conflictsFor(aDrafts);
      expect(a.getState().sessions[123]).toBeDefined();
      b.getState().choose(123, '$exists', 'theirs');
      expect(memory.getItem(conflictSessionKey('1', 123))).toBeNull();
      a.getState().refresh();
      expect(a.getState().sessions).toEqual({});
      a.getState().choose(123, '$exists', 'mine');
      expect(memory.getItem(conflictSessionKey('1', 123))).toBeNull();
    });

    it.each([false, true])(
      'prunes a draft-less orphan after a fresh startup read (legacy: %s)',
      async (legacy) => {
        vi.spyOn(Date, 'now').mockReturnValue(20);
        memory.setItem(
          conflictSessionKey('1', 123),
          JSON.stringify({
            hash: 123,
            base,
            head,
            mine,
            rows: { custom: null },
            ...(legacy ? {} : { storedAt: 10 }),
          }),
        );
        const drafts = createDraftStore({ read: async () => ({}), write: async () => {} });
        await drafts.getState().activate('1');
        const conflicts = conflictsFor(drafts);
        expect(conflicts.getState().open()).toEqual([]);
        expect(memory.getItem(conflictSessionKey('1', 123))).toBeNull();
      },
    );

    it('does not treat completion of an older Reload as a local discard', async () => {
      let time = 10;
      vi.spyOn(Date, 'now').mockImplementation(() => time);
      let finishRead!: (drafts: Drafts) => void;
      let started!: () => void;
      const reading = new Promise<void>((resolve) => {
        started = resolve;
      });
      let reload = false;
      const drafts = createDraftStore({
        read: async () => {
          if (!reload) return { 123: { base, next: mine } };
          started();
          return new Promise<Drafts>((resolve) => {
            finishRead = resolve;
          });
        },
        write: async () => {},
      });
      await drafts.getState().activate('1');
      const conflicts = conflictsFor(drafts);
      reload = true;
      const reloading = drafts.getState().reloadFromStorage((_ancestor, _mine, theirs) => theirs);
      await reading;
      time = 20;
      memory.setItem(
        conflictSessionKey('1', 123),
        JSON.stringify({
          hash: 123,
          base: null,
          head,
          mine,
          rows: { $exists: null },
          storedAt: time,
        }),
      );
      conflicts.getState().refresh();
      time = 30;
      finishRead({});
      await reloading;
      expect(conflicts.getState().sessions[123]).toBeDefined();
      expect(memory.getItem(conflictSessionKey('1', 123))).not.toBeNull();
    });

    it('keeps a failed draft write local through refresh, then publishes after retry', async () => {
      const write = vi.fn().mockRejectedValueOnce(new Error('Quota')).mockResolvedValue(undefined);
      const drafts = createDraftStore({ read: async () => ({}), write });
      await drafts.getState().activate('1');
      const conflicts = conflictsFor(drafts);
      conflicts.getState().begin([{ hash: 123, base: null, head, next: mine, fields: ['$exists'] }]);
      await drafts.getState().flush();
      expect(drafts.getState().error).toContain('Quota');
      expect(memory.getItem(conflictSessionKey('1', 123))).toBeNull();
      conflicts.getState().refresh();
      expect(conflicts.getState().sessions[123]?.rows.$exists).toBeNull();
      drafts.getState().retry();
      await drafts.getState().flush();
      expect(memory.getItem(conflictSessionKey('1', 123))).not.toBeNull();
    });
  });
});
});

describe("settings", () => {
describe("settings", () => {
  const editor = { id: 7, role: 'editor' };
  const make = (storage: SettingsStorage, server: ReturnType<typeof fakeServer>) =>
    createSettingsStore({
      storage,
      api: server.api,
      syncEnabled: true,
      now: () => '2026-11-02T10:00:00Z',
    });

  describe('settings store: local storage', () => {
    it('migrates the two old preference keys once and deletes them', () => {
      const { values, storage } = memoryStorage({
        [legacyToolbarKey]: 'open',
        [legacySourceKey]: 'current',
      });
      const store = make(storage, fakeServer());
      expect(store.getState().settings).toMatchObject({
        markupToolbar: 'open',
        englishSource: 'current',
      });
      // The old keys were this device's last clicks: they also become its remembered choices.
      expect(store.getState().device.remembered).toEqual({
        markupToolbar: 'open',
        englishSource: 'current',
      });
      expect(values.has(legacyToolbarKey)).toBe(false);
      expect(values.has(legacySourceKey)).toBe(false);
      expect(JSON.parse(values.get(settingsKey('anonymous'))!).settings.markupToolbar).toBe('open');
      // A second load keeps the migrated values from the new keys.
      const again = make(storage, fakeServer()).getState();
      expect(again.settings.englishSource).toBe('current');
      expect(again.device.remembered.markupToolbar).toBe('open');
    });

    it('falls back to defaults with a visible notice on corrupted data, field by field', () => {
      const broken = make(
        memoryStorage({ [settingsKey('anonymous')]: '{oops' }).storage,
        fakeServer(),
      );
      expect(broken.getState().settings).toEqual(defaultSyncedSettings);
      expect(broken.getState().notice).toMatch(/could not be read/);
      const partial = make(
        memoryStorage({
          [settingsKey('anonymous')]: JSON.stringify({
            settings: { dateFormat: 'iso', timeZone: 'Mars/Base', extra: 1 },
          }),
        }).storage,
        fakeServer(),
      );
      expect(partial.getState().settings).toEqual({ ...defaultSyncedSettings, dateFormat: 'iso' });
    });

    it('keeps device settings apart: never in the synced copy, never sent, never pending', async () => {
      const { values, storage } = memoryStorage();
      const server = fakeServer();
      const store = make(storage, server);
      await store.getState().activate(editor);
      store.getState().updateDevice({ uiScale: 125 });
      expect(JSON.parse(values.get(deviceKey)!)).toEqual({
        uiScale: 125,
        editorFontSize: null,
        theme: 'system',
        panes: {},
        compendiumScale: 100,
        touchSize: 'compact',
        remembered: {},
      });
      expect(values.get(settingsKey('7'))).not.toContain('uiScale');
      expect(store.getState().pending).toEqual([]);
      await store.getState().sync();
      expect(server.calls.put).toHaveLength(0);
      // Device settings survive a user switch and a reload.
      await store.getState().activate(null);
      expect(make(storage, fakeServer()).getState().device.uiScale).toBe(125);
    });

    it('adopts the signed-out copy once on sign-in and never shares between users', async () => {
      const { storage } = memoryStorage();
      const server = fakeServer();
      const store = make(storage, server);
      store.getState().update({ dateFormat: 'iso' });
      await store.getState().activate(editor);
      expect(store.getState().settings.dateFormat).toBe('iso');
      expect(store.getState().pending).toEqual([]);
      store.getState().update({ dateFormat: 'mdy' });
      await store.getState().activate({ id: 8, role: null });
      expect(store.getState().settings.dateFormat).toBe('iso');
      expect(store.getState().status).toBe('device');
      expect(store.getState().reason).toBe('no-role');
      await store.getState().activate(editor);
      expect(store.getState().settings.dateFormat).toBe('mdy');
    });
  });

  describe('settings store: remembered editor toggles', () => {
    it('remembers clicks per device: never pending, never synced, never prompted after a reload', async () => {
      const { values, storage } = memoryStorage();
      const server = fakeServer();
      const store = make(storage, server);
      await store.getState().activate(editor);
      store.getState().remember({ markupToolbar: 'open' });
      store.getState().remember({ englishSource: 'current' });
      expect(store.getState()).toMatchObject({ pending: [], status: 'synced' });
      expect(store.getState().settings).toEqual(defaultSyncedSettings);
      expect(JSON.parse(values.get(deviceKey)!).remembered).toEqual({
        markupToolbar: 'open',
        englishSource: 'current',
      });
      await store.getState().sync();
      store.getState().syncOnHide();
      await Promise.resolve();
      expect(server.calls.put).toHaveLength(0);
      const reloaded = make(storage, server);
      await reloaded.getState().activate(editor);
      expect(reloaded.getState()).toMatchObject({ status: 'synced', choice: null });
      expect(reloaded.getState().device.remembered.markupToolbar).toBe('open');
      // Another device (fresh storage) starts from the synced default instead.
      expect(make(memoryStorage().storage, server).getState().device.remembered).toEqual({});
    });
  });

  describe('settings store: sync', () => {
    it('applies changes at once but does not sync until asked (Settings exit)', async () => {
      const server = fakeServer();
      const store = make(memoryStorage().storage, server);
      await store.getState().activate(editor);
      store.getState().update({ timeDisplay: 'relative' });
      store.getState().update({ timeZone: 'Europe/Berlin' });
      expect(store.getState().settings).toMatchObject({
        timeDisplay: 'relative',
        timeZone: 'Europe/Berlin',
      });
      expect(store.getState().status).toBe('unsynced');
      expect(server.calls.put).toHaveLength(0);
      await store.getState().sync();
      expect(server.calls.put).toHaveLength(1);
      expect(server.remote.settings).toMatchObject({ timeDisplay: 'relative' });
      expect(store.getState()).toMatchObject({ status: 'synced', pending: [], pendingSince: null });
      await store.getState().sync();
      expect(server.calls.put).toHaveLength(1);
    });

    it('syncs edits made while the account copy was loading once it arrives, if Settings was left', async () => {
      const server = fakeServer();
      server.set({ ...defaultSyncedSettings, dateFormat: 'mdy' });
      const store = make(memoryStorage().storage, server);
      const loading = store.getState().activate(editor);
      store.getState().update({ timeZone: 'UTC' });
      await store.getState().sync();
      await loading;
      // One PUT, based on the loaded revision, carrying the account copy plus the edit.
      expect(server.calls.put).toHaveLength(1);
      expect(server.remote.settings).toMatchObject({ dateFormat: 'mdy', timeZone: 'UTC' });
      expect(store.getState().status).toBe('synced');
    });

    it('adopts the account copy on sign-in when nothing is pending', async () => {
      const server = fakeServer();
      server.set({ ...defaultSyncedSettings, dateFormat: 'mdy' });
      const store = make(memoryStorage().storage, server);
      await store.getState().activate(editor);
      expect(store.getState()).toMatchObject({ status: 'synced', choice: null });
      expect(store.getState().settings.dateFormat).toBe('mdy');
    });

    it('keeps pending changes and offers a retry when the sync fails', async () => {
      const server = fakeServer();
      const store = make(memoryStorage().storage, server);
      await store.getState().activate(editor);
      store.getState().update({ dateFormat: 'iso' });
      server.fail('network down');
      await store.getState().sync();
      expect(store.getState()).toMatchObject({
        status: 'error',
        error: 'network down',
        pending: ['dateFormat'],
      });
      server.fail('');
      await store.getState().retry();
      expect(store.getState()).toMatchObject({ status: 'synced', pending: [] });
    });

    it('asks after a reload with unsynced changes and never overwrites silently', async () => {
      const { storage } = memoryStorage();
      const server = fakeServer();
      const first = make(storage, server);
      await first.getState().activate(editor);
      first.getState().update({ dateFormat: 'iso', markupToolbar: 'open' });
      // The tab closes without leaving Settings: no sync, a pending marker on disk.
      const reloaded = make(storage, server);
      await reloaded.getState().activate(editor);
      expect(reloaded.getState().status).toBe('choice');
      expect(reloaded.getState().choice).toMatchObject({
        recovered: true,
        since: '2026-11-02T10:00:00Z',
        local: { dateFormat: 'iso', markupToolbar: 'open' },
        remote: { settings: null },
      });
      // Local changes stay applied while the user decides; nothing was sent.
      expect(reloaded.getState().settings.dateFormat).toBe('iso');
      expect(server.calls.put).toHaveLength(0);
      await reloaded.getState().sync();
      reloaded.getState().syncOnHide();
      expect(server.calls.put).toHaveLength(0);
      await reloaded.getState().keepLocal();
      expect(server.calls.put).toHaveLength(1);
      expect(server.remote.settings).toMatchObject({ dateFormat: 'iso', markupToolbar: 'open' });
      expect(reloaded.getState()).toMatchObject({ status: 'synced', choice: null, pending: [] });
      // And the next load is quiet.
      const again = make(storage, server);
      await again.getState().activate(editor);
      expect(again.getState()).toMatchObject({ status: 'synced', choice: null });
    });

    it('discards recovered changes in favour of the synced copy on request', async () => {
      const { storage } = memoryStorage();
      const server = fakeServer();
      server.set({ ...defaultSyncedSettings, dateFormat: 'mdy' });
      const first = make(storage, server);
      await first.getState().activate(editor);
      first.getState().update({ dateFormat: 'iso' });
      const reloaded = make(storage, server);
      await reloaded.getState().activate(editor);
      expect(reloaded.getState().choice?.remote.settings?.dateFormat).toBe('mdy');
      reloaded.getState().useRemote();
      expect(reloaded.getState()).toMatchObject({ status: 'synced', pending: [], choice: null });
      expect(reloaded.getState().settings.dateFormat).toBe('mdy');
      expect(server.calls.put).toHaveLength(0);
      const again = make(storage, server);
      await again.getState().activate(editor);
      expect(again.getState().choice).toBeNull();
    });

    it('clears a recovered marker quietly when the account already has the same values', async () => {
      const { storage } = memoryStorage();
      const server = fakeServer();
      const first = make(storage, server);
      await first.getState().activate(editor);
      first.getState().update({ dateFormat: 'iso' });
      // A best-effort keepalive sync reached the server, but the page died before the reply.
      server.set({ ...defaultSyncedSettings, dateFormat: 'iso' });
      const reloaded = make(storage, server);
      await reloaded.getState().activate(editor);
      expect(reloaded.getState()).toMatchObject({ status: 'synced', choice: null, pending: [] });
    });

    it('shows both copies when another device synced first and lets the user choose', async () => {
      const server = fakeServer();
      const store = make(memoryStorage().storage, server);
      await store.getState().activate(editor);
      store.getState().update({ timeZone: 'UTC' });
      server.set({ ...defaultSyncedSettings, timeZone: 'Asia/Tokyo' });
      await store.getState().sync();
      expect(store.getState().status).toBe('choice');
      expect(store.getState().choice).toMatchObject({
        recovered: false,
        local: { timeZone: 'UTC' },
        remote: { settings: { timeZone: 'Asia/Tokyo' } },
      });
      expect(server.remote.settings?.timeZone).toBe('Asia/Tokyo');
      await store.getState().keepLocal();
      expect(server.remote.settings?.timeZone).toBe('UTC');
      expect(store.getState()).toMatchObject({ status: 'synced', choice: null });
    });

    it('syncs on tab hide only for edits made during this visit, with keepalive', async () => {
      const server = fakeServer();
      const store = make(memoryStorage().storage, server);
      await store.getState().activate(editor);
      store.getState().syncOnHide();
      expect(server.calls.put).toHaveLength(0);
      store.getState().update({ englishSource: 'current' });
      store.getState().syncOnHide();
      await Promise.resolve();
      expect(server.calls.put).toEqual([
        expect.objectContaining({
          keepalive: true,
          settings: expect.objectContaining({ englishSource: 'current' }),
        }),
      ]);
    });

    it('uploads a signed-in copy only on exit when the account has none yet', async () => {
      const { storage } = memoryStorage({
        [settingsKey('anonymous')]: JSON.stringify({ settings: { dateFormat: 'iso' } }),
      });
      const server = fakeServer();
      const store = make(storage, server);
      await store.getState().activate(editor);
      expect(server.calls.put).toHaveLength(0);
      await store.getState().sync();
      expect(server.remote.settings?.dateFormat).toBe('iso');
    });

    it('never calls the API for signed-out users or when sync is not configured', async () => {
      const server = fakeServer();
      const store = createSettingsStore({
        storage: memoryStorage().storage,
        api: server.api,
        syncEnabled: false,
      });
      await store.getState().activate(editor);
      store.getState().update({ dateFormat: 'iso' });
      await store.getState().sync();
      expect(store.getState()).toMatchObject({ status: 'device', reason: 'no-api', pending: [] });
      const signedOut = make(memoryStorage().storage, server);
      await signedOut.getState().activate(null);
      signedOut.getState().update({ dateFormat: 'iso' });
      await signedOut.getState().sync();
      expect(server.calls).toEqual({ get: 0, put: [] });
    });
  });

  describe('settings store: Settings exit, tab hide and late responses', () => {
    const ticks = async () => {
      for (let tick = 0; tick < 20; tick++) await Promise.resolve();
    };

    it('never syncs on tab hide while Settings is open, but does for leftovers after leaving', async () => {
      const { values, storage } = memoryStorage();
      const server = fakeServer();
      const store = make(storage, server);
      await store.getState().activate(editor);
      store.getState().enterSettings();
      store.getState().update({ dateFormat: 'iso' });
      store.getState().syncOnHide();
      await ticks();
      expect(server.calls.put).toHaveLength(0);
      // A close now relies on the persisted marker and the next-load prompt.
      expect(JSON.parse(values.get(settingsKey('7'))!).pending).toEqual(['dateFormat']);
      server.fail('offline');
      await store.getState().leaveSettings();
      expect(store.getState()).toMatchObject({ status: 'error', pending: ['dateFormat'] });
      server.fail('');
      store.getState().syncOnHide();
      await ticks();
      expect(server.calls.put.at(-1)).toMatchObject({ keepalive: true });
      expect(store.getState()).toMatchObject({ status: 'synced', pending: [] });
    });

    it('queues an exit made while a sync is in flight and sends the latest state after it settles', async () => {
      const server = fakeServer();
      const store = make(memoryStorage().storage, server);
      await store.getState().activate(editor);
      store.getState().enterSettings();
      store.getState().update({ dateFormat: 'iso' });
      server.hold();
      const first = store.getState().leaveSettings();
      store.getState().enterSettings();
      store.getState().update({ timeDisplay: 'date' });
      await store.getState().leaveSettings();
      expect(server.calls.put).toHaveLength(1);
      await server.release();
      await first;
      expect(server.calls.put).toHaveLength(2);
      // Based on the first PUT's answer, so no false conflict.
      expect(server.calls.put[1].revision).toBe('1'.padStart(40, 'a'));
      expect(server.remote.settings).toMatchObject({ dateFormat: 'iso', timeDisplay: 'date' });
      expect(store.getState()).toMatchObject({ status: 'synced', pending: [], choice: null });
    });

    it('does not send edits made while back on Settings when the earlier sync settles', async () => {
      const server = fakeServer();
      const store = make(memoryStorage().storage, server);
      await store.getState().activate(editor);
      store.getState().enterSettings();
      store.getState().update({ dateFormat: 'iso' });
      server.hold();
      const first = store.getState().leaveSettings();
      store.getState().enterSettings();
      store.getState().update({ timeDisplay: 'date' });
      await server.release();
      await first;
      expect(server.calls.put).toHaveLength(1);
      expect(store.getState()).toMatchObject({ status: 'unsynced', pending: ['timeDisplay'] });
      await store.getState().leaveSettings();
      expect(server.calls.put).toHaveLength(2);
      expect(store.getState()).toMatchObject({ status: 'synced', pending: [] });
    });

    it('ends in the not-synced error state, changes kept, when the queued sync fails too', async () => {
      const server = fakeServer();
      const store = make(memoryStorage().storage, server);
      await store.getState().activate(editor);
      store.getState().enterSettings();
      store.getState().update({ dateFormat: 'iso' });
      server.hold();
      const first = store.getState().leaveSettings();
      store.getState().enterSettings();
      store.getState().update({ timeDisplay: 'date' });
      await store.getState().leaveSettings();
      server.fail('server answered HTTP 503');
      await server.release();
      await first;
      expect(server.calls.put).toHaveLength(2);
      expect(store.getState()).toMatchObject({
        status: 'error',
        error: 'server answered HTTP 503',
        pending: ['dateFormat', 'timeDisplay'],
      });
    });

    it('ignores a late response from before a reactivation', async () => {
      const { storage } = memoryStorage();
      const server = fakeServer();
      const store = make(storage, server);
      await store.getState().activate(editor);
      store.getState().enterSettings();
      store.getState().update({ dateFormat: 'iso' });
      server.hold();
      const first = store.getState().leaveSettings();
      // Same user reactivated (e.g. login re-checked) while the PUT is still out: the pending
      // marker is recovered and needs a choice.
      await store.getState().activate(editor);
      expect(store.getState()).toMatchObject({ status: 'choice', revision: null });
      expect(store.getState().choice?.recovered).toBe(true);
      // The old PUT now succeeds on the server, but its answer must not clear the choice.
      await server.release();
      await first;
      expect(store.getState()).toMatchObject({
        status: 'choice',
        revision: null,
        pending: ['dateFormat'],
      });
      expect(store.getState().choice?.recovered).toBe(true);
      store.getState().update({ timeZone: 'UTC' });
      store.getState().syncOnHide();
      await ticks();
      expect(server.calls.put).toHaveLength(1);
    });
  });

  describe('settings store: two tabs', () => {
    it('preserves another tab pending edit and recovery marker when a delayed GET finishes', async () => {
      const { storage, values } = memoryStorage();
      const server = fakeServer({ settings: { ...defaultSyncedSettings }, revision: 'r1' });
      const a = make(storage, server);
      await a.getState().activate(editor);
      let release!: (remote: typeof server.remote) => void;
      const b = createSettingsStore({
        storage,
        syncEnabled: true,
        api: {
          ...server.api,
          get: () =>
            new Promise((resolve) => {
              release = resolve;
            }),
        },
      });
      const loading = b.getState().activate(editor);
      a.getState().enterSettings();
      a.getState().update({ dateFormat: 'iso' });
      const marker = a.getState().pendingSince;
      release({ settings: { ...defaultSyncedSettings }, revision: 'r1' });
      await loading;
      expect(JSON.parse(values.get(settingsKey('7'))!)).toMatchObject({
        settings: { dateFormat: 'iso' },
        pending: ['dateFormat'],
        pendingSince: marker,
      });
      // A live tab's edit is imported as pending, not as an "earlier visit" prompt.
      expect(b.getState()).toMatchObject({
        status: 'unsynced',
        choice: null,
        pending: ['dateFormat'],
        settings: { dateFormat: 'iso' },
      });
      b.getState().syncOnHide();
      expect(server.calls.put).toHaveLength(0);
      const reloaded = make(storage, server);
      await reloaded.getState().activate(editor);
      expect(reloaded.getState()).toMatchObject({
        status: 'choice',
        choice: { recovered: true, local: { dateFormat: 'iso' } },
      });
    });

    it('reconciles disjoint and same-field edits before writing even without storage events', async () => {
      const { storage, values } = memoryStorage();
      const server = fakeServer({ settings: { ...defaultSyncedSettings }, revision: 'r1' });
      const a = make(storage, server);
      const b = make(storage, server);
      await a.getState().activate(editor);
      await b.getState().activate(editor);
      a.getState().update({ dateFormat: 'iso' });
      b.getState().update({ timeZone: 'UTC' });
      a.getState().update({ dateFormat: 'mdy' });
      const copy = JSON.parse(values.get(settingsKey('7'))!);
      expect(copy.settings).toMatchObject({ dateFormat: 'mdy', timeZone: 'UTC' });
      expect(copy.pending.sort()).toEqual(['dateFormat', 'timeZone']);
      b.getState().update({ dateFormat: 'dmy' });
      expect(JSON.parse(values.get(settingsKey('7'))!).settings).toMatchObject({
        dateFormat: 'dmy',
        timeZone: 'UTC',
      });
    });

    it('reacts to storage events without writing or uploading the other tab edits', async () => {
      const { storage, values } = memoryStorage();
      const listeners: ((key: string | null) => void)[] = [];
      const server = fakeServer({ settings: { ...defaultSyncedSettings }, revision: 'r1' });
      const a = make(storage, server);
      const b = make(
        {
          ...storage,
          subscribe: (listener) => {
            listeners.push(listener);
          },
        },
        server,
      );
      await a.getState().activate(editor);
      await b.getState().activate(editor);
      a.getState().update({ dateFormat: 'iso' });
      const raw = values.get(settingsKey('7'));
      listeners.forEach((listener) => listener(settingsKey('8')));
      expect(b.getState().settings.dateFormat).toBe('auto');
      listeners.forEach((listener) => listener(settingsKey('7')));
      expect(b.getState()).toMatchObject({
        settings: { dateFormat: 'iso' },
        pending: ['dateFormat'],
        status: 'unsynced',
        choice: null,
      });
      expect(values.get(settingsKey('7'))).toBe(raw);
      expect(server.calls.put).toHaveLength(0);
    });

    it('does not clear a pending marker when a tab temporarily has no sync access', async () => {
      const { storage, values } = memoryStorage();
      const server = fakeServer({ settings: { ...defaultSyncedSettings }, revision: 'r1' });
      const a = make(storage, server);
      await a.getState().activate(editor);
      a.getState().update({ dateFormat: 'iso' });
      const b = make(storage, server);
      await b.getState().activate({ ...editor, role: null });
      b.getState().update({ timeZone: 'UTC' });
      expect(JSON.parse(values.get(settingsKey('7'))!)).toMatchObject({
        settings: { dateFormat: 'iso', timeZone: 'UTC' },
        pending: ['dateFormat'],
        pendingSince: a.getState().pendingSince,
      });
    });

    it('clears a stale recovery choice after the other tab acknowledges pending settings', async () => {
      const { storage } = memoryStorage();
      const listeners: ((key: string | null) => void)[] = [];
      const server = fakeServer({ settings: { ...defaultSyncedSettings }, revision: 'r1' });
      const a = make(storage, server);
      const b = make(
        {
          ...storage,
          subscribe: (listener) => {
            listeners.push(listener);
          },
        },
        server,
      );
      await a.getState().activate(editor);
      await b.getState().activate(editor);
      a.getState().update({ dateFormat: 'iso' });
      listeners.forEach((listener) => listener(settingsKey('7')));
      expect(b.getState().status).toBe('unsynced');
      await a.getState().sync();
      listeners.forEach((listener) => listener(settingsKey('7')));
      expect(b.getState()).toMatchObject({ status: 'synced', choice: null, pending: [] });
      b.getState().update({ timeZone: 'UTC' });
      await b.getState().sync();
      expect(server.calls.put).toHaveLength(2);
    });

    it('keeps edits made in another tab while a PUT is in flight', async () => {
      const { storage, values } = memoryStorage();
      const server = fakeServer({ settings: { ...defaultSyncedSettings }, revision: null });
      const a = make(storage, server);
      const b = make(storage, server);
      await a.getState().activate(editor);
      await b.getState().activate(editor);
      a.getState().update({ dateFormat: 'iso' });
      server.hold();
      const sending = a.getState().sync();
      b.getState().update({ dateFormat: 'mdy', timeZone: 'UTC' });
      await server.release();
      await sending;
      expect(JSON.parse(values.get(settingsKey('7'))!)).toMatchObject({
        settings: { dateFormat: 'mdy', timeZone: 'UTC' },
        pending: ['dateFormat', 'timeZone'],
      });
      expect(a.getState()).toMatchObject({ status: 'unsynced', choice: null });
      expect(server.calls.put).toHaveLength(1);
      const reloaded = make(storage, server);
      await reloaded.getState().activate(editor);
      expect(reloaded.getState().choice?.recovered).toBe(true);
    });

    it('drops a GET that finished after another tab synced newer settings and asks again', async () => {
      const { storage } = memoryStorage();
      const server = fakeServer({ settings: { ...defaultSyncedSettings }, revision: 'r1' });
      const a = make(storage, server);
      await a.getState().activate(editor);
      const stale = { settings: { ...defaultSyncedSettings }, revision: 'r1' };
      let release!: (remote: typeof stale) => void;
      let gets = 0;
      const b = createSettingsStore({
        storage,
        syncEnabled: true,
        api: {
          ...server.api,
          get: () =>
            gets++ === 0
              ? new Promise((resolve) => {
                  release = resolve;
                })
              : server.api.get(),
        },
      });
      const loading = b.getState().activate(editor);
      a.getState().update({ dateFormat: 'iso' });
      await a.getState().sync();
      release(stale);
      await loading;
      expect(gets).toBe(2);
      expect(b.getState().settings.dateFormat).toBe('iso');
      expect(b.getState().revision).toBe(server.remote.revision);
      // The first tab keeps its saved value and is not pushed into a conflict.
      a.getState().update({ timeZone: 'UTC' });
      await a.getState().sync();
      expect(a.getState()).toMatchObject({
        status: 'synced',
        choice: null,
        settings: { dateFormat: 'iso', timeZone: 'UTC' },
      });
      expect(server.remote.settings).toMatchObject({ dateFormat: 'iso', timeZone: 'UTC' });
    });

    it('never offers an out-of-date account copy because another open tab has pending edits', async () => {
      const { storage } = memoryStorage();
      const server = fakeServer({ settings: { ...defaultSyncedSettings }, revision: 'r1' });
      const a = make(storage, server);
      const b = make(storage, server);
      await a.getState().activate(editor);
      await b.getState().activate(editor);
      b.getState().update({ timeZone: 'UTC' });
      server.hold();
      const sending = b.getState().sync();
      a.getState().update({ dateFormat: 'iso' });
      await server.release();
      await sending;
      expect(a.getState().choice).toBeNull();
      expect(b.getState().choice).toBeNull();
      expect(a.getState()).toMatchObject({
        status: 'unsynced',
        settings: { dateFormat: 'iso', timeZone: 'UTC' },
      });
      await a.getState().sync();
      expect(a.getState().status).toBe('synced');
      expect(server.remote.settings).toMatchObject({ dateFormat: 'iso', timeZone: 'UTC' });
    });
  });

  describe('interface scale device preference', () => {
    const scaleOf = (device: Record<string, unknown>) =>
      make(memoryStorage({ [deviceKey]: JSON.stringify(device) }).storage, fakeServer()).getState()
        .device.uiScale;
    it('defaults to the design size and carries the old Large text setting over', () => {
      expect(scaleOf({})).toBe(100);
      expect(scaleOf({ textSize: 'default' })).toBe(100);
      expect(scaleOf({ textSize: 'large' })).toBe(115);
      expect(scaleOf({ uiScale: 90, textSize: 'large' })).toBe(90);
    });
    it.each([
      [70, 75],
      [150, 125],
    ])('clamps a saved scale of %i percent to %i percent', (uiScale, expected) => {
      expect(scaleOf({ uiScale })).toBe(expected);
    });
    it('rounds a fractional scale and recovers from junk', () => {
      expect(scaleOf({ uiScale: 112.4 })).toBe(112);
      expect(scaleOf({ uiScale: 'big' })).toBe(100);
      expect(scaleOf({ uiScale: null })).toBe(100);
    });
  });
});


describe("settings.review", () => {
  it('does not let an old recovery choice erase a newer synced value and another tab pending edit', async () => {
    const { storage, values } = memoryStorage();
    const server = fakeServer({ settings: { ...defaultSyncedSettings }, revision: 'r1' });
    const make = () => createSettingsStore({ storage, api: server.api, syncEnabled: true });
    const a = make();
    await a.getState().activate({ id: 7, role: 'editor' });
    a.getState().update({ dateFormat: 'iso' });
    const b = make();
    await b.getState().activate({ id: 7, role: 'editor' });
    expect(b.getState().choice?.remote.revision).toBe('r1');
    await a.getState().sync();
    a.getState().update({ timeZone: 'UTC' });
    // Both writes can precede B processing storage events. useRemote reconciles itself.
    b.getState().useRemote();
    expect(JSON.parse(values.get(settingsKey('7'))!)).toMatchObject({
      settings: { dateFormat: 'iso', timeZone: 'UTC' },
      pending: ['timeZone'],
      revision: server.remote.revision,
    });
  });

  for (const action of ['useRemote', 'keepLocal'] as const) {
    it(`${action} invalidates an obsolete choice without sending or losing newer pending fields`, async () => {
      const { storage, values } = memoryStorage();
      const server = fakeServer({ settings: { ...defaultSyncedSettings }, revision: 'r1' });
      const make = () => createSettingsStore({ storage, api: server.api, syncEnabled: true });
      const a = make();
      await a.getState().activate({ id: 7, role: 'editor' });
      a.getState().update({ dateFormat: 'iso' });
      const b = make();
      await b.getState().activate({ id: 7, role: 'editor' });
      await a.getState().sync();
      a.getState().update({ timeZone: 'UTC' });
      const before = values.get(settingsKey('7'));
      await b.getState()[action]();
      expect(b.getState().choice).toBeNull();
      expect(values.get(settingsKey('7'))).toBe(before);
      expect(server.calls.put).toHaveLength(1);
    });

    for (const editInChoiceTab of [false, true]) {
      it(`${action} preserves edits after the choice in ${editInChoiceTab ? 'this' : 'another'} tab`, async () => {
        const { storage, values } = memoryStorage();
        const server = fakeServer({ settings: { ...defaultSyncedSettings }, revision: 'r1' });
        const make = () => createSettingsStore({ storage, api: server.api, syncEnabled: true });
        const a = make();
        await a.getState().activate({ id: 7, role: 'editor' });
        a.getState().update({ dateFormat: 'iso' });
        const b = make();
        await b.getState().activate({ id: 7, role: 'editor' });
        (editInChoiceTab ? b : a).getState().update({ timeZone: 'UTC', dateFormat: 'dmy' });
        await b.getState()[action]();
        expect(JSON.parse(values.get(settingsKey('7'))!)).toMatchObject({
          settings: { dateFormat: 'dmy', timeZone: 'UTC' },
          pending: action === 'useRemote' ? ['dateFormat', 'timeZone'] : [],
        });
        if (action === 'useRemote') {
          expect(b.getState().pendingSince).not.toBeNull();
          const reloaded = make();
          await reloaded.getState().activate({ id: 7, role: 'editor' });
          expect(reloaded.getState().choice?.recovered).toBe(true);
        }
      });
    }
  }

  it('does not persist an old PUT response over a newer tab acknowledgement', async () => {
    const { storage, values } = memoryStorage();
    const server = fakeServer({ settings: { ...defaultSyncedSettings }, revision: 'r1' });
    let release!: () => void;
    const a = createSettingsStore({
      storage,
      syncEnabled: true,
      api: {
        ...server.api,
        async put(...args) {
          const response = await server.api.put(...args);
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return response;
        },
      },
    });
    await a.getState().activate({ id: 7, role: 'editor' });
    a.getState().update({ dateFormat: 'iso' });
    const sending = a.getState().sync();
    await Promise.resolve();
    const b = createSettingsStore({ storage, api: server.api, syncEnabled: true });
    await b.getState().activate({ id: 7, role: 'editor' });
    b.getState().update({ timeZone: 'UTC' });
    await b.getState().sync();
    b.getState().update({ dateFormat: 'dmy' });
    const before = values.get(settingsKey('7'));
    release();
    await sending;
    expect(values.get(settingsKey('7'))).toBe(before);
    expect(a.getState()).toMatchObject({
      revision: server.remote.revision,
      pending: ['dateFormat'],
      settings: { dateFormat: 'dmy', timeZone: 'UTC' },
    });
  });
});


describe("settings.account", () => {
  const editor = { id: 7, role: 'editor' };
  const moved = {
    editorFont: 'jetbrains-mono',
    suggestAccept: 'tab',
    finderWheel: 'groups',
    worklistStepping: false,
  } as const;
  const old = {
    dateFormat: 'iso',
    timeDisplay: 'datetime',
    timeZone: 'UTC',
    markupToolbar: 'open',
    englishSource: 'current',
  } as const;
  const stored = (settings: unknown) =>
    JSON.stringify({ settings, revision: 'r1', pending: [], pendingSince: null });
  const make = (
    storage: ReturnType<typeof memoryStorage>['storage'],
    server = fakeServer(),
    syncEnabled = true,
  ) => createSettingsStore({ storage, api: server.api, syncEnabled });

  describe('account editor preferences', () => {
    it('fills new defaults for old payloads, round-trips new payloads, and rejects unknown or invalid keys', () => {
      expect(syncedSettingsSchema.parse(old)).toEqual({ ...serverDefaults, ...old });
      const settings = { ...serverDefaults, ...moved };
      expect(syncedSettingsSchema.parse(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
      expect(syncedSettingsSchema.safeParse({ ...settings, extra: true }).success).toBe(false);
      expect(syncedSettingsSchema.safeParse({ ...settings, worklistStepping: 'off' }).success).toBe(
        false,
      );
    });

    for (const action of ['useRemote', 'keepLocal'] as const) {
      it(`seeds the existing scope once, offers a choice, and persists ${action}`, async () => {
        const { storage, values } = memoryStorage({
          [deviceKey]: JSON.stringify({ ...moved, editorFontSize: 18, uiScale: 120 }),
          [settingsKey('7')]: stored(old),
        });
        const server = fakeServer({
          settings: { ...defaultSyncedSettings, ...old, dateFormat: 'dmy' },
          revision: 'r1',
        });
        const store = make(storage, server);
        await store.getState().activate(editor);
        expect(store.getState().settings).toMatchObject(moved);
        expect(store.getState().status).toBe('choice');
        expect(server.calls.put).toHaveLength(0);
        expect(store.getState().choice?.local).toMatchObject(moved);
        await store.getState()[action]();
        const wanted = action === 'keepLocal' ? moved : server.remote.settings!;
        expect(store.getState().settings).toMatchObject(wanted);
        expect(store.getState().device).toMatchObject({ editorFontSize: 18, uiScale: 120 });
        expect(JSON.parse(values.get(settingsKey('7'))!).pending).toEqual([]);
        const again = make(storage, server);
        await again.getState().activate(editor);
        expect(again.getState().status).toBe('synced');
        expect(again.getState().settings).toMatchObject(wanted);
      });
    }

    it('keeps explicit account-local fields instead of re-seeding them from legacy device data', async () => {
      const { storage } = memoryStorage({
        [deviceKey]: JSON.stringify(moved),
        [settingsKey('7')]: stored(defaultSyncedSettings),
      });
      const server = fakeServer({ settings: defaultSyncedSettings, revision: 'r1' });
      const store = make(storage, server);
      await store.getState().activate(editor);
      expect(store.getState().settings).toEqual(defaultSyncedSettings);
      expect(store.getState().choice).toBeNull();
    });

    it('retains legacy seeds for another existing account after a device-only write and reload', async () => {
      const { storage } = memoryStorage({
        [deviceKey]: JSON.stringify(moved),
        [settingsKey('8')]: stored(old),
      });
      const store = make(storage);
      store.getState().updateDevice({ theme: 'dark' });
      const again = make(storage);
      await again.getState().activate({ id: 8, role: null });
      expect(again.getState().settings).toMatchObject(moved);
    });

    for (const syncEnabled of [false, true]) {
      it(`persists all four locally while signed out, sync enabled=${syncEnabled}`, async () => {
        const { storage } = memoryStorage();
        const server = fakeServer();
        const store = make(storage, server, syncEnabled);
        store.getState().update(moved);
        await store.getState().leaveSettings();
        expect(server.calls.put).toHaveLength(0);
        expect(make(storage, server, syncEnabled).getState().settings).toMatchObject(moved);
        expect(store.getState().device).not.toHaveProperty('editorFont');
      });
    }

    it('syncs each change on Settings exit, reloads, reaches a second profile, and survives sign-out/in', async () => {
      const { storage } = memoryStorage();
      const server = fakeServer();
      const store = make(storage, server);
      await store.getState().activate(editor);
      store.getState().enterSettings();
      for (const [key, value] of Object.entries(moved)) store.getState().update({ [key]: value });
      expect(server.calls.put).toHaveLength(0);
      await store.getState().leaveSettings();
      expect(server.remote.settings).toMatchObject(moved);
      const again = make(storage, server);
      await again.getState().activate(editor);
      expect(again.getState().settings).toMatchObject(moved);
      const other = make(memoryStorage().storage, server);
      await other.getState().activate(editor);
      expect(other.getState().settings).toMatchObject(moved);
      await store.getState().activate(null);
      await store.getState().activate(editor);
      expect(store.getState().settings).toMatchObject(moved);
    });
  });
});


describe("settings.compendiumScale", () => {
  const make = (storage: SettingsStorage) =>
    createSettingsStore({
      storage,
      api: fakeServer().api,
      syncEnabled: true,
      now: () => '2026-11-03T10:00:00Z',
    });
  const scaleOf = (raw: unknown) =>
    make(memoryStorage({ [deviceKey]: JSON.stringify({ compendiumScale: raw }) }).storage).getState()
      .device.compendiumScale;

  describe('device Compendium scale', () => {
    it('is 70 to 150 in steps of 10, defaulting to the natural size', () => {
      expect([...compendiumScales]).toEqual([70, 80, 90, 100, 110, 120, 130, 140, 150]);
      expect(defaultCompendiumScale).toBe(100);
      expect(make(memoryStorage().storage).getState().device.compendiumScale).toBe(100);
    });

    it('recovers field by field from a missing, corrupt or out-of-range value', () => {
      for (const bad of [undefined, null, 'big', {}, [], true, Number.NaN])
        expect(scaleOf(bad)).toBe(100);
      expect(
        make(memoryStorage({ [deviceKey]: '{not json' }).storage).getState().device,
      ).toMatchObject({ compendiumScale: 100, theme: 'system' });
      expect(scaleOf(10)).toBe(70);
      expect(scaleOf(-5)).toBe(70);
      expect(scaleOf(500)).toBe(150);
      expect(scaleOf(Number.POSITIVE_INFINITY)).toBe(100);
      expect(scaleOf(84)).toBe(80);
      expect(scaleOf(85)).toBe(90);
      expect(normalizeCompendiumScale(90)).toBe(90);
    });

    it('keeps the other device fields when only the scale is invalid', () => {
      const { storage } = memoryStorage({
        [deviceKey]: JSON.stringify({
          theme: 'light',
          editorFont: 'fira-code',
          compendiumScale: 'x',
        }),
      });
      expect(make(storage).getState().device).toMatchObject({
        theme: 'light',
        compendiumScale: 100,
      });
    });

    it('saves on this device only, survives a reload, and resets with the pane widths', () => {
      const { storage, values } = memoryStorage();
      const store = make(storage);
      store.getState().updateDevice({ compendiumScale: 150 });
      expect(JSON.parse(values.get(deviceKey)!).compendiumScale).toBe(150);
      expect(store.getState().pending).toEqual([]);
      expect(make(storage).getState().device.compendiumScale).toBe(150);
      expect(store.getState().resetPaneWidths()).toBe(true);
      expect(store.getState().device.compendiumScale).toBe(100);
      expect(JSON.parse(values.get(deviceKey)!).compendiumScale).toBe(100);
      expect(make(storage).getState().device.compendiumScale).toBe(100);
    });
  });

  describe('device Compendium cell backgrounds', () => {
    const surfaceOf = (remembered: unknown) =>
      make(memoryStorage({ [deviceKey]: JSON.stringify({ remembered }) }).storage).getState().device
        .remembered.compendiumSurface;

    it('are not chosen until the user picks one (the sheet colours show)', () => {
      expect(surfaceOf({})).toBeUndefined();
      expect(make(memoryStorage().storage).getState().device.remembered).toEqual({});
    });

    it('remembers the choice per device and recovers from a corrupt value', () => {
      expect(surfaceOf({ compendiumSurface: 'editor' })).toBe('editor');
      expect(surfaceOf({ compendiumSurface: 'sheet' })).toBe('sheet');
      for (const bad of ['dark', 3, null, {}, true])
        expect(surfaceOf({ compendiumSurface: bad })).toBeUndefined();
      const { storage, values } = memoryStorage();
      const store = make(storage);
      store.getState().remember({ compendiumSurface: 'editor' });
      expect(JSON.parse(values.get(deviceKey)!).remembered.compendiumSurface).toBe('editor');
      expect(store.getState().pending).toEqual([]);
      expect(make(storage).getState().device.remembered.compendiumSurface).toBe('editor');
    });

    it('is not undone by resetting the pane widths (only the zoom is)', () => {
      const store = make(memoryStorage().storage);
      store.getState().remember({ compendiumSurface: 'editor' });
      store.getState().resetPaneWidths();
      expect(store.getState().device.remembered.compendiumSurface).toBe('editor');
    });
  });
});


describe("settings.englishPane", () => {
  const make = (storage: SettingsStorage) =>
    createSettingsStore({
      storage,
      api: fakeServer().api,
      syncEnabled: true,
      now: () => '2026-11-14T10:00:00Z',
    });
  const rememberedOf = (remembered: unknown) =>
    make(memoryStorage({ [deviceKey]: JSON.stringify({ remembered }) }).storage).getState().device
      .remembered;

  it("keeps the translate-mode English pane's version and Raw picks on this device, never synced", () => {
    const { storage, values } = memoryStorage();
    const store = make(storage);
    store.getState().remember({ englishVersion: 'base', englishRaw: true });
    expect(JSON.parse(values.get(deviceKey)!).remembered).toMatchObject({
      englishVersion: 'base',
      englishRaw: true,
    });
    expect(store.getState().pending).toEqual([]);
    // A reload reads both back.
    expect(make(storage).getState().device.remembered).toMatchObject({
      englishVersion: 'base',
      englishRaw: true,
    });
    store.getState().remember({ englishRaw: false });
    expect(make(storage).getState().device.remembered).toMatchObject({
      englishVersion: 'base',
      englishRaw: false,
    });
    for (const bad of ['raw', 3, null, {}])
      expect(rememberedOf({ englishVersion: bad, englishRaw: bad })).toEqual({});
    expect(rememberedOf({ englishVersion: 'compare' }).englishVersion).toBe('compare');
  });
});


describe("settings.finderWheel", () => {
  const make = (storage: SettingsStorage) =>
    createSettingsStore({
      storage,
      api: fakeServer().api,
      syncEnabled: true,
      now: () => '2026-11-09T10:00:00Z',
    });
  const wheelOf = (raw: unknown) =>
    make(memoryStorage({ [deviceKey]: JSON.stringify({ finderWheel: raw }) }).storage).getState()
      .settings.finderWheel;

  describe('account finder wheel', () => {
    it('defaults to Shift stepping entries', () => {
      expect(make(memoryStorage().storage).getState().settings.finderWheel).toBe('entries');
    });

    it('keeps a stored swap and recovers from anything else field by field', () => {
      expect(wheelOf('groups')).toBe('groups');
      expect(wheelOf('entries')).toBe('entries');
      for (const bad of [undefined, null, 'alt', 1, {}, []]) expect(wheelOf(bad)).toBe('entries');
    });

    it('is saved locally in the synced copy', () => {
      const { storage, values } = memoryStorage();
      const store = make(storage);
      store.getState().update({ finderWheel: 'groups' });
      expect(JSON.parse(values.get(settingsKey('anonymous'))!).settings.finderWheel).toBe('groups');
      expect('finderWheel' in store.getState().device).toBe(false);
    });
  });
});


describe("settings.suggestAccept", () => {
  const make = (storage: SettingsStorage) =>
    createSettingsStore({
      storage,
      api: fakeServer().api,
      syncEnabled: true,
      now: () => '2026-11-03T10:00:00Z',
    });
  const acceptOf = (raw: unknown) =>
    make(memoryStorage({ [deviceKey]: JSON.stringify({ suggestAccept: raw }) }).storage).getState()
      .settings.suggestAccept;

  describe('account suggestion-chip accept key', () => {
    it('defaults to Enter', () => {
      expect(make(memoryStorage().storage).getState().settings.suggestAccept).toBe('enter');
    });

    it('keeps a stored Tab and recovers from anything else field by field', () => {
      expect(acceptOf('tab')).toBe('tab');
      expect(acceptOf('enter')).toBe('enter');
      for (const bad of [undefined, null, 'space', 3, {}, []]) expect(acceptOf(bad)).toBe('enter');
      const { storage } = memoryStorage({
        [deviceKey]: JSON.stringify({ theme: 'light', suggestAccept: 'x', compendiumScale: 80 }),
      });
      expect(make(storage).getState().device).toMatchObject({
        theme: 'light',
        compendiumScale: 80,
      });
    });

    it('is saved locally in the synced copy', () => {
      const { storage, values } = memoryStorage();
      const store = make(storage);
      store.getState().update({ suggestAccept: 'tab' });
      expect(JSON.parse(values.get(settingsKey('anonymous'))!).settings.suggestAccept).toBe('tab');
      expect('suggestAccept' in store.getState().device).toBe(false);
    });

    it('is not changed by resetting the pane widths', () => {
      const store = make(memoryStorage().storage);
      store.getState().update({ suggestAccept: 'tab' });
      store.getState().resetPaneWidths();
      expect(store.getState().settings.suggestAccept).toBe('tab');
    });
  });
});


describe("the removed setting symbolReveal", () => {
  const editor = { id: 7, role: 'editor' };
  const old = { ...defaultSyncedSettings, editorFont: 'fira-code', symbolReveal: 'caret' } as const;
  const make = (
    storage: ReturnType<typeof memoryStorage>['storage'],
    server = fakeServer({ settings: { ...defaultSyncedSettings, editorFont: 'fira-code' }, revision: 'r1' }),
  ) => createSettingsStore({ storage, api: server.api, syncEnabled: true });

  it('is ignored in every stored copy, and the other settings load', async () => {
    const { storage, values } = memoryStorage({
      [deviceKey]: JSON.stringify({ theme: 'light', symbolReveal: 'caret' }),
      [settingsKey('anonymous')]: JSON.stringify({ settings: old, revision: null, pending: [], pendingSince: null }),
      [settingsKey('7')]: JSON.stringify({ settings: old, revision: 'r1', pending: ['symbolReveal'], pendingSince: '2026-12-01T00:00:00Z' }),
    });
    const server = fakeServer({ settings: { ...defaultSyncedSettings, editorFont: 'fira-code' }, revision: 'r1' });
    const store = make(storage, server);
    expect(store.getState().settings.editorFont).toBe('fira-code');
    expect(store.getState().settings).not.toHaveProperty('symbolReveal');
    expect(store.getState().device.theme).toBe('light');
    await store.getState().activate(editor);
    // A change of the old setting that never synced asks nothing and sends nothing.
    expect(store.getState()).toMatchObject({ status: 'synced', choice: null, pending: [] });
    expect(server.calls.put).toHaveLength(0);
    store.getState().update({ dateFormat: 'iso' });
    await store.getState().leaveSettings();
    expect(server.calls.put[0]!.settings).toEqual({ ...defaultSyncedSettings, editorFont: 'fira-code', dateFormat: 'iso' });
    expect(JSON.parse(values.get(settingsKey('7'))!).settings).not.toHaveProperty('symbolReveal');
  });
});


describe("settings.worklistStepping", () => {
  const make = (storage: SettingsStorage) =>
    createSettingsStore({
      storage,
      api: fakeServer().api,
      syncEnabled: true,
      now: () => '2026-11-14T10:00:00Z',
    });
  const steppingOf = (raw: unknown) =>
    make(memoryStorage({ [deviceKey]: JSON.stringify({ worklistStepping: raw }) }).storage).getState()
      .settings.worklistStepping;

  describe('account worklist stepping', () => {
    it('is on by default', () => {
      expect(make(memoryStorage().storage).getState().settings.worklistStepping).toBe(true);
    });

    it('keeps a stored choice and recovers from anything else field by field', () => {
      expect(steppingOf(false)).toBe(false);
      expect(steppingOf(true)).toBe(true);
      for (const bad of [undefined, null, 'off', 0, {}, []]) expect(steppingOf(bad)).toBe(true);
    });

    it('is saved locally in the synced copy', () => {
      const { storage, values } = memoryStorage();
      const store = make(storage);
      store.getState().update({ worklistStepping: false });
      expect(JSON.parse(values.get(settingsKey('anonymous'))!).settings.worklistStepping).toBe(false);
      expect('worklistStepping' in store.getState().device).toBe(false);
      expect(make(storage).getState().settings.worklistStepping).toBe(false);
    });
  });
});
});

describe("previewReview", () => {
  function tooltip(hash: number, text: string, extra: Partial<Tooltip> = {}): Tooltip {
    return {
      hash,
      text: { en: { text, updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'owner' } },
      associated: [],
      ...extra,
    };
  }
  const base = tooltip(10, 'Original');
  const variant = tooltip(11, 'Variant');

  function memoryDrafts(): DraftStorage {
    let value: Drafts = {};
    const users = new Map<string, DraftStorage>();
    const storage: DraftStorage = {
      async read() {
        return structuredClone(value);
      },
      async write(drafts) {
        value = structuredClone(drafts);
      },
      forUser(id) {
        let bucket = users.get(id);
        if (!bucket) {
          let own: Drafts = {};
          bucket = {
            async read() {
              return structuredClone(own);
            },
            async write(drafts) {
              own = structuredClone(drafts);
            },
          };
          users.set(id, bucket);
        }
        return bucket;
      },
    };
    return storage;
  }
  function memoryLocal() {
    const values = new Map<string, string>();
    return {
      values,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    };
  }

  let desktop = true;
  let canonical: Record<number, number> = {};
  let bases: Record<number, Tooltip> = {};
  let local = memoryLocal();
  let drafts: ReturnType<typeof createDraftStore>;

  function setup() {
    const store = createPreviewReviewStore({
      drafts,
      canonicalOf: (hash) => canonical[hash] ?? hash,
      baseOf: (hash) => bases[hash],
      desktop: () => desktop,
      storage: () => local,
    });
    const stop = store.getState().start();
    return { store, stop };
  }
  async function ready() {
    await drafts.getState().activate(null);
  }
  const edit = (target: Tooltip, text: string) => drafts.getState().edit(target, 'en', text, 'alice');
  const host = { show: () => {} };

  beforeEach(() => {
    desktop = true;
    canonical = { 11: 10 };
    bases = { 10: base, 11: variant };
    local = memoryLocal();
    drafts = createDraftStore(memoryDrafts());
  });

  describe('reviewSignature', () => {
    it('sees text and the Compendium link, not who or when', () => {
      const a = tooltip(10, 'Same');
      const b = tooltip(10, 'Same');
      b.text.en = { text: 'Same', updatedAt: '2030-01-01T00:00:00Z', updatedBy: 'bob' };
      expect(reviewSignature(a)).toBe(reviewSignature(b));
      expect(reviewSignature(tooltip(10, 'Other'))).not.toBe(reviewSignature(a));
      const linked = tooltip(10, 'Same', {
        compendium: { kind: 'item', hash: 1 } as unknown as Tooltip['compendium'],
      });
      expect(reviewSignature(linked)).not.toBe(reviewSignature(a));
    });
    it('counts a change in any language', () => {
      const french = tooltip(10, 'Same');
      french.text.fr = { text: 'Salut', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'owner' };
      expect(reviewSignature(french)).not.toBe(reviewSignature(tooltip(10, 'Same')));
    });
  });

  describe('changedVariants', () => {
    it('distinguishes an absent language from an empty language, regardless of metadata', () => {
      const french = tooltip(10, 'Original');
      french.text.fr = { text: '', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'owner' };
      const german = tooltip(10, 'Original');
      german.text.de = { text: '', updatedAt: '2030-01-01T00:00:00Z', updatedBy: 'bob' };
      expect(changedVariants({}, { 10: { base, next: french } }, () => base)).toEqual([10]);
      expect(
        changedVariants({ 10: { base, next: french } }, { 10: { base, next: german } }, () => base),
      ).toEqual([10]);
      expect(changedVariants({ 10: { base, next: french } }, {}, () => german)).toEqual([10]);
    });

    it('ignores language order and still detects link-only edits and reversions', () => {
      const french = { text: 'Salut', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'owner' };
      const first = { ...base, text: { en: base.text.en!, fr: french } };
      const reordered = { ...base, text: { fr: { ...french, updatedBy: 'bob' }, en: base.text.en! } };
      const before = { 10: { base: first, next: first } };
      expect(changedVariants(before, { 10: { base: first, next: reordered } }, () => first)).toEqual([]);
      const linked = {
        ...reordered,
        compendium: { kind: 'item', hash: 5 } as unknown as Tooltip['compendium'],
      };
      expect(changedVariants(before, { 10: { base: first, next: linked } }, () => first)).toEqual([10]);
      expect(changedVariants({ 10: { base: first, next: linked } }, {}, () => first)).toEqual([10]);
    });

    it('treats a new draft as a change from its base and ignores metadata-only updates', () => {
      const changed = { ...base, text: { en: { ...base.text.en!, text: 'Edited' } } };
      expect(changedVariants({}, { 10: { base, next: changed } }, () => base)).toEqual([10]);
      const touched = { ...changed, text: { en: { ...changed.text.en!, updatedBy: 'bob' } } };
      expect(
        changedVariants({ 10: { base, next: changed } }, { 10: { base, next: touched } }, () => base),
      ).toEqual([]);
    });
    it('counts a removed draft only when the text it falls back to differs', () => {
      const changed = tooltip(10, 'Edited');
      const before = { 10: { base, next: changed } };
      // Reverted to base: what a reader sees changes.
      expect(changedVariants(before, {}, () => base)).toEqual([10]);
      // Saved: the new base is the edited text; what a reader sees is the same.
      expect(changedVariants(before, {}, () => changed)).toEqual([]);
    });
  });

  describe('preview review store', () => {
    it('records nothing until a page registers a preview host, and nothing for loading drafts', async () => {
      const { store, stop } = setup();
      await ready();
      edit(base, 'No host yet');
      expect(store.getState().unreviewed(10)).toEqual([]);
      store.getState().registerHost(host);
      edit(base, 'With a host');
      expect(store.getState().unreviewed(10)).toEqual([10]);
      stop();
    });

    it('marks a changed variant unreviewed under its canonical item until its preview renders it', async () => {
      const { store } = setup();
      store.getState().registerHost(host);
      await ready();
      edit(variant, 'Hidden change');
      expect(store.getState().entries[11]).toEqual({ canonical: 10, dirty: 1, reviewed: 0 });
      expect(store.getState().unreviewed(10)).toEqual([11]);
      expect(store.getState().unreviewed(11)).toEqual([]);
      store.getState().acknowledge(11, 1);
      expect(store.getState().unreviewed(10)).toEqual([]);
    });

    it('keeps one obligation per canonical item: a base edit and an override edit are cleared by their own renders', async () => {
      const { store } = setup();
      store.getState().registerHost(host);
      await ready();
      edit(base, 'Edited base');
      edit(variant, 'Edited override');
      expect(store.getState().unreviewed(10).sort()).toEqual([10, 11]);
      // Seeing the Base render clears the base's edit only; the override still needs its Enhanced render.
      store.getState().acknowledge(10, 1);
      expect(store.getState().unreviewed(10)).toEqual([11]);
      // The item can be left only once nothing under it is unreviewed.
      expect(store.getState().leaveBlocked('/t/10', '/t/20')).toBe(true);
      store.getState().acknowledge(11, 1);
      expect(store.getState().unreviewed(10)).toEqual([]);
      expect(store.getState().leaveBlocked('/t/10', '/t/20')).toBe(false);
    });

    it('never lets an older render clear a newer edit, and a later edit re-arms', async () => {
      const { store } = setup();
      store.getState().registerHost(host);
      await ready();
      edit(base, 'One');
      edit(base, 'Two');
      expect(store.getState().entries[10]?.dirty).toBe(2);
      store.getState().acknowledge(10, 1);
      expect(store.getState().unreviewed(10)).toEqual([10]);
      store.getState().acknowledge(10, 2);
      expect(store.getState().unreviewed(10)).toEqual([]);
      edit(base, 'Three');
      expect(store.getState().unreviewed(10)).toEqual([10]);
      // Acknowledging a revision that never existed changes nothing.
      store.getState().acknowledge(10, 99);
      expect(store.getState().entries[10]).toEqual({ canonical: 10, dirty: 3, reviewed: 2 });
    });

    it('keeps counting a change that was typed away again, until a preview shows it', async () => {
      const { store } = setup();
      store.getState().registerHost(host);
      await ready();
      edit(base, 'Changed');
      edit(base, 'Original');
      expect(drafts.getState().drafts[10]).toBeUndefined();
      expect(store.getState().unreviewed(10)).toEqual([10]);
    });

    it('ignores edits that only touch who or when', async () => {
      const { store } = setup();
      store.getState().registerHost(host);
      await ready();
      edit(base, 'Changed');
      store.getState().acknowledge(10, 1);
      drafts.getState().updateDraft(base, (next) => ({
        ...next,
        text: { en: { ...next.text.en!, updatedBy: 'someone else' } },
      }));
      expect(store.getState().unreviewed(10)).toEqual([]);
    });

    it('counts a Compendium link change and an import into another language', async () => {
      const { store } = setup();
      store.getState().registerHost(host);
      await ready();
      drafts.getState().updateDraft(base, (next) => ({
        ...next,
        compendium: { kind: 'item', hash: 5 } as unknown as Tooltip['compendium'],
      }));
      expect(store.getState().unreviewed(10)).toEqual([10]);
      store.getState().acknowledge(10, 1);
      drafts.getState().edit(base, 'fr', 'Bonjour', 'alice');
      expect(store.getState().unreviewed(10)).toEqual([10]);
    });

    it('clears on discard, but keeps the obligation when the draft goes away by saving', async () => {
      const { store } = setup();
      store.getState().registerHost(host);
      await ready();
      edit(base, 'Edited');
      edit(variant, 'Also edited');
      drafts.getState().discard(10);
      expect(store.getState().entries[10]).toBeUndefined();
      expect(store.getState().unreviewed(10)).toEqual([11]);
      // The save pipeline makes the edited text the new base, then drops the draft.
      bases[11] = tooltip(11, 'Also edited');
      drafts.setState({ drafts: {} });
      expect(store.getState().unreviewed(10)).toEqual([11]);
    });

    it('saves unreviewed items per account, restores them after a restart and forgets reviewed ones', async () => {
      const first = setup();
      first.store.getState().registerHost(host);
      await ready();
      edit(base, 'Edited');
      edit(variant, 'Edited too');
      first.store.getState().acknowledge(11, 1);
      expect(JSON.parse(local.values.get(reviewKey('anonymous'))!)).toEqual({
        10: { canonical: 10, dirty: 1, reviewed: 0 },
      });
      first.stop();

      drafts = createDraftStore(memoryDrafts());
      const second = setup();
      await ready();
      expect(second.store.getState().unreviewed(10)).toEqual([10]);
      second.store.getState().acknowledge(10, 1);
      expect(local.values.has(reviewKey('anonymous'))).toBe(false);
    });

    it('keeps accounts apart and starts empty while drafts are not loaded', async () => {
      const { store } = setup();
      store.getState().registerHost(host);
      await ready();
      edit(base, 'Anonymous edit');
      expect(store.getState().unreviewed(10)).toEqual([10]);
      const switching = drafts.getState().activate('7');
      expect(store.getState().entries).toEqual({});
      expect(store.getState().scope).toBeNull();
      await switching;
      expect(store.getState().scope).toBe('7');
      expect(store.getState().unreviewed(10)).toEqual([]);
      await drafts.getState().activate(null);
      expect(store.getState().unreviewed(10)).toEqual([10]);
    });

    it('starts empty when the saved copy is corrupt or storage is denied', async () => {
      local.values.set(reviewKey('anonymous'), '{"10":{"canonical":"x"},"11":');
      const { store } = setup();
      await ready();
      expect(store.getState().entries).toEqual({});
      local.setItem = () => {
        throw new Error('denied');
      };
      store.getState().registerHost(host);
      edit(base, 'Edited');
      expect(store.getState().unreviewed(10)).toEqual([10]);
    });

    describe('leaving', () => {
      async function unreviewed() {
        const { store } = setup();
        store.getState().registerHost(host);
        await ready();
        edit(base, 'Edited');
        return store;
      }
      it('blocks leaving the item for another page or item, but not for itself or its variants', async () => {
        const store = await unreviewed();
        expect(store.getState().leaveBlocked('/t/10', '/t/12')).toBe(true);
        expect(store.getState().leaveBlocked('/t/10', '/review')).toBe(true);
        expect(store.getState().leaveBlocked('/t/10', '/')).toBe(true);
        expect(store.getState().leaveBlocked('/t/10', '/t/10')).toBe(false);
        expect(store.getState().leaveBlocked('/t/10', '/t/11')).toBe(false);
        expect(store.getState().leaveBlocked('/t/11', '/t/10')).toBe(false);
        expect(store.getState().leaveBlocked('/t/10', '/settings')).toBe(false);
        expect(store.getState().leaveBlocked('/review', '/t/10')).toBe(false);
        expect(store.getState().leaveBlocked('/t/12', '/review')).toBe(false);
      });
      it('is open again once the preview has rendered the change', async () => {
        const store = await unreviewed();
        store.getState().acknowledge(10, 1);
        expect(store.getState().leaveBlocked('/t/10', '/t/12')).toBe(false);
      });
      it('does not guard phones or pages with no preview host', async () => {
        const store = await unreviewed();
        desktop = false;
        expect(store.getState().leaveBlocked('/t/10', '/t/12')).toBe(false);
        desktop = true;
        store.setState({ host: null });
        expect(store.getState().leaveBlocked('/t/10', '/t/12')).toBe(false);
      });
      it('requestLeave refuses with the prompt showing, and never changes anything else', async () => {
        const store = await unreviewed();
        const epoch = store.getState().epoch;
        expect(store.getState().requestLeave('/t/10', '/t/10')).toBe(true);
        expect(store.getState().prompt).toBeNull();
        expect(store.getState().requestLeave('/t/10', '/t/12')).toBe(false);
        expect(store.getState().prompt).toBe(10);
        expect(store.getState().epoch).toBe(epoch);
        store.getState().dismissPrompt();
        expect(store.getState().prompt).toBeNull();
      });
    });

    it('lets only the callers of authorized() through the guard, and only while they run', async () => {
      const { store } = setup();
      store.getState().registerHost(host);
      await ready();
      edit(base, 'Edited');
      let inside: boolean | undefined;
      store.getState().authorized(() => {
        inside = store.getState().leaveBlocked('/t/10', '/t/12');
      });
      expect(inside).toBe(false);
      expect(store.getState().leaveBlocked('/t/10', '/t/12')).toBe(true);
      expect(() =>
        store.getState().authorized(() => {
          throw new Error('x');
        }),
      ).toThrow('x');
      expect(store.getState().leaveBlocked('/t/10', '/t/12')).toBe(true);
    });

    it('bumps its epoch on every change and drops the host that unregisters', async () => {
      const { store } = setup();
      const stop = store.getState().registerHost(host);
      await ready();
      const before = store.getState().epoch;
      edit(base, 'Edited');
      expect(store.getState().epoch).toBe(before + 1);
      // Seeing a change does not spend an allowance; making or clearing one does.
      store.getState().acknowledge(10, 1);
      expect(store.getState().epoch).toBe(before + 1);
      store.getState().clear(10);
      expect(store.getState().epoch).toBe(before + 2);
      stop();
      expect(store.getState().host).toBeNull();
    });
  });
});


describe("savedOverlay", () => {
  const at = Date.parse('2026-11-01T00:00:00Z');
  const tooltip = (text: string): Tooltip => ({
    hash: 10,
    text: { en: { text, updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'user' } },
    associated: [],
  });
  const bundle = (text: string | null, generatedAt = at): Bundle => ({
    sourceCommit: 'abc',
    generatedAt: new Date(generatedAt).toISOString(),
    tooltips: text === null ? {} : { 10: tooltip(text) },
    permissions: { users: {} },
    pushed: {},
  });
  beforeEach(clearSavedOverlay);
  it('keeps stale and equal-time bundles, including the skew boundary', () => {
    rememberSaved([tooltip('mine')], [], at);
    for (const generatedAt of [at - 1, at, at + overlayClockSkewMs])
      expect(applySavedOverlay(bundle('old', generatedAt), at + 100).tooltips[10]).toEqual(
        tooltip('mine'),
      );
  });
  it('retires for newer edits by someone else before the TTL, without reapplying later', () => {
    rememberSaved([tooltip('mine')], [], at);
    const newer = bundle('theirs', at + overlayClockSkewMs + 1);
    expect(applySavedOverlay(newer, at + 100)).toBe(newer);
    const stale = bundle('old');
    expect(applySavedOverlay(stale, at + 101)).toBe(stale);
  });
  it('hides stale deleted copies, then allows a demonstrably newer recreation', () => {
    rememberSaved([], [10], at);
    expect(applySavedOverlay(bundle('old'), at + 1).tooltips[10]).toBeUndefined();
    expect(
      applySavedOverlay(bundle('recreated', at + overlayClockSkewMs + 1), at + 2).tooltips[10],
    ).toEqual(tooltip('recreated'));
  });
  it('equality, deletion catch-up, TTL, and later local saves retire or replace entries', () => {
    rememberSaved([tooltip('mine')], [], at);
    const equal = bundle('mine');
    expect(applySavedOverlay(equal, at)).toBe(equal);
    expect(applySavedOverlay(bundle('other'), at).tooltips[10]).toEqual(tooltip('other'));
    rememberSaved([], [10], at);
    expect(applySavedOverlay(bundle(null), at).tooltips[10]).toBeUndefined();
    rememberSaved([tooltip('newest')], [], at + overlayClockSkewMs * 2);
    expect(
      applySavedOverlay(bundle('other', at + overlayClockSkewMs + 1), at + overlayClockSkewMs * 2)
        .tooltips[10],
    ).toEqual(tooltip('newest'));
    const expired = bundle('other');
    expect(applySavedOverlay(expired, at + overlayClockSkewMs * 2 + overlayTtlMs + 1)).toBe(expired);
  });

  it('keeps edits and deletions when the browser is two minutes slow and the bundle predates the save', () => {
    const browserSavedAt = at - 2 * 60 * 1000;
    const beforeSave = {
      ...bundle('old', at - 30 * 1000),
      tooltips: { 10: tooltip('old'), 11: { ...tooltip('deleted old'), hash: 11 } },
    };
    rememberSaved([tooltip('mine')], [11], browserSavedAt);
    const result = applySavedOverlay(beforeSave, browserSavedAt + 1000);
    expect(result.tooltips[10]).toEqual(tooltip('mine'));
    expect(result.tooltips[11]).toBeUndefined();
    expect(beforeSave.tooltips[11]).toBeDefined();
    const atBoundary = {
      ...beforeSave,
      generatedAt: new Date(browserSavedAt + overlayClockSkewMs).toISOString(),
    };
    expect(applySavedOverlay(atBoundary, browserSavedAt + 2000).tooltips[10]).toEqual(
      tooltip('mine'),
    );
    expect(applySavedOverlay(atBoundary, browserSavedAt + 2000).tooltips[11]).toBeUndefined();
    const beyondBoundary = {
      ...beforeSave,
      generatedAt: new Date(browserSavedAt + overlayClockSkewMs + 1).toISOString(),
    };
    expect(applySavedOverlay(beyondBoundary, browserSavedAt + 3000)).toBe(beyondBoundary);
  });

  afterEach(() => vi.useRealTimers());
  it.each([-10, 10])(
    'uses server chronology for edits and deletions with a %i minute browser skew',
    (minutes) => {
      vi.useFakeTimers();
      vi.setSystemTime(at + minutes * 60 * 1000);
      rememberSaved([tooltip('mine')], [11], Date.now(), at);
      const stale = {
        ...bundle('old', at - 1),
        tooltips: { 10: tooltip('old'), 11: { ...tooltip('deleted'), hash: 11 } },
      };
      for (const generatedAt of [at - 1, at, at + overlayServerSkewMs]) {
        const result = applySavedOverlay({
          ...stale,
          generatedAt: new Date(generatedAt).toISOString(),
        });
        expect(result.tooltips[10]).toEqual(tooltip('mine'));
        expect(result.tooltips[11]).toBeUndefined();
      }
      vi.advanceTimersByTime(1000);
      const newer = { ...stale, generatedAt: new Date(at + overlayServerSkewMs + 1).toISOString() };
      expect(applySavedOverlay(newer)).toBe(newer);
      expect(applySavedOverlay(stale)).toBe(stale);
    },
  );
  it('bounds even a far-future server time by the browser TTL', () => {
    rememberSaved([tooltip('mine')], [11], at, at + 24 * 60 * 60 * 1000);
    const stale = bundle('old');
    expect(applySavedOverlay(stale, at + overlayTtlMs).tooltips[10]).toEqual(tooltip('mine'));
    expect(applySavedOverlay(stale, at + overlayTtlMs + 1)).toBe(stale);
  });
  it.each([NaN, Infinity, 0, at - 24 * 60 * 60 * 1000 - 1])(
    'falls back for an unusable server time %s',
    (serverAt) => {
      rememberSaved([tooltip('mine')], [], at, serverAt);
      expect(applySavedOverlay(bundle('old', at + overlayClockSkewMs), at).tooltips[10]).toEqual(
        tooltip('mine'),
      );
      const newer = bundle('other', at + overlayClockSkewMs + 1);
      expect(applySavedOverlay(newer, at)).toBe(newer);
    },
  );

  it.each([0, -10, 10])('keeps delayed pre-save builds with a %i minute browser skew', (minutes) => {
    vi.useFakeTimers();
    vi.setSystemTime(at + minutes * 60 * 1000);
    rememberSaved([tooltip('mine')], [11], Date.now(), at);
    for (const delaySeconds of [6, 30, 90, 300]) {
      const delayed = {
        ...bundle('old', at + delaySeconds * 1000),
        tooltips: { 10: tooltip('old'), 11: { ...tooltip('deleted old'), hash: 11 } },
      };
      const result = applySavedOverlay(delayed);
      expect(result.tooltips[10]).toEqual(tooltip('mine'));
      expect(result.tooltips[11]).toBeUndefined();
    }
  });

  it('keeps a saved global until the bundle is built from its head, holds it, or renamed it', () => {
    const saved = {
      version: 1 as const,
      id: 'g_damage0001',
      kind: 'variables' as const,
      name: 'Damage',
      revision: 'r2',
      nameHistory: [],
      definitions: {
        en: { body: '25%', revision: 'r2', updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'user' },
      },
    };
    const older = {
      ...saved,
      revision: 'r1',
      definitions: { en: { ...saved.definitions.en, body: '15%', revision: 'r1' } },
    };
    const shown = (sourceCommit: string, entries: GlobalRecord[], now = at + 100) => {
      const fetched = {
        ...bundle('other', at),
        sourceCommit,
        globals: { entries },
      } as unknown as Bundle;
      const shown = applySavedOverlay(fetched, now);
      // Review tells what is published from the fetched records: they stay as they came.
      expect(shown.globals!.entries).toBe(entries);
      return shown.savedGlobals ?? entries;
    };
    rememberSavedGlobal(saved, 'b'.repeat(40), at);
    // Lagging bundle: the saved record shows, and a create the bundle lacks is added.
    expect(shown('a'.repeat(40), [older])).toEqual([saved]);
    expect(shown('a'.repeat(40), [])).toEqual([saved]);
    // The publisher completed a later rename of the saved revision: its record wins and retires.
    const renamed = {
      ...saved,
      name: 'Harm',
      revision: 'r3',
      nameHistory: [{ name: 'Damage', revision: 'r2', at: '2026-11-01T00:01:00Z', by: 'user' }],
    };
    expect(shown('c'.repeat(40), [renamed])).toEqual([renamed]);
    expect(shown('a'.repeat(40), [older])).toEqual([older]);
    // Built from the saved head: the bundle's own record shows, whatever it holds.
    rememberSavedGlobal(saved, 'b'.repeat(40), at);
    expect(shown('b'.repeat(40), [older])).toEqual([older]);
    expect(shown('a'.repeat(40), [older])).toEqual([older]);
    // Past the TTL the save no longer overrides.
    rememberSavedGlobal(saved, 'b'.repeat(40), at);
    expect(shown('a'.repeat(40), [older], at + overlayTtlMs + 1)).toEqual([older]);
  });
});
