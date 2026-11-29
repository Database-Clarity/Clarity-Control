import { useEffect, useRef, useState } from 'react';
import { languages, type Lang } from '@clarity/core';
import { markColours, markRoles, type MarkType } from '@clarity/core/marks';
import { languageLabel } from '../../languageLabels';
import { useAuthStore } from '../../stores/auth';
import { useMarksStore } from './store';
import styles from './marks.module.scss';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';
import { MarkSyncFailure } from './MarkSyncFailure';
import { markTarget, type MarkEdit } from './optimistic';
import { markRoleLabels } from './scope';

function ScopeOptions<T extends string>({
  title,
  all,
  options,
  label,
  selected,
  onChange,
}: {
  title: string;
  all: string;
  options: readonly T[];
  label(value: T): string;
  selected: readonly T[] | undefined;
  onChange(value: T[] | undefined): void;
}) {
  return (
    <fieldset className={styles.scope}>
      <legend>{title}</legend>
      <label>
        <input
          type="checkbox"
          checked={selected === undefined}
          onChange={(event) => onChange(event.target.checked ? undefined : [...options])}
        />
        {all}
      </label>
      {selected !== undefined &&
        options.map((option) => (
          <label key={option}>
            <input
              type="checkbox"
              checked={selected.includes(option)}
              onChange={(event) =>
                onChange(
                  options.filter((item) =>
                    item === option ? event.target.checked : selected.includes(item),
                  ),
                )
              }
            />
            {label(option)}
          </label>
        ))}
    </fieldset>
  );
}

export function MarkTypes() {
  const user = useAuthStore((state) => state.user);
  const token = useAuthStore((state) => state.token);
  const { marks, ready, saving, syncFailure, error } = useMarksStore();
  const writable = ready && !syncFailure;
  const [editing, setEditing] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [colour, setColour] = useState<MarkType['colour']>('neutral');
  const [scope, setScope] = useState<NonNullable<MarkType['scope']>>({});
  const [removing, setRemoving] = useState<string | null>(null);
  const editBase = useRef<{ target: string | undefined; scope: MarkType['scope'] }>(undefined);
  const removalBase = useRef<{ target: string | undefined }>(undefined);
  const allowed = user?.role === 'maintainer';
  useEffect(() => {
    setEditing(null);
    setLabel('');
    setColour('neutral');
    setScope({});
    setRemoving(null);
  }, [allowed, user, token]);
  useEffect(() => {
    if (removing && !marks.types.some((type) => type.id === removing)) setRemoving(null);
  }, [marks.types, removing]);
  function save(change: MarkEdit) {
    if (!allowed || !writable) return;
    const expected =
      change.action === 'edit-type'
        ? editBase.current
        : change.action === 'remove-type'
          ? removalBase.current
          : undefined;
    useMarksStore.getState().edit(change, { expected });
    setEditing(null);
    setLabel('');
    setColour('neutral');
    setScope({});
    setRemoving(null);
  }
  if (!allowed) return null;
  const removed = marks.types.find((type) => type.id === removing);
  return (
    <section className={`${styles.panel} ${styles.management}`} aria-label="Mark types">
      <h2>Mark types</h2>
      <p>Editors and maintainers can mark entries. Maintainers manage the available types.</p>
      <p>
        Role and language settings only filter the display. Marks and notes are stored in a public
        repository.
      </p>
      {error && <InlineAlert>{plainError(error)}</InlineAlert>}
      <MarkSyncFailure />
      <div>
        <button
          type="button"
          disabled={saving}
          onClick={() => void useMarksStore.getState().reload()}
        >
          Reload mark types
        </button>
      </div>
      {!ready && !error && <p role="status">Loading mark types…</p>}
      {!marks.types.length && ready && <p>No mark types yet.</p>}
      {marks.types.map((type) => (
        <div key={type.id} className={styles.typeRow}>
          <span className={styles.chip} data-colour={type.colour}>
            {type.label}
          </span>
          <button
            type="button"
            aria-label={`Edit ${type.label}`}
            disabled={!writable}
            onClick={() => {
              editBase.current = {
                target: markTarget(marks, {
                  action: 'edit-type',
                  id: type.id,
                  label: type.label,
                  colour: type.colour,
                }),
                scope: type.scope,
              };
              setEditing(type.id);
              setLabel(type.label);
              setColour(type.colour);
              setScope(type.scope ?? {});
              setRemoving(null);
            }}
          >
            Edit
          </button>
          <button
            type="button"
            aria-label={`Remove ${type.label}`}
            disabled={!writable}
            onClick={() => {
              removalBase.current = {
                target: markTarget(marks, { action: 'remove-type', id: type.id }),
              };
              setRemoving(type.id);
            }}
          >
            Remove
          </button>
        </div>
      ))}
      {removed && (
        <div className={styles.detail} role="group" aria-label="Confirm mark type removal">
          <p>
            Remove “{removed.label}” and all its marks? This affects{' '}
            {
              Object.values(marks.entries).filter((entries) =>
                entries.some((entry) => entry.type === removed.id),
              ).length
            }{' '}
            entries.
          </p>
          <div className={styles.actions}>
            <button type="button" onClick={() => setRemoving(null)}>
              Cancel removal
            </button>
            <button
              type="button"
              disabled={!writable}
              onClick={() => save({ action: 'remove-type', id: removed.id, force: true })}
            >
              Remove type and marks
            </button>
          </div>
        </div>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const scoped = editing
            ? JSON.stringify(scope) !== JSON.stringify(editBase.current?.scope ?? {})
            : scope.roles || scope.languages;
          const fields = { label, colour, ...(scoped && { scope }) };
          save(
            editing
              ? { action: 'edit-type', id: editing, ...fields }
              : { action: 'create-type', id: `mark-${crypto.randomUUID()}`, ...fields },
          );
        }}
      >
        <fieldset disabled={!writable}>
          <div className={styles.typeRow}>
            <label>
              Type name
              <input
                required
                maxLength={64}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </label>
            <label>
              Colour
              <select
                value={colour}
                onChange={(event) => setColour(event.target.value as MarkType['colour'])}
              >
                {markColours.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <ScopeOptions
            title="Visible to roles"
            all="Everyone"
            options={markRoles}
            label={(role) => markRoleLabels[role]}
            selected={scope.roles}
            onChange={(roles) => setScope({ ...scope, roles })}
          />
          <ScopeOptions<Lang>
            title="Visible in languages"
            all="All languages"
            options={languages}
            label={languageLabel}
            selected={scope.languages}
            onChange={(selected) => setScope({ ...scope, languages: selected })}
          />
          <div className={styles.actions}>
            <button type="submit" disabled={!label.trim()}>
              {editing ? 'Save type' : 'Create type'}
            </button>
            {editing && (
              <button
                type="button"
                onClick={() => {
                  setEditing(null);
                  setLabel('');
                  setColour('neutral');
                  setScope({});
                }}
              >
                Cancel edit
              </button>
            )}
          </div>
        </fieldset>
      </form>
    </section>
  );
}
