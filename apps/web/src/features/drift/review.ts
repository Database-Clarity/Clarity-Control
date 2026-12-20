import { bungieDrift, type DriftEntry } from '@clarity/core';
import type { Change } from '../../services/api';
import type { EditorData } from '../../stores/data';
import { isSetSelector } from '../compendium/itemClassification';
import { canonicalHash } from '../navigation/catalog';

/** One editor entry Bungie changed: its own tooltip and its enhanced ones share a row. */
export interface DriftedEntry {
  /** The entry's own tooltip, or the first enhanced one when only those changed. */
  hash: number;
  name: string;
  renamed: boolean;
  changes: DriftEntry[];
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
    const changes = [
      ...found.filter(({ tooltip }) => tooltip.hash === entry),
      ...found.filter(({ tooltip }) => tooltip.hash !== entry),
    ];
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

/** Another entry that already has this item's name in its category, one with English text first. */
export function sameNameEntry(hash: number, data: EditorData): number | undefined {
  const { name, categoryId } = data.items[hash]!;
  const own = canonicalHash(hash, data);
  const others = Object.values(data.items)
    .filter((item) => item.name === name && item.categoryId === categoryId && !isSetSelector(item))
    .map((item) => canonicalHash(item.hash, data))
    .filter((entry) => entry !== own);
  return others.find((entry) => data.bundle.tooltips[entry]?.text.en?.text.trim()) ?? others[0];
}

/** Mark reviewed: only the snapshots change, to the game's current names and descriptions. */
export function reviewedChanges(changes: readonly DriftEntry[], snapshotAt: string): Change[] {
  return changes.map(({ tooltip, name, description }) => ({
    hash: tooltip.hash,
    base: tooltip,
    next: { ...tooltip, bungieSnapshot: { name, description, snapshotAt } },
  }));
}
