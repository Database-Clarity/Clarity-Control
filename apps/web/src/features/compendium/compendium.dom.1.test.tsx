// @vitest-environment jsdom
import shipped from './approved-guidance.v1.json';
import mindspun from './fixtures/mindspun-current.json';
import { act, createElement, Fragment, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompendiumCell, CompendiumRun, CompendiumSheet, Tooltip } from '@clarity/core';
import { guidedFixture } from '../../../test/guided-fixture';
import { useAuthStore } from '../../stores/auth';
import { type EditorData, useDataStore } from '../../stores/data';
import { useCompendiumStore } from './store';
import { PickerGrid } from './PickerGrid';
import { CompendiumDetail } from './CompendiumDetail';
import { matchLocation } from './sourceLocation';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { CompendiumDiff } from './CompendiumDiff';
import { CompendiumPanel } from './CompendiumPanel';
import { useCompendiumCount } from './CompendiumBadge';
import { lineAlign, projectCompendiumDiff, splitLines, styleChanges } from './compendiumDiffProjection';
import { CompendiumPaneSkeleton, rememberPaneSkeleton } from './CompendiumPaneSkeleton';
import { FinderSheetCloseContext } from '../navigation/FinderSheetContext';
import { CompendiumQueue } from './CompendiumQueue';
import { emptyCounts, useCompendiumQueueStore } from './queueStore';
import { buildQueue } from './queueView';
import type { QueueRow } from './queueRows';
import { LazyCompendiumTab } from './LazyCompendiumTab';
import { PickerStage } from './PickerStage';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Multiline, RichCell, runStyle } from './RichCell';
import { createSettingsStore, deviceKey, useSettingsStore } from '../../stores/settings';
import { memoryStorage } from '../../stores/settings.testSupport';

describe("Compendium.newlines", () => {
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });


const TEXT = 'line1\nline2\n\nline4';

const cellOf = (text: string): CompendiumCell => ({ plain: text, runs: [{ text }] });

const guided = () => guidedFixture((i) => `Mechanics ${i}\n${TEXT}`);

const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function mount(node: React.ReactElement) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return host;
}

/** Wrappers flagged multiline (pre-wrap via RichCell.module.scss) whose text keeps TEXT verbatim. */
const multiline = (root: ParentNode, within = '*') =>
  [...root.querySelectorAll<HTMLElement>(`${within} [data-multiline]`)].filter((node) =>
    node.textContent?.includes(TEXT),
  );

const click = async (host: HTMLElement, text: string) => {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text));
  if (!button) throw new Error(`No button: ${text}`);
  await act(async () => button.click());
};


