import { bungieDrift, isHistoryOnlyCategory, type DriftEntry } from '@clarity/core';
import type { Change } from '../../services/api';
import type { EditorData } from '../../stores/data';
import { inactiveCategory, isSetSelector } from '../compendium/itemClassification';
import { canonicalHash, classifiedCategory, variantHashes } from '../navigation/catalog';

/** One editor entry Bungie changed: its own tooltip and its enhanced ones share a row. */
export interface DriftedEntry {
  /** The entry's own tooltip, or the first enhanced one when only those changed. */
  hash: number;
  name: string;
  renamed: boolean;
  changes: DriftEntry[];
}

/** An entry's changes, its own tooltip's before its enhanced ones'. */
const ownFirst = (changes: DriftEntry[], entry: number) =>
  [...changes].sort((a, b) => Number(b.tooltip.hash === entry) - Number(a.tooltip.hash === entry));

/** What Bungie changed in the saved tooltips of one editor entry: its own and its enhanced ones. */
export function entryDrift(hash: number, data: EditorData): DriftEntry[] {
  const entry = canonicalHash(hash, data);
  const tooltips = variantHashes(entry, data).flatMap(
    (member) => data.bundle.tooltips[member] ?? [],
  );
  return ownFirst(bungieDrift(tooltips, data.items, data.aliases).changed, entry);
}

/** The entries Bungie changed since their snapshots, renamed ones first. */
export function driftedEntries(data: EditorData): {
  entries: DriftedEntry[];
  missingSnapshots: number;
} {
  const { changed, missingSnapshots } = bungieDrift(
    Object.values(data.bundle.tooltips).filter(
      ({ hash }) => !data.items[hash] || !isSetSelector(data.items[hash]),
    ),
    data.items,
    data.aliases,
  );
  const byEntry = new Map<number, DriftEntry[]>();
  for (const change of changed) {
    const entry = canonicalHash(change.tooltip.hash, data);
    byEntry.set(entry, [...(byEntry.get(entry) ?? []), change]);
  }
  const entries = [...byEntry].map(([entry, found]) => {
    const changes = ownFirst(found, entry);
    const { tooltip, name } = changes[0]!;
    return { hash: tooltip.hash, name, renamed: changes.some((c) => c.renamed), changes };
  });
  entries.sort((a, b) => Number(b.renamed) - Number(a.renamed) || a.hash - b.hash);
  return { entries, missingSnapshots };
}

/** The list's filter: a hash, or the current or stored name. */
export function matchesDrift({ changes }: DriftedEntry, query: string): boolean {
  const search = query.trim().toLocaleLowerCase();
  return changes.some(({ tooltip, name }) =>
    [String(tooltip.hash), name, tooltip.bungieSnapshot?.name ?? ''].some((value) =>
      value.toLocaleLowerCase().includes(search),
    ),
  );
}

/** The first other active entry that already has this entry's name in the finder's category. */
export function sameNameEntry(hash: number, data: EditorData): number | undefined {
  const own = data.items[canonicalHash(hash, data)];
  const category = classifiedCategory(own, data)?.id;
  if (!own || category === inactiveCategory) return undefined;
  const others = Object.values(data.items).filter(
    (item) =>
      item.name === own.name &&
      item.hash !== own.hash &&
      // Grouped and enhanced items open the entry of another hash.
      canonicalHash(item.hash, data) === item.hash &&
      !isSetSelector(item) &&
      !isHistoryOnlyCategory(item.categoryId) &&
      classifiedCategory(item, data)?.id === category,
  );
  return others.length ? Math.min(...others.map((item) => item.hash)) : undefined;
}

/** Mark reviewed: only the snapshots change, to the game's current names and descriptions. */
export function reviewedChanges(changes: readonly DriftEntry[], snapshotAt: string): Change[] {
  return changes.map(({ tooltip, name, description }) => ({
    hash: tooltip.hash,
    base: tooltip,
    next: { ...tooltip, bungieSnapshot: { name, description, snapshotAt } },
  }));
}
