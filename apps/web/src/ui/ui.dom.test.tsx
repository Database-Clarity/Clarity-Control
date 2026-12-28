// @vitest-environment jsdom
import { act, createElement, createRef, lazy, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SkeletonBoundary, SkeletonLine, skeletonLineWidths, skeletonMinimumMs, SkeletonRegion, SkeletonRows, SkeletonSuspense, skeletonTextShape, useSkeletonVisible } from './Skeleton';
import { useSettingsStore } from '../stores/settings';
import { PaneDivider } from './PaneDivider';
import { type PaneDividerOptions, usePaneDivider } from './usePaneDivider';
import { PanelRow } from './PanelRow';
import { ownsPortaledPopover, Popover } from './Popover';
import { RightPane, RightPaneHeader, RightPaneTabsContext, usePaneTabsWidth } from './RightPane';
import { VirtualList } from './VirtualList';
import { focusOnOpen, isTextEntry } from './focus';
import { Dialog } from './Dialog';
import { observeNativeDialogShortcutOwner, registerWorkspaceShortcutOwner, workspaceShortcutOwners, workspaceShortcutsBlocked } from './interaction';
import { applyTheme, resolveTheme, systemTheme, themeColors, watchSystemTheme } from './theme';
import { useElementWidth } from './useElementWidth';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { trackKeyboardInset, useKeyboardInset } from './useKeyboardInset';
import { compactQuery, phoneQuery, uiScaleEvent, useMedia } from './useMedia';

describe("Skeleton", () => {
let root: Root;

let host: HTMLDivElement;

let frames: Map<number, FrameRequestCallback>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  frames = new Map();
  let serial = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++serial, callback);
    return serial;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

function Pending({
  pending,
  entry = 1,
  content = true,
}: {
  pending: boolean;
  entry?: number;
  content?: boolean;
}) {
  const visible = useSkeletonVisible(pending, entry, content);
  return visible ? (
    <SkeletonRegion>
      <SkeletonLine width={58} />
    </SkeletonRegion>
  ) : (
    <span>Retained content</span>
  );
}

async function frame() {
  const batch = [...frames.values()];
  frames.clear();
  await act(async () => batch.forEach((callback) => callback(0)));
}


it('keeps quick results visible and never flashes a skeleton before the second frame', async () => {
  await act(async () => root.render(createElement(Pending, { pending: true })));
  expect(host.textContent).toBe('Retained content');
  await frame();
  expect(host.textContent).toBe('Retained content');
  await act(async () => root.render(createElement(Pending, { pending: false })));
  // The only remaining callback ends the unused loading cycle, without showing bars.
  await frame();
  expect(frames.size).toBe(0);
  expect(host.querySelector('[aria-hidden]')).toBeNull();
});


it('reveals on the second frame and retains the region across consecutive entries', async () => {
  await act(async () => root.render(createElement(Pending, { pending: true })));
  await frame();
  await frame();
  const region = host.querySelector('[aria-hidden]');
  expect(region).not.toBeNull();
  await act(async () => root.render(createElement(Pending, { pending: true, entry: 2 })));
  expect(host.querySelector('[aria-hidden]')).toBe(region);
  // The newer entry gets its own two frames; ready within them, it shows directly.
  expect(frames.size).toBeGreaterThan(0);
  await act(async () => root.render(createElement(Pending, { pending: false, entry: 2 })));
  expect(host.textContent).toBe('Retained content');
});


describe('minimum visible time', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const shown = () => host.querySelector('[aria-hidden]') !== null;

  it('keeps a shown skeleton for the minimum when the load finishes early, then swaps in', async () => {
    await act(async () => root.render(createElement(Pending, { pending: true })));
    await frame();
    await frame();
    expect(shown()).toBe(true);
    await act(async () => vi.advanceTimersByTime(100));
    await act(async () => root.render(createElement(Pending, { pending: false })));
    expect(shown()).toBe(true);
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs - 101));
    expect(shown()).toBe(true);
    await act(async () => vi.advanceTimersByTime(1));
    expect(host.textContent).toBe('Retained content');
  });

  it('swaps in at once after a slow load that outlasted the minimum', async () => {
    await act(async () => root.render(createElement(Pending, { pending: true })));
    await frame();
    await frame();
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs + 500));
    await act(async () => root.render(createElement(Pending, { pending: false })));
    expect(host.textContent).toBe('Retained content');
  });

  it('starts over for a step during the minimum: a slow entry gets a fresh minimum, no stacking', async () => {
    await act(async () => root.render(createElement(Pending, { pending: true })));
    await frame();
    await frame();
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs - 100));
    await act(async () => root.render(createElement(Pending, { pending: true, entry: 2 })));
    await frame();
    await frame();
    await act(async () => vi.advanceTimersByTime(50));
    await act(async () => root.render(createElement(Pending, { pending: false, entry: 2 })));
    expect(shown()).toBe(true);
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs - 50));
    expect(host.textContent).toBe('Retained content');
  });

  it('shows a first load at once and never paints it when ready before its first frame', async () => {
    await act(async () => root.render(createElement(Pending, { pending: true, content: false })));
    expect(shown()).toBe(true);
    await act(async () => root.render(createElement(Pending, { pending: false, content: false })));
    expect(host.textContent).toBe('Retained content');
  });

  it('keeps a painted first load for the minimum from its paint stamp', async () => {
    await act(async () => root.render(createElement(Pending, { pending: true, content: false })));
    await frame();
    await act(async () => vi.advanceTimersByTime(0));
    await act(async () => root.render(createElement(Pending, { pending: false, content: false })));
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs - 1));
    expect(shown()).toBe(true);
    await act(async () => vi.advanceTimersByTime(1));
    expect(shown()).toBe(false);
  });

  it('bounds the wait when no frame ever renders', async () => {
    await act(async () => root.render(createElement(Pending, { pending: true, content: false })));
    await act(async () => vi.advanceTimersByTime(500));
    await act(async () => root.render(createElement(Pending, { pending: true, content: false })));
    // Still loading at 500 ms; the page renders no frames, so the stamp falls back at 1000 ms.
    await act(async () => vi.advanceTimersByTime(500));
    await act(async () => root.render(createElement(Pending, { pending: false, content: false })));
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs - 1));
    expect(shown()).toBe(true);
    await act(async () => vi.advanceTimersByTime(1));
    expect(shown()).toBe(false);
  });

  it('restarts the minimum at the first frame after a no-frame fallback stamp', async () => {
    await act(async () => root.render(createElement(Pending, { pending: true, content: false })));
    // No frame renders (hidden, throttled, or frozen page): the fallback stamps at 1000 ms.
    await act(async () => vi.advanceTimersByTime(4000));
    expect(shown()).toBe(true);
    await frame(); // Rendering resumes: this frame paints the skeleton.
    await act(async () => vi.advanceTimersByTime(0));
    await act(async () => vi.advanceTimersByTime(10));
    await act(async () => root.render(createElement(Pending, { pending: false, content: false })));
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs - 11));
    expect(shown()).toBe(true);
    await act(async () => vi.advanceTimersByTime(1));
    expect(shown()).toBe(false);
  });

  it('holds a load that finishes between the resume frame and its stamp', async () => {
    await act(async () => root.render(createElement(Pending, { pending: true, content: false })));
    await act(async () => vi.advanceTimersByTime(4000));
    await frame(); // Resume frame; its stamp task has not run yet.
    await act(async () => root.render(createElement(Pending, { pending: false, content: false })));
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs - 1));
    expect(shown()).toBe(true);
    await act(async () => vi.advanceTimersByTime(1));
    expect(shown()).toBe(false);
  });

  it('swaps in when the document turns hidden while a ready load waits for its stamp', async () => {
    await act(async () => root.render(createElement(Pending, { pending: true, content: false })));
    await frame(); // Painted; the stamp task has not run.
    await act(async () => root.render(createElement(Pending, { pending: false, content: false })));
    expect(shown()).toBe(true);
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      await act(async () => document.dispatchEvent(new Event('visibilitychange')));
      expect(shown()).toBe(false);
    } finally {
      hidden.mockRestore();
    }
  });

  it('counts the minimum from the paint after a busy reveal frame, not from the commit', async () => {
    await act(async () => root.render(createElement(Pending, { pending: true })));
    await frame();
    await frame(); // Commits the skeleton inside this frame callback.
    expect(shown()).toBe(true);
    // The frame that paints it is busy for 70 ms; the stamp task runs after that paint.
    vi.setSystemTime(Date.now() + 70);
    await act(async () => vi.advanceTimersByTime(0));
    await act(async () => vi.advanceTimersByTime(100));
    await act(async () => root.render(createElement(Pending, { pending: false })));
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs - 101));
    expect(shown()).toBe(true);
    await act(async () => vi.advanceTimersByTime(1));
    expect(shown()).toBe(false);
  });

  it('holds a first load that finished between its paint frame and the stamp', async () => {
    await act(async () => root.render(createElement(Pending, { pending: true, content: false })));
    await frame(); // The paint frame; its stamp task has not run yet.
    await act(async () => root.render(createElement(Pending, { pending: false, content: false })));
    vi.setSystemTime(Date.now() + 40);
    await act(async () => vi.advanceTimersByTime(0)); // Stamp lands after the load finished.
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs - 1));
    expect(shown()).toBe(true);
    await act(async () => vi.advanceTimersByTime(1));
    expect(host.textContent).toBe('Retained content');
  });

  it('swaps in directly when the document is hidden and nothing painted', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      await act(async () => root.render(createElement(Pending, { pending: true, content: false })));
      await act(async () =>
        root.render(createElement(Pending, { pending: false, content: false })),
      );
      expect(shown()).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  });
});


