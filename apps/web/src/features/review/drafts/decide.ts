/**
 * Accept and reject in Review do what loading a draft in the editor and keeping (or rejecting) every
 * change does, with the same functions: the unsaved edit, the account's list of rejected drafts, and
 * the record for the proposal archive.
 */
import { isDraftUpdate, type EditorDraft } from '../../../services/editorDrafts';
import { useAuthStore } from '../../../stores/auth';
import type { EditorData } from '../../../stores/data';
import { useDraftStore } from '../../../stores/drafts';
import {
  recordDecisions,
  reopenChanges,
  startProposals,
  storedDraftChanges,
} from '../../ai/hunkStore';
import { changeId, lineEdits } from '../../ai/lineDiff';
import { rejectDraftUpdate, restoreDraftUpdate } from '../../ai/rejectedDrafts';
import { tooltipFor } from '../../navigation/catalogItem';
import { addedReferences, draftState, fitsSaved, type DecidedDraft } from './model';

/** The changes of these updates as the editor would show them; a first draft has none to decide. */
function changesOf(drafts: readonly EditorDraft[]): number[] {
  const updates = drafts.filter(isDraftUpdate);
  startProposals(
    updates
      .filter(({ hash, createdAt }) => !storedDraftChanges(hash, createdAt))
      .map(
        ({ hash, model, styleGuideSha, english, basedOn, createdAt, mismatchNote, question }) => [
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
  return updates.flatMap(({ hash, createdAt }) => storedDraftChanges(hash, createdAt)!);
}

/** Records the accepted drafts, also after a reload, which keeps the edits but not their record. */
export const recordAccepted = (drafts: readonly EditorDraft[]) =>
  recordDecisions(changesOf(drafts), 'kept', '');

/** Accepts every one without an edit of its own whose saved text is still the same; says which. */
export function acceptDrafts(rows: readonly DecidedDraft[], data: EditorData): DecidedDraft[] {
  const { drafts, editMany } = useDraftStore.getState();
  const taken = rows.filter(({ hash, draft }) => !drafts[hash] && fitsSaved(draft, data));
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

export function rejectDraft({ hash, draft }: DecidedDraft): void {
  if (isDraftUpdate(draft)) recordDecisions(changesOf([draft]), 'undone', draft.basedOn);
  else rejectDraftUpdate(hash, draft.createdAt);
}

export function unrejectDraft({ hash, draft }: DecidedDraft): void {
  if (isDraftUpdate(draft)) reopenChanges(storedDraftChanges(hash, draft.createdAt) ?? []);
  // After a reload no change is left to reopen, and a first draft never has one.
  restoreDraftUpdate(hash, draft.createdAt);
}
