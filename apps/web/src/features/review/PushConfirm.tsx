import { useEffect, useRef, useState } from 'react';
import { isPublishImpactPage, publishImpactPages, type PublishImpact } from '@clarity/core';
import { getPublishImpact } from '../../services/publisher/api';
import { Dialog } from '../../ui/Dialog';
import { rowKey } from './globalRows';
import { fallbackNotice, rowIdentity } from './globalsPending';
import { kindCounts, type Kind } from './kinds';
import { languageLabel } from '../../languageLabels';
import { isLane, type LaneEntry } from './lanes';
import type { PendingTooltip } from './model';
import { AffectedTooltips } from './TranslationDetail';
import type { RowKinds } from './queueModel';
import styles from './Review.module.scss';

const named = ({ name, lane }: LaneEntry) => `${name} in ${languageLabel(lane.lang)}`;
const consumerNames: Record<string, string> = {
  clarity: 'Clarity',
  dim: 'DIM',
  crayon: 'Crayon',
  foundry: 'Foundry',
  lightGG: 'Light.gg',
  braytech: 'Braytech',
  vaultZero: 'Vault Zero',
  clarityV2: 'Clarity v2',
};

function GeneratedImpact({
  value,
  onUnavailable,
}: {
  value: PublishImpact;
  onUnavailable?(error: string): void;
}) {
  const [display, setDisplay] = useState<PublishImpact>();
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  const current = display ?? value;
  const pages = publishImpactPages(value.total);
  const { partial } = value;
  const changes = value.total - (partial ? partial.kept + partial.held : 0);
  async function load(page: number) {
    if (loading) return;
    if (!page) {
      setDisplay(undefined);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    try {
      const response = await getPublishImpact(value.approval.opId, controller.signal, page);
      if (!response || response === 'unknown' || !isPublishImpactPage(value, page, response))
        throw new Error('Review the selection again.');
      if (!controller.signal.aborted) setDisplay(response);
    } catch {
      if (!controller.signal.aborted)
        onUnavailable?.('The output page could not be loaded. Review the selection again.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  const formats = (presets: string[]) =>
    new Intl.ListFormat('en').format(presets.map((preset) => consumerNames[preset] ?? preset));
  return (
    <>
      {partial && (
        <p className={styles.confirmSummary}>
          {partial.kept
            ? `This publish includes ${partial.kept} selected ${partial.kept === 1 ? 'row' : 'rows'}.`
            : 'The inspection found no publishable rows. Publishing rechecks the selection.'}{' '}
          {partial.held === 1 ? '1 held row stays' : `${partial.held} held rows stay`} pending.
        </p>
      )}
      <p className={styles.confirmSummary}>
        {changes
          ? `Generated output changes for ${changes} tooltip${changes === 1 ? '' : 's'}.`
          : 'No differences in the generated legacy files.'}
      </p>
      <p className={styles.confirmSummary}>
        Output changes from this publish (Bungie data refreshes and partner export settings are not
        included)
      </p>
      {pages > 1 && (
        <p className={styles.confirmSummary}>
          <button
            type="button"
            disabled={loading || !current.page}
            onClick={() => void load(current.page - 1)}
          >
            Previous page
          </button>{' '}
          <span role="status">
            Page {current.page + 1} of {pages}
          </span>{' '}
          <button
            type="button"
            disabled={loading || current.page + 1 === pages}
            onClick={() => void load(current.page + 1)}
          >
            Next page
          </button>
        </p>
      )}
      {!!current.rows.length && (
        <ul
          className={styles.confirmList}
          aria-label={partial ? 'Selected rows and output changes' : 'Generated publish impact'}
        >
          {current.rows.map((row) =>
            'disposition' in row ? (
              <li key={`${row.kind}:${row.id}`}>
                <span className={styles.confirmName}>{row.name}</span>
                <small>
                  {row.kind === 'tooltip' ? 'Tooltip' : 'Shared definition'} · {row.id}
                </small>
                <small>
                  {row.disposition === 'held' ? `Held · ${row.reason}` : 'Included in this publish'}
                </small>
              </li>
            ) : (
              <li key={`output:${row.hash}`}>
                <span className={styles.confirmName}>
                  {row.name}
                  {row.dependent
                    ? partial
                      ? ' (outside the published rows)'
                      : ' (outside selection)'
                    : ''}
                </span>
                {!!row.descriptions.length && <small>Text in {formats(row.descriptions)}</small>}
                {!!row.metadata.length && <small>Metadata in {formats(row.metadata)}</small>}
              </li>
            ),
          )}
        </ul>
      )}
    </>
  );
}

/** "2 German translations and 1 French translation". */
function languageCounts(entries: readonly LaneEntry[]): string {
  const counts = new Map<string, number>();
  for (const { lane } of entries) counts.set(lane.lang, (counts.get(lane.lang) ?? 0) + 1);
  return new Intl.ListFormat('en').format(
    [...counts].map(([lang, n]) => `${n} ${languageLabel(lang)} translation${n === 1 ? '' : 's'}`),
  );
}

/**
 * Last look before anything goes live: how many, of which kinds, and exactly which. Enter confirms
 * (the button has focus), Esc or Cancel backs out. Confirming works once: a repeated Enter (key
 * held down), the second click of a double-click, or a second activation before the dialog has
 * unmounted is ignored, so one confirmation never becomes two pushes.
 */
export function PushConfirm({
  entries,
  kinds,
  needed,
  held,
  background = false,
  impact,
  onImpactUnavailable,
  onConfirm,
  onCancel,
}: {
  entries: PendingTooltip[];
  /** Each row's word, for the by-kind line and the list. */
  kinds: RowKinds;
  /** New globals that publish along, with the row that uses each. */
  needed?: ReadonlyMap<PendingTooltip, string>;
  /** Ticked translations left out, each with the one it has to be reviewed after. */
  held?: ReadonlyMap<PendingTooltip, PendingTooltip>;
  /** Publisher flow: the run happens in the background after confirming (wording only). */
  background?: boolean;
  impact?: { value?: PublishImpact; error?: string; progress?: string };
  onImpactUnavailable?(error: string): void;
  onConfirm(): void;
  onCancel(): void;
}) {
  const used = useRef(false);
  const confirm = useRef<HTMLButtonElement>(null);
  // Dialog's effect (a child) opens it first, so focus can land on the confirm button.
  useEffect(() => {
    confirm.current?.focus();
  }, []);
  const partial = impact?.value?.partial;
  const count = partial?.kept ?? entries.length;
  const checkingSelection = impact && !impact.value;
  const kindOf = (entry: PendingTooltip): Kind | undefined => kinds.get(rowKey(entry));
  const translations = entries.filter(isLane);
  const removals = translations.filter(({ lane }) => !lane.saved);
  // A removal asks once more, in place of the buttons.
  const [removing, setRemoving] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (removing) cancel.current?.focus();
  }, [removing]);
  const globals = entries.filter(({ part }) => part?.pending);
  const tooltips = translations.length ? [] : entries.filter(({ part }) => !part?.pending);
  const updated = new Set(globals.flatMap(({ part }) => part!.pending!.affected)).size;
  const label = background
    ? partial?.kept === 0
      ? 'Publish selection'
      : `Publish ${count}`
    : `Push ${count} live`;
  return (
    <Dialog
      title={background ? 'Publish to live' : 'Push to live'}
      onClose={onCancel}
      hideHeaderClose
      footer={
        <>
          {removing && (
            <p className={styles.confirmRemoval}>
              {removals.length === 1
                ? `Remove ${named(removals[0]!)}? Players see English again.`
                : `Remove ${removals.length} translations? Players see English again.`}
            </p>
          )}
          <button
            type="button"
            ref={confirm}
            className={removing ? styles.danger : styles.primary}
            onKeyDown={(event) => {
              // A held Enter that opened this dialog would otherwise confirm it by auto-repeat.
              if (event.repeat) event.preventDefault();
            }}
            onClick={(event) => {
              // detail > 1: the second click of a double-click that landed here.
              if (used.current || event.detail > 1) return;
              if (removals.length && !removing) return setRemoving(true);
              used.current = true;
              onConfirm();
            }}
          >
            {removing ? `Remove and publish ${count}` : label}
          </button>
          <button
            type="button"
            ref={cancel}
            onClick={removing ? () => setRemoving(false) : onCancel}
          >
            Cancel
          </button>
        </>
      }
    >
      {!partial && tooltips.length > 0 && (
        <p className={styles.confirmSummary}>
          {/* "19 new tooltips and 6 with no visible change go live …" */}
          {kindCounts(tooltips.map(kindOf))}{' '}
          {checkingSelection
            ? 'selected for publishing.'
            : `${tooltips.length === 1 ? 'goes' : 'go'} live for everyone using Clarity.`}
        </p>
      )}
      {impact?.error && <p role="alert">Generated impact unavailable. {impact.error}</p>}
      {impact?.value && !impact.error && (
        <GeneratedImpact
          key={impact.value.approval.opId}
          value={impact.value}
          onUnavailable={onImpactUnavailable}
        />
      )}
      {translations.length > 0 && (
        <p className={styles.confirmSummary}>
          {languageCounts(translations)} {translations.length === 1 ? 'goes' : 'go'} live for
          everyone using Clarity. Nothing else does.
          {removals.length > 0 &&
            ` ${removals.length} ${removals.length === 1 ? 'is a removal' : 'are removals'}: players see English again.`}
        </p>
      )}
      {!partial && globals.length > 0 && (
        <p className={styles.confirmSummary}>
          {globals.length === 1 ? '1 global' : `${globals.length} globals`}{' '}
          {checkingSelection
            ? 'selected for publishing'
            : globals.length === 1
              ? 'goes live'
              : 'go live'}
          {updated > 0 &&
            (checkingSelection
              ? `, affecting ${updated} published ${updated === 1 ? 'tooltip' : 'tooltips'}`
              : ` and ${globals.length === 1 ? 'updates' : 'update'} ${updated} published ${updated === 1 ? 'tooltip' : 'tooltips'}`)}
          .
        </p>
      )}
      {background && (
        <p
          className={styles.confirmSummary}
          role={impact && !impact.value && !impact.error ? 'status' : undefined}
        >
          {impact && !impact.value && !impact.error
            ? (impact.progress ?? 'Checking generated publish impact…')
            : 'Publishing runs in the background. Check the Review page to see what went live.'}
        </p>
      )}
      {!partial && (
        <ul
          className={styles.confirmList}
          aria-label={
            translations.length
              ? 'Translations going live'
              : checkingSelection
                ? 'Selected changes'
                : globals.length
                  ? 'Changes going live'
                  : 'Tooltips going live'
          }
          tabIndex={0}
        >
          {entries.map((entry) => (
            <li key={entry.tooltip.hash}>
              <span className={styles.confirmName}>{entry.name}</span>
              <small>
                {entry.category} · {rowIdentity(entry)}
                {entry.lane && ` · ${languageLabel(entry.lane.lang)}`}
                {needed?.has(entry) && `, used by ${needed.get(entry)}`}
              </small>
              <small className={styles.confirmKind}>{kindOf(entry) ?? ''}</small>
              {entry.fallbackChanges?.map((change) => (
                <small key={change.lang}>{fallbackNotice(change)}</small>
              ))}
              {isLane(entry) && (
                <AffectedTooltips entry={entry} open className={styles.confirmUpdates} />
              )}
            </li>
          ))}
        </ul>
      )}
      {held && held.size > 0 && (
        <>
          <p className={styles.confirmSummary}>
            Not in this publish. Review {held.size === 1 ? 'it' : 'these'} again once the other is
            live:
          </p>
          <ul
            className={styles.confirmList}
            data-held=""
            aria-label="Not in this publish"
            tabIndex={0}
          >
            {[...held].map(([entry, other]) => (
              <li key={entry.tooltip.hash}>
                <span className={styles.confirmName}>{entry.name}</span>
                <small>
                  {entry.category} · {rowIdentity(entry)}
                  {entry.lane && ` · ${languageLabel(entry.lane.lang)}`}
                </small>
                <small className={styles.confirmKind}>After {other.name}</small>
              </li>
            ))}
          </ul>
        </>
      )}
    </Dialog>
  );
}