it('shows first loads immediately, requesting only the frame for its paint stamp', async () => {
  await act(async () => root.render(createElement(Pending, { pending: true, content: false })));
  expect(host.querySelector('[aria-hidden]')).not.toBeNull();
  expect(frames.size).toBe(1);
});


it('cancels a superseded reveal and starts the newer entry window', async () => {
  await act(async () => root.render(createElement(Pending, { pending: true })));
  await frame();
  await act(async () => root.render(createElement(Pending, { pending: true, entry: 2 })));
  expect(frames.size).toBeGreaterThan(0);
  await frame();
  expect(host.textContent).toBe('Retained content');
  await frame();
  expect(host.querySelector('[aria-hidden]')).not.toBeNull();
});


it('sizes known text from character counts, preserves blank rows, and handles wrapping', () => {
  expect(skeletonLineWidths(skeletonTextShape('abcdefghij\n\nabc'), 100, 10)).toEqual([46, 0, 14]);
  expect(skeletonLineWidths(skeletonTextShape('a'.repeat(50)), 100, 10)).toEqual([100, 100, 28]);
  expect(skeletonLineWidths(skeletonTextShape('abcdefghij', 1), 100, 10)).toEqual([49]);
});


it('bounds table rows to the cached viewport capacity and hides all bars from accessibility', async () => {
  await act(async () =>
    root.render(
      <SkeletonRegion>
        <SkeletonRows count={50} maxRows={4} />
      </SkeletonRegion>,
    ),
  );
  expect(host.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
  expect(host.firstElementChild?.children).toHaveLength(4);
});


it('removes old content immediately, skips fast-load shimmer, and exposes errors immediately', async () => {
  const render = (pending: boolean, identity: number, error = false) =>
    act(async () =>
      root.render(
        createElement(
          SkeletonBoundary,
          { pending, identity, error, label: 'Loading item' },
          createElement('p', null, error ? 'Failed' : `Item ${identity}`),
        ),
      ),
    );
  await render(false, 1);
  expect(host.textContent).toBe('Item 1');
  await render(true, 2);
  expect(host.textContent).not.toContain('Item 1');
  expect(host.querySelector('[aria-hidden]')).toBeNull();
  await frame();
  await render(false, 2);
  expect(host.textContent).toBe('Item 2');
  await render(true, 3);
  await frame();
  await frame();
  expect(host.querySelector('[aria-hidden]')).not.toBeNull();
  await render(false, 3, true);
  expect(host.textContent).toBe('Failed');
});


it('keeps resolved children behind the shown skeleton until its minimum elapses', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  try {
    let resolve!: (value: { default: () => React.ReactElement }) => void;
    const Page = lazy(
      () =>
        new Promise<{ default: () => React.ReactElement }>((done) => {
          resolve = done;
        }),
    );
    await act(async () =>
      root.render(
        createElement(SkeletonSuspense, { label: 'Loading page', children: createElement(Page) }),
      ),
    );
    await frame();
    await frame();
    await act(async () => resolve({ default: () => createElement('p', null, 'Ready') }));
    expect(host.querySelector('[hidden]')?.textContent).toBe('Ready');
    expect(host.querySelector('[aria-hidden]')).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs));
    expect(host.querySelector('[hidden]')).toBeNull();
    expect(host.textContent).toBe('Ready');
  } finally {
    vi.useRealTimers();
  }
});


it('hands a shown parent clock to nested boundaries instead of stacking minimums', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  let resolve!: (value: { default: (props: { pending: boolean }) => React.ReactElement }) => void;
  const Page = lazy(
    () =>
      new Promise<{ default: (props: { pending: boolean }) => React.ReactElement }>((done) => {
        resolve = done;
      }),
  );
  const draw = (outer: boolean, inner: boolean) =>
    act(async () =>
      root.render(
        <SkeletonBoundary pending={outer} label="Outer">
          <SkeletonSuspense label="Loading import">
            <Page pending={inner} />
          </SkeletonSuspense>
        </SkeletonBoundary>,
      ),
    );
  const paint = () =>
    act(async () => {
      const batch = [...frames.values()];
      frames.clear();
      batch.forEach((callback) => callback(0));
    });
  try {
    await draw(true, true);
    await paint();
    await paint();
    await act(async () => vi.advanceTimersByTime(100));
    await draw(false, true);
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs - 100));
    expect(host.textContent).toBe('Loading import');
    // A slow lazy import can take more than two frames after its parent finishes.
    // Its pending Suspense holder keeps the cycle open until the import commits.
    await paint();
    await paint();
    await act(async () => vi.advanceTimersByTime(100));
    await act(async () =>
      resolve({
        default: ({ pending }) => (
          <SkeletonBoundary pending={pending} label="Inner">
            <p>Ready</p>
          </SkeletonBoundary>
        ),
      }),
    );
    expect(host.textContent).toBe('Inner');
    await paint();
    await paint();
    await draw(false, false);
    expect(host.textContent).toBe('Ready');
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});


it('does not flash a boundary whose warm result commits before frame two', async () => {
  await act(async () =>
    root.render(
      <SkeletonBoundary pending label="Warm">
        <p>Ready</p>
      </SkeletonBoundary>,
    ),
  );
  await frame();
  await act(async () =>
    root.render(
      <SkeletonBoundary pending={false} label="Warm">
        <p>Ready</p>
      </SkeletonBoundary>,
    ),
  );
  expect(host.querySelector('[aria-hidden]')).toBeNull();
  expect(host.textContent).toBe('Ready');
});


it('shares the minimum with a descendant mounting the frame after its parent reveals', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  function AfterReveal({ pending }: { pending: boolean }) {
    const [mounted, setMounted] = useState(false);
    useLayoutEffect(() => {
      const next = requestAnimationFrame(() => flushSync(() => setMounted(true)));
      return () => cancelAnimationFrame(next);
    }, []);
    return mounted ? (
      <SkeletonBoundary pending={pending} label="Inner">
        <p>Ready</p>
      </SkeletonBoundary>
    ) : null;
  }
  const draw = (outer: boolean, inner: boolean) =>
    act(async () =>
      root.render(
        <SkeletonBoundary pending={outer} label="Outer">
          <AfterReveal pending={inner} />
        </SkeletonBoundary>,
      ),
    );
  try {
    await draw(true, true);
    await frame();
    await frame();
    await draw(false, true);
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs));
    expect(host.textContent).toBe('');
    await act(async () => vi.advanceTimersByTime(16));
    await frame();
    expect(host.textContent).toBe('Inner');
    await frame();
    await frame();
    await act(async () => vi.advanceTimersByTime(50));
    await draw(false, false);
    expect(host.textContent).toBe('Ready');
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});


it.each(['boundary', 'suspense'])(
  'starts a new navigation minimum through an already mounted intermediate %s',
  async (intermediate) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const paint = () =>
      act(async () => {
        const batch = [...frames.values()];
        frames.clear();
        batch.forEach((callback) => callback(0));
      });
    const draw = (navigation: number, outer: boolean, inner: boolean) =>
      act(async () =>
        root.render(
          <SkeletonBoundary identity={navigation} pending={outer} label="Layout">
            {intermediate === 'boundary' ? (
              <SkeletonBoundary pending={false} label="Page">
                <SkeletonBoundary identity={navigation} pending={inner} label="Detail">
                  <p>Ready {navigation}</p>
                </SkeletonBoundary>
              </SkeletonBoundary>
            ) : (
              <SkeletonSuspense label="Page">
                <SkeletonBoundary identity={navigation} pending={inner} label="Detail">
                  <p>Ready {navigation}</p>
                </SkeletonBoundary>
              </SkeletonSuspense>
            )}
          </SkeletonBoundary>,
        ),
      );
    try {
      await draw(1, true, false);
      await paint();
      await paint();
      await draw(1, false, false);
      await act(async () => vi.advanceTimersByTime(1000));
      expect(host.textContent).toBe('Ready 1');
      await draw(2, false, true);
      await paint();
      await paint();
      expect(host.querySelector('[aria-hidden]')).not.toBeNull();
      await act(async () => vi.advanceTimersByTime(50));
      await draw(2, false, false);
      expect(host.querySelector('[aria-hidden]')).not.toBeNull();
      await act(async () => vi.advanceTimersByTime(skeletonMinimumMs - 50));
      expect(host.textContent).toBe('Ready 2');
    } finally {
      vi.useRealTimers();
    }
  },
);


it('shares the elapsed parent minimum with a first-load hook consumer', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const paint = () =>
    act(async () => {
      const batch = [...frames.values()];
      frames.clear();
      batch.forEach((callback) => callback(0));
    });
  const draw = (outer: boolean, inner: boolean) =>
    act(async () =>
      root.render(
        <SkeletonBoundary pending={outer} label="Layout">
          <Pending pending={inner} content={false} />
        </SkeletonBoundary>,
      ),
    );
  try {
    await draw(true, true);
    await paint();
    await paint();
    await draw(false, true);
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs));
    expect(host.querySelector('[aria-hidden]')).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(50));
    await draw(false, false);
    expect(host.querySelector('[aria-hidden]')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});


