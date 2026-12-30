// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { EditorData } from '../../../stores/data';
import { useAuthStore } from '../../../stores/auth';
import { useDraftStore } from '../../../stores/drafts';
import { useSaveState } from '../../../services/save/state';
import {
  archiveSavedProposals,
  recordDecisions,
  storedDraftChanges,
  useAiHunks,
} from '../../ai/hunkStore';
import { rejectedDrafts } from '../../ai/rejectedDrafts';
import { setStoredDraftNote } from '../../ai/draftNotes';
import { recordAccepted, sendLateNotes } from './decide';
import { draftState, rejectedRows, waitingDrafts, type DraftRow } from './model';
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
  post.mockImplementation((_row, onKept?: () => void) => onKept?.());
  data = dataFor();
  rows = waitingDrafts(data, byHash(), {});
  useAuthStore.setState({
    user: { id: 1, login: 'fixture', role: 'maintainer', aiArchive: true } as never,
  });
  useDraftStore.setState({ hydrated: true, drafts: {} });
  useAiHunks.setState({ counts: {}, sessions: {} });
  useDraftReview.setState({ drafts: null, steps: [], undone: [], message: '' });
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
  expect(review().message).toBe('Undone: 2 drafts. Changed since, so left alone: 1.');
});
/** What a new page starts from: the stores are empty, the tab's and the browser's storage are not. */
async function reload() {
  useAiHunks.setState({ counts: {}, sessions: {} });
  useDraftReview.setState({ drafts: null, steps: [], undone: [], message: '' });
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
  // Redo survives it as well, in the same steps.
  review().redo(data);
  expect(rejectedDrafts()).toEqual({ [first.hash]: first.draft.createdAt });
  await reload();
  review().redo(data);
  expect(Object.keys(drafts())).toHaveLength(rest.length);
  expect(review().undone).toEqual([]);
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
  expect(review().message).toBe(`Nothing undone: ${one.name} changed since.`);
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

const records = () => post.mock.calls.map(([record]) => record);
const notes = () => records().map(({ note }) => note);
const forgetSessions = () => useAiHunks.setState({ counts: {}, sessions: {} });

it('sends the note with a rejection, and another record only for another note', () => {
  const one = row(2674202880);
  setStoredDraftNote(one.draft, ' Too long. ');
  review().reject(one);
  review().undo(data);
  review().redo(data);
  expect(notes()).toEqual(['Too long.']);
  review().undo(data);
  setStoredDraftNote(one.draft, 'Too long, and wrong.');
  review().redo(data);
  expect(notes()).toEqual(['Too long.', 'Too long, and wrong.']);
});
it('records a rejected first draft as one change, the whole text', () => {
  const first = rows.at(-1)!;
  setStoredDraftNote(first.draft, 'Names no duration.');
  review().reject(first);
  expect(records()).toEqual([
    {
      hash: first.hash,
      model: first.draft.model,
      guideSha: '0'.repeat(40),
      proposed: first.draft.english,
      saved: '',
      changes: [{ old: '', new: first.draft.english, decision: 'undone', note: '' }],
      note: 'Names no duration.',
    },
  ]);
});
it('sends the note of an accepted draft with the save, also of a first draft', () => {
  const [update, first] = [row(2674202880), rows.at(-1)!];
  setStoredDraftNote(update.draft, 'Fine, but shorter next time.');
  review().accept([update, first], data);
  // After a reload, and typed once it was accepted.
  forgetSessions();
  recordAccepted([update.draft, first.draft]);
  setStoredDraftNote(first.draft, 'Good.');
  archiveSavedProposals(new Map([update, first].map((one) => [one.hash, one.draft.english])));
  expect(notes().sort()).toEqual(['Fine, but shorter next time.', 'Good.']);
  for (const { changes } of records())
    for (const { decision } of changes) expect(decision).toBe('kept');
});
it('sends a note that was written after the rejection once, as a new record', () => {
  const one = row(2674202880);
  review().reject(one);
  forgetSessions();
  sendLateNotes([one.draft], data);
  expect(notes()).toEqual(['']);
  setStoredDraftNote(one.draft, 'Wrong number.');
  sendLateNotes([one.draft], data);
  forgetSessions();
  sendLateNotes([one.draft], data);
  expect(notes()).toEqual(['', 'Wrong number.']);
  expect(records()[1]).toEqual({ ...records()[0], note: 'Wrong number.' });
});
it('keeps the note of an undecided draft for itself, and sends one that a save left behind', () => {
  const one = row(2674202880);
  setStoredDraftNote(one.draft, 'Later.');
  sendLateNotes([one.draft], data);
  expect(post).not.toHaveBeenCalled();
  // Accepted and saved from another page after a reload: nothing made its record.
  const saved = structuredClone(data);
  saved.bundle.tooltips[one.hash]!.text.en!.text = one.draft.english;
  sendLateNotes([one.draft], saved);
  sendLateNotes([one.draft], saved);
  expect(records()).toMatchObject([
    { note: 'Later.', saved: one.draft.english, changes: [{ decision: 'kept' }] },
  ]);
  expect(useAiHunks.getState().sessions).toEqual({});
});
it('sends the note beside the text that was saved instead of the draft', () => {
  const one = row(2674202880);
  setStoredDraftNote(one.draft, 'I wrote it myself.');
  const saved = structuredClone(data);
  saved.bundle.tooltips[one.hash]!.text.en!.text = 'My own text.';
  const own = { [one.hash]: {} as never };
  useDraftStore.setState({ drafts: own });
  sendLateNotes([one.draft], saved);
  expect(post).not.toHaveBeenCalled();
  useDraftStore.setState({ drafts: {} });
  // Not safe yet: the same tab still makes no second record.
  post.mockImplementation(() => {});
  sendLateNotes([one.draft], saved);
  sendLateNotes([one.draft], saved);
  expect(records()).toMatchObject([
    { note: 'I wrote it myself.', saved: 'My own text.', changes: [{ decision: 'undone' }] },
  ]);
  expect(rejectedDrafts()).toEqual({});
});
it('sends a note that was changed after an Undo, once own text is saved', () => {
  const one = row(2674202880);
  setStoredDraftNote(one.draft, 'First.');
  review().reject(one);
  review().undo(data);
  setStoredDraftNote(one.draft, 'First. I write it myself.');
  const saved = structuredClone(data);
  saved.bundle.tooltips[one.hash]!.text.en!.text = 'My own text.';
  archiveSavedProposals(new Map([[one.hash, 'My own text.']]));
  sendLateNotes([one.draft], saved);
  sendLateNotes([one.draft], saved);
  expect(notes()).toEqual(['First.', 'First. I write it myself.']);
});
it.each([
  ['A\nB\nC', 'A\nX\nC', 'A\nX', 'kept'],
  ['A\nB\nC', 'A\nC', 'A\nB', 'undone'],
  ['A\nB\nC', 'A\nC', 'A\nC\nD', 'kept'],
  ['Head\nFor 5 s (7 with X).', 'Head\nFor 5 s', 'Mine\nFor 5 s (7 with X).', 'undone'],
])('from %j to %j, saved as %j, is %s', (basedOn, english, text, decision) => {
  const draft = { ...row(2674202880).draft, basedOn, english };
  setStoredDraftNote(draft, 'Note.');
  const saved = structuredClone(data);
  saved.bundle.tooltips[draft.hash]!.text.en!.text = text;
  sendLateNotes([draft], saved);
  expect(records()).toMatchObject([{ changes: [{ decision }] }]);
});
it.each([0, 1])('records a rejected draft as kept once the editor keeps it (%i)', (first) => {
  const one = first ? rows.at(-1)! : row(2674202880);
  setStoredDraftNote(one.draft, 'First.');
  review().reject(one);
  // Loaded in the editor: "Keep all changes", with another note.
  setStoredDraftNote(one.draft, 'First. Good after all.');
  recordDecisions(storedDraftChanges(one.hash, one.draft.createdAt)!, 'kept', one.draft.english);
  expect(rejectedDrafts()).toEqual({});
  sendLateNotes([one.draft], data);
  expect(notes()).toEqual(['First.']);
  archiveSavedProposals(new Map([[one.hash, one.draft.english]]));
  expect(notes()).toEqual(['First.', 'First. Good after all.']);
  for (const { decision } of records()[1]!.changes) expect(decision).toBe('kept');
});
it('never redoes a step on a draft that another one replaced', () => {
  const [first, second] = rows as [DraftRow, DraftRow];
  review().accept([first], data);
  review().undo(data);
  const newer = { ...first.draft, createdAt: '2027-01-01T00:00:00Z', english: 'Newer.' };
  useDraftReview.setState({ drafts: new Map([...byHash(), [first.hash, newer]]) });
  review().redo(data);
  expect(drafts()).toEqual({});
  expect(review().message).toBe(`Nothing redone: ${first.name} changed since.`);
  review().reject(second);
  review().undo(data);
  review().redo(data);
  expect(rejectedDrafts()).toEqual({ [second.hash]: second.draft.createdAt });
});
it('does again what Undo took back, until something new is decided', () => {
  const [first, second, third] = rows as [DraftRow, DraftRow, DraftRow];
  review().accept([first], data);
  review().takeBack(first, data);
  review().reject(first);
  for (let step = 0; step < 3; step++) review().undo(data);
  expect(review().redo(data)).toBe(first.hash);
  expect(stateOf(first)).toBe('accepted');
  review().redo(data);
  expect(drafts()).toEqual({});
  review().redo(data);
  expect(listed()).not.toContain(first.hash);
  expect(review().message).toBe(`Redone: ${first.name}.`);
  expect(review().redo(data)).toBeUndefined();
  review().undo(data);
  review().accept([second], data);
  expect(review().undone).toEqual([]);
  // One of two was edited since: it stays, and the message says so.
  review().accept([first, third], data);
  review().undo(data);
  useDraftStore.getState().edit(data.bundle.tooltips[third.hash]!, 'en', 'My own words', 'fixture');
  review().redo(data);
  expect(review().message).toBe('Redone: 2 drafts. Changed since, so left alone: 1.');
  expect(review().refusal?.text).toBe(review().message);
  expect(drafts()[third.hash]!.next.text.en!.text).toBe('My own words');
});
it('lists the rejected drafts, newest first, and takes one back as a step', async () => {
  const [first, second, third] = rows as [DraftRow, DraftRow, DraftRow];
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    for (const [at, one] of [third, first, second].entries()) {
      vi.setSystemTime(Date.UTC(2026, 11, 30, 12, at));
      review().reject(one);
    }
  } finally {
    vi.useRealTimers();
  }
  const rejected = () => rejectedRows(data, byHash(), rejectedDrafts()).map(({ hash }) => hash);
  expect(rejected()).toEqual([second.hash, first.hash, third.hash]);
  review().restore(first);
  expect(rejected()).toEqual([second.hash, third.hash]);
  expect(listed()).toContain(first.hash);
  await reload();
  review().undo(data);
  expect(rejected()).toContain(first.hash);
  review().redo(data);
  expect(listed()).toContain(first.hash);
});
