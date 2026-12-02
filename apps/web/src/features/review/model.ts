import {
  activeAliases,
  inactiveRemovalHash,
  isMovedInactive,
  isTextlessDescription,
  resolveAlias,
  showcaseMaintainerMessage,
  showcaseTooltipHash,
  type Tooltip,
} from '@clarity/core';
import { fingerprintDigests, prepareFingerprintWorker } from './fingerprints';
import { isFolded, type GlobalPart } from './globalRows';
import type { Lane } from './lanes';
import { clearedTooltips } from './cleared';
import {
  fallbackVersion,
  globalEntries,
  namedWithdrawals,
  nextReviewFallbackDeadline,
  reviewGlobalsAt,
  tooltipFallbackChanges,
  type FallbackChange,
  type PendingWithdrawal,
} from './globalsPending';
import { heldSetBonus } from './setBonusHold';
import { useReviewQueue } from './queueStore';
import { useDataStore, type EditorData } from '../../stores/data';
import { useAuthStore } from '../../stores/auth';
import { allowBackgroundCode } from '../../workspacePreload';
import { useSidebarQueueStore, type SidebarPendingChange } from '../navigation/sidebarQueue';
import { acknowledgedGlobals, acknowledgedMarkers, useReviewSession } from './session';
import { canPushLive } from '../auth/permissions';
export { canPushLive as canPush } from '../auth/permissions';

import { categoryDisplay } from '../../services/categoryLabels';
import { globalAggregates } from '../../services/globalsFlag';
import { savedGlobalsAhead } from '../../stores/savedOverlay';

export interface PendingTooltip {
  tooltip: Tooltip;
  name: string;
  category: string;
  categoryId: string;
  categoryOrder: number;
  /** Set when the Worker would reject it (422): no generator entry and not a custom tooltip. */
  unpublishable?: string;
  /** A folded migration candidate, included only by individual selection. */
  markerOnly: boolean;
  /** Never pushed: no recorded marker. */
  isNew: boolean;
  /** The pushed marker this row is compared with (absent when never pushed). */
  pushed?: string;
  /** Saved version from the existing pending comparison; absent if the saved text is unavailable. */
  savedVersion?: string;
  fallbackChanges?: readonly FallbackChange[];
  pendingWithdrawals?: readonly PendingWithdrawal[];
  inactiveChange?: 'remove' | 'restore';
  /** The removal is of cleared English text, not of a move to Inactive. */
  cleared?: true;
  inactiveAliases?: number[];
  /** The pending definition of a global row. */
  part?: GlobalPart;
  /** Only translations wait here: folded for editors, published by the translators. */
  translationOnly?: true;
  /** Translations wait here, on a row the bundle does not vouch for: see `folds.ts`. */
  mayFold?: true;
  /** One language of a tooltip or shared text: a translator's row. */
  lane?: Lane;
}

const snapshots = new WeakMap<
  EditorData,
  {
    markers: Record<string, string>;
    pending: Promise<PendingTooltip[]>;
    entries?: PendingTooltip[];
    aliases: EditorData['aliases'];
    tooltips: EditorData['bundle']['tooltips'];
    items: EditorData['items'];
    categories: EditorData['categories'];
    inactiveMoves: EditorData['bundle']['inactiveMoves'];
    globalsPending: EditorData['bundle']['globalsPending'];
    evaluationAt: number;
    nextDeadline: number;
    acknowledgments: ReturnType<typeof useReviewSession.getState>['acknowledgments'];
    settled: ReadonlySet<string>;
    ahead: ReadonlySet<string>;
    folds: boolean;
    maintainer: boolean;
  }
>();
const queues = new WeakMap<PendingTooltip[], SidebarPendingChange[]>();
/** The sidebar lists what a person changed; folded rows are its footer's lines. */
export function sidebarChanges(entries: PendingTooltip[]): SidebarPendingChange[] {
  let queue = queues.get(entries);
  if (!queue) {
    queue = entries
      .filter((entry) => !isFolded(entry))
      .map(({ tooltip, name, category }) => ({ hash: tooltip.hash, name, category }));
    queues.set(entries, queue);
  }
  return queue;
}
/** Hand the left-column queue every pending entry (it groups and collapses marker-only itself). */
export function publishSidebar(
  entries: PendingTooltip[],
  sidebar = useSidebarQueueStore.getState(),
) {
  useReviewQueue.getState().setEntries(entries);
  sidebar.setPendingChanges(sidebarChanges(entries));
}
function sameMarkers(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

const noGlobals: ReadonlySet<string> = new Set();
const sameGlobals = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id));