it('gives a later nested selection its own minimum while its parent stays mounted', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const paint = () =>
    act(async () => {
      const batch = [...frames.values()];
      frames.clear();
      batch.forEach((callback) => callback(0));
    });
  const draw = (entry: number, pending: boolean) =>
    act(async () =>
      root.render(
        <SkeletonBoundary pending={false} identity="same-route" label="Page">
          <SkeletonBoundary pending={pending} identity={entry} label="Selection">
            <p>Ready {entry}</p>
          </SkeletonBoundary>
        </SkeletonBoundary>,
      ),
    );
  try {
    await draw(1, true);
    await paint();
    await paint();
    await draw(1, false);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(host.textContent).toBe('Ready 1');
    await paint(); // The idle browser frame ends the completed cycle.
    await draw(2, true);
    expect(host.textContent).not.toContain('Ready 1');
    await paint();
    await paint();
    expect(host.querySelector('[aria-hidden]')).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(50));
    await draw(2, false);
    expect(host.querySelector('[aria-hidden]')).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs - 50));
    expect(host.textContent).toBe('Ready 2');
  } finally {
    vi.useRealTimers();
  }
});


it('gives a reload on the same boundary a fresh minimum', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const draw = (pending: boolean) =>
    act(async () =>
      root.render(
        <SkeletonBoundary pending={pending} label="Reloadable rows">
          <p>Ready</p>
        </SkeletonBoundary>,
      ),
    );
  try {
    await draw(true);
    await frame();
    await frame();
    await draw(false);
    await act(async () => vi.advanceTimersByTime(1000));
    await frame(); // The idle browser frame ends the completed cycle.
    await draw(true);
    await frame();
    await frame();
    expect(host.querySelector('[aria-hidden]')).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(50));
    await draw(false);
    expect(host.querySelector('[aria-hidden]')).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs - 50));
    expect(host.textContent).toBe('Ready');
  } finally {
    vi.useRealTimers();
  }
});
});

describe("PaneDivider", () => {
type Options = Partial<PaneDividerOptions>;

const key = 'editor:left';

let host: HTMLDivElement;

let root: Root;

let containerWidth = 1280;

let notify: (entries?: ResizeObserverEntry[]) => void = () => {};

let disconnected = 0;


function Harness(options: Options) {
  const { columns = true, ...rest } = options as Options & { columns?: boolean };
  const pane = usePaneDivider({
    storeKey: key,
    sizes: 'start',
    min: 280,
    max: 480,
    defaultWidth: 336,
    reserve: 480,
    ...rest,
  });
  if (!columns) return <output data-width>{pane.width}</output>;
  return (
    <div ref={pane.containerRef}>
      <output data-width>{pane.width}</output>
      <PaneDivider {...pane.divider} label="Resize left column" />
    </div>
  );
}

function render(options: Options & { columns?: boolean } = {}) {
  act(() => root.render(<Harness {...options} />));
  return host.querySelector('[role="separator"]') as HTMLDivElement;
}

const shown = () => Number(host.querySelector('[data-width]')?.textContent);

const stored = () => useSettingsStore.getState().device.panes[key];

function press(element: HTMLElement, name: string, init: KeyboardEventInit = {}) {
  act(() => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...init }));
  });
}

function pointer(element: HTMLElement, type: string, clientX: number, init: MouseEventInit = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX,
    ...init,
  });
  Object.defineProperty(event, 'pointerId', { value: 3 });
  act(() => {
    element.dispatchEvent(event);
  });
  return event;
}

function capturing(element: HTMLElement) {
  element.setPointerCapture = vi.fn();
  element.hasPointerCapture = vi.fn(() => true);
  element.releasePointerCapture = vi.fn();
}


beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  containerWidth = 1280;
  disconnected = 0;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      report: (entries: ResizeObserverEntry[]) => void;
      constructor(callback: (entries: ResizeObserverEntry[]) => void) {
        this.report = callback;
        notify = (entries = []) => callback(entries);
      }
      observe(target: Element) {
        // A real observer reports each new target once, before the next paint (here at once,
        // inside the synchronous act, so the first commit already has it).
        this.report([
          {
            target,
            borderBoxSize: [{ inlineSize: containerWidth, blockSize: 500 }],
          } as unknown as ResizeObserverEntry,
        ]);
      }
      disconnect() {
        disconnected++;
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ width: containerWidth, left: 0 }) as DOMRect,
  );
  useSettingsStore.setState({ device: { ...useSettingsStore.getState().device, panes: {} } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});


