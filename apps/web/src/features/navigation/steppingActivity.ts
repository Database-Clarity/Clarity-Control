import { create } from 'zustand';
import { flushSync } from 'react-dom';

/** Lower-priority sheet/history work waits while editor and preview step live. */
interface SteppingActivity {
  active: boolean;
  deferWorkspace: boolean;
  /**
   * True from the first document a gesture shows until the gesture ends. The panels around the
   * text pause with that document: before it, they still belong to the entry they show.
   */
  documentStepping: boolean;
  target?: string;
}
export const useSteppingActivity = create<SteppingActivity>(() => ({
  active: false,
  deferWorkspace: false,
  documentStepping: false,
}));
function setActivity(next: Partial<Pick<SteppingActivity, 'active' | 'deferWorkspace'>>) {
  useSteppingActivity.setState((state) => {
    const { active, deferWorkspace } = { ...state, ...next };
    return { ...next, documentStepping: active && (state.documentStepping || !deferWorkspace) };
  });
}
/** The entry in a published stepping target (`/t/<hash>?…`). */
export function steppingTargetHash(target: string | undefined) {
  const hash = target && /^\/t\/(\d+)/.exec(target)?.[1];
  return hash ? Number(hash) : undefined;
}
let previousFrameWork = 0;
let workspaceWork = 0;
/** What the last document cost, kept between gestures: the best guess for the next one. */
let documentWork = 0;
/** What the last frame with the name alone cost. */
let headerWork = 0;
/**
 * The name and the document fit into one frame, by what each cost last. Unknown costs do not.
 * 24, not a frame's 16: one late frame is seen less than an editor that is empty now and then.
 */
const fitsOneFrame = () => documentWork > 0 && headerWork + documentWork <= 24;
/** The last header overran a frame, or the last document took two: this machine is slow. */
const slowFrames = () => previousFrameWork > 16 || documentWork > 32;
let lastInputAt = -Infinity;
let fastInput = false;
let burst = false;
let firstStep = false;
let firstFrame = false;
let holdFirstDocument = false;
let activityFrame: number | undefined;
let catchUpFrame: number | undefined;
let landLatest: (() => void) | undefined;
let resumeLatest: (() => void) | undefined;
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

/** The frame publishes identity independently of the router's coalesced document render. */
export function publishSteppingTarget(target: string, land: () => void, resume?: () => void) {
  landLatest = land;
  resumeLatest = resume;
  useSteppingActivity.setState({ target });
}

