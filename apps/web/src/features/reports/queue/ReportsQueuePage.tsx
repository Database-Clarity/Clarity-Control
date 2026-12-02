import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { categoryMarkupType, type Lang, type MarkupGlobals } from '@clarity/core';
import { languageLabel } from '../../../languageLabels';
import type { User } from '../../../services/api';
import type { Drafts } from '../../../services/draftStorage';
import { previewNumberGlobals } from '../../../services/tooltipImports';
import { useAuthStore } from '../../../stores/auth';
import { useDataStore, type EditorData } from '../../../stores/data';
import { workspaceShortcutsBlocked } from '../../../ui/interaction';
import { Segmented } from '../../../ui/RightPane';
import { LoadingSkeleton } from '../../../ui/Skeleton';
import { phoneQuery, useMedia } from '../../../ui/useMedia';
import { VirtualList } from '../../../ui/VirtualList';
import { PlaceholderPage } from '../../../ui/PlaceholderPage';
import { archivedItemFor } from '../../archive/archive';
import { ShellSlot } from '../../navigation/ShellSlots';
import { globalsFor } from '../../preview/ReadingTooltip';
import { editorPath } from '../../queue/editorPath';
import type { QueueItem } from '../../queue/model';
import { WorkThroughBar } from '../../queue/WorkThroughBar';
import { categoriesWithEnhanced } from '../../tooltip/variants';
import { CountsUnavailable } from '../pane/ReportsEntry';
import {
  refreshReportsIndex,
  reportLanguages,
  seesReports,
  useReportsIndex,
  useReportsIndexLoader,
  useReportsSessionKey,
} from '../pane/indexStore';
import { ReportsDetail, type PaneLane, type PaneQueue } from '../pane/ReportsPane';
import { useReportActivity, useTooltipReports } from '../pane/reportsCache';
import { useReportsTab } from '../pane/tabStore';
import { lanes, type LaneId } from './listApi';
import { listScroll, useReportsQueue, type Order, type Reporter } from './laneStore';
import {
  buildRows,
  facetCounts,
  filtersActive,
  kindLabel,
  listItems,
  renderedRows,
  shortAge,
  shownRows,
  type ListItem,
  type QueueRow,
} from './rows';
import { queueItems } from './workThrough';
import styles from './ReportsQueue.module.scss';

function queueShortcutsBlocked(event: Event) {
  return (
    workspaceShortcutsBlocked(event) ||
    [...document.querySelectorAll('dialog[open], [role="dialog"]')].some(
      (dialog) => !dialog.closest('[hidden]'),
    )
  );
}

const number = new Intl.NumberFormat('en');
const laneNames: Record<LaneId, string> = { open: 'To triage', triaged: 'To fix', fixed: 'Fixed' };
const laneEmpty: Record<LaneId, string> = {
  open: 'Nothing to triage.',
  triaged: 'Nothing to fix.',
  fixed: 'Nothing waiting for a publish.',
};
const laneVerb: Record<LaneId, string> = {
  open: 'to triage',
  triaged: 'to fix',
  fixed: 'fixed, not published',
};
const orders: { value: Order; label: string }[] = [
  { value: 'most', label: 'Most reports' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'category', label: 'By category' },
];
const trustMarks: Record<QueueRow['trust'], { mark: string; name: string }> = {
  role: { mark: '◆', name: 'Team member' },
  account: { mark: '●', name: 'Signed-in reporter' },
  anonymous: { mark: '○', name: 'Anonymous only' },
};
const plural = (n: number, one: string, many = `${one}s`) =>
  `${number.format(n)} ${n === 1 ? one : many}`;

/** The rows of every lane, built once per data change, and the view's filtered list. */
const noLanes = Object.fromEntries(
  lanes.map((lane) => [lane, { rows: null, pages: [], loading: false, error: null, checkedAt: 0 }]),
) as unknown as ReturnType<typeof useReportsQueue.getState>['lanes'];

