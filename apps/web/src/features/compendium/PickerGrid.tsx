import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { flushSync } from 'react-dom';
import type { CompendiumPosition, CompendiumSheet } from '@clarity/core';
import { pickerGridHtml, pickerOccupancy } from './pickerGridMarkup';
import { columnLabel } from './sourceLocation';
import styles from './PickerGrid.module.scss';
import { pickerBands, type PickerBand } from './pickerBands';
import { useCompendiumSurface } from './sheetSurface';

/**
 * Time a fill task may spend on render and layout before it yields. A Compendium burst allows
 * 10 ms tasks at a 60 ms cadence; a step may overshoot by a band.
 */
const taskBudgetMs = 6;
/** Rows above a tall picked row that stay in view (2.5rem). */
const peekRem = 2.5;
/** The first paint: the target's band and at most this many bands above and below it. */
const firstAbove = 2;
const firstBelow = 3;
/** The window: this many rows each side of the target (17 rows), as the old picker. */
const windowRows = 8;

const tabBands = new WeakMap<CompendiumSheet, PickerBand[]>();
/** The whole tab as independent bands (no band boundary crosses a merged cell), per sheet. */
export function allBands(tab: CompendiumSheet) {
  let bands = tabBands.get(tab);
  if (!bands) {
    const { firstRow, lastRow } = pickerOccupancy(tab);
    tabBands.set(tab, (bands = pickerBands(tab, firstRow, lastRow)));
  }
  return bands;
}
export function bandOf(bands: PickerBand[], row: number) {
  let low = 0,
    high = bands.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (bands[middle].last < row) low = middle + 1;
    else high = middle;
  }
  return Math.max(0, low);
}

function Columns({ widths, gutter }: { widths: number[]; gutter: number }) {
  return (
    <colgroup>
      <col style={{ width: `${gutter}rem` }} />
      {widths.map((width, col) => (
        <col key={col} style={{ width: `${width}rem` }} />
      ))}
    </colgroup>
  );
}

const GridBand = memo(function GridBand({
  tab,
  band,
  columns,
  widths,
  gutter,
  width,
}: {
  tab: CompendiumSheet;
  band: PickerBand;
  columns: number;
  widths: number[];
  gutter: number;
  width: number;
}) {
  const markup = useMemo(
    () => ({ __html: pickerGridHtml(tab, band.first, band.last, columns) }),
    [tab, band, columns],
  );
  return (
    <div className={styles.band}>
      <table className={styles.sheet} style={{ width: `${width}rem` }}>
        <Columns widths={widths} gutter={gutter} />
        <tbody dangerouslySetInnerHTML={markup} />
      </table>
    </div>
  );
});

/** Where the sheet should bring into view: a row (and its cell), once per request object. */
export type PickerTarget = { row: number; col?: number };
export type PickerCellKey = 'pick' | 'description' | 'name' | 'link';

type Window = {
  request: PickerTarget;
  tab: CompendiumSheet;
  lo: number;
  hi: number;
  filled: boolean;
};

function updateMarks(
  previous: Map<Element, string> | undefined,
  next: Map<Element, string>,
  attribute: string,
  unmarked?: string,
) {
  for (const [element, value] of next)
    if (previous?.get(element) !== value) element.setAttribute(attribute, value);
  if (!previous) return;
  for (const element of previous.keys()) {
    if (next.has(element)) continue;
    if (unmarked === undefined) element.removeAttribute(attribute);
    else element.setAttribute(attribute, unmarked);
  }
}

/**
 * The picker's sheet: the whole tab, one scroller. It opens with the target row's band, fills
 * outward (below, then above) while hidden until the view is full, centres the target, then
 * reveals; bands beyond the view mount as an edge comes near. Each band is one immutable markup
 * insertion; selection, the name frame, order badges, and the cursor are attributes on the few
 * cells involved.
 */
