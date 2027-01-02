import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { useHref } from 'react-router-dom';
import { useSettingsStore } from '../../../stores/settings';
import type { EditorData } from '../../../stores/data';
import { inSlices } from '../../../services/editorDrafts';
import { useSaveState } from '../../../services/save/state';
import { SkeletonRows } from '../../../ui/Skeleton';
import { VirtualList } from '../../../ui/VirtualList';
import { touchQuery, useMedia } from '../../../ui/useMedia';
import { useScaleFactor } from '../../../ui/usePaneDivider';
import { FinderSheetCloseContext } from '../../navigation/FinderSheetContext';
import queue from '../ReviewQueue.module.scss';
import { useDelayed } from '../useDelayed';
import { Changed, bitsOf } from './Changed';
import { DraftCounts, acceptedCount } from './DraftCounts';
import { NoteMark } from './DraftNote';
import {
  draftGroupIds,
  groupLabels,
  isDraftUpdate,
  isTrivial,
  matchesDraft,
  originNote,
  rejectedGroup,
  type DraftGroupId,
  type DraftRow,
  type DraftState,
  type EditorDraft,
} from './model';
import { useDraftReview } from './store';
import { useDraftsView } from './view';
import styles from './Drafts.module.scss';

const count = new Intl.NumberFormat('en');

interface Group {
  id: DraftGroupId;
  count: number;
  collapsed: boolean;
}
type Item = { group: Group; row?: undefined } | { row: DraftRow; group?: undefined };
const itemKey = (item: Item) => (item.row ? item.row.hash : item.group.id);

const stateWords: Partial<Record<DraftState, string>> = { accepted: 'Accepted', own: 'Your edit' };

/** What changes and why, under a trivial row's name. */
const Body = memo(function Body({ draft, data }: { draft: EditorDraft; data: EditorData }) {
  return (
    <span className={styles.body}>
      <span className={styles.changed}>
        <Changed draft={draft} data={data} />
      </span>
      <span className={styles.why}>
        {isDraftUpdate(draft) ? draft.mismatchNote : originNote(draft, data)}
      </span>
    </span>
  );
});

type Heights = ReadonlyMap<number, number>;
/** By draft, in rem. Kept while the phone's sheet or another view replaces the list. */
let lastHeights: Heights | undefined;

/**
 * Lays every trivial row's text out unseen, at the list's width: a row is as tall as its text, so
 * "Accept all" never takes a change that the row left out.
 */
const BodyHeights = memo(function BodyHeights({
  drafts,
  data,
  onMeasure,
}: {
  drafts: readonly EditorDraft[];
  data: EditorData;
  onMeasure(heights: Heights): void;
}) {
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const bodies = inner.current!.children;
      const heights = drafts.map(
        ({ hash }, at) => [hash, bodies[at]!.getBoundingClientRect().height / rem] as const,
      );
      if (
        lastHeights?.size === heights.length &&
        heights.every(([hash, height]) => lastHeights!.get(hash) === height)
      )
        return;
      onMeasure((lastHeights = new Map(heights)));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(inner.current!);
    return () => observer.disconnect();
  }, [drafts, data, onMeasure]);
  return (
    <div className={styles.measure} aria-hidden="true">
      <div ref={inner}>
        {drafts.map((draft) => (
          <Body key={draft.hash} draft={draft} data={data} />
        ))}
      </div>
    </div>
  );
});

