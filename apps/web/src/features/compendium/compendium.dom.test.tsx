// @vitest-environment jsdom
import shipped from './approved-guidance.v1.json';
import mindspun from './fixtures/mindspun-current.json';
import multipartSource from './fixtures/multipart-review.json';
import * as projection from './compendiumDiffProjection';
import { lineAlign, projectCompendiumDiff, splitLines, styleChanges } from './compendiumDiffProjection';
import * as cache from './compendiumDiffCache';
import { preparedLines } from './compendiumDiffCache';
import { act, Component, createElement, Fragment, type ReactNode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { combineCompendiumMatches, type CompendiumCell, compendiumDataSchema, type CompendiumGridCell, type CompendiumRun, type CompendiumSheet, selectCompendiumCells, snapshotCompendium, type Tooltip } from '@clarity/core';
import { guidedFixture } from '../../../test/guided-fixture';
import { useAuthStore } from '../../stores/auth';
import { type EditorData, useDataStore } from '../../stores/data';
import { useCompendiumStore } from './store';
import { PickerGrid } from './PickerGrid';
import { CompendiumDetail } from './CompendiumDetail';
import { linkLocation, matchLocation, sourceHref } from './sourceLocation';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { CompendiumDiff } from './CompendiumDiff';
import { CompendiumPanel } from './CompendiumPanel';
import { useCompendiumCount } from './CompendiumBadge';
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
import { useMarksStore } from '../marks/store';
import { EarlierChoices } from './SharedDecisionNotices';
import { useSharedSaves } from './sharedDecisions';
import { renderToStaticMarkup } from 'react-dom/server';
import { SourceRef } from './SourceRef';
import { pickerCellHtml, pickerGridHtml } from './pickerGridMarkup';
import { pickerIdleScheduler, pickerRowDetail, pickerRows, warmPickerRowIndexes } from './pickerRows';
import { isPickerSeparator, pickerSeparatorLabelRow } from './pickerSeparators';
import { pickerBands } from './pickerBands';
import { confirmCompendiumSelection } from './selection';
import { emptyProgress, reviewStorageKey, sourceFingerprint } from './reviewProgress';
import { notifyCompendiumInputs } from './inputEvents';
import { bundleUrl } from '../../services/bundle';
import { compendiumDataUrl } from '../../services/compendium';
import { useGuidance } from './useGuidance';
import { usePreparedPaneDiff } from './usePreparedPaneDiff';
import { guidedDecisions, guidedRevision } from './guidedDecisions';
import { proposalFor } from './rapidReview';
import { loadManifestFacts } from './manifestFacts';
import { reviewCategories } from './reviewCategories';
import { reviewQueue } from './reviewQueue';
import { sampleReference } from './sampleReferences';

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


const mounted: { root: Root; host: HTMLElement }[] = [];
function render(node: React.ReactElement) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  act(() => root.render(node));
  return host;
}
// Unmount between tests so these roots do not stay subscribed into the sections after this one.
afterEach(() => {
  for (const { root, host } of mounted.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
});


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

describe("SharedDecisionNotices", () => {
it('leaves earlier choices that now have a match unticked, and saves only the ticked ones', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  // Saving stays in flight: what is sent is what is pending.
  useMarksStore.setState({ writable: true, save: () => new Promise(() => {}) });
  useSharedSaves.setState({ pending: new Map(), error: null });
  const row = (hash: number, matches?: true): QueueRow => ({
    hash,
    name: `Entry ${hash}`,
    category: 'a',
    kind: 'not-needed',
    excluded: 'local',
    ...(matches ? { matches } : {}),
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  act(() =>
    root.render(
      <MemoryRouter>
        <EarlierChoices rows={[row(1), row(2, true), row(3)]} />
      </MemoryRouter>,
    ),
  );
  const boxes = [...host.querySelectorAll<HTMLInputElement>('input')];
  const save = host.querySelector('button')!;
  expect(boxes.map((box) => box.checked)).toEqual([true, false, true]);
  expect(host.textContent).toContain('matched now');
  expect(save.textContent).toBe('Save 2 earlier Not needed choices for everyone');
  act(() => boxes[0].click());
  act(() => boxes[2].click());
  expect(save.disabled).toBe(true);
  act(() => boxes[2].click());
  expect(save.textContent).toBe('Save 1 earlier Not needed choice for everyone');
  expect(useSharedSaves.getState().pending.size).toBe(0);
  act(() => save.click());
  expect([...useSharedSaves.getState().pending]).toEqual([[3, 'not-needed']]);
  act(() => root.unmount());
});
});


describe("SourceRef", () => {
const location = {
  tab: 'Armor Mods',
  section: 'Raid Specific',
  range: 'C12:E14, A20',
  gid: '77',
  label: 'Armor Mods · Raid Specific · C12:E14, A20',
  href: sourceHref('77', 'C12:E14'),
};


// The separators carry non-breaking spaces; compare plain text.
const text = (node: Element) => node.textContent!.split(String.fromCharCode(160)).join(' ');


function link(element: React.ReactElement) {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(element);
  return host.querySelector('a')!;
}


describe('SourceRef', () => {
  it('links the full label into the sheet in a new tab', () => {
    const a = link(<SourceRef location={location} />);
    expect(text(a)).toContain('Armor Mods · Raid Specific · C12:E14, A20');
    expect(a.getAttribute('href')).toBe(location.href);
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toContain('noopener');
  });

  it('keeps the full label in the title when it shows the tab only', () => {
    const a = link(<SourceRef location={location} show="tab" />);
    expect(a.querySelector('[aria-hidden], span')?.textContent).toBe('Armor Mods');
    expect(a.title).toContain(location.label);
  });

  it('says plainly when the position is unknown', () => {
    const a = link(<SourceRef location={linkLocation({ gid: '77' }, null)} />);
    expect(text(a)).toContain('Sheet tab · position unknown');
    expect(a.textContent).not.toContain('77');
    expect(a.getAttribute('href')).toBe(sourceHref('77'));
  });

  it('names the first of many regions and how many follow, never cutting an address', () => {
    const range = ['D36:M36', 'N35:N36', 'D40:M40', 'N39:N40', 'D44:M44'].join(', ');
    const many = { ...location, range, label: `Arc · ${range}` };
    const a = link(<SourceRef location={many} />);
    expect(text(a)).toContain('D36:M36 +4 more');
    expect(a.title).toContain(range);
    expect(a.querySelector('.sr-only')!.textContent).toContain(range);
  });
});
});


describe("pickerGridMarkup", () => {
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cell = (plain: string): CompendiumCell => ({ plain, runs: [{ text: plain }] });

function dom(html: string) {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host;
}

const markup = (html: string) => {
  const host = dom(html);
  // The picker has no editor scale. Compare the equivalent 1× font spelling
  // without changing text, escaping, alignment, other styles, or link markup.
  for (const element of host.querySelectorAll('[style]')) {
    element.setAttribute(
      'style',
      element
        .getAttribute('style')!
        .replace(/(\bfont-size:\s*)calc\(([\d.]+pt) \* var\(--cell-scale, 1\)\)/g, '$1$2'),
    );
  }
  return host.innerHTML;
};

describe('picker presentation without per-cell React reconciliation', () => {
  it('matches RichCell text, styles, alignment, and blank/trailing lines with inert links', () => {
    const samples: CompendiumCell[] = [
      cell('<script>&"\'\n\nEnd'),
      cell(''),
      {
        plain: 'first\n\nsecond\n',
        runs: [
          {
            text: 'first\n',
            color: '#ff0000',
            bold: true,
            textAlign: 'center',
            href: 'https://example.com',
          },
          {
            text: '\nsecond\n',
            italic: true,
            underline: true,
            strike: true,
            sizePt: 12,
            textAlign: 'right',
          },
        ],
      },
      {
        plain: 'ab',
        runs: [
          { text: 'a', bold: true },
          { text: 'b', bold: true },
        ],
      },
    ];
    for (const sample of samples) {
      const expected = renderToStaticMarkup(
        createElement(RichCell, { cell: sample, links: false }),
      );
      expect(markup(pickerCellHtml(sample))).toBe(markup(expected));
    }
  });
  it('escapes source text and labels, and never interpolates unsafe CSS or links', () => {
    const malicious: CompendiumCell = {
      plain: '"><img src=x onerror=alert(1)>',
      runs: [
        { text: '"><img src=x onerror=alert(1)>', color: 'red; background:url(https://evil)' },
      ],
    };
    const tab: CompendiumSheet = {
      gid: '1',
      name: '',
      rows: [],
      grid: [{ row: 1, col: 0, cell: malicious }],
    };
    const host = dom(`<table><tbody>${pickerGridHtml(tab, 1, 2, 1)}</tbody></table>`);
    expect(host.querySelector('img,script,a')).toBeNull();
    expect(host.querySelector('button')?.getAttribute('aria-label')).toBe(`A1: ${malicious.plain}`);
    expect(host.querySelector('button')?.textContent).toBe(malicious.plain);
    expect(host.innerHTML).not.toContain('background:url');
  });
  it('clips a 19-row merged cell at both window edges, and caches by the full window', () => {
    const tab: CompendiumSheet = {
      gid: '1',
      name: '',
      rows: [],
      grid: [{ row: 2, col: 0, rowSpan: 19, colSpan: 2, cell: cell('merged') }],
    };
    const host = dom(`<table><tbody>${pickerGridHtml(tab, 5, 15, 2)}</tbody></table>`);
    expect(host.querySelectorAll('td')).toHaveLength(1);
    expect(host.querySelector('td')?.rowSpan).toBe(11);
    expect(host.querySelector('td')?.colSpan).toBe(2);
    expect(
      dom(`<table>${pickerGridHtml(tab, 1, 9, 2)}</table>`).querySelectorAll('tr'),
    ).toHaveLength(9);
    expect(
      dom(`<table>${pickerGridHtml(tab, 1, 10, 2)}</table>`).querySelectorAll('tr'),
    ).toHaveLength(10);
  });
  it('delegates rich-run clicks and updates selection order without replacing the grid', async () => {
    const tab: CompendiumSheet = {
      gid: '1',
      name: '',
      rows: [],
      grid: [
        { row: 1, col: 0, cell: cell('anchor') },
        { row: 1, col: 1, cell: cell('description') },
      ],
    };
    const host = document.createElement('div'),
      root = createRoot(host),
      onCell = vi.fn();
    tab.grid!.push({ row: 1, col: 2, cell: cell('more') });
    const props = {
      ...{
        widths: [5, 5, 5],
        gutter: 2,
        wide: false,
        target: { row: 1 },
        label: 'Sheet',
        onCursor: vi.fn(),
        onKey: vi.fn(),
      },
      widths: [5, 5, 5],
      tab,
      anchor: { row: 1, col: 0 },
      onCell,
    };
    act(() => root.render(createElement(PickerGrid, { ...props, cells: [] })));
    await act(async () => {
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const button = host.querySelectorAll('tbody button')[1] as HTMLButtonElement;
    act(() => (button.querySelector('[data-multiline] span') as HTMLElement).click());
    expect(onCell).toHaveBeenCalledWith({ row: 1, col: 1 }, 'description');
    act(() => root.render(createElement(PickerGrid, { ...props, cells: [{ row: 1, col: 1 }] })));
    expect(host.querySelectorAll('tbody button')[1]).toBe(button);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    // One cell needs no order; two show theirs from an attribute, with no text node added.
    expect(button.hasAttribute('data-order')).toBe(false);
    act(() =>
      root.render(
        createElement(PickerGrid, {
          ...props,
          cells: [
            { row: 1, col: 2 },
            { row: 1, col: 1 },
          ],
        }),
      ),
    );
    expect(button.getAttribute('data-order')).toBe('2');
    expect(button.textContent).toBe('description');
    act(() => root.unmount());
  });
});
});


describe("pickerRows", () => {
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});


function idleQueue() {
  const callbacks = new Map<number, IdleRequestCallback>();
  const messages: (() => void)[] = [];
  let next = 0;
  vi.stubGlobal(
    'MessageChannel',
    class {
      port1 = { onmessage: undefined as (() => void) | undefined, close: vi.fn() };
      port2 = { postMessage: () => messages.push(() => this.port1.onmessage?.()), close: vi.fn() };
    },
  );
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
    callbacks.set(++next, callback);
    return next;
  });
  vi.stubGlobal('cancelIdleCallback', (id: number) => callbacks.delete(id));
  return {
    callbacks,
    run(timeRemaining = () => 50) {
      messages.splice(0).forEach((message) => message());
      const first = callbacks.entries().next().value;
      if (!first) return;
      const [id, callback] = first;
      callbacks.delete(id);
      callback({ didTimeout: false, timeRemaining });
    },
    drain() {
      let slices = 0;
      while ((messages.length || callbacks.size) && slices++ < 10_000) this.run();
      expect(callbacks.size).toBe(0);
      expect(messages.length).toBe(0);
      return slices;
    },
  };
}

const row = (name: string, rowIndex: number, section = 'Traits') => ({
  name,
  nameNorm: name.toLowerCase(),
  rowIndex,
  section,
  cell: { plain: 'Description', runs: [{ text: 'Description' }] },
});

const tab: CompendiumSheet = {
  gid: 'test',
  name: 'Test',
  rows: [
    row('Beta', 4, 'Alpha reference'),
    row('Alphabet', 3),
    row('Alpha', 10),
    row('A Alpha', 5),
    row('Alpha', 2),
  ],
};

it('shows all rows alphabetically and breaks duplicate-name ties by physical row', () => {
  const result = pickerRows(tab, 'weapon-trait', '', '');
  expect(result.rows.map((r) => r.rowIndex)).toEqual([5, 2, 10, 3, 4]);
  expect(result.exact.size).toBe(0);
});

it('promotes exact identifiers while retaining partial name and section search results', () => {
  const result = pickerRows(tab, 'weapon-trait', 'Alpha', '');
  expect(result.rows.map((r) => r.rowIndex)).toEqual([2, 10, 5, 3, 4]);
  expect([...result.exact].map((r) => r.rowIndex)).toEqual([2, 10]);
  expect(pickerRows(tab, 'weapon-trait', 'Alpha', 'Traits').rows.map((r) => r.rowIndex)).toEqual([
    2, 10, 5, 3,
  ]);
});

it('uses refreshed sheet names rather than an earlier source index', () => {
  const refreshed = {
    ...tab,
    rows: tab.rows.map((r) => (r.name === 'Alpha' ? { ...r, name: 'Gamma' } : r)),
  };
  expect(pickerRows(refreshed, 'weapon-trait', 'Gamma', '').rows.map((r) => r.rowIndex)).toEqual([
    2, 10,
  ]);
  expect(pickerRows(refreshed, 'weapon-trait', 'Alpha', '').exact.size).toBe(0);
});


it('computes only requested row fields and reuses them for the same source row', () => {
  const sectionRead = vi.fn(() => 'Traits');
  const sheetRow = {
    ...row('Écho', 1),
    get section() {
      return sectionRead();
    },
  };
  const details = pickerRowDetail(sheetRow);
  expect(details.name).toBe('echo');
  expect(details.identifiers).toEqual(['echo', 'echo']);
  expect(sectionRead).not.toHaveBeenCalled();
  expect(details.search).toBe('echo traits');
  expect(details.search).toBe('echo traits');
  expect(sectionRead).toHaveBeenCalledTimes(1);
  expect(pickerRowDetail(sheetRow)).toBe(details);
});


it('does not normalize unused fields when showing an unfiltered tab', () => {
  const sectionRead = vi.fn(() => 'Traits');
  const sheet = {
    ...tab,
    rows: [
      {
        ...row('Alpha', 1),
        get section() {
          return sectionRead();
        },
      },
    ],
  };
  expect(pickerRows(sheet, 'weapon-trait', '', '').rows).toEqual(sheet.rows);
  expect(sectionRead).not.toHaveBeenCalled();
});


it('uses real idle callbacks, yields through a message task, and respects a short deadline', () => {
  const queue = idleQueue();
  const work = vi.fn();
  const idle = pickerIdleScheduler(work);
  idle.schedule();
  expect(work).not.toHaveBeenCalled();
  queue.run(() => 1);
  expect(work).not.toHaveBeenCalled();
  queue.run();
  expect(work).toHaveBeenCalledOnce();
  idle.cancel();
});


it('keeps clock reads off input callbacks and pauses through editing and pending input', () => {
  vi.useFakeTimers();
  const queue = idleQueue();
  let pending = true;
  vi.stubGlobal('navigator', { scheduling: { isInputPending: () => pending } });
  const work = vi.fn();
  const idle = pickerIdleScheduler(work);
  idle.schedule();
  const clock = vi.spyOn(performance, 'now');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
  expect(clock).not.toHaveBeenCalled();
  queue.run();
  expect(work).not.toHaveBeenCalled();
  pending = false;
  const input = document.createElement('textarea');
  document.body.append(input);
  input.focus();
  vi.advanceTimersByTime(1000);
  queue.run();
  expect(work).not.toHaveBeenCalled();
  input.remove();
  vi.advanceTimersByTime(250);
  queue.run();
  expect(work).toHaveBeenCalledOnce();
  idle.cancel();
});


it('cancels idle work and keeps an on-demand fallback when workers are unavailable', () => {
  const queue = idleQueue();
  const work = vi.fn();
  const idle = pickerIdleScheduler(work);
  idle.schedule();
  idle.cancel();
  queue.drain();
  expect(work).not.toHaveBeenCalled();
  vi.stubGlobal('Worker', undefined);
  const sheet = { ...tab, rows: [...tab.rows] };
  const cancel = warmPickerRowIndexes([sheet]);
  queue.drain();
  expect(pickerRows(sheet, 'weapon-trait', 'Alpha', '').rows.map((r) => r.rowIndex)).toEqual([
    2, 10, 5, 3, 4,
  ]);
  cancel();
});


it('transfers bounded worker batches, installs off-thread fields during idle, and terminates on cancel', () => {
  const queue = idleQueue();
  const posts: { name: string; section?: string }[][] = [];
  const instances: FakeWorker[] = [];
  class FakeWorker {
    onmessage?: (event: MessageEvent) => void;
    onerror?: () => void;
    terminate = vi.fn();
    constructor() {
      instances.push(this);
    }
    postMessage(rows: { name: string; section?: string }[]) {
      posts.push(rows);
    }
  }
  vi.stubGlobal('Worker', FakeWorker);
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.05));
  const rows = Array.from({ length: 35 }, (_, i) => row(`Name ${i}`, i));
  const cancel = warmPickerRowIndexes([{ ...tab, rows }]);
  queue.drain();
  expect(posts).toHaveLength(1);
  expect(posts[0]).toHaveLength(16);
  instances[0].onmessage?.({
    data: posts[0].map(() => ({
      name: 'worker name',
      identifiers: ['worker identifier'],
      search: 'worker search',
    })),
  } as MessageEvent);
  expect(pickerRowDetail(rows[0]).name).toBe('name 0');
  queue.drain();
  expect(pickerRowDetail(rows[0]).name).toBe('worker name');
  expect(pickerRowDetail(rows[0]).identifiers).toEqual(['worker identifier']);
  expect(posts).toHaveLength(2);
  expect(posts[1]).toHaveLength(16);
  cancel();
  expect(instances[0].terminate).toHaveBeenCalledOnce();
});


