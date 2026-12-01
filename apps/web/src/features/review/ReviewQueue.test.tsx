// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { ReviewQueue } from './ReviewQueue';
import type { PendingTooltip } from './model';
import type { QueueView } from './queueModel';
import { queueView } from './queueModel';
import { useReviewQueue } from './queueStore';
import { useAuthStore } from '../../stores/auth';

const views = new WeakMap<object, QueueView>();
const noKinds = new Map();
it('reveals the new selection instead of clamping to the bottom after a grouped filter shrinks', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useReviewQueue.setState({ scrollTop: 0 });
  vi.stubGlobal('ResizeObserver', undefined);
  const height = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(160);
  const bounds = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    return { height: this.hasAttribute('data-review-row-size') ? 32 : 24 } as DOMRect;
  });
  const entries: PendingTooltip[] = Array.from({ length: 100 }, (_, hash) => ({
    tooltip: { hash, text: {}, associated: [] },
    name: `Tooltip ${hash}`,
    category: 'Perk',
    categoryId: 'perk',
    categoryOrder: 0,
    markerOnly: false,
    isNew: false,
  }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = (rows: PendingTooltip[], hash: string) =>
    root.render(
      <MemoryRouter>
        <ReviewQueue
          kinds={noKinds}
          view={queueView(rows, '', '', new Set(), 'hidden')}
          selectedHash={hash}
        />
      </MemoryRouter>,
    );
  try {
    await act(async () => render(entries, '99'));
    const scroller = host.querySelector<HTMLElement>(
      '[aria-label="Scroll pending saved changes"]',
    )!;
    expect(scroller.scrollTop).toBe(3064);
    await act(async () => render(entries.slice(0, 20), '0'));
    expect(scroller.scrollTop).toBe(0);
    expect(host.querySelector('a[aria-current="page"]')?.getAttribute('data-review-hash')).toBe(
      '0',
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    height.mockRestore();
    bounds.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('restores scroll on return even when the open change was scrolled offscreen', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useReviewQueue.setState({ scrollTop: 0 });
  const host = document.createElement('div');
  const root = createRoot(host);
  const view = listView(
    Array.from({ length: 100 }, (_, hash) => ({ hash, name: `Tooltip ${hash}`, category: 'Perk' })),
  );
  const render = () => (
    <MemoryRouter initialEntries={['/review?hash=0&query=Perk']}>
      <ReviewQueue kinds={noKinds} view={view} selectedHash="0" />
    </MemoryRouter>
  );
  const scroller = () =>
    host.querySelector<HTMLElement>('[aria-label="Scroll pending saved changes"]')!;
  try {
    await act(async () => root.render(render()));
    await act(async () => {
      scroller().scrollTop = 900;
      scroller().dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    await act(async () => root.render(null));
    await act(async () => root.render(render()));
    expect(scroller().scrollTop).toBe(900);
    expect(host.querySelector('[data-review-hash="0"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    useReviewQueue.setState({ scrollTop: 0 });
  }
});

it('checks a group when every available row is selected and another row is in flight', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const previousAuth = useAuthStore.getState();
  useAuthStore.setState({ user: { id: 1, login: 'fixture', role: 'editor' }, loading: false });
  useReviewQueue.setState({ scrollTop: 0 });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const entries: PendingTooltip[] = [1, 2].map((hash) => ({
    tooltip: { hash, text: {}, associated: [] },
    name: `Tooltip ${hash}`,
    category: 'Perk',
    categoryId: 'perk',
    categoryOrder: 0,
    markerOnly: false,
    isNew: false,
    savedVersion: `saved-${hash}`,
  }));
  useReviewQueue.getState().setEntries(entries);
  try {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ReviewQueue
            kinds={noKinds}
            view={queueView(entries, '', '', new Set(), 'hidden')}
            selectedHash="1"
            inFlight={new Set([2])}
          />
        </MemoryRouter>,
      ),
    );
    const checkbox = host.querySelector<HTMLInputElement>('input[data-review-group-toggle]')!;
    await act(async () => checkbox.click());
    expect([...useReviewQueue.getState().selected]).toEqual([1]);
    expect(checkbox.checked).toBe(true);
    expect(checkbox.indeterminate).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useReviewQueue.getState().clearSelection();
    useReviewQueue.setState({ entries: null, scrollTop: 0 });
    useAuthStore.setState(previousAuth);
  }
});

it('keeps the old-arrow action with the folded header and disables it during publish', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const include = vi.fn();
  const { ordered } = listView([{ hash: 1, name: 'An old arrow', category: 'Perk' }]);
  const entries = ordered.map((entry) => ({ ...entry, markerOnly: true }));
  const render = (locked: boolean) =>
    act(async () =>
      root.render(
        <MemoryRouter>
          <ReviewQueue
            kinds={noKinds}
            view={queueView(entries, '', '', new Set(), 'collapsed')}
            selectedHash={null}
            locked={locked}
            oldArrowRows={{ count: 233, title: 'Skipped paired rows\nFixture (2)', include }}
          />
        </MemoryRouter>,
      ),
    );
  try {
    await render(false);
    const header = host.querySelector<HTMLButtonElement>('button[data-review-group]')!;
    const action = host.querySelector<HTMLButtonElement>('button[data-review-include-arrows]')!;
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(header.closest('li')).toBe(action.closest('li'));
    expect(action.textContent).toBe('Include old-arrow rows (233)');
    expect(action.title).toContain('Fixture (2)');
    expect(host.querySelector('input[data-review-toggle]')).toBeNull();
    await act(async () => action.focus());
    expect(document.activeElement).toBe(action);
    await act(async () => action.click());
    await act(async () => action.click());
    expect(include).toHaveBeenCalledTimes(2);
    await render(true);
    expect(action.disabled).toBe(true);
    await act(async () => action.click());
    expect(include).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

/** A flat list of rows (no group headers), so indices match hashes as in the original queue. */
function listView(changes: { hash: number; name: string; category: string }[]): QueueView {
  let view = views.get(changes);
  if (!view) {
    const entries = changes.map(
      ({ hash, name, category }) =>
        ({
          tooltip: { hash, text: {}, associated: [] },
          name,
          category,
          categoryId: category,
          categoryOrder: 0,
          markerOnly: false,
          isNew: false,
        }) as PendingTooltip,
    );
    view = {
      items: entries.map((entry) => ({ kind: 'row', entry, group: entry.categoryId })),
      ordered: entries,
      shown: new Set(entries.map(({ tooltip }) => tooltip.hash)),
      contentCount: entries.length,
      translationCount: 0,
      markerCount: 0,
    };
    views.set(changes, view);
  }
  return view;
}

it('keeps the implicit open change when its group is collapsed', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const { ordered } = listView([
    { hash: 1, name: 'First', category: 'a' },
    { hash: 2, name: 'Second', category: 'b' },
  ]);
  const host = document.createElement('div');
  const root = createRoot(host);
  const render = (collapsed: string[]) =>
    act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/review']}>
          <ReviewQueue
            kinds={noKinds}
            view={queueView(ordered, '', '', new Set(collapsed), 'hidden')}
            selectedHash={null}
          />
        </MemoryRouter>,
      ),
    );
  const current = () => host.querySelector('a[aria-current="page"]');
  try {
    await render([]);
    expect(current()?.getAttribute('data-review-hash')).toBe('1');
    await render(['a']);
    expect(host.querySelector('[data-review-hash="2"]')).not.toBeNull();
    expect(current()).toBeNull();
    await render([]);
    expect(current()?.getAttribute('data-review-hash')).toBe('1');
  } finally {
    await act(async () => root.unmount());
  }
});

it('renders the top after clearing a filter grows the viewport', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const changes = Array.from({ length: 6 }, (_, hash) => ({
    hash,
    name: `Tooltip ${hash}`,
    category: 'Perk',
  }));
  const host = document.createElement('div');
  const root = createRoot(host);
  let resize!: ResizeObserverCallback;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const render = (rows: typeof changes) =>
    act(async () =>
      root.render(
        <MemoryRouter>
          <ReviewQueue kinds={noKinds} view={listView(rows)} selectedHash="5" />
        </MemoryRouter>,
      ),
    );
  try {
    await render(changes.slice(-1));
    const scroller = host.querySelector<HTMLElement>('[aria-label="Scroll pending saved changes"]')!;
    const measure = (height: number) =>
      act(async () =>
        resize(
          [{ target: scroller, contentRect: { height } } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        ),
      );
    await measure(32);
    await render(changes);
    // The browser clamps against the grown viewport. It may stay at zero without a scroll event.
    scroller.scrollTop = 0;
    await measure(192);
    expect(host.querySelector('ul')?.style.top).toBe('0px');
    expect(host.querySelectorAll('[data-review-hash]')).toHaveLength(6);
    expect(host.querySelector('[aria-current="page"]')?.getAttribute('data-review-hash')).toBe('5');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    useReviewQueue.setState({ scrollTop: 0 });
  }
});

it('bounds a long queue, reveals deep URL selections, and keeps keyboard access across windows', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const heightRead = vi.spyOn(Element.prototype, 'clientHeight', 'get');
  heightRead.mockImplementation(function (this: Element) {
    if (this.hasAttribute('data-review-row-size')) return 69;
    if (this.getAttribute('aria-label') === 'Scroll pending saved changes') return 1600;
    return 0;
  });
  const rowBounds = vi
    .spyOn(Element.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: Element) {
      return { height: this.hasAttribute('data-review-row-size') ? 69.12 : 0 } as DOMRect;
    });
  const changes = Array.from({ length: 2500 }, (_, hash) => ({
    hash,
    name: `Tooltip ${hash}`,
    category: 'Perk',
  }));
  let resize!: ResizeObserverCallback;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        resize = callback;
      }
      observe(target: Element) {
        queueMicrotask(() =>
          resize(
            [
              {
                target,
                contentRect: {
                  height: target.hasAttribute('data-review-row-size') ? 69.12 : 1600,
                },
              } as unknown as ResizeObserverEntry,
            ],
            {} as ResizeObserver,
          ),
        );
      }
      disconnect() {}
    },
  );
  try {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ReviewQueue kinds={noKinds} view={listView(changes)} selectedHash="1800" />
        </MemoryRouter>,
      ),
    );
    const initialHeightReads = heightRead.mock.calls.length;
    expect(initialHeightReads).toBe(0);
    expect(rowBounds).not.toHaveBeenCalled();
    const scroller = host.querySelector<HTMLElement>(
      '[aria-label="Scroll pending saved changes"]',
    )!;
    // A row below the window is revealed with the least scroll: it lands on the bottom edge.
    expect(scroller.scrollTop).toBeCloseTo(1801 * 69.12 - 1600);
    const windowTop = Number.parseFloat(host.querySelector<HTMLElement>('ul')!.style.top);
    const renderedBottom =
      windowTop +
      Math.max(
        ...[...host.querySelectorAll<HTMLElement>('li')].map(
          (row) => Number.parseFloat(row.style.top) + Number.parseFloat(row.style.height),
        ),
      );
    expect(renderedBottom).toBeGreaterThanOrEqual(scroller.scrollTop + 1600);
    expect(host.querySelectorAll('li').length).toBeLessThan(30);
    let selected = host.querySelector<HTMLAnchorElement>('[aria-current="page"]')!;
    expect(selected.getAttribute('href')).toBe('/review?hash=1800');
    await act(async () => {
      resize(
        [
          {
            target: host.querySelector('[data-review-row-size]')!,
            contentRect: { height: 96 },
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      );
    });
    selected = host.querySelector<HTMLAnchorElement>('[aria-current="page"]')!;
    expect(selected.closest('li')?.style.height).toBe('96px');
    expect(
      host.querySelector<HTMLElement>('[aria-label="Scroll pending saved changes"]')?.scrollTop,
    ).toBe(1801 * 96 - 1600);
    await act(async () => selected.focus());
    await act(async () =>
      selected.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })),
    );
    expect(document.activeElement?.getAttribute('href')).toBe('/review?hash=2499');
    expect(host.querySelectorAll('li').length).toBeLessThan(30);
    await act(async () => {
      const scroller = host.querySelector<HTMLElement>(
        '[aria-label="Scroll pending saved changes"]',
      )!;
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(document.activeElement?.getAttribute('href')).toBe('/review?hash=2499');
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Home', bubbles: true }),
      ),
    );
    expect(document.activeElement?.getAttribute('href')).toBe('/review?hash=0');
    // Tab from a name reaches its editor link natively; from there the next row's name.
    await act(async () =>
      host.querySelector<HTMLAnchorElement>('a[data-review-edit="0"]')!.focus(),
    );
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }),
      ),
    );
    expect(document.activeElement?.getAttribute('href')).toBe('/review?hash=1');
    await act(async () => scroller.focus());
    await act(async () =>
      scroller.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })),
    );
    expect(document.activeElement?.getAttribute('href')).toBe('/review?hash=2499');
    expect(scroller.scrollTop).toBe(2500 * 96 - 1600);
    await act(async () =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }),
      ),
    );
    expect(document.activeElement?.getAttribute('href')).toBe('/review?hash=2483');
    // Native observation, selection, and key/scroll updates must not force the
    // workspace layout through synchronous geometry reads.
    expect(heightRead).toHaveBeenCalledTimes(initialHeightReads);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    heightRead.mockRestore();
    rowBounds.mockRestore();
  }
});

