import type { Tooltip } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { editorName, itemFor } from '../navigation/catalog';
import { pendingTooltips, type PendingTooltip } from '../review/model';
import { acknowledgedGlobals, acknowledgedMarkers } from '../review/session';
import type { QueueItem } from './model';
import { savedItems } from './savedSources';
import { rememberTrialChanges } from './trialChangesDone';

/** A built-in "Trial editor changes" worklist: one trial editor's saved, unpublished changes. */
export interface TrialGroup {
  /** The trial editor's GitHub id. */
  id: string;
  login: string;
  items: QueueItem[];
}

/**
 * Who made a tooltip's latest saved change: the saver of its most recently saved text (any
 * language). Saved text records only its last saver, so a change someone else saved on top moves
 * the tooltip to them.
 */
export function lastSaver(tooltip: Tooltip): string | undefined {
  let latest: { at: string; by: string } | undefined;
  for (const entry of Object.values(tooltip.text))
    if (entry && (!latest || entry.updatedAt > latest.at))
      latest = { at: entry.updatedAt, by: entry.updatedBy };
  return latest?.by;
}

/** The trial editors' groups from Review's pending list, in login order (empty ones kept). */
export function trialGroups(entries: readonly PendingTooltip[], data: EditorData): TrialGroup[] {
  const trials = Object.entries(data.bundle.permissions.users)
    .filter(([, access]) => access.role === 'trial')
    .sort((a, b) => a[1].login.localeCompare(b[1].login));
  const byLogin = new Map<string, number[]>(trials.map(([, access]) => [access.login, []]));
  const seen = new Set<number>();
  for (const entry of entries) {
    // Globals and migration leftovers are not anyone's tooltip change.
    if (entry.part || entry.markerOnly || seen.has(entry.tooltip.hash)) continue;
    const hashes = byLogin.get(lastSaver(entry.tooltip) ?? '');
    if (!hashes) continue;
    seen.add(entry.tooltip.hash);
    hashes.push(entry.tooltip.hash);
  }
  return trials.map(([id, access]) => ({
    id,
    login: access.login,
    items: savedItems(
      byLogin.get(access.login)!.map((hash) => ({
        hash,
        name: itemFor(hash, data) ? editorName(itemFor(hash, data)!) : String(hash),
      })),
      data,
    ),
  }));
}

/** Every trial editor's group, from the same acknowledged snapshot as Review. */
export async function trialChangeGroups(data: EditorData): Promise<TrialGroup[]> {
  const entries = await pendingTooltips(data, acknowledgedMarkers(data), acknowledgedGlobals(data));
  const groups = trialGroups(entries, data);
  rememberTrialChanges(
    data,
    new Map(
      groups.map((group) => [group.login, new Set(group.items.map((item) => item.hash))]),
    ),
  );
  return groups;
}