const Row = memo(function Row({
  row,
  data,
  state,
  current,
  locked,
  editorHref,
  onToggle,
  onOpen,
}: {
  row: DraftRow;
  data: EditorData;
  state: DraftState;
  current: boolean;
  locked: boolean;
  editorHref: string;
  onToggle(row: DraftRow): void;
  onOpen(row: DraftRow): void;
}) {
  const { hash, name, category, draft } = row;
  const word = stateWords[state];
  return (
    <div
      className={`${queue.row} ${styles.row}`}
      data-current={current || undefined}
      data-size={isTrivial(row.group) ? 'trivial' : undefined}
    >
      <label className={queue.check}>
        {state !== 'rejected' && (
          <input
            type="checkbox"
            checked={state === 'accepted'}
            disabled={locked || state === 'own'}
            title={state === 'own' ? 'You have an unsaved edit of this tooltip' : undefined}
            aria-label={`Accept ${name}, ${category.label}, ${hash}`}
            onChange={() => onToggle(row)}
          />
        )}
      </label>
      <a
        className={styles.link}
        href={`?draft=${hash}`}
        data-draft-row={hash}
        title={`${name} · ${category.label} · ${hash}`}
        aria-current={current ? 'page' : undefined}
        // The keys stay with the page: Enter after a click accepts the row it opened.
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.preventDefault();
          onOpen(row);
        }}
      >
        <span className={styles.head}>
          <span className={styles.title}>
            <span className={styles.name}>{name}</span>
            <NoteMark draft={draft} />
          </span>
          <small className={queue.kind} data-state={word && state}>
            {word ?? category.label}
          </small>
        </span>
        {isTrivial(row.group) && <Body draft={draft} data={data} />}
      </a>
      <a
        className={queue.edit}
        href={`${editorHref}${row.path}`}
        title="Open in editor"
        aria-label={`Open ${name} in editor`}
      >
        <span aria-hidden="true">↗</span>
      </a>
    </div>
  );
});

function Header({ group, onToggle }: { group: Group; onToggle(id: string): void }) {
  return (
    <div className={queue.group}>
      <button type="button" aria-expanded={!group.collapsed} onClick={() => onToggle(group.id)}>
        <span className={queue.chevron} aria-hidden="true" />
        <span className={queue.groupName}>{groupLabels[group.id]}</span>
        <span className={queue.groupCount}>{count.format(group.count)}</span>
      </button>
    </div>
  );
}

