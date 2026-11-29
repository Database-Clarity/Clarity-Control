import { diffWords } from '../../ui/diff/diffWords';
import { alignRows, type DiffRow } from './renderedDiff';

export interface RawPart {
  text: string;
  kind?: 'insert' | 'delete';
}
export interface RawLine {
  /** 1-based source line number. */
  number: number;
  parts: RawPart[];
  /** The line's own break was removed (joined to the next) or added (split here). */
  breakKind?: 'insert' | 'delete';
}
export interface RawDiff {
  before: RawLine[];
  after: RawLine[];
  rows: DiffRow[];
}

/**
 * Source tokens: line breaks, other whitespace, whole markup tokens (a tag, `${…}`, `#name`),
 * then words. A tag is never split, so `<stasis/>Slow` → `<stasis Slow />` reads as one removed
 * and one added token.
 */
export const rawTokens = (text: string) =>
  text.match(/\n|[^\S\n]+|<[^<>\n]*>|\$\{[^}\n]*\}|#[\w-]+|[^\s<#$]+|[<#$]/g) ?? [];

/** A word diff of source text on whole markup tokens, split into aligned numbered lines. */
export function rawDiff(before: string, after: string): RawDiff {
  const left = rawTokens(before),
    right = rawTokens(after);
  const key = (tokens: string[]) => tokens.map((token) => encodeURIComponent(token)).join(' ');
  const sides = {
    before: [{ number: 1, parts: [] }] as RawLine[],
    after: [{ number: 1, parts: [] }] as RawLine[],
  };
  const links: [number, number][] = [];
  const push = (side: RawLine[], text: string, kind?: RawPart['kind']) => {
    const line = side.at(-1)!;
    if (text === '\n') {
      if (kind) line.breakKind = kind;
      side.push({ number: line.number + 1, parts: [] });
      return;
    }
    const last = line.parts.at(-1);
    if (last && last.kind === kind) last.text += text;
    else line.parts.push(kind ? { text, kind } : { text });
  };
  let a = 0,
    b = 0;
  for (const part of diffWords(key(left), key(right))) {
    const count = part.text.split(/\s+/).filter(Boolean).length;
    for (let i = 0; i < count; i++) {
      if (part.kind === 'equal') {
        if (left[a].trim()) links.push([sides.before.length - 1, sides.after.length - 1]);
        push(sides.before, left[a++]);
        push(sides.after, right[b++]);
      } else if (part.kind === 'delete') push(sides.before, left[a++], 'delete');
      else push(sides.after, right[b++], 'insert');
    }
  }
  // An empty side has no lines at all (a new or deleted text).
  if (!before) sides.before = [];
  if (!after) sides.after = [];
  for (const line of [...sides.before, ...sides.after]) line.parts = joinRuns(line.parts);
  return {
    ...sides,
    rows: alignRows(sides.before.length, sides.after.length, links),
  };
}

/** Whitespace between two changes of one kind joins them into one mark. */
function joinRuns(parts: RawPart[]): RawPart[] {
  const result: RawPart[] = [];
  parts.forEach((part, index) => {
    const kind =
      !part.kind && !part.text.trim() && parts[index - 1]?.kind === parts[index + 1]?.kind
        ? parts[index - 1]?.kind
        : part.kind;
    const last = result.at(-1);
    if (last && last.kind === kind) last.text += part.text;
    else result.push(kind ? { text: part.text, kind } : { text: part.text });
  });
  return result;
}
