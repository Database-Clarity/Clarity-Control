import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEventHandler,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import styles from './VirtualList.module.scss';

/** Rows kept beyond each edge while nobody scrolls: opening a list mounts no more than it shows. */
const restSpare = 1;
/** The window then moves this many rows at a time, not with each row that passes the edge. */
const step = 4;

/** First index whose bottom edge is below `top` (offsets[i] is the top of item i; last entry is the total). */
function indexAt(offsets: Float64Array, top: number): number {
  let low = 0;
  let high = offsets.length - 2;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (offsets[mid + 1] <= top) low = mid + 1;
    else high = mid;
  }
  return Math.max(0, low);
}

/**
 * The mounted rows at a scroll position. With the hand over the list (`near`), half a view of rows
 * stays ready beyond each edge, because the browser can move the list before the page hears of it.
 */
export function mountedRows(offsets: Float64Array, top: number, height: number, near: boolean) {
  const count = offsets.length - 1;
  const from = indexAt(offsets, top);
  let to = from;
  while (to < count && offsets[to] < top + height) to++;
  if (!near) return { first: Math.max(0, from - restSpare), last: Math.min(count, to + restSpare) };
  const spare = Math.max(8, Math.ceil((to - from) / 2));
  return {
    first: Math.max(0, Math.floor((from - spare) / step) * step),
    last: Math.min(count, Math.ceil((to + spare) / step) * step),
  };
}

interface ItemProps<T> {
  item: T;
  index: number;
  top: number;
  height: number;
  renderItem(item: T, index: number): ReactNode;
}
/** One row at its fixed place in the list: scrolling mounts and drops rows, and redraws none. */
const Item = memo(function Item<T>({ item, index, top, height, renderItem }: ItemProps<T>) {
  return (
    <div className={styles.item} style={{ top, height }}>
      {renderItem(item, index)}
    </div>
  );
}) as <T>(props: ItemProps<T>) => JSX.Element;

export interface VirtualListProps<T> {
  items: readonly T[];
  /** Item height in rem, so the list follows the interface scale. */
  heightRem(item: T): number;
  itemKey(item: T): string | number;
  renderItem(item: T, index: number): ReactNode;
  /** Index to keep visible; scrolls only when it is outside the viewport. */
  reveal?: number;
  /** The item that stays pinned at the top while its group is in view (a group header). */
  stickyFor?(item: T, index: number): ReactNode;
  /** Index of the header whose group contains `index`, or -1. */
  groupStart?(index: number): number;
  role?: string;
  label: string;
  activeDescendant?: string;
  className?: string;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  busy?: boolean;
}

/**
 * Fixed-height-per-kind virtual list: a flat item model (rows and group headers), a bounded DOM
 * window, and spare rows beyond the edges so native scrolling does not outrun the rendered rows.
 */
