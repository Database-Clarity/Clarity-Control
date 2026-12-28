import { useEffect, useRef } from 'react';
import { useAiHunks } from './hunkStore';
import { endNotes, keepNotes, leaveNotes, restoreNotes, useAiNotes, type AiNotes } from './notes';

/**
 * The AI notes of the open tooltip; it draws nothing. They end when the tooltip is left (not for an
 * override opened over undecided changes), and stay while it is only read-only for a moment, as in
 * the save review. Beside its unsaved draft lies a record of them, which a reload or a later visit
 * shows.
 */
export function EntryNotes({
  hash,
  saved,
  hasDraft,
}: {
  hash: number;
  /** The saved English, undefined while it loads. */
  saved: string | undefined;
  hasDraft: boolean;
}) {
  const notes = useAiNotes((state) => state.byHash[hash]);
  /** The saved text that the notes came in for. */
  const about = useRef<{ notes?: AiNotes; saved?: string }>({});
  useEffect(
    () => () => {
      if (!useAiHunks.getState().counts[hash]) leaveNotes(hash);
    },
    [hash],
  );
  useEffect(() => {
    if (saved === undefined) return;
    if (about.current.notes !== notes) about.current = { notes, saved };
    if (hasDraft) {
      if (!notes) restoreNotes(hash);
      else if (!notes.kept) keepNotes(hash, notes);
    }
    // Without a draft the notes stay for an undo, until another text is saved (in another tab). Read
    // from the device, they go with the draft: another tab may have discarded it.
    else if (notes && (notes.kept || about.current.saved !== saved)) endNotes(hash);
  }, [hash, saved, hasDraft, notes]);
  return null;
}
