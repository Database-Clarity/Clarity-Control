import { useEffect } from 'react';
import { useDataStore } from '../../../stores/data';
import { useAuthStore } from '../../../stores/auth';
import { Popover } from '../../../ui/Popover';
import { AiIcon } from '../../ai/aiIcons';
import { setStoredDraftNote, useStoredDraftNote } from '../../ai/draftNotes';
import { aiNoteLimit } from '../../ai/hunkStore';
import { sendLateNotes } from './decide';
import type { DraftState, EditorDraft } from './model';
import styles from './Drafts.module.scss';

/** The archive is the owner's, so only the owner writes notes (as in the editor). */
export const useMayNote = () => useAuthStore((state) => state.user?.aiArchive === true);

/** The quiet sign in a row: this draft has a note. */
export function NoteMark({ draft }: { draft: EditorDraft }) {
  const note = useStoredDraftNote(draft).trim();
  if (!useMayNote() || !note) return null;
  return (
    <span className={styles.noted} role="img" aria-label="Has a note" title={note}>
      <AiIcon name="note" />
    </span>
  );
}

/** The note itself, below the comparison: nothing above it moves while it is written. */
export function NoteText({ draft }: { draft: EditorDraft }) {
  const note = useStoredDraftNote(draft).trim();
  if (!useMayNote() || !note) return null;
  return (
    <section aria-label="Your note" className={styles.noteText}>
      <p className={styles.quiet}>Your note</p>
      <p>{note}</p>
    </section>
  );
}

interface NoteProps {
  draft: EditorDraft;
  state: DraftState;
  locked: boolean;
  /** Rejects the draft and goes to the next one; false when it could not now. */
  onReject(): boolean;
}

/** The Note button of the bar and its field. */
export function DraftNote({
  phone,
  open,
  onOpenChange,
  ...field
}: NoteProps & { phone: boolean; open: boolean; onOpenChange(open: boolean): void }) {
  const noted = useStoredDraftNote(field.draft).trim() !== '';
  const title = noted ? 'Edit the note on this draft' : 'Add a note on this draft';
  return (
    <Popover
      label="Note on this draft"
      className={phone ? `${styles.noteButton} ${styles.noteIcon}` : styles.noteButton}
      trigger={
        <>
          {phone ? (
            <AiIcon name="note" />
          ) : (
            <>
              Note <kbd>N</kbd>
            </>
          )}
          {noted && <span className={styles.dot} aria-hidden="true" />}
        </>
      }
      triggerLabel={title}
      triggerTitle={`${title} (N)`}
      width={340}
      align="start"
      open={open}
      onOpenChange={onOpenChange}
      // The keys go on with the page, not with this button: Esc, then Enter, accepts.
      onClose={() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      }}
    >
      {(close) => <NoteField {...field} close={() => close(false)} />}
    </Popover>
  );
}

const hints: Record<DraftState, string> = {
  waiting: 'An agent reads this before it writes the draft again. It is also sent if you accept.',
  accepted: 'An agent reads this before it writes the next draft. It is sent when you save.',
  own: 'An agent reads this before it writes the draft again. It is sent once your edit is saved.',
  rejected: 'An agent reads this before it writes the draft again. It is sent when you close it.',
};

function NoteField({ draft, state, locked, onReject, close }: NoteProps & { close(): void }) {
  const note = useStoredDraftNote(draft);
  // However it is left: a rejected draft's record is sent already, so its new note follows.
  useEffect(
    () => () => {
      const { data } = useDataStore.getState();
      if (data) sendLateNotes([draft], data);
    },
    [draft],
  );
  const rejects = state === 'waiting';
  const done = () => {
    if (!rejects || onReject()) close();
  };
  return (
    <div className={styles.noteField}>
      <textarea
        autoFocus
        aria-label="Note on this draft"
        aria-describedby="draft-note-hint"
        rows={4}
        maxLength={aiNoteLimit}
        value={note}
        placeholder="What should be different?"
        // Writing goes on after what is there.
        onFocus={({ target }) => target.setSelectionRange(note.length, note.length)}
        onChange={(event) => setStoredDraftNote(draft, event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!event.repeat && !(rejects && locked)) done();
        }}
      />
      <p id="draft-note-hint">{hints[state]}</p>
      <div className={styles.noteEnd}>
        <span>
          {note.length} / {aiNoteLimit}
        </span>
        <button type="button" disabled={rejects && locked} onClick={done}>
          {!rejects ? 'Done' : note.trim() ? 'Reject with note' : 'Reject'} <kbd>⏎</kbd>
        </button>
      </div>
    </div>
  );
}