/** Editors and maintainers fold the rows that translators publish. */
const folds = () => canPushLive(useAuthStore.getState().user);
const isMaintainer = () => useAuthStore.getState().user?.role === 'maintainer';

/** A global's save changes no loaded data, only what its listed row is compared with. */
const globalsAhead = ({ bundle }: EditorData) =>
  bundle.globalsPending ? savedGlobalsAhead(bundle) : noGlobals;

export function preparedPending(
  data: EditorData,
  pushed = data.bundle.pushed,
  settled = noGlobals,
  evaluationAt = Date.now(),
): PendingTooltip[] | undefined {
  const snapshot = snapshots.get(data);
  return snapshot &&
    sameInputs(snapshot, data, evaluationAt) &&
    sameMarkers(snapshot.markers, pushed) &&
    sameGlobals(snapshot.settled, settled)
    ? snapshot.entries
    : undefined;
}

function sameInputs(
  snapshot: NonNullable<ReturnType<typeof snapshots.get>>,
  data: EditorData,
  evaluationAt: number,
) {
  return (
    snapshot.aliases === data.aliases &&
    snapshot.tooltips === data.bundle.tooltips &&
    snapshot.items === data.items &&
    snapshot.categories === data.categories &&
    snapshot.inactiveMoves === data.bundle.inactiveMoves &&
    snapshot.globalsPending === data.bundle.globalsPending &&
    (!data.bundle.translationFallbacks ||
      (snapshot.evaluationAt <= evaluationAt &&
        evaluationAt < snapshot.nextDeadline &&
        snapshot.acknowledgments === useReviewSession.getState().acknowledgments)) &&
    sameGlobals(snapshot.ahead, globalsAhead(data)) &&
    snapshot.folds === folds() &&
    snapshot.maintainer === isMaintainer()
  );
}

/** `settled`: globals this session published that the loaded bundle still lists. */
export function pendingTooltips(
  data: EditorData,
  pushed = data.bundle.pushed,
  settled = noGlobals,
  evaluationAt = Date.now(),
): Promise<PendingTooltip[]> {
  const existing = snapshots.get(data);
  if (
    existing &&
    sameInputs(existing, data, evaluationAt) &&
    sameMarkers(existing.markers, pushed) &&
    sameGlobals(existing.settled, settled)
  )
    return existing.pending;
  const acknowledgments = useReviewSession.getState().acknowledgments;
  const snapshot = {
    markers: { ...pushed },
    pending: computePending(data, pushed, settled, evaluationAt, acknowledgments),
    entries: undefined as PendingTooltip[] | undefined,
    aliases: data.aliases,
    tooltips: data.bundle.tooltips,
    items: data.items,
    categories: data.categories,
    inactiveMoves: data.bundle.inactiveMoves,
    globalsPending: data.bundle.globalsPending,
    evaluationAt,
    nextDeadline: nextReviewFallbackDeadline(data, evaluationAt),
    acknowledgments,
    settled,
    ahead: globalsAhead(data),
    folds: folds(),
    maintainer: isMaintainer(),
  };
  snapshots.set(data, snapshot);
  void snapshot.pending.then(
    (entries) => {
      snapshot.entries = entries;
    },
    () => {
      if (snapshots.get(data) === snapshot) snapshots.delete(data);
    },
  );
  return snapshot.pending;
}

