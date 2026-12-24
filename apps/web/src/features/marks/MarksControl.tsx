import { useEffect, useRef, useState } from 'react';
import type { Lang } from '@clarity/core';
import { hasEmptyMarkScope, maxMarkNoteChars } from '@clarity/core/marks';
import { apiUrl } from '../../services/api';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import { Popover } from '../../ui/Popover';
import { When } from '../../ui/When';
import { useMarksStore, type MarkDisplay } from './store';
import { describeMarkScope, markTypeVisible, useMarkView, useVisibleEntryMarks } from './scope';
import { MarkSyncFailure } from './MarkSyncFailure';
import styles from './marks.module.scss';

/** Why the marks cannot be read. Visitors without a role never get any, so it is no news to them. */
const useMarksError = () => {
  const role = useAuthStore((state) => state.user?.role);
  return useMarksStore((state) => (role ? state.error : null));
};

/** The header fits the labels from the same scope as the popover. */
export function useHeaderMarks(hash: number | undefined, language: Lang) {
  const role = useAuthStore((state) => state.user?.role);
  const marks = useVisibleEntryMarks(hash, language);
  const error = useMarksError();
  const allowed = !!apiUrl && (role === 'editor' || role === 'maintainer');
  return { marks, shown: hash !== undefined && (allowed || !!marks.length || !!error) };
}

/** A mark resolved while the popover is open: kept in its place with Undo until it closes. */
interface Resolved {
  mark: MarkDisplay;
  /** Its place in the list as shown when it was resolved. */
  index: number;
}

/** The words on the Marks button: the first marks' names, or "Marks (2)" while `compact`. */
export function MarksWords({
  hash,
  language,
  compact,
}: {
  hash: number;
  language?: Lang;
  compact?: boolean;
}) {
  const role = useAuthStore((state) => state.user?.role);
  const entries = useVisibleEntryMarks(hash, language);
  const failed = useMarksStore((state) => !!state.syncFailure);
  const error = useMarksError();
  const allowed = !!apiUrl && (role === 'editor' || role === 'maintainer');
  return (
    <span className={styles.trigger}>
      {error
        ? 'Marks unavailable'
        : failed && allowed
          ? 'Marks need retry'
          : compact || !entries.length
            ? 'Marks'
            : entries.slice(0, 2).map((entry) => (
                <span key={entry.type} className={styles.chip} data-colour={entry.colour}>
                  {entry.label}
                </span>
              ))}
      {entries.length && (compact || entries.length > 2) ? ` (${entries.length})` : null}
    </span>
  );
}