/** The left column (and the phone's list sheet) of Drafts: filters over the grouped rows. */
export const DraftsList = memo(function DraftsList() {
  const view = useDraftsView();
  const { data, rows, rejected, onRejected, matching, shown, current, filter } = view;
  const { stateOf, setFilter } = view;
  const collapsed = useDraftReview((state) => state.collapsed);
  const toggleGroup = useDraftReview((state) => state.toggleGroup);
  const unread = useDraftReview((state) => state.unread);
  const error = useDraftReview((state) => state.error);
  const load = useDraftReview((state) => state.load);
  const locked = useSaveState((state) => state.inFlight);
  const closeSheet = useContext(FinderSheetCloseContext);
  const editorHref = useHref('/').replace(/\/$/, '');
  const touch = useMedia(touchQuery);
  const scale = useScaleFactor();
  const large = useSettingsStore((state) => state.device.touchSize) === 'large';
  const line = touch ? (large ? Math.max(44 / (16 * scale), 2.75) : 2.25) : 2;
  const trivial = useMemo(
    () =>
      rows && [...rows, ...rejected].flatMap(({ group, draft }) => (isTrivial(group) ? draft : [])),
    [rows, rejected],
  );
  // The comparisons are worked out in slices first: together they would hold up the page.
  const [ready, setReady] = useState<{ drafts: EditorDraft[]; data: EditorData }>();
  useEffect(() => {
    if (!trivial || !data) return;
    let wanted = true;
    void inSlices(trivial, (draft) => bitsOf(draft, data)).then(() => {
      if (wanted) setReady({ drafts: trivial, data });
    });
    return () => {
      wanted = false;
    };
  }, [trivial, data]);
  const [heights, setHeights] = useState(lastHeights);
  const itemHeight = useCallback(
    ({ row }: Item) => {
      if (!row) return touch ? line : 1.5;
      return isTrivial(row.group) ? line + (heights?.get(row.hash) ?? 4) + 0.375 : line;
    },
    [line, touch, heights],
  );
  const items = useMemo(
    () =>
      onRejected
        ? matching.map((row): Item => ({ row }))
        : draftGroupIds.flatMap((id): Item[] => {
            const own = matching.filter((row) => row.group === id);
            const closed = collapsed.has(id);
            if (!own.length) return [];
            return [
              { group: { id, count: own.length, collapsed: closed } },
              ...(closed ? [] : own.map((row) => ({ row }))),
            ];
          }),
    [matching, collapsed, onRejected],
  );
  const groupStart = useCallback(
    (index: number) => {
      while (index >= 0 && !items[index]?.group) index--;
      return index;
    },
    [items],
  );
  const reveal = useMemo(
    () => items.findIndex(({ row }) => row !== undefined && row === current),
    [items, current],
  );
  // One handler for every row, so that a step redraws the two rows it changes.
  const latest = useRef(view);
  latest.current = view;
  const toggle = useCallback((row: DraftRow) => {
    const { data, stateOf } = latest.current;
    const { accept, takeBack } = useDraftReview.getState();
    if (stateOf(row) === 'accepted') takeBack(row, data!);
    else accept([row], data!);
  }, []);
  const open = useCallback(
    (row: DraftRow) => {
      latest.current.open(row.hash);
      closeSheet?.();
    },
    [closeSheet],
  );
  // The address follows a moment later, so the box shows what was typed until it is left.
  const [typed, setTyped] = useState<string>();
  const find = (query: string) => {
    setTyped(query);
    setFilter({ query });
  };
  const clear = () => {
    setTyped(undefined);
    setFilter({ query: '', group: '', category: '' });
  };
  const waits = !rows || !data || (!heights && !ready);
  const skeleton = useDelayed(waits && !error);
  if (waits)
    return (
      <div className={queue.queue} aria-busy={!error}>
        {skeleton && <SkeletonRows count={12} columns={[70, 30]} rowHeight="2rem" />}
      </div>
    );
  const listed = onRejected ? rejected : rows;
  const inGroup = listed.filter((row) => matchesDraft(row, { ...filter, category: '' }));
  const anyGroup = (row: DraftRow) => matchesDraft(row, { ...filter, group: '' });
  const inCategory = rows.filter(anyGroup);
  const categories = new Map<string, { label: string; count: number }>();
  for (const { category } of inGroup)
    categories.set(category.id, {
      label: category.label,
      count: (categories.get(category.id)?.count ?? 0) + 1,
    });
  return (
    <div className={queue.queue} style={{ '--line': `${line}rem` } as CSSProperties}>
      <p className={queue.sheetCounts}>
        <DraftCounts total={rows.length} accepted={acceptedCount(rows, stateOf)} />
      </p>
      {!rows.length && !rejected.length ? (
        <p>No draft is waiting.</p>
      ) : (
        <>
          <div className={`${queue.filters} ${styles.filters}`}>
            <span className={queue.find}>
              <input
                type="search"
                data-review-find
                aria-label="Find draft"
                placeholder="Find draft"
                value={typed ?? filter.query}
                onChange={(event) => find(event.target.value)}
                onBlur={() => setTyped(undefined)}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || !(typed ?? filter.query)) return;
                  // Clear Find before Escape can dismiss the phone's list sheet.
                  event.preventDefault();
                  event.stopPropagation();
                  find('');
                }}
              />
              {!(typed ?? filter.query) && (
                <kbd aria-hidden="true" className={queue.findKey}>
                  /
                </kbd>
              )}
            </span>
            <select
              aria-label="Group"
              value={filter.group}
              onChange={(event) => setFilter({ group: event.target.value })}
            >
              <option value="">All drafts</option>
              {draftGroupIds.map((id) => (
                <option key={id} value={id}>
                  {groupLabels[id]} (
                  {count.format(inCategory.filter(({ group }) => group === id).length)})
                </option>
              ))}
              <option value={rejectedGroup}>
                Rejected ({count.format(rejected.filter(anyGroup).length)})
              </option>
            </select>
            <select
              aria-label="Category"
              value={filter.category}
              onChange={(event) => setFilter({ category: event.target.value })}
            >
              <option value="">All categories</option>
              {[...categories].map(([id, { label, count: n }]) => (
                <option key={id} value={id}>
                  {label} ({count.format(n)})
                </option>
              ))}
              {filter.category && !categories.has(filter.category) && (
                <option value={filter.category}>
                  {listed.find(({ category }) => category.id === filter.category)?.category.label ??
                    'This category'}{' '}
                  (0)
                </option>
              )}
            </select>
          </div>
          <AcceptAll shown={shown} data={data} stateOf={stateOf} locked={locked} />
          {items.length ? (
            <div className={styles.list}>
              {ready && <BodyHeights {...ready} onMeasure={setHeights} />}
              <VirtualList
                label="Drafts"
                items={items}
                heightRem={itemHeight}
                itemKey={itemKey}
                reveal={reveal}
                groupStart={groupStart}
                stickyFor={(item) =>
                  item.group ? <Header group={item.group} onToggle={toggleGroup} /> : null
                }
                renderItem={(item) =>
                  item.group ? (
                    <Header group={item.group} onToggle={toggleGroup} />
                  ) : (
                    <Row
                      row={item.row}
                      data={data}
                      state={stateOf(item.row)}
                      current={item.row === current}
                      locked={locked}
                      editorHref={editorHref}
                      onToggle={toggle}
                      onOpen={open}
                    />
                  )
                }
              />
            </div>
          ) : (
            <p className={queue.empty}>
              {listed.length
                ? 'No draft matches.'
                : onRejected
                  ? 'No draft is rejected.'
                  : 'No draft is waiting.'}
              <button type="button" onClick={clear}>
                Clear filters
              </button>
            </p>
          )}
        </>
      )}
      {unread > 0 && (
        <div className={queue.footer}>
          <p>
            {count.format(unread)} {unread === 1 ? 'draft' : 'drafts'} could not be loaded.{' '}
            <button type="button" className={queue.textButton} onClick={() => void load(true)}>
              Try again
            </button>
          </p>
        </div>
      )}
    </div>
  );
});

