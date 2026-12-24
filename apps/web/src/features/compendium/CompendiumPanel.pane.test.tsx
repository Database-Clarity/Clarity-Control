// @vitest-environment jsdom
// The Compendium right pane: one 28px header (title, diff view, pick other row, zoom) over a
// scrolling body; the zoom is a device setting; the diff view moves above the diff in a narrow pane.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompendiumCell, Tooltip } from '@clarity/core';
import * as core from '@clarity/core';
import * as dates from '../../services/format/date';
import { pendingCell } from '../../services/pendingCopy';
import * as paneSkeleton from './CompendiumPaneSkeleton';
import * as rightPane from '../../ui/RightPane';
import { useAuthStore } from '../../stores/auth';
import { useMarksStore } from '../marks/store';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { useSettingsStore } from '../../stores/settings';
import { useCompendiumStore } from './store';
import { CompendiumPanel as RoutedCompendiumPanel } from './CompendiumPanel';
import * as diffCache from './compendiumDiffCache';
import { useDisplayMatches } from './useDisplayMatches';
import { backgroundDecodePaused } from './paneDecodeActivity';
import { useSteppingActivity } from '../navigation/steppingActivity';
import { SkeletonBoundary, skeletonMinimumMs } from '../../ui/Skeleton';

const paneMatch = vi.hoisted(() => vi.fn());
const skeletonTiming = vi.hoisted(() => ({ enabled: false }));
vi.mock('../../ui/Skeleton', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../ui/Skeleton')>();
  return {
    ...actual,
    useSkeletonVisible: (...args: Parameters<typeof actual.useSkeletonVisible>) =>
      actual.useSkeletonVisible(skeletonTiming.enabled && args[0], args[1], args[2], args[3]),
  };
});
const matchState = vi.hoisted(() => ({
  loading: false,
  rows: undefined as Map<number, unknown> | undefined,
}));
vi.mock('./useDisplayMatches', () => ({
  useDisplayMatches: vi.fn(() => ({
    loading: matchState.loading,
    matches: { get: (hash: number) => (matchState.rows ? matchState.rows.get(hash) : paneMatch()) },
  })),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('../../services/api', () => ({ apiUrl: 'https://api.test' }));

const cell = (text: string): CompendiumCell => ({ plain: text, runs: [{ text }] });
const row = { name: 'Name', nameNorm: 'name', section: '', rowIndex: 1, cell: cell('New text') };
const tab = { gid: 'g1', name: 'Tab', rows: [row], grid: [] };
const linked = {
  hash: 5,
  text: {},
  associated: [],
  compendium: {
    gid: 'g1',
    rowKey: 'Name',
    section: '',
    snapshotAt: '2026-11-01T00:00:00Z',
    snapshot: cell('Old text'),
  },
} as unknown as Tooltip;
const roots: Root[] = [];
let width: number | undefined;

function CompendiumPanel(props: Parameters<typeof RoutedCompendiumPanel>[0]) {
  return createElement(MemoryRouter, null, createElement(RoutedCompendiumPanel, props));
}

beforeEach(() => {
  skeletonTiming.enabled = false;
  paneMatch.mockReturnValue(undefined);
  matchState.loading = false;
  matchState.rows = undefined;
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  useSettingsStore.setState({
    device: { ...useSettingsStore.getState().device, compendiumScale: 100, remembered: {} },
  });
  useAuthStore.setState({ user: { login: 'm', role: 'maintainer' } as never });
  useMarksStore.getState().accept({ types: [], entries: {} });
  useDataStore.setState({ data: null });
  useDraftStore.setState({ drafts: {}, hydrated: true } as never);
  useCompendiumStore.setState({
    data: { fetchedAt: '2026-11-01T00:00:00Z', tabs: [] },
    loading: false,
    error: null,
    load: async () => undefined,
  } as never);
  width = undefined;
  class FakeObserver {
    constructor(private notify: ResizeObserverCallback) {}
    observe(target: Element) {
      this.notify(
        [
          {
            target,
            borderBoxSize: [{ inlineSize: width ?? 0, blockSize: 0 }],
            contentRect: { width: width ?? 0, height: 0 },
          } as unknown as ResizeObserverEntry,
        ],
        this as unknown as ResizeObserver,
      );
    }
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', FakeObserver);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ width: width ?? 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }) as DOMRect,
  );
});
afterEach(() => {
  act(() =>
    useSteppingActivity.setState({ active: false, deferWorkspace: false, target: undefined }),
  );
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function mount(base: Tooltip = linked) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(createElement(CompendiumPanel, { base })));
  return host;
}
const button = (host: ParentNode, label: string) =>
  [...host.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label,
  );
const header = (host: HTMLElement) =>
  host.querySelector<HTMLElement>('[aria-label="Compendium tools"]')!;
const diffViews = (host: ParentNode) =>
  host.querySelectorAll('[aria-label="Compendium diff view"]');

describe('Compendium pane', () => {
  it('hides the sheet in the published finder frame while the workspace stays on the old entry', async () => {
    let navigate: NavigateFunction;
    function DeferredPane() {
      navigate = useNavigate();
      const stepping = useSteppingActivity((state) => state.active);
      return createElement(RoutedCompendiumPanel, { base: linked, target: linked.hash, stepping });
    }
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () =>
      root.render(
        createElement(MemoryRouter, { initialEntries: ['/t/5'] }, createElement(DeferredPane)),
      ),
    );
    const pane = host.querySelector('aside')!;
    const sheet = host.querySelector('[data-match-hash="5"]')!;
    const expectDestination = () => {
      expect(pane.getAttribute('aria-label')).toBe('Compendium for 6');
      expect(sheet.getAttribute('aria-hidden')).toBe('true');
      expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
      expect(button(host, 'Relink')?.getAttribute('aria-disabled')).toBe('true');
    };
    await act(async () => {
      useSteppingActivity.setState({ active: true, deferWorkspace: true, target: '/t/6' });
    });
    expectDestination();
    await act(async () => navigate('/t/6'));
    expectDestination();
    await act(async () => navigate('/t/5'));
    await act(async () => {
      useSteppingActivity.setState({ active: false, deferWorkspace: false, target: undefined });
    });
    expect(pane.getAttribute('aria-label')).toBe('Compendium for 5');
    expect(sheet.hasAttribute('aria-hidden')).toBe(false);
    expect(button(host, 'Relink')?.hasAttribute('aria-disabled')).toBe(false);
  });

  it('keeps decoding live for language history on an unchanged active override', async () => {
    vi.useFakeTimers();
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++serial, callback);
      return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const original = window.location.hash;
    try {
      window.history.replaceState(null, '', '#/t/10?variant=5&lang=en');
      await mount(linked);
      for (const lang of ['fr', 'en', 'fr']) {
        await act(async () => {
          for (const [id, callback] of [...frames]) {
            frames.delete(id);
            callback(16);
          }
          vi.runOnlyPendingTimers();
        });
        expect(backgroundDecodePaused()).toBe(false);
        await act(async () => {
          window.history.replaceState(null, '', `#/t/10?variant=5&lang=${lang}`);
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
        expect(backgroundDecodePaused()).toBe(false);
      }
      // A different base route must still pause immediately, before React paints it.
      await act(async () => {
        window.history.replaceState(null, '', '#/t/11');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      expect(backgroundDecodePaused()).toBe(true);
    } finally {
      window.history.replaceState(null, '', original || '#/');
    }
  });

  describe('a navigation that comes back', () => {
    const original = window.location.hash;
    afterEach(() => window.history.replaceState(null, '', original || '#/'));
    const go = (route: string) => {
      window.history.replaceState(null, '', `#/t/${route}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    };

    /** The linked entry, 5, is an override of 10. */
    const withOverride = () => {
      const variant = { hash: 5, name: 'Enhanced', categoryId: 'mods', baseHash: 10 };
      const data = {
        aliases: {},
        items: { 5: variant },
        categories: [],
        bundle: { tooltips: {} },
      };
      useDataStore.setState({ data: data as never });
    };

    // Undone before React shows the other entry, as when the leave question stops it.
    it.each([
      ['the entry', '5'],
      ['an override of the entry', '10?variant=5'],
    ])('ends the pause when the pane still shows %s', async (_, route) => {
      if (route !== '5') withOverride();
      window.history.replaceState(null, '', `#/t/${route}`);
      await mount(linked);
      await vi.waitFor(() => expect(backgroundDecodePaused()).toBe(false));
      go('11');
      expect(backgroundDecodePaused()).toBe(true);
      go(route);
      expect(backgroundDecodePaused()).toBe(false);
    });

    const pane = () => {
      const root = createRoot(document.createElement('div'));
      roots.push(root);
      return (stepping: boolean, base = linked) =>
        act(async () => root.render(createElement(CompendiumPanel, { base, stepping })));
    };

    it('ends the pause on the entry of a step that was under way', async () => {
      withOverride();
      window.history.replaceState(null, '', '#/t/10?variant=5');
      const show = pane();
      await show(false);
      const base = { ...linked, hash: 10 };
      await show(true, base);
      go('11');
      go('10');
      await show(false, base);
      await vi.waitFor(() => expect(backgroundDecodePaused()).toBe(false));
    });

    it('keeps the pause until the pane shows the entry again', async () => {
      window.history.replaceState(null, '', '#/t/5');
      const show = pane();
      await show(false);
      await vi.waitFor(() => expect(backgroundDecodePaused()).toBe(false));
      go('11');
      await show(true);
      go('5');
      expect(backgroundDecodePaused()).toBe(true);
      await show(false);
      await vi.waitFor(() => expect(backgroundDecodePaused()).toBe(false));
    });
  });

  it('never holds the reload that it waits for itself', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    roots.push(root);
    const show = (base: Tooltip) =>
      act(async () => root.render(createElement(CompendiumPanel, { base })));
    await show(linked);
    await vi.waitFor(() => expect(backgroundDecodePaused()).toBe(false));
    await act(async () => useCompendiumStore.setState({ loading: true }));
    await show({ ...linked, hash: 6 });
    expect(backgroundDecodePaused()).toBe(false);
    await act(async () => useCompendiumStore.setState({ loading: false }));
    await vi.waitFor(() => expect(backgroundDecodePaused()).toBe(false));
  });

  it('lets cold source bootstrap finish, then releases background decode after the pane paints', async () => {
    vi.useFakeTimers();
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++serial, callback);
      return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    useCompendiumStore.setState({ data: null, loading: true });
    await mount({ hash: 6, text: {}, associated: [] } as unknown as Tooltip);
    expect(backgroundDecodePaused()).toBe(false);
    await act(async () =>
      useCompendiumStore.setState({
        data: { fetchedAt: '2026-11-01T00:00:00Z', tabs: [] },
        loading: false,
      }),
    );
    expect(backgroundDecodePaused()).toBe(true);
    expect(frames.size).toBe(1);
    await act(async () => [...frames.values()][0](16));
    expect(backgroundDecodePaused()).toBe(true);
    await act(async () => vi.runOnlyPendingTimers());
    expect(backgroundDecodePaused()).toBe(false);
  });

  it('reveals data-sized skeletons after two frames and reuses their shimmer regions', async () => {
    skeletonTiming.enabled = true;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++serial, callback);
      return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const host = await mount();
    const root = roots.at(-1)!;
    const content = host.querySelector('[data-scale]');
    const tick = async () => {
      const batch = [...frames.values()];
      frames.clear();
      await act(async () => batch.forEach((callback) => callback(0)));
    };
    // A single step's hold is not load time: no skeleton however long it lasts.
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: { ...linked, hash: 6 }, stepping: true })),
    );
    await tick();
    await tick();
    expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
    // Once the burst moves on, its two-frame grace applies.
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: { ...linked, hash: 8 }, stepping: true })),
    );
    expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
    await tick();
    expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
    await tick();
    const skeleton = host.querySelector('[data-pane-skeleton]');
    expect(skeleton).not.toBeNull();
    expect(host.querySelector('[data-scale]')).toBe(content);
    expect(content?.hasAttribute('hidden')).toBe(true);
    // No raw row key or tab gid: the sheet location is a sized placeholder until the pane is ready.
    expect(skeleton?.textContent).not.toContain('Name');
    expect(skeleton?.textContent).not.toMatch(/tab -?\d/);
    expect(skeleton?.textContent).toContain('Snapshot');
    // The finder names the next entry before the pane hears of it: this one's date goes at once.
    const hiddenDate = () => skeleton?.querySelector('time')?.closest('[data-entry-text]');
    const others = () => hiddenDate()?.closest('[data-other-entry]') ?? null;
    expect(others()).toBeNull();
    await act(async () => useSteppingActivity.setState({ target: '/t/7' }));
    expect(others()).not.toBeNull();
    expect(host.querySelector('[data-pane-skeleton]')).toBe(skeleton);
    expect(skeleton?.querySelector<HTMLButtonElement>('[class*="actions"] button')?.disabled).toBe(
      true,
    );
    const region = skeleton?.querySelector('[aria-hidden="true"]');
    const cellRegion = skeleton?.querySelector('[class*="skeletonCell"]');
    const newest = {
      ...linked,
      hash: 7,
      compendium: {
        ...linked.compendium!,
        rowKey: 'Latest row',
        gid: 'g2',
        snapshotAt: '2026-11-02T00:00:00.000Z',
      },
    };
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: newest, stepping: true })),
    );
    expect(host.querySelector('[data-pane-skeleton]')).toBe(skeleton);
    expect(skeleton?.querySelector('[aria-hidden="true"]')).toBe(region);
    expect(skeleton?.querySelector('[class*="skeletonCell"]')).toBe(cellRegion);
    expect(skeleton?.querySelector('time')?.getAttribute('datetime')).toBe(
      newest.compendium.snapshotAt,
    );
    expect(others()).toBeNull();
    await act(async () => useSteppingActivity.setState({ target: undefined }));
    // The burst is one wait: a newer entry neither restarts the clock nor gets a second grace.
    expect(frames.size).toBe(0);
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: newest, stepping: false })),
    );
    for (let guard = 0; frames.size && guard < 4; guard++) await tick();
    // Ready, but shown just now: the skeleton stays its minimum and never only flashes.
    expect(host.querySelector('[data-pane-skeleton]')).toBe(skeleton);
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs - 1));
    expect(host.querySelector('[data-pane-skeleton]')).toBe(skeleton);
    await act(async () => vi.advanceTimersByTime(1));
    expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
    expect(host.querySelector('[data-match-hash]')?.getAttribute('data-match-hash')).toBe('7');
    expect(host.querySelector('aside')?.hasAttribute('aria-busy')).toBe(false);
  });

  it('restarts the grace when a canceled handoff entry returns as the same object', async () => {
    skeletonTiming.enabled = true;
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++serial, callback);
      return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const tick = async () => {
      const batch = [...frames.values()];
      frames.clear();
      await act(async () => batch.forEach((callback) => callback(0)));
    };
    const host = await mount();
    const root = roots.at(-1)!;
    const plain = (hash: number) => ({ hash, text: {}, associated: [] }) as unknown as Tooltip;
    const returning = plain(9);
    // B's handoff is scheduled but never runs; C supersedes it while its match loads.
    await act(async () => root.render(createElement(CompendiumPanel, { base: returning })));
    matchState.loading = true;
    await act(async () => root.render(createElement(CompendiumPanel, { base: plain(10) })));
    await act(async () => root.render(createElement(CompendiumPanel, { base: returning })));
    await tick();
    matchState.loading = false;
    await act(async () => root.render(createElement(CompendiumPanel, { base: returning })));
    await tick();
    // Its new handoff frame comes before the skeleton's: ready content shows, no 200 ms hold.
    expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
    expect(host.querySelector('[data-match-hash]')?.getAttribute('data-match-hash')).toBe('9');
  });

  it('keeps the header view switch as last shown while a flick passes and lands', async () => {
    skeletonTiming.enabled = true;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++serial, callback);
      return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const tick = async () => {
      const batch = [...frames.values()];
      frames.clear();
      await act(async () => batch.forEach((callback) => callback(0)));
    };
    useCompendiumStore.setState({
      data: { fetchedAt: '2026-11-01T00:00:00Z', tabs: [tab] },
    } as never);
    width = 520;
    const host = await mount();
    const root = roots.at(-1)!;
    for (let guard = 0; frames.size && guard < 4; guard++) await tick();
    // The loaded linked entry compares: its roomy header carries the view switch.
    expect(diffViews(header(host))).toHaveLength(1);
    const plain = (hash: number) => ({ hash, text: {}, associated: [] }) as unknown as Tooltip;
    for (const hash of [6, 8, 9]) {
      await act(async () =>
        root.render(createElement(CompendiumPanel, { base: plain(hash), stepping: true })),
      );
      await tick();
      await tick();
      // U-OWN1: passing entries (no link, nothing to compare) never remove it mid-flick.
      expect(diffViews(header(host))).toHaveLength(1);
    }
    expect(host.querySelector('[data-pane-skeleton]')).not.toBeNull();
    // The flick stops; its entry is ready under the skeleton while the minimum still runs. The
    // header keeps what is on screen until that entry's content replaces the skeleton.
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: plain(9), stepping: false })),
    );
    for (let guard = 0; frames.size && guard < 4; guard++) await tick();
    expect(host.querySelector('[data-pane-skeleton]')).not.toBeNull();
    expect(diffViews(header(host))).toHaveLength(1);
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs));
    expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
    expect(host.querySelector('[data-match-hash]')?.getAttribute('data-match-hash')).toBe('9');
    expect(diffViews(header(host))).toHaveLength(0);
  });

  it.each([
    ['its route', 'route'],
    ['the finder target while its route is deferred', 'finder'],
  ])('shows the entry a flick stops on once ready, when %s moved the burst', async (_, mover) => {
    skeletonTiming.enabled = true;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++serial, callback);
      return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const tick = async () => {
      const batch = [...frames.values()];
      frames.clear();
      await act(async () => batch.forEach((callback) => callback(0)));
    };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    const entry = (hash: number) => ({ ...linked, hash });
    // As on the tooltip page: the pane sits in a boundary whose clock follows the route entry.
    const render = (base: Tooltip, stepping: boolean, target?: number) =>
      act(async () =>
        root.render(
          createElement(SkeletonBoundary, {
            pending: false,
            identity: base.hash,
            label: 'Loading tooltip content…',
            shape: 'none',
            children: createElement(CompendiumPanel, { base, stepping, target }),
          }),
        ),
      );
    await render(linked, false);
    await act(async () => useSteppingActivity.setState({ active: true, target: '/t/6' }));
    await render(entry(6), true);
    if (mover === 'route') await render(entry(8), true);
    // A deferred document holds the route on the first destination; the finder moves on.
    else await act(async () => useSteppingActivity.setState({ target: '/t/8?lang=en' }));
    await tick();
    await tick();
    const skeleton = host.querySelector('[data-pane-skeleton]');
    expect(skeleton).not.toBeNull();
    // The flick passes more entries for longer than the minimum, each on screen briefly.
    for (const hash of [11, 12, 13]) {
      await act(async () => useSteppingActivity.setState({ target: `/t/${hash}` }));
      await render(entry(hash), true);
      await tick();
      await act(async () => vi.advanceTimersByTime(80));
    }
    expect(host.querySelector('[data-pane-skeleton]')).toBe(skeleton);
    // It stops on 14: the pane swaps in as soon as it commits, with no new minimum. The
    // stepping quiet and the preview handoff hold the pane for longer than two frames first.
    await render(entry(14), true);
    for (let index = 0; index < 3; index++) await tick();
    await act(async () => vi.advanceTimersByTime(40));
    await act(async () => useSteppingActivity.setState({ active: false, target: undefined }));
    await render(entry(14), false);
    for (let guard = 0; frames.size && guard < 4; guard++) await tick();
    expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
    expect(host.querySelector('[data-match-hash]')?.getAttribute('data-match-hash')).toBe('14');
    expect(host.querySelector('aside')?.hasAttribute('aria-busy')).toBe(false);
    // The next wait is a new one: its own grace and a fresh minimum.
    await act(async () => useSteppingActivity.setState({ active: true, target: '/t/15' }));
    await render(entry(15), true);
    await render(entry(16), true);
    await tick();
    await tick();
    expect(host.querySelector('[data-pane-skeleton]')).not.toBeNull();
    await act(async () => useSteppingActivity.setState({ active: false, target: undefined }));
    await render(entry(16), false);
    for (let guard = 0; frames.size && guard < 4; guard++) await tick();
    expect(host.querySelector('[data-pane-skeleton]')).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(skeletonMinimumMs));
    expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
    expect(host.querySelector('[data-match-hash]')?.getAttribute('data-match-hash')).toBe('16');
  });

  it.each([
    ['ready within its grace', false],
    ['still loading', true],
  ])('counts a single step skeleton grace from the settle, for an entry %s', async (_, slow) => {
    skeletonTiming.enabled = true;
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++serial, callback);
      return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const tick = async () => {
      const batch = [...frames.values()];
      frames.clear();
      await act(async () => batch.forEach((callback) => callback(0)));
    };
    const host = await mount();
    const root = roots.at(-1)!;
    const next = { hash: 9, text: {}, associated: [] } as unknown as Tooltip;
    // A wheel notch marks stepping before its route lands on the next entry.
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: linked, stepping: true, target: 5 })),
    );
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: linked, stepping: true, target: 9 })),
    );
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: next, stepping: true, target: 9 })),
    );
    // The stepping quiet and preview handoff outlast two frames.
    for (let index = 0; index < 4; index++) await tick();
    expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
    expect(host.querySelector('[data-match-hash]')?.getAttribute('data-match-hash')).toBe('5');
    matchState.loading = slow;
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: next, stepping: false })),
    );
    if (!slow) {
      for (let guard = 0; frames.size && guard < 4; guard++) await tick();
      expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
      expect(host.querySelector('[data-match-hash]')?.getAttribute('data-match-hash')).toBe('9');
      expect(host.querySelector('aside')?.hasAttribute('aria-busy')).toBe(false);
      return;
    }
    await tick();
    expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
    await tick();
    expect(host.querySelector('[data-pane-skeleton]')).not.toBeNull();
  });

  it('shows a single step entry whose handoff frame is the skeleton grace frame (no skeleton)', async () => {
    skeletonTiming.enabled = true;
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++serial, callback);
      return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const tick = async () => {
      const batch = [...frames.values()];
      frames.clear();
      await act(async () => batch.forEach((callback) => callback(0)));
    };
    const host = await mount();
    const root = roots.at(-1)!;
    const next = { hash: 9, text: {}, associated: [] } as unknown as Tooltip;
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: next, stepping: true, target: 9 })),
    );
    for (let index = 0; index < 4; index++) await tick();
    // The step settles while its match reply is a frame away.
    matchState.loading = true;
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: next, stepping: false })),
    );
    await tick();
    matchState.loading = false;
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: next, stepping: false })),
    );
    // Its frame is the one where a grace counted from the settle showed the skeleton first
    // (which then held its 200 ms minimum, although the entry committed before the paint).
    await tick();
    expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
    expect(host.querySelector('[data-match-hash]')?.getAttribute('data-match-hash')).toBe('9');
    expect(host.querySelector('aside')?.hasAttribute('aria-busy')).toBe(false);
    for (let guard = 0; frames.size && guard < 4; guard++) await tick();
    expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
  });

  it('retains the mounted pane while the skeleton is deferred and commits the latest entry', async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++serial, callback);
      return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    useCompendiumStore.setState({
      data: { fetchedAt: '2026-11-01T00:00:00Z', tabs: [tab] },
    } as never);
    const host = await mount();
    const root = roots.at(-1)!;
    const original = host.innerHTML;
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: linked, stepping: false })),
    );
    expect(host.innerHTML).toBe(original);
    const content = host.querySelector('[data-scale]')!;
    const tools = header(host).innerHTML;
    const controls = [...header(host).querySelectorAll('button')];
    const prepare = vi.spyOn(diffCache, 'prepareCompendiumDiff').mockReturnValue(undefined);
    for (const hash of [6, 7]) {
      await act(async () =>
        root.render(createElement(CompendiumPanel, { base: { ...linked, hash }, stepping: true })),
      );
      expect(host.querySelector('[data-scale]')).toBe(content);
      // The pane identifies the destination immediately; the old sheet stays mounted but hidden.
      expect(host.querySelector('aside')?.getAttribute('aria-label')).toBe(
        `Compendium for ${hash}`,
      );
      expect(content.getAttribute('data-match-hash')).toBe('5');
      expect(content.getAttribute('aria-hidden')).toBe('true');
      expect(host.querySelector('aside')?.getAttribute('aria-busy')).toBe('true');
      expect(content.hasAttribute('inert')).toBe(true);
      // U-OWN1: the header controls stay painted and unchanged; only Link ignores clicks.
      expect([...header(host).querySelectorAll('button')]).toEqual(controls);
      expect(controls.some((control) => control.disabled)).toBe(false);
      expect(button(host, 'Relink')?.className).toContain('headerButton');
      expect(button(host, 'Relink')?.getAttribute('aria-disabled')).toBe('true');
      expect(header(host).innerHTML.replace(/ aria-disabled="true"/, '')).toBe(tools);
      expect(host.querySelector('[role="status"]')?.textContent).toBe('Loading Compendium…');
      expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
      expect(vi.mocked(useDisplayMatches).mock.calls.at(-1)?.[4]).toBe(5);
      expect(prepare).not.toHaveBeenCalled();
      expect(frames.size).toBe(0);
    }
    await act(async () =>
      root.render(
        createElement(CompendiumPanel, { base: { ...linked, hash: 7 }, stepping: false }),
      ),
    );
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(1);
    await act(async () => [...frames.values()][0](0));
    expect(host.querySelector('aside')?.getAttribute('aria-label')).toBe('Compendium for 7');
    expect(host.querySelector('aside')?.hasAttribute('aria-busy')).toBe(false);
    expect(host.querySelector('[data-scale]')?.hasAttribute('inert')).toBe(false);
    expect(header(host).hasAttribute('inert')).toBe(false);
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it('cancels a queued handoff when stepping starts and commits only the latest stop', async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++serial, callback);
      return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const host = await mount();
    const root = roots.at(-1)!;
    const content = host.querySelector('[data-scale]');
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: { ...linked, hash: 6 } })),
    );
    expect(frames.size).toBe(1);
    const superseded = [...frames.values()][0];
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: { ...linked, hash: 7 }, stepping: true })),
    );
    expect(frames.size).toBe(0);
    await act(async () => superseded(0));
    expect(host.querySelector('[data-scale]')).toBe(content);
    expect(host.querySelector('[data-match-hash]')?.getAttribute('data-match-hash')).toBe('5');
    await act(async () =>
      root.render(
        createElement(CompendiumPanel, { base: { ...linked, hash: 8 }, stepping: false }),
      ),
    );
    expect(frames.size).toBe(1);
    await act(async () => [...frames.values()][0](0));
    expect(host.querySelector('aside')?.getAttribute('aria-label')).toBe('Compendium for 8');
    expect(host.querySelector('aside')?.hasAttribute('aria-busy')).toBe(false);
  });

  it('does not retain a transition queued just before stepping begins', async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++serial, callback);
      return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    useCompendiumStore.setState({
      data: { fetchedAt: '2026-11-01T00:00:00Z', tabs: [tab] },
    } as never);
    const host = await mount();
    const root = roots.at(-1)!;
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: { ...linked, hash: 6 } })),
    );
    const queued = [...frames.values()][0];
    frames.clear();
    await act(async () => {
      queued(0);
      root.render(createElement(CompendiumPanel, { base: { ...linked, hash: 7 }, stepping: true }));
    });
    expect(host.querySelector('[data-match-hash]')?.getAttribute('data-match-hash')).toBe('5');
    await act(async () =>
      root.render(
        createElement(CompendiumPanel, { base: { ...linked, hash: 8 }, stepping: false }),
      ),
    );
    expect(host.querySelector('[data-match-hash]')?.getAttribute('data-match-hash')).toBe('5');
    await act(async () => [...frames.values()][0](0));
    expect(host.querySelector('aside')?.getAttribute('aria-label')).toBe('Compendium for 8');
  });

  it('waits for an incoming match before scheduling the pane handoff', async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++serial, callback);
      return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const oldBase = { ...linked, compendium: undefined };
    const nextBase = { ...oldBase, hash: 6 };
    const oldMatch = { status: 'ok', changed: false, tab, row };
    matchState.rows = new Map([[5, oldMatch]]);
    const host = await mount(oldBase);
    matchState.loading = true;
    await act(async () => roots.at(-1)!.render(createElement(CompendiumPanel, { base: nextBase })));
    expect(frames.size).toBe(0);
    expect(host.querySelector('[data-match-hash="5"][aria-hidden="true"]')?.textContent).toContain(
      'New text',
    );
    expect(host.querySelector('aside')?.getAttribute('aria-label')).toBe('Compendium for 6');
    expect(host.querySelector('aside')?.getAttribute('aria-busy')).toBe('true');
    expect(button(host, 'Accept match (local draft)')?.disabled).toBe(true);
    matchState.rows = new Map([[6, { ...oldMatch, row: { ...row, cell: cell('Incoming row') } }]]);
    matchState.loading = false;
    await act(async () => roots.at(-1)!.render(createElement(CompendiumPanel, { base: nextBase })));
    expect(frames.size).toBe(1);
    await act(async () => [...frames.values()][0](0));
    expect(host.textContent).toContain('Incoming row');
    expect(host.querySelector('aside')?.hasAttribute('aria-busy')).toBe(false);
  });

  it('retains the displayed match while a priority reply contains only the next tooltip', async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++serial, callback);
      return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const oldBase = { ...linked, compendium: undefined };
    const nextBase = { ...oldBase, hash: 6 };
    const oldMatch = { status: 'ok', changed: false, tab, row };
    const nextMatch = { ...oldMatch, row: { ...row, cell: cell('Next source row') } };
    matchState.rows = new Map([[5, oldMatch]]);
    const host = await mount(oldBase);
    expect(host.textContent).toContain('New text');
    matchState.rows = new Map([[6, nextMatch]]);
    await act(async () => roots.at(-1)!.render(createElement(CompendiumPanel, { base: nextBase })));
    expect(host.querySelector('aside')?.getAttribute('aria-busy')).toBe('true');
    expect(host.textContent).toContain('New text');
    expect(host.textContent).not.toContain('Next source row');
    expect(button(host, 'Accept match (local draft)')?.disabled).toBe(true);
    await act(async () => [...frames.values()][0](0));
    expect(host.textContent).toContain('Next source row');
    expect(host.querySelector('aside')?.hasAttribute('aria-busy')).toBe(false);
  });

  it('ignores late diff preparation for a superseded tooltip', async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++serial, callback);
      return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    let resolveFirst!: () => void;
    let resolveLatest!: () => void;
    vi.spyOn(diffCache, 'prepareCompendiumDiff')
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          resolveLatest = resolve;
        }),
      );
    useCompendiumStore.setState({
      data: { fetchedAt: '2026-11-01T00:00:00Z', tabs: [tab] },
    } as never);
    const host = await mount();
    const root = roots.at(-1)!;
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: { ...linked, hash: 6 } })),
    );
    expect(frames.size).toBe(0);
    expect(host.querySelector('aside')?.getAttribute('aria-busy')).toBe('true');
    await act(async () =>
      root.render(createElement(CompendiumPanel, { base: { ...linked, hash: 7 } })),
    );
    await act(async () => resolveFirst());
    expect(frames.size).toBe(0);
    await act(async () => resolveLatest());
    expect(frames.size).toBe(1);
    await act(async () => [...frames.values()][0](0));
    expect(host.querySelector('aside')?.getAttribute('aria-label')).toBe('Compendium for 7');
    expect(host.querySelector('aside')?.hasAttribute('aria-busy')).toBe(false);
  });

  it('hides the old sheet immediately and commits only the latest frame target', async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const intermediate: Tooltip = {
      ...linked,
      hash: 6,
      compendium: { ...linked.compendium!, snapshot: cell('Intermediate snapshot') },
    };
    const latest: Tooltip = {
      ...linked,
      hash: 7,
      compendium: { ...linked.compendium!, snapshot: cell('Latest snapshot') },
    };
    const original = useDraftStore.getState().updateDraft;
    const updateDraft = vi.fn();
    useDraftStore.setState({ updateDraft });
    try {
      const host = await mount();
      const root = roots.at(-1)!;
      expect(host.querySelector('aside')!.hasAttribute('aria-busy')).toBe(false);
      await act(async () => root.render(createElement(CompendiumPanel, { base: intermediate })));
      expect(host.querySelector('[data-match-hash="5"]')?.getAttribute('aria-hidden')).toBe('true');
      expect(host.querySelector('aside')?.getAttribute('aria-label')).toBe('Compendium for 6');
      expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
      expect(host.querySelector('aside')!.getAttribute('aria-busy')).toBe('true');
      expect(button(host, 'Relink')?.getAttribute('aria-disabled')).toBe('true');
      expect((button(host, 'Unlink (local draft)') as HTMLButtonElement).disabled).toBe(true);
      await act(async () => button(host, 'Unlink (local draft)')!.click());
      expect(updateDraft).not.toHaveBeenCalled();
      const pending = [...frames.values()][0];
      frames.clear();
      await act(async () => root.render(createElement(CompendiumPanel, { base: latest })));
      // Even a callback already dispatched by the browser must reject its
      // superseded target, without clearing the newer frame's cancellation.
      await act(async () => pending(0));
      expect(host.querySelector('[data-match-hash="5"]')?.getAttribute('aria-hidden')).toBe('true');
      expect(host.querySelector('aside')?.getAttribute('aria-label')).toBe('Compendium for 7');
      expect(host.textContent).not.toContain('Intermediate snapshot');
      expect((button(host, 'Unlink (local draft)') as HTMLButtonElement).disabled).toBe(true);
      const finalFrame = [...frames.values()][0];
      frames.clear();
      await act(async () => finalFrame(16));
      expect(host.textContent).toContain('Latest snapshot');
      expect(host.querySelector('aside')!.hasAttribute('aria-busy')).toBe(false);
      expect(button(header(host), 'Relink')?.getAttribute('aria-disabled')).toBeNull();
      expect(host.textContent).not.toContain('Intermediate snapshot');
      await act(async () => button(host, 'Unlink (local draft)')!.click());
      expect(updateDraft.mock.calls[0][0]).toBe(latest);
    } finally {
      act(() => useDraftStore.setState({ updateDraft: original }));
    }
  });

  it('keeps Unlink off while the saved copy is still loading', async () => {
    const compendium = { ...linked.compendium!, snapshot: pendingCell('0'.repeat(32)) };
    const loading = await mount({ ...linked, compendium });
    expect((button(loading, 'Unlink (local draft)') as HTMLButtonElement).disabled).toBe(true);
    const whole = await mount();
    expect((button(whole, 'Unlink (local draft)') as HTMLButtonElement).disabled).toBe(false);
  });

  it('reuses the status row for a priority match without waiting for full catalog metadata', async () => {
    const base = { hash: 6, text: {}, associated: [] } as unknown as Tooltip;
    matchState.loading = true;
    const host = await mount(base);
    const status = host.querySelector('[role="status"]')!;
    expect(status.textContent).toBe('Matching Compendium…');
    expect(vi.mocked(useDisplayMatches).mock.calls.at(-1)?.[4]).toBe(base.hash);
    paneMatch.mockReturnValue({ status: 'ok', changed: false, tab, row });
    // The pane must also tolerate a late loading subscriber: the match is authoritative.
    await act(async () => useDraftStore.setState({ drafts: { 6: { base, next: base } } }));
    expect(host.contains(status)).toBe(true);
    expect(status.textContent).toContain('Matched');
    expect(status.getAttribute('role')).toBeNull();
    expect(host.textContent).not.toContain('Matching Compendium…');
    const cell = host.querySelector('[data-multiline]');
    matchState.loading = false;
    await act(async () => useDraftStore.setState({ drafts: {} }));
    expect(host.contains(status)).toBe(true);
    expect(host.querySelector('[data-multiline]')).toBe(cell);
  });

  it.each(['linked', 'matched'] as const)(
    'leaves the settled %s skeleton, pane, and shape cache idle through text edits',
    async (kind) => {
      skeletonTiming.enabled = true;
      const frame = vi.fn();
      vi.stubGlobal('requestAnimationFrame', frame);
      vi.stubGlobal('cancelAnimationFrame', vi.fn());
      const renderPane = vi.spyOn(rightPane, 'RightPane');
      const remember = vi.spyOn(paneSkeleton, 'rememberPaneSkeleton');
      const format = vi.spyOn(dates, 'formatDate');
      const base = kind === 'linked' ? linked : { ...linked, compendium: undefined };
      if (kind === 'matched') paneMatch.mockReturnValue({ status: 'ok', changed: false, tab, row });
      const next = structuredClone(base);
      next.text = { en: { text: 'Existing draft' } } as Tooltip['text'];
      useDraftStore.setState({ drafts: { [base.hash]: { base, next } } });
      const host = await mount(base);
      const rendered = renderPane.mock.calls.length;
      const remembered = remember.mock.calls.length;
      const formatted = format.mock.calls.length;
      const original = host.innerHTML;
      frame.mockClear();
      for (let key = 0; key < 300; key++) {
        const changed = structuredClone(next);
        changed.text = { en: { text: `Existing draft ${key}` } } as Tooltip['text'];
        await act(async () =>
          useDraftStore.setState({ drafts: { [base.hash]: { base, next: changed } } }),
        );
      }
      expect(renderPane.mock.calls.length).toBe(rendered);
      expect(remember.mock.calls.length).toBe(remembered);
      expect(format.mock.calls.length).toBe(formatted);
      expect(frame).not.toHaveBeenCalled();
      expect(host.querySelector('[data-pane-skeleton]')).toBeNull();
      expect(host.querySelector('[class*="Skeleton_region"]')).toBeNull();
      expect(host.innerHTML).toBe(original);
    },
  );

  it('does not remeasure the root or resolve an unchanged source while English drafts are typed', async () => {
    useCompendiumStore.setState({ data: { fetchedAt: '2026-11-01T00:00:00Z', tabs: [tab] } });
    const resolve = vi.spyOn(core, 'resolveCompendiumLink');
    const css = vi.spyOn(globalThis, 'getComputedStyle');
    await mount();
    const resolutions = resolve.mock.calls.length;
    const rootReads = () =>
      css.mock.calls.filter(([element]) => element === document.documentElement).length;
    const measured = rootReads();
    for (const text of ['A', 'Ab', 'Abc']) {
      const next = structuredClone(linked);
      next.text = { en: { text } } as Tooltip['text'];
      await act(async () =>
        useDraftStore.setState({ drafts: { [linked.hash]: { base: linked, next } } }),
      );
    }
    expect(resolve.mock.calls).toHaveLength(resolutions);
    expect(rootReads()).toBe(measured);
  });

  it('keeps the unlinked loading body unchanged when the first text draft is created', async () => {
    const base = { hash: 6, text: {}, associated: [] } as unknown as Tooltip;
    matchState.loading = true;
    const format = vi.spyOn(dates, 'formatDate');
    const host = await mount(base);
    const formatted = format.mock.calls.length;
    const status = host.querySelector('[role="status"]');
    for (const text of ['A', 'Ab', 'Abc']) {
      const next = { ...base, text: { en: { text } } } as Tooltip;
      await act(async () => useDraftStore.setState({ drafts: { 6: { base, next } } }));
    }
    expect(format.mock.calls).toHaveLength(formatted);
    expect(host.querySelector('[role="status"]')).toBe(status);
    expect(status?.textContent).toBe('Matching Compendium…');
  });

  it('labels an unsaved match honestly, then accepts only its link into the existing draft', async () => {
    const base = { hash: 6, text: {}, associated: [] } as unknown as Tooltip;
    const next = { ...base, text: { en: { text: 'Keep my text edit' } } } as Tooltip;
    const updateDraft = vi.fn();
    const original = useDraftStore.getState().updateDraft;
    useCompendiumStore.setState({ data: { fetchedAt: '2026-11-01T00:00:00Z', tabs: [tab] } });
    useDraftStore.setState({ drafts: { 6: { base, next } }, updateDraft });
    paneMatch.mockReturnValue({ status: 'ok', changed: false, tab, row });
    try {
      const host = await mount(base);
      expect(host.querySelector('[title="Matched automatically — not saved"]')?.textContent).toBe(
        'Matched',
      );
      expect(host.textContent).toContain('No saved snapshot to compare.');
      expect(host.textContent).not.toContain('Matches the saved snapshot.');
      expect(diffViews(host)).toHaveLength(0);
      await act(async () => button(host, 'Accept match (local draft)')!.click());
      const accepted = updateDraft.mock.calls[0][1](next);
      expect(accepted.text).toEqual(next.text);
      expect(accepted.compendium.rowKey).toBe('Name');
      expect(base.compendium).toBeUndefined();
    } finally {
      act(() => useDraftStore.setState({ updateDraft: original }));
    }
  });

  it('saved and draft links hide matcher provenance and expose draft review', async () => {
    paneMatch.mockReturnValue({ status: 'ok', changed: false, tab, row });
    const host = await mount();
    expect(host.textContent).not.toContain('Accept match');
    expect(host.querySelector('[title="Matched automatically — not saved"]')).toBeNull();
    await act(async () =>
      useDraftStore.setState({ drafts: { 5: { base: linked, next: linked } } }),
    );
    expect(button(host, 'Review & save draft')).toBeTruthy();
  });
  it('has one header with the title, Relink and zoom; the body keeps the snapshot', async () => {
    const host = await mount();
    expect(header(host).querySelector('h3')?.textContent).toBe('Compendium');
    expect(button(header(host), 'Relink')).toBeTruthy();
    expect(header(host).querySelector('[aria-label="Compendium zoom"] output')?.textContent).toBe(
      '100%',
    );
    expect(host.querySelectorAll('h3')).toHaveLength(1);
    expect(host.textContent).toContain('Old text');
    expect(host.textContent).toContain('Content updated');
  });

  it('says so when no row is linked, and offers to link one from the header', async () => {
    const host = await mount({ hash: 6, text: {}, associated: [] } as unknown as Tooltip);
    expect(host.textContent).toContain('No Compendium row linked yet.');
    expect(button(header(host), 'Link a row')).toBeTruthy();
  });

  it('opens the Compendium tab picker from Link, as Relink does, with no picker in the pane', async () => {
    let at = '';
    function Where() {
      const location = useLocation();
      at = location.pathname + location.search;
      return null;
    }
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(RoutedCompendiumPanel, { base: { ...linked, compendium: undefined } }),
          createElement(Where),
        ),
      ),
    );
    await act(async () => button(host, 'Link a row')!.click());
    expect(at).toBe('/compendium?hash=5&relink=1');
    expect(host.querySelector('section[aria-label="Link a Compendium row"]')).toBeNull();
  });

  it('steps the cell scale 70 to 150, clamps at both ends, and keeps it on this device', async () => {
    const host = await mount();
    const zoomed = () => host.querySelector<HTMLElement>('[data-scale]')!;
    const smaller = button(host, 'Smaller') as HTMLButtonElement;
    const larger = button(host, 'Larger') as HTMLButtonElement;
    expect(larger.disabled).toBe(false);
    for (const expected of [90, 80, 70]) {
      await act(async () => smaller.click());
      expect(header(host).querySelector('output')?.textContent).toBe(`${expected}%`);
      expect(zoomed().dataset.scale).toBe(String(expected));
      expect(zoomed().style.zoom).toBeFalsy();
      const cells = zoomed().querySelectorAll<HTMLElement>('[data-cell-scale]');
      expect(cells.length).toBeGreaterThan(0);
      for (const cell of cells) {
        expect(cell.style.zoom).toBeFalsy();
        expect(cell.style.getPropertyValue('--cell-scale')).toBe(String(expected / 100));
        expect(cell.querySelector('[data-surface]')).not.toBeNull();
      }
      for (const control of host.querySelectorAll('[aria-label="Compendium tools"] button'))
        expect(control.closest('[data-cell-scale]')).toBeNull();
    }
    expect(smaller.disabled).toBe(true);
    expect(useSettingsStore.getState().device.compendiumScale).toBe(70);
    expect(useSettingsStore.getState().pending).toEqual([]);
    await act(async () => larger.click());
    expect(useSettingsStore.getState().device.compendiumScale).toBe(80);
    for (const expected of [90, 100, 110, 120, 130, 140, 150]) {
      await act(async () => larger.click());
      expect(header(host).querySelector('output')?.textContent).toBe(`${expected}%`);
      expect(zoomed().style.zoom).toBeFalsy();
    }
    expect(larger.disabled).toBe(true);
  });

  it('resetting pane widths puts the zoom back to 100 %', async () => {
    useSettingsStore.getState().updateDevice({ compendiumScale: 70 });
    const host = await mount();
    expect(header(host).querySelector('output')?.textContent).toBe('70%');
    await act(async () => void useSettingsStore.getState().resetPaneWidths());
    expect(header(host).querySelector('output')?.textContent).toBe('100%');
  });

  it('opens a slider at the current scale and offers keyboard and pointer reset', async () => {
    useSettingsStore.getState().updateDevice({ compendiumScale: 130 });
    const host = await mount();
    const zoom = button(host, '130%')!;
    await act(async () => zoom.click());
    const slider = document.body.querySelector<HTMLInputElement>('input[type="range"]')!;
    expect(slider.getAttribute('aria-valuetext')).toBe('130%');
    await act(async () => button(document.body, 'Reset to 100%')!.click());
    expect(useSettingsStore.getState().device.compendiumScale).toBe(100);
    expect(document.activeElement).toBe(zoom);
    await act(async () => button(host, 'Larger')!.click());
    await act(async () =>
      zoom.querySelector('output')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })),
    );
    expect(useSettingsStore.getState().device.compendiumScale).toBe(100);
  });

  it('hides the pick button without edit rights and still shows the zoom', async () => {
    useAuthStore.setState({ user: null });
    const host = await mount();
    expect(button(header(host), 'Relink')).toBeUndefined();
    expect(button(host, 'Smaller')).toBeTruthy();
  });

  it('puts the diff view in the header when roomy and above the diff when narrow', async () => {
    useCompendiumStore.setState({
      data: { fetchedAt: '2026-11-01T00:00:00Z', tabs: [tab] },
    } as never);
    width = 520;
    let host = await mount();
    expect(diffViews(header(host))).toHaveLength(1);
    expect(diffViews(host)).toHaveLength(1);
    document.body.replaceChildren();
    width = 320;
    host = await mount();
    expect(diffViews(header(host))).toHaveLength(0);
    expect(diffViews(host)).toHaveLength(1);
    // Choosing Before / After still switches the diff, wherever the switch sits.
    await act(async () => button(host, 'Before / After')!.click());
    expect(host.textContent).toContain('Snapshot');
    expect(host.textContent).toContain('Current');
    expect(useSettingsStore.getState().device.remembered.compendiumDiff).toBe('before-after');
  });

  describe('sheet colours', () => {
    const surfaces = (host: ParentNode) => [
      ...host.querySelectorAll<HTMLElement>('[data-surface]'),
    ];
    const withCell = (cellOverride: Partial<CompendiumCell>) =>
      useCompendiumStore.setState({
        data: {
          fetchedAt: '2026-11-01T00:00:00Z',
          tabs: [{ ...tab, rows: [{ ...row, cell: { ...row.cell, ...cellOverride } }] }],
        },
      } as never);

    it("shows the cell on the sheet's own background by default, with a header toggle", async () => {
      withCell({ background: '#2e3c4e' });
      const host = await mount();
      const toggle = button(header(host), 'Sheet colours')!;
      expect(toggle.getAttribute('aria-pressed')).toBe('true');
      const [cell] = surfaces(host);
      expect(cell.dataset.surface).toBe('sheet');
      expect(cell.style.background).toBe('rgb(46, 60, 78)');
    });

    it('switches to the editor surface, remembers it on this device, and switches back', async () => {
      withCell({ background: '#2e3c4e' });
      const host = await mount();
      await act(async () => button(header(host), 'Sheet colours')!.click());
      const [cell] = surfaces(host);
      expect(cell.dataset.surface).toBe('editor');
      expect(cell.style.background).toBe('');
      expect(button(header(host), 'Sheet colours')!.getAttribute('aria-pressed')).toBe('false');
      expect(useSettingsStore.getState().device.remembered.compendiumSurface).toBe('editor');
      expect(useSettingsStore.getState().pending).toEqual([]);
      await act(async () => button(header(host), 'Sheet colours')!.click());
      expect(surfaces(host)[0].dataset.surface).toBe('sheet');
    });

    it('uses the editor surface for a cell the sheet gave no background', async () => {
      withCell({});
      const host = await mount();
      expect(surfaces(host).every((cell) => cell.dataset.surface === 'editor')).toBe(true);
    });

    it('keeps the sheet text colours exactly on a sheet background, and makes them AA on the editor surface', async () => {
      withCell({
        background: '#efeded',
        runs: [{ text: 'New text', color: '#783f04' }],
      });
      const host = await mount();
      const colour = () =>
        surfaces(host)[0].querySelector<HTMLElement>('span[style*="color"]')!.style.color;
      expect(colour()).toBe('rgb(120, 63, 4)');
      // On the editor surface that dark brown would be unreadable, so it is lifted to AA.
      await act(async () => button(header(host), 'Sheet colours')!.click());
      expect(colour()).not.toBe('rgb(120, 63, 4)');
      expect(colour()).not.toBe('');
    });
  });
});
import linksFixture from './fixtures/compendium-links.json';
import { reviewedOwnerDecision } from './ownerReviewed';
import { guidedFixture } from '../../../test/guided-fixture';
import type { EditorData } from '../../stores/data';

