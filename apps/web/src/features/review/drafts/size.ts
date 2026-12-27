/**
 * How much a draft changes, read from its two texts each time and never from a stored label.
 * "Numbers only" may change any value: also one inside a tag, in a `var` line, or in a
 * base/enhanced pair (a plain number that becomes a pair stays one value). A changed unit, sign,
 * word, or link is an edit.
 */
export type DraftSize = 'numbers' | 'small' | 'large';

/** Up to this many changed words and signs, a change can be judged from its line in the list. */
export const smallEdit = 6;

const number = String.raw`\d+(?:[.,]\d+)*`;
/** `{{20}{<enhanced/> 25}}`: one value with a second one for the enhanced version. */
const pair = new RegExp(String.raw`\{\{${number}\}\{(?:<enhanced\/>)?\s*${number}\}\}`, 'g');
/** Digits that name something: an import's or a link's target, or part of a word (`var d2`). */
const token = new RegExp(
  String.raw`https?:\/\/[^\s<>"')\]]+|\bfrom \d+|[\p{L}_]+[\p{L}\p{M}\p{N}_]*(?:['’][\p{L}\p{M}]+)*|${number}|[^\s\p{L}\p{N}_]`,
  'gu',
);
const isNumber = /^\d/;

const tokens = (text: string) => text.match(token) ?? [];

/** The text with every value replaced, spacing included: equal texts differ in numbers only. */
function shape(text: string): string {
  return text.replace(pair, '0').replace(token, (word) => (isNumber.test(word) ? '0' : word));
}

/** Changed words and signs; a replaced one counts once. */
export function changedWords(before: string, after: string): number {
  const left = tokens(before);
  const right = tokens(after);
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) start++;
  let endLeft = left.length;
  let endRight = right.length;
  while (endLeft > start && endRight > start && left[endLeft - 1] === right[endRight - 1]) {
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
      current[col] =
        left[start + row - 1] === right[start + col - 1]
          ? previous[col - 1]!
          : 1 + Math.min(previous[col - 1]!, previous[col]!, current[col - 1]!);
    previous = current;
  }
  return previous[cols]!;
}

export function draftSize(before: string, after: string): DraftSize {
  if (shape(before) === shape(after)) return 'numbers';
  return changedWords(before, after) <= smallEdit ? 'small' : 'large';
}
