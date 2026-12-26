// @vitest-environment jsdom
import { act } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import styles from './AssociationsPanel.module.scss';
import { AssociationsPanel } from './AssociationsPanel';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { associationTargetItems } from './associations';
import { afterPaint } from '../navigation/FinderIcon';
import { reviewSaveChanges, useSaveState, visitSaveTooltip } from '../../services/save/state';

vi.mock('./associations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./associations')>();
  return { ...actual, associationTargetItems: vi.fn(actual.associationTargetItems) };
});

vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  apiUrl: 'https://api.test',
}));
const tip = (hash: number, associated: number[] = []): Tooltip => ({
  hash,
  associated: associated.map((hash) => ({ hash, kind: 'related' })),
  text: {},
});
const item = (hash: number, name: string) => ({
  hash,
  name,
  icon: '',
  categoryId: 'c',
  inGameDescription: '',
});
let host: HTMLDivElement;
let root: Root;
const originals = {
  data: useDataStore.getState(),
  auth: useAuthStore.getState(),
  drafts: useDraftStore.getState(),
};
beforeEach(() => {
  vi.mocked(associationTargetItems).mockClear();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useDataStore.setState({
    data: {
      categories: [
        { id: 'c', label: 'C', group: 'G', order: 1 },
        { id: 'd', label: 'D', group: 'G', order: 2 },
      ],
      items: {
        10: item(10, 'Alpha'),
        20: item(20, 'Beta'),
        21: item(21, 'Gamma'),
        22: { ...item(22, 'Delta'), categoryId: 'd', icon: '/delta.png' },
        23: { ...item(23, 'Echo'), categoryId: 'd' },
        99: item(99, 'Alias for Beta'),
        100: item(100, 'Alias for Delta'),
      },
      aliases: { 99: { to: 20, kind: 'frame' }, 100: { to: 22, kind: 'sandbox' } },
      bundle: { tooltips: { 10: tip(10, [20, 21]), 20: tip(20), 21: tip(21) } },
    } as unknown as EditorData,
  });
  useDraftStore.setState({ drafts: {}, hydrated: true });
  useAuthStore.setState({ user: { id: 1, login: 'ann', role: 'editor' } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useDataStore.setState(originals.data);
  useAuthStore.setState(originals.auth);
  useDraftStore.setState(originals.drafts);
  useSaveState.getState().close();
});
function Route() {
  return <output>{useLocation().pathname}</output>;
}
const render = (hash = 10, suspended = false) =>
  act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/t/10']}>
        <AssociationsPanel hash={hash} suspended={suspended} />
        <Route />
      </MemoryRouter>,
    ),
  );
const add = () => host.querySelector<HTMLButtonElement>('[aria-label="Add associated tooltip"]')!;
const toggleRow = () =>
  host.querySelector<HTMLButtonElement>('button[aria-controls]:not([role])') ??
  host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
const field = () =>
  host.querySelector<HTMLInputElement>('[aria-label="Search associated tooltips"]')!;
const options = () => [
  ...document.querySelectorAll<HTMLElement>(
    '[aria-label="Tooltips"][role="listbox"] [role="option"]',
  ),
];
const click = (element: HTMLElement) => act(async () => element.click());
const press = (element: HTMLElement, key: string, shiftKey = false) =>
  act(
    async () =>
      void element.dispatchEvent(
        new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }),
      ),
  );
const enterQuery = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });

it('is a compact row: count, the names, and Add; the list opens in place', async () => {
  await render();
  expect(host.textContent).toContain('Associated tooltips (2)');
  expect(host.textContent).toContain('Beta · Gamma');
  expect(host.querySelector('[aria-label="Add associated tooltip"]')).not.toBeNull();
  expect(host.querySelector('ol')).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click());
  expect(host.querySelectorAll('ol li')).toHaveLength(2);
  expect(host.querySelector('[aria-label="Remove Beta"]')).not.toBeNull();
});

