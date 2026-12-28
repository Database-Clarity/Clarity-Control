// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CompendiumData, CompendiumSheet, Tooltip } from '@clarity/core';
import { useAuthStore } from '../../stores/auth';
import { useDraftStore } from '../../stores/drafts';
import { useSaveState } from '../../services/save/state';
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

async function mount(
  props: Partial<Parameters<typeof LinkPicker>[0]> = {},
  parent: HTMLElement = document.body,
) {
  const host = document.createElement('div');
  parent.append(host);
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
    await new Promise((resolve) => requestAnimationFrame(resolve));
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

it('shows a multipart row as the draft links it: both parts selected, located, and previewed', async () => {
  // One name in two sections (as Adaptive Frame): the resolver links them as one row with two parts.
  const part = (rowIndex: number, plain: string, section: string) => ({
    name: 'Mod',
    section,
    nameNorm: 'mod',
    rowIndex,
    anchor: { row: rowIndex, col: 0 },
    cell: text(plain),
  });
  const multi: CompendiumSheet = {
    gid: '8',
    name: 'Cards',
    rows: [part(2, 'First', 'Intrinsic'), part(4, 'Second', 'Rockets')],
    grid: [
      { row: 2, col: 0, cell: text('Mod') },
      { row: 2, col: 1, cell: text('First') },
      { row: 3, col: 0, cell: text('Gap') },
      { row: 4, col: 0, cell: text('Mod') },
      { row: 4, col: 1, cell: text('Second') },
    ],
  };
  const source: CompendiumData = { fetchedAt: '2026-11-30T00:00:00Z', tabs: [multi] };
  useCompendiumStore.setState({ data: source } as never);
  const confirmed = confirmCompendiumSelection({ tab: multi, row: multi.rows[0] }, source)!;
  expect(confirmed.parts).toHaveLength(2);
  const opened = await mount({ name: 'Mod' });
  // Untouched: what is selected, its source, and its preview are the confirmed row's.
  expect(opened.cell(2, 1).getAttribute('aria-pressed')).toBe('true');
  expect(opened.cell(4, 1).getAttribute('aria-pressed')).toBe('true');
  const footer = () => opened.host.querySelector('footer')!.textContent!;
  expect(footer()).toContain('B2, B4');
  expect(footer()).toContain('2 cells');
  await act(async () =>
    [...opened.host.querySelectorAll<HTMLButtonElement>('footer button')]
      .find((button) => button.textContent === 'Preview')!
      .click(),
  );
  expect(opened.host.querySelector('[aria-label="Linked text"]')?.textContent).toContain(
    confirmed.snapshot.plain.split('\n')[0],
  );
  // Linking it untouched writes the same row link as before (no cells).
  await act(async () => opened.linkButton().click());
  expect(draftLink()).toEqual({ ...confirmed, snapshotAt: expect.any(String) });
  expect(draftLink()?.cells).toBeUndefined();
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
  // Reopened on the saved link: the same two parts, as the current link.
  const reopened = await mount({ name: 'Mod', sourceLink: confirmed });
  expect(reopened.cell(2, 1).getAttribute('aria-pressed')).toBe('true');
  expect(reopened.cell(4, 1).getAttribute('aria-pressed')).toBe('true');
  expect(reopened.host.querySelector('footer')!.textContent).toContain('Current link');
  // Edited: removing the second part links the remaining cell (a cell link, as before).
  await act(async () =>
    reopened.cell(4, 1).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })),
  );
  expect(reopened.cell(4, 1).getAttribute('aria-pressed')).toBe('false');
  await act(async () => reopened.linkButton().click());
  expect(draftLink()?.cells).toEqual([{ dRow: 0, dCol: 1 }]);
  expect(draftLink()?.snapshot.plain).toBe('First');
});

