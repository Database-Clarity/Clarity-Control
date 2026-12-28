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
  /** A half-written personal snippet: kept while Settings is closed, lost with the sign-in. */
  kept: { what: string; drop(): void } | null;
  /** Signing out waits for an answer about the words it would lose. */
  signOut: (() => void) | null;
  /** Counts the navigations the guard stopped, so that stepping ends a gesture that was stopped. */
  stopped: number;
}>(() => ({ work: null, kept: null, signOut: null, stopped: 0 }));

export function setUnsavedWork(work: UnsavedWork | null) {
  useUnsavedWork.setState({ work });
}

/** What signing out would lose, in words ('': nothing). Undecided AI changes are no typed words. */
export function lostBySignOut(): string {
  const { work, kept } = useUnsavedWork.getState();
  // A page can name its work only for a way out: this one leaves all of it.
  work?.keeps('/');
  return [work && !work.refusal && work.what, kept?.what].filter(Boolean).join(' and ');
}

/** Signs out, after the question when an open form would be lost. */
export function askBeforeSignOut(signOut: () => void) {
  if (lostBySignOut()) useUnsavedWork.setState({ signOut });
  else signOut();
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
