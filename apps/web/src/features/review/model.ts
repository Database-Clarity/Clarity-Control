import {
  activeAliases,
  inactiveRemovalHash,
  isMovedInactive,
  isTextlessDescription,
  resolveAlias,
  showcaseMaintainerMessage,
  showcaseTooltipHash,
  type DerivedRemoval,
  type Lang,
  type Tooltip,
} from '@clarity/core';
import { fingerprintDigests, prepareFingerprintWorker } from './fingerprints';
import { settledFolds } from './folds';
import { isFolded, type GlobalPart } from './globalRows';
import type { Lane } from './lanes';
import { derivedRemovals } from './cleared';
import { globalEntries } from './globalsPending';
import { heldSetBonus } from './setBonusHold';
import { useReviewQueue } from './queueStore';
import { copiesReady, useDataStore, type EditorData } from '../../stores/data';
import { useAuthStore } from '../../stores/auth';
import { allowBackgroundCode } from '../../workspacePreload';
import { knowsIdle, onIdle } from '../../services/idle';
import { preloadSubviews } from './subview';
import { useSidebarQueueStore, type SidebarPendingChange } from '../navigation/sidebarQueue';
import { acknowledgedGlobals, acknowledgedMarkers, useReviewSession } from './session';
import { canPushLive } from '../auth/permissions';
export { canPushLive as canPush } from '../auth/permissions';

import { categoryDisplay } from '../../services/categoryLabels';
import { globalAggregates } from '../../services/globalsFlag';
import { digestShowsEnglish } from '../../services/translationAge';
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
  inactiveChange?: 'remove' | 'restore';
  /** The removal is of cleared English text or of a perk gone from the game, not of a move. */
  derived?: DerivedRemoval;
  inactiveAliases?: number[];
  /** Grouped perks that show another text until this publishes; for a removal, those it removes. */
  joined?: number[];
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
    setBonusesReleased: EditorData['bundle']['setBonusesReleased'];
    globalsPending: EditorData['bundle']['globalsPending'];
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
  if (a === b) return true;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

const noGlobals: ReadonlySet<string> = new Set();
const sameGlobals = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id));

/** Editors and maintainers fold the rows that translators publish. */
const folds = () => canPushLive(useAuthStore.getState().user);
const isMaintainer = () => useAuthStore.getState().user?.role === 'maintainer';

/** Globals this tab saved: their listed rows are compared with the saved text, not the fetched. */
const globalsAhead = (data: EditorData) =>
  data.bundle.globalsPending ? savedGlobalsAhead(data) : noGlobals;

export function preparedPending(
  data: EditorData,
  pushed = data.bundle.pushed,
  settled = noGlobals,
): PendingTooltip[] | undefined {
  const snapshot = snapshots.get(data);
  return snapshot &&
    sameInputs(snapshot, data) &&
    sameMarkers(snapshot.markers, pushed) &&
    sameGlobals(snapshot.settled, settled)
    ? snapshot.entries
    : undefined;
}