describe('PaneDivider', () => {
  it('is a labelled vertical separator with the pane width as its value', () => {
    const divider = render();
    expect(divider.getAttribute('role')).toBe('separator');
    expect(divider.getAttribute('aria-label')).toBe('Resize left column');
    expect(divider.getAttribute('aria-orientation')).toBe('vertical');
    expect(divider.tabIndex).toBe(0);
    expect(divider.getAttribute('aria-valuemin')).toBe('280');
    expect(divider.getAttribute('aria-valuemax')).toBe('480');
    expect(divider.getAttribute('aria-valuenow')).toBe('336');
    expect(divider.hasAttribute('aria-expanded')).toBe(false);
  });

  it('takes its first width synchronously, before any interaction', () => {
    useSettingsStore.getState().setPane(key, { width: 400, collapsed: false });
    render();
    expect(shown()).toBe(400);
  });

  it('resumes at its known width and clamps from observer bounds without forcing layout', () => {
    useSettingsStore.getState().setPane(key, { width: 440, collapsed: false });
    render();
    expect(shown()).toBe(440);
    render({ paused: true });
    const geometry = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
    geometry.mockClear();
    containerWidth = 900;
    render({ paused: false });
    // The observer's first report (its border box) clamps before paint, reading no geometry.
    expect(shown()).toBe(404);
    expect(stored()?.width).toBe(440);
    expect(geometry).not.toHaveBeenCalled();
  });

  it('opens again at the width last measured there, and follows a window that changed since', () => {
    const storeKey = 'test:return';
    const defaultWidth = (width: number) => width / 4;
    render({ storeKey, defaultWidth });
    expect(shown()).toBe(320);
    const again = () => {
      act(() => root.unmount());
      root = createRoot(host);
      const first: number[] = [];
      function First() {
        const pane = usePaneDivider({ storeKey, sizes: 'start', min: 0, max: 999, defaultWidth });
        first.push(pane.width);
        return <div ref={pane.containerRef} data-width={pane.width} />;
      }
      act(() => root.render(<First />));
      return first;
    };
    // The first render has the width already: nothing is laid out for another width first.
    expect(new Set(again())).toEqual(new Set([320]));
    containerWidth = 1000;
    const changed = again();
    expect(changed[0]).toBe(320);
    expect(changed.at(-1)).toBe(250);
    expect(new Set(again())).toEqual(new Set([250]));
    // A hidden container reports 0, which is not a width to start from.
    containerWidth = 0;
    again();
    containerWidth = 1000;
    expect(new Set(again())).toEqual(new Set([250]));
  });

  it('measures and observes a container that mounts after measuring resumed (skeleton)', () => {
    useSettingsStore.getState().setPane(key, { width: 600, collapsed: false });
    const defaultWidth = (width: number) => (width ? Math.round(width / 3) : 280);
    // Unpaused, but a skeleton is still up: no container yet.
    render({ columns: false, defaultWidth, max: 2000 });
    containerWidth = 1000;
    render({ defaultWidth, max: 2000 });
    // Saved 600 is clamped to the measured room: 1000 - 480 reserve - 16 track.
    expect(shown()).toBe(504);
    act(() => useSettingsStore.getState().setPane(key, null));
    expect(shown()).toBe(333);
    act(() =>
      notify([
        { borderBoxSize: [{ inlineSize: 1200, blockSize: 500 }] } as unknown as ResizeObserverEntry,
      ]),
    );
    expect(shown()).toBe(400);
    act(() => useSettingsStore.getState().setPane(key, { width: 900, collapsed: false }));
    act(() =>
      notify([
        { borderBoxSize: [{ inlineSize: 800, blockSize: 500 }] } as unknown as ResizeObserverEntry,
      ]),
    );
    expect(shown()).toBe(304);
  });

  it('moves 8px per arrow and 32px with Shift, and stops at the limits', () => {
    const divider = render();
    press(divider, 'ArrowRight');
    expect(shown()).toBe(344);
    press(divider, 'ArrowRight', { shiftKey: true });
    expect(shown()).toBe(376);
    press(divider, 'ArrowLeft');
    expect(shown()).toBe(368);
    for (let index = 0; index < 10; index++) press(divider, 'ArrowRight', { shiftKey: true });
    expect(shown()).toBe(480);
    expect(stored()?.width).toBe(480);
    press(divider, 'Home');
    expect(shown()).toBe(280);
    press(divider, 'ArrowLeft');
    expect(shown()).toBe(280);
  });

  it('ignores arrows with Ctrl, Alt or Meta so browser and screen-reader shortcuts keep working', () => {
    const divider = render();
    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true, bubbles: true });
    act(() => {
      divider.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(stored()).toBeUndefined();
  });

  describe('at another interface scale', () => {
    // The settings store re-applies the real root font size on every device change, so the root
    // size is stubbed here (as the browser would compute it) and announced like the store does.
    let rootPx = 16;
    const setRoot = (px: number) => {
      rootPx = px;
      act(() => void window.dispatchEvent(new Event('clarity-ui-scale')));
    };
    beforeEach(() => {
      rootPx = 16;
      const real = window.getComputedStyle.bind(window);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
        element === document.documentElement
          ? ({ fontSize: `${rootPx}px` } as CSSStyleDeclaration)
          : real(element, pseudo),
      );
      // The factor is read once per announcement, so a fresh stub is announced too.
      setRoot(16);
    });

    it('scales limits, the default and the saved size from design pixels, and follows a scale change', () => {
      containerWidth = 1920;
      setRoot(24); // 150 %
      const divider = render({ sizes: 'end', min: 320, max: 640, defaultWidth: 384 });
      expect(shown()).toBe(576);
      expect(divider.getAttribute('aria-valuemin')).toBe('480');
      expect(divider.getAttribute('aria-valuemax')).toBe('960');
      // A saved size is design pixels: 400 is 600 on screen at 150 %, and 340 at 85 %.
      act(() => useSettingsStore.getState().setPane(key, { width: 400, collapsed: false }));
      expect(shown()).toBe(600);
      setRoot(13.6);
      expect(shown()).toBe(340);
      setRoot(16);
      expect(shown()).toBe(400);
    });

    it('saves a keyboard resize in design pixels, so another scale shows the same share', () => {
      containerWidth = 1920;
      setRoot(24);
      const divider = render({ sizes: 'end', min: 320, max: 640, defaultWidth: 384 });
      press(divider, 'ArrowLeft'); // one 8px design step = 12px on screen
      expect(shown()).toBe(588);
      expect(stored()).toEqual({ width: 392, collapsed: false });
      setRoot(16);
      expect(shown()).toBe(392);
    });

    it('reads the root size once per announcement, not on every pane mount', () => {
      const rootReads = () =>
        vi
          .mocked(window.getComputedStyle)
          .mock.calls.filter(([element]) => element === document.documentElement).length;
      containerWidth = 1920;
      const before = rootReads();
      const pane = { sizes: 'end', min: 320, max: 640, defaultWidth: 384 } as const;
      act(() =>
        root.render(
          <>
            <Harness {...pane} />
            <Harness {...pane} />
          </>,
        ),
      );
      expect(rootReads()).toBe(before + 1);
      expect(shown()).toBe(384);
      setRoot(24);
      expect(rootReads()).toBe(before + 2);
      expect(shown()).toBe(576);
    });

    it('keeps the editor its minimum share: the viewport clamp uses scaled reserve and divider', () => {
      setRoot(24);
      containerWidth = 1500;
      render({ sizes: 'end', min: 320, max: 640, defaultWidth: 640, reserve: 480 });
      // 1500 - 480*1.5 reserve - 16*1.5 divider = 756 available; the pane wants 960.
      expect(shown()).toBe(756);
    });
  });

  it('reverses the arrows for a pane after the divider', () => {
    const divider = render({ sizes: 'end', min: 320, max: 640, defaultWidth: 384 });
    expect(shown()).toBe(384);
    press(divider, 'ArrowLeft');
    expect(shown()).toBe(392);
    press(divider, 'ArrowRight', { shiftKey: true });
    expect(shown()).toBe(360);
  });

  it('uses Home and End as the smallest and largest size when the pane cannot collapse', () => {
    const divider = render();
    press(divider, 'Enter');
    expect(stored()).toBeUndefined();
    press(divider, 'Home');
    expect(shown()).toBe(280);
    press(divider, 'End');
    expect(shown()).toBe(480);
    expect(divider.hasAttribute('aria-expanded')).toBe(false);
  });

  it('collapses on Home or Enter, restores on End, Enter or the growing arrow, only when asked', () => {
    const divider = render({ collapsible: true });
    press(divider, 'ArrowRight', { shiftKey: true });
    expect(shown()).toBe(368);
    press(divider, 'Home');
    expect(shown()).toBe(0);
    expect(divider.getAttribute('aria-expanded')).toBe('false');
    expect(divider.getAttribute('aria-valuenow')).toBe('0');
    expect(divider.getAttribute('aria-valuemin')).toBe('0');
    expect(stored()).toEqual({ width: 368, collapsed: true, lastExpanded: 368 });
    // The shrinking arrow never reaches zero by itself, and does nothing while collapsed.
    press(divider, 'ArrowLeft');
    expect(shown()).toBe(0);
    press(divider, 'End');
    expect(shown()).toBe(368);
    expect(divider.getAttribute('aria-expanded')).toBe('true');
    press(divider, 'Enter');
    expect(shown()).toBe(0);
    press(divider, 'ArrowRight');
    expect(shown()).toBe(368);
    press(divider, 'Enter');
    press(divider, 'Enter');
    expect(shown()).toBe(368);
  });

  it('never goes below the minimum by shrinking, even when collapsible', () => {
    const divider = render({ collapsible: true });
    press(divider, 'Home');
    press(divider, 'End');
    for (let index = 0; index < 20; index++) press(divider, 'ArrowLeft', { shiftKey: true });
    expect(shown()).toBe(280);
    expect(stored()?.collapsed).toBe(false);
  });

  it('shows a clamped width on a narrow container without overwriting the chosen one', () => {
    useSettingsStore.getState().setPane(key, { width: 440, collapsed: false });
    containerWidth = 900;
    const divider = render();
    // 900 - 480 for the main pane - 16 for the handle = 404 available.
    expect(shown()).toBe(404);
    expect(divider.getAttribute('aria-valuemax')).toBe('404');
    expect(stored()?.width).toBe(440);
    containerWidth = 1280;
    act(() => notify());
    expect(shown()).toBe(440);
    containerWidth = 700;
    act(() => notify());
    // Even the minimum no longer fits: the main pane keeps its width, this pane gives way.
    expect(shown()).toBe(204);
    expect(divider.getAttribute('aria-valuemin')).toBe('204');
    expect(stored()?.width).toBe(440);
  });

  it('resets to the default on double click and removes only its own saved size', () => {
    useSettingsStore.getState().setPane('editor:right', { width: 500, collapsed: false });
    const divider = render();
    press(divider, 'ArrowRight');
    expect(stored()?.width).toBe(344);
    act(() => {
      divider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(shown()).toBe(336);
    expect(stored()).toBeUndefined();
    expect(useSettingsStore.getState().device.panes['editor:right']?.width).toBe(500);
  });

  it('follows Reset pane widths at once', () => {
    useSettingsStore.getState().setPane(key, { width: 450, collapsed: false });
    render();
    expect(shown()).toBe(450);
    act(() => {
      useSettingsStore.getState().resetPaneWidths();
    });
    expect(shown()).toBe(336);
  });

  it('keeps its size in memory only when persistence is off (phone)', () => {
    const divider = render({ persist: false });
    useSettingsStore.getState().setPane(key, { width: 450, collapsed: false });
    expect(shown()).toBe(336);
    press(divider, 'ArrowRight');
    expect(shown()).toBe(344);
    expect(stored()?.width).toBe(450);
  });

  it('drags by the pointer distance and saves once, on release', () => {
    const divider = render();
    capturing(divider);
    const down = pointer(divider, 'pointerdown', 340);
    expect(down.defaultPrevented).toBe(true);
    expect(divider.setPointerCapture).toHaveBeenCalledWith(3);
    expect(document.activeElement).toBe(divider);
    pointer(divider, 'pointermove', 380);
    expect(shown()).toBe(376);
    expect(divider.getAttribute('data-dragging')).toBe('true');
    expect(stored()).toBeUndefined();
    pointer(divider, 'pointermove', 900);
    expect(shown()).toBe(480);
    pointer(divider, 'pointerup', 900);
    expect(stored()?.width).toBe(480);
    expect(divider.hasAttribute('data-dragging')).toBe(false);
    expect(divider.releasePointerCapture).toHaveBeenCalledWith(3);
  });

  it('drags a pane after the divider the other way', () => {
    const divider = render({ sizes: 'end', min: 320, max: 640, defaultWidth: 384 });
    capturing(divider);
    pointer(divider, 'pointerdown', 900);
    pointer(divider, 'pointermove', 860);
    expect(shown()).toBe(424);
    pointer(divider, 'pointerup', 860);
    expect(stored()?.width).toBe(424);
  });

  it('does not save a click, a right click or a cancelled or lost drag', () => {
    const divider = render();
    capturing(divider);
    pointer(divider, 'pointerdown', 340);
    pointer(divider, 'pointerup', 340);
    expect(stored()).toBeUndefined();

    const secondary = pointer(divider, 'pointerdown', 340, { button: 2 });
    expect(secondary.defaultPrevented).toBe(false);
    pointer(divider, 'pointermove', 400);
    expect(shown()).toBe(336);

    pointer(divider, 'pointerdown', 340);
    pointer(divider, 'pointermove', 400);
    expect(shown()).toBe(396);
    pointer(divider, 'pointercancel', 400);
    expect(shown()).toBe(336);
    pointer(divider, 'pointermove', 450);
    expect(shown()).toBe(336);

    pointer(divider, 'pointerdown', 340);
    pointer(divider, 'pointermove', 400);
    act(() => {
      divider.dispatchEvent(new Event('lostpointercapture', { bubbles: true }));
    });
    expect(shown()).toBe(336);
    pointer(divider, 'pointerup', 400);
    expect(stored()).toBeUndefined();
  });

  it('does not start a drag from a collapsed pane, but keeps focus', () => {
    useSettingsStore.getState().setPane(key, { width: 336, collapsed: true, lastExpanded: 336 });
    const divider = render({ collapsible: true });
    capturing(divider);
    pointer(divider, 'pointerdown', 20);
    expect(document.activeElement).toBe(divider);
    pointer(divider, 'pointermove', 200);
    expect(shown()).toBe(0);
    expect(divider.setPointerCapture).not.toHaveBeenCalled();
  });

  it('measures once on mount and disconnects its observer on unmount', () => {
    render();
    expect(disconnected).toBe(0);
    act(() => root.unmount());
    expect(disconnected).toBe(1);
    root = createRoot(host);
  });

  it('survives a storage that refuses writes: the size still changes on screen', () => {
    const divider = render();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    press(divider, 'ArrowRight');
    expect(shown()).toBe(344);
  });
});
});


describe("PanelRow", () => {
let host: HTMLDivElement;

let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});


