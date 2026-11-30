// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { CompendiumSheet } from '@clarity/core';
import { PickerGrid } from './PickerGrid';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const text = (plain: string) => ({ plain, runs: [{ text: plain }] });
/** 40 rows: a name in A, its description in B. */
const tab: CompendiumSheet = {
  gid: '1',
  name: 'Rows',
  rows: Array.from({ length: 40 }, (_, index) => ({
    name: `Name ${index + 1}`,
    nameNorm: `name ${index + 1}`,
    rowIndex: index + 1,
    anchor: { row: index + 1, col: 0 },
    cell: text(`Text ${index + 1}`),
  })),
  grid: Array.from({ length: 40 }, (_, index) => [
    { row: index + 1, col: 0, cell: text(`Name ${index + 1}`) },
    { row: index + 1, col: 1, cell: text(`Text ${index + 1}`) },
  ]).flat(),
};

/** Lets the grid's own tasks (MessageChannel, timers) run to completion. */
async function drain() {
  await act(async () => {
    for (let i = 0; i < 60; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/**
 * Layout as the browser would give it: 40 px rows, a 20 px letters line, a 240 px view. Row tops
 * follow the mounted rows' order; scrollTop is the scroller's own.
 */
function layout() {
  const rowHeight = 40,
    letters = 20;
  const scrollerOf = (node: Element) => node.closest<HTMLElement>('[data-picker-sheet]');
  const bodyOf = (node: Element) => scrollerOf(node)?.children[1] as HTMLElement | undefined;
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute('data-picker-sheet') ? 240 : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    const scroller = scrollerOf(this);
    if (scroller && this === scroller.children[0]) return letters;
    const body = scroller && bodyOf(this);
    // The body's spacers (Whole tab) are its padding.
    const padding = (element: HTMLElement) =>
      (parseFloat(element.style.paddingTop) || 0) + (parseFloat(element.style.paddingBottom) || 0);
    if (body && this === body)
      return this.querySelectorAll('tr').length * rowHeight + padding(this);
    if (body && this.parentElement === body) return this.querySelectorAll('tr').length * rowHeight;
    return 0;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const scroller = scrollerOf(this);
    if (!scroller || this === scroller) return { top: 0, height: 240 } as DOMRect;
    const body = bodyOf(this)!;
    const rows = [...body.querySelectorAll('tr')];
    const row = this.closest('tr');
    const index = row ? rows.indexOf(row) : 0;
    const spacer = parseFloat(body.style.paddingTop) || 0;
    const top = letters + (this === body ? 0 : spacer) + index * rowHeight - scroller.scrollTop;
    const height = this === body ? body.offsetHeight : rowHeight;
    return { top, height } as DOMRect;
  });
}

function render(props: Partial<Parameters<typeof PickerGrid>[0]> = {}) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const handlers = { onCell: vi.fn(), onCursor: vi.fn(), onKey: vi.fn() };
  const all = {
    tab,
    widths: [8, 30],
    gutter: 2.75,
    wide: false,
    target: { row: 15, col: 0 },
    cells: [],
    label: 'Rows sheet',
    ...handlers,
    ...props,
  };
  act(() => root.render(createElement(PickerGrid, all)));
  const sheet = host.querySelector<HTMLElement>('[data-picker-sheet]')!;
  const rows = () =>
    [...sheet.querySelectorAll('tbody tr')].map((row) => Number(row.getAttribute('data-row')));
  return { host, root, sheet, rows, handlers, all };
}

it('opens hidden, mounts the target band first, fills below then above, centres it, then reveals', async () => {
  layout();
  const { sheet, rows } = render();
  // The opening commit (the route into the Compendium tab) holds no band; the fill's first task
  // mounts the target's band, hidden.
  expect(rows()).toEqual([]);
  expect(sheet.getAttribute('data-grid-filling')).toBe('true');
  expect((sheet.children[1] as HTMLElement).style.visibility).toBe('hidden');
  await drain();
  expect(sheet.getAttribute('data-grid-filling')).toBe('false');
  expect((sheet.children[1] as HTMLElement).style.visibility).toBe('');
  const mounted = rows();
  expect(mounted).toContain(15);
  expect(mounted).toEqual([...mounted].sort((a, b) => a - b));
  // Centred: the target row's middle sits at the view's middle (220 px under the letters).
  const index = mounted.indexOf(15);
  expect(20 + index * 40 - sheet.scrollTop).toBeCloseTo(20 + (220 - 40) / 2);
  // Half a view (110 px: 3 rows) stays mounted beyond each edge of the view, then it stops.
  expect(sheet.getAttribute('data-grid-complete')).toBe('true');
  expect(mounted[0]).toBeLessThanOrEqual(15 - 5);
  expect(mounted.at(-1)).toBeGreaterThanOrEqual(15 + 5);
  expect(mounted.length).toBeLessThan(20);
  // Never past the 17-row window around the pick.
  expect(mounted[0]).toBeGreaterThanOrEqual(15 - 8);
  expect(mounted.at(-1)).toBeLessThanOrEqual(15 + 8);
});

it('mounts rows as an edge comes near; rows added above keep the view still', async () => {
  layout();
  const { sheet, rows } = render();
  await drain();
  const firstBefore = rows()[0];
  const anchorRow = rows()[Math.floor(rows().length / 2)];
  const anchorTop = () => rows().indexOf(anchorRow) * 40 - sheet.scrollTop;
  // Scroll to the top of what is mounted: rows above mount, and what was on screen stays put.
  sheet.scrollTop = 0;
  const before = anchorTop();
  await act(async () => sheet.dispatchEvent(new Event('scroll')));
  await drain();
  expect(rows()[0]).toBeLessThan(firstBefore);
  expect(anchorTop()).toBe(before);
});

it('keeps the 17-row window at the tab ends, so a sheet opened on its first row can be scrolled', async () => {
  layout();
  const { sheet, rows } = render({ target: { row: 1 } });
  await drain();
  // Scroll to the end of what is mounted until the window stops growing.
  for (let before = 0; rows().length > before;) {
    before = rows().length;
    sheet.scrollTop = rows().length * 40;
    await act(async () => sheet.dispatchEvent(new Event('scroll')));
    await drain();
  }
  expect(rows()[0]).toBe(1);
  expect(rows().at(-1)).toBe(17);
}, 20000);

it('keeps repeated jumps to mounted rows inside each new target window of 17 rows', async () => {
  layout();
  const { sheet, rows, root, all } = render();
  await drain();
  const toEnd = async () => {
    for (let before = 0; rows().length !== before;) {
      before = rows().length;
      sheet.scrollTop = rows().length * 40;
      await act(async () => sheet.dispatchEvent(new Event('scroll')));
      await drain();
    }
  };
  await toEnd();
  for (let jump = 0; jump < 3; jump++) {
    // Find the last mounted row (in view, so no remount), then browse to the end again.
    const target = rows().at(-1)!;
    act(() => root.render(createElement(PickerGrid, { ...all, target: { row: target } })));
    await drain();
    await toEnd();
    const mounted = rows();
    expect(mounted).toContain(target);
    expect(mounted[0]).toBeGreaterThanOrEqual(Math.min(target - 8, 40 - 16));
    expect(mounted.at(-1)).toBeLessThanOrEqual(Math.max(target + 8, 17));
    expect(mounted.length).toBeLessThanOrEqual(17);
  }
}, 30000);

it('re-centres on a new target in view without remounting, and remounts for one far away', async () => {
  layout();
  const { sheet, rows, root, all } = render();
  await drain();
  const mounted = rows();
  const near = mounted[2];
  act(() => root.render(createElement(PickerGrid, { ...all, target: { row: near } })));
  // No remount: the rows already there stay, less any outside the new target's 17-row window.
  expect(rows()).toEqual(mounted.filter((row) => row >= near - 8 && row <= near + 8));
  expect(sheet.getAttribute('data-grid-filling')).toBe('false');
  act(() => root.render(createElement(PickerGrid, { ...all, target: { row: 40 } })));
  expect(rows()).toEqual([40]);
  expect(sheet.getAttribute('data-grid-filling')).toBe('true');
  await drain();
  expect(rows()).toContain(40);
});

it('marks the name, row number, selection order, and cursor on the few cells involved', async () => {
  layout();
  const { sheet, root, all } = render({
    anchor: { row: 15, col: 0 },
    cells: [{ row: 15, col: 1 }],
    cursor: { row: 14, col: 1 },
  });
  await drain();
  expect(sheet.querySelector('td[data-cell="15:0"]')?.getAttribute('data-anchor')).toBe('true');
  expect(sheet.querySelector('tr[data-row="15"] > th')?.getAttribute('data-anchor')).toBe('true');
  const description = sheet.querySelector('button[data-row="15"][data-col="1"]')!;
  expect(description.getAttribute('aria-pressed')).toBe('true');
  expect(description.hasAttribute('data-order')).toBe(false);
  expect(sheet.querySelector('td[data-cell="14:1"]')?.getAttribute('data-cursor')).toBe('true');
  act(() =>
    root.render(
      createElement(PickerGrid, {
        ...all,
        anchor: { row: 16, col: 0 },
        cells: [
          { row: 16, col: 1 },
          { row: 15, col: 1 },
        ],
        cursor: { row: 15, col: 1 },
      }),
    ),
  );
  expect(sheet.querySelector('td[data-cell="15:0"]')?.hasAttribute('data-anchor')).toBe(false);
  expect(description.getAttribute('data-order')).toBe('2');
  expect(sheet.querySelector('td[data-cell="14:1"]')?.hasAttribute('data-cursor')).toBe(false);
  // Cells are out of the tab order: the sheet is the one tab stop.
  expect(sheet.tabIndex).toBe(0);
  expect(description.getAttribute('tabindex')).toBe('-1');
});

it('tells name cells from others on click, and maps keys to cursor moves and actions', async () => {
  layout();
  const { sheet, handlers } = render({ cursor: { row: 15, col: 0 } });
  await drain();
  const name = sheet.querySelector<HTMLButtonElement>('button[data-row="15"][data-col="0"]')!;
  const other = sheet.querySelector<HTMLButtonElement>('button[data-row="15"][data-col="1"]')!;
  expect(name.dataset.name).toBe('true');
  act(() => name.click());
  act(() => other.click());
  act(() => other.dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true })));
  act(() => name.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })));
  // The cell's blank part (the cell itself, below its text) is the same target.
  act(() => name.parentElement!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  act(() => other.parentElement!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  expect(handlers.onCell.mock.calls).toEqual([
    [{ row: 15, col: 0 }, 'pick'],
    [{ row: 15, col: 1 }, 'description'],
    [{ row: 15, col: 1 }, 'name'],
    [{ row: 15, col: 0 }, 'description'],
    [{ row: 15, col: 0 }, 'pick'],
    [{ row: 15, col: 1 }, 'description'],
  ]);
  Element.prototype.scrollIntoView = vi.fn();
  const key = (key: string, init: KeyboardEventInit = {}) =>
    act(() => sheet.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init })));
  key('ArrowRight');
  key('ArrowDown');
  expect(handlers.onCursor.mock.calls.map(([position]) => position)).toEqual([
    { row: 15, col: 1 },
    { row: 16, col: 0 },
  ]);
  key('ArrowDown', { ctrlKey: false });
  key('End', { ctrlKey: true });
  expect(handlers.onCursor.mock.calls.at(-1)).toEqual([{ row: 40, col: 0 }, true]);
  key(' ');
  key(' ', { shiftKey: true });
  key('n');
  key('Enter');
  expect(handlers.onKey.mock.calls.map(([kind]) => kind)).toEqual([
    'toggle',
    'description',
    'name',
    'link',
  ]);
});

