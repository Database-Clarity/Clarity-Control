import type { MarkupLine } from '@clarity/core';
import { compareRenders } from '../preview/compare';
import { compact, type DiffLine, type DiffRow, type DiffSpan } from './renderedDiff';

export interface DiffSide {
  before: DiffLine[];
  after: DiffLine[];
  rows?: DiffRow[];
}

/** A number, or the `?` that stands for an unknown one. Some languages group digits by a space. */
const NUMBER = String.raw`(?:(?<![\p{L}\d%])[~+−×x-])?(?:\d+(?:[.,]\d+|[\u00a0\u202f]\d{3})*|\?)\??`;
const NUMBERS = new RegExp(NUMBER, 'gu');
/** The number as it reads: with its unit (`5%`, `7s`) and the brackets of a PvP value. */
const VALUES = new RegExp(String.raw`(\[?${NUMBER}(?:%|\p{Script=Latin}{1,2}(?!\p{L}))?\]?)`, 'u');
/** What joins the values of a list or a range. */
const JOINT = /^[|/–-]$/;

const isArrow = (span: DiffSpan) => span.text === '🡅';
const textOf = (spans: DiffSpan[]) => spans.map((span) => span.text).join('');

/** How words look, without their spaces and arrows: a merged line shows them in the base form. */
const lookOf = (spans: DiffSpan[]) =>
  JSON.stringify(
    compact(
      spans
        .filter((span) => !isArrow(span))
        .map(({ text, classNames, link }) => ({
          text: text?.replace(/\s+/g, ''),
          classNames: classNames?.length ? classNames : undefined,
          link,
        }))
        .filter(({ text }) => text !== ''),
    ),
  );

/** The words of a line: numbers read `#`, and the enhanced arrow is left out. */
const wordsOf = (line: MarkupLine): string =>
  line.table
    ? JSON.stringify(line.table)
    : (line.linesContent ?? [])
        .map(({ text, classNames, link, title }) => {
          const words = text?.replace(/🡅/gu, '').replace(NUMBERS, '#');
          return words !== undefined && !link && !title
            ? words
            : JSON.stringify([words ?? classNames, link, title?.map(wordsOf)]);
        })
        .join('')
        .replace(/\s+/g, ' ')
        .trim();

/** A value (or a link or hover note, which can hold one), with the text and the arrow before it. */
interface Value {
  text: DiffSpan[];
  arrow: DiffSpan[];
  spans: DiffSpan[];
}
function cut(line: DiffLine) {
  const values: Value[] = [];
  let text: DiffSpan[] = [];
  let arrow: DiffSpan[] = [];
  const add = (span: DiffSpan, value: boolean) => {
    if (value) {
      values.push({ text, arrow, spans: [span] });
      [text, arrow] = [[], []];
    } else if (isArrow(span) || (arrow.length && span.text?.trim() === '')) arrow.push(span);
    else {
      text.push(...arrow, span);
      arrow = [];
    }
  };
  for (const span of (line.linesContent ?? []) as DiffSpan[])
    if (span.text === undefined || span.link || span.title) add(span, !!(span.link || span.title));
    else
      for (const run of span.text.split(/(🡅)/u))
        run.split(VALUES).forEach((part, index) => {
          if (part) add({ ...span, text: part }, index % 2 === 1);
        });
  return { values, rest: [...text, ...arrow] };
}

/**
 * The base value, then the enhanced one. A value that is the same in both stands once. Undefined
 * where it reads the same and looks different.
 */
