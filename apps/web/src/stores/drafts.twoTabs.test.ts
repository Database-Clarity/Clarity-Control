import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { merge3, type Tooltip } from '@clarity/core';
import { rebaseConflict, reconcileDrafts } from '../features/conflicts/rebase';
import { markersIn } from '../features/conflicts/summary';
import { UnreadableDrafts, type Drafts, type DraftStorage } from '../services/draftStorage';
import { pendingCell } from '../services/pendingCopy';
import { reconcileSaved } from '../services/save/drafts';
import { conflictNotice } from '../services/save/notice';
import { createConflictStore } from './conflicts';
import { memoryStorage } from './drafts.storageFlow.testSupport';
import { createDraftStore } from './drafts';

/**
 * The same drafts open in two and three tabs. The storage is one shared object with the
 * compare-and-set and the "another tab wrote" message of the real one (services/draftStorage.ts).
 */
const at = '2026-12-01T00:00:00.000Z';
const tooltip = (hash: number, text = 'Saved', extra: Partial<Tooltip> = {}): Tooltip => ({
  hash,
  text: { en: { text, updatedAt: at, updatedBy: 'owner' } },
  associated: [],
  ...extra,
});
const textOf = (draft?: Drafts[string]) => draft?.next.text.en?.text ?? '';

/** `turn` holds each read, write, and message back until the caller lets it happen. */
function sharedBuckets(turn: (tab: number, run: () => void) => void = (_tab, run) => run()) {
  const disk = new Map<string, Drafts>();
  const listeners = new Set<{ tab: number; id: string; run: () => void }>();
  const control = {
    /** Why the next reads or writes fail, if they do. */
    fail: undefined as Error | undefined,
    failRead: undefined as Error | undefined,
    messages: true,
    writes: 0,
  };
  const bucket = (tab: number, id: string): DraftStorage => {
    let expected: string | undefined;
    const act = <T>(run: () => T) =>
      new Promise<T>((resolve, reject) =>
        turn(tab, () => {
          try {
            resolve(run());
          } catch (error) {
            reject(error);
          }
        }),
      );
    const stored = () => JSON.stringify(disk.get(id) ?? {});
    return {
      read: () =>
        act(() => {
          if (control.failRead) throw control.failRead;
          expected = stored();
          return JSON.parse(expected) as Drafts;
        }),
      write: (drafts) => {
        const value = JSON.stringify(drafts);
        return act(() => {
          if (control.fail) throw control.fail;
          if (stored() !== expected) throw new Error('Another tab changed local drafts.');
          disk.set(id, JSON.parse(value) as Drafts);
          expected = value;
          control.writes++;
          if (!control.messages) return;
          for (const other of listeners)
            if (other.tab !== tab && other.id === id) turn(other.tab, other.run);
        });
      },
      subscribe(run) {
        const entry = { tab, id, run };
        listeners.add(entry);
        return () => void listeners.delete(entry);
      },
    };
  };
  const storage = (tab: number): DraftStorage => {
    const users = new Map<string, DraftStorage>();
    return {
      ...bucket(tab, 'signed-out'),
      forUser(id) {
        if (!users.has(id)) users.set(id, bucket(tab, id));
        return users.get(id)!;
      },
    };
  };
  return { disk, control, storage };
}
type Store = ReturnType<typeof createDraftStore>;
const settle = async (...tabs: Store[]) => {
  for (let round = 0; round < 6; round++) for (const tab of tabs) await tab.getState().flush();
};
async function open(count: number, start: Drafts = {}) {
  const shared = sharedBuckets();
  shared.disk.set('7', start);
  const tabs = Array.from({ length: count }, (_, tab) => createDraftStore(shared.storage(tab)));
  for (const tab of tabs) await tab.getState().activate(7);
  const stored = () => shared.disk.get('7')!;
  return { ...shared, tabs, stored, settle: () => settle(...tabs) };
}
const conflictsOf = (drafts: Store, local: Storage) =>
  createConflictStore({ drafts, storage: () => local, applyHead() {}, applyGlobal() {} });
const quiet = { error: null, external: false, clashes: [], pending: 0 };

// Not every Node version has one.
beforeEach(() => vi.stubGlobal('sessionStorage', memoryStorage()));