/** `ready`: the lanes belong to this session; until then nothing private is shown. */
function useQueueModel(user: User, ready: boolean) {
  const data = useDataStore((state) => state.data);
  const stored = useReportsQueue((state) => state.lanes);
  const laneData = ready ? stored : noLanes;
  const view = useReportsQueue((state) => state.view);
  const languages = useMemo(() => reportLanguages(user), [user]);
  // Each lane's rows are built once per data change: a lane's loading flag or another lane's
  // answer builds nothing again.
  const cache = useMemo(() => {
    void data;
    void languages;
    return new WeakMap<object, QueueRow[]>();
  }, [data, languages]);
  const built = useMemo(
    () =>
      Object.fromEntries(
        lanes.map((lane) => {
          const source = laneData[lane].rows;
          if (!source) return [lane, null];
          let rows = cache.get(source);
          if (!rows) cache.set(source, (rows = buildRows(source, data, languages)));
          return [lane, rows];
        }),
      ) as Record<LaneId, QueueRow[] | null>,
    [laneData, cache, data, languages],
  );
  const rows = built[view.lane];
  // Only what the list depends on: moving the selection or scrolling filters and sorts nothing.
  const { query, kind, language, reporter, order } = view;
  const shown = useMemo(
    () => (rows ? shownRows(rows, { query, kind, language, reporter, order }) : []),
    [rows, query, kind, language, reporter, order],
  );
  const items = useMemo(
    () => listItems(shown, view.order, view.collapsed),
    [shown, view.order, view.collapsed],
  );
  // The rows the list renders (collapsed groups hold none): keys and selection walk these.
  const visible = useMemo(() => renderedRows(items), [items]);
  return { data, built, rows, shown, items, visible, view, lane: laneData[view.lane] };
}

/** The open tooltip's saved text in the reported language and its globals, as players see it. */
const noDrafts: Drafts = {};
function useTooltipText(hash: number, lang: Lang, data: EditorData | null) {
  return useMemo(() => {
    const empty: { text: string; globals: MarkupGlobals } = {
      text: '',
      globals: { variables: '', titles: '' },
    };
    if (!data) return empty;
    const tooltip = data.bundle.tooltips[hash];
    const categoryId = archivedItemFor(hash, data)?.categoryId;
    const globals = previewNumberGlobals(tooltip, lang, {
      ...globalsFor(data, noDrafts, lang),
      type: categoryMarkupType(data.categories.find((category) => category.id === categoryId)),
      allowBaseEnhanced: categoriesWithEnhanced(data).has(categoryId ?? ''),
    } as MarkupGlobals, !!data.bundle.translationFallbacks);
    return { text: tooltip?.text[lang]?.text ?? '', globals };
  }, [hash, lang, data]);
}

/** The selection, read through rows that left: the row now at the same place takes over. */
function useSelection(shown: readonly QueueRow[], lane: LaneId, key: string | undefined) {
  const index = useRef(0);
  const found = key ? shown.findIndex((row) => row.key === key) : -1;
  if (found >= 0) index.current = found;
  const at = found >= 0 ? found : Math.min(index.current, shown.length - 1);
  const row = at >= 0 ? shown[at] : undefined;
  // Keep the store on the row shown, so returning to the tab shows the same one.
  useEffect(() => {
    if (row && row.key !== key)
      useReportsQueue.getState().setView({
        selected: { ...useReportsQueue.getState().view.selected, [lane]: row.key },
      });
  }, [row, key, lane]);
  return { row, at };
}

/** False for the frame that first shows the page, true from the task after it was painted. */
function useAfterFirstPaint() {
  const [painted, setPainted] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setPainted(true), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, []);
  return painted;
}

/** A value that follows `value` once it has held still for `ms` (the selection resting). */
function useResting<T>(value: T, ms: number) {
  const [rested, setRested] = useState(value);
  useEffect(() => {
    if (Object.is(value, rested)) return;
    const timer = setTimeout(() => setRested(value), ms);
    return () => clearTimeout(timer);
  }, [value, rested, ms]);
  return rested;
}

/**
 * The Reports page: lanes, Find, filters, and order in the list column; the open tooltip with its
 * reports and one action bar in the main column. Lane data loads every page of `/reports/list`
 * once per session and revalidates by ETag.
 */