it('the worker returns the same normalized names, identifiers, and section search text', async () => {
  const posted = vi.fn();
  const scope = {
    postMessage: posted,
    onmessage: undefined as ((event: MessageEvent) => void) | undefined,
  };
  vi.stubGlobal('self', scope);
  await import('./pickerRows.worker');
  scope.onmessage?.({
    data: [
      { name: 'Écho', section: 'Traits' },
      {
        name: 'Ignored',
        cached: { name: 'cached', identifiers: ['cached'], search: 'cached search' },
      },
    ],
  } as MessageEvent);
  expect(posted).toHaveBeenCalledWith([
    { name: 'echo', identifiers: ['echo', 'echo'], search: 'echo traits' },
    { name: 'cached', identifiers: ['cached'], search: 'cached search' },
  ]);
});
});


describe("pickerSeparators", () => {
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** Lets the grid's own band tasks (MessageChannel) run to completion. */
async function drainBands() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const entry = (text: string): CompendiumGridCell => ({
  row: 2,
  col: 1,
  rowSpan: 19,
  cell: { plain: text, background: '#123456', runs: [{ text, bold: true, color: '#abcdef' }] },
});

const sheet = (text: string): CompendiumSheet => ({
  gid: '1',
  name: 'Generic',
  rows: [],
  grid: [entry(text)],
});

const html = (text: string, first = 1, last = 20) => {
  const tab = sheet(text),
    host = document.createElement('div');
  host.innerHTML = pickerBands(tab, first, last)
    .map((band) => `<table><tbody>${pickerGridHtml(tab, band.first, band.last, 3)}</tbody></table>`)
    .join('');
  return host;
};

describe('separator spans do not couple row layout', () => {
  it.each(['', ' \n ', '-', '–', '—', '| · • _ = . --—'])(
    'splits %j without repeating rich content',
    (text) => {
      expect(isPickerSeparator(entry(text).cell)).toBe(true);
      const tab = sheet(text);
      expect(pickerBands(tab, 1, 10)).toEqual(
        Array.from({ length: 10 }, (_, index) => ({ first: index + 1, last: index + 1 })),
      );
      const host = html(text),
        pieces = [...host.querySelectorAll<HTMLTableCellElement>('td[data-separator]')];
      expect(pieces).toHaveLength(19);
      expect(
        pieces.every(
          (piece) =>
            piece.rowSpan === 1 && piece.colSpan === 1 && piece.style.backgroundColor === '',
        ),
      ).toBe(true);
      expect(pieces.filter((piece) => piece.dataset.start === 'true')).toHaveLength(1);
      expect(pieces.filter((piece) => piece.dataset.end === 'true')).toHaveLength(1);
      expect(pieces.map((piece) => piece.textContent).join('')).toBe(text);
      expect(host.querySelectorAll('[data-multiline]')).toHaveLength(1);
      if (text)
        expect(host.querySelector('[data-multiline] span')?.getAttribute('style')).toContain(
          'font-weight:700',
        );
      expect(pieces.every((piece) => piece.dataset.cell === '2:1')).toBe(true);
    },
  );
  it.each(['-5%', 'N/A', '123', '…', 'x-y'])('keeps meaningful %j as a native span', (text) => {
    const host = html(text);
    expect(isPickerSeparator(entry(text).cell)).toBe(false);
    expect(host.querySelectorAll('td[data-separator]')).toHaveLength(0);
    expect(host.querySelector<HTMLTableCellElement>('[data-cell="2:1"]')?.rowSpan).toBe(19);
  });
  it('places one label at the native alignment row of the whole tab', () => {
    const cell = entry('-');
    expect(pickerSeparatorLabelRow(cell, 1, 21, 'top')).toBe(2);
    expect(pickerSeparatorLabelRow(cell, 1, 21, 'middle')).toBe(11);
    expect(pickerSeparatorLabelRow(cell, 1, 21, 'bottom')).toBe(20);
    expect(pickerSeparatorLabelRow(cell, 5, 15)).toBe(5);
    expect(html('-', 1, 21).querySelectorAll('[data-multiline]')).toHaveLength(1);
    expect(html('-', 5, 15).querySelectorAll('[data-multiline]')).toHaveLength(0);
  });
  it('selects every piece using the original identity and relative offset', async () => {
    const tab = sheet('-'),
      rootHost = document.createElement('div'),
      root = createRoot(rootHost),
      onCell = vi.fn();
    tab.grid!.push({ row: 1, col: 0, cell: { plain: 'Anchor', runs: [{ text: 'Anchor' }] } });
    const offsets = [{ dRow: 1, dCol: 1 }];
    const match = {
      tab,
      row: {
        name: 'Anchor',
        nameNorm: 'anchor',
        rowIndex: 1,
        anchor: { row: 1, col: 0 },
        cell: selectCompendiumCells(tab, { row: 1, col: 0 }, offsets)!,
      },
      cells: offsets,
    };
    const data = { fetchedAt: '2026-11-04T00:00:00Z', tabs: [tab] };
    const savedBefore = confirmCompendiumSelection(match, data);
    expect(savedBefore?.cells).toEqual(offsets);
    const props = {
      ...{
        widths: [5, 5, 5],
        gutter: 2,
        wide: false,
        target: { row: 1 },
        label: 'Sheet',
        onCursor: vi.fn(),
        onKey: vi.fn(),
      },
      tab,
      anchor: { row: 1, col: 0 },
      onCell,
    };
    // The 17-row window from row 1 (rows 1-17: pieces on rows 2-17) mounts while the view has room.
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(1000);
    act(() => root.render(createElement(PickerGrid, { ...props, cells: [] })));
    await drainBands();
    const buttons = [...rootHost.querySelectorAll<HTMLButtonElement>('[data-separator] button')];
    expect(buttons).toHaveLength(16);
    for (const button of buttons) act(() => button.click());
    expect(onCell).toHaveBeenCalledTimes(16);
    expect(
      onCell.mock.calls.every(
        ([position, kind]) => position.row === 2 && position.col === 1 && kind === 'description',
      ),
    ).toBe(true);
    act(() => root.render(createElement(PickerGrid, { ...props, cells: [{ row: 2, col: 1 }] })));
    expect(buttons.every((button) => button.getAttribute('aria-pressed') === 'true')).toBe(true);
    expect(selectCompendiumCells(tab, props.anchor, [{ dRow: 1, dCol: 1 }])?.plain).toBe('-');
    expect(tab.grid![0].rowSpan).toBe(19);
    expect(confirmCompendiumSelection(match, data)).toEqual({
      ...savedBefore,
      snapshotAt: expect.any(String),
    });
    expect(rootHost.querySelectorAll('[data-separator] [data-order]')).toHaveLength(0);
    height.mockRestore();
    act(() => root.unmount());
  });
});
});


