import type { MarkupGlobals } from '@clarity/core';
import { diffWords } from '../../../ui/diff/diffWords';
import { diagnosticGlobals } from '../../editor/diagnosticWorker';
import {
  presentDiff,
  renderedDiff,
  variantGlobals,
  type DiffLine,
  type DiffSpan,
} from '../../history/renderedDiff';
import { elementMarks } from './size';

/** One changed place as a reader sees it: `Kill energy` `15%` → `16.5%`. */
export interface ChangedBit {
  /** A few unchanged words before it; after another change close by, all the words between. */
  lead: string;
  before: string;
  after: string;
  /** The unchanged word after it, such as the unit of a number. */
  tail: string;
  /** Goes on right after the bit before it, in the same phrase. */
  joined?: true;
  /** Only the enhanced version shows it. */
  enhanced?: true;
}

const leadWords = 3;

/**
 * An arrow is an icon without text, and "1s → 0.5s" means nothing without it. A changed word with a
 * note (`title`) brings the note along: the change may be in there, where only a hover shows it.
 */
const spanText = (spans: readonly DiffSpan[]): string =>
  spans
    .map(({ text, classNames, title, diffKind }) => {
      const shown = text ?? (classNames?.includes('arrow') ? '→' : '');
      return title && diffKind ? `${shown}: ${title.map(lineText).join(' ').trim()}` : shown;
    })
    .join('');
function lineText(line: DiffLine | undefined): string {
  if (!line) return '';
  if (line.table)
    return line.table
      .map((row) => (row.rowContent ?? []).map((cell) => spanText(cell.cellContent)).join(' '))
      .join(' ');
  return spanText(line.linesContent ?? []);
}

const words = (text: string) => text.trim().split(/\s+/).filter(Boolean);
/** The words right before a change; a list's bullet is none. */
const leadOf = (text: string) =>
  words(text)
    .slice(-leadWords)
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .join(' ');

function lineBits(before: string, after: string): ChangedBit[] {
  const parts = diffWords(before, after);
  const bits: ChangedBit[] = [];
  for (let at = 0; at < parts.length; at++) {
    if (parts[at]!.kind === 'equal') continue;
    const between = words(parts[at - 1]?.text ?? '');
    const last = bits.at(-1);
    // Two changes a few words apart are one phrase; apart, both would repeat those words.
    const joined = last !== undefined && between.length <= leadWords + 1;
    const lead = joined ? between.join(' ') : leadOf(parts[at - 1]?.text ?? '');
    let removed = '';
    let added = '';
    // Changes with nothing but a space between them read as one.
    for (; at < parts.length; at++) {
      const { kind, text } = parts[at]!;
      if (kind === 'equal' && (text.trim() || at === parts.length - 1)) break;
      if (kind !== 'insert') removed += text;
      if (kind !== 'delete') added += text;
    }
    const tail = words(parts[at]?.text ?? '')[0] ?? '';
    const bit = { lead, before: words(removed).join(' '), after: words(added).join(' '), tail };
    if (bit.before === bit.after) continue;
    if (joined) last.tail = '';
    bits.push(joined ? { ...bit, joined } : bit);
  }
  return bits;
}

function renderedBits(before: string, after: string, globals: MarkupGlobals): ChangedBit[] {
  const diff = presentDiff(renderedDiff(before, after, globals));
  return diff.rows!.flatMap(([a, b]) =>
    lineBits(
      lineText(a === null ? undefined : diff.before[a]),
      lineText(b === null ? undefined : diff.after[b]),
    ),
  );
}

/** The arrow the game puts before an enhanced value; "Enhanced:" says it already. */
const plain = (text: string) => text.replaceAll('🡅', '');

const same = (a: ChangedBit, b: ChangedBit) => a.before === b.before && a.after === b.after;

/** What the reader sees change, base first, then what only the enhanced version shows. */
export function changedBits(before: string, after: string, globals: MarkupGlobals): ChangedBit[] {
  const reachable = diagnosticGlobals(`${before}\n${after}`, globals);
  const base = renderedBits(before, after, variantGlobals(reachable, false));
  // The enhanced version shows the base changes again: each of them answers for one, not for more.
  const left = [...base];
  const enhanced: ChangedBit[] = [];
  let previous = false;
  for (const bit of renderedBits(before, after, variantGlobals(reachable, true))) {
    const known = left.findIndex((other) => same(other, bit));
    if (known >= 0) {
      left.splice(known, 1);
      previous = false;
      continue;
    }
    // The words around it stand right before already: the row then has room for both values.
    const told = base.some(({ lead, tail }) => lead === bit.lead && tail === bit.tail);
    const bare = { before: plain(bit.before), after: plain(bit.after) };
    enhanced.push({
      ...bit,
      ...(bare.before !== bare.after && bare),
      lead: told ? '' : plain(bit.lead),
      tail: told ? '' : plain(bit.tail),
      // What it goes on from is not repeated here.
      joined: previous ? bit.joined : undefined,
      enhanced: true,
    });
    previous = true;
  }
  return [...base, ...enhanced];
}

/** The element tags and symbols that change, as `Scorch (Solar)`: an icon has no text above. */
export function changedTags(before: string, after: string): { added: string[]; removed: string[] } {
  const removed = elementMarks(before);
  const added = elementMarks(after).filter(({ tag, element, words }) => {
    const at = removed.findIndex(
      (other) => other.tag === tag && other.element === element && other.words === words,
    );
    if (at >= 0) removed.splice(at, 1);
    return at < 0;
  });
  // A symbol that became a tag is told once, as the tag.
  for (const { element, words } of added) {
    const at = removed.findIndex(
      (other) => other.element === element && other.words && words.includes(other.words),
    );
    if (at >= 0) removed.splice(at, 1);
  }
  const named = (list: typeof added) =>
    list.map(
      ({ element, words }) =>
        `${words && `${words} `}(${element.charAt(0).toUpperCase()}${element.slice(1)})`,
    );
  return { added: named(added), removed: named(removed) };
}