export const PickerGrid = memo(function PickerGrid({
  tab,
  widths,
  gutter,
  wide,
  target,
  anchor,
  cells,
  cursor,
  label,
  whole = false,
  onCell,
  onCursor,
  onKey,
}: {
  tab: CompendiumSheet;
  /** Column widths in rem. */
  widths: number[];
  /** Row-number gutter width in rem. */
  gutter: number;
  /** Wider than the view: the row numbers stay visible while panning sideways. */
  wide: boolean;
  /** A new object re-centres the sheet on its row. */
  target: PickerTarget;
  anchor?: CompendiumPosition;
  cells: CompendiumPosition[];
  cursor?: CompendiumPosition;
  label: string;
  /** Whole tab: every row of the tab instead of the 17-row window (opt-in, per open). */
  whole?: boolean;
  onCell(position: CompendiumPosition, kind: PickerCellKey): void;
  onCursor(position: CompendiumPosition, target?: boolean): void;
  onKey(kind: PickerCellKey | 'toggle'): void;
}) {
  const [surface] = useCompendiumSurface();
  const viewport = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const letters = useRef<HTMLDivElement>(null);
  const bands = allBands(tab);
  const columns = widths.length;
  const width = gutter + widths.reduce((sum, value) => sum + value, 0);
  const targetBand = bandOf(bands, target.row);
  // The opening commit mounts no band: it comes with the route into the Compendium tab, whose
  // layout the stage's showModal forces in the same task. The fill mounts the target's band next.
  const [state, setState] = useState<Window>(() => ({
    request: target,
    tab,
    lo: targetBand,
    hi: targetBand - 1,
    filled: false,
  }));
  // The 17-row window around a row, as bands (a band crossing its edge for a merged cell stays
  // whole). It keeps its length at the tab's ends (nothing picked opens on the first row).
  const windowOf = (row: number) => {
    if (whole) return { first: 0, last: bands.length - 1 };
    const start = Math.max(
      bands[0]?.first ?? 1,
      Math.min(row - windowRows, (bands.at(-1)?.last ?? 1) - 2 * windowRows),
    );
    return { first: bandOf(bands, start), last: bandOf(bands, start + 2 * windowRows) };
  };
  let current = state;
  if (state.request !== target || state.tab !== tab) {
    // A target already on screen scrolls there, keeping only the rows of its own window; any
    // other mounts a fresh window around it.
    const mounted =
      state.tab === tab && state.filled && targetBand >= state.lo && targetBand <= state.hi;
    const next = windowOf(target.row);
    current = mounted
      ? {
          ...state,
          request: target,
          lo: Math.max(state.lo, next.first),
          hi: Math.min(state.hi, next.last),
        }
      : { request: target, tab, lo: targetBand, hi: targetBand, filled: false };
    setState(current);
  }
  const { lo, hi, filled } = current;
  const { first: firstBand, last: lastBand } = windowOf(current.request.row);
  const windowBands = useRef({ first: firstBand, last: lastBand });
  windowBands.current = { first: firstBand, last: lastBand };
  const [complete, setComplete] = useState(false);
  const extending = useRef<() => void>();

  // Geometry, in scroller pixels: where an element sits in the scrolled content.
  const top = (element: Element) =>
    element.getBoundingClientRect().top -
    viewport.current!.getBoundingClientRect().top +
    viewport.current!.scrollTop;
  const view = () => viewport.current!.clientHeight - (letters.current?.offsetHeight ?? 0);
  const targetElement = (request: PickerTarget) =>
    (request.col !== undefined &&
      body.current?.querySelector(`td[data-cell="${request.row}:${request.col}"]`)) ||
    body.current?.querySelector(`tr[data-row="${request.row}"]`) ||
    body.current?.firstElementChild;
  const rootRem = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  /** How far above the target's top the view starts: centred, or a peek for a tall target. */
  const above = (height: number, room: number, rem: number) =>
    height > room - peekRem * rem ? peekRem * rem : (room - height) / 2;
  // A request that comes while the sheet is hidden (a retained stage, closed) is centred when
  // the sheet has a size again: there is no geometry to centre with before that.
  const hiddenCentre = useRef(false);
  const centre = (request: PickerTarget) => {
    const scroller = viewport.current!;
    const element = targetElement(request);
    if (!element) return;
    hiddenCentre.current = !scroller.clientHeight;
    if (hiddenCentre.current) return;
    const rem = rootRem();
    const height = element.getBoundingClientRect().height;
    const lettersHeight = letters.current?.offsetHeight ?? 0;
    const room = view();
    const offset = above(height, room, rem);
    scroller.scrollTop = Math.max(0, top(element) - lettersHeight - offset);
    if (wide && request.col !== undefined)
      scroller.scrollLeft =
        widths.slice(0, request.col).reduce((sum, value) => sum + value, 0) * rem;
  };

  // Space above the first mounted row that keeps the target centred while the rows above it
  // still mount (px; written to the body directly, outside React's style). In Whole tab it, and
  // the space below the last mounted row, stand in for the rows that are not mounted.
  const pad = useRef(0);
  const setPad = (value: number) => {
    pad.current = value;
    body.current!.style.paddingTop = value ? `${value}px` : '';
  };
  const padBelow = useRef(0);
  const setPadBelow = (value: number) => {
    padBelow.current = value;
    body.current!.style.paddingBottom = value ? `${value}px` : '';
  };
  // Whether the spacers hold Whole tab's unmounted rows (rather than the 17-row centring space).
  const virtual = useRef(false);
  // Whole tab: each band's height once it has been laid out, per tab and column widths; a band
  // never laid out counts as its rows times the average row so far.
  const heights = useRef<{ key: unknown; widths: number[]; px: Map<number, number> }>();
  if (heights.current?.key !== tab || heights.current.widths !== widths)
    heights.current = { key: tab, widths, px: new Map() };
  // Read through the ref: the edge effect outlives a change of column widths.
  const estimate = (index: number) => {
    const known = heights.current!.px.get(index);
    if (known !== undefined) return known;
    let px = 0,
      rows = 0;
    for (const [at, height] of heights.current!.px) {
      px += height;
      rows += bands[at].last - bands[at].first + 1;
    }
    return (bands[index].last - bands[index].first + 1) * (rows ? px / rows : 40);
  };
  const sumOf = (from: number, to: number) => {
    let total = 0;
    for (let index = from; index <= to; index++) total += estimate(index);
    return total;
  };
  /** Records the mounted bands' heights (after a layout the caller already caused). */
  const recordHeights = (from: number) => {
    const children = body.current!.children;
    for (let index = 0; index < children.length; index++)
      heights.current!.px.set(from + index, (children[index] as HTMLElement).offsetHeight);
  };
  /** Whole tab: the row at y px below the body's top, from the band heights (for a spacer). */
  const rowAt = (y: number) => {
    let at = 0,
      above = 0;
    while (at < bands.length - 1 && above + estimate(at) <= y) above += estimate(at++);
    const { first, last } = bands[at];
    const share = Math.max(0, y - above) / (estimate(at) || 1);
    return Math.min(last, first + Math.floor(share * (last - first + 1)));
  };
  /** Whole tab: the spacers for the bands outside lo..hi. */
  const setVirtualPads = (from: number, to: number) => {
    virtual.current = true;
    setPad(sumOf(0, from - 1));
    setPadBelow(sumOf(to + 1, bands.length - 1));
  };

  // Opening fill, hidden: the target's band and a few around it (about six rows, as the old
  // picker's first paint), then reveal centred in one task. The rest of the view and half a view
  // beyond it mount after that paint, in the edge effect below.
  useLayoutEffect(() => {
    if (filled) return;
    setComplete(false);
    setPad(0);
    setPadBelow(0);
    virtual.current = false;
    let cancelled = false;
    let mountedLo = lo,
      mountedHi = hi;
    const request = current.request;
    const channel = new MessageChannel();
    const run = () => {
      if (cancelled || !viewport.current || !body.current) return;
      const start = performance.now();
      const rem = rootRem();
      for (;;) {
        const element = targetElement(request);
        const room = view();
        const at = element ? top(element) - top(body.current) : 0;
        const offset = element ? above(element.getBoundingClientRect().height, room, rem) : 0;
        const below = body.current.offsetHeight - at;
        const needBelow =
          mountedHi < targetBand ||
          (mountedHi < lastBand && below < room - offset && mountedHi - targetBand < firstBelow);
        const needAbove =
          mountedLo > firstBand && at < offset && targetBand - mountedLo < firstAbove;
        if (!needBelow && !needAbove) {
          flushSync(() =>
            setState((old) => (old.request === request ? { ...old, filled: true } : old)),
          );
          if (whole) {
            recordHeights(mountedLo);
            setVirtualPads(mountedLo, mountedHi);
          } else if (mountedLo > firstBand) setPad(Math.max(0, offset - at));
          centred.current = request;
          centre(request);
          extending.current?.();
          return;
        }
        if (needBelow) mountedHi++;
        else mountedLo--;
        flushSync(() =>
          setState((old) =>
            old.request === request ? { ...old, lo: mountedLo, hi: mountedHi } : old,
          ),
        );
        if (performance.now() - start >= taskBudgetMs) break;
      }
      channel.port2.postMessage(null);
    };
    channel.port1.onmessage = run;
    channel.port2.postMessage(null);
    return () => {
      cancelled = true;
      channel.port1.close();
      channel.port2.close();
    };
    // One fill per request; its own steps advance lo/hi.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current.request, tab, filled]);

  // A target already mounted: scroll to it in the commit that asked.
  const centred = useRef(current.request);
  const shown = useRef<() => void>();
  shown.current = () => {
    if (!hiddenCentre.current || !viewport.current?.clientHeight) return;
    centre(centred.current);
    extending.current?.();
  };
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => shown.current?.());
    observer.observe(viewport.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!filled || centred.current === current.request) return;
    centred.current = current.request;
    // Rows above the new window were unmounted: no spacer stands in for unmounted rows any more.
    if (lo <= firstBand || (!whole && virtual.current)) setPad(0);
    if (!whole && virtual.current) {
      setPadBelow(0);
      virtual.current = false;
    }
    centre(current.request);
    extending.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current.request, filled]);

  // After the reveal: keep half a view of rows mounted beyond each edge of what is shown, in
  // budgeted timer tasks, so scrolling never meets the end of what is mounted. Rows added
  // above keep what is on screen still: scrollTop moves by their height in the same task.
  const position = useRef({ lo, hi });
  position.current = { lo, hi };
  useEffect(() => {
    if (!filled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const step = () => {
      timer = undefined;
      const scroller = viewport.current;
      if (cancelled || !scroller || !body.current) return;
      const start = performance.now();
      for (;;) {
        const { lo: from, hi: to } = position.current;
        const room = view();
        // Measured from the first mounted row (below the spacer, while there is one).
        const bodyTop = top(body.current) + pad.current;
        const scrolled = scroller.scrollTop - bodyTop;
        const below = body.current.offsetHeight - pad.current - scrolled - room;
        const nearBelow = to < windowBands.current.last && below < room / 2;
        const nearAbove = from > windowBands.current.first && scrolled < room / 2;
        // Whole tab: once the rows near the view are in, the rest of the tab follows in the
        // same budgeted tasks (below first), so the scrollbar ends at the tab's real end.
        const restBelow = whole && to < windowBands.current.last;
        const restAbove = whole && from > windowBands.current.first;
        const needBelow = nearBelow || (!nearAbove && restBelow);
        const needAbove = nearAbove || (!needBelow && restAbove);
        if (!nearBelow && !nearAbove) setComplete(true);
        if (!needBelow && !needAbove) return;
        if (nearBelow || nearAbove) setComplete(false);
        if (needBelow)
          flushSync(() => setState((old) => (old.filled ? { ...old, hi: to + 1 } : old)));
        else {
          // Rows mounted above take the spacer's place first; only the rest moves the content,
          // and scrollTop follows it in the same task, so what is on screen stays still.
          const before = body.current.offsetHeight;
          const spacer = pad.current;
          flushSync(() => setState((old) => (old.filled ? { ...old, lo: from - 1 } : old)));
          const added = body.current.offsetHeight - before;
          const left = from - 1 > windowBands.current.first ? Math.max(0, spacer - added) : 0;
          setPad(left);
          scroller.scrollTop += added - (spacer - left);
        }
        if (performance.now() - start >= taskBudgetMs) break;
      }
      timer = setTimeout(step, 0);
    };
    // Whole tab: mount the bands within half a view of what is shown, drop the ones more than a
    // view away, and restart at the estimated band when a scrollbar jump lands in a spacer.
    const stepWhole = () => {
      timer = undefined;
      const scroller = viewport.current;
      if (cancelled || !scroller || !body.current) return;
      const start = performance.now();
      const last = bands.length - 1;
      for (;;) {
        const { lo: from, hi: to } = position.current;
        const room = view();
        const bodyTop = top(body.current);
        const rowsHeight = body.current.offsetHeight - pad.current - padBelow.current;
        // The view's top, measured from the first mounted row.
        const scrolled = scroller.scrollTop - bodyTop - pad.current;
        if (scrolled > rowsHeight + room || scrolled < -2 * room) {
          const y = scroller.scrollTop - bodyTop;
          let at = 0,
            above = 0;
          while (at < last && above + estimate(at) <= y) above += estimate(at++);
          if (at < from || at > to) {
            flushSync(() => setState((old) => (old.filled ? { ...old, lo: at, hi: at } : old)));
            recordHeights(at);
            setVirtualPads(at, at);
            if (performance.now() - start >= taskBudgetMs) break;
            continue;
          }
        }
        const below = rowsHeight - scrolled - room;
        const needBelow = to < last && below < room / 2;
        const needAbove = from > 0 && scrolled < room / 2;
        const dropAbove = from < to && scrolled - estimate(from) > room;
        const dropBelow = from < to && below - estimate(to) > room;
        setComplete(!needBelow && !needAbove);
        if (!needBelow && !needAbove && !dropAbove && !dropBelow) return;
        const next = needBelow
          ? { lo: from, hi: to + 1 }
          : needAbove
            ? { lo: from - 1, hi: to }
            : dropAbove
              ? { lo: from + 1, hi: to }
              : { lo: from, hi: to - 1 };
        const contentBefore = body.current.offsetHeight - padBelow.current;
        const scrollBefore = scroller.scrollTop;
        flushSync(() => setState((old) => (old.filled ? { ...old, ...next } : old)));
        recordHeights(next.lo);
        setVirtualPads(next.lo, next.hi);
        // Only a change above the view moves what is on screen: follow it with scrollTop, from
        // the value before the change (at the tab's end a shrinking spacer clamps scrollTop
        // already, and adding to the clamped value would move the view twice).
        if (next.lo !== from)
          scroller.scrollTop =
            scrollBefore + body.current.offsetHeight - padBelow.current - contentBefore;
        if (performance.now() - start >= taskBudgetMs) break;
      }
      timer = setTimeout(stepWhole, 0);
    };
    const run = whole ? stepWhole : step;
    if (whole && !virtual.current) {
      // Switching on: the spacers take the place of every row outside the window at once, and
      // the view stays where it was.
      recordHeights(position.current.lo);
      const above = pad.current;
      setVirtualPads(position.current.lo, position.current.hi);
      viewport.current!.scrollTop += pad.current - above;
    }
    const schedule = () => {
      if (timer === undefined && !cancelled) timer = setTimeout(run, 0);
    };
    extending.current = schedule;
    schedule();
    const scroller = viewport.current!;
    scroller.addEventListener('scroll', schedule, { passive: true });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      scroller.removeEventListener('scroll', schedule);
      if (extending.current === schedule) extending.current = undefined;
    };
    // The helpers read refs; a new tab or mode restarts the effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filled, bands, whole]);

  // Newly mounted bands need their marks. Keep the existing marks in place so filling
  // another band does not invalidate the style and layout of an already mounted one.
  const previous = useRef<{
    anchors: Map<Element, string>;
    pressed: Map<Element, string>;
    order: Map<Element, string>;
    cursors: Map<Element, string>;
  }>();
  useLayoutEffect(() => {
    const root = body.current!;
    const anchors = new Map<Element, string>();
    const pressed = new Map<Element, string>();
    const order = new Map<Element, string>();
    const cursors = new Map<Element, string>();
    const occupancy = pickerOccupancy(tab);
    const cellAt = (position: CompendiumPosition) => occupancy.at(position.row, position.col);
    const named = anchor && cellAt(anchor);
    if (named) {
      for (const piece of root.querySelectorAll(`[data-cell="${named.row}:${named.col}"]`))
        anchors.set(piece, 'true');
      for (const header of root.querySelectorAll(`tr[data-row="${named.row}"] > th`))
        anchors.set(header, 'true');
    }
    cells.forEach((position, index) => {
      const entry = cellAt(position);
      if (!entry) return;
      for (const button of root.querySelectorAll(
        `button[data-row="${entry.row}"][data-col="${entry.col}"]`,
      )) {
        pressed.set(button, 'true');
        if (cells.length > 1 && button.getAttribute('data-separator-label') !== 'false')
          order.set(button, String(index + 1));
      }
    });
    const pointed = cursor && cellAt(cursor);
    if (pointed)
      for (const piece of root.querySelectorAll(`[data-cell="${pointed.row}:${pointed.col}"]`))
        cursors.set(piece, 'true');
    updateMarks(previous.current?.anchors, anchors, 'data-anchor');
    updateMarks(previous.current?.pressed, pressed, 'aria-pressed', 'false');
    updateMarks(previous.current?.order, order, 'data-order');
    updateMarks(previous.current?.cursors, cursors, 'data-cursor');
    previous.current = { anchors, pressed, order, cursors };
  }, [tab, anchor, cells, cursor, columns, lo, hi]);

  // Keyboard: the sheet is one tab stop; the cursor moves over cells (a merged cell is one stop).
  const occupancy = pickerOccupancy(tab);
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const scroller = viewport.current!;
    const from = (cursor && occupancy.at(cursor.row, cursor.col)) ?? undefined;
    const go = (row: number, col: number) => {
      const entry = occupancy.at(row, col);
      if (!entry) return false;
      const position = { row: entry.row, col: entry.col };
      const band = bandOf(bands, entry.row);
      onCursor(position, band < lo || band > hi);
      if (band >= lo && band <= hi)
        queueMicrotask(() =>
          scroller
            .querySelector(`td[data-cell="${entry.row}:${entry.col}"]`)
            ?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
        );
      return true;
    };
    const firstIn = (row: number, order: 'first' | 'last') => {
      for (let i = 0; i < columns; i++) {
        const col = order === 'first' ? i : columns - 1 - i;
        if (occupancy.at(row, col)) return col;
      }
      return undefined;
    };
    const rowFrom = (start: number, step: number, col: number) => {
      for (let row = start; row >= occupancy.firstRow && row <= occupancy.lastRow; row += step)
        if (occupancy.at(row, col)) return row;
      return undefined;
    };
    const colFrom = (row: number, start: number, step: number) => {
      for (let col = start; col >= 0 && col < columns; col += step)
        if (occupancy.at(row, col)) return col;
      return undefined;
    };
    const key = event.key;
    if (!from && /^(Arrow|Home|End|Page)/.test(key)) {
      // No cursor yet: the first cell of the row the sheet opened on.
      const row = rowFrom(target.row, 1, firstIn(target.row, 'first') ?? 0) ?? target.row;
      const col = firstIn(row, 'first');
      if (col !== undefined) go(row, col);
      event.preventDefault();
      return;
    }
    if (from) {
      const rows = from.rowSpan ?? 1,
        cols = from.colSpan ?? 1;
      let handled = true;
      if (key === 'ArrowRight') {
        const col = colFrom(cursor!.row, from.col + cols, 1);
        if (col !== undefined) go(cursor!.row, col);
      } else if (key === 'ArrowLeft') {
        const col = colFrom(cursor!.row, from.col - 1, -1);
        if (col !== undefined) go(cursor!.row, col);
      } else if (key === 'ArrowDown') {
        const row = rowFrom(from.row + rows, 1, cursor!.col);
        if (row !== undefined) go(row, cursor!.col);
      } else if (key === 'ArrowUp') {
        const row = rowFrom(from.row - 1, -1, cursor!.col);
        if (row !== undefined) go(row, cursor!.col);
      } else if ((key === 'Home' || key === 'End') && !event.ctrlKey) {
        const col = firstIn(cursor!.row, key === 'Home' ? 'first' : 'last');
        if (col !== undefined) go(cursor!.row, col);
      } else if (key === 'Home' || key === 'End') {
        const row = key === 'Home' ? occupancy.firstRow : occupancy.lastRow;
        const col = firstIn(row, 'first');
        if (col !== undefined) go(row, col);
      } else if (key === 'PageDown' || key === 'PageUp') {
        const room = view();
        scroller.scrollTop += key === 'PageDown' ? room : -room;
        // The cursor follows to the row now at the top of the view, in its column.
        const box = scroller.getBoundingClientRect();
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        const lettersHeight = letters.current?.offsetHeight ?? 0;
        const hit = document
          .elementFromPoint(box.left + (gutter * rem) / 2, box.top + lettersHeight + 4)
          ?.closest('tr[data-row]');
        // Whole tab: a spacer there (rows not mounted yet) gives the row from the band heights;
        // the cursor's move mounts it.
        const row = hit
          ? Number(hit.getAttribute('data-row'))
          : whole
            ? rowAt(scroller.scrollTop + lettersHeight + 4 - top(body.current!))
            : undefined;
        if (row !== undefined) {
          const found = rowFrom(row, 1, cursor!.col);
          if (found !== undefined) go(found, cursor!.col);
          else {
            for (let next = row; next <= occupancy.lastRow; next++) {
              const col = firstIn(next, 'first');
              if (col !== undefined && go(next, col)) break;
            }
          }
        }
      } else handled = false;
      if (handled) {
        event.preventDefault();
        return;
      }
    }
    if (key === ' ') {
      event.preventDefault();
      onKey(event.shiftKey ? 'description' : 'toggle');
    } else if ((key === 'n' || key === 'N') && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      onKey('name');
    } else if (key === 'Enter') {
      event.preventDefault();
      onKey('link');
    }
  };

  const cellOf = (element: EventTarget) => {
    const target = element as HTMLElement;
    // The whole cell is the target, not only its text: the button is as tall as its text.
    const button =
      target.closest<HTMLButtonElement>('button[data-row]') ??
      target.closest('td[data-cell]')?.querySelector<HTMLButtonElement>('button[data-row]');
    return button && body.current?.contains(button)
      ? { row: Number(button.dataset.row), col: Number(button.dataset.col), button }
      : undefined;
  };
  const lettersRow = useMemo(
    () => (
      <table className={styles.sheet} style={{ width: `${width}rem` }}>
        <Columns widths={widths} gutter={gutter} />
        <thead>
          <tr>
            <th aria-hidden="true" />
            {widths.map((_, col) => (
              <th key={col} scope="col">
                {columnLabel(col)}
              </th>
            ))}
          </tr>
        </thead>
      </table>
    ),
    [widths, gutter, width],
  );
  return (
    <div
      ref={viewport}
      className={styles.scroller}
      role="region"
      aria-label={label}
      tabIndex={0}
      data-picker-sheet=""
      data-wide={wide || undefined}
      data-surface={surface}
      data-grid-complete={filled && complete}
      data-grid-bands={hi - lo + 1}
      data-grid-filling={!filled}
      aria-busy={!filled}
      onKeyDown={move}
      onFocus={(event) => {
        // Focus always shows a cursor: the first cell of the row the sheet opened on.
        if (cursor || event.target !== event.currentTarget) return;
        for (let row = target.row; row <= occupancy.lastRow; row++)
          for (let col = 0; col < columns; col++) {
            const entry = occupancy.at(row, col);
            if (entry) return onCursor({ row: entry.row, col: entry.col });
          }
      }}
      onMouseDown={(event) => {
        // Cells never take focus: the sheet keeps it, so its keys and Enter keep working.
        if (cellOf(event.target)) {
          event.preventDefault();
          viewport.current?.focus({ preventScroll: true });
        }
      }}
      onClick={(event) => {
        const cell = cellOf(event.target);
        if (!cell) return;
        const kind: PickerCellKey = event.altKey
          ? 'name'
          : event.shiftKey
            ? 'description'
            : cell.button.dataset.name === 'true'
              ? 'pick'
              : 'description';
        onCell({ row: cell.row, col: cell.col }, kind);
      }}
    >
      <div ref={letters} className={styles.letters} style={{ width: `${width}rem` }}>
        {lettersRow}
      </div>
      <div
        ref={body}
        className={styles.body}
        aria-hidden={filled ? undefined : true}
        style={{ width: `${width}rem` }}
      >
        {bands.slice(lo, hi + 1).map((band) => (
          <GridBand
            key={band.first}
            tab={tab}
            band={band}
            columns={columns}
            widths={widths}
            gutter={gutter}
            width={width}
          />
        ))}
      </div>
    </div>
  );
});