function sameInputs(snapshot: NonNullable<ReturnType<typeof snapshots.get>>, data: EditorData) {
  return (
    snapshot.aliases === data.aliases &&
    snapshot.tooltips === data.bundle.tooltips &&
    snapshot.items === data.items &&
    snapshot.categories === data.categories &&
    snapshot.inactiveMoves === data.bundle.inactiveMoves &&
    snapshot.setBonusesReleased === data.bundle.setBonusesReleased &&
    snapshot.globalsPending === data.bundle.globalsPending &&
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
): Promise<PendingTooltip[]> {
  const existing = snapshots.get(data);
  if (
    existing &&
    sameInputs(existing, data) &&
    sameMarkers(existing.markers, pushed) &&
    sameGlobals(existing.settled, settled)
  )
    return existing.pending;
  const snapshot = {
    markers: Object.isFrozen(pushed) ? pushed : { ...pushed },
    pending: computePending(data, pushed, settled),
    entries: undefined as PendingTooltip[] | undefined,
    aliases: data.aliases,
    tooltips: data.bundle.tooltips,
    items: data.items,
    categories: data.categories,
    inactiveMoves: data.bundle.inactiveMoves,
    setBonusesReleased: data.bundle.setBonusesReleased,
    globalsPending: data.bundle.globalsPending,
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
): Promise<PendingTooltip[]> {
  const maintainer = isMaintainer();
  const moves = data.bundle.inactiveMoves ?? {};
  const groups = data.bundle.aliasGroups;
  const sources = { ...data.bundle.tooltips };
  for (const key of Object.keys(moves)) {
    const hash = resolveAlias(Number(key), data.aliases);
    if (!sources[hash] && (isMovedInactive(hash, moves) || pushed[hash]))
      sources[hash] = { hash, text: {}, associated: [] };
  }
  const derived = await derivedRemovals(data, pushed);
  const tooltips = Object.values(sources).filter(
    (tooltip) =>
      (isMovedInactive(tooltip.hash, moves) ||
        derived.get(tooltip.hash)?.state === 'removal' ||
        (!isTextlessDescription(tooltip) && !derived.has(tooltip.hash))) &&
      resolveAlias(tooltip.hash, data.aliases) === tooltip.hash &&
      // Globals filled into tooltips have no files of their own to publish.
      !globalAggregates.includes(tooltip.hash),
  );
  const digests = await fingerprintDigests(tooltips, activeAliases(data.aliases, moves));
  // A row can compare with a removal marker: a move, a clear, or text typed back after a clear.
  const compared = tooltips.filter(({ hash }, index) => {
    const marker = pushed[hash];
    const saved = digests[index]!;
    return marker !== undefined && marker !== saved.hash && marker !== saved.bare;
  });
  // The bundle drops the marker of a perk that live shows as a pointer: a grouped perk that has
  // one still shows its own text, until this entry publishes.
  const ownRow = (hash: number) => data.bundle.pushed[hash] !== undefined;
  // Without one, a perk joined by hand shows this entry already, or the group it was in before:
  // then this entry's marker is from before the join. A publish covers every perk that had joined,
  // so the ones that still wait are the latest. After this entry's published removal, all wait.
  const joinedLater = new Map<number, readonly number[]>(
    await Promise.all(
      tooltips.map(async (tooltip, index) => {
        const { hash } = tooltip;
        const marker = pushed[hash];
        const joinedAt = (member: number) => Date.parse(groups!.joined![member]!.at);
        const hidden = (groups?.groups[hash]?.members ?? [])
          .filter(
            (member) =>
              groups!.joined?.[member] && data.aliases[member]?.to === hash && !ownRow(member),
          )
          .sort((a, b) => joinedAt(a) - joinedAt(b));
        if (!hidden.length || marker === digests[index]!.hash) return [hash, []] as const;
        if (
          marker === undefined ||
          marker === digests[index]!.bare ||
          marker === (await inactiveRemovalHash(hash))
        )
          return [hash, hidden] as const;
        for (const first of hidden.keys()) {
          const latest = hidden.slice(first);
          const before = { ...data.aliases };
          for (const member of latest) delete before[member];
          const [old] = await fingerprintDigests([tooltip], activeAliases(before, moves));
          if (old!.hash === marker) return [hash, latest] as const;
        }
        return [hash, []] as const;
      }),
    ),
  );
  const removals = new Map(
    await Promise.all(
      [
        ...new Set([
          ...Object.keys(moves).map(Number),
          ...derived.keys(),
          ...compared.map(({ hash }) => hash),
        ]),
      ].map(async (hash) => [hash, await inactiveRemovalHash(hash)] as const),
    ),
  );
  const categories = new Map(data.categories.map((entry) => [entry.id, entry]));
  const only = folds() ? data.bundle.translationPublish?.only : undefined;
  const onlyTooltips = new Set(only?.tooltips);
  const translated = only ? readyLanes(data) : undefined;
  const unseen = unseenTranslations(data);
  const built = (data.tooltipSnapshot ?? data.bundle).tooltips;
  const entries = tooltips.map((tooltip, index) => {
    const pushedMarker = pushed[tooltip.hash];
    const why = derived.get(tooltip.hash)?.why;
    const removing = !!why || isMovedInactive(tooltip.hash, moves);
    const saved = digests[index];
    const joined = (groups?.groups[tooltip.hash]?.members ?? []).filter(
      (hash) =>
        data.aliases[hash]?.to === tooltip.hash &&
        (ownRow(hash) ||
          (removing
            ? groups!.joined?.[hash]
            : joinedLater.get(tooltip.hash)!.some((member) => member === hash))),
    );
    // Once this entry's removal is published, its perks' rows are gone, and nothing waits.
    const waiting =
      !removing && pushedMarker === data.bundle.pushed[tooltip.hash] && joined.some(ownRow);
    if (
      (removing ? removals.get(tooltip.hash) : saved.hash) === pushedMarker &&
      !waiting &&
      !unseen.has(tooltip.hash)
    )
      return null;
    const item = data.items[tooltip.hash];
    const { lastSeen } = tooltip.archive ?? {};
    // Archive writes 'unknown' when it has no record of the category.
    const lastCategory = lastSeen?.categoryId === 'unknown' ? undefined : lastSeen?.categoryId;
    const categoryId = item?.categoryId ?? tooltip.custom?.categoryId ?? lastCategory ?? 'other';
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
      !removing &&
      !restoring &&
      !inactiveAliases.length &&
      !joined.length;
    return {
      tooltip,
      name: item?.name ?? tooltip.custom?.name ?? lastSeen?.name ?? `Tooltip ${tooltip.hash}`,
      category: (category ?? categoryDisplay(categoryId)).label,
      categoryId,
      categoryOrder: (category ?? categoryDisplay(categoryId)).order,
      markerOnly:
        !removing &&
        !restoring &&
        !inactiveAliases.length &&
        !joined.length &&
        pushedMarker !== undefined &&
        saved.bare === pushedMarker,
      isNew: pushedMarker === undefined,
      savedVersion: removing ? `remove:${saved.hash}` : saved.hash,
      ...(pushedMarker !== undefined ? { pushed: pushedMarker } : {}),
      ...(removing
        ? { inactiveChange: 'remove' as const }
        : restoring
          ? { inactiveChange: 'restore' as const }
          : {}),
      ...(why ? { derived: why } : {}),
      ...(inactiveAliases.length ? { inactiveAliases } : {}),
      ...(joined.length ? { joined } : {}),
      ...(translationOnly
        ? listed
          ? { translationOnly: true as const }
          : { mayFold: true as const }
        : {}),
      ...(!removing && !item && !tooltip.custom
        ? {
            unpublishable: data.bundle.removedPerks?.includes(tooltip.hash)
              ? 'This perk is no longer in the game. Apps keep showing its published text until a maintainer confirms it in Archive.'
              : 'No generator entry for this tooltip, so it cannot be pushed.',
          }
        : {}),
      ...(!removing && !data.bundle.setBonusesReleased ? heldSetBonus(categoryId) : {}),
      ...(tooltip.hash === showcaseTooltipHash && !maintainer
        ? { unpublishable: showcaseMaintainerMessage }
        : {}),
    };
  });
  const globals = globalEntries(data, {
    settled,
    ahead: globalsAhead(data),
    only: new Set(only?.globals),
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

/**
 * Tooltips with a saved translation that players do not see yet and the publish digest cannot
 * tell: it hashes the English text for a language that is published in English, and for one that
 * the older rule would publish in English. The publisher compares the texts themselves.
 */
function unseenTranslations({ bundle }: EditorData): ReadonlySet<number> {
  const unseen = new Set<number>();
  if (!bundle.translationAge) return unseen;
  for (const [key, rows] of Object.entries(bundle.translationPublish?.lanes ?? {})) {
    const lang = key as Lang;
    for (const row of rows ?? []) {
      const tooltip = row.kind === 'tooltip' && bundle.tooltips[row.hash];
      if (
        tooltip &&
        row.status === 'ready' &&
        (bundle.translationAge.english[tooltip.hash]?.includes(lang) ||
          digestShowsEnglish(tooltip, lang))
      )
        unseen.add(tooltip.hash);
    }
  }
  return unseen;
}

export function toggleSelection(selected: ReadonlySet<number>, hash: number): Set<number> {
  const next = new Set(selected);
  if (!next.delete(hash)) next.add(hash);
  return next;
}

/** What a publish does to the perks that wait for this entry. */
export function joinedNote({ joined = [], inactiveChange }: PendingTooltip, data: EditorData) {
  const perks = new Intl.ListFormat('en').format(
    joined.map((hash) => `${data.items[hash]?.name ?? 'Tooltip'} (${hash})`),
  );
  if (inactiveChange === 'remove') return `Publishing this also removes ${perks} from the apps.`;
  // This entry's published removal took their own text out of the apps, even where the bundle
  // still has a marker for it.
  const own =
    inactiveChange !== 'restore' && joined.every((hash) => data.bundle.pushed[hash] !== undefined);
  return `Apps then show this text for ${perks} too${
    own ? `, instead of ${joined.length === 1 ? 'its' : 'their'} own` : ''
  }.`;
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

/** Prepare the same acknowledged snapshot as Review before the route opens; undefined when outdated. */
export async function prepareReviewQueue(data: EditorData): Promise<PendingTooltip[] | undefined> {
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
  ) {
    publishSidebar(settledFolds(entries));
    return entries;
  }
}

// Prepare every saved snapshot equally, independent of the next workspace destination.
if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
  let queued = false;
  let ahead: AbortController | undefined;
  const canWarm = () => {
    const role = useAuthStore.getState().user?.role;
    return allowBackgroundCode() && (role === 'editor' || role === 'maintainer');
  };
  const warm = () => {
    ahead?.abort();
    if (!canWarm()) return;
    // Initialize code while the bundle/catalogue are still loading, without sending data. In
    // Safari it would slow that loading down: there it starts with the rows below.
    try {
      if (knowsIdle()) prepareFingerprintWorker();
    } catch {
      return;
    }
    if (queued || !useDataStore.getState().data) return;
    // Let the active workspace render when data arrives. Review prepares on demand if opened
    // before this idle callback, and both paths share the same pending result.
    queued = true;
    onIdle(() => {
      queued = false;
      const data = useDataStore.getState().data;
      // While a stylesheet loads, Safari gives the list no height: Review would open with a wrong row.
      if (!knowsIdle() && canWarm()) preloadSubviews(useAuthStore.getState().user);
      if (data && canWarm())
        void prepareReviewQueue(data)
          .then(async (entries) => {
            // The rows are checked against the Compendium copies: their arrival starts this again.
            if (!entries || !copiesReady(useDataStore.getState())) return;
            // A session change can prepare the same data twice.
            ahead?.abort();
            const { signal } = (ahead = new AbortController());
            const { pageRests, readAhead } = await import('./readAhead');
            await pageRests(signal);
            readAhead(entries, data, signal);
          })
          .catch(() => {});
    });
  };
  useDataStore.subscribe((state, previous) => {
    if (state.data !== previous.data || state.copies !== previous.copies) warm();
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
