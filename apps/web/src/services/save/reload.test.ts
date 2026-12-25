import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GlobalRecord, Tooltip } from '@clarity/core';
import { globalFixtureSnapshot } from '../../../test/globals-entries-fixture';
import type { SaveReceipt } from '../draftStorage';
import { pendingCell } from '../pendingCopy';
import { editorData, english } from './fixtures.testSupport';

const outcome = vi.hoisted(() => vi.fn());
vi.mock('./stagedCurrentSave', async (original) => ({
  ...(await original<typeof import('./stagedCurrentSave')>()),
  readCurrentSaveOutcome: outcome,
}));

// What a page shows after a reload while bundle.json still has the text from before the save.
const now = new Date().toISOString();
const link = (text: string) => ({
  gid: '1',
  rowKey: 'Row',
  snapshot: { plain: text, runs: [{ text }] },
  snapshotAt: english.updatedAt,
});
const german = { ...english, text: 'Alt', sourceUpdatedAt: english.updatedAt };
const base: Tooltip = {
  hash: 123,
  associated: [],
  text: { en: english, de: german },
  compendium: link('Old'),
};
const other: Tooltip = { hash: 400, associated: [], text: { en: english } };
const worded = (text: string, tooltip = base): Tooltip => ({
  ...tooltip,
  text: { ...tooltip.text, en: { ...english, text, updatedAt: now } },
});
const [damage] = globalFixtureSnapshot.entries as GlobalRecord[];
const created: GlobalRecord = { ...damage!, id: 'g_created0001', name: 'Fresh', revision: 'r9' };

let count = 0;
const receipt = (tooltips: Tooltip[], more: Partial<SaveReceipt> = {}): SaveReceipt => ({
  id: `receipt-${++count}`,
  at: Date.now(),
  submitted: {},
  tooltips,
  commit: 'a'.repeat(40),
  confirmed: true,
  ...more,
});

/** The data as fetched: from before the save, and its Compendium copies still load. */
function fetched() {
  const fixture = editorData();
  const pending = { ...link('Old'), snapshot: pendingCell('copy') };
  return {
    ...fixture.bundle,
    generatedAt: new Date(Date.now() - 1000).toISOString(),
    tooltips: { 123: { ...base, compendium: pending }, 400: other } as Record<string, Tooltip>,
    globals: { entries: globalFixtureSnapshot.entries } as never,
  };
}
let stop = () => {};
/** A page of its own: nothing is left of the tab before but the browser's storage. */
async function page(copies: 'loading' | 'ready' = 'loading', loaded = true) {
  vi.resetModules();
  const modules = {
    ...(await import('../../stores/data')),
    ...(await import('../../stores/drafts')),
    ...(await import('../../stores/savedOverlay')),
    ...(await import('../draftStorage')),
    ...(await import('./recovery')),
  };
  const bundle = fetched();
  const data = { ...editorData(), bundle, tooltipSnapshot: bundle };
  modules.useDataStore.setState({ status: 'ready', data: loaded ? data : null, copies });
  const stopRecovery = modules.startSaveRecovery();
  const before = stop;
  stop = () => (before(), stopRecovery());
  return {
    ...modules,
    bundle,
    shown: (hash = 123) => modules.useDataStore.getState().data!.bundle.tooltips[hash],
  };
}
async function reload(...receipts: SaveReceipt[]) {
  const { writeSaveReceipt } = await import('../draftStorage');
  for (const one of receipts) await writeSaveReceipt('7', one.id, one);
  const next = await page();
  await next.useDraftStore.getState().activate(7);
  return next;
}

beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()));
afterEach(() => {
  stop();
  stop = () => {};
  vi.unstubAllGlobals();
});

it.each<[string, Tooltip[]]>([
  ['text', [worded('New')]],
  ['text of several tooltips', [worded('New'), worded('New too', other)]],
  ['translation', [{ ...base, text: { ...base.text, de: { ...german, text: 'Neu' } } }]],
  [
    'mark as reviewed',
    [{ ...base, text: { ...base.text, de: { ...german, sourceUpdatedAt: now } } }],
  ],
  ['association', [{ ...base, associated: [{ hash: 400, kind: 'related' }] }]],
  ['Compendium link', [{ ...base, compendium: link('New') }]],
])('shows a saved %s with the page, before the Compendium copies are here', async (_, saved) => {
  const { shown } = await reload(receipt(saved));
  // The page draws once the drafts are read, which `reload` waited for.
  for (const tooltip of saved) expect(shown(tooltip.hash)).toEqual(tooltip);
});

