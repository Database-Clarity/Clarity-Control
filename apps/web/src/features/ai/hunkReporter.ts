import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import { hunksOf } from './hunks';
import { recoverDecisions, reopenChanges, reportHunkCount } from './hunkStore';

/** The tooltip an editor holds (ClarityEditor keeps it on its root element). */
function hashOf(view: EditorView): number | undefined {
  const value = view.dom.dataset.tooltipHash;
  return value ? Number(value) : undefined;
}

/**
 * Reports this editor's undecided AI change count to Save and the route blocker, reopens the fate
 * of hunks a Ctrl+Z brought back (a Keep or Reject undone like any edit), and restores that fate when
 * a redo drops them again.
 */
export const hunkReporter = ViewPlugin.fromClass(
  class {
    hash: number | undefined;
    constructor(readonly view: EditorView) {
      this.hash = hashOf(view);
    }
    update(update: ViewUpdate) {
      const before = hunksOf(update.startState).hunks;
      const after = hunksOf(update.state).hunks;
      // Hunks are added only after the editor has its tooltip; a load clears them first.
      if (after.length > before.length) {
        const known = new Set(before.map((hunk) => hunk.id));
        const added = after.filter((hunk) => !known.has(hunk.id)).map((hunk) => hunk.id);
        if (added.length) reopenChanges(added);
        this.hash = hashOf(this.view);
      } else if (after.length < before.length) {
        // A redo of a Keep/Reject drops the hunk again: put its reopened fate back before Save.
        const shown = new Set(after.map((hunk) => hunk.id));
        const removed = before.filter((hunk) => !shown.has(hunk.id)).map((hunk) => hunk.id);
        // A Keep or Reject records its own fate right after this (hunks.ts).
        const by = (event: string) => update.transactions.some((tr) => tr.isUserEvent(event));
        if (removed.length && !by('input.ai')) recoverDecisions(removed, by('redo'));
      }
      if (before.length === after.length) return;
      reportHunkCount(this.hash, after.length);
    }
    destroy() {
      reportHunkCount(this.hash, 0);
    }
  },
);
