import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dataVersion, merge3, type CompendiumLink, type Tooltip } from '@clarity/core';
import { splitCompendiumCopies } from '../../../../scripts/publisher/compendiumCopies';
import type { Drafts } from '../services/draftStorage';

// The split data file end to end: what the publisher writes, read by the real loaders and store.
vi.mock('../services/generator', () => ({
  loadGenerator: async () => ({ categories: [], items: {}, aliases: {} }),
  loadSandboxConflicts: async () => ({}),
}));
vi.mock('../features/navigation/catalog', () => ({
  prepareNavigationGroups() {},
  canonicalHash: (hash: number) => hash,
}));
vi.mock('../features/marks/store', () => ({
  useMarksStore: { getState: () => ({ load: async () => {} }) },
}));

const link = (text: string): CompendiumLink => ({
  gid: '1',
  rowKey: 'Row',
  snapshot: { plain: text, runs: [{ text }] },
  snapshotAt: '2026-10-01T00:00:00Z',
});
const tooltip = (hash: number, text: string, compendium?: CompendiumLink): Tooltip => ({
  hash,
  text: { en: { text, updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'alice' } },
  associated: [],
  ...(compendium && { compendium }),
});
const saved = (copy = 'Copy') => ({
  10: tooltip(10, 'Ten', link(copy)),
  11: tooltip(11, 'Eleven', link(copy)),
  12: tooltip(12, 'Twelve'),
});
const commit = (n: number) => String(n).repeat(40);
/** Both files as published at `at`. */
function files(tooltips: Record<string, Tooltip>, at = 1) {
  const split = splitCompendiumCopies(tooltips);
  return {
    bundle: {
      dataVersion,
      sourceCommit: commit(at),
      generatedAt: '2026-12-01T00:00:00Z',
      tooltips: split.tooltips as Record<string, unknown>,
      compendiumLinks: split.links as Record<string, unknown>,
      permissions: { users: {} },
      pushed: {},
    },
    copies: { sourceCommit: commit(at), copies: split.copies } as object | undefined,
  };
}

let served: Omit<ReturnType<typeof files>, 'bundle'> & {
  bundle: ReturnType<typeof files>['bundle'] | undefined;
};
let requests: string[];
let app: Awaited<ReturnType<typeof load>>;
async function load() {
  vi.resetModules();
  const [data, drafts, storage, copies, pending, api, version, save, notice, rebase, store, open] =
    await Promise.all([
      import('./data'),
      import('./draftCopies'),
      import('../services/draftStorage'),
      import('../services/compendiumCopies'),
      import('../services/pendingCopy'),
      import('../services/apiAuth'),
      import('../services/dataVersion'),
      import('../services/save/state'),
      import('../services/save/notice'),
      import('../features/conflicts/rebase'),
      import('./drafts'),
      import('../services/save/openReview'),
    ]);
  return {
    ...data,
    ...drafts,
    ...storage,
    ...copies,
    ...pending,
    ...api,
    ...version,
    ...save,
    ...notice,
    ...rebase,
    ...store,
    ...open,
  };
}
const state = () => app.useDataStore.getState();
/** Lets requests answer and retry delays pass until `done` holds. */
async function until(done: () => unknown) {
  for (let step = 0; step < 200 && !done(); step++) {
    await vi.advanceTimersByTimeAsync(100);
    await new Promise((resolve) => setImmediate(resolve));
  }
  expect(done()).toBeTruthy();
}
const shown = (hash: number) => state().data!.bundle.tooltips[hash]!;
/** A draft store with only what fillDraftCopies uses. */
function draftStore(drafts: Drafts) {
  const listeners = new Set<() => void>();
  const value = { hydrated: true, drafts, retry: vi.fn() };
  return {
    getState: () => value,
    setState: (partial: { drafts: Drafts }) => {
      Object.assign(value, partial);
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubEnv('VITE_API_URL', 'https://worker.example');
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem() {}, removeItem() {} });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
  vi.stubGlobal('indexedDB', new IDBFactory());
  served = files(saved());
  requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requests.push(url);
      if (url.includes('/bundle.json'))
        return served.bundle ? Response.json(served.bundle) : new Response('', { status: 503 });
      if (url.includes('/compendium-copies.json') && served.copies)
        return Response.json(served.copies);
      return new Response('', { status: 404 });
    }),
  );
  app = await load();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('shows the data without its copies, then gives each linked tooltip exactly its own', async () => {
  served.copies = undefined;
  await state().load();
  expect(state()).toMatchObject({ status: 'ready', copies: 'loading' });
  // Linked, with a copy that has not arrived: never the same as not linked.
  expect(app.isPendingLink(shown(10).compendium)).toBe(true);
  expect(shown(10).compendium!.rowKey).toBe('Row');
  expect(shown(12).compendium).toBeUndefined();

  served.copies = files(saved()).copies;
  await until(() => state().copies === 'ready');
  expect(state().data!.bundle.tooltips).toEqual(saved());
});