describe('PanelRow', () => {
  it('is one collapsed line that expands in place and mounts its body only while open', async () => {
    await act(async () =>
      root.render(
        <PanelRow label="History" summary="Edited today" actions={<button>Add</button>}>
          <p>Body</p>
        </PanelRow>,
      ),
    );
    const toggle = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(host.textContent).toContain('Edited today');
    expect(host.textContent).not.toContain('Body');
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(host.textContent).toContain('Body');
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.textContent).toBe(
      'Body',
    );
  });
  it('is plain text, not a button, when there is nothing to expand', async () => {
    await act(async () => root.render(<PanelRow label="Owner: X" />));
    expect(host.querySelector('button')).toBeNull();
    expect(host.textContent).toBe('Owner: X');
  });
});


describe('Popover', () => {
  async function mount() {
    await act(async () =>
      root.render(
        <>
          <Popover label="Details of text" trigger="Details">
            <p>Edited by owner</p>
          </Popover>
          <button id="elsewhere">Elsewhere</button>
        </>,
      ),
    );
    return host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  }
  it('opens over the page, and closes on Escape with focus back on the trigger', async () => {
    const trigger = await mount();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => trigger.click());
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-label')).toBe('Details of text');
    expect(dialog.textContent).toBe('Edited by owner');
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it('closes on a press outside, but not on a press inside', async () => {
    const trigger = await mount();
    await act(async () => trigger.click());
    const press = (target: Element) =>
      act(async () => {
        target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      });
    await press(document.querySelector('[role="dialog"] p')!);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await press(host.querySelector('#elsewhere')!);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it('keeps the parent open for a press inside its portaled markup dialog', async () => {
    await act(async () =>
      root.render(
        <Popover label="Revision" trigger="Revision">
          <Popover label="Markup change" trigger="Markup">
            <p>Changed source</p>
          </Popover>
        </Popover>,
      ),
    );
    await act(async () => host.querySelector('button')!.click());
    const parent = document.querySelector('[aria-label="Revision"][role="dialog"]')!;
    await act(async () => parent.querySelector('button')!.click());
    const child = document.querySelector('[aria-label="Markup change"][role="dialog"]')!;
    const target = child.querySelector('p')!;
    expect(parent.contains(target)).toBe(false);
    expect(ownsPortaledPopover(target, parent)).toBe(true);
    expect(ownsPortaledPopover(target, host)).toBe(false);
    await act(async () => target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    expect(parent.isConnected).toBe(true);
    expect(child.isConnected).toBe(true);
  });
  it('portals to body, follows trigger Tab order, closes on Back, and unmounts', async () => {
    await act(async () =>
      root.render(
        <>
          <Popover label="Actions" trigger="Open">
            <input aria-label="Filter" />
            <button>Apply</button>
          </Popover>
          <button id="next">Next</button>
        </>,
      ),
    );
    const trigger = host.querySelector<HTMLButtonElement>('button')!;
    trigger.focus();
    await act(async () => trigger.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.parentElement).toBe(document.body);
    expect(host.contains(dialog)).toBe(false);
    expect(trigger.getAttribute('aria-controls')).toBe(dialog.id);
    const tab = (shiftKey = false) =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey,
          bubbles: true,
          cancelable: true,
        }),
      );
    tab();
    expect(document.activeElement).toBe(dialog.querySelector('input'));
    tab(true);
    expect(document.activeElement).toBe(trigger);
    const next = host.querySelector<HTMLButtonElement>('#next')!;
    for (const item of [trigger, next])
      item.getClientRects = () => [{ width: 20, height: 20 }] as unknown as DOMRectList;
    next.focus();
    tab(true);
    expect(document.activeElement).toBe(dialog.querySelector('button'));
    tab();
    expect(document.activeElement).toBe(trigger);

    await act(async () => window.dispatchEvent(new PopStateEvent('popstate')));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await act(async () => trigger.click());
    await act(async () => root.render(<p>Gone</p>));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
});


describe("Popover.controlled", () => {
let cleanup: () => Promise<void>;

afterEach(async () => {
  await cleanup?.();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});


async function hoverHarness() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  cleanup = async () => {
    await act(async () => root.unmount());
    mount.remove();
  };
  await act(async () =>
    root.render(
      <>
        <input aria-label="Translation editor" />
        <Popover label="English original" trigger="Chaos remanié" openOnHover>
          <input aria-label="Popover field" />
        </Popover>
      </>,
    ),
  );
  return { trigger: mount.querySelector('button')!, editor: mount.querySelector('input')! };
}


function pointer(target: HTMLElement, type: 'pointerover' | 'pointerout', pointerType = 'mouse') {
  const event = new Event(type, { bubbles: true });
  Object.defineProperties(event, {
    pointerType: { value: pointerType },
    relatedTarget: { value: document.body },
  });
  target.dispatchEvent(event);
}


it('ignores touch hover while allowing a deliberate tap to open the popover', async () => {
  const { trigger } = await hoverHarness();
  await act(async () => pointer(trigger, 'pointerover', 'touch'));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => trigger.click());
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});


it('dismisses a hover-only popover without moving focus from the editor', async () => {
  const { trigger, editor } = await hoverHarness();
  await act(async () => editor.focus());
  await act(async () => pointer(trigger, 'pointerover'));
  // It opens once the pointer has rested (HOVER_REST).
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(() => new Promise((resolve) => setTimeout(resolve, 160)));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.activeElement).toBe(editor);
  await act(async () =>
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(editor);
});


it.each(['click', 'keyboard'])(
  'returns focus after Escape for a popover opened by %s',
  async (method) => {
    const { trigger } = await hoverHarness();
    await act(async () => (method === 'click' ? trigger.click() : trigger.focus()));
    const field = document.querySelector<HTMLInputElement>('[aria-label="Popover field"]')!;
    await act(async () => field.focus());
    await act(async () =>
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  },
);


it('returns focus for an explicit click even when the editor retained focus', async () => {
  const { trigger, editor } = await hoverHarness();
  await act(async () => editor.focus());
  await act(async () => trigger.click());
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.activeElement).toBe(editor);
  await act(async () =>
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});


it.each(['trigger', 'content'])(
  'keeps a focused %s open on pointer leave until focus leaves',
  async (owner) => {
    const { trigger, editor } = await hoverHarness();
    vi.useFakeTimers();
    await act(async () => pointer(trigger, 'pointerover'));
    await act(async () => vi.advanceTimersByTime(160));
    const field = document.querySelector<HTMLInputElement>('[aria-label="Popover field"]')!;
    const focused = owner === 'trigger' ? trigger : field;
    await act(async () => focused.focus());
    await act(async () =>
      pointer(
        owner === 'trigger' ? trigger : field.closest<HTMLElement>('[role="dialog"]')!,
        'pointerout',
      ),
    );
    await act(async () => vi.advanceTimersByTime(151));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.activeElement).toBe(focused);
    await act(async () => editor.focus());
    await act(async () => vi.advanceTimersByTime(151));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(editor);
  },
);


it('closes a mouse-hover popover after pointer leave when neither surface owns focus', async () => {
  const { trigger, editor } = await hoverHarness();
  vi.useFakeTimers();
  await act(async () => editor.focus());
  await act(async () => pointer(trigger, 'pointerover'));
  await act(async () => vi.advanceTimersByTime(160));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () => pointer(trigger, 'pointerout'));
  await act(async () => vi.advanceTimersByTime(151));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(editor);
});

it('reveals hover content on focus and stays closed when Escape restores trigger focus', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  cleanup = async () => {
    await act(async () => root.unmount());
    mount.remove();
  };
  await act(async () =>
    root.render(
      <Popover label="English original" trigger="Chaos remanié" openOnHover>
        Chaos Reshaped
      </Popover>,
    ),
  );
  const trigger = mount.querySelector('button')!;
  await act(async () => trigger.focus());
  expect(document.querySelector('[role="dialog"]')?.textContent).toBe('Chaos Reshaped');
  await act(async () => trigger.blur());
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(document.activeElement).toBe(trigger);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(trigger.hasAttribute('title')).toBe(false);
});

it.each([420, 640])(
  'aligns below the anchor with a %i px layout and a 420 px visual viewport',
  async (layoutHeight) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('innerHeight', layoutHeight);
    vi.stubGlobal(
      'visualViewport',
      Object.assign(new EventTarget(), { height: 420, width: 390, offsetTop: 0 }),
    );
    const mount = document.createElement('div');
    const anchor = document.createElement('div');
    document.body.append(anchor, mount);
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
      top: 120,
      bottom: 250,
      left: 12,
      right: 354,
      width: 342,
      height: 130,
      x: 12,
      y: 120,
      toJSON() {},
    });
    const root = createRoot(mount);
    cleanup = async () => {
      await act(async () => root.unmount());
      mount.remove();
      anchor.remove();
    };
    await act(async () =>
      root.render(
        <Popover label="Results" anchorElement={anchor} open>
          <p>Result</p>
        </Popover>,
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.style.left).toBe('12px');
    expect(dialog.style.width).toBe('342px');
    expect(dialog.style.top).toBe('254px');
    expect(dialog.style.bottom).toBe('auto');
    expect(dialog.style.maxHeight).toBe('158px');
    expect(dialog.dataset.anchorCompact).toBe('true');
  },
);

