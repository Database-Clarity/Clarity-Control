import { useLayoutEffect, useRef, type RefObject } from 'react';
import { viewportWidth } from '../../ui/anchorPlacement';
import styles from './TooltipFinder.module.scss';

/** Estimate the name and context column widths at the Finder's type sizes. */
export function finderRowsWidth<T>(
  rows: readonly T[],
  nameLength: (row: T) => number,
  contextLength: (row: T) => number,
): number {
  let widest = 0;
  for (const row of rows)
    widest = Math.max(widest, nameLength(row) * 0.8125 + (contextLength(row) + 9) * 0.75);
  return widest * 0.55 + 8.5;
}

const measureAnchor = (combo: HTMLElement) => ({
  rem: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16,
  anchor: combo.getBoundingClientRect(),
  viewport: viewportWidth(),
});

/** Keep the Finder popup's border box in the usable viewport across scope and layout changes. */
export function useFinderPopupWidth(
  root: RefObject<HTMLDivElement>,
  open: boolean,
  scope: string,
  estimate: () => number,
) {
  const currentEstimate = useRef(estimate);
  currentEstimate.current = estimate;
  const widest = useRef(0);
  // Read before the popup is in the page: the same read after that lays the whole list out, and
  // the width set from it does so again. The observers below check it before the first picture.
  const beforeOpening = useRef<ReturnType<typeof measureAnchor>>();
  if (!open) beforeOpening.current = undefined;
  else if (!beforeOpening.current && root.current)
    beforeOpening.current = measureAnchor(root.current);
  const positionPopup = useRef<(() => void) | undefined>(undefined);
  // Seed the opening estimate before placement. Scope changes only need placement when it grows.
  useLayoutEffect(() => {
    if (!open) {
      widest.current = 0;
      return;
    }
    const needed = currentEstimate.current();
    if (needed <= widest.current) return;
    widest.current = needed;
    positionPopup.current?.();
  }, [open, scope]);

  useLayoutEffect(() => {
    if (!open) return;
    const combo = root.current;
    const popup = combo?.querySelector<HTMLElement>(`.${styles.popup}`);
    if (!combo || !popup) return;
    const html = document.documentElement;
    let movement: IntersectionObserver | undefined;
    let closed = false;
    const place = ({ rem, anchor, viewport } = measureAnchor(combo)) => {
      const edge = 0.5 * rem;
      const width = Math.min(
        Math.max(anchor.width, 30 * rem, widest.current * rem),
        viewport - 2 * edge,
      );
      const left = Math.max(edge, Math.min(anchor.left, viewport - edge - width));
      popup.style.width = `${width}px`;
      popup.style.left = `${left - anchor.left}px`;

      // A sibling can move the combo without resizing it. Rearm at its new horizontal bounds.
      movement?.disconnect();
      if (typeof IntersectionObserver !== 'undefined' && anchor.width > 0) {
        movement = new IntersectionObserver(
          ([entry]) => {
            if (!closed && entry && entry.boundingClientRect.left !== anchor.left) place();
          },
          {
            rootMargin: `0px ${Math.ceil(anchor.right) - viewport}px 0px ${-Math.floor(anchor.left)}px`,
            threshold: 1,
          },
        );
        movement.observe(combo);
      }
    };
    positionPopup.current = () => place();
    place(beforeOpening.current);
    const resize =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => place());
    resize?.observe(html);
    resize?.observe(combo);
    return () => {
      closed = true;
      positionPopup.current = undefined;
      movement?.disconnect();
      resize?.disconnect();
    };
  }, [root, open]);
}