it.each([4019266109, 2613226185, 1888882410, 3684445958])(
  'compares approval evidence for unsaved owner-approved Collective %s without writing a snapshot',
  async (hash) => {
    const f = guidedFixture();
    f.editor.items = linksFixture.items as EditorData['items'];
    f.editor.bundle.tooltips = {};
    const source = core.compendiumDataSchema.parse(linksFixture.source);
    const item = f.editor.items[hash];
    const base: Tooltip = { hash, text: {}, associated: [] };
    const decision = reviewedOwnerDecision(
      {
        ...f.categories[0].entries[0],
        hash,
        name: item.name,
        category: item.categoryId,
        base,
        next: base,
      },
      undefined,
      source,
    )!;
    const resolved = core.resolveCompendiumLink(decision.link!, source);
    if (!('row' in resolved)) throw new Error('Missing approved source');
    expect(resolved.row.name).toBe(item.name);
    expect(resolved.row.anchor?.row).toBe(item.name === 'Collective Demolition' ? 52 : 53);
    useDataStore.setState({ data: f.editor });
    useCompendiumStore.setState({ data: source });
    paneMatch.mockReturnValue(resolved);
    const before = JSON.stringify([f.editor, source]);
    const host = await mount(base);
    expect(host.textContent).toContain('Compendium sheet changed since approval.');
    expect(host.textContent).not.toContain('No saved snapshot to compare.');
    expect(host.textContent).toContain(`Weapon Perks / ${item.name}`);
    expect(diffViews(host)).toHaveLength(1);
    expect(base.compendium).toBeUndefined();
    expect(JSON.stringify([f.editor, source])).toBe(before);
  },
);
