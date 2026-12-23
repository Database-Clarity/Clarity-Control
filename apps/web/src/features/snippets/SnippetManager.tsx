import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { CustomSnippet } from '../../../../../packages/core/src/customSnippets';
import { SnippetConflictError } from '../../services/snippets';
import { enhancedSnippetNote, snippetScope } from '../editor/suggest/custom';
import {
  afterReload,
  blankSnippet as blank,
  ChangedNotice,
  deletedMessage,
  draftOf,
  SnippetFields,
  saveError,
  snippetErrors,
  unsavedSnippet,
  type SnippetDraft,
  type SnippetErrors,
  type SnippetNotice,
  type ChangedSnippet,
} from './SnippetFields';
import styles from './Snippets.module.scss';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';
import { useUnsavedForm } from '../admin/useUnsavedForm';

/** An open form: what it edits, and its text so far. */
export interface OpenSnippet {
  editing: CustomSnippet | 'new';
  draft: SnippetDraft;
  changed: ChangedSnippet | null;
}

export const conflictMessage =
  'This snippet changed somewhere else since this list loaded. Reload to see the current version.';

export function SnippetScopeNote({ snippet }: { snippet: Pick<CustomSnippet, 'id' | 'template'> }) {
  return snippetScope(snippet).enhanced ? (
    <span className={styles.scopeNote}>{enhancedSnippetNote}</span>
  ) : null;
}

/**
 * A list of snippets with edit, delete, and new: Settings → Snippets (yours) and Management →
 * Team snippets share it. `save` writes one entry (null deletes) and throws SnippetConflictError
 * when the stored entry moved on; the list then says so and offers Reload.
 */