it('keeps the names on one line beside the whole title for a translator too', async () => {
  act(() =>
    useAuthStore.setState({ user: { id: 1, login: 'ann', role: 'translator', languages: ['de'] } }),
  );
  await render();
  expect(host.querySelector('[aria-label="Add associated tooltip"]')).toBeNull();
  // The names are the part that gives up its room (.names), never the title.
  expect(host.querySelector('.' + styles.names)?.textContent).toBe('Beta · Gamma');
});

it('edits associations when visiting a tooltip from an open or failed save review', async () => {
  const base = tip(10, [20, 21]);
  await render();
  await act(async () => {
    reviewSaveChanges([{ hash: 10, base, next: base }]);
    visitSaveTooltip();
  });
  await click(toggleRow());
  await click(host.querySelector<HTMLButtonElement>('[aria-label="Remove Beta"]')!);
  expect(useDraftStore.getState().drafts[10]?.next.associated).toEqual(tip(10, [21]).associated);
  await act(async () =>
    useSaveState.setState({ progress: { phase: 'failed', done: 0, total: 1, failed: 'Retry' } }),
  );
  await click(host.querySelector<HTMLButtonElement>('[aria-label="Remove Gamma"]')!);
  expect(useDraftStore.getState().drafts[10]?.next.associated).toEqual([]);
});

it('expanding the row never opens the picker, also after a collapsed add', async () => {
  await render();
  await click(toggleRow());
  expect(field()).toBeNull();
  await click(add());
  expect(field()).not.toBeNull();
  await click(toggleRow());
  expect(field()).toBeNull();
  // Keyboard activation of the toggle is a click on the same button.
  await click(toggleRow());
  expect(host.querySelectorAll('ol li')).toHaveLength(2);
  expect(field()).toBeNull();
  expect(associationTargetItems).toHaveBeenCalledOnce();
  await click(add());
  expect(field()).toBe(document.activeElement);
});

it('mounts Finder only while Add is available and the picker is shown', async () => {
  await render();
  await click(toggleRow());
  expect(associationTargetItems).not.toHaveBeenCalled();
  await click(add());
  expect(field()).toBe(document.activeElement);
  expect(associationTargetItems).toHaveBeenCalledOnce();
  await render(20, true);
  await render(21, true);
  expect(field()).toBeNull();
  expect(associationTargetItems).toHaveBeenCalledOnce();
  // Another tooltip came: the picker was for the first one.
  await render(21, false);
  expect(field()).toBeNull();
  await click(add());
  expect(options().map((row) => row.textContent)).toEqual(['Alpha', 'Beta×2']);
  expect(associationTargetItems).toHaveBeenCalledTimes(2);
  await act(async () => useSaveState.setState({ inFlight: true }));
  expect(field()).toBeNull();
  expect(options()).toHaveLength(0);
  expect(add()).toBeNull();
  await act(async () => {
    useSaveState.setState({ inFlight: false });
    useAuthStore.setState({ user: null });
  });
  expect(field()).toBeNull();
  expect(add()).toBeNull();
});