describe("storedInputs", () => {
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});


it('does no parsing or invalidation for unchanged focus, unrelated keys or selection-only updates', async () => {
  vi.stubEnv('DEV', false);
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null });
  const { storedInputs } = await import('./storedInputs');
  const scope = 'content-cache-test';
  const datasetScope = 'loopback-dataset';
  const key = reviewStorageKey(`${datasetScope}|read-only`);
  const store = storedInputs(scope, 'read-only', undefined, datasetScope);
  const listener = vi.fn();
  const unsubscribe = store.subscribe(listener);
  const first = store.getSnapshot();
  const parse = vi.spyOn(JSON, 'parse');
  try {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated-settings' }));
    expect(parse).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    values.set(key, JSON.stringify({ ...emptyProgress(), selected: 123, query: 'query' }));
    notifyCompendiumInputs(key);
    expect(store.getSnapshot()).toBe(first);
    expect(listener).not.toHaveBeenCalled();
    values.set(
      key,
      JSON.stringify({
        ...emptyProgress(),
        decisions: { 123: { kind: 'no-equivalent', fingerprint: 'source' } },
      }),
    );
    notifyCompendiumInputs(key);
    expect(store.getSnapshot()).not.toBe(first);
    expect(store.getSnapshot().progress.decisions[123].kind).toBe('no-equivalent');
    expect(listener).toHaveBeenCalledTimes(1);
    parse.mockClear();
    window.dispatchEvent(new Event('focus'));
    expect(parse).not.toHaveBeenCalled();
    expect(listener).toHaveBeenCalledTimes(1);
  } finally {
    unsubscribe();
    parse.mockRestore();
  }
});
});


