import { useMemo } from 'react';
import { create } from 'zustand';
import { resolveAlias, type Aliases } from '@clarity/core';
import type { CompendiumDecision } from '@clarity/core/marks';
import type { MarksView } from '@clarity/core/markRows';
import { apiUrl, type User } from '../../services/api';
import { errorMessage } from '../../services/http';
import { sessionToken } from '../../services/session';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import type { DecisionChange } from '../marks/optimistic';
import { useMarksStore } from '../marks/store';

/**
 * Maintainers' decisions about entries, shared with everyone:
 * - no-match: no Compendium row right now; ends by itself at a confident match
 * - not-needed: the entry needs no Compendium row
 */
export type SharedKind = CompendiumDecision['kind'];
export interface SharedDecision {
  kind: SharedKind;
  /** Unset until the save is acknowledged, and for signed-out visitors. */
  by?: number;
  at?: string;
}
export type SharedDecisions = ReadonlyMap<number, SharedDecision>;
type Saved = NonNullable<MarksView['compendium']>;
/** Hashes per request; larger sets are split. */
const batchSize = 200;

/** An entry grouped after its decision was made shows it on its main entry. */
function mainEntry(hash: number, aliases: Aliases | undefined) {
  try {
    return aliases ? resolveAlias(hash, aliases) : hash;
  } catch {
    return hash;
  }
}

type Pending = ReadonlyMap<number, SharedKind | null>;
const none: Pending = new Map();
interface SavesState {
  /** The account that made the pending decisions: no other one sees or writes them. */
  owner?: User['id'];
  /** Not yet acknowledged, by main entry: the decision, or null for a cleared one. */
  pending: Pending;
  error: string | null;
  set(hashes: readonly number[], kind: SharedKind | null): void;
  retry(): void;
  /** Gives up on decisions that could not be saved. */
  discard(): void;
}
const account = () => useAuthStore.getState().user?.id;

export const useSharedSaves = create<SavesState>((set, get) => ({
  pending: none,
  error: null,
  set(hashes, kind) {
    const owner = account();
    const pending = new Map(get().owner === owner ? get().pending : none);
    for (const hash of hashes) pending.set(hash, kind);
    set({ owner, pending, error: null });
    window.addEventListener('beforeunload', keepPage);
    void drain();
  },
  retry() {
    set({ error: null });
    void drain();
  },
  discard() {
    set({ pending: none, error: null });
  },
}));

/** This account's decisions the server has not acknowledged, and why not. */
export function useUnsaved() {
  const user = useAuthStore((state) => state.user?.id);
  const mine = useSharedSaves((state) => state.owner === user);
  const pending = useSharedSaves((state) => state.pending);
  const error = useSharedSaves((state) => state.error);
  return mine ? { pending, error } : { pending: none, error: null };
}

/** Leaving the page would lose decisions the server has not acknowledged: the browser asks first. */
function keepPage(event: BeforeUnloadEvent) {
  if (useSharedSaves.getState().pending.size) event.preventDefault();
  else window.removeEventListener('beforeunload', keepPage);
}

/**
 * The next request: the first pending decision's kind, for every entry that has it. Read again for
 * each attempt, so a decision undone meanwhile is never written.
 */
function nextBatch(pending: Pending): { entries: number[]; change: DecisionChange } {
  const kind: SharedKind | null = [...pending.values()][0];
  const entries = [...pending].flatMap(([hash, value]) => (value === kind ? [hash] : []));
  if (kind) {
    const hashes = entries.slice(0, batchSize);
    return { entries: hashes, change: { action: 'compendium-set', kind, hashes } };
  }
  // A clear removes every stored decision that shows on the entry, as stored right now.
  const aliases = useDataStore.getState().data?.aliases;
  const stored = new Map<number, number[]>();
  for (const key of Object.keys(useMarksStore.getState().marks.compendium ?? {}).map(Number)) {
    const main = mainEntry(key, aliases);
    stored.set(main, [...(stored.get(main) ?? []), key]);
  }
  const cleared: number[] = [];
  const hashes: number[] = [];
  for (const entry of entries) {
    const keys = stored.get(entry) ?? [];
    if (hashes.length && hashes.length + keys.length > batchSize) break;
    cleared.push(entry);
    hashes.push(...keys);
  }
  return { entries: cleared, change: { action: 'compendium-clear', hashes } };
}

