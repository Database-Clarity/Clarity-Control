import type { CompendiumCell, CompendiumRun, CompendiumSheet } from '@clarity/core';
import richStyles from './RichCell.module.scss';
import gridStyles from './PickerGrid.module.scss';
import { isPickerSeparator, pickerSeparatorLabelRow } from './pickerSeparators';
import { columnLabel } from './sourceLocation';

// All source text and attribute values cross this one escaping boundary. Links are
// deliberately omitted, just as in RichCell's links={false} selection surface.
const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (char) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#x27;',
      })[char]!,
  );
const cells = new WeakMap<CompendiumCell, string>();
const alignments = new Set(['left', 'center', 'right', 'justify', 'start', 'end']);
function runStyle(run: CompendiumRun) {
  return [
    /^#[\da-f]{6}([\da-f]{2})?$/i.test(run.color ?? '') ? `color:${run.color}` : '',
    Number.isFinite(run.sizePt) && run.sizePt! > 0 && run.sizePt! <= 200
      ? `font-size:${run.sizePt}pt`
      : '',
    `font-weight:${run.bold ? 700 : 400}`,
    `font-style:${run.italic ? 'italic' : 'normal'}`,
    `text-decoration:${[run.underline && 'underline', run.strike && 'line-through'].filter(Boolean).join(' ') || 'none'}`,
  ]
    .filter(Boolean)
    .join(';');
}
function runsHtml(runs: (CompendiumRun | string)[]) {
  const parts: (string | { text: string; style: string })[] = [];
  for (const run of runs) {
    if (typeof run === 'string') {
      parts.push(run);
      continue;
    }
    if (!run.text) continue;
    const style = runStyle(run),
      previous = parts.at(-1);
    if (previous && typeof previous !== 'string' && previous.style === style)
      previous.text += run.text;
    else parts.push({ text: run.text, style });
  }
  return parts
    .map((part) =>
      typeof part === 'string'
        ? escape(part)
        : `<span style="${part.style}">${escape(part.text)}</span>`,
    )
    .join('');
}
export function pickerCellHtml(cell: CompendiumCell): string {
  const cached = cells.get(cell);
  if (cached !== undefined) return cached;
  let contents: string;
  if (cell.runs.some((run) => run.textAlign)) {
    const blocks: {
      align: CompendiumRun['textAlign'];
      parts: (CompendiumRun | string)[];
      empty?: boolean;
    }[] = [];
    let line: CompendiumRun[] = [];
    const finish = (newline: boolean) => {
      const align = line.find((run) => run.text.trim())?.textAlign ?? line[0]?.textAlign;
      let block = blocks.at(-1);
      if (!block || block.align !== align) blocks.push((block = { align, parts: [] }));
      block.parts.push(...line);
      if (newline) block.parts.push('\n');
      else block.empty = line.every((run) => !run.text);
      line = [];
    };
    for (const run of cell.runs)
      run.text.split('\n').forEach((text, index) => {
        if (index) finish(true);
        line.push({ ...run, text });
      });
    finish(false);
    contents = blocks
      .map(
        (block) =>
          `<span class="${richStyles.line}"${block.align && alignments.has(block.align) ? ` style="text-align:${block.align}"` : ''}>${runsHtml(block.parts)}${block.empty ? '<br>' : ''}</span>`,
      )
      .join('');
  } else contents = runsHtml(cell.runs);
  const html = `<span class="${richStyles.multiline}" data-multiline="true">${contents}</span>`;
  cells.set(cell, html);
  return html;
}

type GridEntry = NonNullable<CompendiumSheet['grid']>[number];
export type PickerOccupancy = {
  /** The cell covering each position, by row (1-based) then column. */
  at(row: number, col: number): GridEntry | undefined;
  /** Last sheet row with a cell. */
  lastRow: number;
  /** First sheet row with a cell. */
  firstRow: number;
  /** Positions (`row:col`) of the parser's row names. */
  names: Set<string>;
};
const occupancies = new WeakMap<CompendiumSheet, PickerOccupancy>();

