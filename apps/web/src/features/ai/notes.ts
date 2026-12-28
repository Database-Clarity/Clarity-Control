import { create } from 'zustand';
import { z } from 'zod';
import { useDraftStore } from '../../stores/drafts';
import type { SourceLocation } from '../compendium/sourceLocation';
import type { DraftTimingInfo } from './DraftTiming';

/**
 * What the panel "AI notes" shows about the latest AI draft of a tooltip (spec-2 section 5). It is
 * there while the tooltip is open, until Save or Discard. A small record on this device lies beside
 * the unsaved draft, so the words are still there after a reload; the changes in the text are not.
 */
export interface NotedReason {
  why: string;
  /** How many changes have this reason. */
  count: number;
  /** Those changes in the editor; none after a reload. */
  ids: readonly number[];
  /** The first one's old and new text. */
  old: string;
  next: string;
}

/** What the browser sent with the request. */
export interface GivenToModel {
  cell?: { location: SourceLocation; read: boolean; changed: boolean };
  gameText: boolean;
  stats: boolean;
  associated: number;
  /** The base exotic whose tooltip went along. */
  baseExotic?: string;
  guide: string;
  instruction: string;
  timing: DraftTimingInfo;
}

export interface AiNotes {
  /** The run in the store of AI changes; none for a run without changes. */
  run?: number;
  comment: string;
  doubts: readonly string[];
  /** Each reason once, in text order. */
  reasons: readonly NotedReason[];
  /** Reasons that fit no change. */
  otherReasons: readonly string[];
  /** The model proposed the text as it stood. */
  unchanged?: boolean;
  /** A stored draft: when it was written. Its note is the comment. */
  written?: string;
  given?: GivenToModel;
  /** Read from this device: after a reload, or on a later visit to the tooltip in this tab. */
  kept?: 'reload' | 'visit';
  /** The unsaved draft it belongs to: the hash, or `batch:<batch>:<hash>`. */
  draftKey: string;
}

export const useAiNotes = create<{ byHash: Readonly<Record<number, AiNotes>> }>(() => ({
  byHash: {},
}));

export function showNotes(hash: number, notes: AiNotes): void {
  useAiNotes.setState(({ byHash }) => ({ byHash: { ...byHash, [hash]: notes } }));
}

/** The tooltip was left: nothing shows until its next draft or visit. */
export function leaveNotes(hash: number): void {
  const { [hash]: found, ...byHash } = useAiNotes.getState().byHash;
  if (found) useAiNotes.setState({ byHash });
}

/** Save or Discard: the words go, also from this device. */
export function endNotes(hash: number): void {
  const found = useAiNotes.getState().byHash[hash];
  if (!found) return;
  forget(useDraftStore.getState().owner, found.draftKey);
  leaveNotes(hash);
}

/** Each reason once with the changes it belongs to. `whys` has the reasons of each change. */
export function noteReasons(
  changes: readonly { id: number; old: string; next: string }[],
  whys: readonly (readonly string[])[],
): NotedReason[] {
  const found = new Map<string, NotedReason>();
  changes.forEach(({ id, old, next }, index) => {
    for (const why of whys[index] ?? []) {
      const known = found.get(why);
      found.set(
        why,
        known
          ? { ...known, count: known.count + 1, ids: [...known.ids, id] }
          : { why, count: 1, ids: [id], old, next },
      );
    }
  });
  return [...found.values()];
}

const recordSchema = z.object({
  comment: z.string(),
  doubts: z.array(z.string()),
  reasons: z.array(
    z.object({ why: z.string(), count: z.number(), old: z.string(), next: z.string() }),
  ),
  otherReasons: z.array(z.string()),
  unchanged: z.boolean().optional(),
  written: z.string().optional(),
});
/** The most one tooltip's record takes, in bytes. */
export const recordLimit = 8192;

const recordKey = (owner: string | null, draftKey: string) =>
  `clarity-ai-notes:v1:${owner ?? ''}:${draftKey}`;
/** The records this tab wrote: no reload lies between them and now. */
const writtenHere = new Set<string>();

function forget(owner: string | null, draftKey: string) {
  const key = recordKey(owner, draftKey);
  writtenHere.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    // Without storage there is no record.
  }
}

/** Writes the record of the unsaved draft that `notes` belongs to. */
export function keepNotes(notes: AiNotes): void {
  const reasons = notes.reasons.map(({ why, count, old, next }) => ({ why, count, old, next }));
  const otherReasons = [...notes.otherReasons];
  const { comment, doubts, unchanged, written } = notes;
  const record = { comment, doubts, reasons, otherReasons, unchanged, written };
  const tooLong = () => new TextEncoder().encode(JSON.stringify(record)).length > recordLimit;
  // The changed lines go first, from the last reason up; then the reasons themselves.
  for (let index = reasons.length - 1; index >= 0 && tooLong(); index--)
    reasons[index] = { ...reasons[index]!, old: '', next: '' };
  while (otherReasons.length && tooLong()) otherReasons.pop();
  while (reasons.length && tooLong()) reasons.pop();
  const key = recordKey(useDraftStore.getState().owner, notes.draftKey);
  try {
    localStorage.setItem(key, JSON.stringify(record));
    writtenHere.add(key);
  } catch {
    // Storage is full or blocked: a reload loses the words, never the text.
  }
}

/** Shows the record of this unsaved draft, if there is one and nothing newer shows. */
export function restoreNotes(hash: number, draftKey: string): void {
  if (useAiNotes.getState().byHash[hash]) return;
  const key = recordKey(useDraftStore.getState().owner, draftKey);
  try {
    const found = recordSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? 'null'));
    if (!found.success) return;
    showNotes(hash, {
      ...found.data,
      reasons: found.data.reasons.map((reason) => ({ ...reason, ids: [] })),
      kept: writtenHere.has(key) ? 'visit' : 'reload',
      draftKey,
    });
  } catch {
    // Not readable: as if there were none.
  }
}

/** The record goes with its draft, wherever that is saved, discarded, or undone. */
function watch(store: typeof useDraftStore) {
  store.getState().onDiscard((keys) => {
    for (const key of keys) {
      const hash = Number(String(key).split(':').at(-1));
      if (useAiNotes.getState().byHash[hash]?.draftKey === String(key)) endNotes(hash);
    }
  });
  store.subscribe(({ drafts, owner, hydrated }, previous) => {
    if (owner !== previous.owner) {
      useAiNotes.setState({ byHash: {} });
      return;
    }
    if (drafts === previous.drafts || !hydrated) return;
    for (const key of Object.keys(previous.drafts)) if (!drafts[key]) forget(owner, key);
  });
}
watch(useDraftStore);
// As in stores/drafts.ts: without scheduled changes the module is not loaded.
if (import.meta.env.VITE_SCHEDULED_ENABLED === '1')
  void import('../../services/scheduled/batchDrafts').then(({ useBatchDraftStore }) =>
    watch(useBatchDraftStore),
  );