export function SnippetManager({
  name,
  snippets,
  limit,
  status,
  onReload,
  save,
  newId,
  actions,
  rowActions,
  unfinished = null,
  onUnfinished,
}: {
  /** "snippet" wording in buttons stays the same; this names the list for screen readers. */
  name: string;
  snippets: readonly CustomSnippet[] | null;
  limit: number;
  /** Loading or a load error, shown in place of the list. */
  status: { loading: boolean; error: string | null };
  /** Reads the list again; null when it could not load. */
  onReload(): Promise<readonly CustomSnippet[] | null>;
  save(current: CustomSnippet | null, next: CustomSnippet | null): Promise<void>;
  newId(): string;
  /** Extra list-level actions (Copy from my snippets, Add the starter snippets). */
  actions?: ReactNode;
  /** Extra per-row actions. */
  rowActions?(snippet: CustomSnippet, busy: boolean): ReactNode;
  /** The form to open with, left unfinished the last time the list was shown. */
  unfinished?: OpenSnippet | null;
  /** Hears of the open form as it changes (null: none, or saved); must be stable. */
  onUnfinished?(form: OpenSnippet | null): void;
}) {
  const [editing, setEditing] = useState<CustomSnippet | 'new' | null>(unfinished?.editing ?? null);
  const [draft, setDraft] = useState<SnippetDraft>(unfinished?.draft ?? blank);
  // A form that was left open does not take focus when the list shows again.
  const [restored, setRestored] = useState(!!unfinished);
  /** Stays as long as its form: start() clears it. */
  const [changed, setChanged] = useState<ChangedSnippet | null>(unfinished?.changed ?? null);
  useEffect(
    () => onUnfinished?.(editing && { editing, draft, changed }),
    [editing, draft, changed, onUnfinished],
  );
  const { ask, dialog } = useUnsavedForm(unsavedSnippet(editing, draft));
  const [errors, setErrors] = useState<SnippetErrors>({});
  const [checked, setChecked] = useState(false);
  const [deleting, setDeleting] = useState<CustomSnippet | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<SnippetNotice | null>(null);
  const list = snippets ?? [];
  const full = list.length >= limit;
  /** The snippet being edited was deleted somewhere else: its form has no row to show in. */
  const missing =
    !!snippets && !!editing && editing !== 'new' && !list.some((item) => item.id === editing.id);
  // Where keyboard focus goes after an action (Edit/New focus Label through SnippetFields).
  const root = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!focus) return;
    const target = root.current?.querySelector<HTMLElement>(focus);
    // A control disabled while saving takes focus once the save settles.
    if (!target || (target as HTMLButtonElement).disabled) return;
    target.focus();
    setFocus(null);
  }, [focus, busy]);
  const back = (target: CustomSnippet | 'new' | null) =>
    setFocus(target && target !== 'new' ? `[data-edit="${target.id}"]` : '[data-new]');

  const others = (except: CustomSnippet | 'new' | null) =>
    list.filter((snippet) => except === 'new' || snippet.id !== except?.id).map((s) => s.label);

  function start(target: CustomSnippet | 'new') {
    setRestored(false);
    setEditing(target);
    setDraft(target === 'new' ? blank : draftOf(target));
    setChanged(null);
    setErrors({});
    setChecked(false);
    setDeleting(null);
    setNotice(null);
  }

  async function run(action: () => Promise<void>, done: string) {
    setBusy(true);
    setNotice(null);
    try {
      await action();
      setNotice({ text: done, kind: 'done' });
      return true;
    } catch (error) {
      setNotice(
        error instanceof SnippetConflictError
          ? { text: conflictMessage, kind: 'conflict' }
          : { text: saveError(error), kind: 'error' },
      );
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Reads the list again; an open form keeps its words. */
  async function reload() {
    if (busy) return;
    setBusy(true);
    const found = await onReload();
    setBusy(false);
    if (!found) return;
    setDeleting(null);
    setNotice(null);
    if (!editing) return;
    setFocus('form');
    const current = editing !== 'new' && found.find((snippet) => snippet.id === editing.id);
    // Deleted: only that is said.
    if (!current) return setChanged(null);
    const next = afterReload(draftOf(editing), draft, draftOf(current), changed);
    setEditing(current);
    setDraft(next.draft);
    setErrors({});
    setChecked(false);
    setChanged(next.changed);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!editing || busy) return;
    const found = snippetErrors(draft, others(editing));
    setErrors(found);
    setChecked(true);
    if (Object.keys(found).length) return;
    const next: CustomSnippet = {
      id: editing === 'new' ? newId() : editing.id,
      label: draft.label.trim(),
      template: draft.template,
      ...(draft.keywords.trim() ? { keywords: draft.keywords.trim() } : {}),
    };
    const ok = await run(
      () => save(editing === 'new' ? null : editing, next),
      editing === 'new' ? `Saved “${next.label}”.` : `Updated “${next.label}”.`,
    );
    if (ok) {
      // Said here too: the list may have closed while saving.
      onUnfinished?.(null);
      setEditing(null);
      setFocus(`[data-edit="${next.id}"]`);
    } else setFocus('[data-save]'); // A refused save keeps the form: focus back on Save.
  }

  async function remove(snippet: CustomSnippet) {
    const ok = await run(() => save(snippet, null), `Deleted “${snippet.label}”.`);
    if (ok) {
      setDeleting(null);
      setFocus('[data-new]');
    } else setFocus('[data-confirm]');
  }

  const form = editing && (
    <form className={styles.form} tabIndex={-1} onSubmit={(event) => void submit(event)} noValidate>
      <SnippetFields
        draft={draft}
        errors={errors}
        disabled={busy}
        autoFocus={!restored}
        onChange={(next) => {
          setDraft(next);
          // Once a save was refused, the messages follow the edits.
          if (checked) setErrors(snippetErrors(next, others(editing)));
        }}
      />
      <ChangedNotice changed={changed} />
      <div className={styles.actions}>
        <button type="submit" data-primary data-save disabled={busy}>
          {busy && !notice ? 'Saving…' : editing === 'new' ? 'Save snippet' : 'Save changes'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            back(editing);
            setEditing(null);
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );

  return (
    <div ref={root} className={styles.manager}>
      {dialog}
      <div className={styles.toolbar}>
        <span className={styles.count}>
          {snippets ? `${list.length} of ${limit}${full ? ' · limit reached' : ''}` : ''}
        </span>
        <button
          type="button"
          data-new
          disabled={busy || full || !snippets || editing === 'new'}
          title={full ? `The limit is ${limit} snippets` : undefined}
          onClick={() => ask(() => start('new'))}
        >
          New snippet
        </button>
        {actions}
      </div>
      {notice &&
        (notice.kind === 'done' ? (
          <p className={styles.notice} role="status">
            {notice.text}
          </p>
        ) : (
          <InlineAlert
            retryLabel="Reload"
            onRetry={notice.kind === 'conflict' ? () => void reload() : undefined}
          >
            {plainError(notice.text)}
          </InlineAlert>
        ))}
      {missing && <InlineAlert>{deletedMessage}</InlineAlert>}
      {(editing === 'new' || missing) && form}
      {status.error && (
        <InlineAlert onRetry={() => void reload()}>{plainError(status.error)}</InlineAlert>
      )}
      {status.loading && !snippets ? (
        <p className={styles.muted} role="status">
          Loading snippets…
        </p>
      ) : !list.length ? (
        !editing &&
        !status.error && <p className={styles.muted}>No snippets yet. Add one with New snippet.</p>
      ) : (
        <ul className={styles.list} aria-label={name}>
          {list.map((snippet) => (
            <li key={snippet.id} className={styles.row}>
              {editing !== 'new' && editing?.id === snippet.id ? (
                form
              ) : (
                <>
                  <div className={styles.summary}>
                    <span className={styles.label}>{snippet.label}</span>
                    <code className={styles.text}>{snippet.template}</code>
                  </div>
                  {deleting?.id === snippet.id ? (
                    <div className={styles.rowActions} role="group" aria-label="Confirm delete">
                      <button
                        type="button"
                        data-confirm
                        aria-label={`Delete “${snippet.label}”`}
                        disabled={busy}
                        onClick={() => void remove(snippet)}
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setDeleting(null);
                          setFocus(`[data-delete="${snippet.id}"]`);
                        }}
                      >
                        Keep
                      </button>
                    </div>
                  ) : (
                    <div className={styles.rowActions}>
                      {rowActions?.(snippet, busy)}
                      <button
                        type="button"
                        data-edit={snippet.id}
                        aria-label={`Edit ${snippet.label}`}
                        disabled={busy}
                        onClick={() => ask(() => start(snippet))}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        data-delete={snippet.id}
                        aria-label={`Delete ${snippet.label}`}
                        disabled={busy}
                        onClick={() => {
                          setDeleting(snippet);
                          setFocus('[data-confirm]');
                          setNotice(null);
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  )}
                  <SnippetScopeNote snippet={snippet} />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