describe('compendium newline preservation per surface', () => {
  it('diff: the key line appears only when the cell differs', async () => {
    const same = await mount(
      createElement(CompendiumDiff, { before: cellOf(TEXT), after: cellOf(TEXT), mode: 'changes' }),
    );
    expect(same.querySelector('[data-multiline]')?.textContent).toBe(TEXT);
    expect(same.textContent).not.toContain('Before → After');
    expect(same.textContent).not.toContain('Aa style changed');
    const changed = await mount(
      createElement(CompendiumDiff, {
        before: cellOf(TEXT),
        after: cellOf(`${TEXT} changed`),
        mode: 'changes',
      }),
    );
    const key = changed.querySelector('p')?.textContent;
    expect(key).toContain('Before → After');
    expect(key).toContain('Aa style changed');
  });
  it('diff: inline mode and BOTH side-by-side panes keep exact multiline text', async () => {
    const before = cellOf(TEXT);
    const after = cellOf('line1\nline2\n\nline4 changed');
    const host = await mount(createElement(CompendiumDiff, { before, after }));
    expect(host.querySelector('[data-multiline]')).not.toBeNull();
    await click(host, 'Before / After');
    const panes = [...host.querySelectorAll('section section')];
    const snapshot = panes.find((pane) => pane.querySelector('h4')?.textContent === 'Snapshot')!;
    const current = panes.find((pane) => pane.querySelector('h4')?.textContent === 'Current')!;
    expect(snapshot.querySelector('[data-multiline]')?.textContent).toBe(TEXT);
    expect(current.querySelector('[data-multiline]')?.textContent).toBe(after.plain);
  });

  it('CompendiumPanel keeps breaks for the saved snapshot', async () => {
    const tooltip = {
      hash: 5,
      text: {},
      associated: [],
      compendium: {
        gid: 'g1',
        rowKey: 'Name',
        section: '',
        snapshotAt: '2026-11-01T00:00:00Z',
        snapshot: cellOf(TEXT),
      },
    } as unknown as Tooltip;
    useAuthStore.setState({ user: null });
    useDataStore.setState({ data: null });
    useCompendiumStore.setState({ data: { fetchedAt: '2026-11-01T00:00:00Z', tabs: [] } });
    const host = await mount(
      createElement(MemoryRouter, null, createElement(CompendiumPanel, { base: tooltip })),
    );
    expect(multiline(host)).toHaveLength(1);
  });

  it('the picker sheet preserves line breaks', async () => {
    const tab = {
      gid: 'g1',
      name: 'Tab',
      rows: [],
      grid: [
        { row: 1, col: 0, cell: cellOf('Anchor') },
        { row: 1, col: 1, cell: cellOf(TEXT) },
      ],
    } as unknown as CompendiumSheet;
    const host = await mount(
      createElement(PickerGrid, {
        tab,
        widths: [8, 30],
        gutter: 2.75,
        wide: false,
        target: { row: 1 },
        anchor: { row: 1, col: 0 },
        cells: [],
        label: 'Tab sheet',
        onCell: vi.fn(),
        onCursor: vi.fn(),
        onKey: vi.fn(),
      }),
    );
    expect(multiline(host, 'table').some((node) => node.textContent === TEXT)).toBe(true);
  });

  it('CompendiumDetail keeps breaks in candidate cells and lazily opened nearby cells', async () => {
    const f = guided();
    const match = f.proposals.get(100)!.match!;
    match.tab.grid = [{ row: match.row.rowIndex, col: 1, cell: cellOf(TEXT) }] as never;
    const compact = { ...match, tab: { ...match.tab, grid: undefined, rows: [] } };
    const host = await mount(
      createElement(
        MemoryRouter,
        null,
        createElement(CompendiumDetail, {
          row: { hash: 100, name: 'Sample 100', category: 'weapon-trait', kind: 'proposal' },
          categoryLabel: 'Traits',
          manifest: [],
          currentText: TEXT,
          blocks: [
            {
              id: 'proposal',
              origin: 'proposal',
              match: compact,
              location: matchLocation(compact, f.source),
            },
          ],
          highlight: 0,
          onHighlight: vi.fn(),
          source: f.source,
        }),
      ),
    );
    expect(multiline(host)).toHaveLength(1);
    await act(async () => {
      const details = host.querySelector('details')!;
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    expect(multiline(host)).toHaveLength(2);
  });
});
});

describe("CompendiumBadge.loads", () => {
const original = { compendium: useCompendiumStore.getState(), data: useDataStore.getState() };

let host: HTMLDivElement;

let root: Root;

const load = vi.fn<(force?: boolean) => Promise<void>>(async () => {});

function Probe({ loads }: { loads?: boolean }) {
  useCompendiumCount(loads);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  load.mockClear();
  useCompendiumStore.setState({ data: null, load });
  const data = { bundle: { tooltips: {} }, items: {}, aliases: {} } as unknown as EditorData;
  useDataStore.setState({ data, status: 'ready' });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  useCompendiumStore.setState(original.compendium);
  useDataStore.setState(original.data);
});


it('never loads or prefetches the live sheet when it may not (translators)', async () => {
  await act(async () => root.render(createElement(Probe, { loads: false })));
  await act(async () => vi.runAllTimers());
  expect(load).not.toHaveBeenCalled();
});


it('loads it for everyone else, as before', async () => {
  await act(async () => root.render(createElement(Probe)));
  await act(async () => vi.runAllTimers());
  expect(load).toHaveBeenCalled();
});
});

