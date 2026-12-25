import { create } from 'zustand';
import {
  hasSandboxTargets,
  composeAliases,
  type AliasGroupIssue,
  type AliasGroupsResponse,
  type Aliases,
  type SandboxConflicts,
  type SandboxPointers,
  type InactiveMoves,
  type Tooltip,
} from '@clarity/core';
import { loadGenerator, loadSandboxConflicts } from '../services/generator';
import { loadBundle, type Bundle } from '../services/bundle';
import { manifestFactsLoaded } from '../features/compendium/manifestFacts';
import { loadSymbols, showSymbols } from '../features/preview/loadSymbols';
import { completeBundle, fetchCopies, fillCopies } from '../services/compendiumCopies';
import { checkDataVersion } from '../services/dataVersion';
import { errorMessage } from '../services/http';
import {
  applySavedOverlay,
  rememberSaved,
  rememberSavedAliasGroups,
  savedOverlayVersion,
  savedTooltipCommit,
} from './savedOverlay';
import { useMarksStore } from '../features/marks/store';

export type Catalog = Awaited<ReturnType<typeof loadGenerator>>;
export interface EditorData extends Catalog {
  bundle: Bundle;
  /** The fetched snapshot, before pending local saves are overlaid on its tooltips. */
  tooltipSnapshot?: Pick<Bundle, 'sourceCommit' | 'tooltips' | 'globals' | 'aliasGroups'>;
  /** The fetched usage inputs before local saves and alias changes. */
  bundledUsageInputs?: { bundle: Bundle; aliases: Aliases; items: Catalog['items'] };
  /**
   * The generator's own aliases; `aliases` composes these, accepted groups, and sandbox picks,
   * exactly what push and publish digest and export with. Absent in
   * fixtures that build EditorData by hand (then `aliases` is the generator's).
   */
  generatorAliases?: Aliases;
  /** The generator's shared sandbox perks, once loaded. */
  sandboxConflicts?: SandboxConflicts;
  /** Persisted decisions that no longer match current generator facts. */
  aliasGroupIssues?: AliasGroupIssue[];
}

export function tooltipSourceCommit(data: EditorData, tooltip: Tooltip): string | undefined {
  const snapshot = data.tooltipSnapshot ?? data.bundle;
  return (
    savedTooltipCommit(tooltip) ??
    (snapshot.tooltips[tooltip.hash] === tooltip ? snapshot.sourceCommit : undefined)
  );
}
interface DataState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  data: EditorData | null;
  error: string | null;
  /** A background reload (Review's Refresh) is running; the loaded data stays on screen. */
  refreshing: boolean;
  /**
   * The Compendium copies (link snapshots), which load after the data. Until 'ready', links can
   * hold a stand-in (services/pendingCopy.ts): text is complete, and Compendium data is not.
   */
  copies: 'ready' | 'loading' | 'failed';
  /** The last background reload got data without its Compendium copies; the older data stays. */
  refreshFailed: boolean;
  /**
   * `background`: keep the current data and status while the new data loads (needs data).
   * `fresh`: ask past GitHub's cache, and keep what is loaded when that fails.
   */
  load(options?: { background?: boolean; fresh?: boolean }): Promise<void>;
}

/**
 * Compose groups from this tooltip snapshot before picks, including every pick refresh.
 * Without groups or an active pick, preserve the generator alias object and existing digests.
 */
export function withSandboxPicks(
  data: EditorData,
  pointers: SandboxPointers | undefined,
  conflicts = data.sandboxConflicts,
): EditorData {
  const generatorAliases = data.generatorAliases ?? data.aliases;
  if (
    data.bundle.aliasGroups &&
    !conflicts &&
    Object.keys(data.bundle.aliasGroups.groups).length > 0
  )
    throw new Error('Cannot load alias groups: sandbox conflicts unavailable');
  const { aliases, issues } = composeAliases(
    generatorAliases,
    data.bundle.aliasGroups,
    data.items,
    conflicts,
    conflicts ? pointers : undefined,
  );
  return {
    ...data,
    aliases,
    generatorAliases,
    aliasGroupIssues: issues,
    ...(conflicts ? { sandboxConflicts: conflicts } : {}),
    bundle: { ...data.bundle, sandboxPointers: pointers },
  };
}