/** "Accept all 46": every waiting row the filter shows, except the ones that ask for a decision. */
function AcceptAll({
  shown,
  data,
  stateOf,
  locked,
}: {
  shown: readonly DraftRow[];
  data: EditorData;
  stateOf(row: DraftRow): DraftState;
  locked: boolean;
}) {
  const waiting = shown.filter((row) => stateOf(row) === 'waiting');
  const takes = waiting.filter(({ group }) => group !== 'call');
  const left = waiting.length - takes.length;
  // The question is about these rows: another filter or a decision closes it.
  const [asked, setAsked] = useState<string>();
  const about = takes.map(({ hash }) => hash).join();
  const asking = asked !== undefined && asked === about;
  if (!shown.length) return null;
  if (!waiting.length) return <div className={styles.all}>{count.format(shown.length)} shown</div>;
  return (
    <div className={styles.all} role={asking ? 'group' : undefined} aria-label="Accept all">
      {asking ? (
        <>
          <span>
            {left > 0
              ? `Leaves out ${count.format(left)}`
              : `Accept ${count.format(takes.length)} ${takes.length === 1 ? 'draft' : 'drafts'}?`}
          </span>
          <span className={styles.answer}>
            <button
              type="button"
              autoFocus
              disabled={locked}
              onClick={() => {
                setAsked(undefined);
                useDraftReview.getState().accept(takes, data);
              }}
            >
              Accept {count.format(takes.length)}
            </button>
            <button type="button" onClick={() => setAsked(undefined)}>
              Cancel
            </button>
          </span>
        </>
      ) : (
        <>
          <span>{count.format(shown.length)} shown</span>
          <span className={styles.answer}>
            {takes.length > 0 ? (
              <button type="button" disabled={locked} onClick={() => setAsked(about)}>
                Accept all {count.format(takes.length)}
                {left > 0 && ` (${count.format(left)} left out)`}
              </button>
            ) : (
              `${count.format(left)} ${left === 1 ? 'needs' : 'need'} your call`
            )}
          </span>
        </>
      )}
    </div>
  );
}
