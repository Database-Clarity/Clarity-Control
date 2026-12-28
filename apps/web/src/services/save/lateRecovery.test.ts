// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useConflictStore } from '../../stores/conflicts';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { readSaveReceipts, writeSaveReceipt } from '../draftStorage';
import { editorData, tooltip } from './fixtures.testSupport';
import { browserId, openSaves, useLateSaves, type LateSave } from './lateSaves';
import { useSaveNotice } from './notice';
import { startSaveRecovery } from './recovery';

/** The next visit after a large save failed: recovery.ts and the note both know about it. */
const mocks = vi.hoisted(() => ({
  outcome: vi.fn(),
  conflicts: vi.fn(),
  seen: vi.fn<(ids: string[]) => void>(),
}));
vi.mock('./stagedCurrentSave', async (original) => ({
  ...(await original<typeof import('./stagedCurrentSave')>()),
  readCurrentSaveOutcome: mocks.outcome,
  readStagedConflicts: mocks.conflicts,
}));
vi.mock('../apiAuth', async (original) => ({
  ...(await original<typeof import('../apiAuth')>()),
  apiRequest: async (path: string, init?: RequestInit) => {
    if (path === '/save/seen')
      mocks.seen((JSON.parse(String(init!.body)) as { ids: string[] }).ids);
    return new Response('{}');
  },
}));

const next = { ...tooltip, text: { en: { ...tooltip.text.en!, text: 'Mine' } } };
const later = { ...tooltip, text: { en: { ...tooltip.text.en!, text: 'Edited since' } } };
const stored = new Map<string, string>();
let id: string;
let visits = 100;
let stop: () => void;
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
  mocks.outcome.mockReset();
  mocks.conflicts.mockReset();
  mocks.seen.mockReset();
  useSaveNotice.getState().dismiss();
  useLateSaves.setState({ saves: [], asking: [] });
  id = `01KDA00000000000000000${++visits}A`;
});
afterEach(() => {
  stop();
  vi.unstubAllGlobals();
});

async function visit(draft = next) {
  await writeSaveReceipt('7', 'one', {
    id: 'one',
    at: Date.now(),
    stageId: id,
    confirmed: false,
    tooltips: [next],
    submitted: { 123: { base: tooltip, next } },
  });
  useDataStore.setState({ status: 'ready', data: editorData(), copies: 'ready' });
  useDraftStore.setState({
    drafts: { 123: { base: tooltip, next: draft } },
    hydrated: true,
    owner: '7',
    generation: visits,
    error: null,
    external: false,
  });
  stop = startSaveRecovery();
}
const adopt = (ended: LateSave['ended']) =>
  useLateSaves
    .getState()
    .adopt(
      [{ id, at: 1, keys: ['123'], more: 0, browser: browserId(true), ended, reason: null }],
      '7',
      () => true,
    );
const noted = () => openSaves(useLateSaves.getState()).map((save) => save.id);
const reported = () => vi.waitFor(() => expect(useSaveNotice.getState().notice).not.toBeNull());

it('shows the note of a large save that never reached the publisher', async () => {
  // Its record is still being uploaded: GET /save/stage answers 404.
  mocks.outcome.mockRejectedValue(new Error('API HTTP 404'));
  await visit();
  await adopt('failed');
  await vi.waitFor(() => expect(noted()).toEqual([id]));
  // The same when the note arrives last.
  await adopt('failed');
  expect(noted()).toEqual([id]);
  expect(useSaveNotice.getState().notice).toBeNull();
  expect(mocks.seen).not.toHaveBeenCalled();
});

it.each(['before', 'after'])('says it once when the note arrives %s the report', async (when) => {
  let answer!: (value: object) => void;
  mocks.outcome.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await visit();
  if (when === 'before') await adopt('failed');
  expect(noted()).toEqual([]);
  answer({ status: 'failed', error: 'No' });
  await reported();
  await vi.waitFor(() => expect(mocks.seen.mock.calls).toEqual([[[id]]]));
  expect(await readSaveReceipts('7')).toEqual([]);
  if (when === 'after') await adopt('failed');
  expect(noted()).toEqual([]);
});

it('offers the conflicts of unchanged drafts, and leaves changed ones to the note', async () => {
  mocks.outcome.mockResolvedValue({ status: 'conflicts', head: 'head' });
  mocks.conflicts.mockResolvedValue([
    { hash: 123, base: tooltip, head: later, next, fields: ['text.en'] },
  ]);
  await visit();
  await reported();
  expect(Object.keys(useConflictStore.getState().sessions)).toEqual(['123']);
  await vi.waitFor(() => expect(mocks.seen.mock.calls).toEqual([[[id]]]));
  stop();

  useSaveNotice.getState().dismiss();
  id = `01KDA00000000000000000${++visits}A`;
  await visit(later);
  await adopt('changed');
  await vi.waitFor(() => expect(noted()).toEqual([id]));
  expect(useSaveNotice.getState().notice).toBeNull();
  expect(mocks.seen).toHaveBeenCalledTimes(1);
});