it('reads a data file that still holds the copies, without asking for the second file', async () => {
  const { bundle } = files(saved());
  served.bundle = { ...bundle, tooltips: saved(), compendiumLinks: undefined as never };
  await state().load();
  expect(state()).toMatchObject({ status: 'ready', copies: 'ready' });
  expect(state().data!.bundle.tooltips).toEqual(saved());
  expect(requests.some((url) => url.includes('compendium-copies'))).toBe(false);
});

it('accepts copies of another commit when they hold every one the data names', async () => {
  served.copies = files({ ...saved(), 13: tooltip(13, 'New', link('Other')) }, 2).copies;
  await state().load();
  await until(() => state().copies === 'ready');
  expect(shown(10)).toEqual(saved()[10]);
});

it('says so when a copy is missing, keeps trying, and takes both files again', async () => {
  const newer = files(saved('Newer'), 2);
  served.bundle = newer.bundle;
  await state().load();
  await until(() => state().copies === 'failed');
  expect(app.isPendingLink(shown(10).compendium)).toBe(true);

  served = newer;
  const ready = app.whenCopiesReady(); // Asks again at once.
  await until(() => state().copies === 'ready');
  await ready;
  expect(shown(10)).toEqual(saved('Newer')[10]);
});

it('rejects what waits for the copies when they do not load', async () => {
  served.copies = undefined;
  await state().load();
  const waiting = expect(app.whenCopiesReady()).rejects.toThrow('could not be loaded');
  await until(() => state().copies === 'failed');
  await waiting;
});

it('keeps the copies through a later reload, and waits for new ones before showing it', async () => {
  await state().load();
  await until(() => state().copies === 'ready');
  served = files(saved('Newer'), 2);
  const seen: boolean[] = [];
  const stop = app.useDataStore.subscribe(() => seen.push(app.isPendingLink(shown(10).compendium)));
  await state().load({ background: true });
  stop();
  expect(seen).not.toContain(true);
  expect(shown(10)).toEqual(saved('Newer')[10]);
});

it('has its copies after a failed refresh, also when they arrive after it', async () => {
  await state().load();
  await until(() => state().copies === 'ready');
  served.bundle = undefined;
  await state().load({ background: true });
  expect(state()).toMatchObject({ status: 'error', copies: 'ready' });
  await app.whenCopiesReady();

  app = await load();
  served = { ...files(saved()), copies: undefined };
  await state().load();
  served = { copies: files(saved()).copies, bundle: undefined };
  await state().load({ background: true });
  expect(state()).toMatchObject({ status: 'error', copies: 'loading' });
  const ready = app.whenCopiesReady();
  await until(() => state().copies === 'ready');
  expect(state().status).toBe('error');
  await ready;
});

it('keeps the loaded data when a refresh gets no copies, and heals on the next one', async () => {
  await state().load();
  await until(() => state().copies === 'ready');
  // GitHub still serves an older data file, beside the copies of a newer one.
  served = { ...files(saved('Stale'), 2), copies: files(saved('Newer'), 3).copies };
  await state().load({ background: true });
  expect(state()).toMatchObject({ status: 'ready', refreshing: false, refreshFailed: true });
  expect(shown(10)).toEqual(saved()[10]);

  served = files(saved('Newer'), 3);
  requests = [];
  await state().load({ background: true });
  expect(requests.find((url) => url.includes('/bundle.json'))).toContain('?at=');
  expect(state()).toMatchObject({ status: 'ready', copies: 'ready', refreshFailed: false });
  expect(shown(10)).toEqual(saved('Newer')[10]);
});