let conflictsRequest: Promise<SandboxConflicts | undefined> | undefined;
/**
 * One request per session for the generator's shared sandbox perks, reused by the worklist; a
 * failure resolves undefined (picks then stay unapplied, and a push is refused as changed).
 */
export function sharedSandboxConflicts(): Promise<SandboxConflicts | undefined> {
  conflictsRequest ??= Promise.resolve()
    .then(() => loadSandboxConflicts())
    .catch(() => {
      conflictsRequest = undefined;
      return undefined;
    });
  return conflictsRequest;
}

/**
 * Resolves in a new task. A MessageChannel message is used rather than a timer, which a
 * background tab would throttle to a second or more.
 */
function nextTask(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return Promise.resolve();
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(undefined);
  });
}

export const useDataStore = create<DataState>((set, get) => ({
  status: 'idle',
  data: null,
  error: null,
  refreshing: false,
  copies: 'ready',
  refreshFailed: false,
  async load(options) {
    if (get().status === 'loading' || get().refreshing) return;
    // The stale file GitHub can serve may be why the copies did not match: ask past its cache.
    const fresh = options?.fresh || get().refreshFailed;
    const background = !!options?.background && get().status === 'ready' && !!get().data;
    set({
      refreshFailed: false,
      ...(background ? { refreshing: true } : { status: 'loading', error: null }),
    });
    try {
      // The conflicts file is small; it loads alongside, and is awaited only when picks need it.
      const conflicts = sharedSandboxConflicts();
      // Only a head start for the finder: without it the finder groups the data when it renders.
      const navigation = import('../features/navigation/catalog').catch(() => undefined);
      // Entry marks come from the Worker once the sign-in is known; the data never waits for them.
      void useMarksStore.getState().load();
      loadSymbols('beside data');
      const [catalog, bundle] = await Promise.all([
        loadGenerator(),
        loadBundle(undefined, fresh),
        manifestFactsLoaded(),
      ]);
      loadSymbols('after data');
      checkDataVersion(bundle.dataVersion);
      // The first data shows without its Compendium copies. Later data waits for them, so views
      // that have them never lose them again.
      if (copiesReady(get()))
        try {
          await completeBundle(bundle);
        } catch {
          if (background) return set({ refreshing: false, refreshFailed: true });
          // Nothing is on screen to keep: show this data, and load its copies as the first time.
        }
      const picks =
        hasSandboxTargets(bundle.sandboxPointers) || bundle.aliasGroups
          ? await conflicts
          : undefined;
      const assemble = (): EditorData => {
        const savedBundle = applySavedOverlay(bundle);
        // Loaded markers are shared by Review snapshots. Replacements get a new map.
        Object.freeze(savedBundle.pushed);
        const base: EditorData = {
          ...catalog,
          generatorAliases: catalog.aliases,
          bundle: savedBundle,
          tooltipSnapshot: bundle,
        };
        const data =
          hasSandboxTargets(bundle.sandboxPointers) || bundle.aliasGroups
            ? withSandboxPicks(base, bundle.sandboxPointers, picks)
            : base;
        if (bundle.globals)
          data.bundledUsageInputs = { bundle, aliases: data.aliases, items: data.items };
        return data;
      };
      // Landing work is split into tasks so that none runs long: the responses' parsing above,
      // the aliases, the finder's grouping of the catalog, and the first render of the data after `set`.
      const prepare = (await navigation)?.prepareNavigationGroups;
      await nextTask();
      const overlay = savedOverlayVersion();
      let data = assemble();
      await nextTask();
      prepare?.(data);
      await nextTask();
      // A save that finished meanwhile still shows (the finder then groups this data itself).
      if (savedOverlayVersion() !== overlay) data = assemble();
      const complete = fillCopies(Object.values(bundle.tooltips));
      const copies = complete ? 'ready' : get().copies === 'failed' ? 'failed' : 'loading';
      showSymbols();
      set({ status: 'ready', data, refreshing: false, copies });
      if (!complete) void loadCopies();
    } catch (error) {
      if (options?.fresh && background) set({ refreshing: false });
      else set({ status: 'error', error: errorMessage(error), refreshing: false });
    }
  },
}));

/**
 * The data is here and its tooltips hold their Compendium copies. A later reload that fails
 * (status 'error') keeps both, so the status says nothing about them.
 */
export const copiesReady = ({ data, copies }: Pick<DataState, 'data' | 'copies'>): boolean =>
  !!data && copies === 'ready';