it('keeps Whole tab virtual: spacers span the tab, mounted rows stay few, both ends reachable', async () => {
  layout();
  const { sheet, rows, root, all } = render();
  await drain();
  const body = sheet.children[1] as HTMLElement;
  const onScreen = (row: number) =>
    20 + (parseFloat(body.style.paddingTop) || 0) + rows().indexOf(row) * 40 - sheet.scrollTop;
  const before = onScreen(15);
  act(() => root.render(createElement(PickerGrid, { ...all, whole: true })));
  await drain();
  // Switching on keeps the pick where it was; spacers and rows together span all 40 rows.
  expect(onScreen(15)).toBe(before);
  expect(body.offsetHeight).toBe(40 * 40);
  expect(rows().length).toBeLessThanOrEqual(15);
  const scroll = async (to: number) => {
    sheet.scrollTop = Math.max(0, Math.min(to, 20 + body.offsetHeight - 240));
    await act(async () => {
      sheet.dispatchEvent(new Event('scroll'));
      for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  let most = 0;
  for (let i = 0; i < 12; i++) {
    await scroll(sheet.scrollTop + 120);
    most = Math.max(most, rows().length);
  }
  expect(rows()).toContain(40);
  for (let i = 0; i < 12; i++) {
    await scroll(sheet.scrollTop - 120);
    most = Math.max(most, rows().length);
  }
  expect(rows()).toContain(1);
  expect(most).toBeLessThanOrEqual(15);
  // A scrollbar jump into a spacer restarts the rows there.
  await scroll(20 * 40);
  expect(rows()).toContain(21);
  expect(rows().length).toBeLessThanOrEqual(15);
  // Off again with a new target: only the 17 rows around it, and no spacers.
  act(() =>
    root.render(createElement(PickerGrid, { ...all, whole: false, target: { row: 30, col: 0 } })),
  );
  await drain();
  expect(rows()[0]).toBeGreaterThanOrEqual(30 - 8);
  expect(rows().at(-1)).toBeLessThanOrEqual(30 + 8);
  expect(body.style.paddingBottom).toBe('');
});
