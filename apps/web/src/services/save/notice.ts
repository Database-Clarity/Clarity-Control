import { create } from 'zustand';
import type { BeginResult } from '../../stores/conflicts';

/**
 * The last save outcome ("Saved 3 tooltip(s)…", "…you switched accounts"). It lives here, not in
 * a popover's local state, so closing the drafts popover never loses it.
 */
export const useSaveNotice = create<{
  notice: string | null;
  /** The saved translation's Review row, for an account that publishes it there. */
  review: { key: string; lang: string } | null;
  show(message: string, review?: { key: string; lang: string }): void;
  dismiss(): void;
}>((set) => ({
  notice: null,
  review: null,
  show: (notice, review = undefined) => set({ notice, review: review ?? null }),
  dismiss: () => set({ notice: null, review: null }),
}));

const counted = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** "2 tooltips", "1 global", or "2 tooltips and 1 global". */
export function countRows(rows: number, globals: number): string {
  const tooltips = rows - globals;
  return [
    ...(tooltips || !globals ? [counted(tooltips, 'tooltip')] : []),
    ...(globals ? [counted(globals, 'global')] : []),
  ].join(' and ');
}

/** What the user is told when somebody else saved the same tooltips first. */
export function conflictNotice(outcome: BeginResult, saved = 0): string {
  const open = outcome.markers + outcome.rows;
  const merged = outcome.merged
    ? ` ${outcome.merged} text${outcome.merged === 1 ? '' : 's'} merged automatically.`
    : '';
  const { otherTab = 0 } = outcome;
  const kept = otherTab
    ? ` ${otherTab} of them also changed in another tab, and the newest version there was kept.`
    : '';
  const prefix = saved
    ? `Saved ${saved} tooltip(s). The remaining drafts were kept.`
    : 'Nothing was saved:';
  const changed = `${prefix} ${countRows(outcome.tooltips, outcome.globals ?? 0)} changed on the server meanwhile.`;
  return open > 0
    ? `${changed} Resolve ${open === 1 ? '1 conflict' : `${open} conflicts`} in the editor, then review and save again.${merged}${kept}`
    : `${changed}${merged || (otherTab === outcome.tooltips ? '' : ' Your edits were merged.')}${kept} Review and save again.`;
}
