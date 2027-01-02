import {
  enhancedMarkupType,
  parseMarkup,
  type MarkupGlobals,
  type MarkupLine,
  type MarkupSpan,
} from '@clarity/core';
import { diffWords } from '../../ui/diff/diffWords';

export interface DiffSpan extends MarkupSpan {
  diffKind?: 'insert' | 'delete';
  /** The enhanced value after the base one (enhancedValues.ts), with or without its arrow. */
  enhanced?: 'arrow' | 'plain';
}
/** A line whose structure token (break, spacer, line class, or table) changed. */
export type DiffLine = MarkupLine & { diffKind?: 'insert' | 'delete' };
/** One row of the aligned comparison: a previous line, a current line, or both (indexes). */
export type DiffRow = [before: number | null, after: number | null];

/** The same source can render differently in the preview's Base and Enhanced modes. */
export function variantGlobals(globals: MarkupGlobals, enhanced: boolean): MarkupGlobals {
  return {
    ...globals,
    type: enhanced
      ? enhancedMarkupType
      : globals.type === enhancedMarkupType
        ? undefined
        : globals.type,
  };
}

export const renderedLineKeys = (text: string, context: MarkupGlobals) =>
  parseMarkup(text, context).lines.map((line) => JSON.stringify(line));

const sameLines = (before: string[], after: string[]) =>
  before.length === after.length && before.every((line, index) => line === after[index]);

/** Keep the exact render data for both the whole-diff tag and source accounting. */
export function diffOutputSnapshot(
  before: string,
  after: string,
  globals: MarkupGlobals,
  previous = globals,
) {
  const variant = (enhanced: boolean) => ({
    before: renderedLineKeys(before, variantGlobals(previous, enhanced)),
    after: renderedLineKeys(after, variantGlobals(globals, enhanced)),
  });
  const base = variant(false);
  const enhanced = variant(true);
  return {
    base,
    enhanced,
    output: {
      base: !sameLines(base.before, base.after),
      enhanced: !sameLines(enhanced.before, enhanced.after),
      variantsDiffer:
        !sameLines(base.before, enhanced.before) || !sameLines(base.after, enhanced.after),
    },
  };
}

/** Compare both preview variants using the production renderer. */
export function compareDiffOutput(
  before: string,
  after: string,
  globals: MarkupGlobals,
  previous = globals,
) {
  return diffOutputSnapshot(before, after, globals, previous).output;
}

/** Source ranges remain visible even when comments, variables, or equivalent tags render alike. */
export function changedSourceLines(before: string, after: string): string | undefined {
  if (before === after) return;
  const a = before.split('\n'),
    b = after.split('\n');
  let start = 0,
    endA = a.length,
    endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const range = (end: number) =>
    end <= start
      ? `after line ${start}`
      : end === start + 1
        ? `line ${end}`
        : `lines ${start + 1}–${end}`;
  return `Source changed: previous ${range(endA)}; current ${range(endB)}. Raw shows markup edits.`;
}