it('anchors a controlled portal without moving input focus, and closes on Escape, Back, and outside press', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const mount = document.createElement('div');
  const anchor = document.createElement('div');
  const input = document.createElement('input');
  anchor.append(input);
  document.body.append(anchor, mount);
  const root = createRoot(mount);
  cleanup = async () => {
    await act(async () => root.unmount());
    mount.remove();
    anchor.remove();
  };
  const changed = vi.fn();
  function Harness({ initial }: { initial: number }) {
    const [open, setOpen] = useState(true);
    return (
      <Popover
        key={initial}
        label="Results"
        anchorElement={anchor}
        open={open}
        onOpenChange={(value) => {
          changed(value);
          setOpen(value);
        }}
      >
        <button>Result</button>
      </Popover>
    );
  }
  for (const [index, event] of [
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    new PopStateEvent('popstate'),
    new Event('pointerdown', { bubbles: true }),
  ].entries()) {
    input.focus();
    await act(async () => root.render(<Harness key={index} initial={index} />));
    expect(document.querySelector('[role="dialog"]')?.parentElement).toBe(document.body);
    expect(mount.querySelector('button')).toBeNull();
    expect(document.activeElement).toBe(input);
    await act(async () => anchor.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () =>
      (event.type === 'popstate' ? window : document.body).dispatchEvent(event),
    );
    expect(changed).toHaveBeenLastCalledWith(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(input);
  }
});


describe('hover popover at the rested pointer', () => {
  const at = (target: HTMLElement, type: string, x = 40, y = 20) => {
    const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
    Object.defineProperties(event, {
      pointerType: { value: 'mouse' },
      relatedTarget: { value: document.body },
    });
    target.dispatchEvent(event);
  };
  const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

  it('keeps the point of a quick re-entry', async () => {
    const { trigger } = await hoverHarness();
    await act(async () => at(trigger, 'pointerover'));
    await act(async () => at(trigger, 'pointerout'));
    await wait(50);
    await act(async () => at(trigger, 'pointerover', 60));
    await wait(160);
    expect(dialog()?.style.left).toBe('60px');
  });

  it('stays shut after Escape while the pointer moves on its trigger', async () => {
    const { trigger } = await hoverHarness();
    await act(async () => at(trigger, 'pointerover'));
    await wait(160);
    expect(dialog()).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(dialog()).toBeNull();
    await act(async () => at(trigger, 'pointermove', 50));
    await wait(200);
    expect(dialog()).toBeNull();
  });
});
});


describe("RightPane", () => {
it('measures a cold tab list through its observer without reading geometry during commit', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let resize: (width: number, hasBorderBox?: boolean) => void = () => {};
  class Observer {
    constructor(private notify: ResizeObserverCallback) {}
    observe(target: Element) {
      resize = (width, hasBorderBox = true) =>
        this.notify(
          [
            {
              target,
              borderBoxSize: hasBorderBox ? [{ inlineSize: width, blockSize: 28 }] : [],
              contentRect: new DOMRect(0, 0, width, 28),
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
            },
          ],
          this,
        );
    }
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Observer);

  function Pane() {
    const body = useRef<HTMLDivElement>(null);
    const width = usePaneTabsWidth(body);
    return (
      <RightPane label="Compendium" header={<RightPaneHeader title="Compendium" />} bodyRef={body}>
        <output>{width}</output>
      </RightPane>
    );
  }

  try {
    act(() =>
      root.render(
        <RightPaneTabsContext.Provider
          value={{
            label: 'Right pane',
            tabs: [
              { id: 'compendium', label: 'Compendium' },
              { id: 'reports', label: 'Reports' },
            ],
            active: 'compendium',
            onSelect: () => {},
          }}
        >
          <Pane />
        </RightPaneTabsContext.Provider>,
      ),
    );
    expect(geometry).not.toHaveBeenCalled();
    act(() => resize(140));
    expect(host.querySelector('output')?.textContent).toBe('140');
    act(() => resize(155));
    expect(host.querySelector('output')?.textContent).toBe('155');
    act(() => resize(160, false));
    expect(host.querySelector('output')?.textContent).toBe('160');
  } finally {
    act(() => root.unmount());
    host.remove();
    geometry.mockRestore();
    vi.unstubAllGlobals();
  }
});
});


describe("VirtualList", () => {
let host: HTMLDivElement;

let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});


type Item = { key: number; header?: boolean };

const items = (n: number): Item[] =>
  Array.from({ length: n }, (_, i) => ({ key: i, header: i % 10 === 0 }));

const render = async (list: Item[], reveal?: number) =>
  act(async () =>
    root.render(
      createElement(VirtualList<Item>, {
        items: list,
        heightRem: (item) => (item.header ? 1.5 : 2),
        itemKey: (item) => item.key,
        renderItem: (item) => createElement('span', { 'data-key': item.key }, item.key),
        label: 'List',
        reveal,
      }),
    ),
  );

const rendered = () => host.querySelectorAll('[data-key]').length;


it('renders a bounded window of a long list', async () => {
  await render(items(2000));
  expect(rendered()).toBeGreaterThan(0);
  expect(rendered()).toBeLessThan(60);
});


it('keeps the whole track scrollable at its full height', async () => {
  await render(items(100));
  const track = host.querySelector<HTMLElement>('[aria-hidden="true"][style*="height"]')!;
  // 10 headers at 1.5rem and 90 rows at 2rem, at the 16px fallback unit.
  expect(parseFloat(track.style.height)).toBe((10 * 1.5 + 90 * 2) * 16);
});


it('renders far rows when asked to reveal one', async () => {
  await render(items(500));
  expect(host.querySelector('[data-key="400"]')).toBeNull();
  await render(items(500), 400);
  expect(host.querySelector('[data-key="400"]')).not.toBeNull();
});


it('survives the list shrinking below the scroll position', async () => {
  await render(items(500), 450);
  await render(items(5));
  expect(host.querySelector('[data-key="0"]')).not.toBeNull();
  expect(host.querySelector('[data-key="4"]')).not.toBeNull();
});


it('scrolls over ready rows without drawing, and never draws a mounted row again', async () => {
  const list = items(2000);
  let drawn = 0;
  await act(async () =>
    root.render(
      createElement(VirtualList<Item>, {
        items: list,
        heightRem: () => 2,
        itemKey: (item) => item.key,
        renderItem: (item) => {
          drawn++;
          return createElement('span', { 'data-key': item.key }, item.key);
        },
        label: 'List',
      }),
    ),
  );
  // 640px of 32px rows, and one more: opening mounts no more than it shows.
  expect(drawn).toBe(21);
  const viewport = host.querySelector<HTMLElement>('[role="list"]')!;
  const scrollTo = (top: number) =>
    act(async () => {
      viewport.scrollTop = top;
      viewport.dispatchEvent(new Event('scroll'));
    });
  await act(async () =>
    viewport.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })),
  );
  // The hand is over the list: eight rows are ready below, and the first 21 are not drawn again.
  expect(drawn).toBe(28);
  // The next four come in together, and serve four rows of scrolling.
  for (const row of [1, 2, 3, 4]) {
    await scrollTo(row * 32);
    expect(drawn).toBe(32);
  }
  // On to row 32, one event for each row: only the rows that come in are drawn.
  for (let row = 5; row <= 32; row++) await scrollTo(row * 32);
  expect(drawn).toBe(60);
  const keys = [...host.querySelectorAll<HTMLElement>('[data-key]')].map((row) => Number(row.dataset.key));
  expect(Math.min(...keys)).toBeLessThanOrEqual(32 - 8);
  expect(Math.max(...keys)).toBeGreaterThanOrEqual(32 + 19 + 8);
});

it('draws the rows and the group header of the place it moves to, after a scroll it did not draw', async () => {
  const seen = { height: 25 * 32 };
  const height = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => seen.height);
  const resized: (() => void)[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  const show = (list: Item[], reveal?: number) =>
    act(async () =>
      root.render(
        createElement(VirtualList<Item>, {
          items: list,
          heightRem: () => 2,
          itemKey: (item) => item.key,
          renderItem: (item) => createElement('span', { 'data-key': item.key }, item.key),
          stickyFor: (item) => createElement('b', { 'data-pin': item.key }),
          groupStart: (index) => list.slice(0, index + 1).map((item) => !!item.header).lastIndexOf(true),
          label: 'List',
          reveal,
        }),
      ),
    );
  const group = (key: number, rows: number): Item[] =>
    Array.from({ length: rows + 1 }, (_, i) => ({ key: key + i, header: !i }));
  const list = () => host.querySelector<HTMLElement>('[role="list"]')!;
  const scrollTo = (top: number) =>
    act(async () => {
      list().scrollTop = top;
      list().dispatchEvent(new Event('scroll'));
    });
  try {
    // A filter shortens the first group and brings the current row to the top: its header is pinned.
    await show([...group(0, 60), ...group(100, 60)], 1);
    await act(async () => list().dispatchEvent(new MouseEvent('pointerover', { bubbles: true })));
    await scrollTo(64);
    await show([...group(0, 1), ...group(100, 60)], 1);
    expect(list().scrollTop).toBe(0);
    expect(host.querySelector<HTMLElement>('[data-pin]')?.dataset.pin).toBe('0');

    // To the end, a lower window, and back to the top: the first rows are there.
    await show(group(0, 35));
    await scrollTo(12 * 32);
    seen.height = 16 * 32;
    await act(async () => resized.forEach((callback) => callback()));
    await show(group(0, 35), 0);
    expect(list().scrollTop).toBe(0);
    for (const key of [0, 1, 2, 3, 4]) expect(host.querySelector(`[data-key="${key}"]`)).not.toBeNull();
  } finally {
    height.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('reveals a row below the pinned group header, not under it', async () => {
  // Headers every 10 items; revealing 39 then 31 moves up within group 30 (too long to show whole).
  const list = items(500);
  const sticky = (reveal: number) =>
    act(async () =>
      root.render(
        createElement(VirtualList<Item>, {
          items: list,
          heightRem: (item) => (item.header ? 1.5 : 2),
          itemKey: (item) => item.key,
          renderItem: (item) => createElement('span', { 'data-key': item.key }, item.key),
          stickyFor: (item) => (item.header ? createElement('b', null, 'pin') : null),
          groupStart: (index) => index - (index % 10),
          label: 'List',
          reveal,
        }),
      ),
    );
  // A 3-row viewport (fallback 640px is too tall): shrink it through clientHeight.
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 96,
  });
  try {
    const viewport = host.querySelector<HTMLElement>('[role="list"]');
    // Stepping up row by row from the end of a long group: each row lands below the 24px pin.
    for (let reveal = 49; reveal >= 41; reveal--) {
      await sticky(reveal);
      const top = (Math.floor(reveal / 10) * 19.5 + 1.5 + ((reveal % 10) - 1) * 2) * 16;
      expect(top).toBeGreaterThanOrEqual(
        (viewport ?? host.querySelector<HTMLElement>('[role="list"]')!).scrollTop + 24,
      );
    }
  } finally {
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  }
});
});


