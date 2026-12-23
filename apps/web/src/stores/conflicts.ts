import { useMemo } from 'react';
import { create } from 'zustand';
import { z } from 'zod';
import {
  globalIdSchema,
  globalRecordSchema,
  hashSchema,
  merge3,
  tooltipSchema,
  type GlobalRecord,
  type Tooltip,
} from '@clarity/core';
import type { Change, SaveConflict } from '../services/api';
import {
  changeKey,
  draftKey,
  isGlobalKey,
  newGlobalBase,
  newGlobalId,
  type DraftKey,
} from '../services/draftKeys';
import { withSavedGlobals } from '../services/globalDrafts';
import { replaceDraftAt } from '../services/save/drafts';
import { fieldValue, setField } from '../features/conflicts/reducer';
import {
  commonStart,
  isTextField,
  rebaseConflict,
  reconcileDrafts,
} from '../features/conflicts/rebase';
import { markersIn, openConflicts, type ConflictSummary } from '../features/conflicts/summary';
import { useDataStore } from './data';
import { useDraftStore } from './drafts';
import { rememberSaved, rememberSavedGlobal } from './savedOverlay';
import {
  pendingDraft,
  retainedRevisions,
  sameDraftContent,
  type Drafts,
} from '../services/draftStorage';

/**
 * Save conflicts being resolved inline. The text lives in the drafts themselves (marker blocks
 * the editor resolves), so a reload keeps it; this store holds what the markers cannot: the
 * common ancestor and both sides for the Compare view, and the non-text fields (`$exists`, a
 * Compendium link, the category…) that still need a choice. It is saved on this device per
 * account, like the drafts, so a reload does not turn an open question into "mine wins".
 */
export const sessionSchema = z.object({
  hash: hashSchema,
  /** The stable ID when this is a global, and the record its `head` was read from. */
  global: globalIdSchema.optional(),
  entry: globalRecordSchema.nullable().optional(),
  base: tooltipSchema.nullable(),
  head: tooltipSchema.nullable(),
  mine: tooltipSchema,
  /** Non-text fields: the choice once made, null while open. */
  rows: z.record(z.string(), z.enum(['mine', 'theirs']).nullable()),
  /** Published only once the draft write settles. Absent on legacy sessions. */
  storedAt: z.number().finite().optional(),
  /** Server time of the rejected save (its Date header), dating `head` for the saved overlay. */
  serverAt: z.number().finite().positive().optional(),
  headCommit: z.string().optional(),
});
export type ConflictSession = z.infer<typeof sessionSchema>;
export type RowChoice = 'mine' | 'theirs';

export const conflictsKey = (scope: string) => `clarity-conflicts:v1:${scope}`;
export const conflictSessionKey = (scope: string, key: DraftKey) =>
  `clarity-conflicts:v2:${scope}:${key}`;

export interface BeginResult {
  /** Marker blocks written, rows rebased, texts that merged without a conflict, open rows. */
  markers: number;
  tooltips: number;
  /** How many of `tooltips` are globals. */
  globals?: number;
  merged: number;
  rows: number;
  /** How many of `tooltips` have another draft now than the save sent, and stay as they are. */
  otherTab?: number;
}

export interface ConflictDeps {
  drafts: typeof useDraftStore;
  storage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'> | undefined;
  /**
   * Makes the server's version (null: none) the one the editor shows as saved. `serverAt` is the
   * server's clock when it reported that version; absent, the browser clock dates it.
   */
  applyHead(hash: number, head: Tooltip | null, serverAt?: number, headCommit?: string): void;
  /** The same for a global: its record, which carries a removal too. */
  applyGlobal(entry: GlobalRecord, headCommit?: string): void;
}

export interface ConflictState {
  scope: string | null;
  sessions: Record<DraftKey, ConflictSession>;
  /**
   * Rebases the drafts of a rejected save on the server's versions and opens the resolution.
   * `submitted`: the drafts that save sent, none for a change that never was one (Drift's Mark
   * reviewed). One that is different by now, here or in another tab, stays as it is, and the next
   * save compares it again.
   */
  begin(
    conflicts: SaveConflict[],
    kept?: Change[],
    serverAt?: number,
    submitted?: Drafts,
  ): BeginResult;
  /** Answers a row. Returns the draft's new key when keeping mine moved it to another global. */
  choose(key: DraftKey, field: string, choice: RowChoice): DraftKey | undefined;
  /** Merges in what another tab stored for the same account (after Reload). */
  refresh(): void;
  /**
   * Answers "another tab changed the same tooltips" with Reload: merges both versions, with a
   * marker block or a row to choose for every part both changed.
   */
  reload(): Promise<void>;
  /** Open conflicts of every tooltip, in hash order. */
  open(): ConflictSummary[];
  start(): () => void;
}