describe('storedInputs after the API address changes', () => {
  const dataset = 'moved-dataset';
  const now = 'https://api.example';
  const at = (api: string, user?: number) => reviewStorageKey(`${dataset}|${api}`, user);
  const decided = (hash: number) =>
    JSON.stringify({
      ...emptyProgress(),
      decisions: { [hash]: { kind: 'no-equivalent', fingerprint: 'source' } },
    });
  async function decisionsAfter(stored: Record<string, string>, user: number, room = Infinity) {
    vi.resetModules();
    const values = new Map(Object.entries(stored));
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (value.length > room) throw new DOMException('Full', 'QuotaExceededError');
        values.set(key, value);
      },
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() {
        return values.size;
      },
    });
    const { storedInputs } = await import('./storedInputs');
    const { progress } = storedInputs('moved', now, user, dataset).getSnapshot();
    const { progressKey } = await import('./reviewProgress');
    return {
      decisions: Object.keys(progress.decisions),
      values,
      inUse: progressKey(dataset, now, user),
    };
  }
  afterEach(() => vi.unstubAllGlobals());

  it('keeps this account’s decisions, and only theirs', async () => {
    const stored = {
      [at('https://old.example', 2)]: decided(22),
      [at('read-only', 1)]: decided(99),
      [reviewStorageKey('other-dataset|https://old.example', 1)]: decided(98),
      [at('https://old.example', 1)]: decided(11),
    };
    const { decisions, values } = await decisionsAfter(stored, 1);
    expect(decisions).toEqual(['11']);
    expect(values.get(at('https://old.example', 1))).toBe(decided(11));
    expect((await decisionsAfter(stored, 3)).decisions).toEqual([]);
  });

  it('keeps using the earlier record while the copy does not fit, and copies it later', async () => {
    const earlier = at('https://old.example', 1);
    const full = await decisionsAfter({ [earlier]: decided(11) }, 1, 85);
    // The review page reads and writes this key, so a small view change cannot hide the decisions.
    expect(full).toMatchObject({ decisions: ['11'], inUse: earlier });
    expect(full.values.has(at(now, 1))).toBe(false);
    const later = await decisionsAfter(Object.fromEntries(full.values), 1);
    expect(later).toMatchObject({ decisions: ['11'], inUse: at(now, 1) });
  });

  it('chooses the fullest readable earlier record, whatever the storage order', async () => {
    const records = [
      [at('https://a.example', 1), JSON.stringify(emptyProgress())],
      [at('https://b.example', 1), '{broken'],
      [at('https://c.example', 1), decided(11)],
    ] as const;
    for (const stored of [records, [...records].reverse()])
      expect((await decisionsAfter(Object.fromEntries(stored), 1)).decisions).toEqual(['11']);
    expect(await decisionsAfter({ [records[1][0]]: '{broken' }, 1)).toMatchObject({
      decisions: [],
      inUse: at(now, 1),
    });
  });

  it('never replaces progress already stored for the new address', async () => {
    const stored = { [at('https://old.example', 1)]: decided(11), [at(now, 1)]: decided(12) };
    expect((await decisionsAfter(stored, 1)).decisions).toEqual(['12']);
  });
});


describe("useGuidance", () => {
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });


