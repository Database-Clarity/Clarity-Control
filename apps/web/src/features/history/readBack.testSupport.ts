import type { MarkupGlobals } from '@clarity/core';
import * as merging from './enhancedValues';
import { keepWords } from './keptWords';
import {
  compareDiffOutput,
  enhancedDiff,
  presentDiff,
  renderedDiff,
  type DiffLine,
  type DiffSpan,
} from './renderedDiff';

/** One visible character (`◆` is a symbol) with its look, its mark, and the word it belongs to. */
interface Glyph {
  sign: string;
  look: string;
  mark?: string;
  span: DiffSpan;
  word: number;
  /** An enhanced value starts here: the merge puts it after its base value and a no-break space. */
  beside: boolean;
}
function glyphsOf(line: DiffLine): Glyph[] {
  const glyphs: Glyph[] = [];
  let [word, space] = [0, ''];
  for (const span of merging.spansOf(line)) {
    const { classNames = [], link, title, text = '◆', diffKind } = span;
    const look = JSON.stringify([classNames, link, title?.map((note) => readBack(note).text)]);
    for (const sign of text)
      if (sign.trim()) {
        const beside = !!span.enhanced && space === '\u00a0';
        if (space && !beside) word++;
        glyphs.push({ sign, look, mark: diffKind, span, word, beside });
        space = '';
      } else space = sign;
  }
  return glyphs;
}

const VALUE = String.raw`\[?(?:(?<![\p{L}\d%])[~+−×x-])?(?:\d[\d.,]*|\?)\??(?:%|\p{L}{1,2})?\]?`;

/** What a reader learns of the enhanced line: as many values go as enhanced ones follow them. */
function readBack(line: DiffLine) {
  const kept: Glyph[] = [];
  const glyphs = glyphsOf(line);
  glyphs.forEach((glyph, index) => {
    const base = kept.at(-1)?.span;
    if (glyph.beside && (base?.link || base?.title)) {
      while (kept.at(-1)?.span === base) kept.pop();
    } else if (glyph.beside) {
      const end = glyphs.findIndex(
        ({ span, beside }, at) => at > index && (!span.enhanced || beside),
      );
      const run = glyphs.slice(index, end < 0 ? undefined : end);
      const count =
        run
          .map(({ sign }) => sign)
          .join('')
          .match(/\d[\d.,]*|(?<!\d)\?/g)?.length ?? 1;
      const values = new RegExp(`🡅?(?:${VALUE}[|/–-]){${count - 1}}${VALUE}$`, 'u');
      const dropped = values.exec(kept.map(({ sign }) => sign).join(''))?.[0] ?? '';
      kept.length -= [...dropped].length;
    }
    kept.push(glyph);
  });
  const words = new Map<number, Glyph[]>();
  for (const glyph of kept) words.set(glyph.word, [...(words.get(glyph.word) ?? []), glyph]);
  return {
    text: JSON.stringify([line.classNames ?? [], kept.map(({ sign, look }) => [sign, look])]),
    // A value has its two forms beside each other, and needs no mark of its own to be read.
    marks: [...words.values()]
      .filter((signs) => signs.some(({ mark }) => mark))
      .map((signs) => signs.map(({ sign }) => sign).join(''))
      .filter((text) => !/[\d?]/.test(text))
      .join(' '),
  };
}

/**
 * The enhanced rows with a mark that a reader cannot learn of: not listed below, and no shown row
 * reads back to exactly the same words, look, arrows, line style, sides, and marks.
 */
export function unreadRows(
  before: string,
  after: string,
  globals: MarkupGlobals,
  withEnhancedValues = merging.withEnhancedValues,
) {
  const output = compareDiffOutput(before, after, globals);
  const frame = output.base ? 'base' : 'enhanced';
  const enhanced = enhancedDiff(before, after, globals);
  const base = presentDiff(renderedDiff(before, after, globals));
  const { diff, rest } = withEnhancedValues(base, enhanced, frame);
  const seen = keepWords(diff);
  const marked = (line?: DiffLine) => !!line && glyphsOf(line).some(({ mark }) => mark);
  const cells = (from: merging.DiffSide, [a, b]: [number | null, number | null]) =>
    [from.before[a ?? -1], from.after[b ?? -1]].map((line) =>
      line && glyphsOf(line).length ? line : undefined,
    );
  const key = (lines: (DiffLine | undefined)[]) =>
    JSON.stringify(lines.map((line) => line && readBack(line)));
  const shown = diff.rows!.map((row) => ({
    text: key(cells(diff, row)),
    marked: cells(seen, row).some(marked),
  }));
  const rows = enhanced.rows!.filter((row) => cells(enhanced, row).some(marked));
  return {
    rows: rows.length,
    unread: rows
      .filter((row) => {
        if (frame === 'base' && rest.includes(row)) return false;
        const text = key(cells(enhanced, row));
        return !shown.some((it) => it.marked && it.text === text);
      })
      .map((row) =>
        cells(enhanced, row)
          .map(
            (line) =>
              line &&
              merging
                .spansOf(line)
                .map((span) => span.text ?? '◆')
                .join(''),
          )
          .join(' → '),
      ),
  };
}
