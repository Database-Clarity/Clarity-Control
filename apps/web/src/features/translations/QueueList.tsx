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
import { flushSync } from 'react-dom';
import { Link, useNavigationType } from 'react-router-dom';
import { mountedRows } from '../../ui/VirtualList';
import { daysText } from './parity';
import { behindLabel, type QueueRow } from './queue';
import { settleMs } from './useChangeSizes';

import styles from './TranslationsPage.module.scss';

const defaultRowHeight = 32;

/**
 * Where each filtered view was left, so Back lands on the same rows. Keyed by the view itself, not
 * the history entry: committing the typed filter replaces the entry (new key) just before a row
 * opens. Only a Back or Forward arrival restores it; a fresh visit starts at the top.
 */
const memory = new Map<string, { top: number; selected: string | null }>();
let forced: { signature: string; key: string } | null = null;

/** The filter's Enter opens the first match without the list having selected it. */
export function rememberOpenedFirst(signature: string, key: string) {
  forced = { signature, key };
  memory.set(signature, { top: 0, selected: key });
}

export function stateText(row: QueueRow): string {
  if (row.reason === 'numbers') return 'Numbers';
  // The deadline says more than how far behind it is.
  if (row.daysLeft === 0) return '0 days left';
  if (row.daysLeft) return daysText(row.daysLeft);
  if (row.reason === 'lines' && !row.ageMs) return 'Outdated';
  return row.state === 'missing' ? 'Missing' : `Outdated · ${behindLabel(row.ageMs ?? 0)}`;
}

/** What a list row needs: its identity and name (the Current queue and the Upcoming view). */
export interface ListRow {
  key: string;
  hash: number;
  name: string;
}

/** The state cell of a row: its text, a data-state for colour, and an optional explanation. */
export interface RowState {
  text: string;
  state: string;
  title?: string;
  exported?: boolean;
}

/** The Current queue's columns: category, then Missing or Outdated with the gap. */
const queueRowState = (row: QueueRow): RowState => ({
  text: stateText(row),
  state: row.state,
  // Out of time reads like English in the apps: the next publish does it.
  exported: row.exportedInEnglish || row.daysLeft === 0,
  title:
    row.reason === 'numbers'
      ? row.exportedInEnglish
        ? 'Numbers removed from English; this translation exports in English.'
        : 'Numbers removed from English; tokens keep their frozen old values until removed.'
      : row.lines && row.exportedInEnglish
        ? 'Apps show this tooltip in English now'
        : row.exportedInEnglish
          ? 'More than 90 days behind English, so the exported text is English'
          : row.daysLeft === 0
            ? daysText(0)
            : undefined,
});

interface LineProps<Row extends ListRow> {
  row: Row;
  index: number;
  total: number;
  top: number;
  selected: boolean;
  linkTo(row: Row): { to: string; state: unknown };
  onSelect(key: string): void;
  onLeave(row: Row, plain: boolean): void;
  secondary: ((row: Row) => string) | null;
  rowState(row: Row): RowState;
  title(row: Row): string;
  reason(row: Row): string | undefined;
  extra?(row: Row): ReactNode;
}

/** One row at its fixed place: scrolling mounts and drops rows, and redraws none. */
const Line = memo(function Line<Row extends ListRow>({
  row,
  index,
  total,
  top,
  selected,
  linkTo,
  onSelect,
  onLeave,
  secondary,
  rowState,
  title,
  reason,
  extra,
}: LineProps<Row>) {
  const shown = rowState(row);
  const detail = extra?.(row);
  const why = reason(row);
  return (
    <li
      className={styles.row}
      data-extra={extra ? '' : undefined}
      data-single={secondary ? undefined : ''}
      data-index={index}
      aria-posinset={index + 1}
      aria-setsize={total}
      style={{ top }}
    >
      <Link
        {...linkTo(row)}
        tabIndex={selected ? 0 : -1}
        data-selected={selected ? '' : undefined}
        data-perf-navigation="true"
        title={title(row)}
        onFocus={() => onSelect(row.key)}
        // Safari does not focus a link on click; the opened row is still the one to return to.
        onClick={(event) =>
          // A new tab or window (a modified click) is an ordinary visit.
          onLeave(
            row,
            event.button === 0 &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.shiftKey &&
              !event.altKey,
          )
        }
      >
        <span className={styles.name}>
          {row.name}
          {why && <span className={styles.why}>{why}</span>}
        </span>
        {secondary && (
          <span className={styles.category} title={secondary(row)}>
            {secondary(row)}
          </span>
        )}
        <span
          className={styles.state}
          data-state={shown.state}
          data-exported={shown.exported ? '' : undefined}
          title={shown.title}
        >
          {shown.text}
        </span>
      </Link>
      {detail != null && <span className={styles.extra}>{detail}</span>}
    </li>
  );
}) as <Row extends ListRow>(props: LineProps<Row>) => JSX.Element;

