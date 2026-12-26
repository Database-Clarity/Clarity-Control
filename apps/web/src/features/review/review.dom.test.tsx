// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewQueue } from './ReviewQueue';
import type { PendingTooltip } from './model';
import { queueView, type QueueView } from './queueModel';
import { useReviewQueue } from './queueStore';
import { useAuthStore } from '../../stores/auth';
import { FinderSheetCloseContext } from '../navigation/FinderSheetContext';
import { ReviewSidebar } from './ReviewSidebar';
import { memoryStorage } from '../../stores/drafts.storageFlow.testSupport';

describe('ReviewQueue', () => {
  const views = new WeakMap<object, QueueView>();

  const noKinds = new Map();

  it('reveals the new selection instead of clamping to the bottom after a grouped filter shrinks', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    useReviewQueue.setState({ scrollTop: 0 });
    vi.stubGlobal('ResizeObserver', undefined);
    const height = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(160);
    const bounds = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: Element) {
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
      Array.from({ length: 100 }, (_, hash) => ({
        hash,
        name: `Tooltip ${hash}`,
        category: 'Perk',
      })),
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
      const scroller = host.querySelector<HTMLElement>(
        '[aria-label="Scroll pending saved changes"]',
      )!;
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
      expect(host.querySelector('[aria-current="page"]')?.getAttribute('data-review-hash')).toBe(
        '5',
      );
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

  it('leaves the wheel to the browser, and draws only the rows that a scroll brings in', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.stubGlobal('ResizeObserver', undefined);
    const height = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400);
    const bounds = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ height: 40 } as DOMRect);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const changes = Array.from({ length: 1000 }, (_, hash) => ({
      hash,
      name: `Tooltip ${hash}`,
      category: 'Perk',
    }));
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
      const mounted = () => [...host.querySelectorAll<HTMLElement>('li[data-index]')];
      const scrollTo = (top: number) =>
        act(async () => {
          scroller.scrollTop = top;
          scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
        });
      const wheel = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true });
      scroller.dispatchEvent(wheel);
      expect(wheel.defaultPrevented).toBe(false);

      await scrollTo(4000);
      const before = mounted();
      const tops = before.map((row) => Number.parseFloat(row.style.top));
      // The rows in view, and at least eight more beyond each edge.
      expect(Math.min(...tops)).toBeLessThanOrEqual(4000 - 8 * 40);
      expect(Math.max(...tops) + 40).toBeGreaterThanOrEqual(4400 + 8 * 40);
      // Two rows on: the same rows, each still in its place.
      await scrollTo(4080);
      const after = mounted();
      expect(after.filter((row) => !before.includes(row)).length).toBeLessThanOrEqual(4);
      for (const row of after)
        if (before.includes(row))
          expect(Number.parseFloat(row.style.top)).toBe(tops[before.indexOf(row)]);

      // A focused row stays mounted when it is scrolled away, and the keys go on from there.
      const anchor = after[0]!.querySelector('a')!;
      await act(async () => anchor.focus());
      await scrollTo(20000);
      expect(document.activeElement).toBe(anchor);
      await act(async () =>
        anchor.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })),
      );
      expect(document.activeElement?.getAttribute('href')).toBe('/review?hash=999');
    } finally {
      await act(async () => root.unmount());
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
    const bounds = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: Element) {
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
});

