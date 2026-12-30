import { create } from 'zustand';
import type { Drafts } from '../../services/draftStorage';
import { useDraftStore } from '../../stores/drafts';
import { postArchivedProposal, type ArchivedProposal } from './archive';
import {
  draftNote,
  noteGoes,
  noteSent,
  setStoredDraftNote,
  useStoredDraftNote,
  type DraftRef,
} from './draftNotes';
import { rejectDraftUpdate, rejectedDrafts, restoreDraftUpdate } from './rejectedDrafts';

/** Both note fields stop here (the Worker refuses longer ones with 413). */
export const aiNoteLimit = 500;

export type ProposalDecision = 'kept' | 'undone';

/** One proposed AI change: what it replaced, what the model wrote, the person's note, its fate. */
export interface ProposalChange {
  old: string;
  /** The model's new text (as proposed; later typing is in the saved text). */
  new: string;
  note: string;
  decision?: ProposalDecision;
  /** The fate a Ctrl+Z reopened; a redo puts it back (the hunk is gone again). */
  restored?: ProposalDecision;
}

/** One draft run: the context a later style comparison needs (owner archive, spec 13 Q2). */
export interface ProposalSession {
  /** Names the run in this tab: its record changes, a save that was sent keeps the old one. */
  run: number;
  hash: number;
  model: string;
  guideSha: string;
  proposed: string;
  /** A note on the whole draft; a stored draft's is in draftNotes.ts. */
  note: string;
  changes: Readonly<Record<number, ProposalChange>>;
  /** Set when the changes came from a stored draft update, not a model run in this tab. */
  stored?: StoredDraft;
  /**
   * A stored draft undone completely was archived with these notes; it stays here in case Ctrl+Z
   * reopens it.
   */
  rejected?: string;
}

export type ProposalSessions = Readonly<Record<number, readonly ProposalSession[]>>;

export interface StoredDraft {
  createdAt: string;
  /** What was mismatched and why the text changed; a first draft has none. */
  mismatchNote?: string;
  /** What its writer asks the owner to decide. */
  question?: string;
}

export interface ProposalStarted {
  model: string;
  guideSha: string;
  proposed: string;
  changes: readonly { id: number; old: string; new: string }[];
  stored?: StoredDraft;
}

/**
 * Undecided AI changes per tooltip hash, for the places outside the editor that must wait for
 * them: Save (SavePanel) and leaving the entry (the route blocker). Only English is drafted (D6),
 * so the tooltip hash is the key. An editor that is destroyed or loads another text reports none.
 *
 * It also holds each draft run's notes and change records until Save stores them (S6). Notes are
 * session state like the changes themselves: a reload keeps the ordinary unsaved draft but not the
 * notes (listed OPEN in the S6 report). Only the note on a whole stored draft survives one.
 */
export const useAiHunks = create<{
  counts: Readonly<Record<number, number>>;
  /** Pending draft runs per tooltip hash, oldest first; a posted run is removed. */
  sessions: ProposalSessions;
}>(() => ({ counts: {}, sessions: {} }));

export function reportHunkCount(hash: number | undefined, count: number) {
  if (hash === undefined || !Number.isFinite(hash)) return;
  const { counts } = useAiHunks.getState();
  if ((counts[hash] ?? 0) === count) return;
  const next = { ...counts };
  if (count) next[hash] = count;
  else delete next[hash];
  useAiHunks.setState({ counts: next });
}

/** The note the person wrote on one proposed change, '' when there is none. */
export function useChangeNote(hunkId: number): string {
  return useAiHunks((state) => {
    for (const list of Object.values(state.sessions))
      for (const session of list) {
        const change = session.changes[hunkId];
        if (change) return change.note;
      }
    return '';
  });
}

/** The latest draft run's note on the whole draft, '' when there is none. */
export function useDraftNote(hash: number): string {
  const session = useAiHunks((state) => state.sessions[hash]?.at(-1));
  const stored = useStoredDraftNote(session && refOf(session));
  return session?.stored ? stored : (session?.note ?? '');
}

/** The stored draft being decided, undefined for a model run in this tab. */
export function useStoredDraft(hash: number): StoredDraft | undefined {
  return useAiHunks((state) => state.sessions[hash]?.at(-1)?.stored);
}

const refOf = ({ hash, stored }: ProposalSession) =>
  stored && { hash, createdAt: stored.createdAt };

let nextRun = 1;
/** Runs stored already, so a queued save that lands later stores none of them again. */
const archived = new Set<number>();

/** A new reply became hunks: its run waits here until Save (or a full Reject) archives it. */
export function startProposal(hash: number, started: ProposalStarted): void {
  startProposals([[hash, started]]);
}

