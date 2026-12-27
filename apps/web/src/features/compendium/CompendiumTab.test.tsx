// @vitest-environment jsdom
import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guidedFixture } from '../../../test/guided-fixture';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { useSaveState } from '../../services/save/state';
import { useCompendiumStore } from './store';
import { useCompendiumQueueStore } from './queueStore';
import { useAdvanceSetting } from './advanceSetting';
import { emptyProgress, reviewStorageKey } from './reviewProgress';
import { useSharedSaves } from './sharedDecisions';
import { useMarksStore } from '../marks/store';
import { apiUrl, type User } from '../../services/api';
import { bundleUrl } from '../../services/bundle';
import { compendiumDataUrl } from '../../services/compendium';
import { CompendiumQueue } from './CompendiumQueue';
import { CompendiumTab } from './CompendiumTab';

const captured = vi.hoisted(() => ({ proposals: new Map(), detailRenders: 0, pickerRenders: 0 }));
vi.mock('./useProposals', () => ({
  useProposals: () => ({ proposals: captured.proposals, loading: false, error: null }),
}));
vi.mock('./CompendiumDetail', async (importOriginal) => {
  const original = await importOriginal<typeof import('./CompendiumDetail')>();
  return {
    ...original,
    CompendiumDetail: (props: Parameters<typeof original.CompendiumDetail>[0]) => {
      captured.detailRenders++;
      return original.CompendiumDetail(props);
    },
  };
});
vi.mock('./LinkPicker', async (importOriginal) => {
  const original = await importOriginal<typeof import('./LinkPicker')>();
  return {
    ...original,
    LinkPicker: (props: Parameters<typeof original.LinkPicker>[0]) => {
      captured.pickerRenders++;
      return original.LinkPicker(props);
    },
  };
});
vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  apiUrl: 'https://api.invalid',
}));

let host: HTMLDivElement;
let root: Root;
let fixture: ReturnType<typeof guidedFixture>;

function Location() {
  const location = useLocation();
  return createElement('output', { 'data-route': '' }, location.pathname + location.search);
}
const route = () =>
  new URL(host.querySelector('[data-route]')!.textContent!, 'https://synthetic.invalid');
const title = () =>
  host.querySelector('[aria-label="Entry to review"] [role="heading"]')?.textContent ?? '';
const bar = () => host.querySelector('[aria-label="Review actions"]')!;
const press = async (key: string, init: KeyboardEventInit = {}) =>
  act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
  });
const barButton = (text: string) =>
  [...bar().querySelectorAll('button')].find((button) => button.textContent?.startsWith(text))!;
const draftLink = (hash: number) => useDraftStore.getState().drafts[hash]?.next.compendium;

async function mount(path = '/compendium', withQueue = false) {
  await act(async () =>
    root.render(
      createElement(
        MemoryRouter,
        { key: path, initialEntries: [path] },
        createElement(
          Fragment,
          null,
          createElement(Location),
          withQueue && createElement(CompendiumQueue),
          createElement(CompendiumTab),
        ),
      ),
    ),
  );
}
const typeSearch = async (value: string) => {
  const input = host.querySelector<HTMLInputElement>('[data-compendium-search]')!;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return input;
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const cache = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => cache.get(key) ?? null,
    setItem: (key: string, value: string) => cache.set(key, value),
    removeItem: (key: string) => cache.delete(key),
    clear: () => cache.clear(),
    key: (index: number) => [...cache.keys()][index] ?? null,
    get length() {
      return cache.size;
    },
  });
  fixture = guidedFixture();
  captured.proposals = fixture.proposals;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Promise.reject(new Error('Blocked network'))),
  );
  useDataStore.setState({
    data: fixture.editor,
    status: 'ready',
    error: null,
    load: async () => {},
  });
  useDraftStore.setState({
    drafts: {},
    hydrated: true,
    pending: 0,
    error: null,
    hydrate: async () => {},
    activate: async () => {},
  });
  useAuthStore.setState({ user: { id: 1, login: 'ed', role: 'editor' }, loading: false });
  useSaveState.setState({ locked: false, review: null });
  useCompendiumStore.setState({
    data: fixture.source,
    loading: false,
    error: null,
    load: async () => {},
  });
  useAdvanceSetting.setState({ ms: 0 });
  // Saving stays in flight: what is shown is the decision as made.
  useMarksStore.setState({
    marks: { types: [], entries: {} },
    ready: true,
    error: null,
    writable: true,
    save: () => new Promise(() => {}),
  });
  useSharedSaves.setState({ pending: new Map(), error: null });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  await useDraftStore.getState().flush();
  host.remove();
  useCompendiumQueueStore.setState({ rows: null, selected: undefined, toggled: new Set() });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Another account in this tab, with its marks loaded. */
