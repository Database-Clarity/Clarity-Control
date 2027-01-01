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

/** Aliases with the same name, variant, and owner lead to one selectable row. */
export function pickerEntries(catalog: ReportCatalog): Entry[] {
  const seen = new Map<string, Entry>();
  for (const [key, item] of Object.entries(catalog.items)) {
    const hash = Number(key);
    if (hash <= 3 || !item.name.trim()) continue;
    const category = feedbackCategoryLabel(item.category);
    const id = `${item.owner}|${item.variant}|${item.name}|${item.category}`;
    if (seen.get(id)?.hash === item.owner) continue;
    seen.set(id, {
      hash,
      name: item.name,
      category,
      categoryId: item.category,
      icon: item.icon,
      key: fold(item.name),
    });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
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
  return [...sections.values()].sort(
    (a, b) => groupRank(a.heading) - groupRank(b.heading) || a.order - b.order,
  );
}
