import { elementTagNames } from '@clarity/core';

/**
 * How much a draft changes, read from its two texts each time and never from a stored label.
 * "Numbers only" may change any value: also one inside a tag, in a `var` line, or in a
 * base/enhanced pair (a plain number that becomes a pair stays one value). A changed unit, sign,
 * word, line break, or link is an edit; a changed space inside a line is not.
 *
 * The symbol and the tag of an element (`<solar/>Scorch`, `<solar Scorch />`) do not count while
 * they are only added to words that stay the same, or while a symbol becomes a tag of its element,
 * also over more words. Another element, or a removed symbol or tag, is an edit of the words it was
 * on.
 */
export type DraftSize = 'numbers' | 'small' | 'large';

/** Up to this many changed words and signs, a change can be judged from its line in the list. */
export const smallEdit = 6;

const number = String.raw`\d+(?:[.,]\d+)*`;
/** `{{20}{<enhanced/> 25}}`: one value with a second one for the enhanced version. */
const pair = new RegExp(String.raw`\{\{${number}\}\{(?:<enhanced\/>)?\s*${number}\}\}`, 'g');
const word = String.raw`[\p{L}_]+[\p{L}\p{M}\p{N}_]*(?:['’][\p{L}\p{M}]+)*`;
/** Between a word and the element that `withElements` gives it: `Scorch\uE000solar`. */
const mark = '\uE000';
/** Digits that name something: an import's or a link's target, or part of a word (`var d2`). */
const token = new RegExp(
  String.raw`https?:\/\/[^\s<>"')\]]+|\bfrom \d+|${word}(?:${mark}[a-z]+)?|${number}|[^\s\p{L}\p{N}_]`,
  'gu',
);
const isNumber = /^\d/;

const element = `(${elementTagNames.join('|')})`;
/** With the word's ending, which may stand after the tag: `<arc Jolt />'s`. */
const tag = new RegExp(String.raw`<${element} ([^<|[\]\n]+) \/>((?:['’]?\p{L}+)?)`, 'gu');
/** A symbol stands for the word after it, also past an amount: `<stasis/><pve 40 /> Slow`. */
const symbol = new RegExp(
  String.raw`<${element}\/>((?: *(?:x?[\d.,|?%]+(?![\d.,|?%])|<pv[ep] [^<>]*\/>)(?!\p{L}))* *['‘’"]?)(${word})`,
  'gu',
);
const everyWord = new RegExp(word, 'gu');

/** An amount that names what it counts: `<stasis/><pvp [50 Slow] />`. */
const counted = /<pv[ep] [^<>]*?(\p{L}{2,})/u;
const anyElement = new RegExp(`${tag.source}|${symbol.source}|<${element}\\/>`, 'gu');
/** Every tag and symbol in a text, with the words it stands for. */
export const elementMarks = (text: string) =>
  [...text.matchAll(anyElement)].map(([, tagged, words, , ahead, amount, next, alone]) => ({
    tag: tagged !== undefined,
    element: (tagged ?? ahead ?? alone)!,
    words: (words ?? amount?.match(counted)?.[1] ?? next ?? '').trim(),
  }));

/** Moves the elements from the markup onto their words. One without a word stays as it is. */
const withElements = (text: string) =>
  text
    .replace(symbol, `$2$3${mark}$1`)
    .replace(tag, (source, name: string, words: string, ending: string) => {
      const marked = (words + ending).replace(everyWord, (found) => found + mark + name);
      return marked === words + ending ? source : marked;
    });

const tokens = (text: string) => withElements(text).match(token) ?? [];

/** Whether a word stayed. An element may be new on it, but not another one, and not gone. */
const kept = (before: string, after: string) =>
  before === after || (!before.includes(mark) && after.startsWith(before + mark));

/** The words with every value replaced: texts that keep them all differ in numbers only. */
const shape = (text: string) =>
  (withElements(text.replace(pair, '0')).replaceAll('\n', ' ¶ ').match(token) ?? []).map((found) =>
    isNumber.test(found) ? '0' : found,
  );

/** Changed words and signs; a replaced one counts once, and a new element does not count. */
export function changedWords(before: string, after: string): number {
  const left = tokens(before);
  const right = tokens(after);
  let start = 0;
  while (start < left.length && start < right.length && kept(left[start]!, right[start]!)) start++;
  let endLeft = left.length;
  let endRight = right.length;
  while (endLeft > start && endRight > start && kept(left[endLeft - 1]!, right[endRight - 1]!)) {
    endLeft--;
    endRight--;
  }
  const rows = endLeft - start;
  const cols = endRight - start;
  // Far apart in length: no need to compare word by word to know that it is not small.
  if (Math.abs(rows - cols) > smallEdit) return Math.max(rows, cols);
  const width = cols + 1;
  // The least number of words to replace, add, or remove.
  let previous = Uint32Array.from({ length: width }, (_, col) => col);
  for (let row = 1; row <= rows; row++) {
    const current = new Uint32Array(width);
    current[0] = row;
    for (let col = 1; col <= cols; col++)
      current[col] = kept(left[start + row - 1]!, right[start + col - 1]!)
        ? previous[col - 1]!
        : 1 + Math.min(previous[col - 1]!, previous[col]!, current[col - 1]!);
    previous = current;
  }
  return previous[cols]!;
}

export function draftSize(before: string, after: string): DraftSize {
  const left = shape(before);
  const right = shape(after);
  if (left.length === right.length && left.every((found, at) => kept(found, right[at]!)))
    return 'numbers';
  return changedWords(before, after) <= smallEdit ? 'small' : 'large';
}