let draining = false;
/** One request at a time; decisions made meanwhile join a later one. */
async function drain() {
  if (draining) return;
  draining = true;
  const { owner } = useSharedSaves.getState();
  const current = () => useSharedSaves.getState().owner === owner && signedInAs(owner);
  try {
    for (let attempt = 1; current() && useSharedSaves.getState().pending.size;) {
      try {
        await marksReady();
        if (!current() || !useSharedSaves.getState().pending.size) return;
        const { pending } = useSharedSaves.getState();
        const { entries, change } = nextBatch(pending);
        if (change.hashes.length) await useMarksStore.getState().save(change);
        if (!current()) return;
        const rest = new Map(useSharedSaves.getState().pending);
        for (const hash of entries) if (rest.get(hash) === pending.get(hash)) rest.delete(hash);
        useSharedSaves.setState({ pending: rest });
        attempt = 1;
      } catch (error) {
        // The actions are idempotent: after a failure the marks are read and written again.
        if (attempt++ < 3) await new Promise((resolve) => setTimeout(resolve, 400));
        else {
          if (current()) useSharedSaves.setState({ error: errorMessage(error) });
          return;
        }
      }
    }
  } finally {
    draining = false;
    const { owner: now, pending, error } = useSharedSaves.getState();
    // Another account decided something while this one's request was on its way.
    if (now !== owner) void drain();
    // Stopped by an account change: on this account's return, the notice offers Retry.
    else if (pending.size && !error)
      useSharedSaves.setState({ error: 'The sign-in changed before they were sent.' });
  }
}

/** The account is signed in, and a request sent now would carry its session. */
function signedInAs(owner: User['id'] | undefined) {
  const { user, token } = useAuthStore.getState();
  try {
    return !!user && user.id === owner && token !== null && token === sessionToken();
  } catch {
    return false;
  }
}

/** The marks as they are now, once no other save (the entry's marks popover) is on its way. */
async function marksReady() {
  if (useMarksStore.getState().saving)
    await new Promise<void>((resolve) => {
      const stop = useMarksStore.subscribe(({ saving }) => {
        if (saving) return;
        stop();
        resolve();
      });
    });
  if (useMarksStore.getState().writable) return;
  await useMarksStore.getState().reload();
  const { writable, error } = useMarksStore.getState();
  if (!writable) throw new Error(error ?? 'Marks unavailable; read-only.');
}

let merged: { saved?: Saved; pending?: Pending; aliases?: Aliases; value: SharedDecisions } = {
  value: new Map(),
};
/** The decisions as shown, by main entry: the saved ones with the unacknowledged ones applied. */
function mergeShared(
  saved: Saved | undefined,
  pending: Pending,
  aliases: Aliases | undefined,
): SharedDecisions {
  if (merged.saved === saved && merged.pending === pending && merged.aliases === aliases)
    return merged.value;
  const value = new Map<number, SharedDecision>();
  for (const [key, decision] of Object.entries(saved ?? {})) {
    const hash = Number(key);
    const main = mainEntry(hash, aliases);
    // The main entry's own decision outranks a grouped one's.
    if (main === hash || !saved![main]) value.set(main, decision);
  }
  for (const [hash, kind] of pending)
    if (kind) value.set(hash, { kind });
    else value.delete(hash);
  merged = { saved, pending, aliases, value };
  return value;
}

export function useSharedDecisions(): SharedDecisions {
  const saved = useMarksStore((state) => state.marks.compendium);
  const { pending } = useUnsaved();
  const aliases = useDataStore((state) => state.data?.aliases);
  return mergeShared(saved, pending, aliases);
}

/** The decisions are known, or known to be unavailable: before that, an entry may have one. */
export const useSharedDecisionsSettled = () =>
  useMarksStore((state) => state.ready || !!state.error);

/** Only a successful read can establish that a shipped approval has no shared override. */
export function useSharedDecisionSnapshot(): SharedDecisions | undefined {
  const ready = useMarksStore((state) => state.ready && !state.error);
  const saved = useMarksStore((state) => state.marks.compendium);
  const { pending } = useUnsaved();
  const aliases = useDataStore((state) => state.data?.aliases);
  return useMemo(() => {
    if (!ready) return;
    // An optimistic decline can hold an approval, but a clear must be acknowledged first.
    const holds = [...pending.values()].includes(null)
      ? new Map([...pending].filter(([, decision]) => decision !== null))
      : pending;
    return mergeShared(saved, holds, aliases);
  }, [ready, saved, pending, aliases]);
}

/** Only maintainers set or clear them, while the Worker accepts it; the Worker enforces the same. */
export function useCanShareDecisions(): boolean {
  return useAuthStore(
    ({ user }) => !!apiUrl && user?.role === 'maintainer' && user.compendiumDecisions === true,
  );
}

/** Why this account cannot change a decision that applies to everyone; undefined when it can. */
export function useWhyNotShared(): string | undefined {
  const can = useCanShareDecisions();
  const maintainer = useAuthStore((state) => !!apiUrl && state.user?.role === 'maintainer');
  if (can) return undefined;
  return maintainer
    ? 'Applies to everyone. Changing it is turned off for now.'
    : 'Applies to everyone. Only maintainers can change it.';
}