describe("focus", () => {
const original = window.matchMedia;


function media(coarse: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: coarse && query === '(pointer: coarse)',
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })),
  });
}


afterEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: original,
  });
  document.body.replaceChildren();
});


describe('focusOnOpen', () => {
  it('focuses a text field on a fine pointer', () => {
    media(false);
    const input = document.createElement('input');
    const panel = document.createElement('div');
    panel.tabIndex = -1;
    document.body.append(input, panel);
    expect(focusOnOpen(input, panel)).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  it('skips a text field on a coarse pointer and takes the fallback', () => {
    media(true);
    const input = document.createElement('input');
    const panel = document.createElement('div');
    panel.tabIndex = -1;
    document.body.append(input, panel);
    expect(focusOnOpen(input, panel)).toBe(true);
    expect(document.activeElement).toBe(panel);
    expect(isTextEntry(input)).toBe(true);
  });

  it('leaves focus alone when a coarse pointer has no non-text fallback', () => {
    media(true);
    const input = document.createElement('input');
    document.body.append(input);
    expect(focusOnOpen(input)).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });

  it('focuses buttons and content-editable fields as the surface asks', () => {
    media(true);
    const button = document.createElement('button');
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    document.body.append(button, editable);
    expect(focusOnOpen(button)).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(focusOnOpen(editable)).toBe(false);
    expect(isTextEntry(editable)).toBe(true);
  });
});
});


describe("interaction", () => {
afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});


describe('workspaceShortcutsBlocked', () => {
  const wheel = () => new Event('wheel', { cancelable: true });

  it('is open on a plain page', () => {
    expect(workspaceShortcutsBlocked(wheel())).toBe(false);
  });
  it('is closed under a modal dialog, an aria-modal sheet, a shell overlay or an open combobox', () => {
    for (const html of [
      '<dialog open></dialog>',
      '<div aria-modal="true"></div>',
      '<div data-shell-overlay></div>',
      '<input role="combobox" aria-expanded="true" />',
    ]) {
      document.body.innerHTML = html;
      const owner = document.body.firstElementChild!;
      const release = registerWorkspaceShortcutOwner(owner);
      try {
        expect(workspaceShortcutsBlocked(wheel())).toBe(true);
      } finally {
        release();
      }
    }
  });
  it('ignores a closed dialog and a collapsed combobox', () => {
    document.body.innerHTML = '<dialog></dialog><input role="combobox" aria-expanded="false" />';
    expect(workspaceShortcutsBlocked(wheel())).toBe(false);
  });
  it('yields to an event something else already handled', () => {
    const event = wheel();
    event.preventDefault();
    expect(workspaceShortcutsBlocked(event)).toBe(true);
  });

  it('reads registered ownership without querying the document, and releases each owner once', () => {
    const a = document.createElement('div');
    const b = document.createElement('div');
    document.body.append(a, b);
    const stopA = registerWorkspaceShortcutOwner(a);
    const stopAAgain = registerWorkspaceShortcutOwner(a);
    const stopB = registerWorkspaceShortcutOwner(b);
    const query = vi.spyOn(document, 'querySelector');
    try {
      expect([...workspaceShortcutOwners()]).toEqual([a, b]);
      stopA();
      stopA();
      expect(workspaceShortcutsBlocked(wheel())).toBe(true);
      stopAAgain();
      expect([...workspaceShortcutOwners()]).toEqual([b]);
      stopB();
      expect(workspaceShortcutsBlocked(wheel())).toBe(false);
      expect(query).not.toHaveBeenCalled();
    } finally {
      stopA();
      stopAAgain();
      stopB();
    }
  });

  it('reflects a registered native dialog opening and closing in the same event', () => {
    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    const release = observeNativeDialogShortcutOwner(dialog);
    try {
      document.body.dispatchEvent(new Event('click'));
      dialog.setAttribute('open', '');
      expect(workspaceShortcutsBlocked(wheel())).toBe(true);
      expect(workspaceShortcutsBlocked(new KeyboardEvent('keydown', { key: 'a' }))).toBe(true);
      dialog.removeAttribute('open');
      expect(workspaceShortcutsBlocked(wheel())).toBe(false);
      expect(workspaceShortcutsBlocked(new KeyboardEvent('keydown', { key: 'a' }))).toBe(false);
      dialog.setAttribute('open', '');
      release(); // Unmounting an owner also releases a still-open native dialog.
      expect(workspaceShortcutsBlocked(wheel())).toBe(false);
    } finally {
      release();
    }
  });

  it('registers the actual dialog before input and cleans up on unmount without a close', () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const prototype = HTMLDialogElement.prototype;
    const originalShow = Object.getOwnPropertyDescriptor(prototype, 'showModal');
    const originalClose = Object.getOwnPropertyDescriptor(prototype, 'close');
    Object.defineProperty(prototype, 'showModal', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.setAttribute('open', '');
      },
    });
    Object.defineProperty(prototype, 'close', {
      configurable: true,
      value: () => {},
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      act(() =>
        root.render(
          createElement(Dialog, { title: 'Test dialog', onClose() {}, children: 'Body' }),
        ),
      );
      expect(host.querySelector('dialog')?.open).toBe(true);
      expect(workspaceShortcutsBlocked(wheel())).toBe(true);
      expect(workspaceShortcutsBlocked(new KeyboardEvent('keydown', { key: 'a' }))).toBe(true);
    } finally {
      act(() => root.unmount());
      host.remove();
      if (originalShow) Object.defineProperty(prototype, 'showModal', originalShow);
      else Reflect.deleteProperty(prototype, 'showModal');
      if (originalClose) Object.defineProperty(prototype, 'close', originalClose);
      else Reflect.deleteProperty(prototype, 'close');
    }
    expect(workspaceShortcutsBlocked(wheel())).toBe(false);
  });
});
});


describe("theme", () => {
function mockMatchMedia(light: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches: light,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => query });
  return {
    listeners,
    set(next: boolean) {
      query.matches = next;
      for (const listener of [...listeners]) listener();
    },
  };
}


afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { matchMedia?: unknown }).matchMedia;
  delete document.documentElement.dataset.theme;
  document.documentElement.style.colorScheme = '';
  document.head.innerHTML = '';
});


const chrome = () => document.querySelector('meta[name="theme-color"]')?.getAttribute('content');


describe('theme', () => {
  it('resolves system from the OS and lets an explicit choice win', () => {
    expect(resolveTheme('system', 'light')).toBe('light');
    expect(resolveTheme('system', 'dark')).toBe('dark');
    expect(resolveTheme('light', 'dark')).toBe('light');
    expect(resolveTheme('dark', 'light')).toBe('dark');
  });

  it('falls back to the dark app default without matchMedia', () => {
    expect(systemTheme()).toBe('dark');
  });

  it('applies data-theme, color-scheme and the browser chrome colour', () => {
    document.head.innerHTML = '<meta name="theme-color" content="#000">';
    mockMatchMedia(true);
    expect(applyTheme('system')).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(chrome()).toBe(themeColors.light);
    applyTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(chrome()).toBe(themeColors.dark);
  });

  it('follows live system changes only while the preference is system, and cleans up', () => {
    const media = mockMatchMedia(false);
    let preference: 'system' | 'light' | 'dark' = 'system';
    const stop = watchSystemTheme(() => preference);
    expect(media.listeners.size).toBe(1);
    applyTheme('system');
    expect(document.documentElement.dataset.theme).toBe('dark');
    media.set(true);
    expect(document.documentElement.dataset.theme).toBe('light');
    preference = 'dark';
    applyTheme('dark');
    media.set(false);
    media.set(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
    stop();
    expect(media.listeners.size).toBe(0);
  });

  it('does nothing when matchMedia is unavailable', () => {
    expect(() => watchSystemTheme(() => 'system')()).not.toThrow();
  });
});
});

