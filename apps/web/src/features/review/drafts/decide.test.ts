// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { EditorData } from '../../../stores/data';
import { useAuthStore } from '../../../stores/auth';
import { useDraftStore } from '../../../stores/drafts';
import { useSaveState } from '../../../services/save/state';
import { archiveSavedProposals, useAiHunks } from '../../ai/hunkStore';
import { rejectedDrafts } from '../../ai/rejectedDrafts';
import { recordAccepted } from './decide';
import { draftState, waitingDrafts, type DraftRow } from './model';
import { useDraftReview } from './store';
import { byHash, dataFor, realDrafts } from './testData.testSupport';

const post = vi.hoisted(() => vi.fn());
vi.mock('../../../services/editorDrafts', async (original) => ({
  ...(await original<typeof import('../../../services/editorDrafts')>()),
  allEditorDrafts: async () => ({ drafts: byHash(), unread: [] }),
}));
vi.mock('../../ai/archive', () => ({ postArchivedProposal: post, sendArchivedProposals: vi.fn() }));
vi.mock('../../../services/apiAuth', async (original) => ({
  ...(await original<typeof import('../../../services/apiAuth')>()),
  apiRequest: vi.fn(async () => new Response(null, { status: 503 })),
}));

let data: EditorData;
let rows: DraftRow[];
const drafts = () => useDraftStore.getState().drafts;
const review = () => useDraftReview.getState();
const listed = () => waitingDrafts(data, byHash(), rejectedDrafts()).map(({ hash }) => hash);
const row = (hash: number) => rows.find((one) => one.hash === hash)!;
const stateOf = (one: DraftRow) => draftState(one, drafts()[one.hash], data);

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
  sessionStorage.clear();
  post.mockReset();
  data = dataFor();
  rows = waitingDrafts(data, byHash(), {});
  useAuthStore.setState({ user: { id: 1, login: 'fixture', role: 'maintainer' } as never });
  useDraftStore.setState({ hydrated: true, drafts: {} });
  useAiHunks.setState({ counts: {}, sessions: {} });
  useDraftReview.setState({ steps: [], message: '' });
});
afterEach(() => useSaveState.setState({ inFlight: false }));