describe("CompendiumDiff.cases", () => {
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cell = (...runs: CompendiumRun[]): CompendiumCell => ({
  plain: runs.map((run) => run.text).join(''),
  runs,
});

const text = (plain: string) => cell({ text: plain });

const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

async function mount(before: CompendiumCell, after: CompendiumCell) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const render = async (
    b: CompendiumCell,
    a: CompendiumCell,
    mode: 'changes' | 'before-after' = 'changes',
  ) => {
    await act(async () =>
      root.render(createElement(CompendiumDiff, { before: b, after: a, mode })),
    );
  };
  await render(before, after);
  return { host, render };
}


it('uses the first qualifying new line instead of skipping to the most similar line', () => {
  const result = projectCompendiumDiff(
    text('one two three four\none two three six'),
    text('one two three FIVE\none two three four extra'),
  );
  expect(result.lines.map((line) => line.kind)).toEqual(['inline', 'inline']);
});


it('style descriptions are independent of previously visited whitespace patterns', () => {
  const first = styleChanges(
    cell({ text: 'a' }, { text: ' ' }),
    cell({ text: 'a', bold: true }, { text: ' ', italic: true }),
  );
  expect(first.map((change) => change.key)).toEqual(['bold']);
  const second = styleChanges(
    cell({ text: ' ' }, { text: 'b' }),
    cell({ text: ' ', bold: true }, { text: 'b', italic: true }),
  );
  expect(second.map((change) => change.key)).toEqual(['italic']);
});


it('an inline style marker retains the snapshot line, not just changed-style words', () => {
  const before = text('Alpha beta value');
  const after = cell({ text: 'Alpha', bold: true }, { text: ' beta values' });
  const line = projectCompendiumDiff(before, after).lines[0];
  expect(line.kind).toBe('inline');
  if (line.kind !== 'block') expect(line.style?.before.plain).toBe(before.plain);
});


it('a removed line missing alignment inherits even if another old line stores alignment', () => {
  const before = cell({ text: 'Heading\n', textAlign: 'center' }, { text: 'Old words entirely' });
  const after = cell(
    { text: 'Heading\n', textAlign: 'center' },
    { text: 'Replacement text now', textAlign: 'right' },
  );
  const line = projectCompendiumDiff(before, after).lines[1];
  expect(line.kind).toBe('block');
  if (line.kind === 'block') expect(lineAlign(line.before[0])).toBe('right');
});


it('empty, removed-only, added-only, and one-line cells preserve their text', () => {
  expect(projectCompendiumDiff(text(''), text('')).lines).toMatchObject([
    { kind: 'equal', cell: { plain: '' } },
  ]);
  expect(projectCompendiumDiff(text('Old'), text('')).lines).toMatchObject([
    { kind: 'block', before: [{ plain: 'Old' }], after: [] },
  ]);
  expect(projectCompendiumDiff(text(''), text('New')).lines).toMatchObject([
    { kind: 'block', before: [], after: [{ plain: 'New' }] },
  ]);
  for (const plain of ['One', '\n', '\n\n', 'First\n\nLast\n']) {
    expect(
      splitLines(text(plain))
        .map((line) => line.plain)
        .join('\n'),
    ).toBe(plain);
  }
});


it('long lines, combining characters, and emoji are not lost or split', () => {
  const prefix = 'e\u0301 🛰️ '.repeat(1500);
  const before = text(prefix + 'old');
  const after = text(prefix + 'new');
  const result = projectCompendiumDiff(before, after);
  expect(result.lines).toHaveLength(1);
  const line = result.lines[0];
  expect(line.kind).toBe('inline');
  if (line.kind === 'inline') {
    expect(
      line.parts
        .filter((part) => part.kind !== 'removed')
        .map((part) => part.cell.plain)
        .join(''),
    ).toBe(after.plain);
    expect(
      line.parts
        .filter((part) => part.kind !== 'added')
        .map((part) => part.cell.plain)
        .join(''),
    ).toBe(before.plain);
  }
});


it('exactly 0.4 stays inline, and a larger changed-ink share becomes a block', () => {
  expect(projectCompendiumDiff(text('aaa bb'), text('aaa cc')).lines[0].kind).toBe('inline');
  expect(projectCompendiumDiff(text('aaa bbb'), text('aaa ccc')).lines[0].kind).toBe('block');
});


it('colour moves are character-aligned, and different signatures are not hoisted together', () => {
  const changes = styleChanges(
    cell({ text: 'Red', color: '#ff0000' }, { text: ' Blue', color: '#0000ff' }),
    cell({ text: 'Red', color: '#0000ff' }, { text: ' Blue', color: '#ff0000' }),
  );
  expect(changes).toEqual([
    { key: 'colour', from: '#ff0000', to: '#0000ff' },
    { key: 'colour', from: '#0000ff', to: '#ff0000' },
  ]);
  const before = text('A\nB\nC\nD');
  const after = cell({ text: 'A\nB\nC\n', sizePt: 7 }, { text: 'D', bold: true });
  const result = projectCompendiumDiff(before, after);
  expect(result.cellStyle).toBe('size: default → 7 (3 lines)');
  expect(result.lines.filter((line) => line.kind !== 'block' && line.style)).toHaveLength(1);
});


it('Mindspun has duplicate source lines in the old evidence, and neither side loses text', () => {
  const reference = shipped.categories['catalog:subclass-aspect'].references['262821318'];
  const before = reference.link.snapshot as CompendiumCell;
  const after = mindspun.cell as CompendiumCell;
  const first = 'Grapple Melee creates 3 Threadlings on hit.';
  expect(before.plain.split('\n').filter((line) => line === first)).toHaveLength(2);
  const result = projectCompendiumDiff(before, after);
  const oldText = result.lines
    .flatMap((line) =>
      line.kind === 'block'
        ? line.before.map((item) => item.plain)
        : line.kind === 'equal'
          ? [line.cell.plain]
          : [
              line.parts
                .filter((part) => part.kind !== 'added')
                .map((part) => part.cell.plain)
                .join(''),
            ],
    )
    .join('\n');
  const newText = result.lines
    .flatMap((line) =>
      line.kind === 'block'
        ? line.after.map((item) => item.plain)
        : [line.kind === 'equal' ? line.cell.plain : line.after.plain],
    )
    .join('\n');
  expect(oldText).toBe(before.plain);
  expect(newText).toBe(after.plain);
});


it('fold boundaries, unfold/refold, focus, and owner changes reset correctly', async () => {
  const lines = (count: number, label: string) =>
    text(Array.from({ length: count }, (_, i) => label + i).join('\n'));
  const before = lines(7, 'old'),
    after = lines(8, 'new');
  const { host, render } = await mount(before, after);
  const button = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
  expect(button.textContent).toContain('5 more removed lines');
  expect(host.querySelectorAll('del > span')).toHaveLength(2);
  button.focus();
  await act(async () => button.click());
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelectorAll('del > span')).toHaveLength(7);
  expect(document.activeElement).toBe(button);
  await act(async () => button.click());
  expect(host.querySelectorAll('del > span')).toHaveLength(2);
  await act(async () => button.click());
  await render(lines(7, 'other old'), lines(8, 'other new'));
  expect(host.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false');
  await render(before, after);
  expect(host.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false');
  await render(lines(6, 'six old'), after);
  expect(host.querySelector('button[aria-expanded]')).toBeNull();
});


it('marker hover, focus, click, Enter activation, Esc, blur, and entry changes are isolated', async () => {
  const before = text('Style marker line');
  const after = cell({ text: before.plain, bold: true });
  const { host, render } = await mount(before, after);
  const button = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
  const expanded = () => button.getAttribute('aria-expanded');
  vi.useFakeTimers();
  try {
    await act(async () => button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(expanded()).toBe('true');
    await act(async () =>
      button.dispatchEvent(
        new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }),
      ),
    );
    // A short grace lets the pointer cross the gap into the detail, then it closes.
    expect(expanded()).toBe('true');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });
    expect(expanded()).toBe('false');
  } finally {
    vi.useRealTimers();
  }
  await act(async () => button.focus());
  expect(expanded()).toBe('true');
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  await act(async () => button.dispatchEvent(escape));
  expect(expanded()).toBe('false');
  // A host native dialog (Save's Compendium check) cancels on Escape's default action: the
  // marker consumes this first Escape.
  expect(escape.defaultPrevented).toBe(true);
  // Native Enter-to-click activation is represented by click in jsdom.
  await act(async () => button.click());
  expect(expanded()).toBe('true');
  await act(async () => button.blur());
  expect(expanded()).toBe('false');
  await act(async () => button.click());
  await render(text('Other marker line'), cell({ text: 'Other marker line', italic: true }));
  expect(host.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false');
  await render(before, after, 'before-after');
  expect(host.querySelectorAll('h4')).toHaveLength(2);
  expect(host.querySelector('button[aria-expanded]')).toBeNull();
  await render(before, after);
  expect(host.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false');
});


it('opens scaled cell style details in the top layer and dismisses them with Escape', async () => {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover');
  const show = vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'showPopover', { configurable: true, value: show });
  try {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () =>
      root.render(
        createElement(CompendiumDiff, {
          before: text('Short style-only cell'),
          after: cell({ text: 'Short style-only cell', bold: true }),
          mode: 'changes',
          scale: 150,
        }),
      ),
    );
    const marker = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    await act(async () => marker.click());
    const detail = host.querySelector<HTMLElement>('[role=tooltip]')!;
    expect(show).toHaveBeenCalledOnce();
    expect(detail.getAttribute('popover')).toBe('manual');
    expect(detail.style.position).toBe('fixed');
    expect(detail.textContent).toContain('Snapshot:');
    await act(async () =>
      marker.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(marker.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('[popover]')).toBeNull();
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, 'showPopover', original);
    else Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
  }
});


