import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { resolveAlias, type Association, type AssociationKind, type Lang } from '@clarity/core';
import { apiUrl } from '../../services/api';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { useAuthStore } from '../../stores/auth';
import { useSaveState } from '../../services/save/state';
import { canEditTooltipFields } from '../auth/permissions';
import { canonicalHash, itemFor, tooltipFor } from '../navigation/catalog';
import { associationCandidates, associationKindLabels, moveAssociation } from './associations';
import { PanelRow } from '../../ui/PanelRow';
import styles from './AssociationsPanel.module.scss';

export function AssociationsPanel({
  hash,
  lang = 'en',
  suspended = false,
}: {
  hash: number;
  lang?: Lang;
  suspended?: boolean;
}) {
  const data = useDataStore((state) => state.data);
  const draft = useDraftStore((state) => state.drafts[hash]);
  const hydrated = useDraftStore((state) => state.hydrated);
  const updateDraft = useDraftStore((state) => state.updateDraft);
  const user = useAuthStore((state) => state.user);
  const saving = useSaveState((state) => state.locked);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const tooltip = data ? (draft?.next ?? tooltipFor(hash, data)) : undefined;
  const membership = tooltip?.associated.map(({ hash }) => hash).join(',') ?? '';
  const associated = useMemo(
    () => (membership ? membership.split(',').map(Number) : []),
    [membership],
  );
  const editable = Boolean(apiUrl && hydrated && !saving && canEditTooltipFields(user));
  const candidates = useMemo(
    // PanelRow does not mount its body while collapsed. Do not scan and sort the entire
    // catalogue on every item switch or keystroke for a picker that is not being shown.
    () =>
      !suspended && open && adding && editable && data
        ? associationCandidates(data, query, hash, associated)
        : [],
    [suspended, open, adding, editable, data, associated, query, hash],
  );
  if (!data || !tooltip) return null;
  function change(update: (associated: Association[]) => Association[]) {
    if (!editable || !data) return;
    updateDraft(tooltipFor(hash, data), (next) => ({ ...next, associated: update(next.associated) }));
  }
  const names = tooltip.associated.map(
    ({ hash }) => itemFor(resolveAlias(hash, data.aliases), data)?.name ?? `Tooltip ${hash}`,
  );
  const labels = associationKindLabels[lang];
  return (
    <section aria-label={`Associations for ${hash}`} className={styles.panel}>
      <PanelRow
        // A narrow column ellipsises the label (see .panel): the title keeps the full name and count.
        label={
          <span title={`Associated tooltips (${tooltip.associated.length})`}>
            Associated tooltips ({tooltip.associated.length})
          </span>
        }
        open={open}
        onOpenChange={setOpen}
        summary={names.join(' · ')}
        actions={
          editable && (
            <button
              type="button"
              aria-label="Add associated tooltip"
              onClick={() => {
                setOpen(true);
                setAdding(true);
              }}
            >
              Add
            </button>
          )
        }
      >
        {!tooltip.associated.length && <p className={styles.hint}>No associated tooltips.</p>}
        <ol className={styles.selected}>
          {tooltip.associated.map(({ hash: authoredHash, kind }, index) => {
            const target = resolveAlias(authoredHash, data.aliases);
            const entry = itemFor(target, data);
            const name = entry?.name ?? `Tooltip ${target}`;
            return (
              <li key={authoredHash}>
                {entry?.icon && <img src={`https://www.bungie.net${entry.icon}`} alt="" />}
                <Link to={`/t/${canonicalHash(target, data)}`}>{name}</Link>
                {editable ? (
                  <span className={styles.actions}>
                    <select
                      aria-label={`${name} association kind`}
                      value={kind}
                      onChange={(event) => {
                        const kind = event.currentTarget.value as AssociationKind;
                        change((entries) =>
                          entries.map((entry) =>
                            entry.hash === authoredHash ? { ...entry, kind } : entry,
                          ),
                        );
                      }}
                    >
                      <option value="related">{labels.related}</option>
                      <option value="key-context">{labels['key-context']}</option>
                    </select>
                    <button
                      type="button"
                      aria-label={`Move ${entry?.name ?? target} up`}
                      disabled={index === 0}
                      onClick={() => change((entries) => moveAssociation(entries, index, -1))}
                    >
                      Up
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${entry?.name ?? target} down`}
                      disabled={index === tooltip.associated.length - 1}
                      onClick={() => change((entries) => moveAssociation(entries, index, 1))}
                    >
                      Down
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${entry?.name ?? target}`}
                      onClick={() =>
                        change((entries) => entries.filter((entry) => entry.hash !== authoredHash))
                      }
                    >
                      Remove
                    </button>
                  </span>
                ) : (
                  <span className={styles.kind}>{labels[kind]}</span>
                )}
              </li>
            );
          })}
        </ol>
        {editable
          ? adding && (
              <div className={styles.add}>
                <input
                  type="search"
                  aria-label="Search name or hash"
                  placeholder="Search name or hash"
                  autoFocus
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                <p className={styles.hint}>
                  {candidates.length} matches
                  {candidates.length > 30 && ' (showing the first 30; narrow your search)'}
                </p>
                <ul className={styles.results}>
                  {candidates.slice(0, 30).map((target) => {
                    const name = itemFor(target, data)?.name ?? `Tooltip ${target}`;
                    return (
                      <li key={target}>
                        <button
                          type="button"
                          aria-label={`Add ${name} (${target})`}
                          onClick={() =>
                            change((entries) => [...entries, { hash: target, kind: 'related' }])
                          }
                        >
                          <span className={styles.plus} aria-hidden="true">
                            +
                          </span>
                          <span className={styles.name}>{name}</span>
                          <span className={styles.hash}>{target}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )
          : user?.role !== 'translator' && (
              <p>
                {saving
                  ? 'Finish the open save review before editing associations.'
                  : 'Association editing requires an editor account and a connected API.'}
              </p>
            )}
      </PanelRow>
    </section>
  );
}