export function ReportsQueuePage() {
  const user = useAuthStore((state) => state.user);
  const loading = useAuthStore((state) => state.loading);
  if (loading) return null;
  if (!seesReports(user))
    return (
      <PlaceholderPage title="Reports">
        Sign in as a maintainer, editor, or translator to see reports.
      </PlaceholderPage>
    );
  return <ReportsQueue user={user} />;
}

function ReportsQueue({ user }: { user: User & { role: string } }) {
  // The header loads the marker index too; a phone's menu may never have mounted it.
  useReportsIndexLoader();
  // The session key (account, role, languages, sign-in) the index and report bodies use: a change,
  // even in place, starts the lanes over, and nothing is shown until both stores belong to it.
  const owner = useReportsSessionKey();
  const indexFailed = useReportsIndex((state) => state.failed && !state.open);
  const queueOwner = useReportsQueue((state) => state.owner);
  const bodiesOwner = useTooltipReports((state) => state.owner);
  useEffect(() => {
    useReportsQueue.getState().setOwner(owner);
  }, [owner]);
  const ready = owner !== null && queueOwner === owner && bodiesOwner === owner;
  // Every lane loads at once (their counts are on the switch); focus revalidates, at most every
  // five minutes, as the marker index does.
  useEffect(() => {
    if (!ready) return;
    for (const lane of lanes) void useReportsQueue.getState().load(lane);
    const onFocus = () => {
      if (document.visibilityState === 'hidden') return;
      useReportsQueue.getState().revalidate(false);
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [ready]);

  const model = useQueueModel(user, ready);
  const { view, shown, visible, built } = model;
  const { row, at } = useSelection(visible, view.lane, view.selected[view.lane]);
  // The row just decided stays open (read-only) while its Undo lasts, when no other row is shown.
  const undo = useReportActivity((state) => (state.scope === 'queue' ? state.undo : null));
  const lastRow = useRef<QueueRow>();
  if (row) lastRow.current = row;
  // Only for this session and while its lane is readable (a denied read drops it at once).
  const keptRow =
    !row &&
    ready &&
    model.lane.rows &&
    undo &&
    lastRow.current?.hash === undo.hash &&
    lastRow.current.lang === undo.lang
      ? lastRow.current
      : undefined;
  const phone = useMedia(phoneQuery);
  // The click paints the shell (lanes, filters, the shared skeleton) first; the list and the open
  // tooltip mount after that frame, so no single task carries the whole first layout.
  const mounted = useAfterFirstPaint();
  const [params, setParams] = useSearchParams();
  const phoneOpen = phone && params.has('open');
  const navigate = useNavigate();
  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const findRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!undo) return;
    // Advancing or clearing the queue can remove the focused control while Undo is still visible.
    const undoAfterAdvance = (event: globalThis.KeyboardEvent) => {
      if (
        event.target !== document.body ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.key.toLowerCase() !== 'u' ||
        queueShortcutsBlocked(event)
      )
        return;
      const button = detailRef.current?.querySelector<HTMLButtonElement>('button[data-keys~="u"]');
      if (!button || button.disabled) return;
      event.preventDefault();
      button.click();
    };
    window.addEventListener('keydown', undoAfterAdvance);
    return () => window.removeEventListener('keydown', undoAfterAdvance);
  }, [undo]);
  // A request to focus the open tooltip's reports (→, Tab, a click, or a step past the ends);
  // the reports take it once they are there.
  const [focusDetail, setFocusDetail] = useState(false);

  const select = useCallback((key: string) => {
    const { view: current, setView } = useReportsQueue.getState();
    setView({ selected: { ...current.selected, [current.lane]: key } });
  }, []);
  const step = useCallback(
    (delta: 1 | -1, focus = false) => {
      const next = visible[Math.max(0, Math.min(visible.length - 1, at + delta))];
      if (!next) return;
      select(next.key);
      if (focus) setFocusDetail(true);
    },
    [visible, at, select],
  );
  const openRow = row ?? keptRow;
  const openEditor = useCallback(() => {
    if (!openRow || !model.data) return;
    useReportsTab.getState().openAndFocus();
    navigate(editorPath(openRow.hash, model.data, openRow.lang as Lang));
  }, [openRow, model.data, navigate]);
  const focusList = useCallback(
    () =>
      listRef.current
        ?.querySelector<HTMLElement>('[role="listbox"]')
        ?.focus({ preventScroll: true }),
    [],
  );

  // Letter keys act while focus is in the list or the reports (never while typing), by pressing
  // the bar's own button for that key: every key has a visible button.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    if (
      target.isContentEditable ||
      target.closest('input:not([type="checkbox"]), textarea, select')
    )
      return;
    if (queueShortcutsBlocked(event.nativeEvent)) return;
    if (event.key === '/') {
      event.preventDefault();
      findRef.current?.focus();
      return;
    }
    const onList = target.getAttribute('role') === 'listbox';
    const key = event.key === ' ' ? 'space' : event.key.toLowerCase();
    if (!/^[a-z]$/.test(key) && !(onList && (key === 'enter' || key === 'space'))) return;
    // Reject closes its reason picker onto a queue button. The button keeps native activation.
    if (!onList) {
      if (!undo || (key !== 'u' && (undo.hash !== openRow?.hash || undo.lang !== openRow.lang)))
        return;
      if (!target.closest('button')) return;
      if (!event.currentTarget.contains(target) && !listRef.current?.contains(target)) return;
    }
    const found = detailRef.current?.querySelector<HTMLElement>(`[data-keys~="${key}"]`);
    const control = found?.matches('button, input, a') ? found : found?.querySelector('button');
    if (!control || (control as HTMLButtonElement).disabled) return;
    event.preventDefault();
    control.click();
  };

  const counts = Object.fromEntries(lanes.map((lane) => [lane, built[lane]?.length])) as Record<
    LaneId,
    number | undefined
  >;
  const allLoaded = lanes.every((lane) => built[lane] !== null);
  const nothingOpen = allLoaded && lanes.every((lane) => counts[lane] === 0);

  const list = (
    <QueueList
      model={model}
      mounted={mounted}
      counts={counts}
      selected={row?.key}
      reveal={row ? model.items.findIndex((item) => item.type === 'row' && item.row === row) : -1}
      listRef={listRef}
      findRef={findRef}
      phone={phone}
      onSelect={(key, focus) => {
        select(key);
        if (phone) setParams((previous) => new URLSearchParams([...previous, ['open', '1']]));
        else if (focus) setFocusDetail(true);
      }}
      onFocusDetail={() => setFocusDetail(true)}
    />
  );
  const workItems = useMemo<QueueItem[]>(() => queueItems(shown, view.lane), [shown, view.lane]);
  const head = (
    <HeadLine
      lane={view.lane}
      total={model.rows}
      shown={shown}
      filtered={filtersActive(view)}
      phone={phone}
      busy={model.lane.loading}
      workThrough={
        <span
          // Opens the editor with the Reports tab open, as the header rows did.
          onClickCapture={() => useReportsTab.getState().openAndFocus()}
        >
          <WorkThroughBar
            source="reports"
            selected={[]}
            shown={workItems}
            restore={{ lane: view.lane }}
            anchor={listRef}
            dense
          />
        </span>
      }
    />
  );

  return (
    <div className={styles.page} onKeyDown={onKeyDown}>
      {!phone && <ShellSlot name="left">{list}</ShellSlot>}
      {indexFailed && <CountsUnavailable onRetry={refreshReportsIndex} />}
      {model.lane.error && (
        <p className={styles.error} role="alert">
          Cannot load reports: {model.lane.error}{' '}
          <button
            type="button"
            className={styles.textButton}
            onClick={() => void useReportsQueue.getState().load(view.lane, true)}
          >
            Retry
          </button>
        </p>
      )}
      {phone && !phoneOpen ? (
        <>
          {head}
          {list}
        </>
      ) : nothingOpen && !keptRow ? (
        <section className={styles.empty}>
          <h1>No open reports</h1>
          <p>New reports from players appear here.</p>
        </section>
      ) : (
        <>
          {!phone && head}
          {!mounted ? (
            <LoadingSkeleton label="Loading reports…" shape="rows" count={4} />
          ) : openRow ? (
            <OpenTooltip
              row={openRow}
              at={row ? at : -1}
              total={visible.length}
              user={user}
              data={model.data}
              lane={view.lane}
              phone={phone}
              detailRef={detailRef}
              focus={focusDetail}
              onFocused={() => setFocusDetail(false)}
              onStep={(delta) => step(delta, true)}
              onOpenEditor={openEditor}
              onFocusList={focusList}
              onBack={() => navigate(-1)}
            />
          ) : (
            // Every group collapsed: nothing is open, and the lane is not empty.
            built[view.lane] &&
            !shown.length && <p className={styles.muted}>{laneEmpty[view.lane]}</p>
          )}
        </>
      )}
    </div>
  );
}