it('coalesces wheel deltas before scrolling, preserves zoom/chaining, and cancels superseded input', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const frames = new Map<number, FrameRequestCallback>();
  let sequence = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++sequence, callback);
    return sequence;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal('ResizeObserver', undefined);
  const height = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400);
  const bounds = vi
    .spyOn(Element.prototype, 'getBoundingClientRect')
    .mockReturnValue({ height: 64 } as DOMRect);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const changes = Array.from({ length: 1000 }, (_, hash) => ({
    hash,
    name: `Tooltip ${hash}`,
    category: 'Perk',
  }));
  let unmounted = false;
  try {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ReviewQueue kinds={noKinds} view={listView(changes)} selectedHash="0" />
        </MemoryRouter>,
      ),
    );
    const scroller = host.querySelector<HTMLElement>(
      '[aria-label="Scroll pending saved changes"]',
    )!;
    let physicalTop = 0;
    let inspectMove = true;
    const movedWindows: { first: number; last: number; top: number }[] = [];
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => physicalTop,
      set: (top: number) => {
        if (inspectMove) {
          const rows = [...scroller.querySelectorAll<HTMLElement>('li')];
          movedWindows.push({
            first:
              Number.parseFloat(host.querySelector<HTMLElement>('ul')!.style.top) +
              Math.min(...rows.map((row) => Number.parseFloat(row.style.top))),
            last:
              Number.parseFloat(host.querySelector<HTMLElement>('ul')!.style.top) +
              Math.max(
                ...rows.map(
                  (row) => Number.parseFloat(row.style.top) + Number.parseFloat(row.style.height),
                ),
              ),
            top,
          });
        }
        physicalTop = top;
      },
    });
    const wheel = (deltaY: number, ctrlKey = false) => {
      const event = new WheelEvent('wheel', { deltaY, ctrlKey, bubbles: true, cancelable: true });
      scroller.dispatchEvent(event);
      return event;
    };
    expect(wheel(200).defaultPrevented).toBe(true);
    wheel(300);
    wheel(-100);
    expect(frames.size).toBe(1);
    expect(scroller.scrollTop).toBe(0);
    await act(async () => {
      const [id, callback] = [...frames][0];
      frames.delete(id);
      callback(1);
    });
    expect(scroller.scrollTop).toBe(400);
    expect(movedWindows).toHaveLength(1);
    expect(movedWindows[0].first).toBeLessThanOrEqual(400);
    expect(movedWindows[0].last).toBeGreaterThanOrEqual(800);
    inspectMove = false;
    expect(host.querySelector('li')?.getAttribute('data-index')).toBe('5');
    expect(wheel(100, true).defaultPrevented).toBe(false);
    const horizontal = new WheelEvent('wheel', {
      deltaY: 100,
      shiftKey: true,
      cancelable: true,
    });
    scroller.dispatchEvent(horizontal);
    expect(horizontal.defaultPrevented).toBe(false);
    expect(frames.size).toBe(0);
    const anchor = host.querySelector<HTMLAnchorElement>('li a')!;
    await act(async () => anchor.focus());
    wheel(100);
    expect(frames.size).toBe(1);
    await act(async () =>
      anchor.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })),
    );
    expect(frames.size).toBe(0);
    expect(document.activeElement?.getAttribute('href')).toBe('/review?hash=999');
    await act(async () => {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(wheel(-100).defaultPrevented).toBe(false);
    expect(frames.size).toBe(0);
    wheel(100);
    expect(frames.size).toBe(1);
    await act(async () => root.unmount());
    unmounted = true;
    expect(frames.size).toBe(0);
  } finally {
    if (!unmounted) await act(async () => root.unmount());
    host.remove();
    height.mockRestore();
    bounds.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('preserves native link modifiers and current-route replacement with one queue handler', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  function Location() {
    const location = useLocation();
    const type = useNavigationType();
    return (
      <output>
        {type}:{location.pathname}
        {location.search}
      </output>
    );
  }
  const changes = Array.from({ length: 3 }, (_, hash) => ({
    hash,
    name: `Tooltip ${hash}`,
    category: 'Perk',
  }));
  try {
    await act(async () =>
      root.render(
        <MemoryRouter basename="/app" initialEntries={['/app/review']}>
          <ReviewQueue kinds={noKinds} view={listView(changes)} selectedHash={null} />
          <Location />
        </MemoryRouter>,
      ),
    );
    const first = host.querySelector<HTMLAnchorElement>('[data-index="1"] a')!;
    const second = host.querySelector<HTMLAnchorElement>('[data-index="2"] a')!;
    expect(host.querySelector('a[aria-current="page"]')?.getAttribute('href')).toBe(
      '/app/review?hash=0',
    );
    expect(first.getAttribute('href')).toBe('/app/review?hash=1');
    const prevented: boolean[] = [];
    // Observe after React's delegated handler, then prevent jsdom's unsupported
    // document navigation for links deliberately left to the browser.
    host.addEventListener('click', (event) => {
      prevented.push(event.defaultPrevented);
      event.preventDefault();
    });
    const click = async (anchor: HTMLAnchorElement, options: MouseEventInit = {}) =>
      act(async () =>
        anchor.dispatchEvent(
          new MouseEvent('click', { button: 0, bubbles: true, cancelable: true, ...options }),
        ),
      );
    await click(first);
    expect(host.querySelector('output')?.textContent).toBe('PUSH:/review?hash=1');
    expect(prevented.at(-1)).toBe(true);
    await click(first);
    expect(host.querySelector('output')?.textContent).toBe('REPLACE:/review?hash=1');
    for (const options of [
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ]) {
      await click(second, options);
      expect(prevented.at(-1)).toBe(false);
      expect(host.querySelector('output')?.textContent).toBe('REPLACE:/review?hash=1');
    }
    second.target = '_blank';
    await click(second);
    expect(prevented.at(-1)).toBe(false);
    second.removeAttribute('target');
    second.addEventListener('click', (event) => event.preventDefault(), { once: true });
    await click(second);
    expect(host.querySelector('output')?.textContent).toBe('REPLACE:/review?hash=1');
    await click(second);
    expect(host.querySelector('output')?.textContent).toBe('PUSH:/review?hash=2');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('distinguishes the two real Tactical enhanced mods without changing unique names', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useReviewQueue.setState({ scrollTop: 0 });
  vi.stubGlobal('ResizeObserver', undefined);
  const height = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(500);
  const bounds = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    return { height: this.hasAttribute('data-review-row-size') ? 32 : 24 } as DOMRect;
  });
  const entries: PendingTooltip[] = [974161790, 1772241052, 3].map((hash) => ({
    tooltip: { hash, text: {}, associated: [] },
    name: hash === 3 ? 'Unique mod' : 'Tactical',
    category: 'Enhanced Weapon Mods',
    categoryId: 'weapon-mod-enhanced',
    categoryOrder: 0,
    markerOnly: false,
    isNew: false,
  }));
  const host = document.createElement('div'),
    root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ReviewQueue
            kinds={noKinds}
            view={queueView(entries, '', '', new Set(), 'hidden')}
            selectedHash="974161790"
          />
        </MemoryRouter>,
      ),
    );
    expect(host.querySelector('[data-review-hash="974161790"]')?.textContent).toContain(
      'Tactical · 974161790',
    );
    expect(host.querySelector('[data-review-hash="1772241052"]')?.textContent).toContain(
      'Tactical · 1772241052',
    );
    expect(host.querySelector('[data-review-hash="3"]')?.textContent).toBe('Unique mod');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    height.mockRestore();
    bounds.mockRestore();
    vi.unstubAllGlobals();
  }
});
