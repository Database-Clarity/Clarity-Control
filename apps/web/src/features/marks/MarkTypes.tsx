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

/** Always in one order, so that two of them can be compared. */
const scopeOf = (scope: MarkType['scope']) => ({
  roles: scope?.roles,
  languages: scope?.languages,
});
/** What a type's form can change. */
const fieldsOf = (type: MarkType) => ({
  label: type.label,
  colour: type.colour,
  scope: scopeOf(type.scope),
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
  const [untouched, setUntouched] = useState<Fields>({
    label: '',
    colour: 'neutral',
    scope: scopeOf({}),
  });
  const fields: Fields = { label, colour, scope: scopeOf(scope) };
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
  const fill = (next: Fields) => {
    setLabel(next.label);
    setColour(next.colour);
    setScope(next.scope);
  };
  const close = () => {
    setEditing(null);
    setLabel('');
    setColour('neutral');
    setScope({});
    setRemoving(false);
    setChanged(null);
  };
  /**
   * The last saved form of a type, and what the server had before it (several saves in a row share
   * that): when the save is refused, the form has its words again.
   */
  const sent = useRef<{
    id: string;
    fields: Fields;
    before: Fields;
    content: string | undefined;
    refused?: typeof syncFailure;
  } | null>(null);
  // Saving a form compares with the marks as they are now, so each field nobody changed here
  // follows them: an older "Shown to" is never put back. What was typed or picked stays.
  useEffect(() => {
    const own = sent.current;
    // Settled: the next save starts from what the server has by then.
    if (!saving && !syncFailure) sent.current = null;
    let id = editing;
    let [mine, before] = [fields, untouched];
    if (
      own &&
      syncFailure &&
      own.refused !== syncFailure &&
      syncFailure.edits.some(({ change }) => change.action === 'edit-type' && change.id === own.id)
    ) {
      own.refused = syncFailure;
      if (!id) [id, mine] = [own.id, own.fields];
      if (id === own.id) {
        before = own.before;
        opened.current = own.content;
        setEditing(id);
        fill(mine);
        setUntouched(before);
      }
    }
    // An own save on its way shows in the marks before the server has it.
    if (!id || id === 'new' || (saving && own?.id === id)) return;
    const content = typeContent(marks, id);
    if (content === opened.current) return;
    opened.current = content;
    const type = marks.types.find((item) => item.id === id);
    const now = type && fieldsOf(type);
    // Retried and saved: nothing is left in the form.
    if (now && same(now, mine) && !same(mine, before)) return close();
    if (removing || !now || !(same(now, before) || (own?.id === id && same(now, own.fields))))
      setChanged(id);
    setRemoving(false);
    if (!now) return;
    const pick = <T,>(value: T, was: T, is: T) => (same(value, was) ? is : value);
    fill({
      label: pick(mine.label, before.label, now.label),
      colour: pick(mine.colour, before.colour, now.colour),
      scope: {
        roles: pick(mine.scope.roles, before.scope.roles, now.scope.roles),
        languages: pick(mine.scope.languages, before.scope.languages, now.scope.languages),
      },
    });
    setUntouched(now);
    // The form has followed: another refusal compares with this version.
    if (own?.id === id) Object.assign(own, { before: now, content });
    // `fields` is made of label, colour, and scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marks, saving, syncFailure, editing, removing, untouched, label, colour, scope]);
  // After the effect above, which still sees the form of the earlier account.
  useEffect(() => {
    close();
    sent.current = null;
  }, [allowed, user, token]);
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
  const start = (type: MarkType | 'new') => {
    setEditing(type === 'new' ? 'new' : type.id);
    opened.current = type === 'new' ? undefined : typeContent(marks, type.id);
    setChanged(null);
    const start: Fields =
      type === 'new'
        ? { label: '', colour: 'neutral', scope: scopeOf(newMarkScope()) }
        : fieldsOf(type);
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
        const change = { label, colour, ...(scoped && { scope }) };
        const last = saving && sent.current?.id === type?.id ? sent.current : null;
        // The server trims the name.
        const form = {
          fields: { ...fields, label: label.trim() },
          before: last?.before ?? untouched,
        };
        const content = last ? last.content : opened.current;
        save(
          type
            ? { action: 'edit-type', id: type.id, ...change }
            : { action: 'create-type', id: `mark-${crypto.randomUUID()}`, ...change },
        );
        sent.current = type ? { id: type.id, ...form, content } : null;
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