describe('the drafts in two open tabs', () => {
  it.each([true, false])(
    'merges edits to different tooltips and asks nothing (messages: %s)',
    async (messages) => {
      const { tabs, stored, control, settle } = await open(2);
      control.messages = messages;
      const [a, b] = tabs as [Store, Store];
      b.getState().edit(tooltip(20), 'en', 'From B', 'bob');
      await b.getState().flush();
      a.getState().edit(tooltip(10), 'en', 'From A', 'alice');
      await settle();
      expect(a.getState()).toMatchObject(quiet);
      expect(b.getState()).toMatchObject(quiet);
      expect(Object.values(stored()).map(textOf)).toEqual(['From A', 'From B']);
      // Both keep working, in either order.
      b.getState().edit(tooltip(20), 'en', 'From B again', 'bob');
      a.getState().edit(tooltip(10), 'en', 'From A again', 'alice');
      await settle();
      expect(Object.values(stored()).map(textOf)).toEqual(['From A again', 'From B again']);
      expect(a.getState()).toMatchObject(quiet);
      expect(b.getState()).toMatchObject(quiet);
      if (messages) expect(a.getState().drafts).toEqual(b.getState().drafts);
    },
  );

  /** Both tabs edit tooltip 10, and tab A also edits 30: tab B stored first, so A is asked. */
  async function clash() {
    const all = await open(2);
    const [a, b] = all.tabs as [Store, Store];
    b.getState().edit(tooltip(10), 'en', 'From B', 'bob');
    a.getState().updateDrafts([
      { base: tooltip(10), update: () => tooltip(10, 'From A') },
      { base: tooltip(30), update: () => tooltip(30, 'Only A') },
    ]);
    await b.getState().flush();
    await all.settle();
    return { ...all, a, b };
  }

  it('asks about a tooltip both edited, and stores everything else meanwhile', async () => {
    const { a, b, stored } = await clash();
    const [asked, writer] = a.getState().external ? [a, b] : [b, a];
    expect(asked.getState()).toMatchObject({ external: true, clashes: ['10'] });
    expect(asked.getState().error).toContain('NOT safely stored');
    expect(writer.getState()).toMatchObject(quiet);
    expect(textOf(asked.getState().drafts[10])).not.toBe(textOf(stored()[10]));
    expect(textOf(stored()[30])).toBe('Only A');
    // An edit of another tooltip is stored, and the question stays.
    asked.getState().edit(tooltip(40), 'en', 'Later', 'x');
    await asked.getState().flush();
    expect(textOf(stored()[40])).toBe('Later');
    expect(asked.getState()).toMatchObject({ external: true, clashes: ['10'] });
  });

  it('Reload keeps both versions, and Keep mine replaces only the tooltip it asked about', async () => {
    for (const answer of ['reload', 'mine'] as const) {
      const { a, b, stored, settle } = await clash();
      const [asked, writer] = a.getState().external ? [a, b] : [b, a];
      const [mine, theirs] = [asked, writer].map((tab) => textOf(tab.getState().drafts[10]));
      writer.getState().edit(tooltip(50), 'en', 'Unrelated', 'x');
      await writer.getState().flush();
      if (answer === 'mine') await asked.getState().keepMine();
      else await asked.getState().reloadFromStorage(reconcileDrafts);
      await settle();
      expect(asked.getState()).toMatchObject(quiet);
      expect(textOf(stored()[10])).toContain(mine);
      expect(textOf(stored()[10]).includes(theirs!)).toBe(answer === 'reload');
      expect(textOf(stored()[50])).toBe('Unrelated');
      expect(textOf(stored()[30])).toBe('Only A');
    }
  });

  it('does not bring back a draft the other tab discarded, and asks when it was edited here', async () => {
    const draft = (hash: number) => ({ base: tooltip(hash), next: tooltip(hash, 'Draft') });
    const { tabs, stored, control, settle } = await open(2, { 10: draft(10), 20: draft(20) });
    const [a, b] = tabs as [Store, Store];
    control.messages = false;
    b.getState().discard(10);
    b.getState().discard(20);
    await b.getState().flush();
    a.getState().edit(tooltip(20), 'en', 'Draft, and more', 'alice');
    await settle();
    expect(a.getState().drafts[10]).toBeUndefined();
    expect(a.getState()).toMatchObject({ external: true, clashes: ['20'] });
    expect(stored()).toEqual({});
    await a.getState().reloadFromStorage(reconcileDrafts);
    expect(Object.values(stored()).map(textOf)).toEqual(['Draft, and more']);
  });

  it('asks again instead of overwriting what the other tab stored after the question', async () => {
    const { a, b, stored, control } = await clash();
    const [asked, writer] = a.getState().external ? [a, b] : [b, a];
    control.messages = false;
    asked.getState().edit(tooltip(60), 'en', 'Mine too', 'x');
    writer.getState().edit(tooltip(60), 'en', 'Theirs too', 'y');
    await writer.getState().flush();
    await asked.getState().keepMine();
    const other = textOf(stored()[60]) === 'Mine too' ? writer : asked;
    await other.getState().flush();
    expect(other.getState()).toMatchObject({ external: true, clashes: ['60'] });
  });

  it('offers a retry only when it can help', async () => {
    const { tabs, control, stored } = await open(1);
    const a = tabs[0]!;
    control.fail = new Error('The disk is full');
    a.getState().edit(tooltip(10), 'en', 'Kept', 'alice');
    await a.getState().flush();
    expect(a.getState()).toMatchObject({ canRetry: true, external: false });
    expect(a.getState().error).toContain('The disk is full');
    control.failRead = new UnreadableDrafts('newer');
    a.getState().retry();
    await a.getState().flush();
    expect(a.getState()).toMatchObject({ canRetry: false, external: false });
    expect(a.getState().error).toContain('Copy the text you changed here');
    expect(stored()).toEqual({});
    control.fail = control.failRead = undefined;
    a.getState().retry();
    await a.getState().flush();
    expect(a.getState()).toMatchObject(quiet);
    expect(textOf(stored()[10])).toBe('Kept');
  });

  it('asks again after an account switch, and stores what it can', async () => {
    const { a, b, stored, settle } = await clash();
    const asked = a.getState().external ? a : b;
    const mine = textOf(asked.getState().drafts[10]);
    await asked.getState().activate(8);
    expect(asked.getState()).toMatchObject({ ...quiet, drafts: {} });
    expect(asked.getState().previousAccountError).toContain('NOT stored');
    await asked.getState().activate(7);
    await settle();
    expect(asked.getState()).toMatchObject({ external: true, clashes: ['10'] });
    expect(textOf(asked.getState().drafts[10])).toBe(mine);
    await asked.getState().keepMine();
    expect(textOf(stored()[10])).toBe(mine);
    // Nothing is waiting any more, so the browser need not warn about that account.
    expect(asked.getState().previousAccountError).toBeNull();
  });

  it('opens a row for a value both tabs changed that is not text', async () => {
    const custom = (name: string) => ({ custom: { name, categoryId: 'c' } });
    const { tabs, stored, settle } = await open(2);
    const local = memoryStorage();
    const conflicts = tabs.map((drafts) =>
      createConflictStore({ drafts, storage: () => local, applyHead() {}, applyGlobal() {} }),
    );
    const stops = conflicts.map((store) => store.getState().start());
    const edit = (tab: Store, name: string) =>
      tab
        .getState()
        .updateDraft(tooltip(10, 'Saved', custom('Old')), (next) => ({ ...next, ...custom(name) }));
    edit(tabs[0]!, 'Name A');
    edit(tabs[1]!, 'Name B');
    await settle();
    const index = tabs.findIndex((tab) => tab.getState().external);
    const [mine, theirs] = index ? ['Name B', 'Name A'] : ['Name A', 'Name B'];
    await conflicts[index]!.getState().reload();
    await settle();
    expect(conflicts[index]!.getState().open()).toMatchObject([{ hash: 10, rows: 1 }]);
    expect(stored()[10]!.next.custom?.name).toBe(mine);
    conflicts[index]!.getState().choose(10, 'custom', 'theirs');
    await settle();
    expect(stored()[10]!.next.custom?.name).toBe(theirs);
    expect(conflicts[index]!.getState().open()).toEqual([]);
    stops.forEach((stop) => stop());
  });

  /** Tab A saves tooltip 10, and the server holds another text by now. */
  async function saveConflict() {
    const all = await open(2);
    const [a, b] = all.tabs as [Store, Store];
    const local = memoryStorage();
    const conflicts = all.tabs.map((tab) => conflictsOf(tab, local));
    const stops = conflicts.map((store) => store.getState().start());
    a.getState().edit(tooltip(10, 'one'), 'en', 'mine', 'alice');
    await all.settle();
    conflicts[0]!.getState().begin([
      {
        hash: 10,
        base: tooltip(10, 'one'),
        head: tooltip(10, 'theirs'),
        next: a.getState().drafts[10]!.next,
        fields: ['text.en'],
      },
    ]);
    await all.settle();
    expect(textOf(b.getState().drafts[10])).toContain('<<<<<<<');
    return { ...all, a, b, conflicts, stop: () => stops.forEach((stop) => stop()) };
  }

  it('never asks about a conflict that only came in from the other tab', async () => {
    const { a, b, stored, settle, stop } = await saveConflict();
    b.getState().edit(tooltip(20), 'en', 'B works here', 'bob');
    await settle();
    a.getState().edit(tooltip(10, 'theirs'), 'en', 'resolved', 'alice');
    await settle();
    for (const tab of [a, b]) {
      expect(tab.getState()).toMatchObject(quiet);
      expect(Object.values(tab.getState().drafts).map(textOf)).toEqual([
        'resolved',
        'B works here',
      ]);
    }
    expect(Object.keys(stored())).toEqual(['10', '20']);
    stop();
  });

  it('asks about such a conflict when this tab has an edit the other has not seen', async () => {
    const { a, b, control, settle, stop } = await saveConflict();
    control.messages = false;
    a.getState().edit(tooltip(10, 'theirs'), 'en', 'resolved', 'alice');
    await a.getState().flush();
    b.getState().edit(tooltip(10, 'theirs'), 'en', 'resolved by B', 'bob');
    await settle();
    expect(a.getState()).toMatchObject(quiet);
    expect(b.getState()).toMatchObject({ external: true, clashes: ['10'] });
    expect(textOf(b.getState().drafts[10])).toBe('resolved by B');
    stop();
  });

  it('keeps what the other tab did to a tooltip while its save was refused here', async () => {
    for (const other of ['edited', 'discarded'] as const) {
      const { a, b, conflicts, stored, settle, stop } = await saveConflict();
      a.getState().edit(tooltip(10, 'theirs'), 'en', 'resolved', 'alice');
      await settle();
      const submitted = a.getState().drafts;
      if (other === 'edited') b.getState().edit(tooltip(10, 'theirs'), 'en', 'newer', 'bob');
      else b.getState().discard(10);
      await settle();
      const change = { hash: 10, base: tooltip(10, 'theirs'), next: submitted[10]!.next };
      const outcome = conflicts[0]!
        .getState()
        .begin(
          [{ ...change, head: tooltip(10, 'newest'), fields: ['text.en'] }],
          [change],
          undefined,
          submitted,
        );
      await settle();
      expect(outcome).toMatchObject({ tooltips: 1, otherTab: 1, markers: 0 });
      expect(conflictNotice(outcome)).toBe(
        'Nothing was saved: 1 tooltip changed on the server meanwhile. Your drafts of 1 of them stay as they are now. Review and save again.',
      );
      expect(Object.values(stored()).map(textOf)).toEqual(other === 'edited' ? ['newer'] : []);
      expect(a.getState()).toMatchObject(quiet);
      stop();
    }
  });

  it('keeps the draft of a tooltip whose change without a draft was refused', async () => {
    // Drift's Mark reviewed sends a change that never was a draft.
    const { tabs, stored, settle } = await open(2);
    const [a, b] = tabs as [Store, Store];
    const conflicts = conflictsOf(a, memoryStorage());
    const stop = conflicts.getState().start();
    b.getState().edit(tooltip(10), 'en', 'typed in the other tab', 'bob');
    await settle();
    const change = { hash: 10, base: tooltip(10), next: tooltip(10) };
    const refused = { ...change, head: tooltip(10, 'newest'), fields: ['text.en'] };
    expect(conflicts.getState().begin([refused], [], undefined, {})).toMatchObject({
      tooltips: 1,
      otherTab: 1,
      rows: 0,
    });
    await settle();
    expect(textOf(stored()[10])).toBe('typed in the other tab');
    for (const tab of tabs)
      expect(textOf(tab.getState().drafts[10])).toBe('typed in the other tab');
    // Without a draft in the way, the change is kept and asked about as before.
    expect(
      conflicts.getState().begin(
        [
          {
            ...refused,
            hash: 20,
            base: tooltip(20),
            next: tooltip(20, 'reviewed'),
            head: tooltip(20, 'newest'),
          },
        ],
        [],
        undefined,
        {},
      ),
    ).toMatchObject({ tooltips: 1, markers: 1 });
    stop();
  });

  it('asks again when the other tab stored more just after Keep mine was chosen', async () => {
    const { a, b, stored, control, settle } = await clash();
    const [asked, writer] = a.getState().external ? [a, b] : [b, a];
    control.messages = false;
    writer.getState().edit(tooltip(10), 'en', 'Typed just now', 'x');
    await writer.getState().flush();
    await asked.getState().keepMine();
    expect(asked.getState()).toMatchObject({ external: true, clashes: ['10'] });
    expect(textOf(stored()[10])).toBe('Typed just now');
    await asked.getState().keepMine();
    await settle();
    expect(asked.getState()).toMatchObject(quiet);
    expect(textOf(stored()[10])).toBe(textOf(asked.getState().drafts[10]));
  });

  it('does not take a second click on Reload as the answer to a later question', async () => {
    const { a, b, stored, control, settle } = await clash();
    const [asked, writer] = a.getState().external ? [a, b] : [b, a];
    control.failRead = new Error('Read aborted');
    const clicks = [1, 2].map(() => asked.getState().reloadFromStorage(reconcileDrafts));
    // The first click works, and the second waits behind an edit made meanwhile.
    control.failRead = undefined;
    await clicks[0];
    const before = asked.getState().drafts[10]!;
    control.messages = false;
    writer.getState().discard(10);
    await writer.getState().flush();
    asked.getState().edit(before.base, 'en', `${textOf(before)} More`, 'x');
    await settle();
    expect(asked.getState()).toMatchObject({ external: true, clashes: ['10'] });
    expect(stored()[10]).toBeUndefined();
  });

  it('brings in the other tooltips although Reload could not merge the clash', async () => {
    const { a, b, stored, control, settle } = await clash();
    const [asked, writer] = a.getState().external ? [a, b] : [b, a];
    control.messages = false;
    writer.getState().edit(tooltip(50), 'en', 'Only there', 'x');
    await writer.getState().flush();
    await asked.getState().reloadFromStorage(() => {
      throw new Error('This cannot be merged');
    });
    expect(asked.getState().error).toContain('This cannot be merged');
    asked.getState().edit(tooltip(60), 'en', 'Only here', 'x');
    await settle();
    expect(asked.getState()).toMatchObject({ external: true, clashes: ['10'] });
    expect(textOf(stored()[50])).toBe('Only there');
    expect(textOf(stored()[60])).toBe('Only here');
  });

  it('merges a linked tooltip while its Compendium copy is loading', async () => {
    const compendium = {
      gid: '1',
      rowKey: 'r',
      snapshot: pendingCell('a'.repeat(32)),
      snapshotAt: at,
    };
    const base = tooltip(10, 'One\nTwo', { compendium } as unknown as Partial<Tooltip>);
    const { tabs, stored, settle } = await open(2);
    const local = memoryStorage();
    const conflicts = tabs.map((tab) => conflictsOf(tab, local));
    const stops = conflicts.map((store) => store.getState().start());
    tabs[0]!.getState().edit(base, 'en', 'One from A\nTwo', 'alice');
    tabs[1]!.getState().edit(base, 'en', 'One\nTwo from B', 'bob');
    await settle();
    const index = tabs.findIndex((tab) => tab.getState().external);
    await conflicts[index]!.getState().reload();
    await settle();
    expect(tabs[index]!.getState()).toMatchObject(quiet);
    expect(textOf(stored()[10])).toContain('One from A');
    expect(textOf(stored()[10])).toContain('Two from B');
    stops.forEach((stop) => stop());
  });

  describe('Reload when one tab started from an older saved text', () => {
    const full = (en: string, fr: string, name: string): Tooltip => ({
      ...tooltip(10, en, { custom: { name, categoryId: 'c' } }),
      text: {
        en: { text: en, updatedAt: at, updatedBy: 'owner' },
        fr: { text: fr, updatedAt: at, updatedBy: 'owner' },
      },
    });
    const old = full('One\n-\nTwo\n-\nThree\n-\nFour\n-\nFive', 'Ancien', 'Old name');
    const saved = full('One\n-\nTwo, saved\n-\nThree\n-\nFour\n-\nFive', 'Nouveau', 'New name');
    type Change = (from: Tooltip) => Tooltip;
    const line =
      (from: string, to: string): Change =>
      (tooltip) => ({
        ...tooltip,
        text: {
          ...tooltip.text,
          en: { ...tooltip.text.en!, text: tooltip.text.en!.text.replace(from, to) },
        },
      });
    const rename =
      (name: string): Change =>
      (tooltip) => ({ ...tooltip, custom: { ...tooltip.custom!, name } });
    /** The tab that is asked is `asked`: it starts from `mine`, and the other from `theirs`. */
    async function merge(mine: Tooltip, here: Change, theirs: Tooltip, there: Change) {
      const { tabs, stored, control, settle } = await open(2);
      const [a, b] = tabs as [Store, Store];
      const local = memoryStorage();
      const conflicts = conflictsOf(a, local);
      const stop = conflicts.getState().start();
      control.messages = false;
      b.getState().updateDraft(theirs, there);
      await b.getState().flush();
      a.getState().updateDraft(mine, here);
      await a.getState().flush();
      expect(a.getState()).toMatchObject({ external: true, clashes: ['10'] });
      await conflicts.getState().reload();
      await settle();
      expect(a.getState()).toMatchObject(quiet);
      const draft = stored()[10]!;
      const open_ = conflicts.getState().open();
      stop();
      /** What the next save makes of it on the server. */
      return { ...draft, open: open_, landed: land(draft.base, draft.next) };
    }
    const text = (tooltip: Tooltip) => tooltip.text.en!.text;
    /** The saved tooltip after the next save, if that asks nothing. */
    function land(base: Tooltip, next: Tooltip) {
      const merge = merge3(base, saved, next);
      if (merge.ok) return merge.merged;
      const fields = merge.conflicts.map(({ field }) => field);
      const lines = rebaseConflict({ hash: 10, base, head: saved, next, fields });
      return lines?.markers === 0 && !lines.rows.length ? lines.next : undefined;
    }

    it.each([
      ['the other tab has the newer save', old, saved],
      ['this tab has the newer save', saved, old],
    ])('leaves every part nobody edited alone (%s)', async (_which, mine, theirs) => {
      const result = await merge(
        mine,
        line('Four', 'Four, here'),
        theirs,
        line('One', 'One, there'),
      );
      expect(result.open).toEqual([]);
      expect(text(result.next)).not.toContain('<<<<<<<');
      expect(result.next.text.fr).toEqual(result.base.text.fr);
      expect(result.next.custom).toEqual(result.base.custom);
      expect(text(result.next).split('\n')[2]).toBe(text(result.base).split('\n')[2]);
      expect(result.landed).toMatchObject({
        custom: saved.custom,
        text: {
          en: { text: 'One, there\n-\nTwo, saved\n-\nThree\n-\nFour, here\n-\nFive' },
          fr: { text: 'Nouveau' },
        },
      });
    });

    it.each([
      ['the other tab has the newer save', old, saved, false],
      ['this tab has the newer save', saved, old, false],
      ['the other tab has the newer save', old, saved, true],
      ['this tab has the newer save', saved, old, true],
    ])('marks nothing when one tab edited a saved part (%s; that tab: %s)', async (...args) => {
      const [, mine, theirs, swap] = args;
      // The tab with the newer save edits what that save changed. The other edits another line.
      const newer: Change = (from) => rename('Newer name')(line('Two, saved', 'Two, newer')(from));
      const other = line('Five', 'Five, too');
      const edits = mine === saved ? [newer, other] : [other, newer];
      const result = swap
        ? await merge(mine, line('Four', 'Four, here'), theirs, line('One', 'One, there'))
        : await merge(mine, edits[0]!, theirs, edits[1]!);
      expect(result.open).toEqual([]);
      expect(text(result.next)).not.toContain('<<<<<<<');
      expect(result.landed).toMatchObject({
        custom: { name: swap ? 'New name' : 'Newer name' },
        text: {
          en: {
            text: swap
              ? 'One, there\n-\nTwo, saved\n-\nThree\n-\nFour, here\n-\nFive'
              : 'One\n-\nTwo, newer\n-\nThree\n-\nFour\n-\nFive, too',
          },
          fr: { text: 'Nouveau' },
        },
      });
    });

    it.each([
      ['the other tab has the newer save', old, saved],
      ['this tab has the newer save', saved, old],
    ])('never drops an edit without a question (%s)', async (_which, mine, theirs) => {
      // Each tab edits what the other's save changed, or did not have yet.
      const edit =
        (what: string): Change =>
        (from) =>
          rename(`Name ${what}`)(line(text(from).split('\n')[2]!, `Two, ${what}`)(from));
      const { next, open: rows } = await merge(mine, edit('here'), theirs, edit('there'));
      expect(text(next)).toContain('Two, here');
      expect(text(next)).toContain('Two, there');
      expect(rows).toMatchObject([{ hash: 10, rows: 1 }]);
    });
  });

  it('takes nothing out of a landed save that the draft never held', () => {
    const french = (text: string) => ({ text, updatedAt: at, updatedBy: 'owner' });
    const make = (en: string, fr?: string): Tooltip => ({
      ...tooltip(10, en),
      text: { ...tooltip(10, en).text, ...(fr && { fr: french(fr) }) },
    });
    const sent = { base: make('One', 'Nouveau'), next: make('One, sent', 'Nouveau') };
    const after = (current: Drafts[string]) =>
      reconcileSaved({ 10: current }, { 10: sent }, () => sent.next)[10];
    // Reload merged the draft of a tab that started from an older save, without the French.
    const older = { base: make('One'), next: make('One, there') };
    const kept = after(older)!;
    expect(merge3(kept.base, sent.next, kept.next)).toMatchObject({ ok: false });
    expect(kept).toEqual(older);
    const renamed = after({ base: make('One'), next: { ...make('One'), associated: [] } });
    expect(renamed?.next.text.fr ?? french('Nouveau')).toEqual(french('Nouveau'));
    // Typing on during the request stays an edit of what was sent.
    expect(after({ base: sent.base, next: make('One, sent, more', 'Nouveau') })).toMatchObject({
      base: sent.next,
      next: { text: { en: { text: 'One, sent, more' }, fr: { text: 'Nouveau' } } },
    });
    // And so does a line, or a translation, taken out on purpose during the request.
    const cut = after({ base: sent.base, next: make('One') })!;
    expect(cut.base).toEqual(sent.next);
    expect(cut.next.text.en!.text).toBe('One');
    expect(cut.next.text.fr).toBeUndefined();
    expect(after({ base: sent.base, next: sent.next })).toBeUndefined();
  });

  it('says what to do when the stored copy cannot be read while a question is open', async () => {
    const { a, b, control, stored } = await clash();
    const asked = a.getState().external ? a : b;
    const before = JSON.stringify(stored());
    control.failRead = new UnreadableDrafts('newer');
    for (const answer of [
      () => asked.getState().keepMine(),
      () => asked.getState().reloadFromStorage(reconcileDrafts),
    ]) {
      await answer();
      expect(asked.getState().error).toContain('Copy the text you changed here');
      expect(asked.getState().error).not.toContain('choose again');
    }
    expect(JSON.stringify(stored())).toBe(before);
  });

  it('stops asking when both tabs discarded the draft', async () => {
    const { tabs, stored, control, settle } = await open(2, {
      10: { base: tooltip(10), next: tooltip(10, 'Draft') },
    });
    const [a, b] = tabs as [Store, Store];
    control.messages = false;
    b.getState().discard(10);
    await b.getState().flush();
    a.getState().edit(tooltip(10), 'en', 'Draft, and more', 'alice');
    await a.getState().flush();
    expect(a.getState()).toMatchObject({ external: true, clashes: ['10'] });
    a.getState().discard(10);
    await settle();
    expect(a.getState()).toMatchObject({ ...quiet, drafts: {} });
    expect(stored()).toEqual({});
  });

  it('adopts signed-out drafts although another tab has just written', async () => {
    const shared = sharedBuckets();
    const draft = (hash: number, text: string) => ({
      [hash]: { base: tooltip(hash), next: tooltip(hash, text) },
    });
    shared.disk.set('signed-out', draft(10, 'Signed out'));
    const a = createDraftStore(shared.storage(0));
    await a.getState().activate(7);
    await a.getState().flush();
    shared.disk.set('7', draft(20, 'Other tab'));
    expect(await a.getState().adopt()).toEqual({ adopted: 1, left: 0 });
    expect(Object.values(shared.disk.get('7')!).map(textOf)).toEqual(['Signed out', 'Other tab']);
    expect(shared.disk.get('signed-out')).toEqual({});
    expect(a.getState()).toMatchObject({ ...quiet, unowned: 0 });
  });

  it('never writes over another tab while it reads the drafts of an account again', async () => {
    const held: (() => void)[] = [];
    let hold = false;
    const shared = sharedBuckets((tab, run) => void (hold && tab === 0 ? held.push(run) : run()));
    const tabs = [0, 1].map((tab) => createDraftStore(shared.storage(tab)));
    const [a, b] = tabs as [Store, Store];
    for (const tab of tabs) await tab.getState().activate(7);
    shared.control.messages = false;
    b.getState().edit(tooltip(10), 'en', 'From B', 'bob');
    await b.getState().flush();
    a.getState().edit(tooltip(10), 'en', 'From A', 'alice');
    await a.getState().flush();
    expect(a.getState()).toMatchObject({ external: true, clashes: ['10'] });
    // B discards its version, and tab A changes the account and back while it reads that.
    shared.control.messages = hold = true;
    b.getState().discard(10);
    await b.getState().flush();
    held.shift()!();
    await vi.waitFor(() => expect(held).toHaveLength(1));
    void a.getState().activate(8);
    void a.getState().activate(7);
    held.shift()!();
    await vi.waitFor(() => expect(held).not.toHaveLength(0));
    b.getState().edit(tooltip(10), 'en', 'B again', 'bob');
    b.getState().edit(tooltip(30), 'en', 'Only B', 'bob');
    await b.getState().flush();
    for (let turn = 0; turn < 50; turn++) {
      held.shift()?.();
      await new Promise((resolve) => setImmediate(resolve));
    }
    hold = false;
    await settle(a, b);
    expect(Object.values(shared.disk.get('7')!).map(textOf)).toEqual(['B again', 'Only B']);
    expect(a.getState()).toMatchObject({ external: true, clashes: ['10'] });
    expect(textOf(a.getState().drafts[10])).toBe('From A');
  });

  it('keeps the question or the row when the account changes at any moment of Reload', async () => {
    const custom = (name: string) => ({ custom: { name, categoryId: 'c' } });
    const seen = new Set<string>();
    for (let moment = 0; moment < 40; moment++) {
      const { tabs, stored, settle } = await open(2);
      const local = memoryStorage();
      const conflicts = tabs.map((tab) => conflictsOf(tab, local));
      const stops = conflicts.map((store) => store.getState().start());
      for (const [index, tab] of tabs.entries())
        tab.getState().updateDraft(tooltip(10, 'Saved', custom('Old')), (next) => ({
          ...next,
          ...custom(`Name ${index}`),
        }));
      await settle();
      const index = tabs.findIndex((tab) => tab.getState().external);
      const asked = tabs[index]!;
      const reload = conflicts[index]!.getState().reload();
      for (let turn = 0; turn < moment; turn++) await Promise.resolve();
      void asked.getState().activate(8);
      await reload;
      await settle();
      await asked.getState().activate(7);
      await settle();
      const { external } = asked.getState();
      seen.add(external ? 'asked again' : 'row');
      if (external) await conflicts[index]!.getState().reload();
      await settle();
      expect(asked.getState(), `moment ${moment}`).toMatchObject(quiet);
      const [conflict] = conflicts[index]!.getState().open();
      expect(conflict, `moment ${moment}`).toMatchObject({ hash: 10, rows: 1 });
      const { head, mine } = conflicts[index]!.getState().sessions[10]!;
      expect([head!.custom!.name, mine.custom!.name].sort()).toEqual(['Name 0', 'Name 1']);
      expect(stored()[10]!.next.custom!.name).toBe(`Name ${index}`);
      stops.forEach((stop) => stop());
    }
    expect([...seen].sort()).toEqual(['asked again', 'row']);
  });

  it('asks before another tab’s change replaces a conflict this tab worked on', async () => {
    const marked = '<<<<<<< mine\nA\n=======\nB\n>>>>>>> theirs';
    const { tabs, settle } = await open(2, {
      10: { base: tooltip(10), next: tooltip(10, 'Draft') },
    });
    const [a, b] = tabs as [Store, Store];
    const stopOlder = conflictsOf(a, memoryStorage()).getState().start();
    const stop = conflictsOf(a, memoryStorage()).getState().start();
    // Stopping an older store leaves the newer one in charge.
    stopOlder();
    a.getState().edit(tooltip(10), 'en', marked, 'alice');
    await settle();
    b.getState().edit(tooltip(20), 'en', 'Other tooltip', 'bob');
    await settle();
    expect(a.getState()).toMatchObject(quiet);
    b.getState().edit(tooltip(10), 'en', 'A', 'bob');
    await settle();
    expect(a.getState()).toMatchObject({ external: true, clashes: ['10'] });
    expect(textOf(a.getState().drafts[10])).toBe(marked);
    stop();
  });
});

