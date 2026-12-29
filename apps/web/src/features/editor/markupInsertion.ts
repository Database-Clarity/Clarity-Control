import { isolateHistory } from '@codemirror/commands';
import { EditorSelection, EditorState, Transaction, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import {
  extractBlocks,
  extractVariables,
  markupColors,
  markupCommentContext,
  markupEmpty,
  markupIcons,
  markupImports,
  markupInlineRanges,
  markupLineClasses,
  markupRetired,
  scanBaseEnhanced,
  variableReferences,
  type MarkupGlobals,
} from '@clarity/core';
import {
  markupConditionMatches,
  markupConditions,
} from '../../../../../packages/core/src/markup/prepare';
import { isElementName, tryWrapTransaction } from './elementTags';
import { openLinkEffect } from './linkFields';
import { endComposition } from './selectedText';
import type { TagOracleRefusal } from './tagOracle';

type MarkupKind = 'inline' | 'icon' | 'line' | 'link' | 'title';
export interface MarkupOption {
  id: string;
  label: string;
  group: string;
  kind: MarkupKind;
  name: string;
  /** Target-language words for an empty selection; syntax and references stay fixed. */
  placeholderText?: string;
}

export const markupOptions: MarkupOption[] = [
  // The parser still reads the retired names (below), but nothing offers them.
  ...[...markupColors, 'background']
    .filter((name) => !markupRetired.includes(name))
    .map((name) => ({
      id: `inline:${name}`,
      label: name,
      group: 'Inline format',
      kind: 'inline' as const,
      name,
    })),
  ...markupIcons.map((name) => ({
    id: `icon:${name}`,
    label: name,
    group: 'Icon',
    kind: 'icon' as const,
    name,
  })),
  ...[...new Set(markupLineClasses)]
    .filter((name) => !markupRetired.includes(name))
    .map((name) => ({
      id: `line:${name}`,
      label: name,
      group: 'Line style',
      kind: 'line' as const,
      name,
    })),
  { id: 'link', label: 'link', group: 'Reference', kind: 'link', name: 'link' },
  { id: 'title', label: 'title', group: 'Reference', kind: 'title', name: 'title' },
];

interface ProtectedRange {
  from: number;
  to: number;
  kind?: 'comment' | 'declaration' | 'formula' | 'variable' | 'cell';
  incomplete?: boolean;
  protectStart?: boolean;
  protectEnd?: boolean;
  /** A selection that holds all of this holds the token whole, and may be wrapped. */
  whole?: { from: number; to: number };
  /** The words of a colour tag, which can also hold an arrow. */
  words?: { from: number; to: number };
  /** The variable or import line whose value starts this token. */
  value?: string;
  /** A place on the line to name in the message, when `from` is on another one. */
  named?: number;
}

/** What stands in the way of an insertion, in words for the author. */
export interface Blocked {
  blocked: string;
}
export type Rejection = 'context' | 'table-link' | 'line-style' | TagOracleRefusal | Blocked;

/**
 * The text as the renderer reads it. Every character knows the stretch of the edited text it
 * stands for: itself, or the whole reference or import line that its value came from.
 */
interface Rendered {
  text: string;
  from: number[];
  to: number[];
}

function rewrite(
  source: Rendered,
  cuts: readonly { from: number; to: number; value: string }[],
): Rendered {
  const result: Rendered = { text: '', from: [], to: [] };
  let at = 0;
  const keep = (end: number) => {
    result.text += source.text.slice(at, end);
    for (; at < end; at++) {
      result.from.push(source.from[at]);
      result.to.push(source.to[at]);
    }
  };
  for (const cut of cuts) {
    keep(cut.from);
    result.text += cut.value;
    for (let index = 0; index < cut.value.length; index++) {
      result.from.push(source.from[cut.from]);
      result.to.push(source.to[cut.to - 1]);
    }
    at = cut.to;
  }
  keep(source.text.length);
  return result;
}

const own = (record: Record<string, string>, key: string) =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/**
 * Imports and variables filled in, in the renderer's order (prepareMarkup). An unknown variable
 * stays as written, and an unknown import leaves nothing. With a `type`, the sections of other
 * tooltip types go, as they do for that type. References to `keep` stay as written.
 */
export function fillIn(
  text: string,
  globals: MarkupGlobals,
  type?: string,
  keep?: string,
): Rendered {
  let read: Rendered = {
    text,
    from: Array.from({ length: text.length }, (_, index) => index),
    to: Array.from({ length: text.length }, (_, index) => index + 1),
  };
  for (let pass = 0; pass < 5; pass++) {
    const imports = markupImports(read.text);
    if (!imports.length) break;
    for (const line of imports) {
      const from = read.text.indexOf(line);
      const [, name = '', key = ''] = /^import (.+?) from (\d+|global) *$/.exec(line) ?? [];
      const source =
        globals.imports?.[key] ?? (key === 'global' ? globals.imports?.['1'] : undefined);
      const value =
        name === 'main' || name === 'secondary'
          ? source
          : own(extractBlocks(source ?? '', 'export'), name);
      if (from >= 0) read = rewrite(read, [{ from, to: from + line.length, value: value ?? '' }]);
    }
  }
  for (const [keyword, sectionType] of type === undefined ? [] : markupConditions) {
    if (type === sectionType) continue;
    const sections = markupConditionMatches(read.text, keyword);
    const cut = (matches: RegExpExecArray[]) =>
      matches.map(({ 0: found, index }) => ({ from: index, to: index + found.length, value: '' }));
    read = rewrite(read, cut(sections));
    if (sections.length && keyword === 'enhanced')
      read = rewrite(read, cut([...read.text.matchAll(/#\{e\}|#e|<enhanced\/>/g)]));
  }
  const shared = extractVariables(globals.variables);
  let variables: Record<string, string> | undefined;
  // `#name` and `#{name}` (braces.ts), each spelling replaced everywhere, like the renderer does.
  const written = read.text;
  for (const { name, from, to } of variableReferences(written)) {
    if (name === keep) continue;
    const reference = written.slice(from, to);
    variables ??= { ...extractVariables(read.text), ...shared };
    const value = own(variables, name);
    if (value === undefined || value === reference || !read.text.includes(reference)) continue;
    const cuts = [];
    for (let at = read.text.indexOf(reference); at >= 0;) {
      cuts.push({ from: at, to: at + reference.length, value });
      at = read.text.indexOf(reference, at + reference.length);
    }
    read = rewrite(read, cuts);
    variables = undefined;
  }
  // Formulas are worked out before comments go, so what looks like a comment in one is none.
  read.text = read.text.replace(/\$\{[^}\n]+\}/g, (formula) =>
    formula.replace(/\/\/|\/\*|\*\//g, '--'),
  );
  return read;
}

const colourTag = new RegExp(`^(<(?:${[...markupColors, 'background'].join('|')}) )[^<>]* />$`);

/** The arrows are the only tags that show inside a colour tag. */
const fitsColour = (insert: string) => ['<arrow/>', '<enhanced/>'].includes(insert);

const declarationLine =
  /^(?:(?:title |export |var |import |enhanced \(|catalyst \(|exotic perk \().*|\) *)$/gm;

/** The lines that define something, and those that open and close a block. */
const declarations = (text: string): ProtectedRange[] =>
  Array.from(text.matchAll(declarationLine), ({ 0: line, index }) => ({
    from: index,
    to: index + line.length,
    protectStart: true,
    protectEnd: true,
    kind: 'declaration',
  }));

/** Every token of `text` that new markup may not go into, line by line. */
function protectedRanges(text: string, tagging = false): ProtectedRange[] {
  const tokens = declarations(text);
  let inTable = false;
  let start = 0;
  for (const written of text.split('\n')) {
    const from = start;
    const to = from + written.length;
    start = to + 1;
    // An arrow is a token of its own, and no more than a character of the tag that holds it.
    const line = written.replace(/<(?:arrow|enhanced)\/>/g, (arrow, at: number) => {
      tokens.push({ from: from + at, to: from + at + arrow.length });
      return '_'.repeat(arrow.length);
    });
    const ranges = markupInlineRanges(line);
    for (const range of ranges) {
      const [, head] = colourTag.exec(line.slice(range.from, range.to)) ?? [];
      tokens.push({
        from: from + range.from,
        to: from + range.to,
        ...(head && { words: { from: from + range.from + head.length, to: from + range.to - 3 } }),
      });
    }
    if (line.includes('{{')) {
      for (const pair of scanBaseEnhanced(line, true).pairs) {
        const whole = { from: from + pair.from, to: from + pair.to };
        if (tagging) tokens.push({ ...whole, kind: 'formula' });
        // Markup may go into either half or around the pair, never between its braces.
        else
          for (const at of [whole.from, whole.from + 2 + pair.base.length, whole.to - 2])
            tokens.push({ from: at, to: at + 2, whole });
      }
    }
    for (const match of line.matchAll(/<[^>\n]*(?:>|$)/g)) {
      const end = match.index + match[0].length;
      if (ranges.some((range) => range.from <= match.index && end <= range.to)) continue;
      const table = match[0].startsWith('< table ') || match[0] === '<$>';
      tokens.push({
        from: from + match.index,
        to: from + match.index + match[0].length,
        incomplete: !match[0].endsWith('>'),
        protectStart: table,
        protectEnd: table,
      });
    }
    for (const match of line.matchAll(/<(\w+) /g)) {
      if (
        [...markupColors, 'background', 'link', 'title'].includes(match[1]) &&
        !line.includes('/>', match.index)
      )
        tokens.push({ from: from + match.index, to, incomplete: true });
    }
    // A reference or a closed math block is one token: markup may sit right before or after it.
    // The renderer evaluates math up to the next `}` on the line (`\${.+?}`), so an unclosed or
    // empty block protects everything after it on its line.
    for (const match of line.matchAll(
      /#\{(?:[a-zA-Z0-9]+|=[1-9]\d*)\}|#[a-zA-Z0-9]+|\$\{(?:(?:#\{(?:[a-zA-Z0-9]+|=[1-9]\d*)\}|[^}\n])*\}|[^\n]*$)/g,
    )) {
      const open =
        match[0].startsWith('${') &&
        (!tagging || match[0] !== '${}') &&
        !/^\$\{(?:#\{(?:[a-zA-Z0-9]+|=[1-9]\d*)\}|[^}])+\}$/.test(match[0]);
      tokens.push({
        from: from + match.index,
        to: open ? to : from + match.index + match[0].length,
        incomplete: open,
        kind: match[0].startsWith('${') ? 'formula' : 'variable',
      });
    }
    if (line.startsWith('< table ')) inTable = true;
    if (inTable) {
      for (const match of line.matchAll(/\|[bchr\d-]*/g)) {
        tokens.push({
          from: from + match.index,
          to: from + match.index + match[0].length,
          protectStart: !tagging,
          kind: 'cell',
        });
      }
      if (line === '<$>') inTable = false;
    }
  }
  return tokens;
}

function intersects(from: number, to: number, protectedRange: ProtectedRange) {
  if (from === to) {
    return (
      (from > protectedRange.from ||
        (protectedRange.protectStart && from === protectedRange.from)) &&
      (from < protectedRange.to ||
        ((protectedRange.incomplete || protectedRange.protectEnd) && from === protectedRange.to))
    );
  }
  const { whole } = protectedRange;
  if (whole && from <= whole.from && to >= whole.to) return false;
  return (
    (from < protectedRange.to && to > protectedRange.from) ||
    (protectedRange.protectStart && to === protectedRange.from) ||
    ((protectedRange.incomplete || protectedRange.protectEnd) && from === protectedRange.to)
  );
}

type TagBlock = NonNullable<ProtectedRange['kind']> | 'tag';

function tagBlock(tokens: ProtectedRange[], from: number, to: number): TagBlock | null {
  const token = tokens.find((range) => intersects(from, to, range));
  return token ? (token.kind ?? 'tag') : null;
}

const tagSourceRanges = new WeakMap<EditorState['doc'], ProtectedRange[]>();

/** The fast source check can reject a selection. Acceptance still checks actual output. */
export function tagSourceBlock(state: EditorState, from: number, to: number): TagBlock | null {
  let tokens = tagSourceRanges.get(state.doc);
  if (!tokens) {
    const text = state.doc.toString();
    const comments = markupCommentContext(text).comments;
    tokens = [
      ...comments.map((comment) => ({ ...comment, kind: 'comment' as const })),
      ...protectedRanges(text, true),
    ];
    tagSourceRanges.set(state.doc, tokens);
  }
  return tagBlock(tokens, from, to);
}

/** A place where a variable's value shows, in the text with only that variable not filled in. */
interface Use {
  text: string;
  at: number;
  /** The same place in the edited text: a reference, or an import line. */
  source: number;
  refuses: (insert: string) => boolean;
}

interface Analysis {
  tokens: ProtectedRange[];
  /** Text in the author's own comments is never shown, so an insertion there breaks nothing. */
  comments: { from: number; to: number; line: boolean }[];
  /** Titles, exports, and sections: a block put into one would end it early. */
  blocks: ProtectedRange[];
  tables: ProtectedRange[];
  /** The values of the author's variables, and every place where one shows. */
  values: { from: number; to: number; name: string }[];
  usesOf: (name: string) => Use[];
  /** A variable that a first enhanced section would break (below). */
  arrowName?: string;
  /** The text with every section kept and comments gone, as the renderer splits it into lines. */
  lines: Rendered;
}

/** What the renderer makes of the text, in places of the edited text. */
function analyse(text: string, globals: MarkupGlobals): Analysis {
  const filled = fillIn(text, globals);
  const sections = markupConditions.filter(
    ([keyword]) => markupConditionMatches(filled.text, keyword).length,
  );
  const types = sections.length ? ['', ...sections.map(([, type]) => type)] : [];
  const known = new Map<string, Use[]>();
  const usesOf = (name: string) => {
    let uses = known.get(name);
    if (!uses) {
      uses = [undefined, ...types].flatMap((type) =>
        findUses(fillIn(text, globals, type, name), name),
      );
      known.set(name, uses);
    }
    return uses;
  };
  const analysis: Analysis = { ...readTokens(text, filled), usesOf };
  for (const type of types)
    analysis.tokens.push(...readTokens(text, fillIn(text, globals, type)).tokens);
  // With a section, the renderer takes every `#e` out of the base text, also from longer names.
  if (!sections.some(([keyword]) => keyword === 'enhanced'))
    analysis.arrowName = Object.keys({
      ...extractVariables(filled.text),
      ...extractVariables(globals.variables),
      // One without a value stays in the text as it is written.
      ...Object.fromEntries(variableReferences(filled.text).map(({ name }) => [name, ''])),
    }).find((name) => /^e[a-zA-Z]/.test(name) && usesOf(name).length);
  return analysis;
}

/** Whether a token stands in the way of `insert`. */
const stops = (token: ProtectedRange, from: number, to: number, insert: string) =>
  intersects(from, to, token) &&
  !(
    from === to &&
    token.words &&
    from >= token.words.from &&
    to <= token.words.to &&
    fitsColour(insert)
  );

function findUses(filled: Rendered, name: string): Use[] {
  const { text, offsets } = markupCommentContext(filled.text);
  const tokens = protectedRanges(text);
  return variableReferences(text).flatMap(({ name: found, from, to }) => {
    const start = text.lastIndexOf('\n', from) + 1;
    // In another variable's value it shows where that one does, which is filled in here.
    if (found !== name || text.startsWith('var ', start)) return [];
    const inPair = scanBaseEnhanced(text.slice(start).split('\n', 1)[0], true).pairs.some(
      (pair) => from > start + pair.from && to < start + pair.to,
    );
    return {
      text,
      at: from,
      source: filled.from[offsets[from]],
      refuses: (insert) =>
        insert.includes('\n') ||
        (inPair && insert.includes('{{')) ||
        [from, to].some((at) => tokens.some((token) => stops(token, at, at, insert))),
    };
  });
}

function readTokens(source: string, filled: Rendered): Omit<Analysis, 'usesOf'> {
  const prepared = markupCommentContext(filled.text);
  const lines = {
    text: prepared.text,
    from: prepared.offsets.map((offset) => filled.from[offset]),
    to: prepared.offsets.map((offset) => filled.to[offset]),
  };
  /** The reference or import line whose value holds this character. */
  const borrowed = (read: Rendered, at: number) =>
    read.to[at] - read.from[at] > 1 ? source.slice(read.from[at], read.to[at]) : undefined;
  /** A range of the read text as a range of the source, which holds a value's reference whole. */
  const place = <T extends ProtectedRange>(read: Rendered, token: T): T => {
    const from = read.from[token.from];
    let to = read.to[token.to - 1];
    // What an open token reaches ends where the next line starts, past a comment or empty value.
    if (token.incomplete || token.protectEnd)
      to = Math.max(to, read.from[token.to] ?? source.length);
    const value = to > read.to[token.from] ? borrowed(read, token.from) : undefined;
    return {
      ...token,
      from,
      to,
      ...(token.whole && { whole: place(read, token.whole) }),
      ...(token.words && {
        words: { from: read.from[token.words.from], to: read.from[token.words.to] },
      }),
      ...(value !== undefined && { value }),
    };
  };
  // A reference and an import line are one token each, whatever their value holds.
  const tokens: ProtectedRange[] = variableReferences(source).map(({ from, to }) => ({
    from,
    to,
    kind: 'variable',
  }));
  for (const { index, 0: line } of source.matchAll(/^import .*$/gm))
    tokens.push({
      from: index,
      to: index + line.length,
      protectStart: true,
      protectEnd: true,
      kind: 'declaration',
    });
  const values = Array.from(
    source.matchAll(/^(var ([a-zA-Z0-9]+) = )(?! *empty *$)(?=.)/gm),
    ({ index, 1: head, 2: name }) => {
      const end = source.indexOf('\n', index);
      return { from: index + head.length, to: end < 0 ? source.length : end, name };
    },
  );
  const block = prepared.comments.find(({ from }) => filled.text.startsWith('/*', from));
  // Sections are read before comments go, and everything else after.
  for (const placed of [
    ...declarations(filled.text).map((token) => place(filled, token)),
    ...protectedRanges(lines.text).flatMap((token) => {
      const placed = place(lines, token);
      if (!token.protectStart || !block || prepared.offsets[token.from] !== block.to)
        return [placed];
      // A block comment takes its line break along: what stands before it joins the next line.
      const at = filled.from[block.from];
      return [placed, { ...placed, from: at, to: at, protectEnd: true, named: placed.from }];
    }),
  ]) {
    const value = placed.kind === 'declaration' && values.find(({ to }) => to === placed.to);
    tokens.push(value ? { ...placed, to: value.from, protectEnd: false } : placed);
  }

  const comments: Analysis['comments'] = [];
  for (const comment of prepared.comments) {
    const block = filled.text.startsWith('/*', comment.from);
    const open = block ? comment.from : filled.text.indexOf('//', comment.from);
    const close = block
      ? filled.text.lastIndexOf('*/', comment.to)
      : comment.to - (filled.text[comment.to - 1] === '\n' ? 1 : 0);
    const mark = (from: number, to: number) => place(filled, { from, to, kind: 'comment' });
    const opener: ProtectedRange = mark(comment.from, open + 2);
    // At the start of its line, `//` is a comment only with nothing but spaces before it.
    if (!block && open === comment.from) opener.protectStart = true;
    const value = borrowed(filled, open) ?? (block ? borrowed(filled, close) : undefined);
    if (value !== undefined) {
      // A comment from a value: the author does not see that it covers this text.
      tokens.push({ ...mark(comment.from, comment.to), value });
      continue;
    }
    tokens.push(opener);
    if (block) tokens.push(mark(close, close + 2));
    comments.push({
      from: filled.to[open + 1],
      to: filled.from[close] ?? source.length,
      line: !block,
    });
  }
  const blocks = Array.from(
    lines.text.matchAll(/^(?:title .+|export .+|enhanced|catalyst|exotic perk) \(/gm),
    ({ index }) => {
      const close = lines.text.slice(index).search(/\n\)$/m);
      return place(lines, { from: index, to: close < 0 ? lines.text.length : index + close + 2 });
    },
  );
  const tables = Array.from(lines.text.matchAll(/< table [^]+?\n<\$>/g), (table) =>
    place(lines, {
      from: table.index,
      to: table.index + table[0].length,
      protectStart: true,
      protectEnd: true,
    }),
  );
  return { tokens, comments, blocks, tables, values, lines };
}

/** The text of `from`..`to` on one short line, for a message. */
const shorten = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 32 ? `${line.slice(0, 31)}…` : line;
};

/** Says what is in the way of an insertion at `at`, and where. */
function blockedBy(doc: Text, at: number, token: ProtectedRange): Blocked {
  const { kind, value, incomplete, whole } = token;
  const line = doc.lineAt(token.named ?? token.from);
  const where = line.number === doc.lineAt(at).number ? '' : ` on line ${line.number}`;
  const code = shorten(doc.sliceString(token.from, token.to));
  const thing = kind === 'formula' || kind === 'comment' ? kind : 'tag';
  if (value !== undefined)
    return {
      blocked: `The value of ${shorten(value)}${where} holds part of a ${thing} that covers this place. Complete it there first.`,
    };
  if (incomplete)
    return {
      blocked: `The ${thing} ${code}${where} has no ${thing === 'formula' ? '}' : '/>'}. Close it first.`,
    };
  if (kind === 'declaration' || /^(?:< table |<\$>)/.test(code))
    return { blocked: `The line “${shorten(line.text)}” must stay as it is. Choose another line.` };
  const names = {
    comment: 'comment mark',
    formula: 'formula',
    variable: 'variable',
    cell: 'table mark',
  };
  const name = kind ? names[kind] : whole ? 'pair mark' : 'tag';
  return {
    blocked: `The ${name} ${code}${where} is in the way. Choose a place or words before or after it.`,
  };
}

/**
 * A line style (`<center/>`, `<background/>`, …) may appear only as often as the line can show it,
 * and never on a table's header lines. `points` are the insertion points in `text`.
 */
function lineStyleRejection(text: string, points: number[], name: string): Rejection | null {
  const tables = [...text.matchAll(/< table [^]+?\n<\$>/g)];
  const pending = new Map<number, number>();
  for (const point of points) {
    const start = point === 0 ? 0 : text.lastIndexOf('\n', point - 1) + 1;
    const line = text.slice(start).split('\n', 1)[0];
    const inTable = tables.some(
      ({ index, 0: table }) => point >= index && point <= index + table.length,
    );
    if (inTable && (line.startsWith('< table ') || line === '<$>')) return 'context';
    const allowed = inTable ? markupEmpty : markupLineClasses;
    const capacity = allowed.filter((entry) => entry === name).length;
    if (!capacity) return { blocked: 'A table row cannot have this style.' };
    const existing = line.split(`<${name}/>`).length - 1;
    const additions = (pending.get(start) ?? 0) + 1;
    if (existing + additions > capacity) return 'line-style';
    pending.set(start, additions);
  }
  return null;
}

/** The same for places in the edited text, and for every use of a value that they stand in. */
function lineStyleRejectionAt(
  { lines, values, usesOf }: Analysis,
  places: readonly number[],
  style: string,
): Rejection | null {
  // Two tooltip types can read the same text: each point counts once.
  const points = new Map<string, Set<number>>();
  const add = (text: string, point: number) =>
    points.set(text, (points.get(text) ?? new Set()).add(point));
  for (const place of places) {
    add(lines.text, pointIn(lines, place));
    const name = valueAt(values, place, place);
    if (name !== undefined) for (const { text, at } of usesOf(name)) add(text, at);
  }
  for (const [text, found] of points) {
    const rejection = lineStyleRejection(text, [...found], style);
    if (rejection) return rejection;
  }
  return null;
}

const pointIn = ({ text, from }: Rendered, place: number) => {
  const found = from.findIndex((offset) => offset >= place);
  return found < 0 ? text.length : found;
};

const valueAt = (values: Analysis['values'], from: number, to: number) =>
  values.find((value) => from >= value.from && to <= value.to)?.name;

/**
 * Whether `from`..`to` may be replaced by new markup, under the same rules as the markup toolbar.
 * A `typed` range is a trigger the author has just typed (`<so`, `#da`): it is judged as the
 * point it leaves behind, because it is about to be replaced; otherwise the range is a selection.
 * `link` marks text that must not land in a legacy table cell.
 */
export function insertionRejection(
  state: EditorState,
  range: { from: number; to: number },
  globals: MarkupGlobals,
  options: InsertionOptions = {},
): Rejection | null {
  return insertionChecker(state, globals)(range, options);
}

interface InsertionOptions {
  typed?: boolean;
  link?: boolean;
  lineStyle?: string;
  /** The whole new text: a pair in it cannot go into or around another pair, or break it. */
  insert?: string;
}

type InsertionCheck = (
  range: { from: number; to: number },
  options?: InsertionOptions,
) => Rejection | null;

/** The checker of each document still in use: the rules depend on the text and the globals alone. */
const checkers = new WeakMap<object, { globals: MarkupGlobals; check: InsertionCheck }>();

/**
 * `insertionRejection` for many questions about one document: the text is analysed once per
 * distinct text it is judged against, not once per question, and asking about the same document
 * again (a menu that lists every option, then the Enter that inserts one) analyses nothing twice.
 */
export function insertionChecker(state: EditorState, globals: MarkupGlobals): InsertionCheck {
  const known = checkers.get(state.doc);
  if (known?.globals === globals) return known.check;
  const check = createChecker(state, globals);
  checkers.set(state.doc, { globals, check });
  return check;
}

function createChecker(state: EditorState, globals: MarkupGlobals): InsertionCheck {
  const analysed = new Map<string, { probe: EditorState; analysis: Analysis }>();
  return (range, options = {}) => {
    const removes = options.typed && range.from !== range.to;
    const key = removes ? `${range.from}:${range.to}` : '';
    let entry = analysed.get(key);
    if (!entry) {
      const probe = removes
        ? state.update({ changes: { from: range.from, to: range.to } }).state
        : state;
      entry = { probe, analysis: analyse(probe.doc.toString(), globals) };
      analysed.set(key, entry);
    }
    const { probe, analysis } = entry;
    const to = options.typed ? range.from : range.to;
    const selected = options.typed ? '' : probe.sliceDoc(range.from, to);
    const insert = options.insert ?? '';
    if (insert.includes('{{')) {
      const { from } = probe.doc.lineAt(range.from);
      // A half that is empty, or held only the typed word, still makes a pair.
      const touched = scanBaseEnhanced(
        probe.sliceDoc(from, probe.doc.lineAt(to).to),
        true,
      ).pairs.filter((pair) =>
        intersects(range.from, to, { from: from + pair.from, to: from + pair.to }),
      );
      // The new text holds the selected text too, whose own pairs a tag may go around.
      const adds = insert.split('{{').length > selected.split('{{').length;
      const cuts = touched.some((pair) => range.from > from + pair.from || to < from + pair.to);
      const breaks =
        scanBaseEnhanced(insert, true).issues.length > 0 &&
        (adds || !scanBaseEnhanced(selected, true).issues.length);
      if (touched.length && (cuts ? adds : breaks)) return 'context';
    }
    const place = placeRejection(probe.doc, analysis, range.from, to, options.link, insert);
    if (place) return place === 'comment' ? null : place;
    if (selected.includes('/>')) return 'context';
    return options.lineStyle
      ? lineStyleRejectionAt(analysis, [range.from], options.lineStyle)
      : null;
  };
}

/** Why markup cannot go at a place, `comment` where nothing shows and nothing can break, or null. */
function placeRejection(
  doc: Text,
  analysis: Analysis,
  from: number,
  to: number,
  link = false,
  insert = '',
): Rejection | 'comment' | null {
  const { tokens, comments, blocks, tables } = analysis;
  const name = valueAt(analysis.values, from, to);
  const inside = comments.find((comment) => from >= comment.from && to <= comment.to);
  // A new line would end a line comment and show the rest of it.
  if (inside?.line && insert.includes('\n'))
    return { blocked: 'This would end the comment here. Choose a place outside it.' };
  // A comment after a variable's value goes along to where the variable is used.
  if (inside && name === undefined) return 'comment';
  if (link && tables.some((table) => intersects(from, to, table))) return 'table-link';
  const token = tokens.find((found) => stops(found, from, to, insert));
  if (token) return blockedBy(doc, from, token);
  const use =
    name === undefined ? undefined : analysis.usesOf(name).find((found) => found.refuses(insert));
  if (use) {
    const line = doc.lineAt(use.source);
    const [, other] = /^#\{?(\w+)/.exec(line.text.slice(use.source - line.from)) ?? [];
    const by = line.text.startsWith('import ')
      ? 'by the import '
      : other && other !== name
        ? `by the variable #${other} `
        : '';
    return {
      blocked: `The variable #${name} is used ${by}on line ${line.number}, where this cannot go.`,
    };
  }
  if (analysis.arrowName && /^\n?enhanced \(/.test(insert))
    return {
      blocked: `An enhanced section would break the variable #${analysis.arrowName}, because its name starts with “e”.`,
    };
  const block = insert.includes('\n)') && blocks.find((found) => intersects(from, to, found));
  return block
    ? {
        blocked: `This is inside the block “${shorten(doc.lineAt(block.from).text)}”, and a block cannot go into another. Choose a line after it.`,
      }
    : null;
}

const insertionMessages: Record<Exclude<Rejection, Blocked>, string> = {
  'table-link': 'A table cell cannot hold a link. Choose a place outside the table.',
  'line-style': 'This line already has that style.',
  context: 'This cannot go into or around the markup here. Choose a place or words beside it.',
  'tag-output': 'Tagging here would change the rendered tooltip.',
  'tag-unresolved': 'A tooltip variant could not be evaluated.',
  'tag-invisible': 'The tag could not be matched to the selected text in the rendered tooltip.',
  'tag-unclosed':
    'An unclosed maths block or comment in this tooltip or an import could change the tag. Close it first.',
};

/** Why an insertion was refused, for the menu, the toolbar, and the chip alike. */
export const insertionMessage = (rejection: Rejection) =>
  typeof rejection === 'string' ? insertionMessages[rejection] : rejection.blocked;

function createMarkupTransaction(
  state: EditorState,
  option: MarkupOption,
  globals: MarkupGlobals = { variables: '', titles: '' },
): { transaction: Transaction; rejection?: never } | { transaction?: never; rejection: Rejection } {
  // An element icon with a wrappable selection tags it (`<solar Scorch />`); with any other
  // selection, or none, the icon goes in at the caret as before (elementTags.ts).
  if (option.kind === 'icon' && isElementName(option.name)) {
    const wrap = tryWrapTransaction(state, option.name, globals);
    if (wrap) return wrap;
  }
  const analysis = analyse(state.doc.toString(), globals);
  const insertAtHead = option.kind === 'icon' || option.kind === 'line';
  for (const range of state.selection.ranges) {
    const from = insertAtHead ? range.head : range.from;
    const to = insertAtHead ? range.head : range.to;
    const insert = insertAtHead ? `<${option.name}/>` : '';
    const rejection = placeRejection(state.doc, analysis, from, to, option.kind === 'link', insert);
    if (rejection === 'comment') continue;
    if (rejection) return { rejection };
    const selected = state.sliceDoc(from, to);
    if (
      selected.includes('/>') ||
      ((option.kind === 'link' || option.kind === 'title') && selected.includes('['))
    )
      return { rejection: 'context' };
  }
  if (option.kind === 'line') {
    const places = state.selection.ranges
      .map((range) => range.head)
      .filter((head) => placeRejection(state.doc, analysis, head, head) !== 'comment');
    const rejection = lineStyleRejectionAt(analysis, places, option.name);
    if (rejection) return { rejection };
  }

  const changes = state.changeByRange((range) => {
    const selected = state.sliceDoc(range.from, range.to);
    if (option.kind === 'icon' || option.kind === 'line') {
      const position = range.head;
      const insert = `<${option.name}/>`;
      return {
        changes: { from: position, insert },
        range: EditorSelection.range(
          range.anchor + (range.anchor >= position ? insert.length : 0),
          position + insert.length,
        ),
      };
    }

    const prefix = `<${option.name} `;
    const suffix =
      option.kind === 'link'
        ? ' [https://example.com] />'
        : option.kind === 'title'
          ? ' [Name] />'
          : ' />';
    const content = selected || option.placeholderText || 'Text';
    const insert = content
      .split('\n')
      .map((line) => `${prefix}${line}${suffix}`)
      .join('\n');
    const start = range.from + prefix.length;
    const end = range.from + insert.length - suffix.length;
    return {
      changes: { from: range.from, to: range.to, insert },
      range:
        range.anchor > range.head
          ? EditorSelection.range(end, start)
          : EditorSelection.range(start, end),
    };
  });
  return {
    transaction: state.update(changes, {
      annotations: [Transaction.userEvent.of('input'), isolateHistory.of('full')],
      scrollIntoView: true,
    }),
  };
}

export function markupTransaction(
  state: EditorState,
  option: MarkupOption,
  globals: MarkupGlobals = { variables: '', titles: '' },
): Transaction | null {
  return createMarkupTransaction(state, option, globals).transaction ?? null;
}

export function insertMarkup(
  view: EditorView,
  option: MarkupOption,
  globals: MarkupGlobals = { variables: '', titles: '' },
): 'inserted' | 'read-only' | 'composing' | Rejection {
  if (view.state.readOnly) return 'read-only';
  endComposition(view);
  if (view.compositionStarted || view.composing) return 'composing';
  const result = createMarkupTransaction(view.state, option, globals);
  if (result.rejection) return result.rejection;
  const { doc: before, selection } = view.state;
  view.dispatch(result.transaction);
  view.focus();
  // The new link's fields, on the first one to fill in (nothing opens where its code shows).
  if (option.kind === 'link' || option.kind === 'title') {
    const { from } = view.state.selection.main;
    const blank = { text: selection.main.empty, target: true };
    view.dispatch({ effects: openLinkEffect(from, blank, undefined, before) });
  }
  return 'inserted';
}
