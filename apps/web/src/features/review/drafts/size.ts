import { elementTagNames } from '@clarity/core';
import { withoutDurations } from './durations';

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
 *
 * "Durations only" may also add, remove, or change how long something lasts ("for 10 seconds").
 * Such a phrase never counts as changed words.
 */
export type DraftSize = 'numbers' | 'durations' | 'small' | 'large';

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

/** The line breaks are words of their own. */
const tokensAndBreaks = (text: string) =>
  withElements(text).replaceAll('\n', ' ¶ ').match(token) ?? [];

/** The words with every value replaced: texts that keep them all differ in numbers only. */
const shape = (text: string) =>
  tokensAndBreaks(text.replace(pair, '0')).map((found) => (isNumber.test(found) ? '0' : found));

function sameWords(before: string, after: string): boolean {
  const left = shape(before);
  const right = shape(after);
  return left.length === right.length && left.every((found, at) => kept(found, right[at]!));
}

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
  if (sameWords(before, after)) return 'numbers';
  const left = withoutDurations(before);
  const right = withoutDurations(after);
  if (sameWords(left, right)) return 'durations';
  // A phrase found in one text only must not count as more than its words.
  return Math.min(changedWords(before, after), changedWords(left, right)) <= smallEdit
    ? 'small'
    : 'large';
}

const lowerFirst = (word: string) => word.charAt(0).toLowerCase() + word.slice(1);
const isWord = /[\p{L}\d]/u;
/** What stands before a value that begins a sentence or a line. */
const starts = ['.', '¶', '•', undefined];
/** Without one of them alone, the rest says the opposite, or more than it did. */
const limits = /^(?:not|no|cannot|never|only|without|except|unless|\w+n['’]t)$/i;
/** May go along with it: "do not", ", but not", "no longer". */
const joining = /^(?:,|but|and|or|do|does|did|is|are|will|can|longer)$/i;

/** Whether the words around a cut mean something else without it: another value, or no "not". */
function misleads(left: string[], at: number, gone: string[], found: string | undefined): boolean {
  const before = left[at - 1];
  const value = before === '%' ? left[at - 2] : before;
  return (
    // Another value stands in its place now: "for 11 seconds (17 with …)" became "for 17". Only
    // whole sentences or lines may go before a value.
    (found !== undefined &&
      (isNumber.test(found) || found === '?') &&
      gone.some((word) => isNumber.test(word)) &&
      !(starts.includes(before) && starts.includes(gone.at(-1)))) ||
    // The value before it now counts for another word: "5 Range and 10 Handling" became "5 Handling".
    (value !== undefined &&
      isNumber.test(value) &&
      isWord.test(gone[0] ?? '') &&
      gone.some((word) => isNumber.test(word)) &&
      !starts.includes(gone.at(-1))) ||
    // The PvP value left its tag, and now counts for both.
    (gone.includes('pvp') && gone.lastIndexOf('<') > gone.lastIndexOf('>')) ||
    // A number lost its sign: `8?`, `10%`, `8+4`, `~8`.
    (before !== undefined && isNumber.test(before) && /^[?%+|~-]$/.test(gone[0] ?? '')) ||
    (found !== undefined && isNumber.test(found) && /^[+~-]$/.test(gone.at(-1) ?? '')) ||
    (gone.some((word) => limits.test(word)) &&
      gone.every((word) => limits.test(word) || joining.test(word)))
  );
}

/**
 * Whether a text only leaves parts of another one out. Where a sentence or a part between commas
 * went, "," or "and" may join the rest, and the next word may have another first letter. A cut that
 * gives a number another meaning is none.
 */
export function onlyLeavesOut(from: string, text: string): boolean {
  const left = tokensAndBreaks(from);
  let at = 0;
  let joints: string[] = [];
  for (const found of tokensAndBreaks(text)) {
    if (!joints.length && at < left.length && kept(left[at]!, found)) {
      at++;
      continue;
    }
    if (found === ',' || found === 'and') {
      joints.push(found);
      continue;
    }
    let next = at;
    while (next < left.length && !kept(lowerFirst(left[next]!), lowerFirst(found))) next++;
    const gone = left.slice(at, next);
    if (next === left.length || !gone.length || misleads(left, at, gone, found)) return false;
    // In place of a mere word, or of "or", it says something else.
    const joins = gone.some((word) => !isWord.test(word)) && !gone.includes('or');
    if (!joins && joints.some((joint) => !gone.includes(joint))) return false;
    joints = [];
    at = next + 1;
  }
  return !joints.length && !misleads(left, at, left.slice(at), undefined);
}
