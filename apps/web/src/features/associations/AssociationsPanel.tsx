import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  resolveAlias,
  showcaseTooltipHash,
  type Association,
  type AssociationKind,
  type Lang,
} from '@clarity/core';
import { apiUrl } from '../../services/api';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { useAuthStore } from '../../stores/auth';
import { saveInProgressMessage, useSaveState } from '../../services/save/state';
import { canEditTooltipFields } from '../auth/permissions';
import { canonicalHash, itemFor, tooltipFor } from '../navigation/catalog';
import { TooltipSelectionFinder } from '../navigation/TooltipNavigation';
import {
  associationKindLabels,
  associationTargetItems,
  draftReferenceAdds,
  moveAssociation,
} from './associations';
import { dismissKeyword, useKeywordSuggestions } from './keywordSuggestions';
import { PanelRow } from '../../ui/PanelRow';
import { GameIcon } from '../navigation/FinderIcon';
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
  const saving = useSaveState((state) => state.inFlight);
  const [open, setOpen] = useState(false);
  // The tooltip an add was opened for. Reset while rendering: the list leaves in the same commit
  // that brings the next tooltip, so no tap on it can add to that one.
  const [addingTo, setAddingTo] = useState<number | null>(null);
  if (addingTo !== null && addingTo !== hash) setAddingTo(null);
  const adding = addingTo === hash;
  const addButton = useRef<HTMLButtonElement>(null);
  const tooltip = data ? (draft?.next ?? tooltipFor(hash, data)) : undefined;
  const membership = tooltip?.associated.map(({ hash }) => hash).join(',') ?? '';
  const editable = Boolean(
    hash !== showcaseTooltipHash && apiUrl && hydrated && !saving && canEditTooltipFields(user),
  );
  const suggesting = editable && lang === 'en';
  const suggested = useKeywordSuggestions(tooltip, suggesting && !suspended);
  const showPicker = !suspended && open && adding && editable;
  const excluded = useMemo(
    () =>
      new Set(
        data && showPicker
          ? [hash, ...(membership ? membership.split(',').map(Number) : [])].map((entry) =>
              resolveAlias(entry, data.aliases),
            )
          : [],
      ),
    [data, hash, membership, showPicker],
  );
  const targets = useMemo(
    () => (data && showPicker ? associationTargetItems(data) : undefined),
    [data, showPicker],
  );
  if (!data || !tooltip || hash === showcaseTooltipHash) return null;
  function change(update: (associated: Association[]) => Association[]) {
    if (!editable || !data) return;
    updateDraft(tooltipFor(hash, data), (next) => ({
      ...next,
      associated: update(next.associated),
    }));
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
            Associated tooltips <span data-entry-text>({tooltip.associated.length})</span>
          </span>
        }
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          // Collapsing ends an add, so expanding again shows the list without the picker.
          if (!next) setAddingTo(null);
        }}
        summary={
          <span className={styles.summary}>
            <span className={styles.names}>{names.join(' · ')}</span>
            {suggested.length > 0 && (
              <span className={styles.count}>{suggested.length} suggested</span>
            )}
          </span>
        }
        actions={
          editable && (
            <button
              ref={addButton}
              type="button"
              aria-label="Add associated tooltip"
              aria-expanded={showPicker}
              onClick={() => {
                setOpen(true);
                setAddingTo(showPicker ? null : hash);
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
                <GameIcon icon={entry?.icon} />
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
                      data-glyph="↑"
                      aria-label={`Move ${entry?.name ?? target} up`}
                      disabled={index === 0}
                      onClick={() => change((entries) => moveAssociation(entries, index, -1))}
                    >
                      <span className={styles.word}>Up</span>
                    </button>
                    <button
                      type="button"
                      data-glyph="↓"
                      aria-label={`Move ${entry?.name ?? target} down`}
                      disabled={index === tooltip.associated.length - 1}
                      onClick={() => change((entries) => moveAssociation(entries, index, 1))}
                    >
                      <span className={styles.word}>Down</span>
                    </button>
                    <button
                      type="button"
                      data-glyph="✕"
                      aria-label={`Remove ${entry?.name ?? target}`}
                      onClick={() => {
                        change((entries) => entries.filter((entry) => entry.hash !== authoredHash));
                        // Removed by hand: a tag still in the text does not suggest it again.
                        if (data.items[target]?.categoryId === 'verbs')
                          dismissKeyword(data, hash, target);
                      }}
                    >
                      <span className={styles.word}>Remove</span>
                    </button>
                  </span>
                ) : (
                  <span className={styles.kind}>{labels[kind]}</span>
                )}
              </li>
            );
          })}
        </ol>
        {suggested.length > 0 && (
          <>
            <p className={styles.hint}>Suggested from tagged keywords</p>
            <ul className={styles.selected} aria-label="Suggested associated tooltips">
              {suggested.map((target) => {
                const entry = itemFor(target, data);
                const name = entry?.name ?? `Tooltip ${target}`;
                const settle = (kind?: AssociationKind) => {
                  if (kind)
                    change((entries) => [
                      ...entries,
                      ...draftReferenceAdds(data, hash, entries, [{ hash: target, kind }]),
                    ]);
                  else dismissKeyword(data, hash, target);
                  // The row goes away with its buttons, so keyboard focus moves to Add.
                  addButton.current?.focus();
                };
                return (
                  <li key={target}>
                    <GameIcon icon={entry?.icon} />
                    <Link to={`/t/${canonicalHash(target, data)}`}>{name}</Link>
                    <span className={styles.actions}>
                      <button
                        type="button"
                        aria-label={`${labels['key-context']} ${name}`}
                        onClick={() => settle('key-context')}
                      >
                        {labels['key-context']}
                      </button>
                      <button
                        type="button"
                        aria-label={`${labels.related} ${name}`}
                        onClick={() => settle('related')}
                      >
                        {labels.related}
                      </button>
                      <button type="button" aria-label={`Dismiss ${name}`} onClick={() => settle()}>
                        Dismiss
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {targets && (
          <TooltipSelectionFinder
            key={hash}
            data={data}
            sourceHash={hash}
            targets={targets}
            excluded={excluded}
            onSelect={(target) => {
              if (excluded.has(target)) return;
              change((entries) =>
                entries.some((entry) => resolveAlias(entry.hash, data.aliases) === target)
                  ? entries
                  : [...entries, { hash: target, kind: 'related' }],
              );
            }}
            onDismiss={() => {
              setAddingTo(null);
              addButton.current?.focus();
            }}
          />
        )}
        {!editable && user?.role !== 'translator' && (
          <p>
            {saving
              ? saveInProgressMessage
              : 'Association editing requires an editor account and a connected API.'}
          </p>
        )}
      </PanelRow>
    </section>
  );
}