function HeadLine({
  lane,
  total,
  shown,
  filtered,
  phone,
  busy,
  workThrough,
}: {
  lane: LaneId;
  total: QueueRow[] | null;
  shown: QueueRow[];
  filtered: boolean;
  phone: boolean;
  busy: boolean;
  workThrough: ReactNode;
}) {
  const reports = shown.reduce((sum, row) => sum + row.reports, 0);
  return (
    <div className={styles.head}>
      <p className={styles.headText}>
        {total === null ? (
          'Loading reports…'
        ) : filtered ? (
          <>
            {number.format(shown.length)} of {plural(total.length, 'tooltip')} shown ·{' '}
            {plural(reports, 'report')}
          </>
        ) : (
          <>
            <span className={styles.wide}>{plural(total.length, 'tooltip')} </span>
            <span className={styles.narrow}>{number.format(total.length)} </span>
            {laneVerb[lane]} · {plural(reports, 'report')}
          </>
        )}
      </p>
      <span className={styles.headActions}>
        {!phone && (
          <button
            type="button"
            className={styles.button}
            disabled={busy}
            title="Load the lists again"
            onClick={() => {
              useReportsQueue.getState().revalidate(true);
              refreshReportsIndex();
            }}
          >
            Refresh
          </button>
        )}
        {workThrough}
      </span>
    </div>
  );
}

