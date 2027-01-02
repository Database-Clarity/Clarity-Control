import type { MarkupLine } from '@clarity/core';
import { diffWords } from '../../ui/diff/diffWords';
import { lineChanged, spansOf, type DiffSide } from './enhancedValues';
import { compact, type DiffLine, type DiffRow, type DiffSpan } from './renderedDiff';

/** A piece of a span: part of a word, or a symbol in or beside one. */
interface Bit {
  span: DiffSpan;
  /** Everything that styles or explains it: classes, link, and hover note. */
  dress: Set<string>;
  text?: string;
  from: number;
  kept?: boolean;
  /** Another value replaces it here, although the same value stands elsewhere in the text. */
  replaced?: DiffSpan['diffKind'];
}
/** A word, or one punctuation mark. */
interface Word {
  text: string;
  bits: Bit[];
}

/** A space, a punctuation mark, or a word: "1.25" and "30?" are words, the comma in "Range," is not. */
const PIECE = /\s+|[.,:;!"“”()]|(?:[^\s.,:;!"“”()]|[.,:](?=\d))+/g;
const PUNCTUATION = /^[.,:;!"“”()]$/;

/** A hover note: its words as one entry, and what each of them wears as entries of their own. */
function noteDress(note: MarkupLine[], prefix = 'note'): string[] {
  const words: string[] = [];
  const dress = note.flatMap((line, index) => {
    if (index) words.push('\n');
    return spansOf(line).flatMap(({ text, classNames, link, title }) => {
      const at = `${prefix} ${words.join('').length}`;
      if (text) words.push(text);
      return [
        ...[...(line.classNames ?? []), ...(classNames ?? [])].map((name) => `${at} ${name}`),
        ...(link ? [`${at} link ${link}`] : []),
        ...(title ? noteDress(title, at) : []),
      ];
    });
  });
  return [`${prefix} ${words.join('')}`, ...dress];
}

function cutWords(line: DiffLine) {
  const words: Word[] = [];
  /** The pieces of each span, in order; the space between words is a plain string. */
  const pieces: (Bit | string)[][] = [];
  let word: Word | undefined;
  for (const span of (line.linesContent ?? []) as DiffSpan[]) {
    const dress = new Set(
      [...(line.classNames ?? []), ...(span.classNames ?? [])].filter((name) => name !== undefined),
    );
    if (span.link) dress.add(`link ${span.link}`);
    if (span.title) for (const entry of noteDress(span.title)) dress.add(entry);
    pieces.push(
      (span.text === undefined ? [undefined] : (span.text.match(PIECE) ?? [])).map((text) => {
        if (text !== undefined && !text.trim()) {
          word = undefined;
          return text;
        }
        const alone = text !== undefined && PUNCTUATION.test(text);
        if (!word || alone) words.push((word = { text: '', bits: [] }));
        const bit: Bit = { span, dress, text, from: word.text.length };
        word.text += text ?? '';
        word.bits.push(bit);
        if (alone) word = undefined;
        return bit;
      }),
    );
  }
  return { words, pieces };
}

const within = (a: Set<string>, b: Set<string>) => [...a].every((name) => b.has(name));
const end = (bit: Bit) => bit.from + (bit.text?.length ?? 0);

/** Marks the pieces of a word that the same word on the other side shows too, with all they wear. */
function keep(own: Word, other: Word) {
  for (const bit of own.bits)
    bit.kept =
      bit.text === undefined
        ? other.bits.some(
            ({ text, from, dress }) =>
              text === undefined &&
              from === bit.from &&
              within(bit.dress, dress) &&
              within(dress, bit.dress),
          )
        : other.bits.every(
            (it) =>
              it.text === undefined ||
              end(it) <= bit.from ||
              it.from >= end(bit) ||
              within(bit.dress, it.dress),
          );
}

/** One value in the place of another: both are marked. */
function replace(old: Word[], now: Word[]) {
  if (old.length !== 1 || now.length !== 1 || old[0].text === now[0].text) return;
  if (![old[0], now[0]].every(({ text }) => /\d/.test(text))) return;
  for (const bit of old[0].bits) bit.replaced = 'delete';
  for (const bit of now[0].bits) bit.replaced = 'insert';
}

/** The line without the marks of its kept pieces. */
function clear(line: DiffLine, pieces: (Bit | string)[][]): DiffLine {
  const spans = ((line.linesContent ?? []) as DiffSpan[]).flatMap((span, index): DiffSpan[] => {
    const own = pieces[index];
    // A link or a hover note is one piece on the page.
    if (span.link || span.title || span.text === undefined) {
      const kept = own.every((piece) => typeof piece === 'string' || piece.kept);
      return [{ ...span, diffKind: kept ? undefined : span.diffKind }];
    }
    return own.map((piece, at) => {
      if (typeof piece === 'string') return { ...span, text: piece };
      // Punctuation that stays goes with the word it touches, so a changed word reads as one mark.
      const step = /["“(]/.test(piece.text!) && typeof own[at + 1] === 'object' ? 1 : -1;
      let to = at;
      while (PUNCTUATION.test((own[to] as Bit).text!) && typeof own[to + step] === 'object')
        to += step;
      const kept = piece.kept && (own[to] as Bit).kept;
      return {
        ...span,
        text: piece.text,
        diffKind: piece.replaced ?? (kept ? undefined : span.diffKind),
      };
    });
  });
  // A space keeps its mark only between two marked words.
  const joined = spans.map((span, index) =>
    span.diffKind &&
    span.text?.trim() === '' &&
    [spans[index - 1], spans[index + 1]].some((beside) => beside?.diffKind !== span.diffKind)
      ? { ...span, diffKind: undefined }
      : span,
  );
  return { ...line, linesContent: compact(joined) as MarkupLine['linesContent'] };
}

/**
 * For display: words that stay and only gain something (an element tag, a symbol, a color, bold, a
 * hover note, or a link) are marked on the new side alone, and words that only lose something on
 * the old side alone. Where one thing replaces another, both sides stay marked. The word diff
 * itself is left as it is, because the source check and the drafts list count its marks.
 */
export function keepWords<Side extends DiffSide>(diff: Side): Side {
  const before = [...diff.before];
  const after = [...diff.after];
  for (const [a, b] of diff.rows ?? []) {
    if (a === null || b === null || before[a].table || after[b].table) continue;
    if (!lineChanged(before[a]) && !lineChanged(after[b])) continue;
    const [old, now] = [cutWords(before[a]), cutWords(after[b])];
    const keys = ({ words }: typeof old) =>
      words
        .map(({ text, bits }) =>
          encodeURIComponent(
            JSON.stringify([
              text || bits.map(({ span }) => span.classNames),
              bits.some(({ span }) => span.diffKind),
              bits.some(({ span }) => span.enhanced),
            ]),
          ),
        )
        .join(' ');
    let [i, j] = [0, 0];
    let gap = [0, 0];
    const closeGap = () => replace(old.words.slice(gap[0], i), now.words.slice(gap[1], j));
    for (const { kind, text } of diffWords(keys(old), keys(now))) {
      const count = text.split(/\s+/).filter(Boolean).length;
      if (kind === 'equal') {
        closeGap();
        for (let at = 0; at < count; at++) {
          keep(old.words[i + at], now.words[j + at]);
          keep(now.words[j + at], old.words[i + at]);
        }
        gap = [i + count, j + count];
      }
      if (kind !== 'insert') i += count;
      if (kind !== 'delete') j += count;
    }
    closeGap();
    const lines = [clear(before[a], old.pieces), clear(after[b], now.pieces)];
    // Never leave a change without any mark.
    if (lines.some(lineChanged)) [before[a], after[b]] = lines;
  }
  return { ...diff, before, after };
}

const plainWords = (line: DiffLine) =>
  cutWords(line)
    .words.map(({ text }) => text)
    .filter((text) => text && !PUNCTUATION.test(text));

/**
 * The side that says all of a changed row in one column: the new line where the old one only gains
 * something, the old line where it only loses something. Undefined where both are needed, also for
 * an unmarked line whose words went to another row.
 */
export function onlySide(diff: DiffSide, [a, b]: DiffRow): 'old' | 'new' | undefined {
  if (a === null || b === null) return undefined;
  const old = diff.before[a];
  const now = diff.after[b];
  if (lineChanged(old) === lineChanged(now)) return undefined;
  const [quiet, marked] = lineChanged(now) ? [old, now] : [now, old];
  const left = plainWords(marked);
  const said = plainWords(quiet).every((word) => {
    const at = left.indexOf(word);
    if (at >= 0) left.splice(at, 1);
    return at >= 0;
  });
  return said ? (marked === now ? 'new' : 'old') : undefined;
}
