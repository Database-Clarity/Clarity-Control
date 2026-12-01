import type { EditorData } from '../../../stores/data';
import { languageLabel } from '../../../languageLabels';
import type { Lang } from '@clarity/core';
import { archivedItemFor, archiveCategoryLabel } from '../../archive/archive';
import { classifiedCategory, editorName } from '../../navigation/catalog';
import { categoryLabels } from '../pane/categories';
import type { ListRow } from './listApi';
import type { Order, QueueView } from './laneStore';

/** One row of the list: a tooltip and language, with what its lane holds. */
export interface QueueRow {
  key: string;
  hash: number;
  lang: string;
  name: string;
  category: string;
  /** The editor's category order, for By category. */
  categoryOrder: number;
  /** Reports in this lane. */
  reports: number;
  /** The oldest report in this lane (seconds). */
  oldest: number;
  /** The most trusted reporter among them. */
  trust: 'role' | 'account' | 'anonymous';
  /** The kind most of them have; null when the Worker does not say. */
  kind: string | null;
  kinds: Readonly<Record<string, number>> | null;
  /** Any screenshot or link; null when the Worker does not say. */
  proof: boolean | null;
  /** Lower-cased name, category, hash, and language, for Find. */
  search: string;
}

export const kindLabel = (kind: string) => categoryLabels[kind] ?? kind;

/** Build each row once per data change: names and categories resolved, one search string. */
export function buildRows(
  rows: readonly ListRow[],
  data: EditorData | null,
  languages: readonly string[] | null,
): QueueRow[] {
  const order = new Map(data?.categories.map((category, i) => [category.id, i]) ?? []);
  const out: QueueRow[] = [];
  for (const row of rows) {
    if (languages && !languages.includes(row.lang)) continue;
    const item = data ? archivedItemFor(row.owner_hash, data) : undefined;
    const listed = item && data ? classifiedCategory(item, data) : undefined;
    const categoryId = listed?.id ?? item?.categoryId;
    const category =
      listed?.label ?? (categoryId && data ? archiveCategoryLabel(categoryId, data) : '');
    const name = item ? editorName(item) : `Tooltip ${row.owner_hash}`;
    const language = languageLabel(row.lang as Lang);
    out.push({
      key: `${row.owner_hash}:${row.lang}`,
      hash: row.owner_hash,
      lang: row.lang,
      name,
      category,
      categoryOrder: categoryId ? (order.get(categoryId) ?? order.size) : order.size + 1,
      reports: row.reports,
      oldest: row.created_at,
      trust: row.has_role ? 'role' : row.has_account ? 'account' : 'anonymous',
      kind: row.dominant_kind ?? null,
      kinds: row.kind_counts ?? null,
      proof: row.has_proof ?? null,
      search: `${name}\n${category}\n${row.owner_hash}\n${language}\n${row.lang}`.toLowerCase(),
    });
  }
  return out;
}

export type Filters = Pick<QueueView, 'query' | 'kind' | 'language' | 'reporter'>;

export const filtersActive = (view: Filters) =>
  Boolean(view.query.trim() || view.kind || view.language || view.reporter);

/** Find, the three filters, and the order: one pass and one sort. */
export function shownRows(rows: readonly QueueRow[], view: Filters & { order: Order }): QueueRow[] {
  const words = view.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = rows.filter(
    (row) =>
      (!view.kind || (row.kinds?.[view.kind] ?? 0) > 0) &&
      (!view.language || row.lang === view.language) &&
      (!view.reporter ||
        (view.reporter === 'role' ? row.trust === 'role' : row.trust !== 'anonymous')) &&
      words.every((word) => row.search.includes(word)),
  );
  // Plain string order (the search string starts with the lower-cased name): localeCompare
  // costs too much over a few thousand rows.
  const byName = (a: QueueRow, b: QueueRow) => compare(a.search, b.search) || compare(a.key, b.key);
  shown.sort(
    view.order === 'oldest'
      ? (a, b) => a.oldest - b.oldest || byName(a, b)
      : view.order === 'category'
        ? (a, b) =>
            a.categoryOrder - b.categoryOrder ||
            compare(a.category, b.category) ||
            b.reports - a.reports ||
            byName(a, b)
        : (a, b) => b.reports - a.reports || a.oldest - b.oldest || byName(a, b),
  );
  return shown;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Counts for a select: each value present, with its number of rows. */
export function facetCounts(rows: readonly QueueRow[], of: (row: QueueRow) => Iterable<string>) {
  const counts = new Map<string, number>();
  for (const row of rows)
    for (const value of of(row)) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

export type ListItem =
  | { type: 'row'; row: QueueRow }
  | { type: 'header'; group: string; label: string; count: number; collapsed: boolean };

/** By category: the rows under their category headings; other orders are a flat list. */
export function listItems(
  rows: readonly QueueRow[],
  order: Order,
  collapsed: readonly string[],
): ListItem[] {
  if (order !== 'category') return rows.map((row) => ({ type: 'row', row }));
  const items: ListItem[] = [];
  const closed = new Set(collapsed);
  for (let at = 0; at < rows.length;) {
    const group = rows[at]!.category;
    let end = at;
    while (end < rows.length && rows[end]!.category === group) end++;
    const isClosed = closed.has(group);
    items.push({
      type: 'header',
      group,
      label: group || 'Other tooltips',
      count: end - at,
      collapsed: isClosed,
    });
    if (!isClosed) for (let i = at; i < end; i++) items.push({ type: 'row', row: rows[i]! });
    at = end;
  }
  return items;
}

/** The rows the list renders, in order: a collapsed group's rows are not among them. */
export function renderedRows(items: readonly ListItem[]): QueueRow[] {
  return items.flatMap((item) => (item.type === 'row' ? [item.row] : []));
}

/** "3 d", "21 h", "2 mo": the age of the oldest report. */
export function shortAge(seconds: number, now = Date.now() / 1000): string {
  const delta = Math.max(0, now - seconds);
  if (delta < 3600) return `${Math.max(1, Math.floor(delta / 60))} min`;
  if (delta < 86400) return `${Math.floor(delta / 3600)} h`;
  if (delta < 86400 * 60) return `${Math.floor(delta / 86400)} d`;
  if (delta < 86400 * 730) return `${Math.floor(delta / (86400 * 30))} mo`;
  return `${Math.floor(delta / (86400 * 365))} y`;
}
