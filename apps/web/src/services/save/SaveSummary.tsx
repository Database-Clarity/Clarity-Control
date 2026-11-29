import { memo, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { stableStringify, type Tooltip, type TooltipValidationIssue } from '@clarity/core';
import { languageLabel } from '../../languageLabels';
import type { EditorData } from '../../stores/data';
import { CompendiumDiff } from '../../features/compendium/CompendiumDiff';
import { useCompendiumStore } from '../../features/compendium/store';
import { DiffCaption, DiffView } from '../../features/history/DiffView';
import { CompendiumChanges, FieldChanges } from '../../features/history/TooltipDiff';
import { FinderIcon } from '../../features/navigation/FinderIcon';
import { editorPath } from '../../features/queue/editorPath';
import { useAuthStore } from '../../stores/auth';
import { apiUrl } from '../api';
import { When } from '../../ui/When';
import { blocksOrClears, tooltipName, type SaveGroup, type SaveRow } from './saveGroups';
import styles from './SaveSummary.module.scss';

type TooltipVisit = (event: MouseEvent<HTMLAnchorElement>) => void;
/** A row while saving: in flight, confirmed saved, or not saved by a failed save. */
export type RowState = 'saving' | 'saved' | 'failed' | undefined;

const plainCell = (plain = '') => ({ plain, runs: plain ? [{ text: plain }] : [] });

/**
 * The Save popover's list: groups with a count, the first carrying the label line (`Saved → Your
 * edits`), the Rendered | Raw switch, and Collapse all; rows of one change each (chevron, entry
 * icon, name, hash, change word, Open ↗) that open to their diff. Up and Down move between rows,
 * Right or Enter opens one, Left closes it.
 */
export function SaveSummary({
  groups,
  issues,
  data,
  open,
  onOpen,
  rowState,
  onVisit,
}: {
  groups: readonly SaveGroup[];
  issues: readonly TooltipValidationIssue[];
  data: EditorData;
  open: ReadonlySet<string>;
  onOpen(keys: readonly string[], open: boolean): void;
  rowState(hash: number): RowState;
  onVisit?: TooltipVisit;
}) {
  const keys = groups.flatMap((group) => group.rows.map((row) => row.key));
  const allOpen = keys.length > 0 && keys.every((key) => open.has(key));
  const rowKeys = new Set(keys);
  const byRow = new Map<string, TooltipValidationIssue[]>();
  const loose: TooltipValidationIssue[] = [];
  const warnings: TooltipValidationIssue[] = [];
  for (const issue of issues) {
    if (!blocksOrClears(issue)) {
      warnings.push(issue);
      continue;
    }
    const key = [`${issue.lang}:${issue.hash}`, `other:${issue.hash}`, `review:${issue.hash}`].find(
      (candidate) => rowKeys.has(candidate),
    );
    if (key) {
      const row = byRow.get(key);
      if (row) row.push(issue);
      else byRow.set(key, [issue]);
    } else loose.push(issue);
  }
  const changeOf = new Map(
    groups.flatMap((group) => group.rows.map((row) => [row.hash, row.change])),
  );
  const name = (hash: number) => tooltipName(hash, data, changeOf.get(hash));
  return (
    <>
      {loose.length > 0 && (
        <ul className={styles.loose}>
          {loose.map((issue, index) => (
            <IssueLine key={index} issue={issue} name={name} data={data} onVisit={onVisit} />
          ))}
        </ul>
      )}
      {groups.map((group, index) => (
        <section key={group.key} className={styles.group} aria-label={group.title}>
          <div className={styles.groupHead}>
            {index === 0 ? (
              <DiffCaption
                lead={<GroupTitle group={group} />}
                beforeLabel="Saved"
                afterLabel="Your edits"
                trail={
                  <button
                    type="button"
                    className={styles.collapse}
                    onClick={() => onOpen(keys, !allOpen)}
                  >
                    {allOpen ? 'Collapse all' : 'Expand all'}
                  </button>
                }
              />
            ) : (
              <GroupTitle group={group} />
            )}
            {group.kind === 'review' && <SheetFreshness />}
          </div>
          <ul className={styles.rows}>
            {group.rows.map((row) => (
              <Row
                key={row.key}
                row={row}
                group={group}
                data={data}
                open={open.has(row.key)}
                state={rowState(row.hash)}
                issues={byRow.get(row.key) ?? []}
                onOpen={onOpen}
                onVisit={onVisit}
              />
            ))}
          </ul>
        </section>
      ))}
      {warnings.length > 0 && (
        <details className={styles.warnings}>
          <summary>
            {warnings.length} {warnings.length === 1 ? 'warning' : 'warnings'}, not blocking
          </summary>
          <ul>
            {warnings.map((issue, index) => (
              <IssueLine key={index} issue={issue} name={name} data={data} onVisit={onVisit} />
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function GroupTitle({ group }: { group: SaveGroup }) {
  return (
    <h3 className={styles.groupTitle}>
      {group.title} <span className={styles.count}>{group.rows.length}</span>
    </h3>
  );
}

/** "Sheet fetched HH:MM, n hours ago" and Refresh, for staged Compendium reviews. */
function SheetFreshness() {
  const { data, refreshing, refresh } = useCompendiumStore();
  const role = useAuthStore((state) => state.user?.role);
  if (!data) return null;
  const hours = Math.floor(Math.max(0, Date.now() - Date.parse(data.fetchedAt)) / 3600_000);
  return (
    <span className={styles.freshness}>
      Sheet fetched <When value={data.fetchedAt} />
      {hours > 0 && `, ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`}
      {!!apiUrl && (role === 'editor' || role === 'maintainer') && (
        <button type="button" disabled={refreshing} onClick={() => void refresh()}>
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      )}
    </span>
  );
}

function IssueLine({
  issue,
  name,
  data,
  onVisit,
}: {
  issue: TooltipValidationIssue;
  name(hash: number): string;
  data: EditorData;
  onVisit?: TooltipVisit;
}) {
  return (
    <li data-severity={issue.severity} data-save-issue>
      <Link to={editorPath(issue.hash, data, issue.lang)} onClick={onVisit}>
        {name(issue.hash)} · {languageLabel(issue.lang)}
      </Link>{' '}
      {issue.message}
    </li>
  );
}

const moveFocus = (event: KeyboardEvent<HTMLButtonElement>, step: number) => {
  const rows = [
    ...(event.currentTarget
      .closest('[data-save-list]')
      ?.querySelectorAll<HTMLButtonElement>('[data-save-row]') ?? []),
  ];
  rows[rows.indexOf(event.currentTarget) + step]?.focus();
};

const Row = memo(function Row({
  row,
  group,
  data,
  open,
  state,
  issues,
  onOpen,
  onVisit,
}: {
  row: SaveRow;
  group: SaveGroup;
  data: EditorData;
  open: boolean;
  state: RowState;
  issues: TooltipValidationIssue[];
  onOpen(keys: readonly string[], open: boolean): void;
  onVisit?: TooltipVisit;
}) {
  const { hash, change } = row;
  const name = tooltipName(hash, data, change);
  const blocking = issues.find((issue) => issue.severity === 'error') ?? issues[0];
  return (
    <li className={styles.row} data-state={state} data-issue={blocking?.severity}>
      <div className={styles.rowLine}>
        <button
          type="button"
          className={styles.rowButton}
          data-save-row
          aria-expanded={open}
          onClick={() => onOpen([row.key], !open)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              moveFocus(event, event.key === 'ArrowDown' ? 1 : -1);
            } else if (event.key === 'ArrowRight' || event.key === 'Enter') {
              event.preventDefault();
              onOpen([row.key], true);
            } else if (event.key === 'ArrowLeft') {
              event.preventDefault();
              onOpen([row.key], false);
            }
          }}
        >
          <span className={styles.chevron} aria-hidden="true" data-state={state}>
            {state === 'saved' ? '✓' : state === 'saving' ? '' : open ? '▾' : '▸'}
          </span>
          <FinderIcon icon={data.items[hash]?.icon} />
          <span className={styles.name}>{name}</span>
          <code className={styles.hash}>{hash}</code>
          <span className={styles.word}>
            {row.word}
            {row.lang && row.lang !== 'en' ? ` · ${languageLabel(row.lang)}` : ''}
          </span>
          {state && <span className="sr-only">{stateWord[state]}</span>}
        </button>
        <Link
          className={styles.open}
          to={editorPath(hash, data, row.lang)}
          onClick={onVisit}
          aria-label={`Open ${name} in the editor`}
        >
          Open ↗
        </Link>
      </div>
      {issues.map((issue, index) => (
        <p key={index} className={styles.issue} data-severity={issue.severity} data-save-issue>
          {issue.message}
        </p>
      ))}
      {open && <div className={styles.body}>{rowBody(row, group)}</div>}
    </li>
  );
});

const stateWord = { saving: 'Saving', saved: 'Saved', failed: 'Not saved' };

function rowBody({ hash, change, lang, reviewed }: SaveRow, group: SaveGroup): ReactNode {
  const { base, next } = change;
  const snapshots = <SnapshotChanges before={base} after={next} />;
  if (group.kind === 'review') return snapshots;
  if (!lang)
    return (
      <>
        {!reviewed && snapshots}
        <FieldChanges before={base} current={next} />
        <ValueChange label="Archive details" before={base?.archive} after={next.archive} />
        <ValueChange label="Legacy metadata" before={base?.legacy} after={next.legacy} />
      </>
    );
  return (
    <DiffView
      before={base?.text[lang]?.text ?? ''}
      after={next.text[lang]?.text ?? ''}
      lang={lang}
      hash={hash}
      beforeLabel="Saved"
      afterLabel="Your edits"
      caption={!base?.text[lang]?.text || !next.text[lang]?.text}
      toggle={false}
    />
  );
}

function ValueChange({ label, before, after }: { label: string; before: unknown; after: unknown }) {
  if (stableStringify(before ?? null) === stableStringify(after ?? null)) return null;
  const display = (value: unknown) =>
    typeof value === 'string' ? value : (JSON.stringify(value) ?? '(none)');
  return (
    <p>
      {label}: {display(before)} → {display(after)}
    </p>
  );
}

function SnapshotChanges({ before, after }: { before: Tooltip | null; after: Tooltip }) {
  const from = before?.compendium;
  const to = after.compendium;
  const oldBungie = before?.bungieSnapshot;
  const newBungie = after.bungieSnapshot;
  return (
    <>
      <CompendiumChanges before={before} current={after} />
      <ValueChange label="Compendium row" before={from?.rowKey} after={to?.rowKey} />
      <ValueChange label="Compendium parts" before={from?.parts} after={to?.parts} />
      <ValueChange
        label="Compendium set bonus pieces"
        before={from?.setBonusPieces}
        after={to?.setBonusPieces}
      />
      <ValueChange
        label="Compendium snapshot time"
        before={from?.snapshotAt}
        after={to?.snapshotAt}
      />
      <ValueChange
        label="Bungie snapshot time"
        before={oldBungie?.snapshotAt}
        after={newBungie?.snapshotAt}
      />
      {oldBungie?.description !== newBungie?.description && (
        <section aria-label="Bungie snapshot">
          <h4>Bungie description</h4>
          <CompendiumDiff
            before={plainCell(oldBungie?.description)}
            after={plainCell(newBungie?.description)}
          />
        </section>
      )}
    </>
  );
}