function QueueList({
  model,
  mounted,
  counts,
  selected,
  reveal,
  listRef,
  findRef,
  phone,
  onSelect,
  onFocusDetail,
}: {
  model: ReturnType<typeof useQueueModel>;
  mounted: boolean;
  counts: Record<LaneId, number | undefined>;
  selected: string | undefined;
  reveal: number;
  listRef: React.RefObject<HTMLDivElement>;
  findRef: React.RefObject<HTMLInputElement>;
  phone: boolean;
  onSelect(key: string, focus?: boolean): void;
  onFocusDetail(): void;
}) {
  const { view, rows, shown, items, visible } = model;
  const setView = useReportsQueue((state) => state.setView);
  const [query, setQuery] = useState(view.query);
  // Typing stays in the field; the list follows a moment later, in one pass.
  useEffect(() => {
    if (query === view.query) return;
    const timer = setTimeout(() => setView({ query }), 120);
    return () => clearTimeout(timer);
  }, [query, view.query, setView]);
  const kinds = useMemo(
    () => (rows ? facetCounts(rows, (row) => Object.keys(row.kinds ?? {})) : new Map()),
    [rows],
  );
  const hasKinds = rows?.some((row) => row.kinds !== null) ?? false;
  const languages = useMemo(
    () => (rows ? facetCounts(rows, (row) => [row.lang]) : new Map<string, number>()),
    [rows],
  );
  const oneLanguage = reportLanguages(useAuthStore.getState().user)?.length === 1;
  const distinguish = useMemo(() => {
    const seen = new Map<string, number>();
    for (const row of shown) seen.set(row.name, (seen.get(row.name) ?? 0) + 1);
    return seen;
  }, [shown]);
  const loading = rows === null;
  // The exact offset this lane had, then kept as it scrolls. The list measures its rem unit
  // after mounting (UI scale), and until its height is right the browser clamps the offset: hold
  // it for a few frames, with the reveal of the selected row off meanwhile (that row was in view).
  const empty = !shown.length;
  const [restoring, setRestoring] = useState(false);
  // A restored offset wins over revealing the selected row, until the selection or the shown
  // rows change (then the list reveals the selection again, as for keys).
  const latest = useRef({ selected, items });
  latest.current = { selected, items };
  const restoredFor = useRef<{ selected: string | undefined; items: unknown } | null>(null);
  useLayoutEffect(() => {
    const element = listRef.current?.querySelector<HTMLElement>('[role="listbox"]');
    if (!element) return;
    const lane = view.lane;
    const saved = listScroll.get(lane);
    let holding = saved !== undefined;
    let frame = 0;
    let tries = 0;
    const apply = () => {
      element.scrollTop = saved!;
      if ((tries > 0 && Math.abs(element.scrollTop - saved!) <= 1) || ++tries > 30) {
        holding = false;
        setRestoring(false);
        return;
      }
      frame = requestAnimationFrame(apply);
    };
    if (holding) {
      restoredFor.current = { ...latest.current };
      setRestoring(true);
      apply();
    }
    const save = () => {
      if (!holding) listScroll.set(lane, element.scrollTop);
    };
    element.addEventListener('scroll', save, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      element.removeEventListener('scroll', save);
    };
  }, [view.lane, loading, mounted, empty, listRef]);
  useLayoutEffect(() => {
    const restored = restoredFor.current;
    if (restored && (restored.selected !== selected || restored.items !== items)) {
      restoredFor.current = null;
    }
  }, [selected, items]);
  const filtered = filtersActive(view);
  const rowRem = phone ? 2.75 : 2;
  const heightRem = useCallback(
    (item: ListItem) => (item.type === 'header' ? 1.5 : rowRem),
    [rowRem],
  );
  const toggleGroup = (group: string) =>
    setView({
      collapsed: view.collapsed.includes(group)
        ? view.collapsed.filter((other) => other !== group)
        : [...view.collapsed, group],
    });
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget || !visible.length) return;
    const at = Math.max(
      0,
      visible.findIndex((row) => row.key === selected),
    );
    const page = Math.max(1, Math.floor((event.currentTarget.clientHeight || 320) / (rowRem * 16)));
    const to =
      event.key === 'ArrowDown'
        ? at + 1
        : event.key === 'ArrowUp'
          ? at - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? visible.length - 1
              : event.key === 'PageDown'
                ? at + page
                : event.key === 'PageUp'
                  ? at - page
                  : null;
    if (to !== null) {
      event.preventDefault();
      onSelect(visible[Math.max(0, Math.min(visible.length - 1, to))]!.key);
      return;
    }
    // Tab moves on to the reports, except By category, where it reaches the group headings first.
    const tab = event.key === 'Tab' && !event.shiftKey && !phone && view.order !== 'category';
    if (event.key === 'ArrowRight' || tab) {
      event.preventDefault();
      onFocusDetail();
    }
  };
  const activeId = selected ? `rq-${selected}` : undefined;
  const lanesSwitch = (
    <Segmented
      label="Report lanes"
      className={styles.lanes}
      value={view.lane}
      options={lanes.map((lane) => ({
        value: lane,
        label:
          counts[lane] === undefined
            ? laneNames[lane]
            : `${laneNames[lane]} ${number.format(counts[lane]!)}`,
      }))}
      onChange={(lane) => setView({ lane })}
    />
  );
  return (
    <nav className={styles.queue} aria-label="Reports queue" ref={listRef}>
      {lanesSwitch}
      <div className={styles.filters}>
        <input
          ref={findRef}
          type="search"
          className={styles.find}
          placeholder="Find tooltip"
          aria-label="Find tooltip"
          title="Find tooltip (/)"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              if (query) {
                setQuery('');
                setView({ query: '' });
              } else
                listRef.current
                  ?.querySelector<HTMLElement>('[role="listbox"]')
                  ?.focus({ preventScroll: true });
            } else if (event.key === 'Enter' || event.key === 'ArrowDown') {
              event.preventDefault();
              setView({ query });
              listRef.current
                ?.querySelector<HTMLElement>('[role="listbox"]')
                ?.focus({ preventScroll: true });
            }
          }}
        />
        {hasKinds && (
          <select
            aria-label="Kind"
            value={view.kind}
            onChange={(event) => setView({ kind: event.target.value })}
          >
            <option value="">All kinds</option>
            {[...kinds].map(([kind, n]) => (
              <option key={kind} value={kind}>
                {kindLabel(kind)} ({number.format(n)})
              </option>
            ))}
          </select>
        )}
        {!oneLanguage && (
          <select
            aria-label="Language"
            value={view.language}
            onChange={(event) => setView({ language: event.target.value })}
          >
            <option value="">All languages</option>
            {[...languages].map(([lang, n]) => (
              <option key={lang} value={lang}>
                {languageLabel(lang as Lang)} ({number.format(n)})
              </option>
            ))}
          </select>
        )}
        <select
          aria-label="Reporter"
          value={view.reporter}
          onChange={(event) => setView({ reporter: event.target.value as Reporter })}
        >
          <option value="">Any reporter</option>
          <option value="account">Signed-in</option>
          <option value="role">Team members</option>
        </select>
        <select
          aria-label="Order"
          value={view.order}
          onChange={(event) => setView({ order: event.target.value as Order })}
        >
          {orders.map((order) => (
            <option key={order.value} value={order.value}>
              {order.label}
            </option>
          ))}
        </select>
      </div>
      {filtered && (
        <p className={styles.filterLine}>
          {number.format(shown.length)} shown ·{' '}
          <button
            type="button"
            className={styles.textButton}
            onClick={() => {
              setQuery('');
              setView({ query: '', kind: '', language: '', reporter: '' });
            }}
          >
            Clear filters
          </button>
        </p>
      )}
      {loading || !mounted ? (
        <LoadingSkeleton label="Loading reports…" shape="rows" count={8} />
      ) : !shown.length ? (
        <p className={styles.muted}>{filtered ? 'No tooltips match.' : laneEmpty[view.lane]}</p>
      ) : (
        <VirtualList
          items={items}
          heightRem={heightRem}
          itemKey={(item) => (item.type === 'row' ? item.row.key : `h:${item.group}`)}
          reveal={
            restoring ||
            (restoredFor.current?.selected === selected && restoredFor.current?.items === items)
              ? undefined
              : reveal
          }
          role="listbox"
          label={`${laneNames[view.lane]} tooltips`}
          activeDescendant={activeId}
          className={styles.list}
          onKeyDown={onKeyDown}
          renderItem={(item) =>
            item.type === 'header' ? (
              <GroupHeading item={item} onToggle={toggleGroup} />
            ) : (
              <Row
                row={item.row}
                current={item.row.key === selected}
                phone={phone}
                category={(distinguish.get(item.row.name) ?? 0) > 1}
                onSelect={onSelect}
              />
            )
          }
        />
      )}
    </nav>
  );
}