function mergeValue(base: Value, enhanced: Value): DiffSpan[] | undefined {
  const wear = (spans: DiffSpan[]) =>
    spans.map((span) => ({
      ...span,
      enhanced: enhanced.arrow.length ? ('arrow' as const) : ('plain' as const),
    }));
  if (textOf(base.spans) !== textOf(enhanced.spans)) {
    const next = [...enhanced.arrow, ...enhanced.spans];
    const kind = base.spans.at(-1)!.diffKind;
    // No line break between the two.
    const space: DiffSpan = { text: '\u00a0' };
    if (kind && kind === next[0].diffKind) space.diffKind = kind;
    return [...base.arrow, ...base.spans, space, ...wear(next)];
  }
  if (lookOf(base.spans) !== lookOf(enhanced.spans)) return;
  // The base arrow would hide that the enhanced version has none.
  if (base.arrow.length && !enhanced.arrow.length) return;
  const spans: DiffSpan[] = [];
  for (const [index, span] of base.spans.entries()) {
    // A hover note can hold the value: the note then shows both.
    const note = enhanced.spans[index]?.title;
    if (!span.title || !note) {
      spans.push(span);
      continue;
    }
    const title = span.title.map((line, at) => mergeLine(line, note[at]));
    if (!title.every((line) => line !== undefined)) return;
    spans.push({ ...span, title, diffKind: span.diffKind ?? enhanced.spans[index].diffKind });
  }
  return [...(base.arrow.length ? base.arrow : wear(enhanced.arrow)), ...spans];
}

/** The base line with both values, for two versions with the same words. */
function mergeLine(base: DiffLine, enhanced: DiffLine): DiffLine | undefined {
  if (base.table || enhanced.table) return;
  const lineLook = ({ classNames }: DiffLine) => JSON.stringify(classNames ?? []);
  if (lineLook(base) !== lineLook(enhanced)) return;
  const [a, b] = [cut(base), cut(enhanced)];
  // An arrow in front of plain words has no value to stand beside.
  const loose = ({ values, rest }: typeof a) =>
    [...values.flatMap(({ text }) => text), ...rest].filter(isArrow).length;
  if (a.values.length !== b.values.length || loose(a) !== loose(b)) return;
  const words = ({ values, rest }: typeof a) => [...values.map(({ text }) => text), rest];
  const enhancedWords = words(b);
  if (words(a).some((text, index) => lookOf(text) !== lookOf(enhancedWords[index]))) return;
  const merged: DiffSpan[] = [];
  for (let from = 0, to; from < a.values.length; from = to) {
    // A list with one arrow stays whole (3|6 🡅4|8); an arrow of its own starts a new pair.
    to = from + 1;
    while (JOINT.test(textOf(a.values[to]?.text ?? [])) && !b.values[to].arrow.length) to++;
    const whole = (values: Value[]): Value => ({
      ...values[from],
      spans: values
        .slice(from, to)
        .flatMap(({ text, arrow, spans }, index) =>
          index ? [...text, ...arrow, ...spans] : spans,
        ),
    });
    const value = mergeValue(whole(a.values), whole(b.values));
    if (!value) return;
    merged.push(...a.values[from].text, ...value);
    // The mark of the base value ends with it: no lone marked dot after the enhanced one.
    const last = value.at(-1)!;
    const next = a.values[to]?.text ?? a.rest;
    const dot = /^[^\s\p{L}\p{N}]+/u.exec(next[0]?.text ?? '')?.[0];
    if (last.enhanced && !last.diffKind && dot) {
      const [span] = next.splice(0, 1);
      const more = span.text!.slice(dot.length);
      next.unshift({ ...span, text: dot, diffKind: undefined });
      if (more) next.splice(1, 0, { ...span, text: more });
    }
  }
  return { ...base, linesContent: compact([...merged, ...a.rest]) };
}

/** The lines of two versions, paired by their words as the preview's Compare view pairs lines. */
function pairLines(base: DiffLine[], enhanced: DiffLine[]) {
  const lines = (side: DiffLine[]) =>
    side.map((line): MarkupLine => ({ linesContent: [{ text: wordsOf(line) }] }));
  const [a, b] = [lines(base), lines(enhanced)];
  return compareRenders(a, b, true).lines.flatMap(({ kind, line, baseLine }) =>
    baseLine
      ? [{ same: kind === 'same', base: a.indexOf(baseLine), enhanced: b.indexOf(line) }]
      : [],
  );
}

