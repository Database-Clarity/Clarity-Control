import { memo, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { globalAggregateKind, languages, stableStringify, type Tooltip } from '@clarity/core';
import { languageLabel } from '../../languageLabels';
import type { EditorData } from '../../stores/data';
import { CompendiumDiff } from '../../features/compendium/CompendiumDiff';
import { useCompendiumStore } from '../../features/compendium/store';
import { DiffCaption, DiffView } from '../../features/history/DiffView';
import { CompendiumChanges, FieldChanges } from '../../features/history/TooltipDiff';
import { FinderIcon } from '../../features/navigation/FinderIcon';
import { useAuthStore } from '../../stores/auth';
import { apiUrl } from '../api';
import { changeKey, type DraftKey } from '../draftKeys';
import { globalKindLabel } from '../globalDrafts';
import { When } from '../../ui/When';
import type { SaveIssue } from './globalChanges';
import {
  blocksOrClears,
  confirmedElsewhere,
  groupKey,
  rowPath,
  tooltipName,
  type SaveGroup,
  type SaveRow,
} from './saveGroups';
import styles from './SaveSummary.module.scss';

type TooltipVisit = (event: MouseEvent<HTMLAnchorElement>) => void;
/** A row while saving: in flight, confirmed saved, or not saved by a failed save. */
export type RowState = 'saving' | 'saved' | 'failed' | undefined;

const plainCell = (plain = '') => ({ plain, runs: plain ? [{ text: plain }] : [] });

/**
 * The Save popover's list: groups with a count, the first carrying the label line (`Saved → Your
 * edits`), the Rendered | Raw switch, and Collapse all; rows of one change each (chevron, entry
 * icon, name, hash, change word, Open ↗) that open to their diff. Up and Down move between rows,
 * Right or Enter opens one, Left closes it. A group of changes confirmed elsewhere is one closed line
 * with its count, unless one of its rows has something to say.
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
  issues: readonly SaveIssue[];
  data: EditorData;
  open: ReadonlySet<string>;
  onOpen(keys: readonly string[], open: boolean): void;
  rowState(key: DraftKey): RowState;
  onVisit?: TooltipVisit;
}) {
  const keys = groups.flatMap((group) => group.rows.map((row) => row.key));
  const toRead = groups
    .filter((group) => !confirmedElsewhere(group))
    .flatMap((group) => group.rows.map((row) => row.key));
  const allOpen = toRead.length > 0 && toRead.every((key) => open.has(key));
  const rowKeys = new Set(keys);
  const firstRow = new Map(
    groups
      .flatMap((group) => group.rows)
      .reverse()
      .map((row) => [changeKey(row.change), row.key]),
  );
  const byRow = new Map<string, SaveIssue[]>();
  const loose: SaveIssue[] = [];
  const warnings: SaveIssue[] = [];
  for (const issue of issues) {
    if (!blocksOrClears(issue)) {
      warnings.push(issue);
      continue;
    }
    const target = changeKey(issue);
    const key =
      [`${issue.lang}:${target}`, `other:${target}`, `review:${target}`].find((candidate) =>
        rowKeys.has(candidate),
      ) ??
      (issue.global && firstRow.get(issue.global));
    if (key) {
      const row = byRow.get(key);
      if (row) row.push(issue);
      else byRow.set(key, [issue]);
    } else loose.push(issue);
  }
  const isUnfolded = (group: SaveGroup) =>
    !confirmedElsewhere(group) ||
    open.has(groupKey(group)) ||
    group.rows.some((row) => byRow.has(row.key));
  const captioned = groups.find(isUnfolded);
  const changeOf = new Map(
    groups.flatMap((group) => group.rows.map((row) => [changeKey(row.change), row.change])),
  );
  const name = (key: DraftKey) => tooltipName(key, data, changeOf.get(key));
  return (
    <>
      {loose.length > 0 && (
        <ul className={styles.loose}>
          {loose.map((issue, index) => (
            <IssueLine key={index} issue={issue} name={name} data={data} onVisit={onVisit} />
          ))}
        </ul>
      )}
      {groups.map((group) => {
        const folds = confirmedElsewhere(group);
        const unfolded = isUnfolded(group);
        const title = (
          <GroupTitle
            group={group}
            open={folds ? unfolded : undefined}
            onOpen={(value) => onOpen([groupKey(group)], value)}
          />
        );
        return (
          <section key={group.key} className={styles.group} aria-label={group.title}>
            <div className={styles.groupHead}>
              {group === captioned ? (
                <DiffCaption
                  lead={title}
                  beforeLabel="Saved"
                  afterLabel="Your edits"
                  trail={
                    toRead.length > 0 && (
                      <button
                        type="button"
                        className={styles.collapse}
                        onClick={() => onOpen(allOpen ? keys : toRead, !allOpen)}
                      >
                        {allOpen ? 'Collapse all' : 'Expand all'}
                      </button>
                    )
                  }
                />
              ) : (
                title
              )}
              {group.kind === 'review' && <SheetFreshness />}
            </div>
            {unfolded && (
              <ul className={styles.rows}>
                {group.rows.map((row) => (
                  <Row
                    key={row.key}
                    row={row}
                    group={group}
                    data={data}
                    open={open.has(row.key)}
                    state={rowState(changeKey(row.change))}
                    issues={byRow.get(row.key) ?? []}
                    onOpen={onOpen}
                    onVisit={onVisit}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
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

function GroupTitle({
  group,
  open,
  onOpen,
}: {
  group: SaveGroup;
  /** Undefined for a group that does not fold. */
  open: boolean | undefined;
  onOpen(open: boolean): void;
}) {
  const title = (
    <>
      {group.title} <span className={styles.count}>{group.rows.length}</span>
    </>
  );
  return (
    <h3 className={styles.groupTitle}>
      {open === undefined ? (
        title
      ) : (
        <button type="button" aria-expanded={open} onClick={() => onOpen(!open)}>
          <span className={styles.chevron} aria-hidden="true">
            {open ? '▾' : '▸'}
          </span>
          <span>{title}</span>
        </button>
      )}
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
  issue: SaveIssue;
  name(key: DraftKey): string;
  data: EditorData;
  onVisit?: TooltipVisit;
}) {
  return (
    <li data-severity={issue.severity} data-save-issue>
      <Link to={rowPath(changeKey(issue), data, issue.lang)} onClick={onVisit}>
        {name(changeKey(issue))} · {languageLabel(issue.lang)}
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
  issues: SaveIssue[];
  onOpen(keys: readonly string[], open: boolean): void;
  onVisit?: TooltipVisit;
}) {
  const { hash, change } = row;
  const name = tooltipName(changeKey(change), data, change);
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
          <code className={styles.hash}>
            {change.global ? globalKindLabel(globalAggregateKind(hash)) : hash}
          </code>
          <span className={styles.word}>
            {row.word}
            {row.lang && row.lang !== 'en' ? ` · ${languageLabel(row.lang)}` : ''}
          </span>
          {state && <span className="sr-only">{stateWord[state]}</span>}
        </button>
        <Link
          className={styles.open}
          to={rowPath(changeKey(change), data, row.lang)}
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

function rowBody({ hash, change, lang, reviewed, accepted }: SaveRow, group: SaveGroup): ReactNode {
  const { base, next } = change;
  const snapshots = <SnapshotChanges before={base} after={next} />;
  if (group.kind === 'review') return snapshots;
  if (group.kind === 'globals' && !lang) return <GlobalChanges change={change} />;
  if (!lang)
    return (
      <>
        {!reviewed && snapshots}
        <FieldChanges before={base} current={next} />
        <ValueChange label="Archive details" before={base?.archive} after={next.archive} />
        <ValueChange label="Legacy metadata" before={base?.legacy} after={next.legacy} />
      </>
    );
  const before = accepted ?? base?.text[lang]?.text ?? '';
  const after = next.text[lang]?.text ?? '';
  return (
    <>
      <DiffView
        before={before}
        after={after}
        lang={lang}
        hash={hash}
        beforeLabel={accepted === undefined ? 'Saved' : 'Accepted draft'}
        afterLabel={group.kind === 'accepted' ? 'Accepted draft' : 'Your edits'}
        caption={!before || !after || accepted !== undefined || group.kind === 'accepted'}
        toggle={false}
      />
      {group.kind === 'accepted' && <FieldChanges before={base} current={next} />}
    </>
  );
}

/** A rename names both names; a removal shows what goes. */
function GlobalChanges({ change: { base, next } }: { change: SaveRow['change'] }) {
  if (!next.archive)
    return <ValueChange label="Name" before={base?.custom?.name} after={next.custom?.name} />;
  return (
    <>
      {languages.map((lang) => {
        const text = base?.text[lang]?.text;
        return (
          text && (
            <DiffView
              key={lang}
              before={text}
              after=""
              lang={lang}
              hash={next.hash}
              beforeLabel="Saved"
              afterLabel="Your edits"
              caption
              toggle={false}
            />
          )
        );
      })}
    </>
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
      <ValueChange label="Bungie name" before={oldBungie?.name} after={newBungie?.name} />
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
