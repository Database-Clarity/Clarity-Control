import { create } from 'zustand';
import { flushSync } from 'react-dom';

/** Lower-priority sheet/history work waits while editor and preview step live. */
export const useSteppingActivity = create<{
  active: boolean;
  deferWorkspace: boolean;
  target?: string;
}>(() => ({
  active: false,
  deferWorkspace: false,
}));
let previousFrameWork = 0;
let workspaceWork = 0;
let workspaceStarted = -Infinity;
let lastInputAt = -Infinity;
let burst = false;
let activityFrame: number | undefined;
let catchUpFrame: number | undefined;
let landLatest: (() => void) | undefined;
const interactionEvents = [
  'pointerdown',
  'click',
  'keydown',
  'beforeinput',
  'compositionstart',
  'focusin',
  'copy',
  'contextmenu',
  'change',
];
function catchEditorInteraction(event: Event) {
  // Repeated closed-finder arrows are the stepping gesture itself. Every other
  // interaction finishes the pending target before its default action runs.
  if (
    event instanceof KeyboardEvent &&
    ['ArrowDown', 'ArrowUp'].includes(event.key) &&
    !event.shiftKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    event.target instanceof Element &&
    event.target.getAttribute('aria-label') === 'Tooltip' &&
    event.target.getAttribute('aria-expanded') === 'false'
  )
    return;
  flushSync(settleStepping);
}

/** Publish the pending finder selection and cancel obsolete optional work. */
export function publishSteppingTarget(target: string, land: () => void) {
  landLatest = land;
  useSteppingActivity.setState({ target });
}

export function clearSteppingTarget(committed = false) {
  // The history timer can finish while a key is still held at a boundary.
  // Its final target remains the live identity until the physical burst ends.
  if (committed && useSteppingActivity.getState().active) return;
  landLatest = undefined;
  if (useSteppingActivity.getState().target !== undefined)
    useSteppingActivity.setState({ target: undefined });
}

function cancelActivityFrame() {
  if (activityFrame !== undefined) cancelAnimationFrame(activityFrame);
  activityFrame = undefined;
}

function cancelCatchUp() {
  if (catchUpFrame !== undefined) cancelAnimationFrame(catchUpFrame);
  catchUpFrame = undefined;
}

function inputPending() {
  const scheduling = (
    navigator as Navigator & {
      scheduling?: { isInputPending(options: { includeContinuous: boolean }): boolean };
    }
  ).scheduling;
  return scheduling?.isInputPending({ includeContinuous: true }) ?? false;
}

function shouldDeferWorkspace(now: number) {
  const cost = Math.max(workspaceWork, previousFrameWork);
  // Continuous events belong ahead of full document commits too. Expensive
  // commits also need a brief input gap when the browser has just delivered a
  // packet but hasn't queued its next wheel or repeat event yet.
  return (
    inputPending() ||
    (cost > 16 && (now - workspaceStarted < cost + 8 || now - lastInputAt < 8))
  );
}

/** Async router commits are outside the urgent frame and still consume its budget. */
export function recordSteppingWorkspaceWork(duration: number) {
  if (useSteppingActivity.getState().active) workspaceWork = duration;
}

function catchUp() {
  const state = useSteppingActivity.getState();
  if (!state.active || !state.deferWorkspace) return;
  const started = performance.now();
  if (shouldDeferWorkspace(started)) {
    scheduleCatchUp();
    return;
  }
  workspaceStarted = started;
  useSteppingActivity.setState({ deferWorkspace: false });
  landLatest?.();
  previousFrameWork = performance.now() - started;
}

