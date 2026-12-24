export const retainedFinderRows = 96;

export function finderActiveIndex(
  key: string,
  active: number,
  total: number,
  page: number,
  editingText: boolean,
): number | undefined {
  switch (key) {
    case 'ArrowDown':
      return total ? (active + 1) % total : 0;
    case 'ArrowUp':
      return total ? (active - 1 + total) % total : 0;
    case 'PageDown':
      return Math.max(0, Math.min(total - 1, active + page));
    case 'PageUp':
      return Math.max(0, Math.min(total - 1, active - page));
    case 'Home':
      return editingText ? undefined : 0;
    case 'End':
      return editingText ? undefined : Math.max(0, total - 1);
  }
}

/**
 * Half a viewport either side of the visible rows, or eight rows for short lists. It moves four
 * rows at a time: one redraw instead of four, and at most two rows less on one side.
 */
export function finderWindow(total: number, rowHeight: number, height: number, top: number) {
  const overscan = Math.max(8, Math.ceil(height / rowHeight / 2));
  const size = Math.min(total, Math.ceil(height / rowHeight) + 2 * overscan);
  const near = Math.round(top / rowHeight / 4) * 4;
  const start = Math.max(0, Math.min(total - size, near - overscan));
  return { start, end: start + size };
}
