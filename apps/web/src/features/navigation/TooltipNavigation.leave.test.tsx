// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import type { TooltipTarget } from '../editor/referenceActions';
import { TooltipPage } from '../tooltip/TooltipPage';
import { Layout } from './Layout';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { setUnsavedWork } from '../../stores/leaveGuard';
import { useSettingsStore } from '../../stores/settings';
import { useSavedWorklists } from '../queue/worklists';

vi.mock('../../services/save/SavePanel', () => ({
  SavePanel: () => null,
  SaveController: () => null,
}));
vi.mock('../auth/AuthStatus', () => ({
  useAuthSession: () => undefined,
  IdentityStatus: () => null,
  identitySummary: () => ({ label: 'Account', detail: 'Account', tone: 'out' }),
}));
vi.mock('../compendium/CompendiumBadge', () => ({
  CompendiumBadge: () => null,
  CompendiumWarmup: () => null,
  useCompendiumCount: () => ({ state: 'ready', count: 0 }),
}));
const editor = vi.hoisted(() => ({ open: (() => {}) as (target: TooltipTarget) => void }));
vi.mock('../editor', () => ({
  ClarityEditor: (props: { onOpenTooltip(target: TooltipTarget): void }) => {
    editor.open = props.onOpenTooltip;
    return null;
  },
}));
const worklist = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('../queue/worklists', async (original) => ({
  ...(await original<typeof import('../queue/worklists')>()),
  loadWorklist: worklist.load,
}));
vi.mock('../preview', () => ({ PreviewColumn: () => null, TooltipPreview: () => null }));
vi.mock('../compendium/CompendiumPanel', () => ({ CompendiumPanel: () => null }));
vi.mock('../history/HistoryPanel', () => ({ HistoryPanel: () => null }));
vi.mock('../associations/AssociationsPanel', () => ({ AssociationsPanel: () => null }));
vi.mock('../tooltip/VariantWorkspace', () => ({
  VariantWorkspace: ({ editor }: { editor: ReactNode }) => editor,
}));

function tooltip(hash: number): Tooltip {
  return {
    hash,
    text: {
      en: { text: `English ${hash}`, updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'fixture' },
    },
    associated: [],
  };
}
const item = (hash: number) => ({
  hash,
  name: `Sample ${hash}`,
  icon: '',
  categoryId: 'samples',
  inGameDescription: '',
});
const data = {
  categories: [{ id: 'samples', label: 'Samples', group: 'Test', order: 1 }],
  items: { 100: item(100), 101: item(101), 102: item(102) },
  aliases: {},
  bundle: {
    sourceCommit: 'fixture',
    generatedAt: '2026-11-01T00:00:00Z',
    tooltips: {
      1: tooltip(1),
      2: tooltip(2),
      3: tooltip(3),
      100: tooltip(100),
      101: tooltip(101),
      102: tooltip(102),
    },
    permissions: { users: {} },
    pushed: {},
  },
} as unknown as EditorData;

const originalData = useDataStore.getState();
const originalDrafts = useDraftStore.getState();
const originalAuth = useAuthStore.getState();
let host: HTMLDivElement;
let root: Root | undefined;
let router: ReturnType<typeof createMemoryRouter>;

const route = () => router.state.location.pathname;
const dialog = () => host.querySelector('dialog[open]');
const tooltipField = () => host.querySelector<HTMLInputElement>('input[role="combobox"]')!;

