import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { EditorView } from '@codemirror/view';
import { focusOnOpen } from '../../ui/focus';
import {
  createTitle,
  titleBlockPlace,
  titleNameFrom,
  titleNameProblem,
  titleNoteProblem,
  writtenName,
  writtenNote,
} from './newTitle';
import type { ReferenceHost } from './referenceActions';
import styles from './LinkPopover.module.scss';

/** A title being made, as it was typed. A press outside closes the popover, and must not lose it. */
const unfinished = new WeakMap<EditorView, { words: string; name: string; note: string }>();

/**
 * The name and the note of a new title for this tooltip, in the title's popover. Nothing is written
 * into the text before it is created; what cannot be written stays here with the reason.
 */
export function NewTitleFields({
  view,
  host,
  words,
  typed,
  typing,
  fit,
  onBack,
}: {
  view: EditorView;
  host: ReferenceHost;
  /** The words that will show the note; the name starts with them. */
  words: string;
  /** The name that was looked for and is no title's. */
  typed: string;
  /** It was opened from the field's list, so an on-screen keyboard is already open. */
  typing: boolean;
  /** Fits the popover again when the note or a reason changes its height. */
  fit(): void;
  onBack(): void;
}) {
  const id = useId();
  const nameField = useRef<HTMLInputElement>(null);
  const noteField = useRef<HTMLTextAreaElement>(null);
  const key = `${host.selfHash()} ${host.lang} ${words}`;
  const [draft, setDraft] = useState(() => {
    const kept = unfinished.get(view);
    const same = kept?.words === key ? kept : undefined;
    return {
      name: titleNameFrom(typed) || same?.name || titleNameFrom(words),
      note: same?.note ?? '',
    };
  });
  // An empty field says nothing until the title is to be created without it.
  const [asked, setAsked] = useState({ name: false, note: false });
  const typedHere = useRef(unfinished.get(view)?.words === key);
  const change = (next: Partial<typeof draft>) => {
    typedHere.current = true;
    setDraft({ ...draft, ...next });
  };
  // Also when the words change, under which it is found again.
  useLayoutEffect(() => {
    if (typedHere.current) unfinished.set(view, { words: key, ...draft });
  }, [view, key, draft]);

  const doc = view.state.doc.toString();
  const name = writtenName(draft.name);
  const note = writtenNote(draft.note);
  const nameProblem = titleNameProblem(name, doc, host);
  const noteProblem =
    titleNoteProblem(note) ??
    (titleBlockPlace(doc) ? null : 'A block in this tooltip has no ) of its own. Close it first.');
  const nameReason = name || asked.name ? nameProblem : null;
  const noteReason = noteProblem ?? (asked.note && !note ? 'Write the note.' : null);

  useLayoutEffect(() => {
    const field = nameProblem ? nameField.current : noteField.current;
    if (typing) field?.focus();
    else focusOnOpen(field, field?.closest<HTMLElement>('[role="dialog"]'));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it opens.
  }, []);

  useLayoutEffect(() => fit());

  const create = (inNote: boolean) => {
    setAsked({ name: true, note: !inNote });
    if (nameProblem) nameField.current?.focus();
    else if (noteProblem || (!note && !inNote)) noteField.current?.focus();
    else if (createTitle(view, name, note, inNote)) unfinished.delete(view);
  };
  const keys = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const mod = event.ctrlKey || event.metaKey;
    if (event.key === 'Enter' && mod) create(false);
    else if (event.key === 'Enter' && event.target === nameField.current)
      noteField.current?.focus();
    else {
      // These fields are not in the text yet, so their undo is their own.
      if (mod && ['z', 'y'].includes(event.key.toLowerCase())) event.stopPropagation();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div className={styles.newTitle} onKeyDown={keys}>
      <div className={styles.field}>
        <label htmlFor={`${id}-name`}>Name</label>
        <div className={styles.control}>
          <input
            ref={nameField}
            id={`${id}-name`}
            type="text"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="next"
            value={draft.name}
            aria-invalid={nameReason ? true : undefined}
            aria-describedby={nameReason ? `${id}-name-reason` : undefined}
            onChange={(event) => change({ name: event.target.value })}
          />
        </div>
        {nameReason && (
          <p id={`${id}-name-reason`} className={styles.problem} role="status">
            {nameReason}
          </p>
        )}
      </div>
      <div className={styles.field}>
        <label htmlFor={`${id}-note`}>Note</label>
        <div className={styles.control}>
          <textarea
            ref={noteField}
            id={`${id}-note`}
            rows={3}
            value={draft.note}
            aria-invalid={noteReason ? true : undefined}
            aria-describedby={noteReason ? `${id}-note-reason` : undefined}
            onChange={(event) => change({ note: event.target.value })}
          />
        </div>
        {noteReason && (
          <p id={`${id}-note-reason`} className={styles.problem} role="status">
            {noteReason}
          </p>
        )}
      </div>
      <div className={styles.actions}>
        <button
          type="button"
          data-primary=""
          title="Ctrl+Enter"
          aria-keyshortcuts="Control+Enter"
          onClick={() => create(false)}
        >
          Create title
        </button>
        <button
          type="button"
          title="Creates the title and puts the caret in its note, for symbols, tags, and links"
          onClick={() => create(true)}
        >
          Continue in text
        </button>
        <button type="button" onClick={onBack}>
          Back
        </button>
      </div>
    </div>
  );
}