async function computePending(
  data: EditorData,
  pushed: Record<string, string>,
  settled: ReadonlySet<string>,
  evaluationAt: number,
  acknowledgments: ReturnType<typeof useReviewSession.getState>['acknowledgments'],
): Promise<PendingTooltip[]> {
  const maintainer = isMaintainer();
  const moves = data.bundle.inactiveMoves ?? {};
  const sources = { ...data.bundle.tooltips };
  for (const key of Object.keys(moves)) {
    const hash = resolveAlias(Number(key), data.aliases);
    if (!sources[hash] && (isMovedInactive(hash, moves) || pushed[hash]))
      sources[hash] = { hash, text: {}, associated: [] };
  }
  const cleared = await clearedTooltips(data, pushed);
  const tooltips = Object.values(sources).filter(
    (tooltip) =>
      (isMovedInactive(tooltip.hash, moves) ||
        cleared.get(tooltip.hash) === 'removal' ||
        (!isTextlessDescription(tooltip) && !cleared.has(tooltip.hash))) &&
      resolveAlias(tooltip.hash, data.aliases) === tooltip.hash &&
      // Globals filled into tooltips have no files of their own to publish.
      !globalAggregates.includes(tooltip.hash),
  );
  const digests = await fingerprintDigests(
    tooltips,
    activeAliases(data.aliases, moves),
    data.bundle.translationFallbacks ? 'validation' : undefined,
  );
  // A row can compare with a removal marker: a move, a clear, or text typed back after a clear.
  const compared = tooltips.filter(({ hash }, index) => {
    const marker = pushed[hash];
    const saved = digests[index]!;
    return marker !== undefined && marker !== saved.hash && marker !== saved.bare;
  });
  const removals = new Map(
    await Promise.all(
      [...new Set([...Object.keys(moves).map(Number), ...compared.map(({ hash }) => hash)])].map(
        async (hash) => [hash, await inactiveRemovalHash(hash)] as const,
      ),
    ),
  );
  const categories = new Map(data.categories.map((entry) => [entry.id, entry]));
  const only = folds() ? data.bundle.translationPublish?.only : undefined;
  const onlyTooltips = new Set(only?.tooltips);
  const translated = only ? readyLanes(data) : undefined;
  const built = (data.tooltipSnapshot ?? data.bundle).tooltips;
  const entries = tooltips.map((tooltip, index) => {
    const pushedMarker = pushed[tooltip.hash];
    const clearing = cleared.has(tooltip.hash);
    const removing = clearing || isMovedInactive(tooltip.hash, moves);
    const saved = digests[index];
    const acknowledgment = acknowledgments[tooltip.hash];
    const committed = data.bundle.translationFallbacks?.tooltips[tooltip.hash];
    const freshlyPublished =
      acknowledgment?.fallback !== undefined &&
      acknowledgment.digest === saved.hash &&
      acknowledgment.fallbackBeforeAt === committed?.evaluatedAt;
    const fallbackChanges = removing
      ? []
      : tooltipFallbackChanges(data, tooltip, evaluationAt,
        freshlyPublished ? acknowledgment.fallback : undefined);
    const pendingWithdrawals = removing ? [] : namedWithdrawals(data, tooltip.hash);
    if (
      (removing ? removals.get(tooltip.hash) : saved.hash) === pushedMarker &&
      !fallbackChanges.length && !pendingWithdrawals.length
    )
      return null;
    const item = data.items[tooltip.hash];
    const categoryId = item?.categoryId ?? tooltip.custom?.categoryId ?? 'other';
    const category = categories.get(categoryId);
    const restoring =
      !removing && removals.get(tooltip.hash) === pushedMarker && pushedMarker !== undefined;
    const inactiveAliases = Object.keys(moves)
      .map(Number)
      .filter((hash) => hash !== tooltip.hash && resolveAlias(hash, data.aliases) === tooltip.hash);
    // The bundle's word holds for exactly the saved and live text it was built from.
    const listed = onlyTooltips.has(tooltip.hash);
    const translationOnly =
      (listed || translated?.has(tooltip.hash)) &&
      built[tooltip.hash] === tooltip &&
      pushedMarker !== undefined &&
      pushedMarker === data.bundle.pushed[tooltip.hash] &&
      !fallbackChanges.length &&
      !pendingWithdrawals.length &&
      !removing &&
      !restoring &&
      !inactiveAliases.length;
    return {
      tooltip,
      name: item?.name ?? tooltip.custom?.name ?? `Tooltip ${tooltip.hash}`,
      category: (category ?? categoryDisplay(categoryId)).label,
      categoryId,
      categoryOrder: (category ?? categoryDisplay(categoryId)).order,
      markerOnly:
        !removing &&
        !restoring &&
        !fallbackChanges.length &&
        !pendingWithdrawals.length &&
        !inactiveAliases.length &&
        pushedMarker !== undefined &&
        saved.bare === pushedMarker,
      isNew: pushedMarker === undefined,
      savedVersion: removing ? `remove:${saved.hash}` : fallbackVersion(saved.hash, fallbackChanges),
      ...(fallbackChanges.length ? { fallbackChanges } : {}),
      ...(pendingWithdrawals.length ? { pendingWithdrawals } : {}),
      ...(pushedMarker !== undefined ? { pushed: pushedMarker } : {}),
      ...(removing
        ? { inactiveChange: 'remove' as const }
        : restoring
          ? { inactiveChange: 'restore' as const }
          : {}),
      ...(clearing ? { cleared: true as const } : {}),
      ...(inactiveAliases.length ? { inactiveAliases } : {}),
      ...(translationOnly
        ? listed
          ? { translationOnly: true as const }
          : { mayFold: true as const }
        : {}),
      ...(!removing && !item && !tooltip.custom
        ? { unpublishable: 'No generator entry for this tooltip, so it cannot be pushed.' }
        : {}),
      ...(!removing ? heldSetBonus(categoryId) : {}),
      ...(tooltip.hash === showcaseTooltipHash && !maintainer
        ? { unpublishable: showcaseMaintainerMessage }
        : {}),
    };
  });
  const globalsAt = await reviewGlobalsAt(data, evaluationAt);
  const globals = globalEntries(data, {
    settled,
    ahead: globalsAhead(data),
    only: new Set(only?.globals),
    pending: globalsAt.pending,
    fallbackChanges: globalsAt.changes,
  });
  return [...entries, ...globals]
    .filter((entry): entry is PendingTooltip => entry !== null)
    .sort(
      (a, b) =>
        a.categoryOrder - b.categoryOrder ||
        a.category.localeCompare(b.category) ||
        a.name.localeCompare(b.name) ||
        a.tooltip.hash - b.tooltip.hash,
    );
}

