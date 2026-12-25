// @vitest-environment jsdom
import { act, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { routes } from './App';
import { AppLazyPage } from './AppLazyPage';
import { errorMessage } from './services/httpError';
import { reloadPage } from './services/reload';
import { createDraftStore } from './stores/drafts';
import { ErrorAlert, LoadBoundary } from './ui/LoadBoundary';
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


it('keeps the boundary around a synchronously available page', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const load = workspacePage(async () => ({
    default: () => {
      throw new Error('Temporary page error');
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
  } finally {
    await act(async () => root.unmount());
    window.removeEventListener('error', expectedError);
    error.mockRestore();
  }
});


it('loads on first mount, and a failed chunk leaves the surrounding page and offers Reload', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const reload = vi.fn(async () => {});
  window.clarityStart = { failed() {}, worked() {}, reload };
  const load = vi
    .fn<NonNullable<Parameters<typeof AppLazyPage>[0]['load']>>()
    .mockRejectedValue(new TypeError('Importing a module script failed.'));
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
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      'This page could not be loaded. The site may have been updated since you opened it.Reload',
    );
    expect(host.querySelector('nav')?.textContent).toBe('Workspace');
    expect(reload).not.toHaveBeenCalled();
    await act(async () => host.querySelector('button')!.click());
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(load).toHaveBeenCalledOnce();
  } finally {
    delete window.clarityStart;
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

describe('LoadBoundary and SiteError', () => {
const loads = vi.fn(async () => {});
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  loads.mockClear();
  window.clarityStart = { failed() {}, worked() {}, reload: loads };
});
afterEach(() => {
  delete window.clarityStart;
  vi.restoreAllMocks();
});

it('reloads only after the open drafts are stored', async () => {
  let stored!: () => void;
  const write = vi.fn(() => new Promise<void>((resolve) => (stored = resolve)));
  const store = createDraftStore({ read: async () => ({}), write });
  await store.getState().hydrate();
  const saved = { hash: 1, text: {}, associated: [] };
  store.getState().updateDraft(saved, (next) => ({ ...next, associated: [{ hash: 2, kind: 'related' }] }));
  await vi.waitFor(() => expect(write).toHaveBeenCalled());
  const left = reloadPage();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(loads).not.toHaveBeenCalled();
  stored();
  await left;
  expect(loads).toHaveBeenCalledOnce();
});

it('reloads all the same when a write never ends', async () => {
  let end!: (drafts: Record<string, never>) => void;
  const read = () => new Promise<Record<string, never>>((resolve) => (end = resolve));
  void createDraftStore({ read, write: async () => {} }).getState().hydrate();
  vi.useFakeTimers();
  try {
    void reloadPage();
    await vi.advanceTimersByTimeAsync(9_900);
    expect(loads).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(loads).toHaveBeenCalledOnce();
  } finally {
    end({});
    vi.useRealTimers();
  }
});

it('keeps quiet about a panel that nobody opened, until somebody does', async () => {
  const Broken = lazy(() => Promise.reject(new TypeError('Importing a module script failed.')));
  const host = document.createElement('div');
  const root = createRoot(host);
  const panel = (quiet: boolean) => (
    <>
      <p>Editor</p>
      <LoadBoundary what="markup help" quiet={quiet}>
        <Suspense fallback={null}>
          <Broken />
        </Suspense>
      </LoadBoundary>
    </>
  );
  await act(async () => root.render(panel(true)));
  expect(host.textContent).toBe('Editor');
  await act(async () => root.render(panel(false)));
  expect(host.textContent).toContain('EditorMarkup help could not be loaded.');
  await act(async () => root.unmount());
});

it('says that a part crashed, not that the site was updated', async () => {
  const Broken = () => {
    throw new Error('A row has no name');
  };
  const host = document.createElement('div');
  const root = createRoot(host);
  for (const [what, words] of [
    [undefined, 'this page'],
    ['Bungie’s text', 'Bungie’s text'],
  ]) {
    await act(async () =>
      root.render(
        <LoadBoundary key={words} what={what}>
          <Broken />
        </LoadBoundary>,
      ),
    );
    expect(host.textContent).toBe(`Something went wrong, and ${words} stopped working.Reload`);
  }
  await act(async () => root.unmount());
});

it('writes a caught error to the console where Preact, unlike React, does not', () => {
  const boundary = new LoadBoundary({ children: null });
  const error = new Error('A row has no name');
  boundary.componentDidCatch(error, { componentStack: 'at Row' });
  expect(console.error).not.toHaveBeenCalled();
  boundary.componentDidCatch(error, {});
  expect(console.error).toHaveBeenCalledWith(error);
});

it('replaces the router’s own error page, and leaves the error in the console', async () => {
  const cause = new Error('A page broke');
  const Broken = () => {
    throw cause;
  };
  const host = document.createElement('div');
  const root = createRoot(host);
  const router = createMemoryRouter([
    { errorElement: routes[0]!.errorElement, children: [{ path: '/', element: <Broken /> }] },
  ]);
  await act(async () => root.render(<RouterProvider router={router} />));
  expect(host.textContent).toBe('Something went wrong, and this page stopped working.Reload');
  expect(console.error).toHaveBeenCalledWith(cause);
  await act(async () => host.querySelector('button')!.click());
  await vi.waitFor(() => expect(loads).toHaveBeenCalledOnce());
  await act(async () => root.unmount());
});

it('says what a missing file means where a message shows the error', () => {
  for (const words of [
    'Failed to fetch dynamically imported module: https://site/assets/x.js',
    'error loading dynamically imported module: https://site/assets/x.js',
    'Importing a module script failed.',
    "'text/html' is not a valid JavaScript MIME type for module script 'https://site/assets/x.js'.",
    'Unable to preload CSS for /assets/x.css',
  ])
  {
    expect(errorMessage(new TypeError(words))).toMatch(/^A part of the site could not be loaded/);
    const shown = renderToStaticMarkup(<ErrorAlert error={`Cannot match: ${words}`} what="the list" />);
    expect(shown).toContain('The list could not be loaded.');
    expect(shown).toContain('Reload</button>');
  }
  expect(renderToStaticMarkup(<ErrorAlert error="No match" />)).not.toContain('<button');
});
});