function GroupHeading({
  item,
  onToggle,
}: {
  item: Extract<ListItem, { type: 'header' }>;
  onToggle(group: string): void;
}) {
  return (
    <button
      type="button"
      className={styles.group}
      aria-expanded={!item.collapsed}
      onClick={() => onToggle(item.group)}
    >
      <span className={styles.chevron} aria-hidden="true">
        {item.collapsed ? '▸' : '▾'}
      </span>
      <span className={styles.groupName}>{item.label}</span>
      <span className={styles.count}>{number.format(item.count)}</span>
    </button>
  );
}

const Row = memo(function Row({
  row,
  current,
  phone,
  category,
  onSelect,
}: {
  row: QueueRow;
  current: boolean;
  phone: boolean;
  /** The same name is in the list twice: say the category too. */
  category: boolean;
  onSelect(key: string, focus?: boolean): void;
}) {
  const mark = trustMarks[row.trust];
  const language = row.lang !== 'en' ? languageLabel(row.lang as Lang) : null;
  const kind = row.kind ? kindLabel(row.kind) : null;
  return (
    <div
      id={`rq-${row.key}`}
      role="option"
      aria-selected={current}
      className={styles.row}
      data-current={current || undefined}
      data-perf-navigation="true"
      title={`${row.name}${row.category ? ` · ${row.category}` : ''} · ${row.hash}`}
      onClick={() => onSelect(row.key, true)}
    >
      <span className={styles.mark} data-trust={row.trust} title={mark.name} aria-label={mark.name}>
        {mark.mark}
      </span>
      <span className={styles.nameCell}>
        <span className={styles.name}>
          {row.name}
          {!phone && language && <span className={styles.lang}> {language}</span>}
          {!phone && category && row.category && (
            <span className={styles.lang}> {row.category}</span>
          )}
          {row.proof && <ProofMark />}
        </span>
        {phone && (
          <span className={styles.second}>
            {[row.category, kind, language].filter(Boolean).join(' · ')}
          </span>
        )}
      </span>
      {!phone && kind && <span className={styles.kind}>{kind}</span>}
      <span className={styles.count} data-many={row.reports > 1 || undefined}>
        {number.format(row.reports)}
      </span>
      <span className={styles.age}>{shortAge(row.oldest)}</span>
    </div>
  );
});