async function mount(path = '/t/100') {
  router = createMemoryRouter(
    [{ element: <Layout />, children: [{ path: '/t/:hash', element: <TooltipPage /> }] }],
    { initialEntries: [path] },
  );
  root = createRoot(host);
  await act(async () => {
    root!.render(<RouterProvider router={router} />);
  });
}
async function shiftWheel(deltaY = 100) {
  const event = new WheelEvent('wheel', {
    bubbles: true,
    cancelable: true,
    shiftKey: true,
    deltaY,
  });
  await act(async () => host.dispatchEvent(event));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
  return event;
}
async function press(name: string) {
  await act(async () => {
    tooltipField().dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
    );
  });
}
async function click(element: Element | null | undefined) {
  await act(async () => (element as HTMLElement).click());
}
/** An edit made while the preview is collapsed, so never shown there. */
const edited = (hash: number) => ({
  [hash]: {
    base: tooltip(hash),
    next: {
      ...tooltip(hash),
      text: { en: { text: 'Changed', updatedAt: '2026-11-02T00:00:00Z', updatedBy: 'fixture' } },
    },
  },
});

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  });
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  useDataStore.setState({ data, status: 'ready', error: null, load: async () => {} });
  useDraftStore.setState({
    drafts: edited(100),
    hydrated: true,
    owner: null,
    pending: 0,
    error: null,
    hydrate: async () => {},
    activate: async () => {},
  });
  useAuthStore.setState({ user: null, loading: false });
  // The preview column is collapsed, so the preview has not shown the edit.
  useSettingsStore.getState().setPane('editor:left', { width: 336, collapsed: true });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = undefined;
  }
  useSettingsStore.getState().setPane('editor:left', null);
  host.remove();
  delete (window as { matchMedia?: unknown }).matchMedia;
  useDataStore.setState(originalData);
  useDraftStore.setState(originalDrafts);
  useAuthStore.setState(originalAuth);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('leaving an edited tooltip whose preview was never shown', () => {
  it('Shift+wheel steps on, and Back returns to it', async () => {
    await mount();
    const event = await shiftWheel();
    expect(event.defaultPrevented).toBe(true);
    expect(route()).toBe('/t/101');
    expect(tooltipField().value).toBe('Sample 101');
    // One idle second later the gesture is one history entry, whatever was edited meanwhile.
    await act(async () => useDraftStore.setState({ drafts: { ...edited(100), ...edited(101) } }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1150);
    });
    expect(route()).toBe('/t/101');
    await act(async () => router.navigate(-1));
    expect(route()).toBe('/t/100');
    expect(dialog()).toBeNull();
  });

  it('the arrow keys step on', async () => {
    await mount();
    await press('ArrowDown');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(route()).toBe('/t/101');
    expect(dialog()).toBeNull();
  });

  it('the finder opens another tooltip', async () => {
    await mount();
    await click(tooltipField());
    const option = [...host.ownerDocument.querySelectorAll('[role="option"]')].find((element) =>
      element.textContent?.includes('Sample 102'),
    );
    await click(option);
    expect(route()).toBe('/t/102');
    expect(dialog()).toBeNull();
  });
});

describe('opening a definition within a second of a step', () => {
  it('stays on it, and Back returns to the entry stepped to, then to the one before', async () => {
    await mount();
    await press('ArrowDown');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(route()).toBe('/t/101');
    await act(async () => editor.open({ type: 'tooltip', hash: 102, lang: 'en', line: 1 }));
    expect(route()).toBe('/t/102');
    // The step's own history timer (one second) must not bring its entry back.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(route()).toBe('/t/102');
    await act(async () => router.navigate(-1));
    expect(route()).toBe('/t/101');
    await act(async () => router.navigate(-1));
    expect(route()).toBe('/t/100');
  });
});

