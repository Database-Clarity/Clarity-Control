import { create } from 'zustand';
import { useDraftStore } from '../../stores/drafts';
import { useAiHunks } from '../ai/hunkStore';

/**
 * The stored corrections whose every change was decided, with at least one kept. A reload keeps the
 * unsaved text but neither the changes nor their decisions, so the text alone cannot tell a kept
 * correction from one that was only loaded. Held in this browser, like the unsaved draft itself,
 * per account, and gone with that draft (saved or discarded).
 */
const storageKey = 'clarity-kept-drafts:v1';

/** One entry: the account whose unsaved draft it is, and the tooltip. */
export const keptKey = (owner: string | null, hash: number | string) => `${owner ?? ''}:${hash}`;

function read(): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    return new Set(Array.isArray(stored) ? stored.map(String) : []);
  } catch {
    return new Set();
  }
}

export const useKeptDrafts = create<{ kept: ReadonlySet<string> }>(() => ({ kept: read() }));

function mark(hash: string, isKept: boolean) {
  const key = keptKey(useDraftStore.getState().owner, hash);
  // Read again: another tab may have decided this one, or others, since.
  const kept = new Set(read());
  if (kept.has(key) === isKept && useKeptDrafts.getState().kept.has(key) === isKept) return;
  if (isKept) kept.add(key);
  else kept.delete(key);
  try {
    localStorage.setItem(storageKey, JSON.stringify([...kept]));
  } catch {
    // Storage is full or blocked: this tab knows this answer until the next one.
  }
  useKeptDrafts.setState({ kept });
}

// Decided, saved, or discarded in another tab of this browser.
if (typeof window !== 'undefined')
  window.addEventListener('storage', ({ key }) => {
    if (key === storageKey || key === null) useKeptDrafts.setState({ kept: read() });
  });

useAiHunks.subscribe(({ sessions }, previous) => {
  if (sessions === previous.sessions) return;
  for (const [hash, list] of Object.entries(sessions)) {
    if (list === previous.sessions[Number(hash)]) continue;
    const correction = list.filter((session) => session.stored).at(-1);
    if (!correction) continue;
    const changes = Object.values(correction.changes);
    mark(
      hash,
      changes.every(({ decision }) => decision) &&
        changes.some(({ decision }) => decision === 'kept'),
    );
  }
});

useDraftStore.subscribe(({ drafts, owner, hydrated }, previous) => {
  // An account switch takes every draft off the screen; none of them was saved or discarded.
  if (drafts === previous.drafts || owner !== previous.owner || !hydrated) return;
  for (const hash of Object.keys(previous.drafts)) if (!drafts[Number(hash)]) mark(hash, false);
});
