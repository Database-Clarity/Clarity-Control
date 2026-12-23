import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { languages, type Lang } from '@clarity/core';
import { markColours, markRoles, newMarkScope, type MarkType } from '@clarity/core/marks';
import type { MarksView } from '@clarity/core/markRows';
import { languageLabel } from '../../languageLabels';
import { useAuthStore } from '../../stores/auth';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import { useMarksStore } from './store';
import styles from './marks.module.scss';
import { plainError } from '../../services/httpError';
import { focusOnOpen } from '../../ui/focus';
import { InlineAlert } from '../../ui/InlineAlert';
import { MarkSyncFailure } from './MarkSyncFailure';
import { markTarget, type MarkEdit } from './optimistic';
import { markRoleLabels } from './scope';
import { useUnsavedForm } from '../admin/useUnsavedForm';

const colourNames: Record<MarkType['colour'], string> = {
  neutral: 'Neutral',
  blue: 'Blue',
  green: 'Green',
  amber: 'Amber',
  red: 'Red',
  purple: 'Purple',
};
const list = new Intl.ListFormat('en');
/** describeMarkScope's two halves, as the table's two columns. */
const shownTo = (scope: MarkType['scope']) =>
  scope?.roles
    ? list.format(
        scope.roles.map((role, index) =>
          index ? markRoleLabels[role].toLowerCase() : markRoleLabels[role],
        ),
      ) || 'No roles'
    : 'Everyone';
const inLanguages = (scope: MarkType['scope']) =>
  scope?.languages
    ? list.format(scope.languages.map(languageLabel)) || 'No languages'
    : 'All languages';