export function clearSteppingTarget(committed = false) {
  // The history timer can finish while a key is still held at a boundary.
  // Its final target remains the live identity until the physical burst ends.
  if (committed && useSteppingActivity.getState().active) return;
  landLatest = undefined;
  resumeLatest = undefined;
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

function admissionGap() {
  // A cheap header frame does not make the last expensive document affordable.
  // Keep its cost until a newer document actually commits, or the burst stops.
  return workspaceWork > 16 ? workspaceWork + 8 : 8;
}

/** Async router commits are outside the urgent frame and still consume its budget. */
export function recordSteppingWorkspaceWork(duration: number) {
  if (useSteppingActivity.getState().active) workspaceWork = duration;
}

function catchUp() {
  const state = useSteppingActivity.getState();
  if (!state.active || !state.deferWorkspace) return;
  if (inputPending()) {
    scheduleCatchUp();
    return;
  }
  // The address catches up on the first frame without new input. Only document
  // admission waits for a quiet gap; new packets cancel this handoff.
  resumeLatest?.();
  if (holdFirstDocument) {
    holdFirstDocument = false;
    extendQuiet(40);
    scheduleCatchUp();
    return;
  }
  if (performance.now() - lastInputAt < admissionGap()) {
    scheduleCatchUp();
    return;
  }
  const started = performance.now();
  flushSync(() => setActivity({ deferWorkspace: false }));
  previousFrameWork = documentWork = performance.now() - started;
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
let quietDue = 0;
function armQuiet(due: number) {
  clearTimeout(quiet);
  quietDue = due;
  quiet = setTimeout(settleStepping, Math.max(0, due - performance.now()));
}
/** Our own long frame is not physical quiet: input sent meanwhile is still on its way. */
function extendQuiet(room: number) {
  if (quiet !== undefined) armQuiet(Math.max(quietDue, performance.now() + room));
}
const holds = new Map<symbol, () => void>();
export function pulseStepping(land?: () => void, resume?: () => void) {
  const continuing = burst;
  const now = performance.now();
  firstStep = !continuing && now - lastInputAt > 250;
  if (!continuing) {
    firstFrame = true;
    workspaceWork = previousFrameWork = 0;
    // This temporary capture also covers interaction before the first route
    // frame. Ordinary typing has no listener once the burst has settled.
    for (const type of interactionEvents)
      window.addEventListener(type, catchEditorInteraction, true);
  }
  if (land) landLatest = land;
  if (resume) resumeLatest = resume;
  burst = true;
  holdFirstDocument = false;
  fastInput = continuing && now - lastInputAt < 12;
  lastInputAt = now;
  cancelCatchUp();
  // Input handlers only record activity. The existing route frame publishes it
  // before landing; clicks and key holds without a route get one fallback frame.
  const state = useSteppingActivity.getState();
  if (activityFrame === undefined && (!state.active || state.deferWorkspace)) {
    const frame = requestAnimationFrame(() => {
      if (activityFrame !== frame) return;
      activityFrame = undefined;
      if (!burst) return;
      if (!useSteppingActivity.getState().active) setActivity({ active: true });
      if (useSteppingActivity.getState().deferWorkspace) catchUp();
    });
    activityFrame = frame;
  }
  clearTimeout(quiet);
  quiet = undefined;
  if (!holds.size) armQuiet(now + 40);
}

/**
 * Whether the gesture may well end on this entry: one step after a rest, and its document shows.
 * The Compendium pane then follows the preview without waiting for the quiet that ends the gesture.
 * A second step takes that back with its first frame. Steady turning waits for the quiet each time.
 * So does a machine whose document took longer than a frame: the pane would hold up the next step.
 */
export function mayRestOn(state: SteppingActivity, hash: number) {
  return (
    firstStep &&
    !slowFrames() &&
    !state.deferWorkspace &&
    (state.target === undefined || state.target.split(/[/?]/)[2] === String(hash))
  );
}

export function settleStepping() {
  burst = false;
  holdFirstDocument = false;
  for (const type of interactionEvents)
    window.removeEventListener(type, catchEditorInteraction, true);
  clearTimeout(quiet);
  quiet = undefined;
  cancelActivityFrame();
  cancelCatchUp();
  const land = landLatest;
  landLatest = undefined;
  resumeLatest = undefined;
  setActivity({ active: false, deferWorkspace: false });
  land?.();
  clearSteppingTarget();
}

const pendingSteps = new Set<() => void>();
/** A finder's own way to write its pending step into the history. Returns the way to take it back. */
export function onEndStep(end: () => void) {
  pendingSteps.add(end);
  return () => void pendingSteps.delete(end);
}
/**
 * Writes a pending step into the history at once. Call it right before a navigation from code: the
 * step's own timer would otherwise bring its entry back a moment later. Links need no call, the
 * finder sees their click.
 */
export function endStep() {
  for (const end of pendingSteps) end();
}

/**
 * One deliberate jump to another entry, as a choice in the finder. The header names it in this
 * update, with its text where both fit into one frame. The rest follows as soon as that has painted.
 * `navigate` must land the route at once (`flushSync`), or the text would wait for a transition.
 */
export function jumpTo(target: string, navigate: () => void) {
  endStep();
  flushSync(() => {
    setActivity({ active: true, deferWorkspace: !fitsOneFrame() });
    publishSteppingTarget(target, () => undefined);
    navigate();
  });
  pulseStepping();
  cancelActivityFrame();
  activityFrame = requestAnimationFrame(() => {
    activityFrame = undefined;
    // A timer started in a frame runs after that frame's paint. A key still held from stepping
    // keeps the gesture open, so there the text comes as in a step.
    if (holds.size) catchUp();
    else armQuiet(0);
  });
}

/** Keep input ahead of optional document work, using actual previous-frame cost. */
export function beginSteppingFrame() {
  cancelActivityFrame();
  const started = performance.now();
  // A gesture's first frame is the name's alone, so that a flick's second packet does not wait
  // behind a document it would skip. Where both fit into the frame there is nothing to wait for.
  const deferWorkspace =
    (firstFrame && !fitsOneFrame()) ||
    inputPending() ||
    ((slowFrames() || workspaceWork > 16 || fastInput) && started - lastInputAt < admissionGap());
  setActivity({ active: true, deferWorkspace });
  const first = firstFrame;
  return () => {
    firstFrame = false;
    previousFrameWork = performance.now() - started;
    if (useSteppingActivity.getState().deferWorkspace) headerWork = previousFrameWork;
    else documentWork = Math.max(0, previousFrameWork - headerWork);
    // A gesture's next packet reaches the page only after the frame that follows this one.
    // When this first frame already overran a frame, or the last document took two, keep that
    // next frame free of document work, and the gesture open, so a fast gesture's second packet
    // is not queued behind a document it would skip. A single notch gets its document one frame
    // later.
    if (first && slowFrames() && useSteppingActivity.getState().deferWorkspace) {
      holdFirstDocument = true;
      extendQuiet(24);
    }
    if (useSteppingActivity.getState().deferWorkspace) scheduleCatchUp();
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
  holdFirstDocument = false;
  for (const type of interactionEvents)
    window.removeEventListener(type, catchEditorInteraction, true);
  clearTimeout(quiet);
  quiet = undefined;
  cancelActivityFrame();
  cancelCatchUp();
  landLatest = undefined;
  resumeLatest = undefined;
  previousFrameWork = workspaceWork = documentWork = headerWork = 0;
  lastInputAt = -Infinity;
  fastInput = firstStep = firstFrame = false;
  setActivity({ active: false, deferWorkspace: false });
  useSteppingActivity.setState({ target: undefined });
}
