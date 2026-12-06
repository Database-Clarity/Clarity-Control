import { describe, expect, it } from 'vitest';
import { SWIPE_DISTANCE, SWIPE_DURATION, SWIPE_EDGE, SWIPE_RATIO, swipeStep } from './swipeStep';

const width = 390;
const point = (x: number, y = 400, time = 1000) => ({ x, y, time });
const swipe = (dx: number, dy = 0, duration = 200, x = 100) =>
  swipeStep(point(x), point(x + dx, 400 + dy, 1000 + duration), width);

describe('finder swipe', () => {
  it('steps next on a left swipe and previous on a right swipe', () => {
    expect(swipe(-80)).toBe(1);
    expect(swipe(80)).toBe(-1);
  });
  it('needs horizontal travel of 40 px', () => {
    expect(swipe(-SWIPE_DISTANCE)).toBe(1);
    expect(swipe(-(SWIPE_DISTANCE - 1))).toBe(0);
  });
  it('needs a clearly horizontal gesture', () => {
    expect(swipe(-60, 39)).toBe(1);
    expect(swipe(-60, 40)).toBe(0);
    expect(swipe(-60, -60)).toBe(0);
    expect(swipe(60, -SWIPE_RATIO * 60)).toBe(0);
  });
  it('finishes within 600 ms', () => {
    expect(swipe(-80, 0, SWIPE_DURATION)).toBe(1);
    expect(swipe(-80, 0, SWIPE_DURATION + 1)).toBe(0);
    expect(swipe(-80, 0, -1)).toBe(0);
  });
  it('ignores a swipe that starts in a screen edge zone', () => {
    expect(swipe(-80, 0, 200, SWIPE_EDGE)).toBe(0);
    expect(swipe(80, 0, 200, width - SWIPE_EDGE)).toBe(0);
    expect(swipe(-80, 0, 200, SWIPE_EDGE + 1)).toBe(1);
    expect(swipe(80, 0, 200, width - SWIPE_EDGE - 1)).toBe(-1);
  });
  it('ignores vertical drags and taps', () => {
    expect(swipe(0, 100)).toBe(0);
    expect(swipe(0, 0, 50)).toBe(0);
  });
});