function readSessions(
  storage: ReturnType<ConflictDeps['storage']>,
  scope: string,
): Record<DraftKey, ConflictSession> {
  const sessions: Record<DraftKey, ConflictSession> = {};
  try {
    if (!storage) return sessions;
    // Migrate the old account snapshot once. New writes are isolated by tooltip, so two tabs
    // cannot replace each other's session sets, even when their writes overlap.
    try {
      const raw = storage.getItem(conflictsKey(scope));
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const value of Object.values(parsed)) {
          const result = sessionSchema.safeParse(value);
          if (!result.success) continue;
          const key = conflictSessionKey(scope, changeKey(result.data));
          if (!storage.getItem(key)) storage.setItem(key, JSON.stringify(result.data));
        }
      }
      storage.removeItem(conflictsKey(scope));
    } catch {
      // A damaged legacy snapshot or failed migration must not hide newer sessions.
    }
    const prefix = `clarity-conflicts:v2:${scope}:`;
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!key?.startsWith(prefix)) continue;
      try {
        const result = sessionSchema.safeParse(JSON.parse(storage.getItem(key) ?? 'null'));
        if (result.success && key === conflictSessionKey(scope, changeKey(result.data)))
          sessions[changeKey(result.data)] = result.data;
      } catch {
        // An unreadable session must not hide other tooltips' conflicts.
      }
    }
  } catch {
    // An unreadable copy starts empty; the marker blocks in the drafts are untouched.
  }
  return sessions;
}

/** Unresolved non-text rows per tooltip. */
export function rowCounts(
  sessions: Readonly<Record<DraftKey, ConflictSession>>,
): Record<DraftKey, number> {
  const counts: Record<DraftKey, number> = {};
  for (const session of Object.values(sessions)) {
    const open = Object.values(session.rows).filter((choice) => choice === null).length;
    if (open > 0) counts[changeKey(session)] = open;
  }
  return counts;
}