function signIn(user: User) {
  useAuthStore.setState({ user });
  useMarksStore.setState({ ready: true, writable: true });
}

it('waits for the shared decisions, or for the news that they cannot be read', async () => {
  useMarksStore.setState({ ready: false });
  await mount('/compendium', true);
  // No count and no row: an entry somebody decided would otherwise show as open work.
  expect(useCompendiumQueueStore.getState().rows).toBeNull();
  await act(async () => useMarksStore.setState({ error: 'Marks unavailable; read-only.' }));
  expect(host.querySelector('header p')!.textContent).toContain('6 to review');
  // Entries that were decided are open again here: the page says why, and can ask again.
  const alert = () =>
    [...host.querySelectorAll('[role="alert"]')].find((item) =>
      item.textContent!.includes('Entries already decided may show as open.'),
    );
  expect(alert()).toBeDefined();
  const reload = vi.spyOn(useMarksStore.getState(), 'reload').mockResolvedValue();
  await act(async () => alert()!.querySelector('button')!.click());
  expect(reload).toHaveBeenCalledOnce();
  await act(async () =>
    useMarksStore.getState().accept({
      types: [],
      entries: {},
      compendium: { 100: { kind: 'not-needed' } },
    }),
  );
  expect(host.querySelector('header p')!.textContent).toContain('5 to review');
  expect(alert()).toBeUndefined();
  // Signed-out visitors are not told who decided, or when.
  await mount('/compendium?hash=100');
  const detail = host.querySelector('[aria-label="Entry to review"]')!;
  expect(detail.textContent).toContain('Not needed: this entry needs no tooltip text');
  expect(detail.textContent).not.toContain('GitHub user');
});

