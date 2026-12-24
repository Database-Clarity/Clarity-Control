import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { useDraftStore } from '../../stores/drafts';

let typing = false;
let typedAt = -Infinity;
/** How long after the last key the page began to render for it. */
let heldBack = 0;

/** Runs the draft edit of one key: the draft changes at once, the page around the text follows. */
export function typed(edit: () => void) {
  typing = true;
  typedAt = performance.now();
  heldBack = 0;
  try {
    edit();
  } finally {
    typing = false;
  }
}
/**
 * The rest that the preview and the text check wait for after a change, without the time the page
 * was held back for the letter: they come when they would if the page had rendered with the key.
 * The render itself does not count, so a slow machine still skips them while keys keep coming.
 */
export const restAfterTyping = (rest = 40) =>
  performance.now() - typedAt < 200 ? Math.max(0, rest - heldBack) : rest;

const interactions = ['pointerdown', 'keydown'] as const;

function subscribe(changed: () => void) {
  let frame: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(timer);
    frame = undefined;
    for (const type of interactions) window.removeEventListener(type, interact, true);
  };
  const follow = () => {
    heldBack = frame === undefined ? 0 : performance.now() - typedAt;
    cancel();
    changed();
  };
  // A click or a shortcut right after a key finds the page up to date.
  function interact(event: Event) {
    if (event instanceof KeyboardEvent && !event.ctrlKey && !event.metaKey && !event.altKey) return;
    flushSync(follow);
  }
  const stop = useDraftStore.subscribe((state, previous) => {
    if (state.drafts === previous.drafts) return;
    if (!typing) return follow();
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      timer = setTimeout(follow, 0);
    });
    for (const type of interactions) window.addEventListener(type, interact, true);
  });
  return () => {
    stop();
    cancel();
  };
}
const current = () => useDraftStore.getState().drafts;

/**
 * The drafts for the page around the editor. A typed letter is painted before the page renders
 * for it, and keys that come faster than that render once. Every render reads the newest drafts,
 * whatever started it.
 */
export const useDraftsAfterTyping = () => useSyncExternalStore(subscribe, current, current);