it.each([true, false])(
  'renews after an overlapping save finishes (success: %s)',
  async (success) => {
    const f = guidedFixture();
    const cache: Record<string, string> = {};
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => cache[key] ?? null,
      setItem: (key: string, value: string) => {
        cache[key] = value;
      },
      clear: () => {
        for (const key of Object.keys(cache)) delete cache[key];
      },
    });
    f.document.scope = `${bundleUrl}|${compendiumDataUrl}`;
    const key = `clarity-review-guidance:v1:${encodeURIComponent(f.document.scope)}`;
    localStorage.clear();
    localStorage.setItem(
      key,
      JSON.stringify({ document: f.document, revision: 'old', pending: true }),
    );
    let complete!: (value: Response) => void;
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.method === 'POST')
        return new Promise<Response>((resolve) => {
          complete = resolve;
        });
      return Response.json({ document: f.document, revision: 'old' });
    });
    vi.stubGlobal('fetch', request);
    let result!: ReturnType<typeof useGuidance>;
    function Probe({ enabled }: { enabled: boolean }) {
      result = useGuidance(f.categories, 'renewed', f.source, enabled);
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(createElement(Probe, { enabled: false })));
      let saving!: Promise<void>;
      await act(async () => {
        result.persistence.save(); // Explicit retry of the pending authored backup.
        saving = result.persistence.flush();
      });
      expect(result.saving).toBe(true);
      await act(async () => root.render(createElement(Probe, { enabled: true })));
      expect(result.document.baseline).toBe(f.baseline);
      await act(async () => {
        complete(
          success
            ? Response.json({ document: f.document, revision: 'saved' })
            : new Response('offline', { status: 503 }),
        );
        await saving;
      });
      expect(result.document.baseline).toBe('renewed');
      expect(result.renewalNotice).toBe('5 references carried over, 0 need re-check');
      expect(result.planningRevision).toBeGreaterThan(0);
      // The new baseline remains derived in memory until the next owner action.
      expect(Object.keys(cache).some((k) => k.startsWith(`${key}:pre-renewal:`))).toBe(false);
      expect(JSON.parse(localStorage.getItem(key)!).document.baseline).toBe(f.baseline);
    } finally {
      // Dispose cannot begin another network operation during teardown.
      request.mockResolvedValue(new Response('offline', { status: 503 }));
      await act(async () => root.unmount());
      localStorage.clear();
      vi.unstubAllGlobals();
    }
  },
);
});


describe("usePreparedPaneDiff", () => {
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cell = (plain: string): CompendiumCell => ({ plain, runs: [{ text: plain }] });

class FakeWorker {
  static instances: FakeWorker[] = [];
  requests: { id: number; before: CompendiumCell; after: CompendiumCell }[] = [];
  onmessage?: (event: { data: unknown }) => void;
  constructor() {
    FakeWorker.instances.push(this);
  }
  postMessage(request: FakeWorker['requests'][number]) {
    this.requests.push(request);
  }
  terminate() {}
  complete(index = this.requests.length - 1) {
    const request = this.requests[index];
    this.onmessage?.({
      data: {
        id: request.id,
        lines: projection.projectCompendiumDiff(request.before, request.after),
      },
    });
  }
}

let root: ReturnType<typeof createRoot> | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function View({
  before,
  after,
  paused,
}: {
  before?: CompendiumCell;
  after?: CompendiumCell;
  paused?: boolean;
}) {
  const prepared = usePreparedPaneDiff(before, after, 'changes', paused);
  return createElement(
    'output',
    { 'aria-busy': prepared.pending },
    prepared.pair?.after.plain ?? 'retained',
  );
}


it('does not prepare during stepping and resumes only the newest source pair', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const prepare = vi.spyOn(cache, 'prepareCompendiumDiff');
  const inspect = vi.spyOn(cache, 'hasPreparedDiff');
  const host = document.createElement('div');
  root = createRoot(host);
  const before = cell('Paused snapshot');
  await act(async () =>
    root!.render(
      createElement(View, { before, after: cell('Obsolete paused source'), paused: true }),
    ),
  );
  const after = cell('Newest paused source');
  await act(async () => root!.render(createElement(View, { before, after, paused: true })));
  expect(prepare).not.toHaveBeenCalled();
  expect(inspect).not.toHaveBeenCalled();
  await act(async () => root!.render(createElement(View, { before, after, paused: false })));
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(prepare.mock.calls[0][1]).toBe(after);
  await act(async () => FakeWorker.instances[0].complete());
  expect(host.textContent).toBe('Newest paused source');
});


it('prepares a late source reply without running its projection during render', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const project = vi.spyOn(projection, 'projectCompendiumDiff');
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(View)));
  await act(async () =>
    root!.render(
      createElement(View, { before: cell('Late saved A'), after: cell('Late current A') }),
    ),
  );
  expect(host.firstElementChild?.getAttribute('aria-busy')).toBe('true');
  expect(project).not.toHaveBeenCalled();
  await act(async () => FakeWorker.instances[0].complete());
  expect(host.firstElementChild?.getAttribute('aria-busy')).toBe('false');
  expect(host.textContent).toBe('Late current A');
});


it('never commits a superseded late reply', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const before = cell('Late saved B');
  await act(async () =>
    root!.render(createElement(View, { before, after: cell('Obsolete late B') })),
  );
  await act(async () =>
    root!.render(createElement(View, { before, after: cell('Latest late B') })),
  );
  const worker = FakeWorker.instances[0];
  await act(async () => worker.complete());
  expect(host.firstElementChild?.getAttribute('aria-busy')).toBe('true');
  expect(host.textContent).not.toContain('Obsolete');
  await act(async () => worker.complete());
  expect(host.firstElementChild?.getAttribute('aria-busy')).toBe('false');
  expect(host.textContent).toBe('Latest late B');
});


it('prepares the visible comparison again after shared cache eviction', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const before = cell('Evicted saved'),
    after = cell('Evicted current');
  await act(async () => root!.render(createElement(View, { before, after })));
  const worker = FakeWorker.instances[0];
  await act(async () => worker.complete());
  expect(host.firstElementChild?.getAttribute('aria-busy')).toBe('false');
  for (let index = 0; index < 35; index++)
    preparedLines(cell(`Cache saved ${index}`), cell(`Cache current ${index}`));
  await act(async () => root!.render(createElement(View, { before, after })));
  expect(host.firstElementChild?.getAttribute('aria-busy')).toBe('true');
  await act(async () => worker.complete());
  expect(host.firstElementChild?.getAttribute('aria-busy')).toBe('false');
  expect(host.textContent).toBe('Evicted current');
});


it('surfaces a failed projection instead of retaining a busy pane forever', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(cache, 'prepareCompendiumDiff').mockRejectedValue(new Error('Projection failed'));
  class Boundary extends Component<{ children: ReactNode }, { error?: Error }> {
    state: { error?: Error } = {};
    static getDerivedStateFromError(error: Error) {
      return { error };
    }
    render() {
      return this.state.error?.message ?? this.props.children;
    }
  }
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      createElement(Boundary, {
        children: createElement(View, {
          before: cell('Failed saved'),
          after: cell('Failed current'),
        }),
      }),
    ),
  );
  expect(host.textContent).toBe('Projection failed');
});
});