it('a dismissal during the leave grace stays dismissed', async () => {
  vi.useFakeTimers();
  try {
    const before = text('Style marker line');
    const after = cell({ text: before.plain, bold: true });
    const { host } = await mount(before, after);
    const button = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    const expanded = () => button.getAttribute('aria-expanded');
    const hoverAndLeave = async () => {
      await act(async () => button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
      await act(async () =>
        button.dispatchEvent(
          new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }),
        ),
      );
    };
    const grace = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(160);
      });
    // Blur within the grace: the timer must not restore the focus it had when the pointer left.
    await act(async () => button.focus());
    await hoverAndLeave();
    await act(async () => button.blur());
    expect(expanded()).toBe('false');
    await grace();
    expect(expanded()).toBe('false');
    // Escape within the grace, focus kept: it stays closed.
    await act(async () => button.focus());
    await hoverAndLeave();
    await act(async () => {
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(expanded()).toBe('false');
    await grace();
    expect(expanded()).toBe('false');
  } finally {
    vi.useRealTimers();
  }
});


it('opens a hovered scaled cell style detail at the pointer, a focused one at the marker', async () => {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover');
  Object.defineProperty(HTMLElement.prototype, 'showPopover', {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: 1000,
  });
  // The cell and its scrollport are wide; everything else (the marker, the detail) is a point.
  const rects = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: HTMLElement) {
      const wide =
        this.hasAttribute('data-surface') || !!this.querySelector(':scope > [data-cell-scale]');
      return new DOMRect(0, 0, wide ? 1000 : 0, wide ? 800 : 0);
    });
  try {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () =>
      root.render(
        createElement(CompendiumDiff, {
          before: text('Short style-only cell'),
          after: cell({ text: 'Short style-only cell', bold: true }),
          mode: 'changes',
          scale: 150,
        }),
      ),
    );
    const marker = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    const at = { bubbles: true, relatedTarget: document.body, clientX: 100, clientY: 50 };
    await act(async () => {
      marker.dispatchEvent(new MouseEvent('pointerover', at));
      marker.dispatchEvent(new MouseEvent('mouseover', at));
    });
    const detail = () => host.querySelector<HTMLElement>('[role=tooltip]')!;
    // POINTER_OFFSET: left edge at the hotspot, 20px below it.
    expect([detail().style.left, detail().style.top]).toEqual(['100px', '70px']);
    // Pressed after the hover: it stays at the pointer.
    await act(async () => marker.focus());
    expect([detail().style.left, detail().style.top]).toEqual(['100px', '70px']);
    await act(async () => marker.blur());
    await act(async () => marker.focus());
    expect(detail().style.top).toBe('22px');
  } finally {
    rects.mockRestore();
    Reflect.deleteProperty(document.documentElement, 'clientWidth');
    if (original) Object.defineProperty(HTMLElement.prototype, 'showPopover', original);
    else Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
  }
});
});