it('finds a new global before the Compendium copies are here', async () => {
  const { useDataStore } = await reload(receipt([], { globals: [created] }));
  expect(useDataStore.getState().data!.bundle.savedGlobals).toContainEqual(created);
});

it('has the saved text ready for data that loads after the sign-in', async () => {
  const { writeSaveReceipt } = await import('../draftStorage');
  const saved = receipt([worded('New')]);
  await writeSaveReceipt('7', saved.id, saved);
  const { useDraftStore, applySavedOverlay, bundle } = await page('loading', false);
  await useDraftStore.getState().activate(7);
  expect(applySavedOverlay(bundle).tooltips[123]).toEqual(worded('New'));
});

it('does not wait for the answer about a large save', async () => {
  outcome.mockReturnValue(new Promise(() => {}));
  const large = receipt([other], { confirmed: false, stageId: '01K00000000000000000000000' });
  const { useDataStore, shown } = await reload(large, receipt([worded('New')]));
  useDataStore.setState({ copies: 'ready' });
  await vi.waitFor(() => expect(outcome).toHaveBeenCalled());
  expect(shown()).toEqual(worded('New'));
});

it('shows in one open tab what another one saved', async () => {
  const first = await page('ready');
  await first.useDraftStore.getState().activate(7);
  first.useDraftStore.getState().edit(other, 'en', 'New', 'alice');
  await first.useDraftStore.getState().flush();
  const second = await page('ready');
  await second.useDraftStore.getState().activate(7);
  expect(second.useDraftStore.getState().drafts[400]).toBeDefined();

  const saved = receipt([worded('New', other)]);
  await first.writeSaveReceipt('7', saved.id, saved);
  first.useDraftStore.getState().discardAt('400');
  await first.useDraftStore.getState().flush();
  await vi.waitFor(() => expect(second.shown(400)).toEqual(worded('New', other)));
});

it('keeps a later save when an older receipt is read after it', async () => {
  const { rememberSaved, replaySaved, applySavedOverlay, bundle } = await page();
  rememberSaved([worded('Later')]);
  replaySaved([worded('Older')], Date.now() - 60_000);
  expect(applySavedOverlay(bundle).tooltips[123]).toEqual(worded('Later'));
});

it('keeps the new name in a text this tab saved before it renamed a global', async () => {
  const uses = worded(`Deals #${damage!.name} more.`);
  const { useDraftStore, writeSaveReceipt, shown } = await page('ready');
  await useDraftStore.getState().activate(7);
  const { acceptSaved } = await import('./drafts');
  const saved = receipt([uses], { at: Date.now() - 1000 });
  await writeSaveReceipt('7', saved.id, saved);
  acceptSaved({}, [uses]);
  acceptSaved({}, [], 'b'.repeat(40), [], undefined, [
    { ...damage!, name: 'Harm', revision: 'r9' },
  ]);
  expect(shown()!.text.en!.text).toBe('Deals #Harm more.');

  const elsewhere = receipt([worded('New', other)]);
  await writeSaveReceipt('7', elsewhere.id, elsewhere);
  useDraftStore.setState(({ readRevision }) => ({ drafts: { 400: {} as never }, readRevision }));
  useDraftStore.setState(({ readRevision }) => ({ drafts: {}, readRevision: readRevision + 1 }));
  await vi.waitFor(() => expect(shown(400)).toEqual(worded('New', other)));
  expect(shown()!.text.en!.text).toBe('Deals #Harm more.');
});

it('remembers a save it already shows until the fetched data has it', async () => {
  const { replaySaved, applySavedOverlay, bundle } = await page();
  replaySaved([worded('New')], Date.now());
  const shown = applySavedOverlay(bundle);
  applySavedOverlay(shown, Date.now(), bundle);
  // A Refresh that still gets the old file.
  expect(applySavedOverlay(bundle).tooltips[123]).toEqual(worded('New'));
});