/** The same for many tooltips in one step. */
export function startProposals(
  all: readonly (readonly [hash: number, started: ProposalStarted])[],
): void {
  const sessions = { ...useAiHunks.getState().sessions };
  for (const [hash, started] of all)
    sessions[hash] = [...(sessions[hash] ?? []), newSession(hash, started)];
  useAiHunks.setState({ sessions });
}

function newSession(hash: number, started: ProposalStarted): ProposalSession {
  const changes: Record<number, ProposalChange> = {};
  for (const change of started.changes)
    changes[change.id] = { old: change.old, new: change.new, note: '' };
  return {
    run: nextRun++,
    hash,
    model: started.model,
    guideSha: started.guideSha,
    proposed: started.proposed,
    note: '',
    changes,
    ...(started.stored ? { stored: started.stored } : {}),
  };
}

const storedSession = (hash: number, createdAt: string) =>
  useAiHunks
    .getState()
    .sessions[hash]?.filter(({ stored }) => stored?.createdAt === createdAt)
    .at(-1);

/** The changes of a stored draft that was started here before, undefined when it was not. */
export function storedDraftChanges(hash: number, createdAt: string): number[] | undefined {
  const session = storedSession(hash, createdAt);
  return session && Object.keys(session.changes).map(Number);
}

/** A save makes the record of this draft by itself; with an undecided change it makes none. */
export function recordComesWithSave(hash: number, createdAt: string): boolean {
  const session = storedSession(hash, createdAt);
  return !!session && Object.values(session.changes).every((change) => change.decision);
}

const clampNote = (note: string) => note.slice(0, aiNoteLimit);

/** The note field of the change whose Keep/Reject row is open. */
export function setChangeNote(hunkId: number, note: string): void {
  const text = clampNote(note);
  const { sessions } = useAiHunks.getState();
  let changed = false;
  const next = Object.fromEntries(
    Object.entries(sessions).map(([hash, list]) => [
      hash,
      list.map((session) => {
        const change = session.changes[hunkId];
        if (!change || change.note === text) return session;
        changed = true;
        return {
          ...session,
          changes: { ...session.changes, [hunkId]: { ...change, note: text } },
        };
      }),
    ]),
  );
  if (changed) useAiHunks.setState({ sessions: next });
}

/** The note on the whole draft (its latest run, the one the draft popover shows). */
export function setDraftNote(hash: number, note: string): void {
  const text = clampNote(note);
  const { sessions } = useAiHunks.getState();
  const list = sessions[hash];
  if (!list?.length) return;
  const last = list[list.length - 1]!;
  const stored = refOf(last);
  if (stored) return setStoredDraftNote(stored, text);
  if (last.note === text) return;
  useAiHunks.setState({
    sessions: { ...sessions, [hash]: [...list.slice(0, -1), { ...last, note: text }] },
  });
}

/**
 * A Keep/Reject brought its hunks back (Ctrl+Z): their fate is reopened, and a redo restores it.
 * A rejected stored draft is listed again, unless it is about to be rejected anew (`relist`).
 */
export function reopenChanges(ids: readonly number[], relist = true): void {
  const { sessions } = useAiHunks.getState();
  const reopened = new Set(ids);
  const listed: ProposalSession[] = [];
  let changed = false;
  const next = Object.fromEntries(
    Object.entries(sessions).map(([hash, list]) => [
      hash,
      list.map((session) => {
        const changes = { ...session.changes };
        let edited = false;
        for (const id of reopened) {
          const change = changes[id];
          if (!change?.decision) continue;
          const { decision, ...rest } = change;
          changes[id] = { ...rest, restored: decision };
          edited = true;
        }
        if (!edited) return session;
        changed = true;
        if (session.rejected !== undefined && relist) listed.push(session);
        return { ...session, changes };
      }),
    ]),
  );
  if (changed) useAiHunks.setState({ sessions: next });
  for (const { hash, stored } of listed) if (stored) restoreDraftUpdate(hash, stored.createdAt);
}

/**
 * A hunk the editor no longer shows (a redo of its Keep/Reject, or a deleted line): a fate a Ctrl+Z
 * reopened is what actually happened again. Keeps Save's record whole instead of dropping it.
 * Only a redo (`redone`) rejects a stored draft again: undoing its load or a discard does not.
 */
