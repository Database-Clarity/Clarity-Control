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
  tooltipSnapshot?: Pick<Bundle, 'sourceCommit' | 'tooltips'>;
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
  /** `background`: keep the current data and status while the new data loads (needs data). */
  load(options?: { background?: boolean }): Promise<void>;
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
  async load(options) {
    if (get().status === 'loading' || get().refreshing) return;
    const background = !!options?.background && get().status === 'ready' && !!get().data;
    set(background ? { refreshing: true } : { status: 'loading', error: null });
    try {
      // The conflicts file is small; it loads alongside, and is awaited only when picks need it.
      const conflicts = sharedSandboxConflicts();
      // Only a head start for the finder: without it the finder groups the data when it renders.
      const navigation = import('../features/navigation/catalog').catch(() => undefined);
      // Entry marks come from the Worker once the sign-in is known; the data never waits for them.
      void useMarksStore.getState().load();
      const [catalog, bundle] = await Promise.all([loadGenerator(), loadBundle()]);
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
      // the finder's grouping of the catalog here, and the first render of the data after `set`.
      const prepare = (await navigation)?.prepareNavigationGroups;
      await nextTask();
      const overlay = savedOverlayVersion();
      let data = assemble();
      prepare?.(data);
      await nextTask();
      // A save that finished meanwhile still shows (the finder then groups this data itself).
      if (savedOverlayVersion() !== overlay) data = assemble();
      set({ status: 'ready', data, refreshing: false });
    } catch (error) {
      set({ status: 'error', error: errorMessage(error), refreshing: false });
    }
  },
}));

/**
 * A saved removal shows at once, with the document the server stored, and survives in-app data
 * reloads (the saved overlay) until the published bundle has caught up.
 */
export function applyGroupRemoval(
  { config, head, tooltip }: AliasGroupsResponse,
  member: number,
): void {
  rememberSavedAliasGroups(config, head, member);
  if (tooltip) rememberSaved([tooltip], [], Date.now(), undefined, head);
  useDataStore.setState((state) => {
    if (!state.data) return {};
    // Never through the overlay: the loaded data already holds it, so it would look caught up.
    const { tooltips, pushed, ...loaded } = state.data.bundle;
    const bundle = {
      ...loaded,
      aliasGroups: config,
      tooltips: tooltip ? { ...tooltips, [member]: tooltip } : tooltips,
      pushed: Object.fromEntries(
        Object.entries(pushed).filter(([hash]) => hash !== String(member)),
      ),
    };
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