describe('ReviewSidebar', () => {
  const entry = (
    hash: number,
    categoryId: string,
    { markerOnly = false, unpublishable }: { markerOnly?: boolean; unpublishable?: string } = {},
  ): PendingTooltip => ({
    tooltip: { hash, text: { en: { text: 'Text', updatedAt: '', updatedBy: '' } }, associated: [] },
    name: `Name ${hash}`,
    category: `Label ${categoryId}`,
    categoryId,
    categoryOrder: 0,
    markerOnly,
    isNew: !markerOnly,
    savedVersion: `saved-${hash}`,
    ...(unpublishable ? { unpublishable } : {}),
  });

  let host: HTMLDivElement;

  let root: Root;

  const closeSheet = vi.fn();

  function Location() {
    const location = useLocation();
    return <output>{location.pathname + location.search}</output>;
  }

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.stubGlobal('localStorage', memoryStorage());
    // "Include all" is drawn only for a role that can publish.
    useAuthStore.setState({ user: { id: 1, login: 'fixture', role: 'maintainer' } });
    useReviewQueue.setState({
      entries: [
        entry(1, 'a'),
        entry(2, 'a', { unpublishable: 'No generator entry' }),
        entry(4, 'b'),
        entry(3, 'a', { markerOnly: true }),
        entry(5, 'b', { markerOnly: true }),
      ],
      selected: new Set(),
      collapsed: new Set(),
      leftovers: 'hidden',
      scrollTop: 0,
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/review?hash=1']}>
          <FinderSheetCloseContext.Provider value={closeSheet}>
            <ReviewSidebar />
          </FinderSheetCloseContext.Provider>
          <Location />
        </MemoryRouter>,
      ),
    );
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    useReviewQueue.getState().clearSelection();
    useReviewQueue.setState({ entries: null, selected: new Set(), collapsed: new Set() });
    vi.unstubAllGlobals();
    closeSheet.mockReset();
  });

  const rows = () =>
    [...host.querySelectorAll<HTMLAnchorElement>('a[data-review-hash]')].map((a) =>
      Number(a.dataset.reviewHash),
    );

  const header = (id: string) =>
    host.querySelector<HTMLButtonElement>(`button[data-review-group="${id}"]`)!;

  const selected = () => [...useReviewQueue.getState().selected].sort();

  const click = (element: Element) => act(async () => (element as HTMLElement).click());

  const button = (label: string) =>
    [...host.querySelectorAll('button')].find((element) => element.textContent === label);

  it('lists groups with counts; leftovers are one quiet line until Show adds their collapsed group', async () => {
    expect(rows()).toEqual([1, 2, 4]);
    expect(header('a').textContent).toBe('Label a2');
    expect(header('~marker-only')).toBeNull();
    expect(host.textContent).toContain('2 migration leftovers hidden.');
    expect(host.querySelector('a[aria-current="page"]')?.getAttribute('data-review-hash')).toBe(
      '1',
    );
    // Each row says what it is without a visit.
    expect(host.querySelector('a[data-review-hash="1"] small')?.textContent).toBe('New');
    expect(host.querySelector('a[data-review-hash="2"] small')?.textContent).toBe('On hold');
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Show')!);
    expect(host.textContent).not.toContain('leftovers hidden');
    expect(header('~marker-only').textContent).toBe('Migration leftovers2');
    expect(header('~marker-only').getAttribute('aria-expanded')).toBe('false');
    await click(header('~marker-only'));
    expect(rows()).toEqual([1, 2, 4, 3, 5]);
    expect(host.querySelector('a[data-review-hash="3"] small')?.textContent).toBe('Leftover');
    await click(header('a'));
    expect(rows()).toEqual([4, 3, 5]);
    expect(header('a').getAttribute('aria-expanded')).toBe('false');
    await click(header('a'));
    await click(header('~marker-only'));
    expect(rows()).toEqual([1, 2, 4]);
  });

  it('selects rows and whole groups, never unpublishable or leftover rows in bulk', async () => {
    const groupBox = host.querySelector<HTMLInputElement>('input[data-review-group-toggle="a"]')!;
    expect(host.querySelector<HTMLInputElement>('input[data-review-toggle="2"]')!.disabled).toBe(
      true,
    );
    await click(groupBox);
    expect(selected()).toEqual([1]);
    expect(groupBox.checked).toBe(true);
    await click(host.querySelector('input[data-review-toggle="4"]')!);
    expect(selected()).toEqual([1, 4]);
    await click(groupBox);
    expect(selected()).toEqual([4]);
    // Leftovers can still be picked one at a time, and have no group checkbox.
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Show')!);
    expect(host.querySelector('input[data-review-group-toggle="~marker-only"]')).toBeNull();
    await click(header('~marker-only'));
    await click(host.querySelector('input[data-review-toggle="5"]')!);
    expect(selected()).toEqual([4, 5]);
    // Selecting never navigates.
    expect(host.querySelector('output')?.textContent).toBe('/review?hash=1');
  });

  it('collapses and expands a mixed queue without changing its order, picks, or open row', async () => {
    await click(host.querySelector('input[data-review-toggle="1"]')!);
    await click(header('b'));
    await click(button('Show')!);
    expect(rows()).toEqual([1, 2]);

    await click(button('Collapse all')!);
    expect(rows()).toEqual([]);
    expect(header('a').getAttribute('aria-expanded')).toBe('false');
    expect(header('b').getAttribute('aria-expanded')).toBe('false');
    expect(new Set(JSON.parse(localStorage.getItem('clarity-review-collapsed:v1')!))).toEqual(
      new Set(['a', 'b']),
    );

    await click(button('Expand all')!);
    expect(rows()).toEqual([1, 2, 4]);
    expect(header('~marker-only').getAttribute('aria-expanded')).toBe('false');
    expect(selected()).toEqual([1]);
    expect(host.querySelector('output')?.textContent).toBe('/review?hash=1');
    expect(host.querySelector('a[aria-current="page"]')?.getAttribute('data-review-hash')).toBe(
      '1',
    );
    expect(localStorage.getItem('clarity-review-collapsed:v1')).toBeNull();
  });

  it('applies the actions to the filtered single group and hides them when nothing matches', async () => {
    const search = host.querySelector<HTMLInputElement>('input[type=search]')!;
    const type = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          search,
          value,
        );
        search.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await click(header('b'));
    await type('Label a');
    await click(button('Collapse all')!);
    await click(button('Collapse all')!);
    expect(rows()).toEqual([]);
    await click(button('Expand all')!);
    await click(button('Expand all')!);
    expect(rows()).toEqual([1, 2]);
    expect(search.value).toBe('Label a');
    expect(host.querySelector('output')?.textContent).toBe('/review?hash=1&query=Label+a');

    await type('zzz');
    expect(button('Collapse all')).toBeUndefined();
    expect(button('Expand all')).toBeUndefined();
    await click(button('Clear filters')!);
    expect(rows()).toEqual([1, 2]);
    expect(header('b').getAttribute('aria-expanded')).toBe('false');

    await act(async () => useReviewQueue.setState({ entries: [] }));
    expect(host.textContent).toContain('Nothing is waiting to go live.');
    expect(button('Collapse all')).toBeUndefined();
    expect(button('Expand all')).toBeUndefined();
  });

  it('keys: arrows and Tab move between rows, Space ticks, a click opens and closes the sheet', async () => {
    const name = (hash: number) =>
      host.querySelector<HTMLAnchorElement>(`a[data-review-hash="${hash}"]`)!;
    const edit = (hash: number) =>
      host.querySelector<HTMLAnchorElement>(`a[data-review-edit="${hash}"]`)!;
    await act(async () => name(1).focus());
    const press = (key: string, shiftKey = false) =>
      act(async () => {
        const event = new KeyboardEvent('keydown', {
          key,
          shiftKey,
          bubbles: true,
          cancelable: true,
        });
        document.activeElement!.dispatchEvent(event);
        return event.defaultPrevented;
      });
    await press(' ');
    expect(selected()).toEqual([1]);
    await press(' ');
    expect(selected()).toEqual([]);
    // Tab from a name goes on natively to its editor link; from the link to the next row.
    expect(await press('Tab')).toBe(false);
    await act(async () => edit(1).focus());
    expect(await press('Tab')).toBe(true);
    expect(document.activeElement).toBe(name(2));
    // The unpublishable row keeps Space inert.
    await press(' ');
    expect(selected()).toEqual([]);
    await press('ArrowDown');
    expect(document.activeElement).toBe(header('b'));
    await press('Tab');
    expect(document.activeElement).toBe(name(4));
    await press('ArrowUp');
    await press('ArrowUp');
    expect(document.activeElement).toBe(name(2));
    await click(name(4));
    expect(host.querySelector('output')?.textContent).toBe('/review?hash=4');
    expect(closeSheet).toHaveBeenCalledTimes(1);
  });

  it('every row opens straight in the editor', async () => {
    const link = host.querySelector<HTMLAnchorElement>('a[data-review-edit="4"]')!;
    expect(link.getAttribute('href')).toBe('/t/4');
    expect(link.getAttribute('aria-label')).toBe('Open Name 4 in editor');
    await click(link);
    expect(host.querySelector('output')?.textContent).toBe('/t/4');
  });

  it('filters by find and kind; "Include all N" ticks exactly the publishable rows shown', async () => {
    const search = host.querySelector<HTMLInputElement>('input[type=search]')!;
    const kind = host.querySelector<HTMLSelectElement>('select[aria-label="Kind of change"]')!;
    expect([...kind.options].map((option) => option.textContent)).toEqual([
      'All kinds',
      'New (2)',
      'On hold (1)',
    ]);
    const type = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          search,
          value,
        );
        search.dispatchEvent(new Event('input', { bubbles: true }));
      });
    const choose = (value: string) =>
      act(async () => {
        kind.value = value;
        kind.dispatchEvent(new Event('change', { bubbles: true }));
      });
    const button = (label: RegExp) =>
      [...host.querySelectorAll('button')].find((b) => label.test(b.textContent ?? ''));
    await type('label a');
    expect(rows()).toEqual([1, 2]);
    expect(host.textContent).toContain('2 shown');
    // The held row is shown but never ticked in bulk.
    expect(button(/^Include all/)?.textContent).toBe('Include all 1');
    await click(button(/^Include all/)!);
    expect(selected()).toEqual([1]);
    expect(button(/^All 1 included$/)?.disabled).toBe(true);
    await type('');
    await choose('New');
    expect(host.querySelector('output')?.textContent).toBe('/review?hash=1&kind=New');
    expect(rows()).toEqual([1, 4]);
    await click(button(/^Include all/)!);
    expect(selected()).toEqual([1, 4]);
    await type('zzz');
    expect(host.textContent).toContain('No change matches.');
    await click(button(/^Clear filters$/)!);
    expect(rows()).toEqual([1, 2, 4]);
    // The open change still matched: it stays open.
    expect(host.querySelector('output')?.textContent).toBe('/review?hash=1');
  });

  it('"Include all N" ticks only rows on screen, and is not drawn for a role that cannot publish', async () => {
    // Security review 1 findings 3 and 4.
    const kind = host.querySelector<HTMLSelectElement>('select[aria-label="Kind of change"]')!;
    await act(async () => {
      kind.value = 'New';
      kind.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(rows()).toEqual([1, 4]);
    // Collapse group b: its row is no longer shown, so it is no longer counted or ticked.
    await click(header('b'));
    expect(rows()).toEqual([1]);
    expect(host.textContent).toContain('1 shown');
    const all = [...host.querySelectorAll('button')].find((b) =>
      /^Include all/.test(b.textContent ?? ''),
    )!;
    expect(all.textContent).toBe('Include all 1');
    await click(all);
    expect(selected()).toEqual([1]);
    await click(header('b'));
    await act(async () =>
      useAuthStore.setState({ user: { id: 2, login: 'reader', role: 'translator' } }),
    );
    expect(
      [...host.querySelectorAll('button')].some((b) => /^Include all/.test(b.textContent ?? '')),
    ).toBe(false);
  });
});