let wake: (() => void) | undefined;
let loadingCopies = false;
/** Brings the copies in behind the data, retrying until they are all here. */
async function loadCopies(): Promise<void> {
  if (loadingCopies) return;
  loadingCopies = true;
  const { getState, setState } = useDataStore;
  for (let attempt = 0; getState().copies !== 'ready'; attempt++) {
    if (attempt > 0) {
      const delay = [1_000, 3_000][attempt - 1] ?? 30_000;
      if (attempt > 2) setState({ copies: 'failed' });
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delay);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
    const { data } = getState();
    const filled = () => {
      const snapshot = getState().data?.tooltipSnapshot;
      return !!snapshot && fillCopies(Object.values(snapshot.tooltips));
    };
    try {
      await fetchCopies(data!.bundle.sourceCommit, attempt > 0);
      if (filled()) setState({ copies: 'ready' });
      // The copies belong to another commit and lack one this data names: take both again.
      else if (attempt > 0) await getState().load({ background: true, fresh: true });
    } catch {
      // Offline, or the file is not there: the next attempt asks again.
    }
  }
  wake = undefined;
  loadingCopies = false;
}

/** Asks for the copies again now, instead of at the next automatic attempt. */
export function retryCopies(): void {
  if (useDataStore.getState().copies !== 'failed') return;
  useDataStore.setState({ copies: 'loading' });
  wake?.();
}

/**
 * Resolves once the loaded tooltips hold their Compendium copies, and rejects when those do not
 * load (they are still retried). Whatever reads, compares, or saves a copy waits here.
 */
export function whenCopiesReady(): Promise<void> {
  const here = (state: DataState) => state.status === 'idle' || copiesReady(state);
  if (here(useDataStore.getState())) return Promise.resolve();
  retryCopies();
  return new Promise((resolve, reject) => {
    const stop = useDataStore.subscribe((state) => {
      if (here(state)) resolve();
      else if (state.copies === 'failed')
        reject(new Error('The saved Compendium copies could not be loaded'));
      else return;
      stop();
    });
  });
}

/**
 * A saved removal shows at once, with the document the server stored, and survives in-app data
 * reloads (the saved overlay) until the published bundle has caught up.
 */
export function applyGroupRemoval(
  { config, head, tooltip }: AliasGroupsResponse,
  member: number,
): void {
  // A perk with its own saved text, or one joined by hand, keeps its publish marker, as on the
  // server.
  const before = useDataStore.getState().data?.bundle;
  const own = !!before?.tooltips[member] || !!before?.aliasGroups?.joined?.[member];
  rememberSavedAliasGroups(config, head, [member], own ? [] : [member]);
  if (tooltip) rememberSaved([tooltip], [], Date.now(), undefined, head);
  useDataStore.setState((state) => {
    if (!state.data) return {};
    // Never through the overlay: the loaded data already holds it, so it would look caught up.
    const { tooltips, pushed, ...loaded } = state.data.bundle;
    const bundle = {
      ...loaded,
      aliasGroups: config,
      tooltips: tooltip ? { ...tooltips, [member]: tooltip } : tooltips,
      pushed: own
        ? pushed
        : Object.fromEntries(Object.entries(pushed).filter(([hash]) => hash !== String(member))),
    };
    return { data: withSandboxPicks({ ...state.data, bundle }, bundle.sandboxPointers) };
  });
}

/** A saved join shows at once: the joined perks have no file of their own any more. */
export function applyGroupJoin({ config, head }: AliasGroupsResponse, members: number[]): void {
  rememberSavedAliasGroups(config, head, members);
  rememberSaved([], members, Date.now(), undefined, head);
  useDataStore.setState((state) => {
    if (!state.data) return {};
    const tooltips = { ...state.data.bundle.tooltips };
    for (const hash of members) delete tooltips[hash];
    const bundle = { ...state.data.bundle, aliasGroups: config, tooltips };
    return { data: withSandboxPicks({ ...state.data, bundle }, bundle.sandboxPointers) };
  });
}

/** A move changes listing and review state immediately; saved tooltip text is untouched. */
export function applyInactiveMoves(moves: InactiveMoves): void {
  useDataStore.setState((state) =>
    state.data
      ? {
          data: { ...state.data, bundle: { ...state.data.bundle, inactiveMoves: moves } },
        }
      : {},
  );
}
