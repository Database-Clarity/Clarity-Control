import { categoryDisplay, groupRank } from '../../../services/categoryLabels';
import { exoticWeaponsSpec, finderCategoryId } from '../../navigation/finderCategories';
import type { ReportCatalog } from '../../../services/reportCatalog';
import type { FinderProjection, ProjectedSection } from './finderProjection';

export interface Entry {
  hash: number;
  name: string;
  category: string;
  categoryId: string;
  icon: string;
  key: string;
}

export const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const feedbackCategoryLabels: Readonly<Record<string, string>> = {
  'attachment-effect': 'Weapon parts',
  'part-with-effects': 'Weapon parts',
};

/** Category label for the Feedback site; the Control site keeps its own names. */
export const feedbackCategoryLabel = (id: string, fallback?: string): string =>
  feedbackCategoryLabels[id] ?? fallback ?? categoryDisplay(id).label;

/**
 * One selectable row per tooltip text (`owner`). Enhanced entries and aliases share their base
 * entry's page (which shows Base and Enhanced together), while old links still open any hash from
 * the full catalog.
 */
export function pickerEntries(catalog: ReportCatalog): Entry[] {
  const seen = new Map<number, { entry: Entry; rank: number }>();
  for (const [key, item] of Object.entries(catalog.items)) {
    const hash = Number(key);
    if (hash <= 3 || !item.name.trim()) continue;
    const rank = hash === item.owner ? 0 : item.variant === 'base' ? 1 : 2;
    const existing = seen.get(item.owner);
    if (
      existing &&
      (existing.rank < rank || (existing.rank === rank && existing.entry.hash < hash))
    )
      continue;
    seen.set(item.owner, {
      rank,
      entry: {
        hash,
        name: item.name,
        category: feedbackCategoryLabel(item.category),
        categoryId: item.category,
        icon: item.icon,
        key: fold(item.name),
      },
    });
  }
  return [...seen.values()]
    .map(({ entry }) => entry)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Maps every catalog hash (including enhanced variants and aliases) to its displayed picker row. */
export function pickerHashIndex(
  catalog: ReportCatalog,
  entries: readonly Entry[],
): Map<number, number> {
  const byOwner = new Map<number, number>();
  for (const entry of entries) {
    const item = catalog.items[String(entry.hash)];
    if (item) byOwner.set(item.owner, entry.hash);
  }
  const index = new Map<number, number>();
  for (const [key, item] of Object.entries(catalog.items)) {
    const hash = Number(key);
    const target = byOwner.get(item.owner);
    if (target !== undefined) index.set(hash, target);
  }
  return index;
}

/** Name prefix first, then a word prefix, then elsewhere in the name or its Finder context. */
export function searchEntries<T extends Pick<Entry, 'key' | 'name'>>(
  entries: readonly T[],
  query: string,
  limit = 50,
): T[] {
  const q = fold(query.trim());
  if (!q) return [];
  const ranked: [number, T][] = [];
  for (const entry of entries) {
    const at = entry.key.indexOf(q);
    if (at >= 0) ranked.push([at === 0 ? 0 : /[\s'(-]/.test(entry.key[at - 1]) ? 1 : 2, entry]);
  }
  return ranked
    .sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name))
    .slice(0, limit)
    .map(([, entry]) => entry);
}

/** Reconcile with the live catalog so a publish between site builds cannot hide or add targets. */
export function finderSections(
  entries: readonly Entry[],
  catalog: ReportCatalog,
  projection?: FinderProjection,
): ProjectedSection[] {
  const hashes = new Set(entries.map(({ hash }) => hash));
  const covered = new Set<number>();
  const sections = new Map<string, ProjectedSection>();
  if (projection && projection.generatorCommit === catalog.generatorCommit) {
    const keep = <T extends { hash: number }>(rows: T[]) =>
      rows.filter(({ hash }) => {
        if (!hashes.has(hash)) return false;
        covered.add(hash);
        return true;
      });
    for (const section of projection.sections) {
      const groups = section.groups
        ?.map((group) => ({ ...group, rows: keep(group.rows) }))
        .filter(({ rows }) => rows.length);
      const rows = keep(section.rows ?? []);
      if (groups?.length || rows.length)
        sections.set(section.id, {
          ...section,
          label: feedbackCategoryLabel(section.id, section.label),
          groups,
          rows,
        });
    }
  }
  for (const entry of entries) {
    if (covered.has(entry.hash)) continue;
    const id = finderCategoryId(entry.categoryId);
    const info = id === exoticWeaponsSpec.id ? exoticWeaponsSpec : categoryDisplay(id);
    const section = sections.get(id) ?? {
      id,
      label: feedbackCategoryLabel(id, info.label),
      heading: info.group,
      order: info.order,
    };
    (section.rows ??= []).push({ hash: entry.hash });
    sections.set(id, section);
  }
  const byHash = new Map(entries.map((entry) => [entry.hash, entry]));
  for (const section of sections.values()) {
    if (!section.rows || section.rows.length < 2) continue;
    const byName = new Map<string, typeof section.rows>();
    for (const row of section.rows) {
      const name = row.name ?? byHash.get(row.hash)?.name ?? '';
      const group = byName.get(name) ?? [];
      group.push(row);
      byName.set(name, group);
    }
    for (const group of byName.values()) {
      if (group.length < 2) continue;
      const contexts = new Set(group.map((row) => row.context ?? ''));
      if (contexts.size === group.length && !contexts.has('')) continue;
      const types = group.map((row) => catalog.items[String(row.hash)]?.type ?? '');
      const distinctTypes = new Set(types).size === group.length && types.every(Boolean);
      for (let i = 0; i < group.length; i++) {
        if (!group[i].context) group[i] = { ...group[i], context: distinctTypes ? types[i] : String(group[i].hash) };
      }
      section.rows = section.rows.map((row) => group.find((next) => next.hash === row.hash) ?? row);
    }
    section.rows.sort((a, b) => {
      const an = a.name ?? byHash.get(a.hash)?.name ?? '';
      const bn = b.name ?? byHash.get(b.hash)?.name ?? '';
      return an.localeCompare(bn) || (a.context ?? '').localeCompare(b.context ?? '') || a.hash - b.hash;
    });
  }
  return [...sections.values()].sort(
    (a, b) => groupRank(a.heading) - groupRank(b.heading) || a.order - b.order,
  );
}
