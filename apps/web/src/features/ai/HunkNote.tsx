import { Popover } from '../../ui/Popover';
import { useAuthStore } from '../../stores/auth';
import { aiNoteLimit, setChangeNote, useChangeNote } from './hunkStore';
import styles from './HunkNote.module.scss';

/**
 * A note on one proposed AI change, opened from its Keep/Undo row (a popover, so the editor text
 * never moves for it). The note stays with the change after Keep or Undo; the row shows a quiet dot
 * while one is attached. The owner only: the archive is the owner's (S6).
 */
export function HunkNote({ hunkId, className }: { hunkId: number; className?: string }) {
  const owner = useAuthStore((state) => state.user?.aiArchive === true);
  const note = useChangeNote(hunkId);
  if (!owner) return null;
  const noted = note.trim() !== '';
  return (
    <Popover
      label="Note on this AI change"
      className={className}
      trigger={
        <>
          <span>Note</span>
          {noted && <span className={styles.dot} aria-hidden="true" />}
        </>
      }
      triggerTitle={noted ? 'Edit the note on this AI change' : 'Add a note on this AI change'}
      width={300}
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
