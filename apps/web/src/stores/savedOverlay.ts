import { stableStringify, type AliasGroups, type GlobalRecord, type Tooltip } from '@clarity/core';
import type { Bundle } from '../services/bundle';
import { savedGlobals, withSavedGlobals } from '../services/globalDrafts';

/**
 * Tab memory of tooltips this tab saved. bundle.json is rebuilt by CI and cached by the CDN, so a
 * reload shortly after a save/push can return pre-save text. load() applies this overlay on top
 * of the fetched bundle until the fetched copy has caught up (identical or demonstrably newer) or the entry is older
 * than the TTL, so newer edits by other people still show up. A full page reload clears it, and
 * services/save/recovery.ts fills it again from the receipts on this device.
 */
export const overlayTtlMs = 15 * 60 * 1000;
// With no server time, preserve the legacy browser-clock fallback and its five-minute margin.
export const overlayClockSkewMs = 5 * 60 * 1000;
// Builds currently stamp completion rather than the source snapshot time. Keep the existing
// five-minute allowance for delayed pre-save builds, even with server time; shrinking it
// needs source-time stamping first. Server time still removes browser skew from retirement.
export const overlayServerSkewMs = overlayClockSkewMs;
type Entry = { at: number; serverAt?: number; tooltip: Tooltip | null }; // null = deleted
const entries = new Map<number, Entry>();
const tooltipSaves = new WeakMap<Tooltip, { commit?: string; serverAt?: number }>();
let version = 0;

type SavedRows = { tooltips: Tooltip[]; deleted: number[] } | { global: GlobalRecord };
const savedListeners = new Set<(rows: SavedRows) => void>();

export function subscribeSavedRows(listener: (rows: SavedRows) => void) {
  savedListeners.add(listener);
  return () => savedListeners.delete(listener);
}

export function savedTooltipCommit(tooltip: Tooltip): string | undefined {
  return tooltipSaves.get(tooltip)?.commit;
}

/** When the server saved it, by the server's clock, where that is known. */
export function savedTooltipAt(tooltip: Tooltip): number | undefined {
  return tooltipSaves.get(tooltip)?.serverAt;
}

/** Changes whenever a save is remembered or the overlay is cleared (see load() in data.ts). */
export function savedOverlayVersion(): number {
  return version;
}

export function rememberSaved(
  tooltips: Tooltip[],
  deleted: number[] = [],
  now = Date.now(),
  serverAt?: number,
  commit?: string,
): void {
  recordSaved(tooltips, deleted, now, serverAt, commit);
  for (const listener of savedListeners) listener({ tooltips, deleted });
}

/**
 * Recovery replays receipts before comparing the effective bundle against Review's picks. One that
 * is read late never replaces a later save. Returns the hashes it took.
 */
export function replaySaved(
  tooltips: Tooltip[],
  at: number,
  serverAt?: number,
  commit?: string,
): number[] {
  const taken = tooltips.filter(({ hash }) => (entries.get(hash)?.at ?? 0) <= at);
  recordSaved(taken, [], at, serverAt, commit);
  return taken.map(({ hash }) => hash);
}

function recordSaved(
  tooltips: Tooltip[],
  deleted: number[],
  now: number,
  serverAt?: number,
  commit?: string,
): void {
  // Broken epoch/ancient timestamps must not retire a fresh save immediately. A day allows
  // substantial browser skew; unusable server times retain the legacy browser-clock fallback.
  serverAt =
    serverAt !== undefined &&
    Number.isFinite(serverAt) &&
    serverAt > 0 &&
    serverAt >= now - 24 * 60 * 60 * 1000
      ? serverAt
      : undefined;
  for (const tooltip of tooltips) {
    entries.set(tooltip.hash, { at: now, serverAt, tooltip });
    if (commit) tooltipSaves.set(tooltip, { commit, serverAt });
  }
  for (const hash of deleted) entries.set(hash, { at: now, serverAt, tooltip: null });
  version++;
}

/** Global entries this tab saved, with the data head each save produced (when it is known). */
type GlobalEntry = { at: number; head?: string; entry: GlobalRecord };
const globals = new Map<string, GlobalEntry>();

export function rememberSavedGlobal(entry: GlobalRecord, head?: string, now = Date.now()): void {
  globals.set(entry.id, { at: now, head, entry });
  version++;
  for (const listener of savedListeners) listener({ global: entry });
}

/** The same for a replayed receipt (see `replaySaved`). */
export function replaySavedGlobal(entry: GlobalRecord, head: string | undefined, at: number): void {
  if ((globals.get(entry.id)?.at ?? 0) > at) return;
  globals.set(entry.id, { at, head, entry });
  version++;
}

