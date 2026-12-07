// @vitest-environment jsdom
import * as projection from './compendiumDiffProjection';
import * as cache from './compendiumDiffCache';
import { preparedLines } from './compendiumDiffCache';
import { act, Component, createElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMarksStore } from '../marks/store';
import type { QueueRow } from './queueRows';
import { EarlierChoices } from './SharedDecisionNotices';
import { useSharedSaves } from './sharedDecisions';
import { renderToStaticMarkup } from 'react-dom/server';
import { SourceRef } from './SourceRef';
import { linkLocation, sourceHref } from './sourceLocation';
import { type CompendiumCell, type CompendiumGridCell, type CompendiumSheet, selectCompendiumCells } from '@clarity/core';
import { pickerCellHtml, pickerGridHtml } from './pickerGridMarkup';
import { PickerGrid } from './PickerGrid';
import { RichCell } from './RichCell';
import { pickerIdleScheduler, pickerRowDetail, pickerRows, warmPickerRowIndexes } from './pickerRows';
import { isPickerSeparator, pickerSeparatorLabelRow } from './pickerSeparators';
import { pickerBands } from './pickerBands';
import { confirmCompendiumSelection } from './selection';
import { emptyProgress, reviewStorageKey } from './reviewProgress';
import { notifyCompendiumInputs } from './inputEvents';
import { guidedFixture } from '../../../test/guided-fixture';
import { bundleUrl } from '../../services/bundle';
import { compendiumDataUrl } from '../../services/compendium';
import { useGuidance } from './useGuidance';
import { usePreparedPaneDiff } from './usePreparedPaneDiff';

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