function ScopeOptions<T extends string>({
  title,
  all,
  clear,
  options,
  label,
  selected,
  onChange,
  explicit,
  grid = false,
}: {
  title: string;
  all: string;
  clear: string;
  options: readonly T[];
  label(value: T): string;
  selected: readonly T[] | undefined;
  onChange(value: T[] | undefined): void;
  explicit: boolean;
  grid?: boolean;
}) {
  const checked = selected ?? options;
  const allSelected =
    selected === undefined || (explicit && options.every((option) => checked.includes(option)));
  return (
    <fieldset className={styles.formRow}>
      <legend>{title}</legend>
      <div className={grid ? styles.scopeGrid : styles.scopeLine}>
        <div className={styles.scopeActions}>
          <label>
            <input
              type="checkbox"
              checked={allSelected}
              onChange={(event) => {
                if (explicit) onChange(event.target.checked ? [...options] : []);
                else onChange(event.target.checked ? undefined : [...options]);
              }}
            />
            {all}
          </label>
          <button type="button" onClick={() => onChange([])}>
            {clear}
          </button>
        </div>
        {options.map((option) => (
          <label key={option}>
            <input
              type="checkbox"
              checked={checked.includes(option)}
              disabled={selected === undefined}
              onChange={(event) =>
                onChange(
                  options.filter((item) =>
                    item === option ? event.target.checked : checked.includes(item),
                  ),
                )
              }
            />
            {label(option)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** What a type's form can change. */
const fieldsOf = (type: MarkType) => ({
  label: type.label,
  colour: type.colour,
  scope: type.scope ?? {},
});
type Fields = ReturnType<typeof fieldsOf>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A type and its marks: what an open form was filled in from, and a removal is confirmed for. */
const typeContent = (marks: MarksView, id: string) =>
  markTarget(marks, { action: 'remove-type', id, force: true });

/**
 * Management → Marks: one line per mark type (who sees it, where, how often it is used); Edit
 * and New open in place between the rows. Saving is immediate through the marks store.
 */
export function MarkTypes({
  onUnsaved,
}: {
  /** Hears of an open form's unsaved edits, in words (null: none). */
  onUnsaved?(what: string | null): void;
}) {
  const user = useAuthStore((state) => state.user);
  const token = useAuthStore((state) => state.token);
  const phone = useMedia(phoneQuery);
  const { marks, ready, saving, syncFailure, error } = useMarksStore();
  const writable = ready && !syncFailure;
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [label, setLabel] = useState('');
  const [colour, setColour] = useState<MarkType['colour']>('neutral');
  const [scope, setScope] = useState<NonNullable<MarkType['scope']>>({});
  const [removing, setRemoving] = useState(false);
  const opened = useRef<string | undefined>(undefined);
  /** The fields as the form opened, to tell whether anything was changed. */
  const [untouched, setUntouched] = useState<Fields>({ label: '', colour: 'neutral', scope: {} });
  const fields: Fields = { label, colour, scope };
  /** The type of the open form was removed elsewhere. */
  const gone = !!editing && editing !== 'new' && !marks.types.some((type) => type.id === editing);
  const { ask, dialog } = useUnsavedForm(
    editing && !same(fields, untouched)
      ? editing === 'new'
        ? 'unsaved changes to a new mark type'
        : `unsaved changes to the mark type “${untouched.label}”`
      : null,
    onUnsaved,
  );
  const nameField = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (editing) focusOnOpen(nameField.current, nameField.current?.form);
  }, [editing]);
  /** The type of the open form, once the type or its marks changed elsewhere. */
  const [changed, setChanged] = useState<string | null>(null);
  const allowed = user?.role === 'maintainer';
  const close = () => {
    setEditing(null);
    setLabel('');
    setColour('neutral');
    setScope({});
    setRemoving(false);
    setChanged(null);
  };
  // Saving a form compares with the marks as they are now, so the fields nobody changed here follow
  // them: an older scope is never put back. What was typed or picked stays.
  useEffect(() => {
    if (!editing || editing === 'new') return;
    const content = typeContent(marks, editing);
    if (content === opened.current) return;
    opened.current = content;
    const type = marks.types.find((item) => item.id === editing);
    if (removing || !type || !same(fieldsOf(type), untouched)) setChanged(editing);
    setRemoving(false);
    if (!type) return;
    const now = fieldsOf(type);
    if (label === untouched.label) setLabel(now.label);
    if (colour === untouched.colour) setColour(now.colour);
    if (same(scope, untouched.scope)) setScope(now.scope);
    setUntouched(now);
  }, [marks, editing, removing, untouched, label, colour, scope]);
  /** The form of the last saved type: it opens again when that save is refused. */
  const sent = useRef<{ id: string; reopen(): void } | null>(null);
  useEffect(() => {
    close();
    sent.current = null;
  }, [allowed, user, token]);
  useEffect(() => {
    const refused = syncFailure?.edits.some(
      ({ change }) => change.action === 'edit-type' && change.id === sent.current?.id,
    );
    if (!refused) return;
    if (!editing) sent.current?.reopen();
    sent.current = null;
    // Once, as the save is refused.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncFailure]);
  function save(change: MarkEdit) {
    if (!allowed || !writable) return;
    useMarksStore.getState().edit(change);
    close();
  }
  if (!allowed) return null;
  const used = (id: string) =>
    Object.values(marks.entries).filter((entries) => entries.some((entry) => entry.type === id))
      .length;
  const count = (id: string) =>
    Object.values(marks.entries).reduce(
      (total, entries) => total + entries.filter((entry) => entry.type === id).length,
      0,
    );
  const fill = (next: Fields) => {
    setLabel(next.label);
    setColour(next.colour);
    setScope(next.scope);
  };
  const start = (type: MarkType | 'new') => {
    setEditing(type === 'new' ? 'new' : type.id);
    opened.current = type === 'new' ? undefined : typeContent(marks, type.id);
    setChanged(null);
    const start: Fields =
      type === 'new' ? { label: '', colour: 'neutral', scope: newMarkScope() } : fieldsOf(type);
    fill(start);
    setUntouched(start);
    setRemoving(false);
  };

  const form = (type: Pick<MarkType, 'id' | 'label' | 'scope'> | undefined) => (
    <form
      className={styles.band}
      tabIndex={-1}
      aria-label={type ? `Edit ${type.label}` : 'New mark type'}
      onSubmit={(event) => {
        event.preventDefault();
        const scoped = scope.roles || scope.languages || type?.scope;
        const fields = { label, colour, ...(scoped && { scope }) };
        const content = opened.current;
        save(
          type
            ? { action: 'edit-type', id: type.id, ...fields }
            : { action: 'create-type', id: `mark-${crypto.randomUUID()}`, ...fields },
        );
        sent.current = type
          ? {
              id: type.id,
              reopen() {
                opened.current = content;
                setEditing(type.id);
                fill({ label, colour, scope });
                setUntouched(untouched);
              },
            }
          : null;
      }}
    >
      <fieldset disabled={!writable}>
        <label className={styles.formRow}>
          <span>Name</span>
          <input
            ref={nameField}
            required
            maxLength={64}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
        </label>
        <fieldset className={styles.formRow}>
          <legend>Colour</legend>
          <div className={styles.scopeLine}>
            {markColours.map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="mark-colour"
                  value={value}
                  checked={colour === value}
                  onChange={() => setColour(value)}
                />
                <span className={styles.chip} data-colour={value}>
                  {colourNames[value]}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <ScopeOptions
          title="Shown to"
          all={type ? 'Everyone' : 'All listed roles'}
          clear="Clear roles"
          options={markRoles}
          label={(role) => markRoleLabels[role]}
          selected={scope.roles}
          onChange={(roles) => setScope({ ...scope, roles })}
          explicit={!type}
        />
        <ScopeOptions<Lang>
          title="In languages"
          all="All languages"
          clear="Clear languages"
          options={languages}
          label={languageLabel}
          selected={scope.languages}
          onChange={(selected) => setScope({ ...scope, languages: selected })}
          explicit={!type}
          grid
        />
        <div className={styles.bandActions}>
          <button type="submit" data-primary disabled={gone || !label.trim()}>
            {type ? 'Save type' : 'Create type'}
          </button>
          <button type="button" onClick={close}>
            Cancel
          </button>
          {type &&
            !gone &&
            (removing ? (
              <span className={styles.confirm} role="group" aria-label="Confirm mark type removal">
                <span>
                  Remove “{type.label}” and its marks on {used(type.id)}{' '}
                  {used(type.id) === 1 ? 'entry' : 'entries'}?
                </span>
                <button
                  type="button"
                  data-danger
                  onClick={() => save({ action: 'remove-type', id: type.id, force: true })}
                >
                  Remove type and marks
                </button>
                <button type="button" onClick={() => setRemoving(false)}>
                  Keep
                </button>
              </span>
            ) : (
              <button
                type="button"
                data-danger
                className={styles.removeType}
                onClick={() => setRemoving(true)}
              >
                Remove type and its {count(type.id)} {count(type.id) === 1 ? 'mark' : 'marks'}
              </button>
            ))}
        </div>
      </fieldset>
    </form>
  );

  return (
    <section className={styles.types} aria-label="Mark types">
      {dialog}
      {error &&
        (ready ? (
          <InlineAlert>{plainError(error)}</InlineAlert>
        ) : (
          <InlineAlert
            retryLabel="Reload marks"
            onRetry={() => void useMarksStore.getState().reload()}
          >
            {plainError(error)} Choose Reload marks to try again.
          </InlineAlert>
        ))}
      <MarkSyncFailure />
      <div className={styles.typesTools}>
        <button
          type="button"
          disabled={!writable || saving || editing === 'new'}
          onClick={() => ask(() => start('new'))}
        >
          New mark type
        </button>
        <p>Marks are sent only to the roles they are shown to. Languages only filter the view.</p>
      </div>
      {editing === 'new' && form(undefined)}
      {gone && (
        <>
          <InlineAlert>
            This mark type was removed elsewhere, so it cannot be saved. Your changes are still in
            the form. Copy what you need before you close it.
          </InlineAlert>
          {form({ id: editing, label: untouched.label })}
        </>
      )}
      {!ready && !error && <p role="status">Loading mark types…</p>}
      {!marks.types.length && ready && editing !== 'new' && <p>No mark types yet.</p>}
      {marks.types.length > 0 && (
        <div className={styles.typeTable} role="table" aria-label="Mark types">
          {!phone && (
            <div className={styles.typeHead} role="row">
              <span role="columnheader">Mark type</span>
              <span role="columnheader">Shown to</span>
              <span role="columnheader">In languages</span>
              <span role="columnheader">Used on</span>
              <span role="columnheader">
                <span className="sr-only">Edit</span>
              </span>
            </div>
          )}
          {marks.types.map((type) => (
            <Fragment key={type.id}>
              <div className={styles.typeLine} role="row">
                <span role="cell">
                  <span className={styles.chip} data-colour={type.colour}>
                    {type.label}
                  </span>
                </span>
                <span role="cell">{shownTo(type.scope)}</span>
                <span role="cell">{inLanguages(type.scope)}</span>
                <span role="cell" className={styles.used}>
                  {used(type.id)} {used(type.id) === 1 ? 'entry' : 'entries'}
                </span>
                <span role="cell" className={styles.editCell}>
                  <button
                    type="button"
                    aria-label={`Edit ${type.label}`}
                    aria-expanded={editing === type.id}
                    disabled={!writable}
                    onClick={() => ask(() => (editing === type.id ? close() : start(type)))}
                  >
                    Edit
                  </button>
                </span>
              </div>
              {changed === type.id && (
                <div className={styles.band}>
                  <InlineAlert>
                    This mark type changed elsewhere. Your changes are still in the form, and the
                    rest shows the newer version.
                  </InlineAlert>
                </div>
              )}
              {editing === type.id && form(type)}
            </Fragment>
          ))}
        </div>
      )}
    </section>
  );
}
