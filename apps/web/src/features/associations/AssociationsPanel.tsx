import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  resolveAlias,
  showcaseTooltipHash,
  type Association,
  type AssociationKind,
  type Lang,
} from '@clarity/core';
import { apiUrl } from '../../services/api';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { useAuthStore } from '../../stores/auth';
import { saveInProgressMessage, useSaveState } from '../../services/save/state';
import { canEditTooltipFields } from '../auth/permissions';
import { itemFor, tooltipFor } from '../navigation/catalog';
import { TooltipSelectionFinder } from '../navigation/TooltipNavigation';
import {
  associationKindLabels,
  associationKinds,
  associationTargetItems,
  draftReferenceAdds,
} from './associations';
import { AssociationList, AssociationName } from './AssociationList';
import { dismissKeyword, useKeywordSuggestions } from './keywordSuggestions';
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
  const saving = useSaveState((state) => state.inFlight);
  const [open, setOpen] = useState(false);
  // The tooltip and the group a field was opened for. Reset while rendering: the field leaves in the
  // same commit that brings the next tooltip, so nothing typed or tapped can add to that one. A save
  // ends it too.
  const [addingTo, setAddingTo] = useState<{ hash: number; kind: AssociationKind } | null>(null);
  if (addingTo && (addingTo.hash !== hash || saving)) setAddingTo(null);
  const root = useRef<HTMLDivElement>(null);
  const tooltip = data ? (draft?.next ?? tooltipFor(hash, data)) : undefined;
  const membership = tooltip?.associated.map(({ hash }) => hash).join(',') ?? '';
  const editable = Boolean(
    hash !== showcaseTooltipHash && apiUrl && hydrated && !saving && canEditTooltipFields(user),
  );
  const suggesting = editable && lang === 'en';
  const suggested = useKeywordSuggestions(tooltip, suggesting && !suspended);
  const adding =
    !suspended && open && editable && addingTo?.hash === hash ? addingTo.kind : undefined;
  const showPicker = adding !== undefined;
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
  // The section scrolls by itself: a field that opens near its end comes into view whole.
  useLayoutEffect(() => {
    if (adding)
      root.current?.querySelector(`.${styles.field}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [adding]);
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
  const closeField = (kind: AssociationKind) => {
    setAddingTo(null);
    root.current?.querySelector<HTMLElement>(`[data-group="${kind}"] [data-add]`)?.focus();
  };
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
          // Collapsing ends an add, so expanding again shows the list without the field.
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
      >
        <AssociationList
          key={hash}
          root={root}
          data={data}
          associated={tooltip.associated}
          labels={labels}
          editable={editable}
          adding={adding}
          onAdding={(kind) => setAddingTo(kind ? { hash, kind } : null)}
          onChange={change}
          onRemove={(authored) => {
            change((entries) => entries.filter((entry) => entry.hash !== authored));
            // Removed by hand: a tag still in the text does not suggest it again.
            const target = resolveAlias(authored, data.aliases);
            if (data.items[target]?.categoryId === 'verbs') dismissKeyword(data, hash, target);
          }}
          picker={
            targets &&
            adding && (
              <div
                className={styles.field}
                onKeyDown={(event) => {
                  // Escape that no list took: the field closes, whichever of its controls has focus.
                  if (event.key !== 'Escape' || event.defaultPrevented) return;
                  event.preventDefault();
                  event.stopPropagation();
                  closeField(adding);
                }}
              >
                <TooltipSelectionFinder
                  key={adding}
                  data={data}
                  sourceHash={hash}
                  targets={targets}
                  excluded={excluded}
                  onSelect={(target) => {
                    if (excluded.has(target)) return;
                    change((entries) =>
                      entries.some((entry) => resolveAlias(entry.hash, data.aliases) === target)
                        ? entries
                        : [...entries, { hash: target, kind: adding }],
                    );
                  }}
                  onDismiss={() => closeField(adding)}
                />
              </div>
            )
          }
          tail={
            suggested.length > 0 && (
              <Suggestions
                data={data}
                suggested={suggested}
                labels={labels}
                onSettle={(target, kind) => {
                  if (kind)
                    change((entries) => [
                      ...entries,
                      ...draftReferenceAdds(data, hash, entries, [{ hash: target, kind }]),
                    ]);
                  else dismissKeyword(data, hash, target);
                }}
                onDone={() => root.current?.querySelector<HTMLElement>('[data-add]')?.focus()}
              />
            )
          }
        />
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

/** The tagged keywords the tooltip does not list yet: one line each, with the two kinds beside it. */
function Suggestions({
  data,
  suggested,
  labels,
  onSettle,
  onDone,
}: {
  data: EditorData;
  suggested: readonly number[];
  labels: Record<AssociationKind, string>;
  /** Adds the keyword as this kind, or dismisses it. */
  onSettle(target: number, kind?: AssociationKind): void;
  /** The last one was settled, and its button goes with it. */
  onDone(): void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const settle = (at: number, kind?: AssociationKind) => {
    // The row goes away with its buttons: the focus moves to the same button of the next one.
    const next = list.current?.children[at + 1] ?? list.current?.children[at - 1];
    const button = next?.querySelector<HTMLElement>(`[data-settle="${kind ?? 'dismiss'}"]`);
    if (button) button.focus();
    else onDone();
    onSettle(suggested[at], kind);
  };
  return (
    <>
      <p className={styles.heading}>Suggested from tagged keywords</p>
      <ul ref={list} className={styles.rows} aria-label="Suggested associated tooltips">
        {suggested.map((target, at) => {
          const name = itemFor(target, data)?.name ?? `Tooltip ${target}`;
          return (
            <li key={target} className={styles.suggestion}>
              <AssociationName data={data} target={target} />
              {associationKinds.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  data-settle={kind}
                  className={styles.kind}
                  aria-label={`${labels[kind]} ${name}`}
                  onClick={() => settle(at, kind)}
                >
                  {labels[kind]}
                </button>
              ))}
              <button
                type="button"
                data-settle="dismiss"
                className={styles.quiet}
                aria-label={`Dismiss ${name}`}
                title={`Dismiss ${name}`}
                onClick={() => settle(at)}
              >
                ✕
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