/** Tooltips with translations ready to publish alone, and none that waits for its English. */
function readyLanes({ bundle }: EditorData): ReadonlySet<number> {
  const ready = new Set<number>();
  const blocked = new Set<number>();
  for (const row of Object.values(bundle.translationPublish?.lanes ?? {}).flat())
    if (row?.kind === 'tooltip') (row.status === 'ready' ? ready : blocked).add(row.hash);
  for (const hash of blocked) ready.delete(hash);
  return ready;
}

export function toggleSelection(selected: ReadonlySet<number>, hash: number): Set<number> {
  const next = new Set(selected);
  if (!next.delete(hash)) next.add(hash);
  return next;
}

/** The server would take this row; a removed global or translation has no text either. */
const canPublish = ({ tooltip, unpublishable, inactiveChange, part, lane }: PendingTooltip) =>
  (part?.pending || lane || !isTextlessDescription(tooltip) || inactiveChange === 'remove') &&
  !unpublishable;

export function selectedPending(
  selected: ReadonlySet<number>,
  pending: PendingTooltip[],
): number[] {
  return pending
    .filter((entry) => canPublish(entry) && selected.has(entry.tooltip.hash))
    .map(({ tooltip }) => tooltip.hash);
}

/**
 * What Publish sends (and the confirm dialog lists): exactly the ticked rows that are still
 * pending and publishable, minus rows inside a publish that is still running; nothing else.
 */
export function publishSelection(
  selected: ReadonlySet<number>,
  pending: PendingTooltip[],
  inFlight: ReadonlySet<number>,
): PendingTooltip[] {
  if (!selected.size) return [];
  const chosen = new Set(selectedPending(selected, pending).filter((hash) => !inFlight.has(hash)));
  return pending.filter(({ tooltip }) => chosen.has(tooltip.hash));
}

/** What "Include all N" and group ticks pick: never the folded rows. */
export function publishableHashes(page: PendingTooltip[]): number[] {
  const hashes = page
    .filter((entry) => canPublish(entry) && !isFolded(entry))
    .map(({ tooltip }) => tooltip.hash);
  return [...new Set(hashes)];
}

export function stepIndex(index: number, delta: number, length: number): number {
  return Math.max(0, Math.min(Math.max(0, length - 1), index + delta));
}

/** Prepare the same acknowledged snapshot as Review before the route opens. */
export async function prepareReviewQueue(data: EditorData) {
  const markers = acknowledgedMarkers(data);
  const settled = acknowledgedGlobals(data);
  const { acknowledgments, globals } = useReviewSession.getState();
  const { user } = useAuthStore.getState();
  const entries = await pendingTooltips(data, markers, settled);
  const current = useReviewSession.getState();
  if (
    useAuthStore.getState().user === user &&
    useDataStore.getState().data === data &&
    current.acknowledgments === acknowledgments &&
    current.globals === globals
  )
    publishSidebar(entries);
}

// Prepare every saved snapshot equally, independent of the next workspace destination.
if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
  const warm = () => {
    const role = useAuthStore.getState().user?.role;
    if (!allowBackgroundCode() || (role !== 'editor' && role !== 'maintainer')) return;
    // Initialize code while the bundle/catalogue are still loading, without sending data.
    try {
      prepareFingerprintWorker();
    } catch {
      return;
    }
    const data = useDataStore.getState().data;
    if (data) void prepareReviewQueue(data).catch(() => {});
  };
  useDataStore.subscribe((state, previous) => {
    if (state.data !== previous.data) warm();
  });
  useAuthStore.subscribe((state, previous) => {
    if (state.user?.role !== previous.user?.role) warm();
  });
  useReviewSession.subscribe((state, previous) => {
    if (state.acknowledgments !== previous.acknowledgments || state.globals !== previous.globals)
      warm();
  });
  warm();
}