export function recoverDecisions(ids: readonly number[], redone = false): void {
  const { sessions } = useAiHunks.getState();
  const recovered = new Set(ids);
  const rejected: ProposalSession[] = [];
  let changed = false;
  const next = Object.fromEntries(
    Object.entries(sessions).map(([hash, list]) => [
      hash,
      list.map((session) => {
        const changes = { ...session.changes };
        let edited = false;
        for (const id of recovered) {
          const change = changes[id];
          if (!change || change.decision || !change.restored) continue;
          changes[id] = { ...change, decision: change.restored, restored: undefined };
          edited = true;
        }
        if (!edited) return session;
        changed = true;
        const recoveredSession = { ...session, changes };
        if (redone && session.rejected !== undefined && undoneCompletely(recoveredSession))
          rejected.push(recoveredSession);
        return recoveredSession;
      }),
    ]),
  );
  if (changed) useAiHunks.setState({ sessions: next });
  for (const { hash, stored } of rejected) if (stored) rejectDraftUpdate(hash, stored.createdAt);
}

function archivedRow(session: ProposalSession, saved: string): ArchivedProposal | undefined {
  const changes = Object.values(session.changes);
  // Never store a half-record: the caller keeps the session instead of deleting it.
  if (!changes.length || changes.some((change) => !change.decision)) return undefined;
  return {
    hash: session.hash,
    model: session.model,
    guideSha: session.guideSha,
    proposed: session.proposed,
    saved,
    changes: changes.map((change) => ({
      old: change.old,
      new: change.new,
      decision: change.decision!,
      note: change.note.trim(),
    })),
    note: (session.stored ? draftNote(refOf(session)!) : session.note).trim(),
  };
}

const notesOf = ({ note, changes }: ArchivedProposal) =>
  JSON.stringify([note, ...changes.map((change) => change.note)]);

function post(session: ProposalSession, row: ArchivedProposal) {
  const stored = refOf(session);
  if (stored) postStoredDraft(stored, row);
  else postArchivedProposal(row);
}
/** The record of a stored draft carries its note. */
export function postStoredDraft(draft: DraftRef, row: ArchivedProposal) {
  noteGoes(draft, row.note);
  postArchivedProposal(row, () => noteSent(draft, row.note));
}

const undoneCompletely = (session: ProposalSession) =>
  Object.values(session.changes).every((change) => change.decision === 'undone');

/** Whether undoing these changes leaves nothing of a stored draft. */
export function rejectsStoredDraft(ids: readonly number[]): boolean {
  const undone = new Set(ids);
  return Object.values(useAiHunks.getState().sessions).some((list) =>
    list.some(
      ({ stored, changes }) =>
        stored &&
        ids.some((id) => changes[id]) &&
        Object.entries(changes).every(
          ([id, change]) => undone.has(Number(id)) || change.decision === 'undone',
        ),
    ),
  );
}

/** Keep/Reject (and Reject all) record each change's fate; the current English travels with it. */
export function recordDecisions(
  ids: readonly number[],
  decision: ProposalDecision,
  english: string,
): void {
  const { sessions } = useAiHunks.getState();
  const decided = new Set(ids);
  const touched = new Set<string>();
  let changed = false;
  const next = Object.fromEntries(
    Object.entries(sessions).map(([hash, list]) => [
      hash,
      list.map((session) => {
        const changes = { ...session.changes };
        let edited = false;
        // By the session's own changes: "Accept all" decides over a thousand in many sessions.
        for (const id of Object.keys(changes).map(Number)) {
          const change = changes[id]!;
          if (!decided.has(id) || change.decision === decision) continue;
          changes[id] = { ...change, decision, restored: undefined };
          edited = true;
        }
        if (!edited) return session;
        changed = true;
        touched.add(hash);
        return { ...session, changes };
      }),
    ]),
  );
  if (!changed) return;
  // A rejected draft that the editor loaded again and kept, also in part, is not rejected any more.
  if (decision === 'kept') {
    const listed = rejectedDrafts();
    for (const hash of touched)
      for (const { stored } of next[hash]!)
        if (stored && listed[hash] === stored.createdAt)
          restoreDraftUpdate(Number(hash), stored.createdAt);
  }
  // Every change undone and at least one note: send it now, with the English as it is now (the
  // brief's main case: the person explains what the draft got wrong). Otherwise it waits for Save.
  // A stored draft undone completely goes with or without a note: no Save may ever follow, and it
  // has to leave the worklist.
  // Only this editor's sessions: its English is not the saved text of another tooltip's run.
  const posted: ProposalSession[] = [];
  for (const [hash, list] of Object.entries(next)) {
    if (!touched.has(hash)) continue;
    for (const session of list) {
      if (sessions[Number(hash)]?.includes(session)) continue; // Not decided just now.
      const changes = Object.values(session.changes);
      if (
        changes.length &&
        changes.every((change) => change.decision === 'undone') &&
        (session.stored ||
          session.note.trim() !== '' ||
          changes.some((change) => change.note.trim() !== ''))
      )
        posted.push(session);
    }
  }
  if (!posted.length) {
    useAiHunks.setState({ sessions: next });
    return;
  }
  const records = new Map(posted.map((session) => [session, archivedRow(session, english)]));
  useAiHunks.setState({
    sessions: Object.fromEntries(
      Object.entries(next).flatMap(([hash, list]) => {
        const kept = list.flatMap((session) =>
          !records.has(session)
            ? [session]
            : session.stored
              ? [{ ...session, rejected: notesOf(records.get(session)!) }]
              : [],
        );
        return kept.length ? [[hash, kept]] : [];
      }),
    ),
  });
  for (const [session, row] of records) {
    if (session.stored) {
      rejectDraftUpdate(session.hash, session.stored.createdAt);
      // Rejected again after an Undo: only another note is worth another record.
      if (session.rejected === notesOf(row!)) continue;
    } else archived.add(session.run);
    post(session, row!);
  }
}