/** Mark details and editing for the current entry in the editor header. */
export function MarksControl({
  hash,
  language,
  className,
  compact = false,
}: {
  hash: number;
  language?: Lang;
  className?: string;
  compact?: boolean;
}) {
  const user = useAuthStore((state) => state.user);
  const token = useAuthStore((state) => state.token);
  const accounts = useDataStore((state) => state.data?.bundle.permissions.users);
  const entries = useVisibleEntryMarks(hash, language);
  const view = useMarkView();
  const { role } = view;
  const lang = language ?? view.lang;
  const types = useMarksStore((state) => state.marks.types);
  const existing = useMarksStore((state) => state.marks.entries[hash]);
  const ready = useMarksStore((state) => state.ready);
  const saving = useMarksStore((state) => state.saving);
  const failed = useMarksStore((state) => !!state.syncFailure);
  const writable = ready && !failed;
  const error = useMarksError();
  const [open, setOpen] = useState(false);
  const identity = useRef({ hash, user, token, lang });
  const [type, setType] = useState('');
  const [note, setNote] = useState('');
  const [adding, setAdding] = useState(false);
  const [addedHidden, setAddedHidden] = useState(false);
  const [resolved, setResolved] = useState<Resolved[]>([]);
  /** The control that takes focus after a row changes ("undo:<type>", "resolve:<type>"). */
  const [focus, setFocus] = useState('');
  const panel = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLSelectElement>(null);
  /** What opened the form ("add", "edit:<type>"): Cancel puts focus back there. */
  const opener = useRef('add');
  const allowed = !!apiUrl && (user?.role === 'editor' || user?.role === 'maintainer');
  const availableTypes = types.filter((item) => !hasEmptyMarkScope(item.scope));
  const selected = availableTypes.find((item) => item.id === type);
  const selectedEntry = entries.find((item) => item.type === type);
  const hidden = !!selected && !markTypeVisible(selected, role, lang);
  const hiddenExisting = hidden && existing?.some((mark) => mark.type === type);
  useEffect(() => {
    const previous = identity.current;
    identity.current = { hash, user, token, lang };
    if (
      previous.hash !== hash ||
      previous.user !== user ||
      previous.token !== token ||
      previous.lang !== lang
    ) {
      setOpen(false);
    }
    setType('');
    setNote('');
  }, [hash, user, token, lang]);
  // Closing forgets what was resolved (Undo is for while the popover is open) and folds the form.
  useEffect(() => {
    if (open) return;
    setResolved([]);
    setAdding(false);
    setAddedHidden(false);
  }, [open, hash]);
  useEffect(() => {
    if (failed) setAddedHidden(false);
  }, [failed]);
  useEffect(() => {
    if (type && !selected) {
      setType('');
      setNote('');
    }
  }, [selected, type]);
  useEffect(() => {
    if (!focus) return;
    setFocus('');
    for (const element of panel.current?.querySelectorAll<HTMLElement>('[data-focus]') ?? [])
      if (element.dataset.focus === focus) element.focus();
  }, [focus]);
  function select(id: string) {
    setAddedHidden(false);
    setType(id);
    setNote(entries.find((entry) => entry.type === id)?.note ?? '');
  }
  function save(remove: boolean) {
    if (!allowed || !writable || !selected || hiddenExisting) return;
    useMarksStore
      .getState()
      .edit(remove ? { action: 'unmark', hash, type } : { action: 'mark', hash, type, note }, {
        onlyIfMissing: !remove && !selectedEntry,
      });
    setAddedHidden(hidden);
    setType('');
    setNote('');
    setAdding(false);
    setFocus(hidden ? (rows.length ? 'add' : 'mark-type') : remove ? 'add' : `resolve:${type}`);
  }
  /** `index`: the row's place in the list as shown, where its Undo stays. */
  function resolve(mark: MarkDisplay, index: number) {
    if (!allowed || !writable) return;
    useMarksStore.getState().edit({ action: 'unmark', hash, type: mark.type });
    if (type === mark.type) {
      setType('');
      setNote('');
    }
    setResolved((list) => [
      ...list.filter((item) => item.mark.type !== mark.type),
      { mark, index },
    ]);
    setFocus(`undo:${mark.type}`);
  }
  function undo(item: Resolved) {
    if (!allowed || !writable) return;
    const { type: id, note: kept } = item.mark;
    useMarksStore
      .getState()
      .edit({ action: 'mark', hash, type: id, note: kept }, { onlyIfMissing: true });
    setResolved((list) => list.filter((entry) => entry.mark.type !== id));
    setFocus(`resolve:${id}`);
  }
  // A mark that is back (Undo, or marked again elsewhere) shows as a mark.
  const shownResolved = resolved
    .filter(
      (item) =>
        types.some((type) => type.id === item.mark.type && markTypeVisible(type, role, lang)) &&
        !entries.some((entry) => entry.type === item.mark.type),
    )
    .sort((a, b) => a.index - b.index);
  // Each resolved mark goes back to where it was shown (in order, so earlier places hold).
  const rows: { mark: MarkDisplay; resolved?: Resolved }[] = entries.map((mark) => ({ mark }));
  for (const item of shownResolved)
    rows.splice(Math.min(item.index, rows.length), 0, { mark: item.mark, resolved: item });
  const formShown = adding || !!type || (!entries.length && !shownResolved.length);
  useEffect(() => {
    if (adding) picker.current?.focus();
  }, [adding]);
  if (!allowed && !entries.length && !error) return null;
  return (
    <Popover
      label="Entry marks"
      triggerLabel="Entry marks"
      className={`${className ?? ''} ${styles.control}`}
      trigger={<MarksWords hash={hash} language={language} compact={compact} />}
      open={open}
      onOpenChange={setOpen}
      contain
      width={360}
    >
      <div ref={panel} className={styles.panel} data-entry-marks-popup>
        <strong>Entry marks</strong>
        {error && (
          <p role="alert">
            {error}
            {!ready &&
              (allowed ? ' Choose Reload marks to try again.' : ' Reload the page to try again.')}
          </p>
        )}
        {allowed && <MarkSyncFailure />}
        {ready && !rows.length && <p>No marks on this entry.</p>}
        {rows.map((row, position) =>
          row.resolved ? (
            <div key={row.mark.type} className={styles.detail} data-resolved>
              <span className={styles.resolvedLine}>
                <span className={styles.chip} data-colour={row.mark.colour}>
                  {row.mark.label}
                </span>
                <span role="status">Resolved</span>
                <button
                  type="button"
                  data-focus={`undo:${row.mark.type}`}
                  aria-label={`Undo: restore ${row.mark.label}`}
                  disabled={!writable}
                  onClick={() => undo(row.resolved!)}
                >
                  Undo
                </button>
              </span>
            </div>
          ) : (
            <div key={row.mark.type} className={styles.detail}>
              <span className={styles.chip} data-colour={row.mark.colour}>
                {row.mark.label}
              </span>
              {row.mark.note && <p>{row.mark.note}</p>}
              <small>
                {accounts?.[row.mark.by]?.login ?? `GitHub user ${row.mark.by}`} ·{' '}
                <When value={row.mark.at} />
              </small>
              {allowed && (
                <span className={styles.actions}>
                  <button
                    type="button"
                    data-focus={`resolve:${row.mark.type}`}
                    aria-label={`Resolve ${row.mark.label}`}
                    title="Remove this mark (Undo stays here while this is open)"
                    disabled={!writable}
                    onClick={() => resolve(row.mark, position)}
                  >
                    Resolve
                  </button>
                  <button
                    type="button"
                    disabled={!writable}
                    data-focus={`edit:${row.mark.type}`}
                    onClick={() => {
                      opener.current = `edit:${row.mark.type}`;
                      select(row.mark.type);
                    }}
                  >
                    Edit mark
                  </button>
                </span>
              )}
            </div>
          ),
        )}
        {allowed && (
          <>
            <span className={styles.actions}>
              {!formShown && !!availableTypes.length && (
                <button
                  type="button"
                  data-focus="add"
                  disabled={!writable}
                  onClick={() => {
                    opener.current = 'add';
                    setAdding(true);
                  }}
                >
                  Add mark
                </button>
              )}
              <button
                type="button"
                disabled={saving}
                onClick={() => void useMarksStore.getState().reload()}
              >
                Reload marks
              </button>
            </span>
            {!ready && !error && <p role="status">Loading current marks…</p>}
            {addedHidden && !failed && (
              <p role="status">Mark added. Its scope hides it in this view.</p>
            )}
            {!availableTypes.length && ready && (
              <p>A maintainer can set up mark types in Management.</p>
            )}
            {!!availableTypes.length && formShown && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  save(false);
                }}
              >
                <fieldset disabled={!writable}>
                  <label>
                    Mark type
                    <select
                      ref={picker}
                      data-focus="mark-type"
                      value={type}
                      onChange={(event) => select(event.target.value)}
                      required
                    >
                      <option value="">Choose a type</option>
                      {availableTypes.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {selected && <p>{describeMarkScope(selected.scope)}</p>}
                  {hiddenExisting ? (
                    <p role="status">
                      This entry already has this mark. Its scope hides it in this view.
                    </p>
                  ) : (
                    <label>
                      Optional note
                      <textarea
                        maxLength={maxMarkNoteChars}
                        rows={3}
                        value={note}
                        onChange={(event) => setNote(event.target.value)}
                      />
                    </label>
                  )}
                  <div className={styles.actions}>
                    <button type="submit" disabled={!type || hiddenExisting}>
                      Save mark
                    </button>
                    {selectedEntry && (
                      <button type="button" onClick={() => save(true)}>
                        Remove mark
                      </button>
                    )}
                    {(entries.length > 0 || shownResolved.length > 0) && (
                      <button
                        type="button"
                        onClick={() => {
                          setAdding(false);
                          setType('');
                          setNote('');
                          setFocus(opener.current);
                        }}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </fieldset>
              </form>
            )}
          </>
        )}
        {!allowed && <p>Marks are read-only.</p>}
      </div>
    </Popover>
  );
}
