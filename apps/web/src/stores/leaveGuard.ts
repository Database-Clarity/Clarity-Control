import { create } from 'zustand';

/**
 * A page's unsaved work that leaving would lose (Management's permission edits): the app's one
 * route blocker (LeaveGuard) asks it before every in-app navigation and, when it blocks,
 * offers Stay or Leave. `keeps(to)` names the paths that do not leave the work (the page's own
 * sections). A tab close or reload gets the browser's own prompt from the page instead.
 */
export interface UnsavedWork {
  /** What would be lost, for the prompt ("3 unsaved permission changes"). */
  what: string;
  keeps(pathname: string): boolean;
  /**
   * Leaving waits instead (undecided AI changes): the prompt says why and offers only Stay, with
   * no way to leave until the work is done.
   */
  refusal?: { title: string; body: string };
}

export const useUnsavedWork = create<{
  work: UnsavedWork | null;
  /** Counts the navigations the guard stopped, so that stepping ends a gesture that was stopped. */
  stopped: number;
}>(() => ({ work: null, stopped: 0 }));

export function setUnsavedWork(work: UnsavedWork | null) {
  useUnsavedWork.setState({ work });
}

/**
 * An earlier version kept, for each account, which edits the preview had not shown yet, and refused
 * to leave them. Nothing reads those records any more, so they are removed.
 */
export function dropPreviewRecords() {
  try {
    for (const key of Object.keys(localStorage))
      if (key.startsWith('clarity-preview-review:v1:')) localStorage.removeItem(key);
  } catch {
    // Without storage there is nothing to remove.
  }
}