describe("guidedDecisions", () => {
it('learns a tab from a sample whose source cells changed, but not from changed owner evidence', () => {
  const f = guidedFixture();
  const record = f.document.categories[f.categories[0].id];
  const fingerprint = sourceFingerprint(f.source.tabs);
  const categories = () =>
    reviewCategories(
      reviewQueue(f.editor, f.source, {}, emptyProgress(), fingerprint),
      f.editor,
      f.proposals,
      false,
    );
  // Owner text exists before the sample is recorded, so rewriting it is a real change.
  f.editor.bundle.tooltips[100] = {
    hash: 100,
    text: { en: { text: 'Mechanics 0', updatedAt: '2026-11-01T00:00:00Z' } },
    associated: [],
  } as never;
  const entry = (hash: number) =>
    categories()
      .flatMap((group) => group.entries)
      .find((entry) => entry.hash === hash)!;
  record.references = {
    100: sampleReference(entry(100), record.id, `synthetic|${fingerprint}`, '', 'accepted', {
      tab: f.source.tabs[0],
      row: f.source.tabs[0].rows[0],
    }, f.source),
  };
  const decide = (hash: number) =>
    guidedDecisions(
      f.document,
      categories(),
      f.proposals,
      f.source,
      `synthetic|${fingerprint}`,
      f.scope,
    )
      .flatMap((group) => group.entries)
      .find((entry) => entry.hash === hash);
  expect(decide(102)).toMatchObject({ action: 'link', confidence: 'high' });
  // A real source edit withdraws that sample's link but still demonstrates its tab.
  f.source.tabs[0].rows[0].cell = { plain: 'Mechanics 0 now', runs: [{ text: 'Mechanics 0 now' }] };
  expect(decide(100)).toMatchObject({ action: 'owner' });
  expect(decide(102)).toMatchObject({
    action: 'link',
    confidence: 'high',
    ruleId: 'unique-name-in-learned-tab',
  });
  const sample = record.references[100];
  record.references[100] = { ...sample, sourceHash: 'invalid' };
  expect(decide(102)).toMatchObject({ action: 'owner' });
  record.references[100] = sample;
  // The owner's own text changed: the sample no longer says where its sources live.
  const owner = f.editor.bundle.tooltips[100];
  f.editor.bundle.tooltips[100] = {
    hash: 100,
    text: { en: { text: 'Rewritten owner text', updatedAt: '2026-11-02T00:00:00Z' } },
    associated: [],
  } as never;
  expect(decide(102)).toMatchObject({ action: 'owner' });
  f.editor.bundle.tooltips[100] = owner;
  const [moved] = f.source.tabs[0].rows.splice(0, 1);
  f.source.tabs.push({ gid: 'another-tab', name: 'Other', rows: [moved] });
  expect(decide(102)).toMatchObject({ action: 'owner' });
});


it('links a repeated artifact perk to every current section, even with differing cells and parents', () => {
  const f = guidedFixture(),
    category = f.categories[0],
    record = f.document.categories[category.id];
  delete f.document.categories[category.id];
  category.id = record.id = 'catalog:armor-mod-seasonal';
  f.document.categories[record.id] = record;
  const entry = category.entries[2];
  entry.name = 'Armorsmith';
  const facts = loadManifestFacts();
  entry.manifestFacts = { item: facts.items['2903198437'], version: facts.source.manifestVersion };
  const tab = f.source.tabs[0];
  tab.gid = '473308249';
  tab.name = 'Artifact Perks';
  tab.grid = [
    {
      row: 1,
      col: 3,
      cell: { plain: 'Other Artifact (Other)', runs: [{ text: 'Other Artifact (Other)' }] },
    },
    {
      row: 20,
      col: 3,
      cell: {
        plain: 'Encrypted Data Disk (Reclamation)',
        runs: [{ text: 'Encrypted Data Disk (Reclamation)' }],
      },
    },
  ];
  tab.rows = [
    { ...tab.rows[0], rowIndex: 10, name: 'Armorsmith', nameNorm: 'armorsmith', section: 'Other' },
    {
      ...tab.rows[1],
      rowIndex: 30,
      name: 'Armorsmith',
      nameNorm: 'armorsmith',
      section: 'Reclamation',
    },
  ];
  tab.rows[0].anchor = { row: 10, col: 2 };
  tab.rows[1].anchor = { row: 30, col: 2 };
  // Owner 2026-11-21: both sections are sources, exactly as the sheet lists them.
  const parts = ['Other Artifact (Other)', 'Encrypted Data Disk (Reclamation)'];
  const decide = () =>
    guidedDecisions(f.document, f.categories, f.proposals, f.source, f.baseline, f.scope)[0]
      .entries[2];
  // The fixture cells differ (`Mechanics 0` / `Mechanics 1`); the names still link both.
  expect(decide()).toMatchObject({
    action: 'link',
    confidence: 'high',
    ruleId: 'artifact-manifest-section',
    link: { parts },
  });
  // Socket parents no longer choose a single section, and the old preview family is ignored.
  entry.manifestFacts.item.artifactMemberships = [
    { source: 'socket', artifactHash: 1, artifactName: 'Other Artifact', ownerHash: 2 },
  ];
  expect(decide()).toMatchObject({ action: 'link', link: { parts } });
  // Sunset exclusions stay: a proven parent absent from every current section is excluded.
  entry.manifestFacts.item.artifactMemberships[0].artifactName = 'Sunset Artifact';
  expect(decide()).toMatchObject({ action: 'out-of-scope', ruleId: 'artifact-sunset' });
});


it('links a repeated artifact perk whose triage sample was only skipped', () => {
  const f = guidedFixture(),
    category = f.categories[0],
    record = f.document.categories[category.id];
  delete f.document.categories[category.id];
  category.id = record.id = 'catalog:armor-mod-seasonal';
  f.document.categories[record.id] = record;
  const tab = f.source.tabs[0];
  tab.gid = '473308249';
  tab.name = 'Artifact Perks';
  tab.grid = [
    { row: 1, col: 3, cell: { plain: 'First Artifact (One)', runs: [{ text: 'First Artifact (One)' }] } },
    { row: 20, col: 3, cell: { plain: 'Second Artifact (Two)', runs: [{ text: 'Second Artifact (Two)' }] } },
  ];
  tab.rows = [
    { ...tab.rows[0], rowIndex: 10, name: 'Sample 104', nameNorm: 'sample 104', section: 'One' },
    { ...tab.rows[1], rowIndex: 30, name: 'Sample 104', nameNorm: 'sample 104', section: 'Two' },
  ];
  tab.rows[0].anchor = { row: 10, col: 2 };
  tab.rows[1].anchor = { row: 30, col: 2 };
  const entry = category.entries.find((candidate) => candidate.hash === 104)!;
  // A skipped sample leaves the entry open; it is not an owner no-equivalent decision.
  expect(record.references?.[104]).toMatchObject({ decision: 'skipped' });
  entry.classification = {
    categoryId: 'armor-mod-seasonal',
    ruleId: 'artifact-identity-unresolved',
    reason: 'Recorded distinct mechanics.',
    excluded: false,
    origin: 'owner',
  };
  const [group] = guidedDecisions(
    f.document,
    f.categories,
    f.proposals,
    f.source,
    f.baseline,
    f.scope,
  );
  expect(group.entries.find((decision) => decision.hash === 104)).toMatchObject({
    action: 'link',
    confidence: 'high',
    ruleId: 'artifact-manifest-section',
    link: { parts: ['First Artifact (One)', 'Second Artifact (Two)'] },
  });
});


function artifactTwinFixture(name: string, hash = 102) {
  const f = guidedFixture();
  const category = f.categories[0];
  const record = f.document.categories[category.id];
  delete f.document.categories[category.id];
  category.id = record.id = 'catalog:armor-mod-seasonal';
  f.document.categories[record.id] = record;
  const tab = f.source.tabs[0];
  tab.gid = '473308249';
  tab.name = 'Artifact Perks';
  const heading = (row: number, plain: string) => ({
    row,
    col: 3,
    cell: { plain, runs: [{ text: plain }] },
  });
  tab.grid = [heading(1, 'First Artifact (One)'), heading(20, 'Second Artifact (Two)')];
  const nameNorm = name.toLowerCase();
  tab.rows = [
    {
      ...tab.rows[0],
      rowIndex: 10,
      name,
      nameNorm,
      section: 'One',
      anchor: { row: 10, col: 2 },
    },
    {
      ...tab.rows[1],
      rowIndex: 30,
      name,
      nameNorm,
      section: 'Two',
      anchor: { row: 30, col: 2 },
    },
  ];
  const entry = category.entries.find((candidate) => candidate.hash === hash)!;
  const decide = () =>
    guidedDecisions(f.document, f.categories, f.proposals, f.source, f.baseline, f.scope)[0]
      .entries.find((decision) => decision.hash === hash);
  return { ...f, category, record, tab, entry, decide };
}


it('keeps manifest-backed identity for a single artifact row', () => {
  const f = artifactTwinFixture('Armorsmith');
  const facts = loadManifestFacts();
  f.entry.name = 'Armorsmith';
  f.entry.manifestFacts = { item: facts.items['2903198437'], version: facts.source.manifestVersion };
  // One same-name row exists in First Artifact, but the socket parent is Second Artifact.
  f.tab.rows = [f.tab.rows[0]];
  f.entry.manifestFacts.item.artifactMemberships = [
    { source: 'socket', artifactHash: 1, artifactName: 'Second Artifact', ownerHash: 2 },
  ];
  expect(f.decide()).toMatchObject({
    action: 'owner',
    confidence: 'unresolved',
    ruleId: 'owner-artifact-identity',
  });
  expect(f.decide()?.link).toBeUndefined();
});


it('keeps note-only samples and category comments on artifact twins', () => {
  const note = artifactTwinFixture('Sample 105', 105);
  // A note-only sample is not the skipped exception.
  expect(note.record.references?.[105]?.decision).toBeUndefined();
  expect(note.decide()).toMatchObject({ action: 'owner', confidence: 'unresolved' });
  expect(note.decide()?.link).toBeUndefined();
  const comment = artifactTwinFixture('Sample 102', 102);
  comment.record.comment = 'Owner wants these reviewed together.';
  expect(comment.decide()).toMatchObject({
    action: 'owner',
    confidence: 'unresolved',
    reason: expect.stringContaining('comment'),
  });
  expect(comment.decide()?.link).toBeUndefined();
});


it('keeps stale skipped samples and perks with different names out of the twin rule', () => {
  const stale = artifactTwinFixture('Sample 104', 104);
  stale.record.references![104].baseline = 'stale';
  expect(stale.decide()).toMatchObject({ action: 'owner', confidence: 'unresolved' });

  const variant = artifactTwinFixture('Sample 102');
  variant.tab.rows[1].name = 'Sample 102 (Enhanced)';
  expect(variant.decide()).toMatchObject({ action: 'owner', confidence: 'unresolved' });
});


it('requires catalog parent and perk identity on the exotic card', () => {
  const f = guidedFixture();
  const category = f.categories[0];
  const record = f.document.categories[category.id];
  delete f.document.categories[category.id];
  category.id = record.id = 'catalog:weapon-frame-exotic';
  f.document.categories[record.id] = record;
  const entry = category.entries[2];
  entry.name = 'Cranial Spike II';
  entry.exoticParentNames = ["Dead Man's Tale", 'Another exotic'];
  const tab = f.source.tabs[0];
  tab.name = 'Exotic Weapons';
  tab.rows[2].name = "Dead Man's Tale\nCranial Spike I–IV";
  tab.rows[2].nameNorm = 'dead man s tale cranial spike i iv';
  const decide = () =>
    guidedDecisions(f.document, f.categories, f.proposals, f.source, f.baseline, f.scope)[0]
      .entries[2];
  expect(decide()).toMatchObject({ action: 'link', ruleId: 'exotic-catalog-parent' });
  tab.rows[0].name = 'Another exotic';
  f.proposals.set(entry.hash, { match: { tab, row: tab.rows[2] }, candidates: [] });
  expect(decide()).toMatchObject({ action: 'link', ruleId: 'exotic-catalog-parent' });
  f.proposals.delete(entry.hash);
  expect(decide().ruleId).not.toBe('exotic-catalog-parent');
  entry.exoticParentNames = [];
  entry.name = 'Default Ornament';
  expect(decide().ruleId).not.toBe('exotic-catalog-parent');
});


it('uses core armor variants while protecting multipart and owner samples', () => {
  for (const [name, row, gid] of [['Harmonic Dexterity', 'Dexterity', '1934379638']]) {
    const f = guidedFixture();
    const category = f.categories[0];
    const record = f.document.categories[category.id];
    delete f.document.categories[category.id];
    category.id = record.id = 'catalog:armor-mod-general';
    f.document.categories[record.id] = record;
    const entry = category.entries[2];
    entry.name = name;
    f.editor.items[entry.hash].name = name;
    f.editor.items[entry.hash].categoryId = 'armor-mod-general';
    f.source.tabs[0].gid = gid;
    f.source.tabs[0].name = gid === '1287885342' ? 'Armor Perks' : 'Armor Mods';
    f.source.tabs[0].rows[2].name = row;
    f.source.tabs[0].rows[2].nameNorm = row.toLowerCase();
    f.proposals.set(entry.hash, proposalFor(entry.base, f.editor, f.source));
    const decide = () =>
      guidedDecisions(f.document, f.categories, f.proposals, f.source, f.baseline, f.scope)[0]
        .entries[2];
    expect(decide()).toMatchObject({ action: 'link', ruleId: 'armor-core-variant' });
    record.references![entry.hash] = { ...record.references![104], hash: entry.hash };
    expect(decide().action).toBe('owner');
  }
});


it('offers a close typo only for confirmation and preserves owner samples', () => {
  const f = guidedFixture();
  const entry = f.categories[0].entries.find((item) => item.hash === 102)!;
  entry.name = 'Precise Jolts';
  const row = f.source.tabs[0].rows[2];
  row.name = 'Precise Jolt';
  row.nameNorm = 'precise jolt';
  const decide = () =>
    guidedDecisions(f.document, f.categories, f.proposals, f.source, f.baseline, f.scope)[0]
      .entries[2];
  expect(decide()).toMatchObject({ action: 'link', confidence: 'medium' });
  f.document.categories[f.categories[0].id].references![102] = {
    ...f.document.categories[f.categories[0].id].references![104],
    hash: 102,
  };
  expect(decide()).toMatchObject({ action: 'owner', confidence: 'unresolved' });
});


it('proposes exact validated links with two references, exposes complete evidence, and never mutates inputs', () => {
  const f = guidedFixture();
  const before = JSON.stringify([f.document, f.categories, [...f.proposals], f.source]);
  const [group] = guidedDecisions(
    f.document,
    f.categories,
    f.proposals,
    f.source,
    f.baseline,
    f.scope,
  );
  expect(group.high).toBe(4);
  expect(group.unresolved).toBe(2);
  expect(group.entries.find((entry) => entry.hash === 102)).toMatchObject({
    action: 'link',
    confidence: 'high',
    references: [100, 101],
    link: { rowKey: 'Sample 102' },
  });
  expect(group.entries.find((entry) => entry.hash === 104)?.action).toBe('owner');
  expect(group.samples).toContain(103);
  expect(before).toBe(JSON.stringify([f.document, f.categories, [...f.proposals], f.source]));
  expect(guidedRevision([group])).toBe(
    guidedRevision(
      guidedDecisions(f.document, f.categories, f.proposals, f.source, f.baseline, f.scope),
    ),
  );
});


it('withholds changed baseline, scope and individual source/entry evidence', () => {
  for (const change of ['baseline', 'scope', 'source', 'entry'] as const) {
    const f = guidedFixture();
    if (change === 'baseline') f.baseline += 'changed';
    if (change === 'scope') f.scope += 'changed';
    if (change === 'source')
      f.source.tabs[0].rows[0].cell = { plain: 'Changed', runs: [{ text: 'Changed' }] };
    if (change === 'entry') f.categories[0].entries[0].sampleEvidence += 'changed';
    const [group] = guidedDecisions(
      f.document,
      f.categories,
      f.proposals,
      f.source,
      f.baseline,
      f.scope,
    );
    expect(group.issues.length).toBeGreaterThan(0);
    expect(group.entries[0].confidence).toBe('unresolved');
    expect(group.entries[2].confidence).toBe(
      change === 'baseline' || change === 'scope' ? 'unresolved' : 'high',
    );
  }
});


it('learns from one positive reference, requires review for cell conventions, and protects owner samples/comments', () => {
  for (const kind of ['none', 'skip', 'note', 'comment', 'rename', 'cells'] as const) {
    const f = guidedFixture();
    const record = f.document.categories[f.categories[0].id];
    const reference = record.references![100];
    if (kind === 'none' || kind === 'skip' || kind === 'note') {
      reference.decision =
        kind === 'none' ? 'no-equivalent' : kind === 'skip' ? 'skipped' : undefined;
      delete reference.link;
    }
    if (kind === 'comment') record.comment = 'Need manual interpretation';
    if (kind === 'rename') reference.sourceName = 'Different name';
    if (kind === 'cells') reference.link!.cells = [{ dRow: 0, dCol: 2 }];
    const [group] = guidedDecisions(
      f.document,
      f.categories,
      f.proposals,
      f.source,
      f.baseline,
      f.scope,
    );
    expect(group.entries[2].confidence).toBe(kind === 'comment' ? 'unresolved' : 'high');
    if (kind === 'skip' || kind === 'note') expect(group.entries[0].action).toBe('owner');
  }
});


it('preserves human overrides and excludes new membership; missing references are explicit', () => {
  const f = guidedFixture();
  f.categories[0].entries[2].status = 'no-equivalent';
  f.document.categories[f.categories[0].id].hashes = [100, 101, 102, 999];
  const [group] = guidedDecisions(
    f.document,
    f.categories,
    f.proposals,
    f.source,
    f.baseline,
    f.scope,
  );
  expect(group.entries.map((entry) => entry.hash)).toEqual([100, 101, 102, 999]);
  expect(group.entries[2].action).toBe('preserve');
  expect(group.entries[3].reason).toContain('missing');
  expect(group.issues.some((issue) => issue.includes('new entries excluded'))).toBe(true);
  f.categories[0].entries = [];
  expect(
    guidedDecisions(
      f.document,
      f.categories,
      f.proposals,
      f.source,
      f.baseline,
      f.scope,
    )[0].issues.join(),
  ).toContain('Reference 100');
});


it('withholds fuzzy proposals from high-confidence decisions', () => {
  const f = guidedFixture();
  f.proposals.get(102)!.link = undefined;
  const [group] = guidedDecisions(
    f.document,
    f.categories,
    f.proposals,
    f.source,
    f.baseline,
    f.scope,
  );
  expect(group.entries[2].confidence).toBe('high');
});


it('one positive sample establishes a tab; negative samples never establish an absence rule', () => {
  const f = guidedFixture();
  const record = f.document.categories[f.categories[0].id];
  delete record.references![101];
  let [group] = guidedDecisions(
    f.document,
    f.categories,
    f.proposals,
    f.source,
    f.baseline,
    f.scope,
  );
  expect(group.entries[2]).toMatchObject({
    confidence: 'high',
    references: [100],
    ruleId: 'unique-name-in-learned-tab',
  });
  delete record.references![100];
  [group] = guidedDecisions(f.document, f.categories, f.proposals, f.source, f.baseline, f.scope);
  expect(group.entries[2]).toMatchObject({ confidence: 'unresolved', action: 'owner' });
});


it('ambiguous names and stale multipart proposals cannot produce high links', () => {
  const f = guidedFixture();
  const row = f.source.tabs[0].rows[2];
  f.source.tabs[0].rows.push({
    ...row,
    rowIndex: 99,
    cell: { plain: 'Different mechanics', runs: [{ text: 'Different mechanics' }] },
  });
  const [group] = guidedDecisions(
    f.document,
    f.categories,
    f.proposals,
    f.source,
    f.baseline,
    f.scope,
  );
  expect(group.entries[2]).toMatchObject({ confidence: 'unresolved', action: 'owner' });
});


it.each(['Blastwave Striders', 'Swarmers', 'Armorsmith'])(
  'validates actual %s card anchors without promoting neighboring headings',
  (name) => {
    const f = guidedFixture();
    const realTab = structuredClone(
      compendiumDataSchema
        .parse(multipartSource)
        .tabs.find((tab) => tab.rows.some((row) => row.name === name))!,
    );
    const rows = realTab.rows.filter((row) => row.name === name);
    realTab.rows = [...rows, f.source.tabs[0].rows[0]];
    f.source.tabs.push(realTab);
    f.baseline = `synthetic|${sourceFingerprint(f.source.tabs)}`;
    f.document.baseline = f.baseline;
    const record = f.document.categories[f.categories[0].id];
    const sample = f.categories[0].entries.find((entry) => entry.hash === 100)!;
    record.references = {
      100: sampleReference(
        sample,
        record.id,
        f.baseline,
        '',
        'picked',
        { tab: realTab, row: realTab.rows[2] },
        f.source,
      ),
    };
    f.categories[0].entries.find((entry) => entry.hash === 102)!.name = name;
    const match = combineCompendiumMatches(rows.map((row) => ({ tab: realTab, row })))!;
    if (name !== 'Armorsmith') {
      expect(match.parts).toBeUndefined();
      expect(match.row.cell).toEqual(rows[0].cell);
      return; // one merged armour card, not an unverified multipart source
    }
    expect(match.parts).toHaveLength(2);
    const expected = ['Kinetic Synthesis', 'Anti-Champion Nosecone'];
    expect(match.parts).toEqual(expected);
    f.proposals.set(102, {
      match,
      link: snapshotCompendium(match, f.source.fetchedAt),
      candidates: [],
    });
    const before = JSON.stringify(f.source);
    const [group] = guidedDecisions(
      f.document,
      f.categories,
      f.proposals,
      f.source,
      f.baseline,
      f.scope,
    );
    const decision = group.entries.find((entry) => entry.hash === 102)!;
    expect(decision).toMatchObject({
      action: 'owner',
      confidence: 'unresolved',
      ruleId: 'owner-multipart-source',
    });
    expect(decision.link).toBeUndefined();
    for (const row of rows) expect(decision.reason).toContain(JSON.stringify(row.anchor));
    expect(JSON.stringify(f.source)).toBe(before);
    expect(
      combineCompendiumMatches([...rows].reverse().map((row) => ({ tab: realTab, row })))?.parts,
    ).toEqual(match.parts);
  },
);


it('requires explicit current-artifact identity even for a unique name in the learned tab', () => {
  const f = guidedFixture();
  const record = f.document.categories[f.categories[0].id];
  record.id = 'catalog:armor-mod-seasonal';
  const category = { ...f.categories[0], id: record.id };
  const [group] = guidedDecisions(
    f.document,
    [category],
    f.proposals,
    f.source,
    f.baseline,
    f.scope,
  );
  expect(group.entries[2]).toMatchObject({
    confidence: 'unresolved',
    action: 'owner',
    ruleId: 'owner-artifact-identity',
  });
});


it('preserves real multipart frame ordering and snapshots for explicit manual resolution', () => {
  const source = compendiumDataSchema.parse(multipartSource);
  const tab = source.tabs.find((tab) => tab.name === 'Weapon Perks')!;
  const rows = tab.rows.filter((row) => row.nameNorm === 'adaptive frame');
  expect(rows).toHaveLength(2);
  const match = combineCompendiumMatches([...rows].reverse().map((row) => ({ tab, row })))!;
  expect(match.parts).toEqual(['Intrinsic Traits', 'Rocket Launchers']);
  expect(match.row.cell.plain.indexOf(rows[0].cell.plain)).toBeLessThan(
    match.row.cell.plain.indexOf(rows[1].cell.plain),
  );
  const f = guidedFixture();
  f.source.tabs.push(tab);
  f.baseline = `synthetic|${sourceFingerprint(f.source.tabs)}`;
  f.document.baseline = f.baseline;
  const record = f.document.categories[f.categories[0].id];
  const entry = f.categories[0].entries[0];
  record.references = {
    [entry.hash]: sampleReference(entry, record.id, f.baseline, '', 'picked', match, f.source),
  };
  const [group] = guidedDecisions(
    f.document,
    f.categories,
    f.proposals,
    f.source,
    f.baseline,
    f.scope,
  );
  expect(group.entries[0]).toMatchObject({
    action: 'link',
    confidence: 'high',
    ruleId: 'explicit-owner',
    link: { parts: match.parts, snapshot: match.row.cell },
  });
});
});