/** The same numbers for the same seed, so a failing order can be run again. */
function random(seed: number) {
  let state = seed + 0x9e3779b9;
  return (below: number) => {
    state = Math.imul(state ^ (state >>> 15), 0x85ebca6b);
    state = Math.imul(state ^ (state >>> 13), 0xc2b2ae35) + 0x6d2b79f5;
    return ((state ^ (state >>> 16)) >>> 0) % below;
  };
}
const orders = Number(process.env.DRAFT_ORDERS ?? 400);
const firstOrder = Number(process.env.DRAFT_FIRST_ORDER ?? 0);

/**
 * Every edit adds one line with a mark of its own. After each run, every mark is stored, unless a
 * person dropped it: discarded or saved it, chose Keep mine over it, or left a page that warned
 * about it. Reload drops none. No discarded or saved mark is stored as a change again, and a tab
 * is never asked about a tooltip its person did not touch.
 */
async function runOrder(seed: number) {
  const next = random(seed);
  const log: string[] = [];
  const waiting: { tab: number; run: () => void }[] = [];
  const closed = new Set<number>();
  const shared = sharedBuckets((tab, run) => {
    if (!closed.has(tab)) waiting.push({ tab, run });
  });
  const withConflicts = next(2) === 0;
  // A person who keeps the signed-out drafts separate is not asked about them again.
  for (const account of ['7', '8'])
    if (next(2)) sessionStorage.setItem(`clarity-drafts-keep-separate:${account}`, '1');
    else sessionStorage.removeItem(`clarity-drafts-keep-separate:${account}`);
  shared.control.messages = next(4) > 0;
  const hashes = [10, 20, 30];
  const accounts = ['7', '8'];
  interface Tab {
    id: number;
    store: Store;
    saved: Record<number, Tooltip>;
    saving?: { hash: string; submitted: Drafts; account: string };
    conflicts?: ReturnType<typeof createConflictStore>;
    /** What its person edited, discarded, saved, or answered, by account and tooltip. */
    touched: Set<string>;
    stop(): void;
  }
  let ids = 0;
  let marks = 0;
  const local = memoryStorage();
  /** What became of each mark, by account and tooltip. */
  const made = new Map<string, Set<string>>();
  const maker = new Map<string, number>();
  const dropped = new Set<string>();
  const discarded = new Set<string>();
  /** Discarded or saved, and by which tabs. */
  const ended = new Map<string, Set<number>>();
  const end = (tab: Tab, draft?: Drafts[string]) => {
    for (const mark of marksIn(textOf(draft)))
      ended.set(mark, (ended.get(mark) ?? new Set()).add(tab.id));
  };
  /** The saved tooltips on the server, which merges what each save adds. */
  const server = new Map(hashes.map((hash) => [hash, tooltip(hash)]));
  /** Where a person answered a question: a version that was discarded elsewhere may stay. */
  const answered = new Set<string>();
  const marksIn = (text: string): string[] => text.match(/m\d+/g) ?? [];
  const idle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const start = (account: string): Tab => {
    const id = ids++;
    const store = createDraftStore(shared.storage(id));
    const conflicts = withConflicts ? conflictsOf(store, local) : undefined;
    const stop = conflicts?.getState().start() ?? (() => {});
    void store.getState().activate(account);
    const saved = Object.fromEntries(hashes.map((h) => [h, tooltip(h)]));
    return { id, store, saved, conflicts, touched: new Set(), stop };
  };
  const tabs = Array.from({ length: 2 + next(2) }, () => start('7'));
  /** Often the same millisecond, and the same for the same seed. */
  const tick = () => vi.setSystemTime(Date.now() + next(3));
  const release = async () => {
    tick();
    // What one tab asked for happens in order; between tabs any order is possible.
    if (!waiting.length) return;
    const { tab } = waiting[next(waiting.length)]!;
    const [first] = waiting.splice(
      waiting.findIndex((entry) => entry.tab === tab),
      1,
    );
    first!.run();
    await idle();
  };
  const answer = (tab: Tab, mine: boolean) => {
    const state = tab.store.getState();
    const keys = state.clashes.map((key) => `${state.owner}:${key}`);
    for (const key of keys) answered.add(key);
    log.push(`${tab.id} ${mine ? 'keep mine' : 'reload'} ${state.clashes.join()}`);
    if (!mine)
      return void (tab.conflicts?.getState().reload() ?? state.reloadFromStorage(reconcileDrafts));
    // It replaces what is stored now, and nothing the other tab stores after the click.
    for (const key of state.clashes) {
      const kept = marksIn(textOf(state.drafts[key]));
      for (const mark of marksIn(textOf(shared.disk.get(state.owner!)?.[key])))
        if (!kept.includes(mark)) dropped.add(mark);
      // Or what the question was about, when a save has just stored that.
      const seen = marksIn(tab.saved[Number(key)]!.text.en!.text);
      for (const mark of marksIn(server.get(Number(key))!.text.en!.text))
        if (!kept.includes(mark) && !seen.includes(mark)) dropped.add(mark);
    }
    void state.keepMine();
  };
  const discard = (tab: Tab, hash: number) => {
    const state = tab.store.getState();
    log.push(`${tab.id} discard ${hash}`);
    tab.touched.add(`${state.owner}:${hash}`);
    end(tab, state.drafts[hash]);
    for (const mark of marksIn(textOf(state.drafts[hash]))) discarded.add(mark);
    if (state.clashes.includes(String(hash))) answered.add(`${state.owner}:${hash}`);
    state.discard(hash);
  };
  const finishSave = (tab: Tab) => {
    const { hash, submitted, account } = tab.saving!;
    tab.saving = undefined;
    const state = tab.store.getState();
    if (state.owner !== account || !state.hydrated) return;
    tab.touched.add(`${account}:${hash}`);
    const head = server.get(Number(hash))!;
    const before = head.text.en!.text;
    const { base, next: sentNext } = submitted[hash]!;
    if (tab.conflicts && before !== base.text.en!.text && state.drafts[hash] && next(2)) {
      // The server refuses the save: the conflict opens in this tab.
      log.push(`${tab.id} save conflict ${hash}`);
      tab.saved[Number(hash)] = head;
      tab.conflicts
        .getState()
        .begin(
          [{ hash: Number(hash), base, head, next: sentNext, fields: ['text.en'] }],
          [],
          undefined,
          submitted,
        );
      return;
    }
    const added = marksIn(textOf(submitted[hash])).filter(
      (mark) => !marksIn(before).includes(mark),
    );
    const text = [before, ...added].join('\n');
    const sent = submitted[hash]!.next;
    const saved = text === sent.text.en!.text ? sent : tooltip(Number(hash), text);
    server.set(Number(hash), saved);
    end(tab, submitted[hash]);
    tab.saved[Number(hash)] = saved;
    log.push(`${tab.id} saved ${hash}`);
    tab.store.setState({ drafts: reconcileSaved(state.drafts, submitted, () => saved) });
    state.retry();
  };

  const steps = 25 + next(40);
  for (let step = 0; step < steps; step++) {
    tick();
    const index = next(tabs.length);
    const tab = tabs[index]!;
    const state = tab.store.getState();
    const hash = hashes[next(hashes.length)]!;
    const action = next(26);
    const text = textOf(state.drafts[hash]);
    if (state.external)
      for (const key of state.clashes)
        expect(
          [...tab.touched],
          `order ${seed}: tab ${tab.id} is asked about ${key}\n${log.join('\n')}`,
        ).toContain(`${state.owner}:${key}`);
    if (action > 23) {
      if (!state.hydrated || state.external || !text.includes('<<<<<<<')) continue;
      // A person resolves the conflict and keeps both versions.
      log.push(`${tab.id} resolve ${hash}`);
      tab.touched.add(`${state.owner}:${hash}`);
      const lines = text.split('\n').filter((line) => !/^(<{7}|={7}|>{7})/.test(line));
      state.edit(tab.saved[hash]!, 'en', [...new Set(lines)].join('\n'), 'x');
    } else if (action < 11) await release();
    else if (action < 17) {
      // As in the app, the editor is read-only while a question is open.
      if (!state.hydrated || state.external) continue;
      const mark = `m${++marks}`;
      const key = `${state.owner}:${hash}`;
      if (!made.has(key)) made.set(key, new Set());
      made.get(key)!.add(mark);
      maker.set(mark, tab.id);
      tab.touched.add(key);
      log.push(`${tab.id} edit ${key} ${mark}`);
      state.edit(tab.saved[hash]!, 'en', `${text || tab.saved[hash]!.text.en!.text}\n${mark}`, 'x');
    } else if (action === 17) {
      if (state.hydrated && state.drafts[hash] && !state.external) discard(tab, hash);
    } else if (action === 18) {
      if (tab.saving) finishSave(tab);
      else if (
        state.drafts[hash] &&
        !state.external &&
        !state.error &&
        !Object.keys(markersIn(state.drafts[hash].next)).length
      )
        tab.saving = {
          hash: String(hash),
          submitted: { [hash]: state.drafts[hash] },
          account: state.owner!,
        };
    } else if (action === 19) {
      shared.control.fail = shared.control.fail ? undefined : new Error('The disk is full');
      log.push(`disk ${shared.control.fail ? 'full' : 'free'}`);
    } else if (action === 20) {
      const account = accounts[next(accounts.length)]!;
      log.push(`${tab.id} account ${account}`);
      void state.activate(account);
    } else if (action === 21) {
      // The browser asks before it leaves a page with drafts that are not stored.
      const warned =
        state.pending > 0 || state.error !== null || state.previousAccountError !== null;
      if (warned && next(3)) continue;
      log.push(`${tab.id} reload page${warned ? ', warned' : ''}`);
      if (warned)
        for (const [key, set] of made) {
          const [account, id] = key.split(':');
          const kept = marksIn(textOf(shared.disk.get(account!)?.[id!]));
          for (const mark of set) {
            // Its own edits that were not stored, and its discards that were not.
            if (kept.includes(mark)) {
              ended.get(mark)?.delete(tab.id);
              if (!ended.get(mark)?.size) ended.delete(mark);
            } else if (maker.get(mark) === tab.id) dropped.add(mark);
          }
        }
      tab.stop();
      closed.add(tab.id);
      for (let i = waiting.length - 1; i >= 0; i--)
        if (waiting[i]!.tab === tab.id) waiting.splice(i, 1);
      tabs[index] = start(state.owner ?? '7');
    } else if (action === 22) {
      if (state.external) answer(tab, next(2) === 0);
    } else if (state.error && state.canRetry && !state.external) state.retry();
  }

  // The disk has room again, and each person returns to each account and answers what is asked.
  shared.control.fail = undefined;
  const drain = async () => {
    await idle();
    while (waiting.length) await release();
  };
  for (let round = 0; round < 4; round++)
    for (const account of accounts)
      for (const tab of tabs) {
        await drain();
        if (tab.saving) finishSave(tab);
        void tab.store.getState().activate(account);
        await drain();
        for (let asked = 0; asked < 5 && tab.store.getState().external; asked++) {
          answer(tab, next(2) === 0);
          await drain();
        }
        if (tab.store.getState().error) tab.store.getState().retry();
        await drain();
      }
  const failure = (what: string) =>
    `order ${seed}: ${what}\n${log.join('\n')}\n${JSON.stringify([...shared.disk].map(([k, d]) => [k, Object.entries(d).map(([h, x]) => [h, textOf(x)])]))}`;
  for (const tab of tabs) {
    expect(tab.store.getState(), failure(`tab ${tab.id} is not settled`)).toMatchObject(quiet);
    tab.stop();
  }
  for (const [key, set] of made) {
    const [account, hash] = key.split(':');
    const draft = shared.disk.get(account!)?.[hash!];
    const stored = marksIn(textOf(draft));
    // An edit made while a save ran goes on from the saved text, so it still holds saved marks.
    const saved = marksIn(server.get(Number(hash))!.text.en!.text);
    const base = marksIn(draft?.base.text.en?.text ?? '');
    expect(stored, failure(`${key} undoes what was saved`)).toEqual(
      expect.arrayContaining(base.filter((mark) => !dropped.has(mark) && !discarded.has(mark))),
    );
    // So does a draft that takes out what a person gave up while another tab was saving it.
    const alive =
      stored.some((mark) => !ended.has(mark)) || base.some((mark) => !stored.includes(mark));
    for (const mark of set) {
      const gone = ended.has(mark) || dropped.has(mark);
      if (!gone) expect(stored, failure(`${mark} was lost`)).toContain(mark);
      if (
        ended.has(mark) &&
        !answered.has(key) &&
        !base.includes(mark) &&
        !(alive && saved.includes(mark))
      )
        expect(stored, failure(`${mark} came back`)).not.toContain(mark);
    }
  }
  return { asked: answered.size, marks };
}

describe('any order of events in two and three tabs', () => {
  afterEach(() => void vi.useRealTimers());
  it(`loses no edit and brings none back (${orders} orders)`, async () => {
    let asked = 0;
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-23T00:00:00.000Z') });
    for (let seed = firstOrder; seed < firstOrder + orders; seed++)
      asked += (await runOrder(seed)).asked;
    // The orders do reach the question, and most tooltips never need it.
    expect(asked).toBeGreaterThan(orders / 20);
  }, 600_000);
});