describe("CompendiumPaneSkeleton", () => {
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cell = (text: string): CompendiumCell => ({ plain: text, runs: [{ text }] });

const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});


async function render(
  props: Partial<Parameters<typeof CompendiumPaneSkeleton>[0]> & { hash: number },
) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const { hash, ...rest } = props;
  await act(async () =>
    root.render(
      createElement(CompendiumPaneSkeleton, {
        base: { hash, text: {}, associated: [] } as unknown as Tooltip,
        link: undefined,
        draft: false,
        sourceFetchedAt: '2026-11-01T00:00:00Z',
        width: 384,
        scale: 100,
        remPx: 16,
        mode: 'changes',
        phone: false,
        canEdit: true,
        canReview: true,
        roomy: false,
        diffControl: createElement('span', { 'data-switch': true }),
        ...rest,
      }),
    ),
  );
  return host;
}

const legend = (host: HTMLElement) => host.querySelector('[class*="key"]');

const viewSwitch = (host: HTMLElement) => host.querySelector('[data-switch]');


describe('Compendium pane skeleton', () => {
  it('reserves the view switch for an unvisited match with approval evidence', async () => {
    const host = await render({ hash: 101, after: cell('Current'), expectComparison: true });
    expect(viewSwitch(host)).not.toBeNull();
    // Whether the cells differ is unknown before the row is compared: no legend guessed.
    expect(legend(host)).toBeNull();
  });

  it('shows the legend when the known cells differ, and not when they match', async () => {
    const differ = await render({ hash: 102, before: cell('Old'), after: cell('New') });
    expect(viewSwitch(differ)).not.toBeNull();
    expect(legend(differ)).not.toBeNull();
    const same = await render({ hash: 103, before: cell('Same'), after: cell('Same') });
    expect(viewSwitch(same)).not.toBeNull();
    expect(legend(same)).toBeNull();
  });

  it('remembers whether a painted entry differed', async () => {
    rememberPaneSkeleton(104, '2026-11-01T00:00:00Z', cell('Old'), cell('New'));
    rememberPaneSkeleton(105, '2026-11-01T00:00:00Z', cell('Same'), cell('Same'));
    expect(legend(await render({ hash: 104 }))).not.toBeNull();
    expect(legend(await render({ hash: 105 }))).toBeNull();
  });

  it('keeps the switch in the header when the pane is roomy', async () => {
    const host = await render({
      hash: 106,
      after: cell('Current'),
      expectComparison: true,
      roomy: true,
    });
    expect(viewSwitch(host)).toBeNull();
  });
});
});