describe('keyboard review flow', () => {
  it('reuses the queue model while stepping among rows already in the list', async () => {
    await mount('/compendium', true);
    const model = useCompendiumQueueStore.getState().model;
    await press('ArrowDown');
    expect(title()).toContain('Sample 101');
    expect(useCompendiumQueueStore.getState().selected).toBe(101);
    expect(useCompendiumQueueStore.getState().model).toBe(model);
    await press('ArrowDown');
    expect(title()).toContain('Sample 102');
    expect(useCompendiumQueueStore.getState().selected).toBe(102);
    expect(useCompendiumQueueStore.getState().model).toBe(model);
  });

  it('drafts the first proposal with one Enter, then moves to the next open entry', async () => {
    await mount();
    expect(title()).toContain('Sample 100');
    expect(barButton('Confirm').hasAttribute('disabled')).toBe(false);
    await press('Enter');
    expect(draftLink(100)?.rowKey).toBe('Sample 100');
    expect(route().searchParams.get('hash')).toBe('101');
    expect(title()).toContain('Sample 101');
    // The drafted entry leaves the open count and stays reachable as decided.
    expect(host.querySelector('header p')?.textContent).toContain('5 to review');
    expect(bar().textContent).not.toContain('Cannot');
  });

  it('A confirms too, and Undo restores the link, the count, and the selection', async () => {
    await mount();
    await press('a');
    expect(draftLink(100)).toBeTruthy();
    await press('u');
    expect(draftLink(100)).toBeUndefined();
    expect(route().searchParams.get('hash')).toBe('100');
    expect(host.querySelector('header p')?.textContent).toContain('6 to review');
  });

  it('S skips locally; N and M decide for everyone and do nothing for an editor', async () => {
    await mount();
    await press('s');
    expect(title()).toContain('Sample 101');
    await press('n');
    await press('m');
    expect(title()).toContain('Sample 101');
    expect(useSharedSaves.getState().pending.size).toBe(0);
    for (const label of ['Not needed', 'No match']) {
      expect(barButton(label).disabled).toBe(true);
      expect(barButton(label).title).toContain('Only maintainers');
    }
    expect(Object.keys(useDraftStore.getState().drafts)).toHaveLength(0);
    const stored = JSON.parse(
      [...Array(localStorage.length).keys()]
        .map((i) => localStorage.getItem(localStorage.key(i)!)!)
        .find((value) => value.includes('"decisions"'))!,
    );
    expect(
      Object.values(stored.decisions as Record<string, { kind: string }>).map((d) => d.kind),
    ).toEqual(['skipped']);
    expect(host.querySelector('header p')?.textContent).toContain('5 to review');
  });

  it('shows a maintainer why both are unavailable while the server has them off', async () => {
    signIn({ id: 1, login: 'm', role: 'maintainer' });
    await mount();
    await press('n');
    await press('m');
    expect(useSharedSaves.getState().pending.size).toBe(0);
    for (const label of ['Not needed', 'No match']) expect(barButton(label).disabled).toBe(true);
    expect(bar().textContent).toContain('Not needed and No match yet are turned off for now.');
  });

  it('a maintainer marks, undoes, and unmarks for everyone', async () => {
    signIn({ id: 1, login: 'm', role: 'maintainer', compendiumDecisions: true });
    await mount('/compendium', true);
    await press('n');
    await press('m');
    expect(title()).toContain('Sample 102');
    expect([...useSharedSaves.getState().pending]).toEqual([
      [100, 'not-needed'],
      [101, 'no-match'],
    ]);
    const counts = () => host.querySelector('header p')!.textContent!;
    expect(counts()).toContain('4 to review');
    expect(counts()).toContain('1 not needed');
    expect(counts()).toContain('1 no match yet');
    await press('u');
    expect(useSharedSaves.getState().pending.get(101)).toBe(null);
    expect(title()).toContain('Sample 101');
    expect(counts()).toContain('5 to review');
    await press('m');
    const header = [...host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find(
      (button) => button.textContent?.includes('No match yet'),
    )!;
    expect(header.getAttribute('aria-expanded')).toBe('false');
    await act(async () => header.click());
    const unmark = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Unmark')!;
    await act(async () => unmark.click());
    expect(useSharedSaves.getState().pending.get(101)).toBe(null);
    expect(counts()).toContain('5 to review');
  });

  it('shows others what a maintainer decided, with the reason they cannot change it', async () => {
    const at = '2026-11-23T10:00:00Z';
    useMarksStore.setState({
      marks: {
        types: [],
        entries: {},
        compendium: {
          100: { kind: 'no-match', by: 7, at },
          101: { kind: 'not-needed', by: 7, at },
        },
      } as never,
    });
    for (const hash of [100, 101]) {
      await mount(`/compendium?hash=${hash}`);
      const detail = host.querySelector('[aria-label="Entry to review"]')!;
      expect(detail.textContent).toContain('GitHub user 7');
      expect(detail.textContent).toContain('Only maintainers can change it.');
      expect(detail.textContent).not.toMatch(/Unmark|Re-include/);
      expect(host.querySelector('header p')?.textContent).toContain('4 to review');
    }
  });

  it('offers earlier Not needed choices for everyone, and writes only on the click', async () => {
    signIn({ id: 1, login: 'm', role: 'maintainer', compendiumDecisions: true });
    const progress = emptyProgress();
    progress.decisions[102] = { kind: 'no-equivalent', fingerprint: '12:34' };
    localStorage.setItem(
      reviewStorageKey(`${bundleUrl}|${compendiumDataUrl}|${apiUrl ?? 'read-only'}`, 1),
      JSON.stringify(progress),
    );
    await mount();
    const section = host.querySelector('[aria-label="Earlier Not needed choices"]')!;
    expect(section.textContent).toContain('Sample 102');
    expect(useSharedSaves.getState().pending.size).toBe(0);
    await act(async () => section.querySelector('button')!.click());
    expect([...useSharedSaves.getState().pending]).toEqual([[102, 'not-needed']]);
    expect(host.querySelector('[aria-label="Earlier Not needed choices"]')).toBeNull();
  });

  it('arrows, J/K, Home, and End move the selection by replacing history', async () => {
    await mount();
    await press('ArrowDown');
    expect(title()).toContain('Sample 101');
    await press('j');
    expect(title()).toContain('Sample 102');
    await press('End');
    expect(title()).toContain('Sample 105');
    await press('k');
    expect(title()).toContain('Sample 104');
    await press('Home');
    expect(title()).toContain('Sample 100');
    expect(route().searchParams.get('hash')).toBe('100');
  });

  it('ignores shortcuts while typing and with modifier keys', async () => {
    await mount();
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));
    });
    await press('s', { ctrlKey: true });
    expect(title()).toContain('Sample 100');
    input.remove();
  });
});

