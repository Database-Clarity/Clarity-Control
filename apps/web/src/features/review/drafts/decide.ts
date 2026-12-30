/**
 * Accept and reject in Review do what loading a draft in the editor and keeping (or rejecting) every
 * change does, with the same functions: the unsaved edit, the account's list of rejected drafts, and
 * the record for the proposal archive.
 */
import type { EditorDraft } from '../../../services/editorDrafts';
import { useAuthStore } from '../../../stores/auth';
import type { EditorData } from '../../../stores/data';
import { useDraftStore } from '../../../stores/drafts';
import { noteWaits } from '../../ai/draftNotes';
import {
  archiveSavedProposals,
  recordDecisions,
  reopenChanges,
  startProposals,
  storedDraftChanges,
} from '../../ai/hunkStore';
import { changeId, lineEdits } from '../../ai/lineDiff';
import { rejectedDrafts, restoreDraftUpdate } from '../../ai/rejectedDrafts';
import { tooltipFor } from '../../navigation/catalogItem';
import { addedReferences, draftState, fitsSaved, savedEnglish, type DecidedDraft } from './model';

/** A first draft names its style guide by version only; the archive takes nothing but a SHA. */
const unknownGuide = '0'.repeat(40);

/** The changes of these drafts as the editor would show them; a first draft is one, its whole text. */
function changesOf(drafts: readonly EditorDraft[]): number[] {
  startProposals(
    drafts
      .filter(({ hash, createdAt }) => !storedDraftChanges(hash, createdAt))
      .map(
        ({
          hash,
          model,
          styleGuideSha = unknownGuide,
          english,
          basedOn = '',
          createdAt,
          mismatchNote,
          question,
        }) => [
          hash,
          {
            model,
            guideSha: styleGuideSha,
            proposed: english,
            changes: lineEdits(basedOn, english).map(({ old, insert }) => ({
              id: changeId(),
              old,
              new: insert,
            })),
            stored: { createdAt, mismatchNote, question },
          },
        ],
      ),
  );
  return drafts.flatMap(({ hash, createdAt }) => storedDraftChanges(hash, createdAt)!);
}

/** Records the accepted drafts, also after a reload, which keeps the edits but not their record. */
export const recordAccepted = (drafts: readonly EditorDraft[]) =>
  recordDecisions(changesOf(drafts), 'kept', '');

/** Accepts every one without an edit of its own whose saved text is still the same; says which. */
export function acceptDrafts(rows: readonly DecidedDraft[], data: EditorData): DecidedDraft[] {
  const { drafts, editMany } = useDraftStore.getState();
  const rejected = rejectedDrafts();
  const taken = rows.filter(
    ({ hash, draft }) =>
      !drafts[hash] && rejected[hash] !== draft.createdAt && fitsSaved(draft, data),
  );
  if (!taken.length) return taken;
  const author = useAuthStore.getState().user?.login ?? 'local draft';
  editMany(
    taken.map(({ hash, draft }) => {
      const base = tooltipFor(hash, data);
      const added = addedReferences(draft, base, data);
      return {
        base,
        lang: 'en',
        text: draft.english,
        author,
        ...(added.length && { associations: (existing) => [...existing, ...added] }),
      };
    }),
  );
  recordAccepted(taken.map(({ draft }) => draft));
  return taken;
}

/** Takes accepted drafts back; one that was edited since stays as it is. Says which it took. */
export function takeBackDrafts(rows: readonly DecidedDraft[], data: EditorData): DecidedDraft[] {
  const { drafts, discardMany } = useDraftStore.getState();
  const taken = rows.filter((row) => draftState(row, drafts[row.hash], data) === 'accepted');
  if (taken.length) discardMany(taken.map(({ hash }) => hash));
  return taken;
}

/** Also for a draft that is rejected already: another note since then makes another record. */
export function rejectDraft(draft: EditorDraft): void {
  const changes = changesOf([draft]);
  reopenChanges(changes, false);
  recordDecisions(changes, 'undone', draft.basedOn ?? '');
}

export function unrejectDraft({ hash, createdAt }: EditorDraft): void {
  reopenChanges(storedDraftChanges(hash, createdAt) ?? []);
  // After a reload no change is left to reopen.
  restoreDraftUpdate(hash, createdAt);
}

/** Sends the notes that were written after their draft was decided and its record was sent. */
export function sendLateNotes(drafts: Iterable<EditorDraft>, data: EditorData): void {
  if (useAuthStore.getState().user?.aiArchive !== true) return;
  for (const draft of drafts) {
    const { hash, createdAt, english } = draft;
    if (!noteWaits(draft)) continue;
    if (rejectedDrafts()[hash] === createdAt) rejectDraft(draft);
    // Accepted, saved as it is, and the page was left before its record was made.
    else if (savedEnglish(hash, data) === english && !useDraftStore.getState().drafts[hash]) {
      recordAccepted([draft]);
      archiveSavedProposals(new Map([[hash, english]]));
    }
  }
}
