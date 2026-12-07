import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findConflictBlocks, type Tooltip } from '@clarity/core';
import type { SaveConflict } from '../services/api';
import type { Drafts } from '../services/draftStorage';
import { editorData } from '../services/save/fixtures.testSupport';
import { applySavedOverlay, clearSavedOverlay, overlayClockSkewMs, overlayServerSkewMs } from './savedOverlay';
import { applyHeadToData, conflictSessionKey, conflictsKey, createConflictStore } from './conflicts';
import { useDataStore } from './data';
import { createDraftStore, useDraftStore } from './drafts';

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
        const conflicts = createConflictStore({ drafts, storage: () => memory, applyHead: () => {} });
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
    const conflicts = createConflictStore({ drafts, storage: () => memory, applyHead: () => {} });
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