describe('auto-advance pause', () => {
  it('waits, ignores decision keys during the pause, and moves on by itself', async () => {
    vi.useFakeTimers();
    useAdvanceSetting.setState({ ms: 600 });
    await mount();
    await press('Enter');
    expect(draftLink(100)).toBeTruthy();
    expect(title()).toContain('Sample 100');
    expect(bar().textContent).toContain('Next: Sample 101');
    // Decision keys never act on an entry the user has not seen.
    await press('s');
    await press('a');
    await press('n');
    expect(Object.keys(useDraftStore.getState().drafts)).toEqual(['100']);
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    expect(title()).toContain('Sample 101');
    expect(bar().textContent).not.toContain('Next:');
  });

  it('Esc stays on the decided entry and cancels the move', async () => {
    vi.useFakeTimers();
    useAdvanceSetting.setState({ ms: 600 });
    await mount();
    await press('Enter');
    await press('Escape');
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(title()).toContain('Sample 100');
    expect(bar().textContent).not.toContain('Next:');
    // The URL holds the entry the user chose to stay on.
    expect(route().searchParams.get('hash')).toBe('100');
  });

  it('Enter or Down advances immediately, once', async () => {
    vi.useFakeTimers();
    useAdvanceSetting.setState({ ms: 600 });
    await mount();
    await press('Enter');
    await press('Enter');
    expect(title()).toContain('Sample 101');
    expect(Object.keys(useDraftStore.getState().drafts)).toEqual(['100']);
    await press('Enter');
    await press('ArrowDown');
    expect(title()).toContain('Sample 102');
    expect(Object.keys(useDraftStore.getState().drafts)).toEqual(['100', '101']);
  });

  it('a click on another entry cancels a pending move', async () => {
    vi.useFakeTimers();
    useAdvanceSetting.setState({ ms: 600 });
    await mount();
    await press('Enter');
    await press('End');
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(title()).toContain('Sample 105');
  });

  it('a search typed during the pause keeps the search and the decided entry', async () => {
    vi.useFakeTimers();
    useAdvanceSetting.setState({ ms: 300 });
    await mount('/compendium', true);
    await press('Enter');
    expect(bar().textContent).toContain('Next: Sample 101');
    // Typed late in the pause: its URL commit (150 ms) lands after the move would have.
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    const input = await typeSearch('Sample');
    expect(bar().textContent).not.toContain('Next:');
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(route().searchParams.get('q')).toBe('Sample');
    expect(input.value).toBe('Sample');
    expect(title()).toContain('Sample 100');
    expect(route().searchParams.get('hash')).toBe('100');
  });

  it('a row tapped in the queue during the pause wins over the move', async () => {
    vi.useFakeTimers();
    useAdvanceSetting.setState({ ms: 600 });
    // A list viewport tall enough to render every queue row.
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
    await mount('/compendium', true);
    // Past the queue skeleton's minimum time.
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    await press('Enter');
    const rows = [...host.querySelectorAll<HTMLElement>('[role="treeitem"][aria-level="2"]')];
    const other = rows.find((row) => !/^cq-row-10[01]$/.test(row.id))!;
    const hash = other.id.replace('cq-row-', '');
    await act(async () => {
      other.click();
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(title()).toContain(`Sample ${hash}`);
    expect(route().searchParams.get('hash')).toBe(hash);
    expect(bar().textContent).not.toContain('Next:');
  });
});

describe('linked sources view', () => {
  it('keeps the queue listed, takes no review keys, and returns without a rebuild', async () => {
    vi.useFakeTimers();
    await mount('/compendium?tab=linked&hash=101', true);
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(host.querySelector('[aria-label="Source changes"]')).toBeTruthy();
    expect(host.textContent).not.toContain('Loading the review queue');
    await press('Enter');
    await press('ArrowDown');
    expect(Object.keys(useDraftStore.getState().drafts)).toHaveLength(0);
    expect(route().searchParams.get('tab')).toBe('linked');
    const back = [...host.querySelectorAll('button')].find((button) =>
      button.textContent?.startsWith('To review'),
    )!;
    expect(back.textContent).toBe('To review 6');
    await act(async () => {
      back.click();
    });
    expect(route().searchParams.has('tab')).toBe(false);
    expect(host.querySelector('[aria-selected="true"]')?.id).toBe('cq-row-101');
    expect(title()).toContain('Sample 101');
    expect(host.textContent).not.toContain('Loading the review queue');
  });
});

describe('a file of the site that did not load', () => {
  const failed = 'Cannot load Compendium: Importing a module script failed.';

  it('is said in the queue and on the page, not left loading, and goes with the error', async () => {
    useCompendiumStore.setState({ data: null, error: failed });
    await mount('/compendium', true);
    expect(host.textContent).toContain('The review queue could not be loaded.');
    expect(host.textContent).toContain('This page could not be loaded.');
    expect(host.textContent).not.toContain('Loading the review queue');
    await act(async () => useCompendiumStore.setState({ error: null }));
    expect(host.textContent).not.toContain('could not be loaded');
  });

  it('leaves no loading line when the file of the matching is the one that is missing', async () => {
    const { copies } = useDataStore.getState();
    useDataStore.setState({ copies: 'ready' });
    vi.stubGlobal('Worker', class {});
    vi.mocked(fetch).mockRejectedValue(new Error('Importing a module script failed.'));
    try {
      await mount('/compendium', true);
      await act(async () => new Promise((done) => setTimeout(done, 600)));
      expect(host.textContent).toContain('This page could not be loaded.');
      expect(host.textContent).toContain('The review queue could not be loaded.');
      expect(host.querySelector('article [role="status"]')).toBeNull();
    } finally {
      vi.stubGlobal('Worker', undefined);
      useDataStore.setState({ copies });
    }
  });

  it('never hides a queue that is there', async () => {
    await mount('/compendium', true);
    const rows = host.querySelectorAll('[id^="cq-row-"]').length;
    expect(rows).toBeGreaterThan(0);
    await act(async () => useCompendiumStore.setState({ error: failed }));
    expect(host.querySelectorAll('[id^="cq-row-"]')).toHaveLength(rows);
  });
});

describe('more actions menu', () => {
  const menu = () => bar().querySelector('details')!;
  const openMenu = async () =>
    act(async () => {
      menu().open = true;
      menu().dispatchEvent(new Event('toggle'));
    });

  it('closes on Escape before the pause sees it, and on a press outside', async () => {
    vi.useFakeTimers();
    useAdvanceSetting.setState({ ms: 600 });
    await mount();
    await press('Enter');
    await openMenu();
    await press('Escape', { cancelable: true });
    expect(menu().open).toBe(false);
    expect(document.activeElement).toBe(menu().querySelector('summary'));
    // One Escape, one thing closed: the pause still runs.
    expect(bar().textContent).toContain('Next: Sample 101');
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    expect(title()).toContain('Sample 101');
    await openMenu();
    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(menu().open).toBe(false);
  });

  it('closes once its Undo or pause choice ran', async () => {
    await mount();
    await press('s');
    await openMenu();
    await act(async () => {
      menu().querySelector('button')!.click();
    });
    expect(menu().open).toBe(false);
    expect(title()).toContain('Sample 100');
    await openMenu();
    const select = menu().querySelector('select')!;
    await act(async () => {
      select.value = '1000';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(menu().open).toBe(false);
    expect(useAdvanceSetting.getState().ms).toBe(1000);
  });
});

describe('picker stage', () => {
  it('opens and closes without rendering the entry or a reopened picker again', async () => {
    const descriptors = ['showModal', 'close'].map(
      (name) => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)] as const,
    );
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.setAttribute('open', '');
        },
      },
      close: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.removeAttribute('open');
        },
      },
    });
    try {
      await mount();
      const detail = captured.detailRenders;
      await press('p');
      expect(document.querySelector('dialog[open]')).not.toBeNull();
      const picker = captured.pickerRenders;
      expect(picker).toBeGreaterThan(0);
      await act(async () =>
        document.querySelector<HTMLButtonElement>('dialog header button')!.click(),
      );
      expect(document.querySelector('dialog[open]')).toBeNull();
      await press('p');
      expect(document.querySelector('dialog[open]')).not.toBeNull();
      await press('Escape');
      expect(document.querySelector('dialog[open]')).toBeNull();
      expect(captured.detailRenders).toBe(detail);
      expect(captured.pickerRenders).toBe(picker);
    } finally {
      for (const [name, descriptor] of descriptors)
        if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor);
        else delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>)[name];
    }
  });
});