describe("CompendiumQueue", () => {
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
});

describe("LazyCompendiumTab", () => {
it('loads on first mount and retries a failed chunk without losing the surrounding page', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const load = vi
    .fn<NonNullable<Parameters<typeof LazyCompendiumTab>[0]['load']>>()
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce({ default: () => <h1>Compendium</h1> });
  try {
    expect(load).not.toHaveBeenCalled();
    await act(async () =>
      root.render(
        <>
          <nav>Workspace</nav>
          <LazyCompendiumTab load={load} />
        </>,
      ),
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't load the Compendium tab",
    );
    expect(host.querySelector('nav')?.textContent).toBe('Workspace');
    await act(async () => host.querySelector('button')!.click());
    expect(load).toHaveBeenCalledTimes(2);
    expect(host.querySelector('h1')?.textContent).toBe('Compendium');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    error.mockRestore();
  }
});


it('renders an already loaded page in its first commit, with no loading fallback', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const load = vi.fn(async () => ({ default: () => <h1>Compendium</h1> }));
  try {
    await act(async () => root.render(<LazyCompendiumTab key="first" load={load} />));
    expect(host.querySelector('h1')).not.toBeNull();
    act(() => root.render(<LazyCompendiumTab key="second" load={load} />));
    // Synchronously after the reopen's commit: content, never the skeleton status.
    expect(host.querySelector('h1')?.textContent).toBe('Compendium');
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});
});

describe("PickerStage", () => {
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });


it('retains a closed picker without rendering intervening entries, then opens the current entry', async () => {
  const show = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  const close = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value() {
        this.setAttribute('open', '');
      },
    },
    close: {
      configurable: true,
      value() {
        this.removeAttribute('open');
      },
    },
  });
  const rendered = vi.fn();
  function Content({ entry }: { entry: string }) {
    const [selected, select] = useState(false);
    rendered(entry);
    return (
      <button onClick={() => select(true)}>
        {entry}: {selected ? 'selected' : 'unselected'}
      </button>
    );
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = (open: boolean, entry: string) =>
    act(async () => {
      root.render(
        <PickerStage open={open} onBack={() => undefined}>
          <Content key={entry} entry={entry} />
        </PickerStage>,
      );
    });
  try {
    await render(true, 'A');
    await act(async () => document.querySelector<HTMLButtonElement>('dialog button')!.click());
    expect(document.querySelector('dialog')?.textContent).toContain('A: selected');
    rendered.mockClear();
    await render(false, 'B');
    await render(false, 'C');
    expect(rendered).not.toHaveBeenCalled();
    expect(document.querySelector('dialog')?.hasAttribute('open')).toBe(false);
    await render(true, 'A');
    expect(document.querySelector('dialog')?.textContent).toContain('A: selected');
    await render(false, 'B');
    await render(true, 'C');
    expect(document.querySelector('dialog')?.textContent).toContain('C: unselected');
    expect(document.querySelector('dialog')?.textContent).not.toContain('A:');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    if (show) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', show);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    if (close) Object.defineProperty(HTMLDialogElement.prototype, 'close', close);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
  }
});
});

describe("RichCell", () => {
const cell = (...texts: string[]): CompendiumCell =>
  ({
    plain: texts.join(''),
    runs: texts.map((text, i) => ({ text, bold: i === 1, color: i === 1 ? '#ff0000' : undefined })),
  }) as CompendiumCell;

const TEXT = 'line1\nline2\n\nline4';


function render(node: React.ReactElement) {
  const host = document.createElement('div');
  document.body.append(host);
  act(() => createRoot(host).render(node));
  return host;
}


describe('compendium newlines', () => {
  it('keeps the multiline white-space rule in the shared stylesheet', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'apps/web/src/features/compendium/RichCell.module.scss'),
      'utf8',
    );
    expect(css).toMatch(/\.multiline\s*{[^}]*white-space:\s*pre-wrap/);
    expect(css).toMatch(/overflow-wrap:\s*anywhere/);
  });
  it('RichCell wraps runs so newlines survive, styling kept', () => {
    const host = render(createElement(RichCell, { cell: cell('line1\nline2', '\n\nline4') }));
    const wrapper = host.querySelector('[data-multiline]')!;
    expect(wrapper.textContent).toBe(TEXT);
    expect(
      wrapper.querySelector<HTMLElement>('span[style*="bold"], span[style*="700"]'),
    ).not.toBeNull();
  });
  it('Multiline wraps plain picker text (buttons/list rows)', () => {
    const host = render(createElement('button', null, createElement(Multiline, null, TEXT)));
    expect(host.querySelector('button [data-multiline]')!.textContent).toBe(TEXT);
  });
  it('preserves link destinations and formatting boundaries across sheet fragments', () => {
    const value: CompendiumCell = {
      plain: 'One two\n\nthree four',
      runs: [
        { text: 'One ', bold: true, href: 'https://example.com/one' },
        { text: 'two', bold: true, href: 'https://example.com/one' },
        { text: '\n\n' },
        { text: '', italic: true },
        { text: 'three', italic: true, href: 'https://example.com/three' },
        { text: ' four', bold: true },
      ],
    };
    const host = render(createElement(RichCell, { cell: value }));
    expect(host.textContent).toBe(value.plain);
    expect(host.querySelector('a[href="https://example.com/one"]')?.textContent).toBe('One two');
    expect(host.querySelector('a[href="https://example.com/three"]')?.textContent).toBe('three');
    expect(
      host.querySelector<HTMLElement>('a[href="https://example.com/three"] span')?.style.fontStyle,
    ).toBe('italic');
    expect(
      [...host.querySelectorAll<HTMLElement>('span')].some(
        (span) => span.textContent === ' four' && span.style.fontWeight === '700',
      ),
    ).toBe(true);
    const unlinked = render(createElement(RichCell, { cell: value, links: false }));
    expect(unlinked.textContent).toBe(value.plain);
    expect(unlinked.querySelector('a')).toBeNull();
  });
  it('CompendiumDiff renders both sides through the multiline wrapper', () => {
    const host = render(
      createElement(CompendiumDiff, {
        before: cell('line1\nline2\n\nline4'),
        after: cell('line1\nline2\n\nline5'),
      }),
    );
    const wrappers = [...host.querySelectorAll('[data-multiline]')];
    expect(wrappers.length).toBeGreaterThan(0);
    expect(host.textContent).toContain('line1\nline2\n\nline');
  });
});