export function createConflictStore(deps: ConflictDeps) {
  return create<ConflictState>((set, get) => {
    const observedDrafts = new Set<DraftKey>();
    // Only unpersisted local edits survive a refresh when their key is absent from storage.
    const dirtySessions = new Set<DraftKey>();
    /** Conflicts that were opened or worked on in this tab, not only brought in from another. */
    const workedOn = new Set<DraftKey>();
    /** Opens what Reload could not merge, as soon as the merged drafts are here. */
    let openMerged: (() => void) | undefined;
    /** The last `previousAccountError` about choices that are not stored. */
    let choicesError: string | null = null;
    const parked = new Map<
      string,
      {
        sessions: Record<DraftKey, ConflictSession>;
        dirty: Set<DraftKey>;
        drafts: Drafts;
      }
    >();
    function publish(
      scope: string,
      sessions: Record<DraftKey, ConflictSession>,
      dirty: Set<DraftKey>,
    ) {
      const storage = deps.storage();
      if (!storage) throw new Error('Conflict storage is unavailable');
      for (const hash of dirty) {
        const session = sessions[hash];
        if (session) {
          const published = { ...session, storedAt: Date.now() };
          storage.setItem(conflictSessionKey(scope, hash), JSON.stringify(published));
          sessions[hash] = published;
        } else storage.removeItem(conflictSessionKey(scope, hash));
        dirty.delete(hash);
      }
    }
    /** The browser warns while an account's choices are not stored, and no longer. */
    function choicesStored() {
      if (parked.size || dirtySessions.size || !choicesError) return;
      if (deps.drafts.getState().previousAccountError === choicesError)
        deps.drafts.setState({ previousAccountError: null });
      choicesError = null;
    }
    function reportChoices(reason: string | null | undefined) {
      choicesError = `Conflict choices for your previous account were NOT stored. ${reason ?? ''} Keep this tab open, sign back in to that account, and retry draft storage.`;
      deps.drafts.setState({ previousAccountError: choicesError });
    }
    function persist() {
      const { scope } = get();
      if (scope === null) return;
      const { pending, error } = deps.drafts.getState();
      for (const hash of dirtySessions) {
        const session = get().sessions[hash];
        // Do not expose a session before another tab can read its draft from IndexedDB.
        if (session && (pending > 0 || error)) continue;
        try {
          const storage = deps.storage();
          if (!storage) continue;
          if (session) {
            const published = { ...session, storedAt: Date.now() };
            storage.setItem(conflictSessionKey(scope, hash), JSON.stringify(published));
            set({ sessions: { ...get().sessions, [hash]: published } });
          } else storage.removeItem(conflictSessionKey(scope, hash));
          dirtySessions.delete(hash);
        } catch {
          // Keep failed local edits in memory, including through a refresh.
        }
      }
      choicesStored();
    }
    function commit(sessions: Record<DraftKey, ConflictSession>) {
      const previous = get().sessions;
      set({ sessions });
      for (const key of new Set([...Object.keys(previous), ...Object.keys(sessions)])) {
        if (previous[key] !== sessions[key]) dirtySessions.add(draftKey(key));
      }
      persist();
    }
    const unresolvedRows = (session: ConflictSession) =>
      Object.values(session.rows).filter((choice) => choice === null).length;
    /** Forgets a conflict that is over, and remembers one that is worked on `here`. */
    function noteConflict(key: DraftKey, here: boolean) {
      const draft = deps.drafts.getState().drafts[key];
      const session = get().sessions[key];
      const open =
        !!draft &&
        ((!!session && unresolvedRows(session) > 0) ||
          Object.keys(markersIn(draft.next)).length > 0);
      if (!open) workedOn.delete(key);
      else if (here) workedOn.add(key);
    }
    /** Drops sessions whose conflict is over: no marker blocks, no open rows, or no draft left. */
    function prune(only?: DraftKey) {
      const { sessions } = get();
      const { drafts, pending, external, readStartedAt } = deps.drafts.getState();
      let next = sessions;
      for (const session of Object.values(sessions)) {
        const key = changeKey(session);
        if (only !== undefined && key !== only) continue;
        const draft = drafts[key];
        // Our pending/external flags cannot describe another tab's writes. A snapshot
        // read before publication cannot prove that an imported session is finished.
        if (
          !observedDrafts.has(key) &&
          (pending > 0 ||
            external ||
            (session.storedAt !== undefined && readStartedAt <= session.storedAt))
        )
          continue;
        const done =
          !draft ||
          (unresolvedRows(session) === 0 && Object.keys(markersIn(draft.next)).length === 0);
        if (!done) continue;
        if (next === sessions) next = { ...sessions };
        delete next[key];
      }
      if (next !== sessions) commit(next);
    }

    function refreshSessions(only?: DraftKey) {
      const { scope } = get();
      if (scope === null) return;
      const stored = readSessions(deps.storage(), scope);
      // Storage is authoritative for deletions. Only local edits not yet stored are kept.
      const sessions: Record<DraftKey, ConflictSession> = {};
      for (const [key, session] of Object.entries(get().sessions)) {
        if (only !== undefined && key !== String(only)) {
          sessions[key] = session;
          continue;
        }
        if (dirtySessions.has(draftKey(key))) sessions[key] = session;
        else if (stored[key]?.storedAt !== session.storedAt) observedDrafts.delete(draftKey(key));
      }
      for (const [key, session] of Object.entries(stored)) {
        if (only !== undefined && key !== String(only)) continue;
        const mine = get().sessions[key];
        if (!mine) {
          sessions[key] = session;
          continue;
        }
        const rows = { ...session.rows };
        for (const [field, choice] of Object.entries(mine.rows))
          if (choice !== null || !(field in rows)) rows[field] = choice;
        sessions[key] = { ...mine, rows, storedAt: session.storedAt };
      }
      // Reading another tab's sessions is not a local edit and must not write them back.
      set({ sessions });
      prune(only);
    }

    /** Shows the server's version of a conflicting row as the saved one. */
    function applyHead(
      row: Pick<ConflictSession, 'hash' | 'head' | 'entry' | 'global' | 'headCommit'>,
      serverAt?: number,
    ) {
      if (!row.global) deps.applyHead(row.hash, row.head, serverAt, row.headCommit);
      else if (row.entry) deps.applyGlobal(row.entry, row.headCommit);
    }

    return {
      scope: null,
      sessions: {},
      begin(rejected, kept = [], serverAt, submitted) {
        const sessions = { ...get().sessions };
        const result: BeginResult = { markers: 0, tooltips: 0, merged: 0, rows: 0 };
        const drafts = deps.drafts.getState();
        const asSent = (change: { hash: number; global?: string }) => {
          const sent = submitted?.[changeKey(change)];
          const now = drafts.drafts[changeKey(change)];
          return !submitted || (sent ? !!now && sameDraftContent(now, sent) : !now);
        };
        const conflicts = rejected.filter(asSent);
        const otherTab = rejected.length - conflicts.length;
        if (otherTab) {
          result.otherTab = result.tooltips = otherTab;
          const globals = rejected.filter((row) => row.global && !asSent(row)).length;
          if (globals) result.globals = globals;
        }
        for (const conflict of conflicts) {
          const { hash, head, base, next } = conflict;
          const key = changeKey(conflict);
          // Even an identical rebase counts as observed: replaceDraft may remove its draft.
          observedDrafts.add(key);
          const rebased = rebaseConflict(conflict);
          const rows: Record<string, null> = {};
          if (rebased) {
            replaceDraftAt(
              deps.drafts,
              String(key),
              rebased.base,
              rebased.next,
              true,
              conflict.translationRevisions &&
                (conflict.base
                  ? (retainedRevisions(
                      conflict.translationRevisions,
                      conflict.base,
                      rebased.next,
                    ) ?? {})
                  : {}),
            );
            applyHead(conflict, serverAt);
            result.markers += rebased.markers;
            result.merged += rebased.mergedLanguages.length;
            for (const field of rebased.rows) rows[field] = null;
          } else {
            // The tooltip exists on one side only: keep my draft and ask what to do with it.
            if (!drafts.drafts[key])
              drafts.updateDraftsAt([
                { key: String(key), base: base ?? head ?? next, update: () => next },
              ]);
            if (head) applyHead(conflict, serverAt);
            rows['$exists'] = null;
          }
          result.rows += Object.keys(rows).length;
          result.tooltips++;
          if (conflict.global) result.globals = (result.globals ?? 0) + 1;
          sessions[key] = {
            hash,
            ...(conflict.global && { global: conflict.global, entry: conflict.entry ?? null }),
            base,
            head,
            mine: next,
            rows,
            ...(serverAt === undefined ? {} : { serverAt }),
            ...(conflict.headCommit && { headCommit: conflict.headCommit }),
          };
        }
        // Changes made through a one-shot review (Compendium link, drift) were never drafts:
        // keep the ones that did not conflict, so closing the review loses nothing.
        for (const change of kept) {
          const current = deps.drafts.getState();
          const key = changeKey(change);
          if (current.drafts[key] || !asSent(change)) continue;
          // A new tooltip has no server ancestor. Keep its complete snapshot as a draft;
          // openDraftSaveReview restores the null API base from its absence in saved data.
          deps.drafts.setState({
            drafts: {
              ...current.drafts,
              [key]: {
                base: change.base ?? newGlobalBase(change.hash),
                next: change.next,
                ...(change.translationRevisions && {
                  translationRevisions: change.translationRevisions,
                }),
              },
            },
          });
          current.retry();
        }
        commit(sessions);
        for (const conflict of conflicts) noteConflict(changeKey(conflict), true);
        prune();
        return result;
      },
      choose(key, field, choice) {
        // A stale Compare view must not answer a question already resolved in another tab.
        refreshSessions(key);
        const session = get().sessions[key];
        if (!session || !(field in session.rows)) return;
        observedDrafts.add(key);
        const draftStore = deps.drafts.getState();
        const draft = draftStore.drafts[key];
        let moved: DraftKey | undefined;
        if (field === '$exists') {
          if (session.rows[field] !== null) return;
          if (session.head === null) {
            // Deleted on the server while I edited. Mine: bring it back (saved as a new tooltip).
            // Theirs: accept the deletion and let my draft go.
            // The server reported the deletion when the save was rejected, not now.
            applyHead(session, session.serverAt);
            if (session.global && choice === 'mine') {
              // A removed global's identity is gone for good: mine becomes a new global.
              const next = draft?.next ?? session.mine;
              moved = newGlobalId();
              draftStore.updateDraftsAt([
                { key: moved, base: newGlobalBase(session.hash), update: () => next },
              ]);
            }
            if (choice === 'theirs' || moved) draftStore.discard(key);
          } else if (choice === 'mine') {
            // They created it meanwhile. Mine: save on top of theirs.
            replaceDraftAt(
              deps.drafts,
              String(key),
              session.head,
              draft?.next ?? session.mine,
              true,
            );
          } else draftStore.discard(key);
        } else if (session.head) {
          const source = choice === 'theirs' ? session.head : session.mine;
          draftStore.updateDraftsAt([
            {
              key: String(key),
              base: session.head,
              update: (tooltip) => setField(tooltip, field, fieldValue(source, field)),
            },
          ]);
        }
        const current = get().sessions[key];
        if (!current) return moved;
        commit({
          ...get().sessions,
          [key]: { ...current, rows: { ...current.rows, [field]: choice } },
        });
        noteConflict(key, true);
        prune();
        return moved;
      },
      refresh() {
        refreshSessions();
      },
      async reload() {
        const openRows = (ancestor: Drafts, mine: Drafts, theirs: Drafts) => {
          const opened: Record<DraftKey, ConflictSession> = {};
          for (const id of Object.keys(mine)) {
            const drafts = [ancestor[id], mine[id], theirs[id]];
            // A link whose copy is still loading cannot be compared: reconcileDrafts picks one.
            const pending = drafts.some((draft) => draft && pendingDraft(draft));
            const [first, here, there] = drafts.map((draft) =>
              draft && pending
                ? {
                    ...draft,
                    base: { ...draft.base, compendium: undefined },
                    next: { ...draft.next, compendium: undefined },
                  }
                : draft,
            );
            if (!here || !there || sameDraftContent(here, there)) continue;
            const { origin: base, theirs: other, mine: next } = commonStart(first, here, there);
            const merged = merge3(base, other, next);
            if (merged.ok) continue;
            const key = draftKey(id);
            const { hash } = next;
            const session = get().sessions[key] ?? {
              hash,
              ...(isGlobalKey(key) && { global: key, entry: null }),
              base,
              head: other,
              mine: next,
              rows: {},
            };
            // Deleted on the server meanwhile: that question comes first.
            if (!session.head) continue;
            // A question that is already open keeps its other fields.
            const fields = merged.conflicts.map(({ field }) => field);
            const from = (tooltip: Tooltip, source: Tooltip) =>
              fields.reduce(
                (out, field) => setField(out, field, fieldValue(source, field)),
                tooltip,
              );
            const rows = fields.filter((field) => !isTextField(field));
            opened[key] = {
              ...session,
              base: from(session.base ?? base, base),
              head: from(session.head, other),
              mine: from(session.mine, next),
              rows: { ...session.rows, ...Object.fromEntries(rows.map((field) => [field, null])) },
            };
          }
          for (const id of Object.keys(opened)) observedDrafts.add(draftKey(id));
          commit({ ...get().sessions, ...opened });
          for (const id of Object.keys(opened)) noteConflict(draftKey(id), true);
        };
        await deps.drafts.getState().reloadFromStorage((ancestor, mine, theirs) => {
          const merged = reconcileDrafts(ancestor, mine, theirs);
          openMerged = () => openRows(ancestor, mine, theirs);
          return merged;
        });
      },
      open() {
        return openConflicts(deps.drafts.getState().drafts, rowCounts(get().sessions));
      },
      start() {
        let scope: string | null = null;
        const stopStored = deps.drafts.getState().onStored((owner, drafts) => {
          const account = owner ?? 'signed-out';
          const pending = parked.get(account);
          if (!pending) return;
          // Older writes cannot publish a session whose draft was changed again meanwhile.
          for (const key of pending.dirty) {
            const [then, now] = [pending.drafts[key], drafts[key]];
            if (then !== now && !(then && now && sameDraftContent(then, now))) return;
          }
          publish(account, pending.sessions, pending.dirty);
          parked.delete(account);
          choicesStored();
        });
        // A conflict a person works on here is not resolved or dropped from another tab without
        // asking. One that only came in from there follows it.
        const stopAsking = deps.drafts.getState().askAbout((key) => workedOn.has(draftKey(key)));
        const observe = (
          state: ReturnType<typeof deps.drafts.getState>,
          previous?: ReturnType<typeof deps.drafts.getState>,
        ) => {
          const owner = state.hydrated ? (state.owner ?? 'signed-out') : null;
          let failedPrevious = false;
          if (owner !== scope && scope !== null && dirtySessions.size > 0) {
            parked.set(scope, {
              sessions: { ...get().sessions },
              dirty: new Set(dirtySessions),
              drafts: previous?.drafts ?? state.drafts,
            });
            failedPrevious = (previous?.pending ?? 0) === 0;
          }
          if (!state.hydrated) {
            scope = null;
            observedDrafts.clear();
            dirtySessions.clear();
            workedOn.clear();
            set({ scope: null, sessions: {} });
            if (failedPrevious) reportChoices(previous?.error);
            return;
          }
          // Hydrated owners include the signed-out bucket, so this cannot be null.
          const account = owner!;
          let here = false;
          if (owner !== scope) {
            scope = account;
            observedDrafts.clear();
            dirtySessions.clear();
            const pending = parked.get(account);
            const sessions = readSessions(deps.storage(), account);
            if (pending) {
              for (const hash of pending.dirty) {
                dirtySessions.add(hash);
                if (pending.sessions[hash]) sessions[hash] = pending.sessions[hash]!;
                else delete sessions[hash];
              }
              parked.delete(account);
            }
            set({ scope: account, sessions });
          } else if (
            previous &&
            state.readRevision === previous.readRevision &&
            state.readStartedAt === previous.readStartedAt &&
            state.stored === previous.stored
          ) {
            // A local edit/discard can finish even an imported session. A storage reload
            // must instead prove freshness through its read start time above.
            here = true;
            for (const hash of Object.keys(get().sessions))
              if (state.drafts[hash] !== previous.drafts[hash]) observedDrafts.add(draftKey(hash));
          }
          if (
            previous &&
            (state.readRevision !== previous.readRevision ||
              state.readStartedAt !== previous.readStartedAt)
          )
            get().refresh();
          openMerged?.();
          openMerged = undefined;
          if (previous && state.drafts !== previous.drafts)
            for (const key of new Set([...Object.keys(state.drafts), ...workedOn].map(String)))
              if (state.drafts[key] !== previous.drafts[key]) noteConflict(draftKey(key), here);
          prune();
          persist();
          if (failedPrevious) reportChoices(previous?.error);
        };
        observe(deps.drafts.getState());
        const stopDrafts = deps.drafts.subscribe(observe);
        return () => {
          stopDrafts();
          stopStored();
          stopAsking();
        };
      },
    };
  });
}