describe('the history within a second of a step', () => {
  const wait = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  // The browser reports its own Back, which the memory router does not.
  const back = () =>
    act(async () => {
      await router.navigate(-1);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

  it('Back returns to the entry stepped from, once', async () => {
    await mount('/t/100');
    await act(async () => router.navigate('/t/101'));
    await shiftWheel();
    expect(route()).toBe('/t/102');
    await back();
    expect(route()).toBe('/t/101');
    await wait(1200);
    expect(route()).toBe('/t/101');
    await back();
    expect(route()).toBe('/t/100');
  });

  it('an entry opened before the step has shown comes after both', async () => {
    await mount();
    await press('ArrowDown');
    expect(route()).toBe('/t/100');
    await act(async () => editor.open({ type: 'tooltip', hash: 102, lang: 'en', line: 1 }));
    await wait(1200);
    expect(route()).toBe('/t/102');
    await back();
    expect(route()).toBe('/t/101');
    await back();
    expect(route()).toBe('/t/100');
  });

  it('is as after the second when the leave guard refuses meanwhile', async () => {
    await mount();
    await shiftWheel();
    expect(route()).toBe('/t/101');
    await act(async () => setUnsavedWork({ what: 'a change', keeps: (to) => to === '/t/101' }));
    await wait(1200);
    expect(dialog()).toBeNull();
    await act(async () => setUnsavedWork(null));
    await back();
    expect(route()).toBe('/t/100');
  });

  it('a saved worklist that is still loading when the second ends opens', async () => {
    const list = { id: 'w', name: 'Mine', items: [{ hash: 102, name: '' }] };
    let loaded!: (value: typeof list) => void;
    worklist.load.mockReturnValue(new Promise<typeof list>((resolve) => (loaded = resolve)));
    await mount();
    await act(async () =>
      useSavedWorklists.setState({
        lists: [{ ...list, items: [] }],
        index: { w: { id: 'w', name: 'Mine', count: 1, revision: 'r', updatedAt: 1 } },
      }),
    );
    await shiftWheel();
    const button = (text: string) =>
      [...document.querySelectorAll('button')].find((item) => item.textContent === text);
    await click(button('Worklists'));
    await click(button('Open'));
    await wait(1200);
    expect(route()).toBe('/t/101');
    await act(async () => loaded(list));
    expect(route()).toBe('/t/102');
  });

  it('a step back to where the gesture began leaves no entry', async () => {
    await mount('/t/102');
    await act(async () => router.navigate('/t/100'));
    await shiftWheel();
    await shiftWheel(-100);
    await wait(1200);
    expect(route()).toBe('/t/100');
    await back();
    expect(route()).toBe('/t/102');
  });

  it('an entry opened from a dialog after such a gesture stays open', async () => {
    await mount('/t/100');
    await shiftWheel();
    await shiftWheel(-100);
    await click(
      [...document.querySelectorAll('button')].find((b) => b.textContent === 'Worklists'),
    );
    await wait(1200);
    await act(async () => router.navigate('/t/102'));
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await wait(2200);
    expect(document.querySelector('[role="dialog"][aria-label="Worklists"]')).toBeNull();
    expect(route()).toBe('/t/102');
  });

  it('a step back to where the gesture began closes nothing opened meanwhile', async () => {
    await mount('/t/102');
    await act(async () => router.navigate('/t/100'));
    await shiftWheel();
    await shiftWheel(-100);
    const key = router.state.location.key;
    await click(
      [...document.querySelectorAll('button')].find((b) => b.textContent === 'Worklists'),
    );
    await wait(1200);
    // A popover closes when the page goes back, so the page must not.
    expect(document.querySelector('[role="dialog"][aria-label="Worklists"]')).not.toBeNull();
    expect(router.state.location.key).toBe(key);
    // Once it is closed, the second entry goes, so one Back leaves.
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await wait(1200);
    expect(document.querySelector('[role="dialog"][aria-label="Worklists"]')).toBeNull();
    expect(router.state.location.key).not.toBe(key);
    expect(route()).toBe('/t/100');
    await back();
    expect(route()).toBe('/t/102');
  });
});

describe('a step stopped by undecided AI changes', () => {
  const undecided = () =>
    setUnsavedWork({
      what: '1 undecided AI change',
      keeps: (to) => to === '/t/100',
      refusal: { title: 'Decide the AI changes first', body: 'Keep or reject it.' },
    });
  const stay = () =>
    click([...dialog()!.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Stay')));
  const wait = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  afterEach(() => setUnsavedWork(null));

  it.each([false, true])('is not tried again later (edited after Stay: %s)', async (edits) => {
    await mount();
    await act(async () => undecided());
    await shiftWheel();
    expect(dialog()?.textContent).toContain('Decide the AI changes first');
    await stay();
    expect(tooltipField().value).toBe('Sample 100');
    if (edits) await act(async () => useDraftStore.setState({ drafts: edited(100) }));
    await wait(1200);
    expect(dialog()).toBeNull();
    expect(route()).toBe('/t/100');
  });

  it('does not move by itself once the changes are decided, and the next step works', async () => {
    await mount();
    await act(async () => undecided());
    await shiftWheel();
    await stay();
    await act(async () => setUnsavedWork(null));
    await wait(1200);
    expect(route()).toBe('/t/100');
    await shiftWheel();
    await wait(1200);
    expect(route()).toBe('/t/101');
    await act(async () => router.navigate(-1));
    expect(route()).toBe('/t/100');
  });
});
