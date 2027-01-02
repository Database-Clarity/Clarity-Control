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

/**
 * All that a reader sees of a line: its words, their look, links, hover notes, and arrows, the style
 * of the line, and the marked words. Not the mark of a word that holds a value: a value that both
 * versions share has the base mark, and the other side of its row tells what each version does.
 */
function readingOf(line: DiffLine): string {
  if (line.table) return JSON.stringify(line);
  const spans = (line.linesContent ?? []) as DiffSpan[];
  const look = spans
    .map(({ text, classNames, link, title }) => ({
      text: text?.replace(/\s+/g, ''),
      classNames: classNames?.length ? classNames : undefined,
      link,
      note: title?.map(readingOf),
      // Only a note keeps its span apart from the text beside it.
      title: title && [],
    }))
    .filter(({ text, link, title }) => text !== '' || link || title);
  const words = [{ text: '', mark: '' }];
  for (const { text = '◆', diffKind = '' } of spans)
    for (const part of text.match(/\s+|\S+/g) ?? []) {
      if (!part.trim()) words.push({ text: '', mark: '' });
      else {
        const word = words.at(-1)!;
        word.text += part;
        word.mark ||= diffKind;
      }
    }
  const marked = words.filter(({ text, mark }) => mark && !/[\d?]/.test(text));
  return JSON.stringify([line.classNames ?? [], compact(look), marked]);
}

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

/** A line or value with both versions, and what it says about the enhanced one alone. */
interface Merged<Shown> {
  shown: Shown;
  read: Shown;
}

/** The base value, then the enhanced one. A value that is the same in both stands once. */
function mergeValue(base: Value, enhanced: Value): Merged<DiffSpan[]> {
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
    return { shown: [...base.arrow, ...base.spans, space, ...wear(next)], read: next };
  }
  const arrow = base.arrow.length ? base.arrow : wear(enhanced.arrow);
  const spans = base.spans.map((span, index): Merged<DiffSpan> => {
    // A hover note can hold the value: the note then shows both.
    const other = enhanced.spans[index];
    if (!span.title || !other?.title) return { shown: span, read: span };
    const notes = span.title.map((line, at) => mergeLine(line, other.title![at]));
    const diffKind = span.diffKind ?? other.diffKind;
    return {
      shown: { ...span, diffKind, title: notes.map(({ shown }) => shown) },
      read: { ...span, diffKind, title: notes.map(({ read }) => read) },
    };
  });
  return {
    shown: [...arrow, ...spans.map(({ shown }) => shown)],
    read: [...arrow, ...spans.map(({ read }) => read)],
  };
}

/** The base line with both values, as far as the two versions have the same values in order. */
function mergeLine(base: DiffLine, enhanced?: DiffLine): Merged<DiffLine> {
  const [a, b] = [cut(base), cut(enhanced ?? {})];
  if (base.table || a.values.length !== b.values.length) return { shown: base, read: base };
  const merged: DiffSpan[] = [];
  const read: DiffSpan[] = [];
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
    merged.push(...a.values[from].text, ...value.shown);
    read.push(...a.values[from].text, ...value.read);
    // The mark of the base value ends with it: no lone marked dot after the enhanced one.
    const last = value.shown.at(-1)!;
    const next = a.values[to]?.text ?? a.rest;
    const dot = /^[^\s\p{L}\p{N}]+/u.exec(next[0]?.text ?? '')?.[0];
    if (last.enhanced && !last.diffKind && dot) {
      const [span] = next.splice(0, 1);
      const more = span.text!.slice(dot.length);
      next.unshift({ ...span, text: dot, diffKind: undefined });
      if (more) next.splice(1, 0, { ...span, text: more });
    }
  }
  const line = (spans: DiffSpan[]) => ({ ...base, linesContent: compact([...spans, ...a.rest]) });
  return { shown: line(merged), read: line(read) };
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

/**
 * The comparison with the enhanced values in place, each with the mark of its own version's
 * comparison. A row is merged only if it can be read back: without the base values that have an
 * enhanced one beside them, it is exactly the enhanced row, on the same sides. `rest` holds the
 * other enhanced rows that change, stand on one side only, or have a base row that changes.
 * With `frame` "enhanced" the enhanced lines are kept, and the base values join them.
 */
export function withEnhancedValues(
  base: DiffSide,
  enhanced: DiffSide,
  frame: 'base' | 'enhanced' = 'base',
) {
  const own = { base, enhanced }[frame];
  const readable = (side: 'before' | 'after') => {
    const pairs = new Map<number, { base: number; line?: DiffLine }>();
    for (const pair of pairLines(base[side], enhanced[side])) {
      const line = enhanced[side][pair.enhanced];
      const { shown, read } = mergeLine(base[side][pair.base], line);
      const same = pair.same && !line.table && readingOf(read) === readingOf(line);
      pairs.set(pair.enhanced, { base: pair.base, line: same ? shown : undefined });
    }
    return pairs;
  };
  const pairs = { before: readable('before'), after: readable('after') };
  // A side with a blank line reads like a side without one.
  const inked = (diff: DiffSide, [a, b]: DiffRow): DiffRow => [
    a !== null && isBlank(diff.before[a]) ? null : a,
    b !== null && isBlank(diff.after[b]) ? null : b,
  ];
  const baseRows = new Set((base.rows ?? []).map((row) => String(inked(base, row))));
  const diff = { before: [...own.before], after: [...own.after], rows: own.rows };
  let merged = 0;
  const rest = (enhanced.rows ?? []).filter((row) => {
    const lines = (['before', 'after'] as const).map((side, at) => {
      const index = inked(enhanced, row)[at];
      return index === null ? null : { side, index, pair: pairs[side].get(index) };
    });
    const inks = lines.filter((line) => line !== null);
    if (!inks.length) return false;
    if (
      inks.every(({ pair }) => pair?.line) &&
      baseRows.has(String(lines.map((line) => line && line.pair!.base)))
    ) {
      for (const { side, index, pair } of inks) {
        const kept = frame === 'base' ? pair!.base : index;
        diff[side][kept] = { ...own[side][kept], linesContent: pair!.line!.linesContent };
        merged++;
      }
      return false;
    }
    // A line that was split off or joined stands on one side without a mark of its own.
    return (
      inks.length === 1 ||
      inks.some(
        ({ side, index, pair }) =>
          lineChanged(enhanced[side][index]) || (pair && lineChanged(base[side][pair.base])),
      )
    );
  });
  const inkedLines = [...own.before, ...own.after].filter((line) => !isBlank(line)).length;
  /** `complete`: every line of the kept version stands beside its other version. */
  return { diff, rest, complete: merged === inkedLines };
}