/** Makes the server's version (null: deleted) the one the editor shows as saved. */
export function applyHeadToData(
  hash: number,
  head: Tooltip | null,
  serverAt?: number,
  headCommit?: string,
): void {
  if (head) rememberSaved([head], [], Date.now(), serverAt, headCommit);
  else rememberSaved([], [hash], Date.now(), serverAt);
  useDataStore.setState(({ data }) => {
    if (!data) return {};
    const tooltips = { ...data.bundle.tooltips };
    if (head) tooltips[hash] = head;
    else delete tooltips[hash];
    return { data: { ...data, bundle: { ...data.bundle, tooltips } } };
  });
}

/** The same for a global's record. */
export function applyGlobalToData(entry: GlobalRecord, headCommit?: string): void {
  rememberSavedGlobal(entry, headCommit);
  useDataStore.setState(({ data }) =>
    data ? { data: { ...data, bundle: withSavedGlobals(data.bundle, [entry]) } } : {},
  );
}

export const useConflictStore = createConflictStore({
  drafts: useDraftStore,
  storage() {
    try {
      return localStorage;
    } catch {
      return undefined;
    }
  },
  applyHead: applyHeadToData,
  applyGlobal: applyGlobalToData,
});

const conflictEvidence = new WeakMap<Drafts, WeakMap<ConflictState['sessions'], string>>();
function evidenceFor(drafts: Drafts, sessions: ConflictState['sessions']) {
  let bySession = conflictEvidence.get(drafts);
  if (!bySession) conflictEvidence.set(drafts, (bySession = new WeakMap()));
  let evidence = bySession.get(sessions);
  if (evidence === undefined) {
    evidence = JSON.stringify(openConflicts(drafts, rowCounts(sessions)));
    bySession.set(sessions, evidence);
  }
  return evidence;
}

/** Every tooltip with an open conflict (marker blocks in a draft, or a row to choose), live. */
export function useOpenConflicts(): ConflictSummary[] {
  const sessions = useConflictStore((state) => state.sessions);
  // Ordinary typing does not change conflict counts. Subscribe to the complete summary
  // evidence, rather than invalidating the shell and every conflict consumer per character.
  // Status, storage, and React snapshot notifications share the same immutable
  // draft/session evidence; repeated consumers must not rescan every language.
  const evidence = useDraftStore((state) => evidenceFor(state.drafts, sessions));
  return useMemo(() => JSON.parse(evidence) as ConflictSummary[], [evidence]);
}

/**
 * This tab and another one changed the same tooltips: everything that would write or save pauses
 * until the user answers Reload or Keep mine.
 */
export function usePausedForOtherTab(): boolean {
  return useDraftStore((state) => state.external);
}