export function VirtualList<T>({
  items,
  heightRem,
  itemKey,
  renderItem,
  reveal,
  stickyFor,
  groupStart,
  role = 'list',
  label,
  activeDescendant,
  className,
  onKeyDown,
  busy,
}: VirtualListProps<T>) {
  const host = useRef<HTMLDivElement>(null);
  const sizer = useRef<HTMLSpanElement>(null);
  const [unit, setUnit] = useState(16);
  const [viewport, setViewport] = useState({ top: 0, height: 640 });
  const [near, setNear] = useState(false);
  const latest = useRef({ unit, viewport });
  latest.current = { unit, viewport };
  // The native scroll position, which can be ahead of the committed window.
  const scrollTop = useRef(0);
  const offsets = useMemo(() => {
    const result = new Float64Array(items.length + 1);
    for (let i = 0; i < items.length; i++) result[i + 1] = result[i] + heightRem(items[i]) * unit;
    return result;
  }, [items, heightRem, unit]);
  const total = offsets[items.length];
  const totalRef = useRef(total);
  totalRef.current = total;

  useLayoutEffect(() => {
    const element = host.current!;
    const rem = sizer.current!;
    const measure = () => {
      const nextUnit = rem.getBoundingClientRect().height || 16;
      const height = element.clientHeight || latest.current.viewport.height;
      if (nextUnit !== latest.current.unit || height !== latest.current.viewport.height)
        flushSync(() => {
          setUnit(nextUnit);
          setViewport((previous) =>
            previous.height === height ? previous : { ...previous, height },
          );
        });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(rem);
    return () => observer.disconnect();
  }, []);

  const moveTo = useCallback((top: number) => {
    const element = host.current!;
    scrollTop.current = top;
    // Always drawn: scrolling over ready rows leaves `viewport.top` behind, so equal proves nothing.
    flushSync(() => setViewport((previous) => ({ ...previous, top })));
    element.scrollTop = top;
  }, []);

  // A shorter list (a filter, a collapsed group) can leave the scroll position past its end. The
  // browser clamps the native scroll without telling a window that is already at the old end.
  useLayoutEffect(() => {
    const max = Math.max(0, total - latest.current.viewport.height);
    if (scrollTop.current <= max && latest.current.viewport.top <= max) return;
    scrollTop.current = max;
    host.current!.scrollTop = max;
    setViewport((previous) => ({ ...previous, top: max }));
  }, [total]);

  const sticky = Boolean(stickyFor);
  // Keep the revealed item in view: render the destination first, then move the native scroll.
  useLayoutEffect(() => {
    if (reveal === undefined || reveal < 0 || reveal >= items.length) return;
    const view = { ...latest.current.viewport, top: scrollTop.current };
    const top = offsets[reveal];
    const bottom = offsets[reveal + 1];
    const header = groupStart?.(reveal) ?? -1;
    // A pinned group header covers the top of the view: a row is only in view below it.
    const pin =
      sticky && header >= 0 && header !== reveal ? offsets[header + 1] - offsets[header] : 0;
    if (top >= view.top + pin && bottom <= view.top + view.height) return;
    // Show the group's header with the row when it fits, so the position reads in context.
    const context =
      header >= 0 && bottom - offsets[header] <= view.height ? offsets[header] : top - pin;
    const destination =
      top < view.top + pin
        ? context
        : Math.max(0, Math.min(totalRef.current - view.height, bottom - view.height));
    moveTo(Math.max(0, Math.min(Math.max(0, totalRef.current - view.height), destination)));
  }, [reveal, offsets, items.length, groupStart, moveTo, sticky]);

  // The position itself, not the one of the last render: scrolling renders only for new rows.
  const { first, last } = mountedRows(offsets, scrollTop.current, viewport.height, near);
  const indices: number[] = [];
  for (let i = first; i < last; i++) indices.push(i);
  const pinnedAt = (top: number) =>
    stickyFor && groupStart ? groupStart(indexAt(offsets, top)) : -1;
  const stickyIndex = pinnedAt(scrollTop.current);

  return (
    <div
      ref={host}
      className={`${styles.viewport} ${className ?? ''}`}
      role={role}
      aria-label={label}
      aria-activedescendant={activeDescendant}
      aria-busy={busy || undefined}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onScroll={(event) => {
        const top = event.currentTarget.scrollTop;
        if (top === scrollTop.current) return;
        scrollTop.current = top;
        const next = mountedRows(offsets, top, viewport.height, true);
        if (next.first === first && next.last === last && pinnedAt(top) === stickyIndex) return;
        flushSync(() => {
          setNear(true);
          setViewport((view) => ({ ...view, top }));
        });
      }}
      // A wheel or a finger reaches the list only through this: its rows are ready by then.
      onPointerEnter={() => setNear(true)}
    >
      <span ref={sizer} className={styles.sizer} aria-hidden="true" />
      {stickyFor && stickyIndex >= 0 && stickyIndex < items.length && (
        <div className={styles.sticky}>
          <div style={{ height: heightRem(items[stickyIndex]) * unit }}>
            {stickyFor(items[stickyIndex], stickyIndex)}
          </div>
        </div>
      )}
      <div className={styles.track} style={{ height: total }} aria-hidden="true" />
      <div className={styles.window} style={{ height: total }}>
        {indices.map((index) => (
          <Item
            key={itemKey(items[index])}
            item={items[index]}
            index={index}
            top={offsets[index]}
            height={offsets[index + 1] - offsets[index]}
            renderItem={renderItem}
          />
        ))}
      </div>
    </div>
  );
}