/** Which cell covers each position, built once per sheet. */
export function pickerOccupancy(tab: CompendiumSheet): PickerOccupancy {
  const cached = occupancies.get(tab);
  if (cached) return cached;
  const rows = new Map<number, GridEntry[]>();
  let firstRow = Infinity;
  let lastRow = 0;
  for (const entry of tab.grid ?? []) {
    const end = entry.row + (entry.rowSpan ?? 1) - 1;
    firstRow = Math.min(firstRow, entry.row);
    lastRow = Math.max(lastRow, end);
    for (let row = entry.row; row <= end; row++) {
      let cells = rows.get(row);
      if (!cells) rows.set(row, (cells = []));
      for (let col = entry.col; col < entry.col + (entry.colSpan ?? 1); col++) cells[col] ??= entry;
    }
  }
  const value: PickerOccupancy = {
    at: (row, col) => rows.get(row)?.[col],
    firstRow: Number.isFinite(firstRow) ? firstRow : 1,
    lastRow: Math.max(1, lastRow),
    names: new Set(
      tab.rows.flatMap((row) => (row.anchor ? [`${row.anchor.row}:${row.anchor.col}`] : [])),
    ),
  };
  occupancies.set(tab, value);
  return value;
}

// Immutable sheet identity invalidates the markup on a dataset refresh. A band's markup never
// depends on which other bands are mounted: separators are labelled for the whole tab.
const bands = new WeakMap<CompendiumSheet, Map<string, string>>();
/**
 * Rows `first`..`last` of the sheet as table rows: a row-number header, then one cell per sheet
 * cell. Cells are out of the tab order (the sheet is one tab stop with a cell cursor); name cells
 * carry `data-name`, and a cell's sheet background its `--cell-bg`.
 */
export function pickerGridHtml(tab: CompendiumSheet, first: number, last: number, columns: number) {
  let cache = bands.get(tab);
  if (!cache) bands.set(tab, (cache = new Map()));
  const key = `${first}:${last}:${columns}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const occupancy = pickerOccupancy(tab);
  let html = '';
  for (let row = first; row <= last; row++) {
    let cellsHtml = '';
    let empty = true;
    for (let col = 0; col < columns; col++) {
      const entry = occupancy.at(row, col);
      if (!entry) {
        cellsHtml += '<td></td>';
        continue;
      }
      empty = false;
      const separator = (entry.rowSpan ?? 1) > 1 && isPickerSeparator(entry.cell);
      if (col !== entry.col || (!separator && row !== Math.max(first, entry.row))) continue;
      const background = /^#[\da-f]{6}$/i.test(entry.cell.background ?? '')
        ? ` style="--cell-bg:${entry.cell.background}"`
        : '';
      const name = occupancy.names.has(`${entry.row}:${entry.col}`) ? ' data-name="true"' : '';
      const label = escape(`${columnLabel(entry.col)}${entry.row}: ${entry.cell.plain}`);
      if (separator) {
        const end = entry.row + (entry.rowSpan ?? 1) - 1;
        const labelled =
          row === pickerSeparatorLabelRow(entry, occupancy.firstRow, occupancy.lastRow);
        cellsHtml += `<td class="${gridStyles.separator}" colspan="${entry.colSpan ?? 1}" data-cell="${entry.row}:${entry.col}" data-separator="true" data-start="${row === entry.row}" data-end="${row === end}"${background}><button type="button" tabindex="-1" class="${gridStyles.contents}" data-row="${entry.row}" data-col="${entry.col}" aria-pressed="false" data-separator-label="${labelled}" aria-label="${label}">${labelled ? pickerCellHtml(entry.cell) : ''}</button></td>`;
        continue;
      }
      const span = Math.min(entry.row + (entry.rowSpan ?? 1) - row, last - row + 1);
      cellsHtml += `<td colspan="${entry.colSpan ?? 1}" rowspan="${span}" data-cell="${entry.row}:${entry.col}"${background}><button type="button" tabindex="-1" class="${gridStyles.contents}" data-row="${entry.row}" data-col="${entry.col}" aria-pressed="false"${name} aria-label="${label}">${pickerCellHtml(entry.cell)}</button></td>`;
    }
    // A sheet row with no cells at all is a spacer: it keeps its place as a thin line.
    html += `<tr data-row="${row}"${empty ? ' data-spacer="true"' : ''}><th scope="row">${row}</th>${cellsHtml}</tr>`;
  }
  cache.set(key, html);
  return html;
}
