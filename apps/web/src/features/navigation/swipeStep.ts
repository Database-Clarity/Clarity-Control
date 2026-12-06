/** A finished horizontal swipe on the phone header's finder trigger. */
export const SWIPE_EDGE = 16;
export const SWIPE_DISTANCE = 40;
export const SWIPE_RATIO = 1.5;
export const SWIPE_DURATION = 600;

export interface SwipePoint {
  x: number;
  y: number;
  time: number;
}

/**
 * What a finished swipe steps: 1 for the next entry (a left swipe), -1 for the previous one,
 * 0 when it is not a swipe. A swipe must travel 40 px, stay clearly horizontal (1.5:1), finish
 * within 600 ms, and start clear of the screen edges, where Android and iOS gestures live.
 */
export function swipeStep(start: SwipePoint, end: SwipePoint, width: number): number {
  if (start.x <= SWIPE_EDGE || start.x >= width - SWIPE_EDGE) return 0;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const duration = end.time - start.time;
  if (duration < 0 || duration > SWIPE_DURATION) return 0;
  if (Math.abs(dx) < SWIPE_DISTANCE || Math.abs(dx) <= SWIPE_RATIO * Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}
