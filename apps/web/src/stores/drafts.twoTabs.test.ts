import { describe, expect, it } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { reconcileDrafts } from '../features/conflicts/rebase';
import { markersIn } from '../features/conflicts/summary';
import { UnreadableDrafts, type Drafts, type DraftStorage } from '../services/draftStorage';
import { reconcileSaved } from '../services/save/drafts';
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
const quiet = { error: null, external: false, clashes: [], pending: 0 };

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

  it('asks before another tab’s change replaces a conflict that is open here', async () => {
    const marked = '<<<<<<< mine\nA\n=======\nB\n>>>>>>> theirs';
    const { tabs, settle } = await open(2, {
      10: { base: tooltip(10), next: tooltip(10, marked) },
    });
    const [a, b] = tabs as [Store, Store];
    const conflicts = createConflictStore({
      drafts: a,
      storage: memoryStorage,
      applyHead() {},
      applyGlobal() {},
    });
    const stop = conflicts.getState().start();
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
 * person dropped it: discarded or saved it, answered the question about that tooltip, or left a
 * page that warned about it. And no discarded or saved mark is stored as a change again.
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
  shared.control.messages = next(4) > 0;
  const hashes = [10, 20, 30];
  const accounts = ['7', '8'];
  interface Tab {
    id: number;
    store: Store;
    saved: Record<number, Tooltip>;
    saving?: { hash: string; submitted: Drafts; account: string };
    stop(): void;
  }
  let ids = 0;
  let marks = 0;
  const local = memoryStorage();
  /** What became of each mark, by account and tooltip. */
  const made = new Map<string, Set<string>>();
  const maker = new Map<string, number>();
  const dropped = new Set<string>();
  /** Discarded or saved, and by which tabs. */
  const ended = new Map<string, Set<number>>();
  const end = (tab: Tab, draft?: Drafts[string]) => {
    for (const mark of marksIn(textOf(draft)))
      ended.set(mark, (ended.get(mark) ?? new Set()).add(tab.id));
  };
  /** The saved tooltips on the server, which merges what each save adds. */
  const server = new Map(hashes.map((hash) => [hash, tooltip(hash)]));
  /** Where a person answered a question: either version may stay, with all it held. */
  const answered = new Set<string>();
  const marksIn = (text: string): string[] => text.match(/m\d+/g) ?? [];
  const idle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const start = (account: string): Tab => {
    const id = ids++;
    const store = createDraftStore(shared.storage(id));
    const stop = withConflicts
      ? createConflictStore({
          drafts: store,
          storage: () => local,
          applyHead() {},
          applyGlobal() {},
        })
          .getState()
          .start()
      : () => {};
    void store.getState().activate(account);
    return { id, store, saved: Object.fromEntries(hashes.map((h) => [h, tooltip(h)])), stop };
  };
  const tabs = Array.from({ length: 2 + next(2) }, () => start('7'));
  const release = async () => {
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
    for (const key of state.clashes) answered.add(`${state.owner}:${key}`);
    log.push(`${tab.id} ${mine ? 'keep mine' : 'reload'} ${state.clashes.join()}`);
    void (mine ? state.keepMine() : state.reloadFromStorage(reconcileDrafts));
  };
  const discard = (tab: Tab, hash: number) => {
    const state = tab.store.getState();
    log.push(`${tab.id} discard ${hash}`);
    end(tab, state.drafts[hash]);
    if (state.clashes.includes(String(hash))) answered.add(`${state.owner}:${hash}`);
    state.discard(hash);
  };
  const finishSave = (tab: Tab) => {
    const { hash, submitted, account } = tab.saving!;
    tab.saving = undefined;
    const state = tab.store.getState();
    if (state.owner !== account || !state.hydrated) return;
    const before = server.get(Number(hash))!.text.en!.text;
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
    const index = next(tabs.length);
    const tab = tabs[index]!;
    const state = tab.store.getState();
    const hash = hashes[next(hashes.length)]!;
    const action = next(24);
    if (action < 11) await release();
    else if (action < 17) {
      // As in the app, the editor is read-only while a question is open.
      if (!state.hydrated || state.external) continue;
      const mark = `m${++marks}`;
      const key = `${state.owner}:${hash}`;
      if (!made.has(key)) made.set(key, new Set());
      made.get(key)!.add(mark);
      maker.set(mark, tab.id);
      log.push(`${tab.id} edit ${key} ${mark}`);
      const text = `${textOf(state.drafts[hash]) || tab.saved[hash]!.text.en!.text}\n${mark}`;
      state.edit(tab.saved[hash]!, 'en', text, 'x');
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
    const alive = stored.some((mark) => !ended.has(mark));
    for (const mark of set) {
      const gone = ended.has(mark) || dropped.has(mark) || answered.has(key);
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
  it(`loses no edit and brings none back (${orders} orders)`, async () => {
    let asked = 0;
    for (let seed = firstOrder; seed < firstOrder + orders; seed++)
      asked += (await runOrder(seed)).asked;
    // The orders do reach the question, and most tooltips never need it.
    expect(asked).toBeGreaterThan(orders / 20);
  }, 60_000);
});
