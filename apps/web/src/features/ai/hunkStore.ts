import { create } from 'zustand';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import { hunksOf } from './hunks';

/**
 * Undecided AI changes per tooltip hash, for the places outside the editor that must wait for
 * them: Save (SavePanel) and leaving the entry (the route blocker). Only English is drafted (D6),
 * so the tooltip hash is the key. An editor that is destroyed or loads another text reports none.
 */
export const useAiHunks = create<{ counts: Readonly<Record<number, number>> }>(() => ({
  counts: {},
}));

function report(hash: number | undefined, count: number) {
  if (hash === undefined || !Number.isFinite(hash)) return;
  const { counts } = useAiHunks.getState();
  if ((counts[hash] ?? 0) === count) return;
  const next = { ...counts };
  if (count) next[hash] = count;
  else delete next[hash];
  useAiHunks.setState({ counts: next });
}

/** The tooltip an editor holds (ClarityEditor keeps it on its root element). */
function hashOf(view: EditorView): number | undefined {
  const value = view.dom.dataset.tooltipHash;
  return value ? Number(value) : undefined;
}

export const hunkReporter = ViewPlugin.fromClass(
  class {
    hash: number | undefined;
    constructor(readonly view: EditorView) {
      this.hash = hashOf(view);
    }
    update(update: ViewUpdate) {
      const before = hunksOf(update.startState).hunks;
      const after = hunksOf(update.state).hunks;
      if (before.length === after.length) return;
      // Hunks are added only after the editor has its tooltip; a load clears them first.
      if (after.length) this.hash = hashOf(this.view);
      report(this.hash, after.length);
    }
    destroy() {
      report(this.hash, 0);
    }
  },
);

/** Undecided AI changes among these tooltips. */
export function undecidedAiChanges(hashes: Iterable<number>): number {
  const { counts } = useAiHunks.getState();
  let total = 0;
  for (const hash of hashes) total += counts[hash] ?? 0;
  return total;
}

/** Why Save or a new run waits; `keys` false leaves out F8 (a phone has none). */
export const decideFirstMessage = (count: number, keys = true) =>
  `Decide the ${count === 1 ? 'AI change' : `${count} AI changes`} first: Keep or Undo each one${keys ? ' (F8 goes to the next)' : ''}.`;