describe('alignment and diff preference', () => {
  beforeEach(() => useSettingsStore.getState().remember({ compendiumDiff: 'changes' }));
  const aligned = (text: string, textAlign: 'center' | 'right' = 'center'): CompendiumCell => ({
    plain: text,
    runs: [{ text, textAlign, bold: true }],
  });
  it('lays out mixed source lines with their own alignment and exact newlines', () => {
    const value: CompendiumCell = {
      plain: 'Centre\n\nRight',
      runs: [
        { text: 'Centre\n\n', textAlign: 'center', bold: true },
        { text: 'Right', textAlign: 'right', italic: true },
      ],
    };
    const host = render(createElement(RichCell, { cell: value }));
    expect(host.textContent).toBe(value.plain);
    const blocks = [...host.querySelectorAll<HTMLElement>('[style*="text-align"]')];
    expect(blocks.find((el) => el.textContent?.includes('Centre'))?.style.textAlign).toBe('center');
    expect(blocks.find((el) => el.textContent?.includes('Right'))?.style.textAlign).toBe('right');
    expect(blocks.find((el) => el.textContent?.includes('Centre'))?.textContent).toContain(
      'Centre\n\n',
    );
  });
  it('keeps diff words inline inside aligned lines and updates all mounted comparisons', () => {
    const props = { before: aligned('One\nold'), after: aligned('One\nnew', 'right') };
    const host = render(
      createElement(
        'div',
        null,
        createElement(CompendiumDiff, props),
        createElement(CompendiumDiff, props),
      ),
    );
    expect(host.querySelector('ins')?.textContent).toBe('new');
    expect(host.querySelector('ins')?.closest('[data-multiline]')).not.toBeNull();
    expect(host.querySelector<HTMLElement>('[style*="text-align"]')?.style.textAlign).toBe('right');
    const button = [...host.querySelectorAll('button')].find(
      (el) => el.textContent === 'Before / After',
    )!;
    act(() => button.click());
    expect(host.querySelectorAll('h4')).toHaveLength(4);
    expect(
      [...host.querySelectorAll('button[aria-pressed="true"]')].every(
        (el) => el.textContent === 'Before / After',
      ),
    ).toBe(true);
    act(() =>
      [...host.querySelectorAll('button')].find((el) => el.textContent === 'Changes')!.click(),
    );
    expect(host.querySelectorAll('h4')).toHaveLength(0);
  });
  it('remembers the choice after reload without creating synced changes', () => {
    const { storage, values } = memoryStorage();
    const store = createSettingsStore({ storage, syncEnabled: false });
    store.getState().remember({ compendiumDiff: 'before-after' });
    expect(JSON.parse(values.get(deviceKey)!).remembered.compendiumDiff).toBe('before-after');
    expect(
      createSettingsStore({ storage, syncEnabled: false }).getState().device.remembered
        .compendiumDiff,
    ).toBe('before-after');
    expect(store.getState().pending).toEqual([]);
  });
});


it('lets editor excerpts scale explicit run fonts, defaulting other consumers to their source size', () => {
  expect(runStyle({ text: 'Sized', sizePt: 12 }).fontSize).toBe(
    'calc(12pt * var(--cell-scale, 1))',
  );
  expect(runStyle({ text: 'Inherited' }).fontSize).toBeUndefined();
});
});