function OpenTooltip({
  row,
  at,
  total,
  user,
  data,
  lane,
  phone,
  detailRef,
  focus,
  onFocused,
  onStep,
  onOpenEditor,
  onFocusList,
  onBack,
}: {
  row: QueueRow;
  at: number;
  total: number;
  user: User;
  data: EditorData | null;
  lane: LaneId;
  phone: boolean;
  detailRef: React.RefObject<HTMLDivElement>;
  focus: boolean;
  onFocused(): void;
  onStep(delta: 1 | -1): void;
  onOpenEditor(): void;
  onFocusList(): void;
  onBack(): void;
}) {
  // The reports load once the selection rests: holding ↓ fires no requests. The identity line
  // follows at once.
  const resting = useResting(row.key, 150);
  const { text, globals } = useTooltipText(row.hash, row.lang as Lang, data);
  const queue = useMemo<PaneQueue>(
    () => ({
      lane: lane as PaneLane,
      expected: row.reports,
      prepareMove: () => {
        const before = useReportsQueue.getState();
        return (to, n) => {
          const current = useReportsQueue.getState();
          if (current.owner !== before.owner) return;
          if (n) current.moved(row.hash, row.lang, lane, to, n, before.lanes);
          current.revalidate(true, true);
        };
      },
      onStep,
      onOpenEditor,
      onFocusList,
      focus,
      onFocused,
    }),
    [lane, row.hash, row.lang, row.reports, onStep, onOpenEditor, onFocusList, focus, onFocused],
  );
  return (
    <article className={styles.detail} ref={detailRef} aria-label={`${row.name} reports`}>
      <div className={styles.identity}>
        {phone && (
          <button
            type="button"
            className={styles.button}
            onClick={onBack}
            aria-label="Back to the list"
          >
            ‹
          </button>
        )}
        <p className={styles.identityText}>
          {!phone && row.category && <span className={styles.muted}>{row.category} · </span>}
          <strong>{row.name}</strong> <span className={styles.muted}>{row.hash}</span>
          {' · '}
          {languageLabel(row.lang as Lang)}
        </p>
        <span className={styles.position}>
          {at >= 0 ? `${number.format(at + 1)} / ${number.format(total)}` : ''}
        </span>
        <button
          type="button"
          className={styles.textButton}
          data-keys="e"
          title="Open in editor (E)"
          onClick={onOpenEditor}
        >
          Open in editor ↗
        </button>
      </div>
      {resting === row.key ? (
        <ReportsDetail
          hash={row.hash}
          lang={row.lang as Lang}
          user={user}
          text={text}
          globals={globals}
          queue={queue}
        />
      ) : (
        <LoadingSkeleton label="Loading reports…" shape="rows" count={Math.min(row.reports, 4)} />
      )}
    </article>
  );
}

/** A paperclip: a screenshot or link is attached (an icon, not an emoji: no font fallback). */
function ProofMark() {
  return (
    <svg className={styles.proof} viewBox="0 0 16 16" role="img" aria-label="Proof attached">
      <title>Screenshot or link attached</title>
      <path
        d="M10.5 4.5 5.8 9.2a1.4 1.4 0 0 0 2 2l5-5a2.8 2.8 0 0 0-4-4l-5 5a4.2 4.2 0 0 0 6 6l4.2-4.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}
