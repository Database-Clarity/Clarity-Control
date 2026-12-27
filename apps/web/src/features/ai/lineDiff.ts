/**
 * One change between two texts, as an edit of the first: replacing `before.slice(from, to)` with
 * `insert` turns it into the second. `old` is the replaced text (what Undo puts back).
 */
export interface LineEdit {
  from: number;
  to: number;
  insert: string;
  old: string;
  /** Starts at the line break before its lines (a run at the end of a longer text). */
  lead: boolean;
  /** Ends with its last line's line break (a run with unchanged lines after it). */
  trail: boolean;
}

/** Each line's start offset, plus a virtual one past the end (length + 1). */
function starts(lines: readonly string[]): number[] {
  const at = [0];
  for (const line of lines) at.push(at[at.length - 1]! + line.length + 1);
  return at;
}

/**
 * The line-level changes from `before` to `after`, one edit per run of changed lines, in order.
 * Unchanged lines are never part of an edit. A run in the middle covers whole lines with their
 * line breaks; a run at the end starts at the line break before it (the last line has none).
 */
export function lineEdits(before: string, after: string): LineEdit[] {
  if (before === after) return [];
  // A text with no ink has no line worth keeping: a full draft (or a cleared text) is one change,
  // so blank lines in it cannot anchor and split it into pieces.
  if (!/\S/u.test(before) || !/\S/u.test(after))
    return [{ from: 0, to: before.length, insert: after, old: before, lead: false, trail: false }];
  const left = before.split('\n');
  const right = after.split('\n');
  let head = 0;
  while (head < left.length && head < right.length && left[head] === right[head]) head++;
  let tail = 0;
  while (
    tail < left.length - head &&
    tail < right.length - head &&
    left[left.length - 1 - tail] === right[right.length - 1 - tail]
  )
    tail++;
  const rows = left.length - head - tail;
  const cols = right.length - head - tail;
  // Longest common subsequence of the middle lines; [i, j] pairs of equal lines, in order.
  const pairs: [number, number][] = [];
  if (rows && cols && rows * cols <= 250_000) {
    const width = cols + 1;
    const table = new Uint32Array((rows + 1) * width);
    for (let i = rows - 1; i >= 0; i--)
      for (let j = cols - 1; j >= 0; j--)
        table[i * width + j] =
          left[head + i] === right[head + j]
            ? 1 + table[(i + 1) * width + j + 1]!
            : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    let i = 0;
    let j = 0;
    while (i < rows && j < cols) {
      if (left[head + i] === right[head + j]) pairs.push([head + i++, head + j++]);
      else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i++;
      else j++;
    }
  }
  pairs.push([left.length - tail, right.length - tail]);
  const leftAt = starts(left);
  const rightAt = starts(right);
  const edits: LineEdit[] = [];
  let i = head;
  let j = head;
  for (const [nextI, nextJ] of pairs) {
    if (nextI > i || nextJ > j) {
      // Lines i..nextI of `before` became lines j..nextJ of `after`.
      const atEnd = nextI === left.length && nextJ === right.length;
      const step = atEnd && i > 0 && j > 0 ? 1 : 0;
      const from = leftAt[i]! - step;
      const to = Math.min(before.length, leftAt[nextI]! - (atEnd ? 1 : 0));
      const insertFrom = rightAt[j]! - step;
      const insertTo = Math.min(after.length, rightAt[nextJ]! - (atEnd ? 1 : 0));
      edits.push({
        from,
        to,
        insert: after.slice(insertFrom, insertTo),
        old: before.slice(from, to),
        lead: step === 1,
        trail: !atEnd,
      });
    }
    i = nextI + 1;
    j = nextJ + 1;
  }
  // A blank line can match at the edge of a run (an empty line at the start or end of the text
  // has no character to anchor), splitting one insertion into edits with no old text between
  // them. Join those: the inserted text is one change, and every new line keeps its wash.
  const joined: LineEdit[] = [];
  for (const edit of edits) {
    const previous = joined.at(-1);
    if (previous && previous.to === edit.from) {
      previous.to = edit.to;
      previous.old += edit.old;
      previous.insert += edit.insert;
      previous.trail = edit.trail;
    } else joined.push({ ...edit });
  }
  return joined;
}

let nextId = 1;
/** Names one proposed change, in the editor and in Review alike. */
export const changeId = () => nextId++;

/** The lines an old text showed, for the read-only block (no lines for an insertion). */
export function oldLines({ old, lead, trail }: Pick<LineEdit, 'old' | 'lead' | 'trail'>) {
  if (!old) return [];
  return old.slice(lead ? 1 : 0, trail ? -1 : undefined).split('\n');
}