describe("useElementWidth", () => {
it('uses delivered resize sizes without forcing layout when a pane mounts', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let notify!: ResizeObserverCallback;
  const observe = vi.fn(),
    disconnect = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        notify = callback;
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
  const read = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => {
    throw new Error('Forced layout');
  });
  const host = document.createElement('div'),
    root = createRoot(host),
    ref = createRef<HTMLDivElement>();
  function Pane({ place }: { place?: string }) {
    const width = useElementWidth(ref, place);
    return createElement('div', { ref }, width ?? 'Unmeasured');
  }
  try {
    await act(async () => root.render(createElement(Pane)));
    expect(host.textContent).toBe('Unmeasured');
    const resize = async (width: number) =>
      act(async () =>
        notify(
          [
            {
              target: ref.current!,
              borderBoxSize: [{ inlineSize: width, blockSize: 100 }],
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver,
        ),
      );
    await resize(384);
    expect(host.textContent).toBe('384');
    await resize(240);
    expect(host.textContent).toBe('240');
    // Another element without a place starts unmeasured; a named place starts from its last width.
    await act(async () => root.render(createElement(Pane, { key: 'other' })));
    expect(host.textContent).toBe('Unmeasured');
    await act(async () => root.render(createElement(Pane, { key: 'a', place: 'test-pane' })));
    expect(host.textContent).toBe('Unmeasured');
    await resize(300);
    await act(async () => root.render(null));
    await act(async () => root.render(createElement(Pane, { key: 'b', place: 'test-pane' })));
    expect(host.textContent).toBe('300');
    // The real width replaces it inside the report, so before the paint.
    let reported: string | null = null;
    await act(async () => {
      notify(
        [
          {
            target: ref.current!,
            borderBoxSize: [{ inlineSize: 280, blockSize: 100 }],
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      );
      reported = host.textContent;
    });
    expect(reported).toBe('280');
    // Hidden (0) is not a width to start from.
    await resize(0);
    await act(async () => root.render(null));
    await act(async () => root.render(createElement(Pane, { key: 'c', place: 'test-pane' })));
    expect(host.textContent).toBe('280');
    expect(read).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    read.mockRestore();
    vi.unstubAllGlobals();
  }
  expect(disconnect).toHaveBeenCalled();
});
});


describe("useKeyboardInset", () => {
const web = join(__dirname, '../..');

const src = join(web, 'src');


class FakeViewport extends EventTarget {
  height = 772;
  offsetTop = 0;
  scale = 1;
}


let viewport: FakeViewport;

let frames: FrameRequestCallback[] = [];

let touch: boolean;

const touchListeners = new Set<() => void>();

let host: HTMLDivElement;

let root: Root;


function flushFrames() {
  const pending = frames;
  frames = [];
  act(() => pending.forEach((callback) => callback(0)));
}


function resize(height: number, offsetTop = 0) {
  viewport.height = height;
  viewport.offsetTop = offsetTop;
  act(() => viewport.dispatchEvent(new Event('resize')));
  flushFrames();
}


const style = () => document.documentElement.style;


beforeEach(() => {
  touch = true;
  vi.stubGlobal('innerHeight', 772);
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return touch && /max-width: 700px|pointer: coarse/.test(query);
    },
    media: query,
    addEventListener: (_: string, listener: () => void) => touchListeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => touchListeners.delete(listener),
  }));
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  viewport = new FakeViewport();
  vi.stubGlobal('visualViewport', viewport);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});


afterEach(() => {
  act(() => root.unmount());
  host.remove();
  frames = [];
  touchListeners.clear();
  style().removeProperty('--kb-inset');
  style().removeProperty('--kb-room');
  vi.unstubAllGlobals();
});


describe('the page keyboard mode (Gboard cursor swipe in Vivaldi)', () => {
  it('leaves the browser default: no interactive-widget in the viewport meta', () => {
    // resizes-content broke Gboard's space-bar cursor swipe and backspace swipe-select on every
    // field of the site in Vivaldi for Android (2026-11-12); the page fits the keyboard itself.
    const html = readFileSync(join(web, 'index.html'), 'utf8');
    const viewportMeta = html.match(/<meta\s+name="viewport"[^>]*>/)?.[0] ?? '';
    expect(viewportMeta).toContain('width=device-width');
    expect(viewportMeta).not.toMatch(/interactive-widget/);
  });

  it('sizes nothing from a raw viewport height that the keyboard would cover', () => {
    // With the layout viewport no longer shrinking for the keyboard, a height or max-height in dvh
    // would run under it on Android: they read --app-h (ui/global.scss) instead. min-height is fine.
    const allowed = new Set([
      'ui/global.scss', // --app-h itself
      'features/editor/StatusBar.module.scss', // fallback of --visible-h, the visual viewport
    ]);
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith('.scss')) {
          const file = relative(src, path).replaceAll('\\', '/');
          readFileSync(path, 'utf8')
            .split('\n')
            .forEach((line, index) => {
              if (!/\d+dvh/.test(line) || /^\s*min-height:/.test(line)) return;
              if (allowed.has(file) || allowed.has(`${file}:${index + 1}`)) return;
              found.push(`${file}:${index + 1}: ${line.trim()}`);
            });
        }
      }
    };
    walk(src);
    expect(found).toEqual([]);
  });

  it('centres every modal dialog in what the keyboard leaves of the window', () => {
    // A modal <dialog> centres in the layout viewport, which no longer shrinks for the keyboard:
    // each one's stylesheet lifts its bottom edge by --kb-lift (tablets; phones fill the height).
    const modal: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx$/.test(name) && !name.includes('.test.')) {
          const code = readFileSync(path, 'utf8');
          if (!/\.showModal\(\)/.test(code)) continue;
          const sheet = code.match(/import \w+ from '(\.\/[\w.]+\.module\.scss)'/)?.[1];
          modal.push(relative(src, path).replaceAll('\\', '/'));
          expect(sheet, path).toBeDefined();
          expect(readFileSync(join(dir, sheet!), 'utf8'), path).toMatch(/bottom: var\(--kb-lift\)/);
        }
      }
    };
    walk(src);
    expect(modal.sort()).toEqual(['features/compendium/PickerStage.tsx', 'ui/Dialog.tsx']);
  });
});


describe('trackKeyboardInset', () => {
  it('keeps the keyboard variables on every page of a touch device', () => {
    const stop = trackKeyboardInset();
    flushFrames();
    expect(style().getPropertyValue('--kb-room')).toBe('0px');
    // The keyboard shrinks only the visual viewport.
    resize(472);
    expect(style().getPropertyValue('--kb-room')).toBe('300px');
    expect(style().getPropertyValue('--kb-inset')).toBe('300px');
    stop();
    expect(style().getPropertyValue('--kb-room')).toBe('');
  });

  it('writes nothing on a desktop, and starts when the device turns touch', () => {
    touch = false;
    const stop = trackKeyboardInset();
    flushFrames();
    expect(style().getPropertyValue('--kb-room')).toBe('');
    touch = true;
    touchListeners.forEach((listener) => listener());
    resize(500);
    expect(style().getPropertyValue('--kb-room')).toBe('272px');
    touch = false;
    touchListeners.forEach((listener) => listener());
    expect(style().getPropertyValue('--kb-room')).toBe('');
    stop();
  });

  it('shares one writer with the docked bar: the bar leaving does not clear the page variables', () => {
    const stop = trackKeyboardInset();
    function Bar() {
      useKeyboardInset(true);
      return null;
    }
    act(() => root.render(<Bar />));
    resize(472);
    act(() => root.render(null));
    expect(style().getPropertyValue('--kb-room')).toBe('300px');
    resize(772);
    expect(style().getPropertyValue('--kb-room')).toBe('0px');
    stop();
    expect(style().getPropertyValue('--kb-room')).toBe('');
  });

  it('never changes the page height for a pinch zoom, only for the keyboard', () => {
    const stop = trackKeyboardInset();
    flushFrames();
    // Zoomed 2x, no keyboard: the visible area is half the window in CSS pixels.
    viewport.scale = 2;
    resize(386, 200);
    expect(style().getPropertyValue('--kb-room')).toBe('0px');
    // Zoomed 2x with a 300px keyboard.
    resize(236, 200);
    expect(style().getPropertyValue('--kb-room')).toBe('300px');
    stop();
  });
});
});


describe("useMedia", () => {
describe('useMedia', () => {
  afterEach(() => {
    delete (window as { matchMedia?: unknown }).matchMedia;
    vi.unstubAllGlobals();
    delete document.documentElement.dataset.uiScale;
  });

  it('subscribes once per query, not once per render', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const add = vi.fn();
    const remove = vi.fn();
    let change: () => void = () => {};
    let matches = false;
    const createMedia = vi.fn(() => ({
      get matches() {
        return matches;
      },
      addEventListener: (_: string, listener: () => void) => {
        add();
        change = listener;
      },
      removeEventListener: remove,
    }));
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: createMedia,
    });
    function Probe({ tick }: { tick: number }) {
      return <span data-tick={tick}>{String(useMedia(phoneQuery))}</span>;
    }
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() => root.render(<Probe tick={0} />));
    for (let tick = 1; tick <= 5; tick++) act(() => root.render(<Probe tick={tick} />));
    expect(add).toHaveBeenCalledTimes(1);
    expect(createMedia).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    expect(host.textContent).toBe('false');
    matches = true;
    act(() => change());
    expect(host.textContent).toBe('true');
    act(() => root.unmount());
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('replaces the cached query when the interface scale changes its breakpoint', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const createMedia = vi.fn((query: string) => ({
      matches: query === '(max-width: 1649px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: createMedia });
    const host = document.createElement('div'),
      root = createRoot(host);
    function Probe() {
      return <span>{String(useMedia(compactQuery))}</span>;
    }
    act(() => root.render(<Probe />));
    expect(host.textContent).toBe('false');
    act(() => {
      document.documentElement.dataset.uiScale = '150';
      window.dispatchEvent(new Event(uiScaleEvent));
    });
    expect(host.textContent).toBe('true');
    expect(createMedia.mock.calls.map(([query]) => query)).toEqual([
      '(max-width: 1099px)',
      '(max-width: 1649px)',
    ]);
    act(() => root.unmount());
  });
});
});
