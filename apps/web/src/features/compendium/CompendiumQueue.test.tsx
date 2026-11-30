// @vitest-environment jsdom
import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FinderSheetCloseContext } from '../navigation/FinderSheetContext';
import { CompendiumQueue } from './CompendiumQueue';
import { useCompendiumQueueStore, emptyCounts } from './queueStore';
import { buildQueue } from './queueView';
import type { QueueRow } from './queueRows';

let host: HTMLDivElement;
let root: Root;

function Route() {
  const location = useLocation();
  return createElement('output', { 'data-route': '' }, location.search);
}

const rows: QueueRow[] = Array.from({ length: 40 }, (_, i) => ({
  hash: 100 + i,
  name: `Entry ${i}`,
  category: i < 20 ? 'a' : 'b',
  kind: 'proposal' as const,
}));
const categories = new Map([
  ['a', { id: 'a', label: 'Alpha', order: 1 }],
  ['b', { id: 'b', label: 'Beta', order: 2 }],
]);

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  useCompendiumQueueStore.setState({
    rows,
    counts: { ...emptyCounts, open: 40 },
    categories,
    toggled: new Set(),
    selected: 100,
    model: buildQueue({
      rows,
      filters: { show: 'open', query: '', group: '' },
      categories,
      toggled: new Set(),
    }),
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const mount = async (path = '/compendium') =>
  act(async () =>
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [path] },
        createElement(Fragment, null, createElement(Route), createElement(CompendiumQueue)),
      ),
    ),
  );

it('lists group headers with counts and only the rows in the window', async () => {
  await mount();
  const headers = [...host.querySelectorAll('button[aria-expanded]')].map((b) => b.textContent);
  expect(headers[0]).toContain('Alpha');
  expect(headers[0]).toContain('20');
  const rendered = host.querySelectorAll('[role="treeitem"][aria-level="2"]');
  expect(rendered.length).toBeGreaterThan(0);
  expect(rendered.length).toBeLessThan(40);
  expect(host.querySelector('[aria-selected="true"]')?.textContent).toContain('Entry 0');
});

it('keeps fast typing intact and follows it into the URL once typing pauses', async () => {
  await mount();
  const input = host.querySelector<HTMLInputElement>('[data-compendium-search]')!;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  for (const value of ['R', 'Ra', 'Ram', 'Ramp']) {
    await act(async () => {
      set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  expect(input.value).toBe('Ramp');
  expect(host.querySelector('[data-route]')!.textContent).toBe('');
  await act(async () => {
    vi.advanceTimersByTime(200);
  });
  expect(host.querySelector('[data-route]')!.textContent).toBe('?q=Ramp');
  expect(input.value).toBe('Ramp');
});

it('clicking a row selects it by replacing the route', async () => {
  await mount('/compendium?show=all');
  await act(async () => {
    host.querySelectorAll<HTMLElement>('[role="treeitem"][aria-level="2"]')[1].click();
  });
  const search = new URLSearchParams(host.querySelector('[data-route]')!.textContent!);
  expect(search.get('hash')).toBe('101');
  expect(search.get('show')).toBe('all');
});

it('closes the phone sheet once a row is chosen, and keeps it for filters', async () => {
  const close = vi.fn();
  await act(async () =>
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/compendium'] },
        createElement(
          FinderSheetCloseContext.Provider,
          { value: close },
          createElement(Route),
          createElement(CompendiumQueue),
        ),
      ),
    ),
  );
  const input = host.querySelector<HTMLInputElement>('[data-compendium-search]')!;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(input, 'Entry');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    vi.advanceTimersByTime(200);
  });
  expect(close).not.toHaveBeenCalled();
  await act(async () => {
    host.querySelectorAll<HTMLElement>('[role="treeitem"][aria-level="2"]')[2].click();
  });
  expect(close).toHaveBeenCalledTimes(1);
  const search = new URLSearchParams(host.querySelector('[data-route]')!.textContent!);
  expect(search.get('hash')).toBe('102');
  expect(search.get('q')).toBe('Entry');
});

it('brings the selection into view with it or the filters, and stays put when a group opens', async () => {
  const publish = (hash: number, show: 'open' | 'all', toggled: string[] = []) =>
    act(async () =>
      useCompendiumQueueStore.setState({
        selected: hash,
        model: buildQueue({
          rows,
          filters: { show, query: '', group: '' },
          categories,
          toggled: new Set(toggled),
          hash,
        }),
      }),
    );
  // A cold open: the rows arrive after the list's column.
  useCompendiumQueueStore.setState({ rows: null, selected: 139 });
  await mount();
  useCompendiumQueueStore.setState({ rows });
  await publish(139, 'open');
  await act(async () => {
    vi.advanceTimersByTime(1000);
  });
  const tree = host.querySelector<HTMLElement>('[role="tree"]')!;
  expect(tree.scrollTop).toBeGreaterThan(0);
  await publish(100, 'open');
  expect(tree.scrollTop).toBe(0);
  const scrollAway = () =>
    act(async () => {
      tree.scrollTop = 700;
      tree.dispatchEvent(new Event('scroll'));
    });
  await scrollAway();
  const beta = [...host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find((b) =>
    b.textContent?.includes('Beta'),
  )!;
  await act(async () => beta.click());
  await publish(100, 'open', ['b']);
  await publish(100, 'open');
  expect(tree.scrollTop).toBeGreaterThan(0);
  // A filter change: the URL first, then its model.
  await act(async () => {
    const select = host.querySelector('select')!;
    select.value = 'all';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await publish(100, 'all');
  expect(tree.scrollTop).toBe(0);
});

it('waits quietly behind the Link and Relink stage, where its rows are not built', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'Date'] });
  const loading = async (path: string) => {
    useCompendiumQueueStore.setState({ rows: null });
    await mount(path);
    await act(async () => {
      for (let i = 0; i < 5; i++) vi.advanceTimersByTime(100);
    });
    return host.textContent?.includes('Loading the review queue');
  };
  expect(await loading('/compendium')).toBe(true);
  // A fresh router at the stage's route (MemoryRouter reads its entries once).
  await act(async () => root.unmount());
  root = createRoot(host);
  expect(await loading('/compendium?hash=5&relink=1')).toBe(false);
  expect(host.querySelector('[aria-busy="true"]')).toBeNull();
});