/** Compare render data, never fragments of source markup (tags may span words or lines). */
export function renderedDiff(
  before: string,
  after: string,
  globals: MarkupGlobals,
  precise = true,
  previous = globals,
) {
  // With only one side there is nothing to align. Preserve the preview's spans
  // directly instead of splitting, encoding, aligning, and recombining words.
  if (!precise || !before || !after) {
    const coarse = (text: string, context: MarkupGlobals, diffKind: DiffSpan['diffKind']) => {
      const lines: DiffLine[] = text ? parseMarkup(text, context).lines : [];
      for (const line of lines) {
        line.diffKind = diffKind;
        for (const span of line.linesContent ?? []) (span as DiffSpan).diffKind = diffKind;
        for (const row of line.table ?? [])
          for (const cell of row.rowContent ?? [])
            for (const span of cell.cellContent) (span as DiffSpan).diffKind = diffKind;
      }
      return lines;
    };
    return {
      before: coarse(
        before,
        previous,
        before === after && previous === globals ? undefined : 'delete',
      ),
      after: coarse(
        after,
        globals,
        before === after && previous === globals ? undefined : 'insert',
      ),
    };
  }
  function side(text: string, context: MarkupGlobals) {
    const keys: string[] = [];
    // Word, icon, link, and title spans, plus one structure token per line, in render order.
    const tokens: (DiffSpan | DiffLine)[] = [];
    // The rendered line of each token and whether it carries ink, for presentDiff's line groups.
    const lineOf: number[] = [];
    const inks: number[] = [];
    let lineIndex = 0;
    const split = (parts: MarkupSpan[], context: unknown): DiffSpan[] =>
      parts.flatMap((part) => {
        const words =
          part.link || part.title || part.text === undefined
            ? [part.text]
            : (part.text.match(/\s+|[^\s]+/g) ?? []);
        return words.map((text) => {
          const span = { ...part, text };
          tokens.push(span);
          lineOf.push(lineIndex);
          inks.push(inkOf(span));
          // One whitespace-free diff token per rendered word, icon, link, or title.
          keys.push(encodeURIComponent(JSON.stringify([span, context])));
          return span;
        });
      });
    const lines: DiffLine[] = parseMarkup(text, context).lines.map((source) => {
      const line: DiffLine = { ...source };
      line.linesContent = source.linesContent && split(source.linesContent, source.classNames);
      line.table = source.table?.map((row) => ({
        ...row,
        rowContent: row.rowContent?.map((cell) => ({
          ...cell,
          cellContent: split(cell.cellContent, [
            source.classNames,
            row.classNames,
            cell.classNames,
            cell.colSpan,
            cell.rowSpan,
          ]),
        })),
      }));
      // Each line ends with one structure token, so an added or removed line
      // (break, spacer, or table) is marked in the same stream as words, on the
      // line it creates or removes; the spacer flag keeps a new blank line's
      // mark on that line. It carries no classes: a class change already marks
      // every span on its line, and a break change must own its mark alone.
      tokens.push(line);
      lineOf.push(lineIndex++);
      inks.push(0);
      keys.push(
        encodeURIComponent(
          JSON.stringify(['¶', !!source.table, source.classNames?.includes('spacer')]),
        ),
      );
      return line;
    });
    return { lines, tokens, lineOf, inks, keys: keys.join(' ') };
  }
  const left = side(before, previous),
    right = side(after, globals);
  let a = 0,
    b = 0;
  // Rendered lines that share an unchanged word, icon, link, or title:
  // [previous line, current line]. presentDiff aligns rows by them.
  const links: [number, number][] = [];
  for (const part of diffWords(left.keys, right.keys)) {
    const count = part.text.split(/\s+/).filter(Boolean).length;
    for (let i = 0; i < count; i++) {
      if (part.kind === 'equal' && left.inks[a]) links.push([left.lineOf[a], right.lineOf[b]]);
      if (part.kind !== 'insert') {
        if (part.kind === 'delete') left.tokens[a].diffKind = 'delete';
        a++;
      }
      if (part.kind !== 'delete') {
        if (part.kind === 'insert') right.tokens[b].diffKind = 'insert';
        b++;
      }
    }
  }
  for (const line of [...left.lines, ...right.lines]) eachRun(line, compact);
  const result: { before: DiffLine[]; after: DiffLine[]; rows?: DiffRow[] } = {
    before: left.lines,
    after: right.lines,
  };
  lineLinks.set(result, links);
  return result;
}

type Diff = ReturnType<typeof renderedDiff>;
const lineLinks = new WeakMap<Diff, [number, number][]>();

/** Visible characters of a span (an icon, link, or title counts at least one); 0 for whitespace. */
function inkOf(span: DiffSpan): number {
  if (span.text === undefined) return span.classNames?.length ? 1 : 0;
  return span.text.replace(/\s+/g, '').length || (span.link || span.title ? 1 : 0);
}

/** Apply `update` to every run of spans a line renders (its content and table cells). */
function eachRun(line: DiffLine, update: (parts: DiffSpan[]) => DiffSpan[]) {
  if (line.linesContent) line.linesContent = update(line.linesContent);
  for (const row of line.table ?? [])
    for (const cell of row.rowContent ?? []) cell.cellContent = update(cell.cellContent);
}