it('opens on new data without its copies when a failed load is tried again', async () => {
  await state().load();
  await until(() => state().copies === 'ready');
  served.bundle = undefined;
  await state().load({ background: true });
  expect(state().status).toBe('error');
  served = { ...files(saved('Newer'), 2), copies: undefined };
  await state().load();
  expect(state()).toMatchObject({ status: 'ready', copies: 'loading' });
  served = files(saved('Newer'), 2);
  await until(() => state().copies === 'ready');
  expect(shown(10)).toEqual(saved('Newer')[10]);
});

it('never stays on loading when the automatic reload fails after a failed refresh', async () => {
  const newer = files(saved('Newer'), 2);
  served.copies = newer.copies;
  await state().load();
  served.bundle = undefined;
  await state().load({ background: true });
  expect(state().status).toBe('error');
  requests = [];
  await until(() => requests.some((url) => url.includes('/bundle.json')));
  await until(() => state().status !== 'loading');
  expect(state().status).toBe('error');
  served = newer;
  await until(() => state().status === 'ready' && state().copies === 'ready');
});

it('gives a draft made before the copies loaded its copy, and stores it whole', async () => {
  served.copies = undefined;
  await state().load();
  const base = shown(10);
  const store = draftStore({ 10: { base, next: { ...base, text: tooltip(10, 'Mine').text } } });
  const stop = app.fillDraftCopies(store);
  expect(app.pendingDraft(store.getState().drafts[10]!)).toBe(true);
  expect(store.getState().retry).not.toHaveBeenCalled();

  served.copies = files(saved()).copies;
  await until(() => state().copies === 'ready');
  expect(store.getState().retry).toHaveBeenCalledTimes(1);
  expect(store.getState().drafts[10]).toEqual({
    base: saved()[10],
    next: tooltip(10, 'Mine', link('Copy')),
  });
  stop();
});

it('stores such a draft without a false copy, for this build and for older ones', async () => {
  served.copies = undefined;
  await state().load();
  const base = shown(10);
  const draft = { base, next: { ...base, text: tooltip(10, 'Mine').text } };
  const bucket = app.createIndexedDbStorage('pending-test');
  vi.useRealTimers();
  await bucket.read();
  await bucket.write({ 10: draft });

  const raw = await new Promise<Drafts>((resolve, reject) => {
    const open = indexedDB.open('clarity-editor-v2');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const get = open.result.transaction('drafts').objectStore('drafts').get('pending-test');
      get.onsuccess = () => resolve(get.result as Drafts);
      get.onerror = () => reject(get.error);
    };
  });
  expect(JSON.stringify(raw)).not.toMatch(/pendingCopy|snapshot"/);
  // An older build sees a link that neither side touched.
  expect(raw[10]!.base.compendium).toBeUndefined();
  expect(raw[10]!.next.compendium).toBeUndefined();
  // This one knows which copy is missing.
  expect(await bucket.read()).toEqual({ 10: draft });
});

it('takes the saved link when the copy of a stored draft is no longer in the data', async () => {
  const gone = { ...link('Gone'), snapshot: app.pendingCell('0'.repeat(32)) };
  const store = draftStore({
    10: { base: tooltip(10, 'Ten', gone), next: tooltip(10, 'Mine', { ...gone }) },
    12: { base: tooltip(12, 'Twelve', { ...gone }), next: tooltip(12, 'Mine', { ...gone }) },
  });
  await state().load();
  await until(() => state().copies === 'ready');
  const stop = app.fillDraftCopies(store);
  expect(store.getState().drafts[10]).toEqual({
    base: saved()[10],
    next: tooltip(10, 'Mine', link('Copy')),
  });
  expect(store.getState().drafts[12]!.next.compendium).toBeUndefined();
  stop();
});