it('selects an icon row by click or key without changing the route, existing kinds, or order', async () => {
  const base = tip(10, [99, 21]);
  base.associated[0].kind = 'key-context';
  const updateDraft = vi.fn((_base: Tooltip, update: (tooltip: Tooltip) => Tooltip) => {
    const next = update(useDraftStore.getState().drafts[10]?.next ?? base);
    useDraftStore.setState({ drafts: { 10: { base, next } } });
  });
  useDraftStore.setState({ drafts: { 10: { base, next: base } }, updateDraft });
  await render();
  await click(add());
  expect(options()).toHaveLength(0); // Self, both selected entries, and the selected alias.
  await enterQuery('99');
  expect(options()).toHaveLength(0);
  await enterQuery('Alias for Delta');
  expect(options()[0]?.textContent).toContain('Delta');
  // The icon comes after the row's first paint, however late that frame is.
  await act(() => new Promise<void>((resolve) => afterPaint(resolve)));
  expect(options()[0]?.querySelector('img')?.src).toContain('/delta.png');
  await click(options()[0]);
  // It was the only match, so the search is done.
  expect(field().value).toBe('');
  expect(options()).toHaveLength(0); // Nothing left in the category it starts on.
  expect(document.activeElement).toBe(field());
  await enterQuery('Echo');
  await press(field(), 'Enter');
  expect(updateDraft).toHaveBeenCalledTimes(2);
  expect(useDraftStore.getState().drafts[10]?.next.associated).toEqual([
    { hash: 99, kind: 'key-context' },
    { hash: 21, kind: 'related' },
    { hash: 22, kind: 'related' },
    { hash: 23, kind: 'related' },
  ]);
  expect(host.querySelector('output')?.textContent).toBe('/t/10');
  expect(document.activeElement).toBe(field());
  await press(field(), 'Escape');
  expect(field().value).toBe('');
  expect(options()).toHaveLength(0);
  await press(field(), 'Escape');
  expect(field()).toBeNull();
  expect(document.activeElement).toBe(add());
});

it('keeps search and catalogue identity through unrelated draft edits and refreshes membership', async () => {
  await render();
  await click(add());
  await enterQuery('Gamma');
  expect(options()).toHaveLength(0);
  const base = tip(10, [20, 21]);
  const next = {
    ...base,
    text: { en: { text: 'Typed text', updatedAt: '2026-11-04T00:00:00Z', updatedBy: 'ann' } },
  };
  await act(async () => useDraftStore.setState({ drafts: { 10: { base, next } } }));
  expect(field().value).toBe('Gamma');
  expect(associationTargetItems).toHaveBeenCalledOnce();
  await act(async () =>
    useDraftStore.setState({
      drafts: { 10: { base, next: { ...next, associated: tip(10, [20]).associated } } },
    }),
  );
  expect(options()[0]?.textContent).toContain('Gamma');
  expect(associationTargetItems).toHaveBeenCalledOnce();
  await click(toggleRow());
  expect(field()).toBeNull();
  expect(options()).toHaveLength(0);
});

it('changes category locally and resets the dropdown on blur', async () => {
  await render();
  await click(add());
  const category = host.querySelector<HTMLButtonElement>('[aria-label="Category"]')!;
  await act(async () => category.focus());
  expect(options()).toHaveLength(0);
  await click(category);
  const pick = document.querySelector<HTMLElement>('[role="option"][data-value="d"]')!;
  await click(pick);
  expect(document.activeElement).toBe(field());
  expect(options().map((row) => row.textContent)).toEqual(['Delta', 'Echo']);
  expect(host.querySelector('output')?.textContent).toBe('/t/10');
  await enterQuery('absent');
  expect(options()).toHaveLength(0);
  await act(async () => add().focus());
  expect(field().value).toBe('');
  await press(field(), 'ArrowDown');
  expect(options()).toHaveLength(2);
});

it('reaches and activates the portalled scope control by keyboard when matches exist', async () => {
  await render();
  await click(add());
  const category = host.querySelector<HTMLButtonElement>('[aria-label="Category"]')!;
  await click(category);
  await click(document.querySelector<HTMLElement>('[role="option"][data-value="d"]')!);
  await enterQuery('Delta');
  expect(options()).toHaveLength(1);
  const widen = [...document.querySelectorAll('button')].find(
    (button) => button.textContent === 'Search all categories',
  )!;
  await press(field(), 'Tab');
  expect(document.activeElement).toBe(widen);
  await press(widen, 'Tab', true);
  expect(document.activeElement).toBe(field());
  await press(field(), 'Tab');
  await click(widen);
  expect(document.activeElement).toBe(field());
  expect(field().value).toBe('Delta');
  expect(widen.isConnected).toBe(false);
  expect(options()).toHaveLength(1);
});

