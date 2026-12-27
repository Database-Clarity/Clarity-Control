import { z } from 'zod';
import { create } from 'zustand';
import { apiRequest } from '../apiAuth';
import type { DraftKey } from '../draftKeys';
import { readSaveReceipts } from '../draftStorage';

/** A save of this account that did not land, as the Worker's note has it (saveNotes.ts). */
export const lateSaveSchema = z.object({
  id: z.string(),
  at: z.number(),
  /** Tooltip hashes and global ids. `more` counts the ones a very large save leaves out. */
  keys: z.array(z.string()),
  more: z.number(),
  browser: z.string().nullable(),
  /** `lost`: how it ended is not known, and the data shows no trace of it. */
  ended: z.enum(['changed', 'failed', 'lost']),
  reason: z.string().nullable(),
});
export type LateSave = z.infer<typeof lateSaveSchema>;

const browserKey = 'clarity-save-browser';
/**
 * A random id this browser made for itself with its first save: the drafts of a save with this id
 * are here. It moves to a new address together with them (migrate/snapshot.ts).
 */
export function browserId(make = false): string | null {
  try {
    const known = localStorage.getItem(browserKey);
    if (known || !make) return known;
    const made = crypto.randomUUID();
    localStorage.setItem(browserKey, made);
    return made;
  } catch {
    return null;
  }
}

/** Tells the server. A hidden page waits until somebody looks at it, or never does. */
function tellSeen(ids: readonly string[]) {
  const send = () =>
    void apiRequest('/save/seen', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
      keepalive: true,
    }).catch(() => undefined);
  if (globalThis.document?.visibilityState !== 'hidden') send();
  else document.addEventListener('visibilitychange', send, { once: true });
}

/** Saves whose outcome this tab has shown: an answer that was read before does not repeat it. */
const shown = new Set<string>();
/** Large saves recovery.ts asked about and had nothing to say about. */
const passed = new Set<string>();

interface LateSaves {
  saves: LateSave[];
  /** Large saves of this browser that recovery.ts still asks about: it can offer the conflicts. */
  asking: string[];
  /** Takes what the server has for `owner`. `current` says whether the answer is still wanted. */
  adopt(saves: LateSave[], owner: string, current: () => boolean): Promise<void>;
  /** recovery.ts did not report this large save, so its note shows. */
  pass(id: string): void;
  /** These tooltips were saved now, so an earlier failure no longer matters. */
  saved(keys: Iterable<DraftKey>): void;
  /**
   * The person was told how these saves ended, here or by another part of the page: no device
   * tells them again. Without ids: all that show.
   */
  seen(ids?: readonly string[]): void;
}
/** The saves the notice is about. */
export const openSaves = ({ saves, asking }: Pick<LateSaves, 'saves' | 'asking'>) =>
  saves.filter(({ id }) => !asking.includes(id));

/** Saves that failed after their page had closed, on this device or another, until seen. */
export const useLateSaves = create<LateSaves>((set, get) => ({
  saves: [],
  asking: [],
  async adopt(saves, owner, current) {
    const here = browserId();
    const receipts = saves.some(({ browser }) => browser === here)
      ? await readSaveReceipts(owner).catch(() => [])
      : [];
    if (!current()) return;
    set({
      saves: saves.filter(({ id }) => !shown.has(id)),
      asking: receipts.flatMap(({ stageId }) => (stageId && !passed.has(stageId) ? stageId : [])),
    });
  },
  pass(id) {
    passed.add(id);
    set({ asking: get().asking.filter((each) => each !== id) });
  },
  saved(keys) {
    const { saves, seen } = get();
    if (!saves.length) return;
    const now = new Set([...keys].map(String));
    const left = saves.map((save) => ({ ...save, keys: save.keys.filter((key) => !now.has(key)) }));
    set({ saves: left });
    const answered = left.filter(({ keys, more }) => !keys.length && !more).map(({ id }) => id);
    if (answered.length) seen(answered);
  },
  seen(ids = openSaves(get()).map(({ id }) => id)) {
    if (!ids.length) return;
    for (const id of ids) shown.add(id);
    set({ saves: get().saves.filter(({ id }) => !shown.has(id)) });
    tellSeen(ids);
  },
}));