it('never turns a link edited while its copy was missing into a change to a newer link', async () => {
  const gone = { ...link('Gone'), snapshot: app.pendingCell('0'.repeat(32)) };
  const store = draftStore({
    10: { base: tooltip(10, 'Ten', gone), next: tooltip(10, 'Ten', link('Restored')) },
    11: { base: tooltip(11, 'Eleven', { ...gone }), next: tooltip(11, 'Eleven') },
  });
  served = files(saved('Newer'));
  await state().load();
  await until(() => state().copies === 'ready');
  app.fillDraftCopies(store)();
  const save = (hash: 10 | 11) => {
    const { base, next } = store.getState().drafts[hash]!;
    return merge3(base, saved('Newer')[hash], next);
  };
  expect(store.getState().drafts[10]!.next.compendium).toEqual(link('Restored'));
  expect(save(10)).toMatchObject({ ok: false, conflicts: [{ field: 'compendium' }] });
  expect(save(11)).toMatchObject({ ok: true, merged: saved('Newer')[11] });
});

it('leaves a restored link out when the tooltip was unlinked while its copy was missing', async () => {
  const gone = { ...link('Gone'), snapshot: app.pendingCell('0'.repeat(32)) };
  const store = draftStore({
    12: { base: tooltip(12, 'Twelve', gone), next: tooltip(12, 'Restored', link('Restored')) },
  });
  await state().load();
  await until(() => state().copies === 'ready');
  app.fillDraftCopies(store)();
  const { base, next } = store.getState().drafts[12]!;
  expect(merge3(base, saved()[12], next)).toEqual({ ok: true, merged: tooltip(12, 'Restored') });
});

it('adopts a signed-out draft that was stored before the copies loaded', async () => {
  served.copies = undefined;
  await state().load();
  const signedOut = app.useDraftStore.getState();
  await signedOut.hydrate();
  signedOut.edit(shown(10), 'en', 'Mine', 'alice');
  await signedOut.flush();

  // Signing in loads the page again.
  app = await load();
  served = files(saved());
  await state().load();
  await until(() => state().copies === 'ready');
  app.fillDraftCopies(app.useDraftStore);
  const drafts = () => app.useDraftStore.getState();
  await drafts().activate(7);
  expect(await drafts().adopt()).toEqual({ adopted: 1, left: 0 });
  expect(drafts().drafts[10]!.next.compendium).toEqual(link('Copy'));
  expect(await app.draftStorage.read()).toEqual({});
});