// Restore contiguous runs so unchanged paragraphs retain the preview's small DOM.
export function compact(parts: DiffSpan[]): DiffSpan[] {
  const result: DiffSpan[] = [];
  for (const part of parts) {
    const last = result.at(-1);
    if (
      last &&
      last.text !== undefined &&
      part.text !== undefined &&
      !last.link &&
      !part.link &&
      !last.title &&
      !part.title &&
      last.diffKind === part.diffKind &&
      last.enhanced === part.enhanced &&
      JSON.stringify(last.classNames) === JSON.stringify(part.classNames)
    )
      last.text += part.text;
    else result.push({ ...part });
  }
  return result;
}

/**
 * Rows of the two-column comparison. Lines linked by an unchanged word, icon, link, or title
 * anchor a row (the first link of each line, in order); the unlinked lines between two anchors
 * pair up in order, so a rewritten line still sits beside (or above) its replacement.
 */
export function alignRows(before: number, after: number, links: [number, number][]): DiffRow[] {
  const rows: DiffRow[] = [];
  let a = 0,
    b = 0;
  const gap = (toA: number, toB: number) => {
    while (a < toA || b < toB) rows.push([a < toA ? a++ : null, b < toB ? b++ : null]);
  };
  for (const [from, to] of links) {
    if (from < a || to < b) continue;
    gap(from, to);
    rows.push([a++, b++]);
  }
  gap(before, after);
  return rows;
}

export const comparisonRows = (diff: Diff) =>
  diff.rows ?? alignRows(diff.before.length, diff.after.length, lineLinks.get(diff) ?? []);

/**
 * Display form of a word diff, applied AFTER source accounting (accountHunks)
 * read it: it only adds marks, so every token a hunk claimed stays marked.
 * - Rows: previous and current lines aligned (alignRows), for both columns or
 *   old-above-new pairs.
 * - Runs: whitespace between two changes of one kind joins them, so adjacent
 *   changed words read as one highlight instead of one per word; spaces at a
 *   run's edge stay with the unchanged text beside it.
 */
export function presentDiff(diff: Diff): Diff {
  diff.rows = comparisonRows(diff);
  const plain = (part: DiffSpan) => part.text !== undefined && !part.link && !part.title;
  for (const line of [...diff.before, ...diff.after])
    eachRun(line, (parts) => {
      const joined = compact(
        parts.map((part, index) => {
          const kind = parts[index - 1]?.diffKind;
          return !part.diffKind &&
            kind &&
            kind === parts[index + 1]?.diffKind &&
            plain(part) &&
            !part.text!.trim()
            ? { ...part, diffKind: kind }
            : part;
        }),
      );
      // A run's edge spaces belong to the unchanged text beside it (the word
      // alignment may pair either space), so a highlight starts and ends on ink.
      return compact(
        joined.flatMap((part, index) => {
          const edges = plain(part) && part.diffKind && /^(\s*)(.*?\S)(\s*)$/s.exec(part.text!);
          if (!edges) return [part];
          const [, lead, ink, trail] = edges,
            outside = (text: string, neighbour?: DiffSpan) =>
              text && neighbour?.diffKind !== part.diffKind ? text : '';
          const before = outside(lead, joined[index - 1]),
            after = outside(trail, joined[index + 1]);
          const unmarked: DiffSpan = { ...part };
          delete unmarked.diffKind;
          return [
            ...(before ? [{ ...unmarked, text: before }] : []),
            {
              ...part,
              text: lead.slice(before.length) + ink + trail.slice(0, trail.length - after.length),
            },
            ...(after ? [{ ...unmarked, text: after }] : []),
          ];
        }),
      );
    });
  return diff;
}

/** The presented comparison of the Enhanced versions, for a text whose two versions differ. */
export const enhancedDiff = (
  before: string,
  after: string,
  globals: MarkupGlobals,
  previous?: MarkupGlobals,
) =>
  presentDiff(
    renderedDiff(
      before,
      after,
      variantGlobals(globals, true),
      true,
      previous && variantGlobals(previous, true),
    ),
  );
