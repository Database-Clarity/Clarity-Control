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
    ...(await import('./state')),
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

it('leaves the data of an open review alone until it closes', async () => {
  const saved = receipt([worded('New')]);
  const { writeSaveReceipt } = await import('../draftStorage');
  await writeSaveReceipt('7', saved.id, saved);
  const { useDraftStore, useSaveState, shown, bundle } = await page('ready');
  useSaveState.setState({ locked: true });
  await useDraftStore.getState().activate(7);
  expect(shown()).toBe(bundle.tooltips[123]);
  useSaveState.getState().close();
  await vi.waitFor(() => expect(shown()).toEqual(worded('New')));
});

it('reads the receipts again after a save whose answer was lost', async () => {
  const { useDraftStore, useSaveState, writeSaveReceipt, shown } = await page('ready');
  await useDraftStore.getState().activate(7);
  const saved = receipt([worded('New')]);
  await writeSaveReceipt('7', saved.id, saved);
  const { progress } = useSaveState.getState();
  useSaveState.setState({ locked: true, progress: { ...progress, phase: 'failed' } });
  useSaveState.getState().close();
  await vi.waitFor(() => expect(shown()).toEqual(worded('New')));
});

it('remembers a group change it already shows until the fetched data has it', async () => {
  const { rememberSavedAliasGroups, applySavedOverlay, bundle } = await page();
  const joined = { groups: { one: { members: [123, 400] } } } as never;
  rememberSavedAliasGroups(joined, 'b'.repeat(40), [400]);
  applySavedOverlay(applySavedOverlay(bundle), Date.now(), bundle);
  expect(applySavedOverlay(bundle).aliasGroups).toBe(joined);
});

it('remembers a save it already shows until the fetched data has it', async () => {
  const { replaySaved, applySavedOverlay, bundle } = await page();
  replaySaved([worded('New')], Date.now());
  const shown = applySavedOverlay(bundle);
  applySavedOverlay(shown, Date.now(), bundle);
  // A Refresh that still gets the old file.
  expect(applySavedOverlay(bundle).tooltips[123]).toEqual(worded('New'));
});

it('keeps a saved text that shows after signing out, and reads no other account', async () => {
  const { useDraftStore, writeSaveReceipt, shown } = await reload(receipt([worded('New')]));
  const theirs = receipt([worded('Of account 7', other)]);
  await writeSaveReceipt('7', theirs.id, theirs);
  for (const account of [null, 8]) {
    await useDraftStore.getState().activate(account);
    expect(shown()).toEqual(worded('New'));
    expect(shown(400)).toEqual(other);
  }
});

it('leaves a page alone that signs out while the receipts are read', async () => {
  const { writeSaveReceipt } = await import('../draftStorage');
  const saved = receipt([worded('New')]);
  await writeSaveReceipt('7', saved.id, saved);
  const { useDraftStore, shown, bundle } = await page();
  const first = useDraftStore.getState().activate(7);
  await useDraftStore.getState().activate(null);
  await first;
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(shown()).toBe(bundle.tooltips[123]);
});

it('counts the 15 minutes of a large save from when it is confirmed', async () => {
  outcome.mockResolvedValue({ status: 'saved', commit: 'c'.repeat(40), savedAt: Date.now() });
  vi.stubGlobal('fetch', async () => Response.json(worded('Landed late')));
  const sent = receipt([worded('Landed late')], {
    at: Date.now() - 20 * 60_000,
    confirmed: false,
    stageId: '01K00000000000000000000000',
  });
  const { useDataStore, readSaveReceipts, shown } = await reload(sent);
  useDataStore.setState({ copies: 'ready' });
  await vi.waitFor(() => expect(shown()).toEqual(worded('Landed late')));
  expect((await readSaveReceipts('7'))[0]!.at).toBeGreaterThan(Date.now() - 60_000);
});