/** A BroadcastChannel whose messages arrive only when `deliver` is called. */
function heldChannel() {
  const open = new Set<Channel>();
  const held: (() => void)[] = [];
  class Channel {
    onmessage?: (event: { data: unknown }) => void;
    constructor() {
      open.add(this);
    }
    postMessage(data: unknown) {
      held.push(() => open.forEach((other) => other !== this && other.onmessage?.({ data })));
    }
    close() {
      open.delete(this);
    }
  }
  vi.stubGlobal('BroadcastChannel', Channel);
  return {
    get waiting() {
      return held.length;
    },
    async deliver() {
      for (const send of held.splice(0)) send();
      // The tabs look at what is stored before they decide.
      for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

it.each([
  ['first', 'after each write'],
  ['first', 'after both writes'],
  ['first', 'while the second writes'],
  ['second', 'after each write'],
  ['second', 'after both writes'],
  ['second', 'while the second writes'],
])(
  'lets two tabs store the same draft whole: the %s one first, messages %s',
  async (order, when) => {
    const channel = heldChannel();
    served.copies = undefined;
    await state().load();
    const first = app.useDraftStore.getState();
    await first.activate(7);
    first.edit(shown(10), 'en', 'Mine', 'alice');
    await first.flush();

    const tabs = [await load(), await load()];
    for (const tab of tabs) {
      tab.fillDraftCopies(tab.useDraftStore);
      await tab.useDataStore.getState().load();
      await tab.useDraftStore.getState().activate(7);
    }
    if (order === 'second') tabs.reverse();
    served = files(saved());
    for (const tab of tabs) {
      app = tab;
      await until(() => state().copies === 'ready');
      if (when === 'while the second writes') await channel.deliver();
      await tab.useDraftStore.getState().flush();
      if (when === 'after each write') await channel.deliver();
    }
    await channel.deliver();
    expect(channel.waiting).toBe(0);
    for (const tab of tabs) {
      expect(tab.useDraftStore.getState()).toMatchObject({ error: null, external: false });
      expect(tab.useDraftStore.getState().drafts[10]!.base).toEqual(saved()[10]);
    }
    // A different draft is still never overwritten: the second edit starts before the first arrives.
    const [one, two] = tabs.map((tab) => tab.useDraftStore.getState());
    one!.edit(saved()[10], 'en', 'One', 'alice');
    await one!.flush();
    two!.edit(saved()[10], 'en', 'Two', 'alice');
    await two!.flush();
    expect(tabs[1]!.useDraftStore.getState().error).toContain('NOT safely stored');
    await channel.deliver();
    expect(tabs.map((tab) => tab.useDraftStore.getState().external)).toEqual([false, true]);
  },
);

it('merges a pending draft from another tab without dropping or inventing a link', () => {
  const pending = { ...link('Copy'), snapshot: app.pendingCell('1'.repeat(32)) };
  const draft = (text: string, base: CompendiumLink, next = base) => ({
    base: tooltip(10, 'Ten', base),
    next: tooltip(10, text, next),
  });
  const unedited = app.reconcileDrafts(
    {},
    { 10: draft('Mine', pending) },
    { 10: draft('Mine', link('Copy')) },
  );
  expect(unedited[10]!.next.compendium).toEqual(link('Copy'));
  const relinked = app.reconcileDrafts(
    {},
    { 10: draft('Mine', pending) },
    { 10: draft('Mine', link('Copy'), link('Chosen')) },
  );
  expect(relinked[10]!.next.compendium).toEqual(link('Chosen'));
});

it('keeps a restored link or an Unlink made here when another tab edited the text', () => {
  const pending = { ...link('Copy'), snapshot: app.pendingCell('1'.repeat(32)) };
  const base = tooltip(10, 'Ten', pending);
  const read = { base, next: tooltip(10, 'Before', pending) };
  for (const chosen of [link('Restored'), undefined])
    for (const theirs of [pending, link('Copy')]) {
      const merged = app.reconcileDrafts(
        { 10: read },
        { 10: { base, next: tooltip(10, 'Before', chosen) } },
        { 10: { base: tooltip(10, 'Ten', theirs), next: tooltip(10, 'After', theirs) } },
      )[10]!;
      expect(merged.next.compendium).toEqual(chosen);
      expect(merged.next.text.en!.text).toBe('After');
      // The other way round it is their edit, and stays too.
      const kept = app.reconcileDrafts(
        { 10: read },
        { 10: { base, next: tooltip(10, 'After', pending) } },
        { 10: { base, next: tooltip(10, 'Before', chosen) } },
      )[10]!;
      expect(kept.next.compendium).toEqual(chosen);
    }
});

it('waits for the copies when Save is pressed early, then reviews whole tooltips', async () => {
  served.copies = undefined;
  await state().load();
  const base = shown(10);
  const next = { ...base, text: tooltip(10, 'Mine').text };
  app.reviewSaveChanges([{ hash: 10, base, next }]);
  expect(app.useSaveState.getState().review).toBeNull();
  expect(app.useSaveNotice.getState().notice).toContain('Loading the saved Compendium copies');

  served.copies = files(saved()).copies;
  await until(() => app.useSaveState.getState().review);
  expect(app.useSaveState.getState().review!.changes).toEqual([
    { hash: 10, base: saved()[10], next: tooltip(10, 'Mine', link('Copy')) },
  ]);
  expect(app.useSaveNotice.getState().notice).toBeNull();
});

it('forgets a waiting Save on an account change, and checks the button’s conditions again', async () => {
  served.copies = undefined;
  await state().load();
  app.fillDraftCopies(app.useDraftStore);
  const auth = (await import('./auth')).useAuthStore;
  auth.setState({ user: { id: 7, login: 'alice', role: 'editor' } });
  const drafts = app.useDraftStore.getState();
  await drafts.activate(7);
  drafts.edit(shown(10), 'en', 'Mine', 'alice');
  const notice = () => app.useSaveNotice.getState().notice;

  app.openDraftSaveReview();
  expect(notice()).toContain('Loading the saved');
  app.cancelWaitingSave();
  expect(notice()).toBeNull();

  app.openDraftSaveReview();
  auth.setState({ user: { id: 7, login: 'alice', role: null } });
  served = files(saved());
  await until(() => state().copies === 'ready');
  await until(() => notice()?.includes('cannot save'));
  expect(app.useSaveState.getState().review).toBeNull();

  auth.setState({ user: { id: 7, login: 'alice', role: 'editor' } });
  app.openDraftSaveReview();
  expect(app.useSaveState.getState().review!.changes).toHaveLength(1);
});

it('does not open a cancelled Save when the copies arrive', async () => {
  served.copies = undefined;
  await state().load();
  app.reviewSaveChanges([{ hash: 10, base: shown(10), next: shown(10) }]);
  app.cancelWaitingSave();
  served = files(saved());
  await until(() => state().copies === 'ready');
  await vi.advanceTimersByTimeAsync(100);
  expect(app.useSaveState.getState().review).toBeNull();
});

it('says nothing was saved when the copies do not load, and never sends a stand-in', async () => {
  served.copies = undefined;
  await state().load();
  const base = shown(10);
  app.reviewSaveChanges([{ hash: 10, base, next: base }]);
  await until(() => app.useSaveNotice.getState().notice?.includes('Nothing was saved'));
  expect(app.useSaveState.getState().review).toBeNull();

  const body = JSON.stringify({ changes: [{ hash: 10, base, next: base }] });
  await expect(app.apiRequest('/save', { method: 'POST', body })).rejects.toThrow(
    'nothing was sent',
  );
  expect(requests.some((url) => url.startsWith('https://worker.example'))).toBe(false);
});

it('ignores fields it does not know, and lists only the tooltips it cannot read', async () => {
  const file = files(saved()).bundle;
  const { tooltips, compendiumLinks } = file;
  served.bundle = {
    ...file,
    future: 1,
    tooltips: {
      ...tooltips,
      11: { ...(tooltips[11] as object), archive: 7 },
      12: {
        ...(tooltips[12] as object),
        added: 1,
        text: { en: { ...tooltip(12, 'Twelve').text.en, added: 1 } },
      },
    },
    compendiumLinks: { ...compendiumLinks, 10: { ...(compendiumLinks[10] as object), added: 1 } },
  } as typeof file;
  await state().load();
  await until(() => state().copies === 'ready');
  const { bundle } = state().data!;
  expect(bundle.unreadable).toEqual([11]);
  expect(bundle.tooltips).toEqual({ 10: saved()[10], 12: saved()[12] });
});

it('asks for a reload when the data is newer than this build, or the Worker refuses it', async () => {
  await state().load();
  expect(app.siteOutdated()).toBe(false);
  served.bundle = { ...files(saved()).bundle, dataVersion: dataVersion + 1 };
  await state().load({ background: true });
  expect(app.siteOutdated()).toBe(true);

  app = await load();
  // The AI relay passes its provider's status on, which says nothing about this site.
  vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 426 }));
  await app.apiRequest('/ai/openai/models', { method: 'POST', body: '{}' });
  expect(app.siteOutdated()).toBe(false);
  vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 426 }));
  const refused = await app.apiRequest('/batches?x=1', { method: 'POST', body: '{}' });
  await expect(app.failure(refused)).rejects.toThrow(/^The site has been updated\. Reload/);
  expect(app.siteOutdated()).toBe(true);
  expect(vi.mocked(fetch).mock.lastCall![0]).toBe(
    `https://worker.example/batches?x=1&dataVersion=${dataVersion}`,
  );
});

it('sends the data version with a direct save, globals included', async () => {
  const { save } = await import('../services/api');
  const next: Tooltip = {
    hash: 2,
    custom: { name: 'damage', categoryId: 'globals' },
    associated: [],
    text: { en: { text: '20%', updatedAt: '2026-12-01T00:00:00Z', updatedBy: 'alice' } },
  };
  await save([{ hash: 2, global: 'g_damage0001', base: null, next }], 'Save').catch(() => {});
  const [url, init] = vi.mocked(fetch).mock.lastCall!;
  const { origin, pathname, searchParams } = new URL(String(url));
  expect(origin + pathname).toBe('https://worker.example/save');
  expect(searchParams.get('dataVersion')).toBe(String(dataVersion));
  expect(JSON.parse(String(init!.body)).globals).toMatchObject([{ id: 'g_damage0001' }]);
});
