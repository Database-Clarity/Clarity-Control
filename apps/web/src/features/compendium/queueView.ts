import {
  kindLabels,
  showMatches,
  type QueueKind,
  type QueueRow,
  type ShowFilter,
} from './queueRows';

export interface CategoryInfo {
  id: string;
  label: string;
  order: number;
}

export type QueueItem =
  | {
      type: 'header';
      key: string;
      /** Category id, or a set-aside kind. */
      group: string;
      label: string;
      count: number;
      collapsed: boolean;
    }
  | {
      type: 'row';
      key: number;
      row: QueueRow;
      /** Listed only because it is open: the current filters would hide it. */
      pinned?: boolean;
    };

export interface QueueFilters {
  show: ShowFilter;
  query: string;
  /** Narrow to one category id. */
  group: string;
}

/** Kinds listed in a collapsed group of their own, after the open work. */
export const asideKinds: readonly QueueKind[] = ['no-match', 'not-needed'];

function matchesQuery(row: QueueRow, query: string): boolean {
  if (!query) return true;
  return `${row.name} ${row.hash}`.toLowerCase().includes(query);
}

function matchesFilters(row: QueueRow, filters: QueueFilters, query: string): boolean {
  return (
    showMatches(filters.show, row.kind) &&
    (!filters.group || row.category === filters.group) &&
    matchesQuery(row, query)
  );
}

/** Selection changes the list only when it pins a row that the main filters exclude. */
export function pinnedQueueHash(row: QueueRow | undefined, filters: QueueFilters) {
  if (
    row &&
    !asideKinds.includes(row.kind) &&
    !matchesFilters(row, filters, filters.query.trim().toLowerCase())
  )
    return row.hash;
}

/**
 * Rows passing the filters, in catalog order then name. `rows` is already sorted that way. The
 * `keep` entry (the open one) stays listed in its place when the filters would drop it, so a
 * decision or a link from the editor never leaves the list without its current row.
 */
export function filterRows(
  rows: readonly QueueRow[],
  filters: QueueFilters,
  keep?: number,
): QueueRow[] {
  const query = filters.query.trim().toLowerCase();
  return rows.filter(
    (row) =>
      !asideKinds.includes(row.kind) &&
      (matchesFilters(row, filters, query) || row.hash === keep),
  );
}

/** Rows set aside as `kind`, listed with the open and all views and on their own. */
export function asideRows(
  rows: readonly QueueRow[],
  kind: QueueKind,
  filters: QueueFilters,
): QueueRow[] {
  if (filters.show !== 'open' && filters.show !== 'all' && filters.show !== kind) return [];
  const query = filters.query.trim().toLowerCase();
  return rows.filter(
    (row) =>
      row.kind === kind &&
      (!filters.group || row.category === filters.group) &&
      matchesQuery(row, query),
  );
}

/** Catalog category order, then name, then hash. */
export function sortRows(rows: QueueRow[], categories: ReadonlyMap<string, CategoryInfo>) {
  const order = (id: string) => categories.get(id)?.order ?? 9999;
  return rows.sort(
    (a, b) =>
      order(a.category) - order(b.category) ||
      a.category.localeCompare(b.category) ||
      a.name.localeCompare(b.name) ||
      a.hash - b.hash,
  );
}

export function categoryLabel(categories: ReadonlyMap<string, CategoryInfo>, id: string) {
  return categories.get(id)?.label ?? `Other: ${id}`;
}

export interface BuildInput {
  rows: readonly QueueRow[];
  filters: QueueFilters;
  categories: ReadonlyMap<string, CategoryInfo>;
  /** Groups the user flipped from their default (open, except the set-aside ones, closed). */
  toggled: ReadonlySet<string>;
  /** The route's `hash`, pinned visible when the filters would hide it. */
  hash?: number;
}

export interface QueueModel {
  items: QueueItem[];
  /** Rows reachable by stepping (headers collapsed away), in list order. */
  steps: QueueRow[];
  /** Rows passing the filters, including those in collapsed groups. */
  visible: number;
}

/** The flat list model: group headers and rows, with collapsed groups folded away. */
export function buildQueue({ rows, filters, categories, toggled, hash }: BuildInput): QueueModel {
  const shown = filterRows(rows, filters, hash);
  const items: QueueItem[] = [];
  const steps: QueueRow[] = [];
  const query = filters.query.trim().toLowerCase();
  const hidden = (row: QueueRow) => row.hash === hash && !matchesFilters(row, filters, query);
  let index = 0;
  while (index < shown.length) {
    const category = shown[index].category;
    let end = index;
    while (end < shown.length && shown[end].category === category) end++;
    const isCollapsed = toggled.has(category);
    items.push({
      type: 'header',
      key: `group:${category}`,
      group: category,
      label: categoryLabel(categories, category),
      count: end - index,
      collapsed: isCollapsed,
    });
    if (!isCollapsed)
      for (let i = index; i < end; i++) {
        items.push({
          type: 'row',
          key: shown[i].hash,
          row: shown[i],
          ...(hidden(shown[i]) ? { pinned: true } : {}),
        });
        steps.push(shown[i]);
      }
    index = end;
  }
  let visible = shown.filter((row) => !hidden(row)).length;
  for (const kind of asideKinds) {
    const aside = asideRows(rows, kind, filters);
    if (!aside.length) continue;
    visible += aside.length;
    // Asked for on its own, a group starts open, however it was left beside the open work.
    const alone = filters.show === kind;
    const group = alone ? `only:${kind}` : kind;
    const isCollapsed = toggled.has(group) === alone;
    items.push({
      type: 'header',
      key: `group:${kind}`,
      group,
      label: kindLabels[kind],
      count: aside.length,
      collapsed: isCollapsed,
    });
    if (!isCollapsed)
      for (const row of aside) {
        items.push({ type: 'row', key: row.hash, row });
        steps.push(row);
      }
  }
  return {
    items,
    steps,
    visible,
  };
}

/** The row to move to after a decision, skipping rows that no longer need the user. */
export function nextOpenRow(steps: readonly QueueRow[], from: number): QueueRow | undefined {
  const index = steps.findIndex((row) => row.hash === from);
  const open: QueueKind[] = ['proposal', 'candidates', 'none', 'changed'];
  const after = steps.slice(index + 1).find((row) => open.includes(row.kind));
  if (after) return after;
  // Wrap to the first earlier open row so the last decision never strands the user.
  return steps.slice(0, Math.max(0, index)).find((row) => open.includes(row.kind));
}

export function kindText(kind: QueueKind) {
  return kindLabels[kind];
}