const rowCategory = (row: ListRow) => (row as QueueRow).category;
const currentState = (row: ListRow) => queueRowState(row as QueueRow);
const rowTitle = (row: ListRow) => {
  const { global, category, linesInFull } = row as Partial<QueueRow>;
  return `${row.name} · ${global ? category : row.hash}${linesInFull ? `\n${linesInFull}` : ''}`;
};
const rowReason = (row: ListRow) => (row as Partial<QueueRow>).lines;

/**
 * Fixed-height rows in a bounded window: a few dozen DOM rows however long the queue. One tab
 * stop; arrows, Home, End and Page keys move the selection, Enter opens it.
 */
export function QueueList<Row extends ListRow = QueueRow>({
  rows,
  linkTo,
  onOpen,
  restored,
  label,
  signature,
  secondary = rowCategory,
  rowState = currentState,
  title = rowTitle,
  reason = rowReason,
  extra,
  onVisible,
}: {
  rows: readonly Row[];
  /** Where a row opens the editor, and the queue mode state that goes with it. */
  linkTo(row: Row): { to: string; state: unknown };
  /** A plain click or Enter opens `row` in queue mode: the queue starts here (`top`: the scroll). */
  onOpen?(row: Row, top: number): void;
  /** The second column (default: the category); null leaves it out (one category shown). */
  secondary?: ((row: Row) => string) | null;
  /** The state column (default: the Current queue's Missing / Outdated). */
  rowState?(row: Row): RowState;
  /** The row's tooltip text (default: name and hash). */
  title?(row: Row): string;
  /** Why the row is work, beside its name (default: what differs from English). */
  reason?(row: Row): string | undefined;
  extra?(row: Row): ReactNode;
  /** The rows in view, once the list rests. */
  onVisible?(rows: readonly Row[]): void;
  /** Leave from that queue: the position and row to come back to. */
  restored?: { top: number; selected: string | null };
  label: string;
  /** What the rows are filtered by: a position is only restored for the same view. */
  signature: string;
}) {
  const arrival = useNavigationType();
  const saved = restored ?? (arrival === 'POP' ? memory.get(signature) : undefined);
  const host = useRef<HTMLDivElement>(null);
  const sizer = useRef<HTMLSpanElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(
    () => saved?.selected ?? rows[0]?.key ?? null,
  );
  const previousRows = useRef(rows);
  let selected = rows.findIndex((row) => row.key === selectedId);
  if (selected < 0 && rows.length) {
    const prior = previousRows.current.findIndex((row) => row.key === selectedId);
    selected = Math.max(0, Math.min(prior, rows.length - 1));
    setSelectedId(rows[selected]!.key);
  }
  previousRows.current = rows;
  const setSelected = (index: number) => setSelectedId(rows[index]?.key ?? null);
  const [rowHeight, setRowHeight] = useState(defaultRowHeight);
  const [viewport, setViewport] = useState(() => ({
    top: saved?.top ?? 0,
    height: Math.max(defaultRowHeight, window.innerHeight - 160),
  }));
  const observed = useRef({ rowHeight, viewport });
  observed.current = { rowHeight, viewport };
  // Coming back from the editor, focus returns to the row that was opened.
  // Leave from the queue (`restored`) always does: its link still holds focus as the list mounts.
  const focusAfterRender = useRef(
    !!saved?.selected && (restored !== undefined || document.activeElement === document.body),
  );
  const focusFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(focusFrame.current), []);
  const scrolled = useRef(saved?.top ?? 0);

  useLayoutEffect(() => {
    // An Enter destination belongs only to the departure that opened the editor.
    // Its saved position has now been read; later clicks and keys must win again.
    forced = null;
    const element = host.current!;
    if (saved?.top) element.scrollTop = saved.top;
    if (typeof ResizeObserver === 'undefined') {
      setViewport((previous) => ({ ...previous, height: element.clientHeight || previous.height }));
      return;
    }
    // Native observation supplies the real window before the first paint, without geometry reads.
    const observer = new ResizeObserver((entries) => {
      let height = observed.current.viewport.height;
      let row = observed.current.rowHeight;
      for (const entry of entries) {
        if (entry.target === sizer.current) row = entry.contentRect.height || defaultRowHeight;
        else height = entry.contentRect.height;
      }
      if (height === observed.current.viewport.height && row === observed.current.rowHeight) return;
      flushSync(() => {
        setRowHeight(row);
        setViewport((previous) =>
          previous.height === height ? previous : { ...previous, height },
        );
      });
    });
    observer.observe(element);
    observer.observe(sizer.current!);
    return () => observer.disconnect();
    // The saved position applies to the first mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Remember the position for this history entry; opening a row unmounts the queue.
  const selectedKey = useRef<string | null>(null);
  const opened = useRef<string | null>(null);
  selectedKey.current = rows[Math.min(selected, rows.length - 1)]?.key ?? null;
  useLayoutEffect(
    () => () =>
      void memory.set(signature, {
        top: forced?.signature === signature ? 0 : scrolled.current,
        selected:
          (forced?.signature === signature ? forced.key : null) ??
          opened.current ??
          selectedKey.current,
      }),
    [signature],
  );

  const total = rows.length;
  const offsets = useMemo(
    () => Float64Array.from({ length: total + 1 }, (_, index) => index * rowHeight),
    [total, rowHeight],
  );
  const { first: start, last: end } = mountedRows(offsets, scrolled.current, viewport.height, true);
  const resting = useRef<ReturnType<typeof setTimeout>>();
  const reported = useRef<{ rows: readonly Row[]; from: number; to: number }>();
  const reportVisible = useCallback(() => {
    clearTimeout(resting.current);
    if (!onVisible) return;
    resting.current = setTimeout(() => {
      const top = scrolled.current;
      const from = Math.max(0, Math.floor(top / rowHeight));
      const to = Math.ceil((top + viewport.height) / rowHeight);
      // Back on the same rows: reporting them again would restart their size requests.
      const last = reported.current;
      if (last?.rows === rows && last.from === from && last.to === to) return;
      reported.current = { rows, from, to };
      onVisible(rows.slice(from, to));
    }, settleMs);
  }, [onVisible, rows, rowHeight, viewport.height]);
  useEffect(() => {
    reportVisible();
    return () => clearTimeout(resting.current);
  }, [reportVisible]);
  useEffect(
    () => () => {
      reported.current = undefined;
      onVisible?.([]);
    },
    [onVisible],
  );
  const latestOpen = useRef(onOpen);
  latestOpen.current = onOpen;
  const leave = useCallback((row: Row, plain: boolean) => {
    opened.current = row.key;
    if (plain) latestOpen.current?.(row, scrolled.current);
  }, []);
  const indices: number[] = [];
  for (let index = start; index < end; index++) indices.push(index);
  // The selected row keeps its place in the tab order and focus, even when scrolled away.
  const kept = Math.min(selected, total - 1);
  if (kept >= 0 && (kept < start || kept >= end)) indices.push(kept);

  useLayoutEffect(() => {
    if (!focusAfterRender.current) return;
    focusAfterRender.current = false;
    // The workspace can mount the list before it shows it (a hidden row takes no focus): try each
    // frame (about three seconds at most) until focus holds, unless it went somewhere else.
    let tries = 0;
    const attempt = () => {
      const active = document.activeElement;
      if (tries > 0 && active && active !== document.body) return;
      const row = host.current?.querySelector<HTMLAnchorElement>(`[data-index="${kept}"] a`);
      row?.focus({ preventScroll: true });
      if (row && document.activeElement === row) return;
      if (++tries < 180) focusFrame.current = requestAnimationFrame(attempt);
    };
    attempt();
  });

  const move = (next: number) => {
    const target = Math.max(0, Math.min(total - 1, next));
    const top = target * rowHeight;
    const view = { top: scrolled.current, height: observed.current.viewport.height };
    focusAfterRender.current = true;
    opened.current = null;
    if (top < view.top || top + rowHeight > view.top + view.height) {
      const destination = Math.max(
        0,
        Math.min(
          total * rowHeight - view.height,
          top < view.top ? top : top + rowHeight - view.height,
        ),
      );
      scrolled.current = destination;
      flushSync(() => {
        setViewport((previous) => ({ ...previous, top: destination }));
        setSelected(target);
      });
      host.current!.scrollTop = destination;
    } else setSelected(target);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !total) return;
    const page = Math.max(1, Math.floor(viewport.height / rowHeight) - 1);
    const steps: Record<string, number> = {
      ArrowDown: selected + 1,
      ArrowUp: selected - 1,
      PageDown: selected + page,
      PageUp: selected - page,
      Home: 0,
      End: total - 1,
    };
    if (!(event.key in steps)) return;
    event.preventDefault();
    move(steps[event.key]!);
  };

  return (
    <>
      <div
        ref={host}
        className={styles.viewport}
        onScroll={(event) => {
          const top = event.currentTarget.scrollTop;
          scrolled.current = top;
          reportVisible();
          const next = mountedRows(offsets, top, viewport.height, true);
          if (next.first === start && next.last === end) return;
          // Commit new rows in the scroll turn itself, so a flick never outruns them.
          flushSync(() => setViewport((previous) => ({ ...previous, top })));
        }}
      >
        <span ref={sizer} className={styles.sizer} aria-hidden="true" />
        <ul
          className={styles.list}
          aria-label={label}
          style={{ height: total * rowHeight }}
          onKeyDown={onKeyDown}
        >
          {indices.map((index) => {
            const row = rows[index]!;
            return (
              <Line
                key={row.key}
                row={row}
                index={index}
                total={total}
                top={index * rowHeight}
                selected={index === kept}
                linkTo={linkTo}
                onSelect={setSelectedId}
                onLeave={leave}
                secondary={secondary}
                rowState={rowState}
                title={title}
                reason={reason}
                extra={extra}
              />
            );
          })}
        </ul>
      </div>
    </>
  );
}
