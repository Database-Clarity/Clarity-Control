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

/** Says of each tooltip whether its correction is kept, with one write for all of them. */
function mark(decided: readonly (readonly [hash: string, isKept: boolean])[]) {
  if (!decided.length) return;
  const { owner } = useDraftStore.getState();
  // Read again: another tab may have decided these, or others, since.
  const kept = new Set(read());
  const known = useKeptDrafts.getState().kept;
  let changed = false;
  for (const [hash, isKept] of decided) {
    const key = keptKey(owner, hash);
    if (kept.has(key) === isKept && known.has(key) === isKept) continue;
    changed = true;
    if (isKept) kept.add(key);
    else kept.delete(key);
  }
  if (!changed) return;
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
  mark(
    Object.entries(sessions).flatMap(([hash, list]): [string, boolean][] => {
      if (list === previous.sessions[Number(hash)]) return [];
      const correction = list.filter((session) => session.stored).at(-1);
      if (!correction) return [];
      const changes = Object.values(correction.changes);
      const isKept =
        changes.every(({ decision }) => decision) &&
        changes.some(({ decision }) => decision === 'kept');
      return [[hash, isKept]];
    }),
  );
});

useDraftStore.subscribe(({ drafts, owner, hydrated }, previous) => {
  // An account switch takes every draft off the screen; none of them was saved or discarded.
  if (drafts === previous.drafts || owner !== previous.owner || !hydrated) return;
  mark(
    Object.keys(previous.drafts)
      .filter((hash) => !drafts[Number(hash)])
      .map((hash) => [hash, false]),
  );
});