/** Globals this tab saved that the fetched bundle does not hold yet. */
export function savedGlobalsAhead(data: {
  bundle: Bundle;
  tooltipSnapshot?: Pick<Bundle, 'sourceCommit' | 'globals'>;
}): ReadonlySet<string> {
  const { sourceCommit, globals: fetched } = data.tooltipSnapshot ?? data.bundle;
  aheadGlobals({ generatedAt: data.bundle.generatedAt, sourceCommit, globals: fetched });
  return new Set(globals.keys());
}

/** The alias groups after this tab's removals and joins, until the bundle has those members there. */
let groups:
  | { at: number; head: string; config: AliasGroups; members: number[]; unmarked: number[] }
  | undefined;
/** The group a perk is in, or the one it was taken out of. */
const placeOf = (config: AliasGroups | undefined, hash: number) =>
  Object.entries(config?.groups ?? {}).find(([, group]) => group.members.includes(hash))?.[0] ??
  (config?.removed?.[hash] ? `out of ${config.removed[hash].canonical}` : undefined);

export function rememberSavedAliasGroups(
  config: AliasGroups,
  head: string,
  members: number[],
  /** Members whose publish marker the save dropped. */
  unmarked: number[] = [],
  now = Date.now(),
): void {
  groups = {
    at: now,
    head,
    config,
    members: [...(groups?.members ?? []), ...members],
    unmarked: [...(groups?.unmarked ?? []), ...unmarked],
  };
  version++;
}

export function clearSavedOverlay(): void {
  entries.clear();
  globals.clear();
  groups = undefined;
  version++;
}

/** The fetched bundle has caught up, or is demonstrably newer than the save, or the save is old. */
function retired(
  entry: { at: number; serverAt?: number },
  generatedAt: number,
  caughtUp: boolean,
  now: number,
) {
  const newer =
    generatedAt >
    (entry.serverAt === undefined
      ? entry.at + overlayClockSkewMs
      : entry.serverAt + overlayServerSkewMs);
  return caughtUp || newer || now - entry.at > overlayTtlMs;
}

/**
 * This tab's saved globals the fetched bundle lacks, until it is built from the saved head (or a
 * later save of the same record shows), by the tooltip rule above.
 */
function aheadGlobals(
  bundle: Pick<Bundle, 'sourceCommit' | 'generatedAt' | 'globals'>,
  now = Date.now(),
): GlobalRecord[] {
  const generatedAt = Date.parse(bundle.generatedAt);
  const result: GlobalRecord[] = [];
  for (const [id, saved] of [...globals]) {
    const current = bundle.globals?.entries.find((entry) => entry.id === id);
    // Built from the saved head, holding the saved record, or a later rename of it.
    const caughtUp =
      bundle.sourceCommit === saved.head ||
      (current !== undefined &&
        (stableStringify(current) === stableStringify(saved.entry) ||
          current.nameHistory.some((old) => old.revision === saved.entry.revision)));
    if (retired(saved, generatedAt, caughtUp, now)) {
      globals.delete(id);
      continue;
    }
    result.push(saved.entry);
  }
  return result;
}

/**
 * `fetched`: the bundle as it was loaded, when `bundle` already holds saves of this tab. `only`:
 * the tooltips to lay over it then; the others are in it, under the names of later renames.
 */
export function applySavedOverlay(
  bundle: Bundle,
  now = Date.now(),
  fetched: Pick<Bundle, 'sourceCommit' | 'tooltips' | 'globals'> = bundle,
  only?: ReadonlySet<number>,
): Bundle {
  const generatedAt = Date.parse(bundle.generatedAt);
  let tooltips = bundle.tooltips;
  for (const [hash, entry] of [...entries]) {
    const current = fetched.tooltips[hash];
    const caughtUp = entry.tooltip
      ? current !== undefined && stableStringify(current) === stableStringify(entry.tooltip)
      : current === undefined;
    if (retired(entry, generatedAt, caughtUp, now)) {
      entries.delete(hash);
      continue;
    }
    if (only && !only.has(hash)) continue;
    if (tooltips === bundle.tooltips) tooltips = { ...bundle.tooltips };
    if (entry.tooltip) tooltips[hash] = entry.tooltip;
    else delete tooltips[hash];
  }
  if (groups) {
    const caughtUp =
      bundle.sourceCommit === groups.head ||
      groups.members.every(
        (member) => placeOf(bundle.aliasGroups, member) === placeOf(groups!.config, member),
      );
    if (retired(groups, generatedAt, caughtUp, now)) groups = undefined;
  }
  const loaded = withSavedGlobals(
    tooltips === bundle.tooltips ? bundle : { ...bundle, tooltips },
    aheadGlobals({ ...fetched, generatedAt: bundle.generatedAt }, now).filter(
      (entry) => !savedGlobals(bundle).includes(entry),
    ),
  );
  if (!groups) return loaded;
  const pushed = { ...loaded.pushed };
  for (const member of groups.unmarked) delete pushed[member];
  return { ...loaded, pushed, aliasGroups: groups.config };
}
