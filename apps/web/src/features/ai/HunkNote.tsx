import type { EditorView } from '@codemirror/view';
import { Popover } from '../../ui/Popover';
import { useAuthStore } from '../../stores/auth';
import { AiIcon } from './aiIcons';
import { aiNoteLimit, setChangeNote, useChangeNote } from './hunkStore';
import styles from './HunkNote.module.scss';

/**
 * A note on one proposed AI change, opened from the note icon in its action row (a popover, so the
 * editor text never moves for it). The note stays with the change after Keep or Reject; the icon
 * shows a quiet dot while one is attached. The owner only: the archive is the owner's (S6).
 */
export function HunkNote({ hunkId, view }: { hunkId: number; view?: EditorView }) {
  const owner = useAuthStore((state) => state.user?.aiArchive === true);
  const note = useChangeNote(hunkId);
  if (!owner) return null;
  const noted = note.trim() !== '';
  const title = noted ? 'Edit the note on this change' : 'Add a note on this change';
  return (
    <Popover
      label="Note on this AI change"
      trigger={
        <>
          <AiIcon name="note" />
          {noted && <span className={styles.dot} aria-hidden="true" />}
        </>
      }
      triggerLabel={title}
      triggerTitle={title}
      width={300}
      onClose={(restoredFocus) => {
        // Esc gives the text back its focus instead of leaving it on the icon in the row.
        if (restoredFocus) view?.focus();
      }}
    >
      <label className={styles.field}>
        <textarea
          autoFocus
          aria-label="Note on this AI change"
          rows={3}
          maxLength={aiNoteLimit}
          value={note}
          placeholder="What went wrong with this change?"
          onChange={(event) => setChangeNote(hunkId, event.target.value)}
        />
        <span className={styles.count}>
          {note.length} / {aiNoteLimit}
        </span>
      </label>
    </Popover>
  );
}
