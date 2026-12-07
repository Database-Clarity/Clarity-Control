// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLazyPage } from './AppLazyPage';
import { renderToStaticMarkup } from 'react-dom/server';
import { preloadWorkspaces, workspacePage } from './workspacePreload';

describe("AppLazyPage", () => {
it('renders code resolved by idle preload without mounting a Suspense loading stage', async () => {
  const fetchModule = vi.fn(async () => ({ default: () => <h1>Review changes</h1> }));
  const load = workspacePage(fetchModule);
  await load();
  const html = renderToStaticMarkup(<AppLazyPage load={load} />);
  expect(html).toContain('Review changes');
  expect(html).not.toContain('Loading page');
  expect(fetchModule).toHaveBeenCalledOnce();
});


it('keeps the retry boundary around a synchronously available page', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let fail = true;
  const load = workspacePage(async () => ({
    default: () => {
      if (fail) throw new Error('Temporary page error');
      return <h1>Recovered page</h1>;
    },
  }));
  await load();
  const host = document.createElement('div');
  const root = createRoot(host);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const expectedError = (event: ErrorEvent) => {
    if (event.error instanceof Error && event.error.message === 'Temporary page error')
      event.preventDefault();
  };
  window.addEventListener('error', expectedError);
  try {
    await act(async () => root.render(<AppLazyPage load={load} />));
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    fail = false;
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('h1')?.textContent).toBe('Recovered page');
  } finally {
    await act(async () => root.unmount());
    window.removeEventListener('error', expectedError);
    error.mockRestore();
  }
});


it('loads on first mount and retries a failed chunk without losing the surrounding page', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const load = vi
    .fn<NonNullable<Parameters<typeof AppLazyPage>[0]['load']>>()
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce({ default: () => <h1>Review matches</h1> });
  try {
    expect(load).not.toHaveBeenCalled();
    await act(async () =>
      root.render(
        <>
          <nav>Workspace</nav>
          <AppLazyPage load={load} />
        </>,
      ),
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load page");
    expect(host.querySelector('nav')?.textContent).toBe('Workspace');
    await act(async () => host.querySelector('button')!.click());
    expect(load).toHaveBeenCalledTimes(2);
    expect(host.querySelector('h1')?.textContent).toBe('Review matches');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    error.mockRestore();
  }
});
});

describe("workspacePreload", () => {
let frames: FrameRequestCallback[];

let callbacks: Map<number, IdleRequestCallback>;

let nextId: number;

let stop: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  frames = [];
  callbacks = new Map();
  nextId = 0;
  document.body.innerHTML = '<main><h1>Editor ready</h1></main>';
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    frames.push(run);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('requestIdleCallback', (run: IdleRequestCallback) => {
    callbacks.set(++nextId, run);
    return nextId;
  });
  vi.stubGlobal('cancelIdleCallback', (id: number) => callbacks.delete(id));
});

afterEach(() => {
  stop?.();
  stop = undefined;
  // Unstub first: the frame stubs were taken under fake timers.
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

const paint = () => {
  frames.shift()!(0);
  frames.shift()!(16);
};

async function idle(remaining = 20) {
  const [id, run] = callbacks.entries().next().value!;
  callbacks.delete(id);
  run({ didTimeout: false, timeRemaining: () => remaining });
  await vi.advanceTimersByTimeAsync(0);
}


it('uses short high-refresh idle windows but yields when time is exhausted or input is pending', async () => {
  const load = vi.fn(async () => {});
  const isInputPending = vi.fn(() => false);
  vi.stubGlobal('navigator', { scheduling: { isInputPending } });
  stop = preloadWorkspaces([load]);
  paint();
  await idle(0);
  expect(load).not.toHaveBeenCalled();
  isInputPending.mockReturnValue(true);
  await idle(6.7);
  expect(load).not.toHaveBeenCalled();
  isInputPending.mockReturnValue(false);
  await idle(6.7);
  expect(load).toHaveBeenCalledOnce();
});


it('waits for first paint and runs every loader sequentially in its supplied order', async () => {
  const order: number[] = [];
  let finish!: () => void;
  const first = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        order.push(1);
        finish = resolve;
      }),
  );
  const second = vi.fn(async () => {
    order.push(2);
  });
  stop = preloadWorkspaces([first, second]);
  expect(callbacks.size).toBe(0);
  paint();
  await idle();
  expect(order).toEqual([1]);
  expect(callbacks.size).toBe(0);
  finish();
  await vi.advanceTimersByTimeAsync(0);
  await idle();
  expect(order).toEqual([1, 2]);
});


it('pauses queued work throughout input bursts and cancels on role/unmount cleanup', async () => {
  const load = vi.fn(async () => {});
  stop = preloadWorkspaces([load]);
  paint();
  window.dispatchEvent(new Event('keydown'));
  expect(callbacks.size).toBe(0);
  await vi.advanceTimersByTimeAsync(200);
  window.dispatchEvent(new Event('wheel'));
  await vi.advanceTimersByTimeAsync(200);
  expect(callbacks.size).toBe(0);
  await vi.advanceTimersByTimeAsync(50);
  expect(callbacks.size).toBe(1);
  stop();
  expect(callbacks.size).toBe(0);
  expect(load).not.toHaveBeenCalled();
});


it.each([{ saveData: true }, { effectiveType: '2g' }, { effectiveType: '3g' }, { downlink: 1 }])(
  'skips constrained connections: %j',
  (connection) => {
    vi.stubGlobal('navigator', { connection });
    const load = vi.fn(async () => {});
    stop = preloadWorkspaces([load]);
    expect(frames).toHaveLength(0);
    expect(callbacks.size).toBe(0);
  },
);


it('uses the reported 4G class without rejecting its rounded bandwidth estimate', async () => {
  vi.stubGlobal('navigator', {
    connection: { effectiveType: '4g', downlink: 1.45, saveData: false },
  });
  const load = vi.fn(async () => {});
  stop = preloadWorkspaces([load]);
  paint();
  await idle();
  expect(load).toHaveBeenCalledOnce();
});


it('does not preload while the first route still shows its loading state', async () => {
  document.body.innerHTML = '<main><p role="status">Loading page…</p></main>';
  const load = vi.fn(async () => {});
  stop = preloadWorkspaces([load]);
  paint();
  await idle();
  expect(load).not.toHaveBeenCalled();
  document.querySelector('main')!.innerHTML = '<h1>Ready</h1>';
  await vi.advanceTimersByTimeAsync(0);
  await idle();
  expect(load).not.toHaveBeenCalled();
  paint();
  await idle();
  expect(load).toHaveBeenCalledOnce();
});


it('uses idle time after workspace paint while asynchronous reference matching continues', async () => {
  document.body.innerHTML = '<main><h1>Editor</h1><p role="status">Matching Compendium…</p></main>';
  const load = vi.fn(async () => {});
  stop = preloadWorkspaces([load]);
  paint();
  await idle();
  expect(load).toHaveBeenCalledOnce();
});
});