it('closes Preview when its cells go, so Escape goes Back again', async () => {
  // Inside the stage's dialog, where Escape arrives as `pickerstage:escape`.
  const dialog = document.createElement('dialog');
  const host = document.createElement('div');
  dialog.append(host);
  document.body.append(dialog);
  const root = createRoot(host);
  roots.push(root);
  await act(async () =>
    root.render(
      createElement(LinkPicker, {
        base,
        name: 'Beta',
        category: 'other',
        onLinked: vi.fn(),
        onBack: vi.fn(),
      }),
    ),
  );
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const button = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('footer button')].find(
      (entry) => entry.textContent === label,
    )!;
  const escape = () => {
    const event = new Event('pickerstage:escape', { cancelable: true });
    act(() => {
      dialog.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  await act(async () =>
    host
      .querySelector('button[data-row="4"][data-col="1"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })),
  );
  await act(async () => button('Preview').click());
  expect(host.querySelector('[aria-label="Linked text"]')).not.toBeNull();
  // Clear removes the cells: the preview goes with them, and Escape is not taken by it.
  await act(async () => button('Clear').click());
  expect(host.querySelector('[aria-label="Linked text"]')).toBeNull();
  expect(escape()).toBe(false);
  // A later second cell does not bring back a preview nobody asked for.
  await act(async () =>
    host
      .querySelector('button[data-row="4"][data-col="1"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })),
  );
  await act(async () =>
    host
      .querySelector('button[data-row="2"][data-col="1"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })),
  );
  expect(host.querySelector('[aria-label="Linked text"]')).toBeNull();
});

const typeFind = async (host: HTMLElement, value: string) => {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Find in sheet"]')!;
  await act(async () => input.focus());
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return input;
};
const findKey = async (input: HTMLInputElement, key: string) =>
  act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });

it('runs a Find result shown before a lock with the current permissions', async () => {
  const { host, cell } = await mount();
  const input = await typeFind(host, 'alpha');
  expect(host.querySelector('[role=option]')?.textContent).toContain('Alpha');
  // A save starts while the result is on screen: browse only until it finishes.
  await act(async () => useSaveState.setState({ inFlight: true }));
  expect(host.textContent).toContain('You can edit again when the save finishes.');
  await findKey(input, 'Enter');
  expect(cell(2, 0).closest('td')?.getAttribute('data-anchor')).toBeNull();
  expect(cell(2, 1).getAttribute('aria-pressed')).toBe('false');
  expect(cell(3, 0).closest('td')?.getAttribute('data-anchor')).toBe('true');
  act(() => useSaveState.setState({ inFlight: false }));
});

it('keeps the keyboard-active Find result in view inside the list', async () => {
  const dialog = document.createElement('dialog');
  document.body.append(dialog);
  const { host, cell } = await mount({}, dialog);
  // Layout: 20 px options in a 30 px list (the list scrolls; the page does not).
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const list = this.closest('[role=listbox]') as HTMLElement | null;
    if (this.getAttribute('role') === 'listbox')
      return { top: 0, bottom: 30, height: 30 } as DOMRect;
    if (this.getAttribute('role') === 'option' && list) {
      const at = [...list.querySelectorAll('[role=option]')].indexOf(this);
      const top = at * 20 - list.scrollTop;
      return { top, bottom: top + 20, height: 20 } as DOMRect;
    }
    return { top: 0, bottom: 0, height: 0 } as DOMRect;
  });
  const input = await typeFind(host, 'text');
  const list = host.querySelector<HTMLElement>('[role=listbox]')!;
  const options = list.querySelectorAll('[role=option]');
  expect(options.length).toBeGreaterThan(2);
  for (let i = 0; i < options.length - 1; i++) await findKey(input, 'ArrowDown');
  const last = options.length - 1;
  expect(input.getAttribute('aria-activedescendant')).toBe(options[last].id);
  // The active option's bottom (20 px each) sits at the list's bottom edge.
  expect(list.scrollTop).toBe(last * 20 + 20 - 30);
  for (let i = 0; i < last; i++) await findKey(input, 'ArrowUp');
  expect(list.scrollTop).toBe(0);

  for (let i = 0; i < last; i++) await findKey(input, 'ArrowDown');
  await act(async () => {
    dialog.dispatchEvent(new Event('pickerstage:escape', { cancelable: true }));
  });
  expect(host.querySelector('[role=listbox]')).toBeNull();
  await findKey(input, 'ArrowDown');
  expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);
  expect(host.querySelector<HTMLElement>('[role=listbox]')?.scrollTop).toBe(0);
  await findKey(input, 'Enter');
  expect(cell(2, 1).closest('td')?.getAttribute('data-cursor')).toBe('true');

  await act(async () => input.focus());
  await findKey(input, 'ArrowDown');
  await act(async () => input.blur());
  await act(async () => input.focus());
  expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);
});

it('offers Whole tab per open: off when opened, every row when on, off again after closing', async () => {
  const dialog = document.createElement('dialog');
  document.body.append(dialog);
  const { host, sheet } = await mount({}, dialog);
  const toggle = [...host.querySelectorAll<HTMLButtonElement>('header button')].find(
    (button) => button.textContent === 'Whole tab',
  )!;
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  await act(async () => toggle.click());
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(toggle.getAttribute('aria-pressed')).toBe('true');
  expect(sheet.querySelectorAll('tbody tr[data-row]')).toHaveLength(tab.grid!.length / 2);
  // Closing the stage (Back, Esc, Link) turns it off for the next open, every time, and the
  // sheet keeps its cursor (the grid re-centres on it).
  const cursorBefore = sheet.querySelector('td[data-cursor]')?.getAttribute('data-cell');
  for (let round = 0; round < 2; round++) {
    if (round) await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    await act(async () => dialog.dispatchEvent(new Event('close')));
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(sheet.querySelector('td[data-cursor]')?.getAttribute('data-cell')).toBe(cursorBefore);
  }
});