it('opens on Keywords every time, and leaves the search unfocused on a coarse pointer', async () => {
  const data = useDataStore.getState().data!;
  useDataStore.setState({
    data: {
      ...data,
      categories: [
        ...data.categories,
        { id: 'verbs', label: 'Keywords', group: 'Subclasses', order: 470 },
      ],
      items: {
        ...data.items,
        30: { ...item(30, 'Radiant'), categoryId: 'verbs' },
        31: { ...item(31, 'Scorch'), categoryId: 'verbs' },
      },
    },
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)',
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }));
  await render();
  await click(add());
  const category = host.querySelector<HTMLButtonElement>('[aria-label="Category"]')!;
  expect(category.dataset.value).toBe('verbs');
  expect(category.textContent).toContain('Keywords');
  expect(document.activeElement).not.toBe(field());
  await click(category);
  await click(document.querySelector<HTMLElement>('[role="option"][data-value="d"]')!);
  expect(category.dataset.value).toBe('d');
  expect(document.activeElement).not.toBe(field());
  await click(toggleRow());
  await click(add());
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Category"]')!.dataset.value).toBe(
    'verbs',
  );
  expect(options().length).toBeGreaterThan(0);
  await click(options()[0]);
  expect(document.activeElement).not.toBe(field());
  vi.unstubAllGlobals();
});

it('closes the picker in the same render as the tooltip changes, and keeps the section open', async () => {
  const updateDraft = vi.fn();
  useDraftStore.setState({ updateDraft });
  await render(20);
  await click(add());
  const old = options()[0]!;
  expect(old.textContent).toContain('Alpha');
  // Synchronous: what one commit leaves on screen, before any effect or frame.
  act(() => {
    flushSync(() =>
      root.render(
        <MemoryRouter initialEntries={['/t/10']}>
          <AssociationsPanel hash={21} />
          <Route />
        </MemoryRouter>,
      ),
    );
    expect(field()).toBeNull();
    expect(options()).toHaveLength(0);
    old.click();
  });
  expect(updateDraft).not.toHaveBeenCalled();
  expect(toggleRow().getAttribute('aria-expanded')).toBe('true');
  // Going back does not bring it back.
  await render(20);
  expect(field()).toBeNull();
  expect(toggleRow().getAttribute('aria-expanded')).toBe('true');
});

it('does not open again, or take the keyboard, on the next tooltip after Add and one Escape', async () => {
  await render(20);
  await click(add());
  await enterQuery('a');
  await press(field(), 'Escape');
  await act(async () => (document.activeElement as HTMLElement).blur());
  for (const hash of [21, 10, 20]) {
    await render(hash);
    expect(field()).toBeNull();
    expect(document.activeElement).toBe(document.body);
  }
});

it("keeps the picker open while only the same tooltip's draft changes", async () => {
  await render(20);
  await click(add());
  await enterQuery('a');
  const base = tip(20);
  const next = {
    ...base,
    text: { en: { text: 'Typed', updatedAt: '2026-11-04T00:00:00Z', updatedBy: 'ann' } },
  };
  await act(async () => useDraftStore.setState({ drafts: { 20: { base, next } } }));
  expect(field().value).toBe('a');
  expect(options().length).toBeGreaterThan(0);
});

it('keeps the search while other matches are left', async () => {
  const base = tip(10);
  const updateDraft = vi.fn((_base: Tooltip, update: (tooltip: Tooltip) => Tooltip) => {
    const next = update(useDraftStore.getState().drafts[10]?.next ?? base);
    useDraftStore.setState({ drafts: { 10: { base, next } } });
  });
  useDraftStore.setState({ drafts: { 10: { base, next: base } }, updateDraft });
  await render();
  await click(add());
  await enterQuery('ta');
  const names = () => options().map((row) => row.textContent!.split(' · ')[0]);
  expect(names()).toEqual(['Beta×2', 'DeltaD']);
  await click(options()[0]!);
  expect(field().value).toBe('ta');
  expect(names()).toEqual(['DeltaD']);
  await click(options()[0]!);
  expect(field().value).toBe('');
  expect(options().map((row) => row.textContent)).toEqual(['Gamma']);
});
