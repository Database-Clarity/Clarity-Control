import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dataVersion, type CompendiumLink, type Tooltip } from '@clarity/core';
import { splitCompendiumCopies } from '../../../../scripts/publisher/compendiumCopies';
import type { Drafts } from '../services/draftStorage';

// The split data file end to end: what the publisher writes, read by the real loaders and store.
vi.mock('../services/generator', () => ({
  loadGenerator: async () => ({ categories: [], items: {}, aliases: {} }),
  loadSandboxConflicts: async () => ({}),
}));
vi.mock('../features/navigation/catalog', () => ({ prepareNavigationGroups() {} }));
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

let served: ReturnType<typeof files>;
let requests: string[];
let app: Awaited<ReturnType<typeof load>>;
async function load() {
  vi.resetModules();
  const [data, drafts, storage, copies, pending, api, version, save, notice, rebase] =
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
  served = files(saved());
  requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requests.push(url);
      if (url.includes('/bundle.json')) return Response.json(served.bundle);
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
  served.bundle = { ...served.bundle, tooltips: saved(), compendiumLinks: undefined as never };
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
  const { tooltips, compendiumLinks } = served.bundle;
  served.bundle = {
    ...served.bundle,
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
  } as typeof served.bundle;
  await state().load();
  await until(() => state().copies === 'ready');
  const { bundle } = state().data!;
  expect(bundle.unreadable).toEqual([11]);
  expect(bundle.tooltips).toEqual({ 10: saved()[10], 12: saved()[12] });
});

it('asks for a reload when the data is newer than this build, or the Worker refuses it', async () => {
  await state().load();
  expect(app.siteOutdated()).toBe(false);
  served.bundle = { ...served.bundle, dataVersion: dataVersion + 1 };
  await state().load({ background: true });
  expect(app.siteOutdated()).toBe(true);

  app = await load();
  vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 426 }));
  const refused = await app.apiRequest('/batches?x=1', { method: 'POST', body: '{}' });
  await expect(app.failure(refused)).rejects.toThrow(/^The site has been updated\. Reload/);
  expect(app.siteOutdated()).toBe(true);
  expect(vi.mocked(fetch).mock.lastCall![0]).toBe(
    `https://worker.example/batches?x=1&dataVersion=${dataVersion}`,
  );
});
