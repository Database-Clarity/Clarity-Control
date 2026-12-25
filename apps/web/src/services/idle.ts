/** Without `requestIdleCallback`: how long nobody typed, stepped, or pressed, and how long one turn may take. */
const quietMs = 250;
const sliceMs = 5;
let lastInput = -Infinity;
let watching = false;

/** Whether the browser itself says when it has time. */
export const knowsIdle = () => typeof window.requestIdleCallback === 'function';

function watchInput() {
  if (watching) return;
  watching = true;
  const seen = () => {
    lastInput = performance.now();
  };
  for (const type of ['keydown', 'pointerdown', 'wheel', 'input', 'touchstart'])
    window.addEventListener(type, seen, { passive: true, capture: true });
}

/**
 * `requestIdleCallback`, also for Safari, which has none: there the work waits in a timer until the
 * person rests and nothing on the page still loads. It never starts at once, so that what is on its
 * way to the screen comes first.
 * Returns the way to cancel it.
 */
export function onIdle(run: (deadline: IdleDeadline) => void): () => void {
  if (knowsIdle()) {
    const id = window.requestIdleCallback(run);
    return () => window.cancelIdleCallback(id);
  }
  watchInput();
  const look = () => {
    const now = performance.now();
    const left = lastInput + quietMs - now;
    // A part that still loads needs the processor itself.
    if (left > 0 || document.querySelector('[aria-busy="true"]'))
      timer = setTimeout(look, left > 0 ? left : quietMs);
    else
      run({
        didTimeout: false,
        timeRemaining: () => Math.max(0, now + sliceMs - performance.now()),
      });
  };
  let timer = setTimeout(look, quietMs);
  return () => clearTimeout(timer);
}