describe('permissions and states', () => {
  it('lets a viewer browse and skip, but not draft links', async () => {
    signIn({ id: 2, login: 'reader', role: 'translator' });
    await mount();
    expect(barButton('Confirm').hasAttribute('disabled')).toBe(true);
    expect(barButton('Pick row').hasAttribute('disabled')).toBe(true);
    expect(bar().textContent).toContain('Viewing only');
    await press('Enter');
    await press('a');
    expect(useDraftStore.getState().drafts).toEqual({});
    await press('s');
    expect(title()).toContain('Sample 101');
  });

  it('pins an entry opened from the editor even when the filters hide it', async () => {
    await mount('/compendium?hash=104&show=decided');
    expect(title()).toContain('Sample 104');
    expect(host.textContent).toContain('Outside filter');
    expect(
      useCompendiumQueueStore.getState().model.items.find((item) => item.type === 'row'),
    ).toMatchObject({ pinned: true });
  });

  it('shows the empty states', async () => {
    await mount('/compendium?q=nothing-matches-this');
    expect(host.textContent).toContain('Nothing matches');
    expect(host.querySelector('[aria-label="Review actions"]')).toBeNull();
  });

  it('narrows stepping to the active filter', async () => {
    await mount('/compendium?q=10');
    expect(useCompendiumQueueStore.getState().model.steps.map((row) => row.hash)).toEqual([
      100, 101, 102, 103, 104, 105,
    ]);
    await mount('/compendium?q=103');
    expect(useCompendiumQueueStore.getState().model.steps.map((row) => row.hash)).toEqual([103]);
    await press('ArrowDown');
    expect(title()).toContain('Sample 103');
  });

  it('leaves the editor-facing data untouched when only skipping', async () => {
    await mount();
    const tooltips = fixture.editor.bundle.tooltips;
    const before = JSON.stringify(tooltips);
    await press('s');
    expect(JSON.stringify(tooltips)).toBe(before);
  });
});