it('leaves the same unsaved edit as loading the draft in the editor and keeping every change', () => {
  vi.useFakeTimers({ now: new Date('2026-12-26T20:00:00Z') });
  try {
    for (const { hash, draft } of rows)
      useDraftStore
        .getState()
        .edit(
          data.bundle.tooltips[hash] ?? { hash, text: {}, associated: [] },
          'en',
          draft.english,
          'fixture',
        );
    const byHand = drafts();
    useDraftStore.setState({ drafts: {} });
    review().accept(rows, data);
    expect(drafts()).toEqual(byHand);
  } finally {
    vi.useRealTimers();
  }
  expect(Object.keys(drafts())).toHaveLength(realDrafts.length);
  for (const one of rows) expect(stateOf(one)).toBe('accepted');
});
it('gives the proposal archive each accepted update with its text, once it is saved', () => {
  review().accept(rows, data);
  expect(post).not.toHaveBeenCalled();
  archiveSavedProposals(new Map(rows.map(({ hash, draft }) => [hash, draft.english])));
  const records = post.mock.calls.map(([record]) => record);
  // A first draft proposes no change to decide, in the editor either.
  expect(records).toHaveLength(rows.length - 1);
  for (const record of records) {
    const { draft } = row(record.hash);
    expect(record).toMatchObject({
      model: draft.model,
      guideSha: draft.styleGuideSha,
      proposed: draft.english,
      saved: draft.english,
    });
    expect(record.changes.length).toBeGreaterThan(0);
    for (const change of record.changes) expect(change.decision).toBe('kept');
  }
});
it('still gives the archive its record when the page was reloaded before the save', () => {
  const one = row(2674202880);
  review().accept([one], data);
  useAiHunks.setState({ counts: {}, sessions: {} });
  recordAccepted([one.draft]);
  recordAccepted([one.draft]);
  archiveSavedProposals(new Map([[one.hash, one.draft.english]]));
  expect(post).toHaveBeenCalledTimes(1);
});
it('takes a whole "Accept all" back in one step, with its records', () => {
  review().accept([row(861489047)], data);
  review().accept(rows.slice(0, 6), data);
  expect(review().message).toBe('Accepted 6 drafts.');
  review().undo(data);
  expect(Object.keys(drafts())).toEqual(['861489047']);
  review().undo(data);
  expect(drafts()).toEqual({});
  expect(useAiHunks.getState().sessions).toEqual({});
  expect(review().undo(data)).toBeUndefined();
});
it('never replaces an edit of the person, and leaves one alone that was made after accepting', () => {
  const [mine, later, other] = rows as [DraftRow, DraftRow, DraftRow];
  const edit = (one: DraftRow, text: string) =>
    useDraftStore.getState().edit(data.bundle.tooltips[one.hash]!, 'en', text, 'fixture');
  edit(mine, 'My own words');
  review().accept([mine, later, other], data);
  expect(drafts()[mine.hash]!.next.text.en!.text).toBe('My own words');
  expect(review().message).toBe('Accepted 2 drafts.');
  edit(later, 'Accepted, then reworded');
  review().undo(data);
  expect(Object.keys(drafts()).sort()).toEqual([String(mine.hash), String(later.hash)].sort());
  expect(review().message).toBe('Undone: 2 drafts. 1 saved or edited since stayed as they are.');
});
/** What a new page starts from: the stores are empty, the tab's and the browser's storage are not. */
async function reload() {
  useAiHunks.setState({ counts: {}, sessions: {} });
  useDraftReview.setState({ drafts: null, steps: [], message: '' });
  await review().load();
}
it('undoes each step after a reload, and "Accept all" still as one', async () => {
  const [first, ...rest] = rows as [DraftRow, ...DraftRow[]];
  review().reject(first);
  review().accept(rest, data);
  await reload();
  review().undo(data);
  expect(drafts()).toEqual({});
  await reload();
  expect(review().steps).toHaveLength(1);
  review().undo(data);
  expect(listed()).toContain(first.hash);
  await reload();
  expect(review().steps).toEqual([]);
});
it('gives another account none of these steps', async () => {
  review().reject(rows[0]!);
  useAuthStore.setState({ user: { id: 2, login: 'other', role: 'maintainer' } as never });
  await reload();
  expect(review().steps).toEqual([]);
});
it('never accepts again over a text that was saved since', () => {
  const one = row(2674202880);
  review().accept([one], data);
  review().takeBack(one, data);
  const now = structuredClone(data);
  now.bundle.tooltips[one.hash]!.text.en!.text = 'Saved by another person';
  review().undo(now);
  expect(drafts()).toEqual({});
  expect(review().message).toBe(`${one.name} saved or edited since: nothing undone.`);
});
it('puts a rejected draft on the account list and archives it as rejecting every change does', () => {
  const update = row(2674202880);
  const first = rows.at(-1)!;
  for (const one of [update, first]) {
    review().reject(one);
    expect(rejectedDrafts()[one.hash]).toBe(one.draft.createdAt);
    expect(listed()).not.toContain(one.hash);
    expect(drafts()).toEqual({});
    review().undo(data);
    expect(listed()).toContain(one.hash);
  }
  // Undo after a reload, when no change is left to reopen.
  review().reject(update);
  useAiHunks.setState({ counts: {}, sessions: {} });
  review().undo(data);
  expect(listed()).toContain(update.hash);
});
it('changes nothing while a save is on its way', () => {
  review().accept([rows[0]!], data);
  useSaveState.setState({ inFlight: true });
  review().accept([rows[1]!], data);
  review().reject(rows[2]!);
  review().takeBack(rows[0]!, data);
  review().undo(data);
  expect(Object.keys(drafts())).toEqual([String(rows[0]!.hash)]);
  expect(rejectedDrafts()).toEqual({});
});
