// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let onIdle: typeof import('./idle').onIdle;
let preloadWorkspaces: typeof import('../workspacePreload').preloadWorkspaces;
let stop: (() => void) | undefined;
beforeEach(async () => {
  // The helper remembers the last input: each test gets its own.
  vi.resetModules();
  ({ onIdle } = await import('./idle'));
  ({ preloadWorkspaces } = await import('../workspacePreload'));
  vi.useFakeTimers();
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

it('is the browser’s own idle callback where there is one', () => {
  const ask = vi.fn(() => 7);
  const cancel = vi.fn();
  vi.stubGlobal('requestIdleCallback', ask);
  vi.stubGlobal('cancelIdleCallback', cancel);
  const listen = vi.spyOn(window, 'addEventListener');
  const run = vi.fn();
  onIdle(run)();
  expect(ask).toHaveBeenCalledExactlyOnceWith(run);
  expect(cancel).toHaveBeenCalledExactlyOnceWith(7);
  expect(listen).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  listen.mockRestore();
});

it.each(['keydown', 'pointerdown', 'wheel', 'input', 'touchstart'])(
  'waits in Safari until the person rests after %s',
  async (type) => {
    const run = vi.fn();
    stop = onIdle(run);
    // One step or key every 100 ms.
    for (let i = 0; i < 10; i++) {
      window.dispatchEvent(new Event(type));
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(run).toHaveBeenCalledOnce();
  },
);

it('waits in Safari while a part of the page still loads', async () => {
  document.body.innerHTML = '<nav aria-busy="true"></nav>';
  const run = vi.fn();
  stop = onIdle(run);
  await vi.advanceTimersByTimeAsync(5000);
  expect(run).not.toHaveBeenCalled();
  document.querySelector('nav')!.removeAttribute('aria-busy');
  await vi.advanceTimersByTimeAsync(250);
  expect(run).toHaveBeenCalledOnce();
});

it('gives a short turn in Safari, not at once, and none after it is cancelled', async () => {
  const left: number[] = [];
  onIdle((deadline) => {
    left.push(deadline.timeRemaining());
    vi.advanceTimersByTime(5);
    left.push(deadline.timeRemaining());
  });
  await vi.advanceTimersByTimeAsync(249);
  expect(left).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(left).toEqual([5, 0]);
  const run = vi.fn();
  onIdle(run)();
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).not.toHaveBeenCalled();
});

it('loads the tabs’ code ahead in Safari too, but not while somebody steps', async () => {
  document.body.innerHTML = '<main><h1>Editor ready</h1></main>';
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const loads = [vi.fn(async () => {}), vi.fn(async () => {})];
  stop = preloadWorkspaces(loads);
  for (let i = 0; i < 10; i++) {
    window.dispatchEvent(new Event('wheel'));
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(loads[0]).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  for (const load of loads) expect(load).toHaveBeenCalledOnce();
});
