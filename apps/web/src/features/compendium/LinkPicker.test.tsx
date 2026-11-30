// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CompendiumData, CompendiumSheet, Tooltip } from '@clarity/core';
import { useAuthStore } from '../../stores/auth';
import { useDraftStore } from '../../stores/drafts';
import { useCompendiumStore } from './store';
import { LinkPicker } from './LinkPicker';
import { confirmCompendiumSelection } from './selection';

vi.mock('../../services/api', async (original) => ({
  ...(await original<typeof import('../../services/api')>()),
  apiUrl: 'https://api.test',
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const text = (plain: string) => ({ plain, runs: [{ text: plain }] });
const names = ['Alpha', 'Beta', 'Gamma'];
const tab: CompendiumSheet = {
  gid: '7',
  name: 'Perks',
  rows: names.map((name, index) => ({
    name,
    nameNorm: name.toLowerCase(),
    rowIndex: index + 2,
    anchor: { row: index + 2, col: 0 },
    cell: text(`${name} text`),
  })),
  grid: names.flatMap((name, index) => [
    { row: index + 2, col: 0, cell: text(name) },
    { row: index + 2, col: 1, cell: text(`${name} text`) },
  ]),
};
const data: CompendiumData = { fetchedAt: '2026-11-30T00:00:00Z', tabs: [tab] };
const base = { hash: 42, text: {}, associated: [] } as unknown as Tooltip;
const roots: Root[] = [];

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  // The whole (small) tab mounts while the view has room.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(1000);
  useAuthStore.setState({ user: { id: 1, login: 'e', role: 'editor' } as never });
  useDraftStore.setState({ drafts: {}, hydrated: true } as never);
  useCompendiumStore.setState({ data } as never);
});
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(props: Partial<Parameters<typeof LinkPicker>[0]> = {}) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const onLinked = vi.fn();
  await act(async () =>
    root.render(
      createElement(LinkPicker, {
        base,
        name: 'Beta',
        category: 'other',
        onLinked,
        onBack: vi.fn(),
        ...props,
      }),
    ),
  );
  await act(async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const sheet = host.querySelector<HTMLElement>('[data-picker-sheet]')!;
  const linkButton = () =>
    [...host.querySelectorAll<HTMLButtonElement>('footer button')].find((button) =>
      /^(Link|Relink)/.test(button.textContent!.trim()),
    )!;
  const cell = (row: number, col: number) =>
    sheet.querySelector<HTMLButtonElement>(`button[data-row="${row}"][data-col="${col}"]`)!;
  return { host, sheet, onLinked, linkButton, cell };
}
const draftLink = () => useDraftStore.getState().drafts[42]?.next.compendium;

it('opens an exact name picked with its description, and Enter links it as the row', async () => {
  const { sheet, onLinked, cell } = await mount();
  expect(cell(3, 0).closest('td')?.getAttribute('data-anchor')).toBe('true');
  expect(cell(3, 1).getAttribute('aria-pressed')).toBe('true');
  await act(async () =>
    sheet.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  expect(onLinked).toHaveBeenCalledOnce();
  expect(draftLink()).toEqual(
    confirmCompendiumSelection({ tab, row: tab.rows[1] }, data) && {
      ...confirmCompendiumSelection({ tab, row: tab.rows[1] }, data),
      snapshotAt: expect.any(String),
    },
  );
  expect(draftLink()?.cells).toBeUndefined();
});

it('links the edited cells once the preselection changes', async () => {
  const { linkButton, cell, onLinked } = await mount();
  // Shift+click adds Gamma's text as a second description cell, in the order picked.
  await act(async () =>
    cell(4, 1).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })),
  );
  expect(cell(4, 1).getAttribute('data-order')).toBe('2');
  await act(async () => linkButton().click());
  expect(onLinked).toHaveBeenCalledOnce();
  expect(draftLink()?.cells).toEqual([
    { dRow: 0, dCol: 1 },
    { dRow: 1, dCol: 1 },
  ]);
  expect(draftLink()?.snapshot.plain).toBe('Beta text\nGamma text');
});

it('keeps Relink off for the current link, and on for another row in the same tab', async () => {
  const current = confirmCompendiumSelection({ tab, row: tab.rows[1] }, data)!;
  const { linkButton, cell, host } = await mount({ sourceLink: current });
  expect(host.querySelector('h2')?.textContent).toBe('Relink Beta');
  expect(linkButton().disabled).toBe(true);
  expect(host.textContent).toContain('Current link');
  await act(async () => cell(2, 0).click());
  expect(linkButton().disabled).toBe(false);
  expect(host.textContent).not.toContain('Current link');
  await act(async () => cell(3, 0).click());
  expect(linkButton().disabled).toBe(true);
});

it('opens with nothing picked when no name matches, and Clear un-picks in two steps', async () => {
  const { host, cell, linkButton } = await mount({ name: 'Delta' });
  expect(host.querySelector('[data-anchor="true"]')).toBeNull();
  expect(host.textContent).toContain('Nothing picked.');
  expect(linkButton().disabled).toBe(true);
  await act(async () => cell(2, 0).click());
  expect(linkButton().disabled).toBe(false);
  const clear = [...host.querySelectorAll<HTMLButtonElement>('footer button')].find(
    (button) => button.textContent === 'Clear',
  )!;
  await act(async () => clear.click());
  expect(host.querySelector('[data-anchor="true"]')).not.toBeNull();
  expect(cell(2, 1).getAttribute('aria-pressed')).toBe('false');
  expect(linkButton().disabled).toBe(true);
  await act(async () => clear.click());
  expect(host.querySelector('[data-anchor="true"]')).toBeNull();
});

it('lets a signed-out visitor browse without picking', async () => {
  useAuthStore.setState({ user: null });
  const { host, cell, linkButton } = await mount({ name: 'Delta' });
  await act(async () => cell(2, 0).click());
  expect(host.querySelector('[data-anchor="true"]')).toBeNull();
  expect(host.textContent).toContain('Sign in as an editor to link.');
  expect(linkButton().disabled).toBe(true);
});