/** The spans of a line (its content and table cells). */
export const spansOf = (line: DiffLine): DiffSpan[] => [
  ...((line.linesContent ?? []) as DiffSpan[]),
  ...(line.table ?? []).flatMap((row) =>
    (row.rowContent ?? []).flatMap((cell) => cell.cellContent as DiffSpan[]),
  ),
];
const isBlank = (line?: DiffLine) =>
  !line || spansOf(line).every((span) => span.text?.trim() === '' && !span.link && !span.title);
export const lineChanged = (line?: DiffLine) =>
  !!line && (!!line.diffKind || spansOf(line).some((span) => span.diffKind));
/** A mark on a word or symbol, not only on the line break. */
const wordChanged = (line?: DiffLine) =>
  !!line && spansOf(line).some((span) => span.diffKind && span.text?.trim() !== '');

/**
 * The comparison with the enhanced values in place. A line whose enhanced version differs only in
 * values shows both, each with the mark of its own version's comparison. `rest` holds the enhanced
 * rows that this cannot show: changed lines that only Enhanced has, or that have other words there.
 * One rule stands above the merge: where the enhanced row has a mark and the merged one has none,
 * the enhanced row is shown whole, without merged values. So no change is ever hidden.
 * With `frame` "enhanced" the enhanced lines are kept, and the base values join them.
 */
export function withEnhancedValues(
  base: DiffSide,
  enhanced: DiffSide,
  frame: 'base' | 'enhanced' = 'base',
) {
  const own = { base, enhanced }[frame];
  const merge = (side: 'before' | 'after') => {
    const lines = [...own[side]];
    // The line that shows each merged enhanced line.
    const shown = new Map<number, number>();
    // Enhanced lines with other words, whose base line changed.
    const differ = new Set<number>();
    for (const pair of pairLines(base[side], enhanced[side])) {
      const line = pair.same && mergeLine(base[side][pair.base], enhanced[side][pair.enhanced]);
      if (line) {
        const kept = pair[frame];
        lines[kept] = { ...own[side][kept], linesContent: line.linesContent };
        shown.set(pair.enhanced, kept);
      } else if (lineChanged(base[side][pair.base])) differ.add(pair.enhanced);
    }
    return {
      lines,
      complete: lines.every((line, index) => isBlank(line) || line !== own[side][index]),
      isShown: (index: number | null) =>
        index === null || shown.has(index) || isBlank(enhanced[side][index]),
      changed: (index: number | null) =>
        index !== null && (lineChanged(enhanced[side][index]) || differ.has(index)),
      line: (index: number | null) => lines[shown.get(index ?? -1) ?? -1],
      unmerge: (index: number | null) => {
        const kept = shown.get(index ?? -1);
        if (kept !== undefined) lines[kept] = own[side][kept];
      },
    };
  };
  const [before, after] = [merge('before'), merge('after')];
  const hidden = ([a, b]: DiffRow) =>
    (wordChanged(enhanced.before[a ?? -1]) || wordChanged(enhanced.after[b ?? -1])) &&
    !wordChanged(before.line(a)) &&
    !wordChanged(after.line(b));
  const rest: DiffRow[] = [];
  for (const row of enhanced.rows ?? []) {
    const [a, b] = row;
    if (!before.changed(a) && !after.changed(b)) continue;
    const whole = hidden(row);
    if (before.isShown(a) && after.isShown(b) && !whole) continue;
    rest.push(row);
    // With the enhanced lines kept, the row stands whole in its own place.
    if (whole || frame === 'enhanced') {
      before.unmerge(a);
      after.unmerge(b);
    }
  }
  return {
    diff: { before: before.lines, after: after.lines, rows: own.rows },
    rest,
    /** Every line of the kept version stands beside its other version. */
    complete: before.complete && after.complete,
  };
}
