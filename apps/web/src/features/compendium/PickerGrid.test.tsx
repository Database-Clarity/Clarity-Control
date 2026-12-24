// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CompendiumSheet } from '@clarity/core';
import { PickerGrid } from './PickerGrid';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'],
  });
});
afterEach(() => {
  vi.useRealTimers();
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

/** Lets the grid's own tasks (a frame, then timers) run to completion. */
async function drain() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(16);
    for (let i = 0; i < 6; i++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(1);
    }
  });
}

/** A closed stage: the sheet has no size (display: none). */
let hidden = false;
afterEach(() => {
  hidden = false;
});

/**
 * Layout as the browser would give it: 40 px rows (or as given), a 20 px letters line, a 240 px
 * view. Row tops follow the mounted rows' order; scrollTop is the scroller's own.
 */
function layout(rowHeight: (row: number) => number = () => 40) {
  const letters = 20;
  const heightOf = (rows: Iterable<Element>) =>
    [...rows].reduce((sum, row) => sum + rowHeight(Number(row.getAttribute('data-row'))), 0);
  const scrollerOf = (node: Element) => node.closest<HTMLElement>('[data-picker-sheet]');
  const bodyOf = (node: Element) => scrollerOf(node)?.children[1] as HTMLElement | undefined;
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute('data-picker-sheet') && !hidden ? 240 : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    const scroller = scrollerOf(this);
    if (hidden) return 0;
    if (scroller && this === scroller.children[0]) return letters;
    const body = scroller && bodyOf(this);
    // The body's spacers (Whole tab) are its padding.
    const padding = (element: HTMLElement) =>
      (parseFloat(element.style.paddingTop) || 0) + (parseFloat(element.style.paddingBottom) || 0);
    if (body && this === body)
      return heightOf(this.querySelectorAll('tr')) + padding(this);
    if (body && this.parentElement === body) return heightOf(this.querySelectorAll('tr'));
    return 0;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const scroller = scrollerOf(this);
    if (hidden) return { top: 0, height: 0 } as DOMRect;
    if (!scroller || this === scroller) return { top: 0, height: 240 } as DOMRect;
    const body = bodyOf(this)!;
    const rows = [...body.querySelectorAll('tr')];
    const row = this.closest('tr');
    const index = row ? rows.indexOf(row) : 0;
    const spacer = parseFloat(body.style.paddingTop) || 0;
    const before = heightOf(rows.slice(0, index));
    const top = letters + (this === body ? 0 : spacer) + before - scroller.scrollTop;
    const height = this === body ? body.offsetHeight : row ? heightOf([row]) : 0;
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

it('opens empty, then mounts the target with the rows around it and centres it', async () => {
  layout();
  const { sheet, rows } = render();
  // The opening commit (the route into the Compendium tab) holds no band.
  expect(rows()).toEqual([]);
  expect(sheet.getAttribute('data-grid-filling')).toBe('true');
  await drain();
  expect(sheet.getAttribute('data-grid-filling')).toBe('false');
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

it('centres a target between tall rows above and short rows below', async () => {
  const heightOf = (row: number) => (row < 15 ? 120 : row > 15 ? 15 : 40);
  layout(heightOf);
  const { sheet, rows } = render();
  const body = sheet.children[1] as HTMLElement;
  // As a browser: no further than the end of the content.
  let scrolled = 0;
  Object.defineProperty(sheet, 'scrollTop', {
    get: () => scrolled,
    set: (value: number) => {
      scrolled = Math.max(0, Math.min(value, 20 + body.offsetHeight - 240));
    },
  });
  await drain();
  const before = rows().slice(0, rows().indexOf(15));
  const top = 20 + (parseFloat(body.style.paddingTop) || 0) - scrolled;
  expect(before.reduce((sum, row) => sum + heightOf(row), top)).toBe(20 + (220 - 40) / 2);
});

it('waits for the first paint of a desktop stage that opens, but not for a jump inside an open one', async () => {
  layout();
  const { host, sheet, rows, root, all } = render();
  // One timer's time: less than a frame.
  const tasks = () => act(async () => void (await vi.advanceTimersByTimeAsync(1)));
  await tasks();
  expect(rows()).toEqual([]);
  await drain();
  expect(rows()).toContain(15);
  const dialog = document.createElement('dialog');
  dialog.open = true;
  document.body.append(dialog);
  dialog.append(host);
  act(() => root.render(createElement(PickerGrid, { ...all, target: { row: 40 } })));
  await tasks();
  expect(rows()).toContain(40);
  expect(sheet.getAttribute('data-grid-filling')).toBe('false');
});

it('does not wait for the first paint of a phone stage', async () => {
  layout();
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 700px)' }));
  const { rows } = render();
  expect(rows()).toEqual([]);
  await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
  expect(rows()).toContain(15);
  vi.unstubAllGlobals();
});

it('fills in a few large parts: the rows around the target, the rest below, the rest above', async () => {
  layout();
  const { sheet } = render();
  // One record per commit that mounted rows: how many were there before it.
  const parts: number[] = [];
  const observer = new MutationObserver((records) =>
    parts.push(...records.map(({ oldValue }) => Number(oldValue))),
  );
  observer.observe(sheet, { attributeFilter: ['data-grid-bands'], attributeOldValue: true });
  await drain();
  observer.disconnect();
  // Six rows first, then one part per edge.
  expect(parts.slice(0, 2)).toEqual([0, 6]);
  expect(parts.length).toBeLessThanOrEqual(3);
  expect(sheet.getAttribute('data-grid-complete')).toBe('true');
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
  // Nothing of the old place stays while the new one is not centred yet.
  expect(rows()).toEqual([]);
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
      for (let i = 0; i < 4; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        await vi.advanceTimersByTimeAsync(0);
      }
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

/** How far the row's middle stands from the view's middle (px). */
function offMiddle(sheet: HTMLElement, rows: number[], row: number) {
  const body = sheet.children[1] as HTMLElement;
  const top = (parseFloat(body.style.paddingTop) || 0) + rows.indexOf(row) * 40 - sheet.scrollTop;
  return rows.includes(row) ? top + 20 - 110 : NaN;
}

it('centres a jump to a mounted row whose neighbours are not all mounted', async () => {
  layout();
  const { sheet, rows, root, all } = render({ target: { row: 20, col: 0 } });
  await drain();
  const mounted = rows();
  for (const row of [mounted[0]!, mounted.at(-1)!]) {
    act(() => root.render(createElement(PickerGrid, { ...all, target: { row, col: 0 } })));
    // At once, and still so when the rest has mounted.
    expect(sheet.getAttribute('data-grid-filling')).toBe('false');
    expect(offMiddle(sheet, rows(), row)).toBe(0);
    await drain();
    expect(offMiddle(sheet, rows(), row)).toBe(0);
    act(() => root.render(createElement(PickerGrid, { ...all, target: { row: 20, col: 0 } })));
    await drain();
  }
  root.unmount();
});

it.each([
  { whole: false, height: 20, end: 220 },
  { whole: true, height: 20, end: 220 },
  // The 17 rows do not fill the view.
  { whole: false, height: 10, end: 170 },
])(
  "shows a jump near the sheet's end where it stays (Whole tab $whole, $height px rows)",
  async ({ whole, height, end }) => {
    layout(() => height);
    const { sheet, rows, root, all } = render({ target: { row: 15, col: 0 }, whole });
    const body = sheet.children[1] as HTMLElement;
    // As a browser: no further than the end of the content.
    let scrolled = 0;
    const furthest = () => Math.max(0, 20 + body.offsetHeight - 240);
    Object.defineProperty(sheet, 'scrollTop', {
      get: () => Math.min(scrolled, furthest()),
      set: (value: number) => {
        scrolled = Math.max(0, Math.min(value, furthest()));
      },
    });
    await drain();
    const topOf = (row: number) =>
      (parseFloat(body.style.paddingTop) || 0) + rows().indexOf(row) * height - sheet.scrollTop;
    for (const row of [36, 38, 40]) {
      act(() => root.render(createElement(PickerGrid, { ...all, target: { row, col: 0 } })));
      // Up to the end of the fill's own task: what the first paint shows.
      while (sheet.getAttribute('data-grid-filling') === 'true')
        await act(async () => void (await vi.advanceTimersToNextTimerAsync()));
      const shown = topOf(row);
      // The sheet's last row stands at the view's lower edge, or under the rows above it.
      expect(shown + (40 - row + 1) * height).toBe(end);
      if (whole) expect(body.offsetHeight).toBe(40 * height);
      await drain();
      expect(topOf(row)).toBe(shown);
      act(() => root.render(createElement(PickerGrid, { ...all, target: { row: 5, col: 0 } })));
      await drain();
    }
    root.unmount();
  },
);

it('keeps a jump in Whole tab in the middle while rows of other heights mount around it', async () => {
  const heightOf = (row: number) => (row > 23 ? 200 : 20);
  layout(heightOf);
  const { sheet, rows, root } = render({ target: { row: 20, col: 0 }, whole: true });
  await drain();
  const body = sheet.children[1] as HTMLElement;
  const above = rows().slice(0, rows().indexOf(20));
  // The spacer above counts the rows not seen yet by the average of those seen.
  const top = above.reduce((sum, row) => sum + heightOf(row), parseFloat(body.style.paddingTop));
  expect(Math.round(top - sheet.scrollTop)).toBe((220 - 20) / 2);
  root.unmount();
});

it('shows a jump in the middle when it closed right after it and opens again', async () => {
  layout();
  const observers: (() => void)[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        observers.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  const { sheet, rows, root, all } = render({ target: { row: 20, col: 0 } });
  await drain();
  const writes = vi.fn();
  // One that still has to mount, and one that is mounted already.
  for (const row of [34, 31]) {
    act(() => root.render(createElement(PickerGrid, { ...all, target: { row, col: 0 } })));
    hidden = true;
    let kept = sheet.scrollTop;
    Object.defineProperty(sheet, 'scrollTop', {
      configurable: true,
      get: () => kept,
      set: (value: number) => {
        if (hidden) writes(value);
        kept = value;
      },
    });
    await drain();
    hidden = false;
    act(() => observers.forEach((callback) => callback()));
    await drain();
    expect(offMiddle(sheet, rows(), row)).toBe(0);
  }
  // Writing it while closed would lose the place the browser keeps.
  expect(writes).not.toHaveBeenCalled();
  root.unmount();
  vi.unstubAllGlobals();
});

it('closes Whole tab while hidden and reopens on the rows around the cursor, every time', async () => {
  layout();
  // The sheet's observer: reports a size when the stage is shown again.
  const observers: (() => void)[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        observers.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  const cursor = { row: 25, col: 0 };
  const { sheet, rows, root, all } = render({ target: { row: 25, col: 0 }, cursor });
  await drain();
  const body = sheet.children[1] as HTMLElement;
  const onScreen = (row: number) => {
    const top =
      20 + (parseFloat(body.style.paddingTop) || 0) + rows().indexOf(row) * 40 - sheet.scrollTop;
    return rows().includes(row) && top >= 20 && top + 40 <= 240;
  };
  for (let round = 0; round < 2; round++) {
    // Whole tab on, then a scrollbar jump to the top: the cursor's rows are not mounted.
    act(() => root.render(createElement(PickerGrid, { ...all, cursor, whole: true })));
    await drain();
    sheet.scrollTop = 0;
    await act(async () => {
      sheet.dispatchEvent(new Event('scroll'));
      for (let i = 0; i < 4; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        await vi.advanceTimersByTimeAsync(0);
      }
    });
    expect(rows()).not.toContain(25);
    // Close (hidden): Whole tab off with a new target on the cursor, as the picker does.
    hidden = true;
    act(() =>
      root.render(
        createElement(PickerGrid, { ...all, cursor, whole: false, target: { ...cursor } }),
      ),
    );
    await drain();
    // Reopen: the sheet has a size again.
    hidden = false;
    act(() => observers.forEach((callback) => callback()));
    await drain();
    expect(rows().length).toBeLessThanOrEqual(17);
    expect(rows()).toContain(25);
    expect(body.style.paddingTop).toBe('');
    expect(body.style.paddingBottom).toBe('');
    expect(body.offsetHeight).toBeLessThanOrEqual(17 * 40);
    expect(onScreen(25)).toBe(true);
    expect(sheet.querySelector('td[data-cursor]')?.getAttribute('data-cell')).toBe('25:0');
  }
  vi.unstubAllGlobals();
});

it('moves the cursor a page in Whole tab onto rows not mounted yet, both directions', async () => {
  layout();
  Element.prototype.scrollIntoView = vi.fn();
  // The row under a point, from the mocked layout; a spacer has none.
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: (_x: number, y: number) =>
      [...document.querySelectorAll('[data-picker-sheet] tbody tr')].find((row) => {
        const { top } = row.getBoundingClientRect();
        return y >= top && y < top + 40;
      }) ?? document.querySelector('[data-picker-sheet]'),
  });
  const start = { row: 40, col: 0 };
  const { sheet, rows, root, all, handlers } = render({ whole: true, target: start, cursor: start });
  await drain();
  const body = sheet.children[1] as HTMLElement;
  let props = { ...all, whole: true, target: start, cursor: start };
  const page = async (key: string) => {
    act(() => sheet.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
    // The row now at the view's top (under the letters line), in tab rows of 40 px.
    const want = Math.floor((sheet.scrollTop + 4) / 40) + 1;
    const [position, remount] = handlers.onCursor.mock.calls.at(-1)!;
    expect(position).toEqual({ row: want, col: 0 });
    // As the picker: the cursor, and a new target when its rows are not mounted.
    props = { ...props, cursor: position, ...(remount ? { target: { ...position } } : {}) };
    act(() => root.render(createElement(PickerGrid, props)));
    await drain();
    const top =
      20 + (parseFloat(body.style.paddingTop) || 0) + rows().indexOf(want) * 40 - sheet.scrollTop;
    // In view below the letters line (a mounted row is brought fully in by scrollIntoView).
    expect(rows()).toContain(want);
    expect(top + 40).toBeGreaterThan(20);
    expect(top).toBeLessThan(240);
    expect(sheet.querySelector('td[data-cursor]')?.getAttribute('data-cell')).toBe(`${want}:0`);
    return !!remount;
  };
  const unmounted: boolean[] = [];
  for (let i = 0; i < 4; i++) unmounted.push(await page('PageUp'));
  for (let i = 0; i < 4; i++) unmounted.push(await page('PageDown'));
  // Some pages landed on rows that were not mounted, in each direction.
  expect(unmounted.slice(0, 4)).toContain(true);
  expect(unmounted.slice(4)).toContain(true);
  delete (document as { elementFromPoint?: unknown }).elementFromPoint;
});

it.each([false, true])(
  'pages across an empty row in a sparse column (Whole tab: %s)',
  async (whole) => {
    layout();
    Element.prototype.scrollIntoView = vi.fn();
    const sparse = {
      ...tab,
      rows: tab.rows.slice(0, 1),
      grid: tab
        .grid!.filter(({ row, col }) => (row === 1 || col === 1) && row !== 7)
        .map((cell) => (cell.row === 8 ? { ...cell, colSpan: 2 } : cell)),
    };
    let destination = 7;
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => document.querySelector(`tr[data-row="${destination}"]`),
    });
    try {
      const start = { row: 1, col: 0 };
      const { sheet, root, all, handlers } = render({
        tab: sparse,
        widths: [8, 30, 12],
        target: start,
        cursor: start,
        whole,
      });
      await drain();
      const page = async (key: string, row: number) => {
        act(() => sheet.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
        const position = { row, col: 1 };
        expect(handlers.onCursor).toHaveBeenLastCalledWith(position, false);
        act(() => root.render(createElement(PickerGrid, { ...all, cursor: position })));
        await drain();
        expect(sheet.querySelector('td[data-cursor]')?.getAttribute('data-cell')).toBe(`${row}:1`);
      };
      await page('PageDown', 8);
      destination = 1;
      await page('PageUp', 1);
    } finally {
      delete (document as { elementFromPoint?: unknown }).elementFromPoint;
    }
  },
);