/**
 * The Save that included these tooltips landed: store each waiting draft run once, beside the
 * English that was actually saved. A run without every fate decided is kept, never silently
 * deleted. `sent` holds the runs as they were when the save was sent: a queued save can land after
 * its draft was discarded, or after a newer run. Returns immediately; a failed post never affects
 * Save.
 */
export function archiveSavedProposals(
  saved: ReadonlyMap<number, string>,
  sent: ProposalSessions = useAiHunks.getState().sessions,
): void {
  const { sessions } = useAiHunks.getState();
  const next = { ...sessions };
  const rows: [ProposalSession, ArchivedProposal][] = [];
  for (const [hash, text] of saved) {
    const list = sessions[hash] ?? [];
    const done = new Set<number>();
    for (const session of sent[hash] ?? []) {
      const { run } = session;
      const now = list.find((candidate) => candidate.run === run) ?? session;
      const row = archivedRow(session, text);
      if (!row) continue;
      done.add(run);
      if (archived.has(run) || (now.rejected !== undefined && undoneCompletely(now))) continue;
      // A first draft that was accepted proposed no change: only a note on it is worth a record.
      if (session.stored && session.stored.mismatchNote === undefined && !row.note) continue;
      archived.add(run);
      rows.push([session, row]);
    }
    if (!done.size) continue;
    const waiting = list.filter(({ run }) => !done.has(run));
    if (waiting.length) next[hash] = waiting;
    else delete next[hash];
  }
  useAiHunks.setState({ sessions: next });
  for (const [session, row] of rows) {
    try {
      post(session, row);
    } catch {
      // Fire-and-forget: the archive never blocks or fails a save.
    }
  }
}

/**
 * Discarding a draft drops its runs, so the archive never pairs a kept change with a text written
 * afterwards (a save already sent has its own copy of them). Two kinds stay: a run undone
 * completely (its record is still true), and any run when the discard left the English as it was
 * (Ctrl+Z still reaches it in the editor).
 */
let beforeChange: Drafts = {};
useDraftStore.subscribe((state, previous) => {
  if (state.drafts !== previous.drafts) beforeChange = previous.drafts;
});
useDraftStore.getState().onDiscard((keys) => {
  const next = { ...useAiHunks.getState().sessions };
  let changed = false;
  for (const key of keys) {
    const draft = beforeChange[key];
    const hash = Number(key);
    if (!next[hash] || !draft || draft.base.text.en?.text === draft.next.text.en?.text) continue;
    changed = true;
    const kept = next[hash].filter(undoneCompletely);
    if (kept.length) next[hash] = kept;
    else delete next[hash];
  }
  if (changed) useAiHunks.setState({ sessions: next });
});

/** A batch confirmation names the hashes that landed; archive only those with prepared English. */
export function archiveConfirmedProposals(
  hashes: readonly number[],
  saved: ReadonlyMap<number, string>,
  sent?: ProposalSessions,
): void {
  const landed = new Map<number, string>();
  for (const hash of hashes) {
    const text = saved.get(hash);
    if (text !== undefined) landed.set(hash, text);
  }
  if (landed.size) archiveSavedProposals(landed, sent);
}

/** Why Save or a new run waits; `keys` false leaves out F8 (a phone has none). */
export const decideFirstMessage = (count: number, keys = true) =>
  `Decide the ${count === 1 ? 'AI change' : `${count} AI changes`} first: Keep or Reject each one${keys ? ' (F8 goes to the next)' : ''}.`;