/** A fresh packet cancels this handoff, so only the newest route can paint. */
function scheduleCatchUp() {
  if (catchUpFrame !== undefined || typeof requestAnimationFrame !== 'function') return;
  const frame = requestAnimationFrame(() => {
    if (catchUpFrame !== frame) return;
    catchUpFrame = undefined;
    catchUp();
  });
  catchUpFrame = frame;
}
let quiet: ReturnType<typeof setTimeout> | undefined;
const holds = new Map<symbol, () => void>();
export function pulseStepping(land?: () => void) {
  const continuing = burst;
  if (!continuing) {
    workspaceWork = previousFrameWork = 0;
    workspaceStarted = -Infinity;
    // This temporary capture also covers interaction before the first route
    // frame. Ordinary typing has no listener once the burst has settled.
    for (const type of interactionEvents)
      window.addEventListener(type, catchEditorInteraction, true);
  }
  if (land) landLatest = land;
  burst = true;
  lastInputAt = performance.now();
  cancelCatchUp();
  // Input handlers only record activity. The existing route frame publishes it
  // before landing; clicks and key holds without a route get one fallback frame.
  const state = useSteppingActivity.getState();
  if (activityFrame === undefined && (!state.active || state.deferWorkspace)) {
    const frame = requestAnimationFrame(() => {
      if (activityFrame !== frame) return;
      activityFrame = undefined;
      if (!burst) return;
      if (!useSteppingActivity.getState().active) useSteppingActivity.setState({ active: true });
      if (useSteppingActivity.getState().deferWorkspace) catchUp();
    });
    activityFrame = frame;
  }
  clearTimeout(quiet);
  quiet = holds.size ? undefined : setTimeout(settleStepping, 40);
}

export function settleStepping() {
  burst = false;
  for (const type of interactionEvents)
    window.removeEventListener(type, catchEditorInteraction, true);
  clearTimeout(quiet);
  quiet = undefined;
  cancelActivityFrame();
  cancelCatchUp();
  const land = landLatest;
  landLatest = undefined;
  useSteppingActivity.setState({ active: false, deferWorkspace: false });
  land?.();
  clearSteppingTarget();
}

/** Keep input ahead of optional document work, using actual previous-frame cost. */
export function beginSteppingFrame() {
  cancelActivityFrame();
  const started = performance.now();
  const deferWorkspace = shouldDeferWorkspace(started);
  if (!deferWorkspace) workspaceStarted = started;
  useSteppingActivity.setState({
    active: true,
    deferWorkspace,
  });
  return () => {
    if (deferWorkspace) scheduleCatchUp();
    else previousFrameWork = performance.now() - started;
  };
}

/** Physical holds span the OS initial delay and arbitrary key-repeat intervals. */
export function holdSteppingKey(key: string) {
  const token = Symbol(key);
  const detach = () => {
    if (!holds.delete(token)) return;
    window.removeEventListener('keyup', changed, true);
    window.removeEventListener('keydown', changed, true);
    window.removeEventListener('blur', release);
    document.removeEventListener('visibilitychange', release);
  };
  const release = () => {
    if (!holds.has(token)) return;
    detach();
    pulseStepping();
  };
  holds.set(token, detach);
  pulseStepping();
  const changed = (event: KeyboardEvent) => {
    if (
      (event.type === 'keyup' && event.key === key) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      ['Alt', 'Control', 'Meta', 'Shift'].includes(event.key)
    )
      release();
  };
  window.addEventListener('keyup', changed, true);
  window.addEventListener('keydown', changed, true);
  window.addEventListener('blur', release);
  document.addEventListener('visibilitychange', release);
  return release;
}

/** Dispose shared activity before tearing down its browser environment, without landing routes. */
export function disposeSteppingActivity() {
  for (const detach of holds.values()) detach();
  burst = false;
  for (const type of interactionEvents)
    window.removeEventListener(type, catchEditorInteraction, true);
  clearTimeout(quiet);
  quiet = undefined;
  cancelActivityFrame();
  cancelCatchUp();
  landLatest = undefined;
  previousFrameWork = workspaceWork = 0;
  workspaceStarted = -Infinity;
  lastInputAt = -Infinity;
  useSteppingActivity.setState({ active: false, deferWorkspace: false, target: undefined });
}
