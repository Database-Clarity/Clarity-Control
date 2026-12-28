import { isolateHistory } from '@codemirror/commands';
import { EditorSelection, EditorState, Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import {
  extractBlocks,
  extractVariables,
  baseEnhancedPairs,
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
}

export type Rejection = 'context' | 'expansion' | 'table-link' | 'line-style' | TagOracleRefusal;
type PreparedContext = { text: string; offsets: number[] };

function expandedContext(text: string, globals: MarkupGlobals): PreparedContext | null {
  let expanded = text;
  let offsets = Array.from({ length: text.length }, (_, index) => index);
  const replace = (from: number, length: number, value: string) => {
    const origin = offsets[from];
    expanded = expanded.slice(0, from) + value + expanded.slice(from + length);
    offsets = offsets
      .slice(0, from)
      .concat(Array<number>(value.length).fill(origin), offsets.slice(from + length));
  };
  const structural = /[<>\r\n#${}|]|\/\*|\*\//;
  for (let pass = 0; pass < 5; pass++) {
    const imports = markupImports(expanded);
    if (!imports.length) break;
    for (const line of imports) {
      const match = line.match(/^import (.+?) from (\d+|global) *$/);
      if (!match) return null;
      const [, name, from] = match;
      const source =
        globals.imports?.[from] ?? (from === 'global' ? globals.imports?.['1'] : undefined);
      const value =
        name === 'main' || name === 'secondary'
          ? source
          : extractBlocks(source ?? '', 'export')[name];
      if (value === undefined || structural.test(value)) return null;
      replace(expanded.indexOf(line), line.length, value);
    }
  }
  if (markupImports(expanded).length) return null;
  // `#name` and `#{name}` (braces.ts), each spelling replaced like the converter replaces it.
  const references = variableReferences(expanded).map(({ from, to }) => expanded.slice(from, to));
  for (const reference of references) {
    const variables = { ...extractVariables(expanded), ...extractVariables(globals.variables) };
    const value = variables[reference.replace(/^#\{?|\}$/g, '')];
    if (value === undefined || structural.test(value)) return null;
    let from = expanded.indexOf(reference);
    while (from !== -1) {
      replace(from, reference.length, value);
      from = expanded.indexOf(reference, from + value.length);
    }
  }
  const prepared = markupCommentContext(expanded);
  const comments = prepared.comments.map(({ from, to }) => ({
    from: offsets[from],
    to: offsets[to - 1] + 1,
  }));
  const context = {
    text: prepared.text,
    offsets: prepared.offsets.map((offset) => offsets[offset]),
  };
  const originalComments = markupCommentContext(text).comments;
  const delimiters = (value: string, mapping: number[]) =>
    [...value.matchAll(/\/\*|\*\//g)].map((match) => ({
      from: mapping[match.index],
      to: mapping[match.index + 1] + 1,
    }));
  const originalDelimiters = delimiters(
    text,
    Array.from({ length: text.length }, (_, index) => index),
  );
  const expandedDelimiters = delimiters(expanded, offsets);
  const unsafe =
    originalComments.length !== comments.length ||
    originalComments.some(
      (comment, index) =>
        comment.from !== comments[index].from || comment.to !== comments[index].to,
    ) ||
    originalDelimiters.length !== expandedDelimiters.length ||
    originalDelimiters.some(
      (delimiter, index) =>
        delimiter.from !== expandedDelimiters[index].from ||
        delimiter.to !== expandedDelimiters[index].to,
    );
  return unsafe ? null : context;
}

function protectedRanges(
  state: EditorState,
  comments: { from: number; to: number }[],
  tagging = false,
) {
  const text = state.doc.toString();
  const tokens: ProtectedRange[] = [];
  const tables: ProtectedRange[] = [];
  for (const comment of comments) {
    if (tagging) {
      tokens.push({ ...comment, kind: 'comment' });
      continue;
    }
    const start = state.doc.lineAt(comment.from);
    const standalone = comment.from === start.from && text[comment.to - 1] === '\n';
    tokens.push({
      from: start.from,
      to: state.doc.lineAt(standalone ? comment.to - 1 : comment.to).to,
      protectStart: true,
      incomplete: true,
    });
  }
  let tableStart: number | undefined;
  for (let number = 1; number <= state.doc.lines; number++) {
    const line = state.doc.line(number);
    if (
      /^(?:title |export |var |import |enhanced \(|catalyst \(|exotic perk \()/.test(line.text) ||
      /^\) *$/.test(line.text)
    ) {
      tokens.push({
        from: line.from,
        to: line.to,
        protectStart: true,
        protectEnd: true,
        kind: 'declaration',
      });
    }
    for (const range of markupInlineRanges(line.text)) {
      tokens.push({ from: line.from + range.from, to: line.from + range.to });
    }
    if (line.text.includes('{{')) {
      for (const pair of baseEnhancedPairs(line.text)) {
        const whole = { from: line.from + pair.from, to: line.from + pair.to };
        if (tagging) tokens.push({ ...whole, kind: 'formula' });
        // Markup may go into either half or around the pair, never between its braces.
        else
          for (const from of [whole.from, whole.from + 2 + pair.base.length, whole.to - 2])
            tokens.push({ from, to: from + 2, whole });
      }
    }
    for (const match of line.text.matchAll(/<[^>\n]*(?:>|$)/g)) {
      tokens.push({
        from: line.from + match.index,
        to: line.from + match.index + match[0].length,
        incomplete: !match[0].endsWith('>'),
        protectStart: match[0].startsWith('< table ') || match[0] === '<$>',
        protectEnd: match[0].startsWith('< table ') || match[0] === '<$>',
      });
    }
    for (const match of line.text.matchAll(/<(\w+) /g)) {
      if (
        [...markupColors, 'background', 'link', 'title'].includes(match[1]) &&
        !line.text.includes('/>', match.index)
      ) {
        tokens.push({ from: line.from + match.index, to: line.to, incomplete: true });
      }
    }
    // A reference or a closed math block is one token: markup may sit right before or after it
    // (expandedContext already refuses variables whose values could change the markup around
    // them). The renderer evaluates math up to the next `}` on the line (`\${.+?}`), so an
    // unclosed or empty block protects everything after it on its line.
    for (const match of line.text.matchAll(
      /#\{(?:[a-zA-Z0-9]+|=[1-9]\d*)\}|#[a-zA-Z0-9]+|\$\{(?:(?:#\{(?:[a-zA-Z0-9]+|=[1-9]\d*)\}|[^}\n])*\}|[^\n]*$)/g,
    )) {
      const open =
        match[0].startsWith('${') &&
        (!tagging || match[0] !== '${}') &&
        !/^\$\{(?:#\{(?:[a-zA-Z0-9]+|=[1-9]\d*)\}|[^}])+\}$/.test(match[0]);
      tokens.push({
        from: line.from + match.index,
        to: open ? line.to : line.from + match.index + match[0].length,
        incomplete: open,
        kind: match[0].startsWith('${') ? 'formula' : 'variable',
      });
    }
    if (line.text.startsWith('< table ') && tableStart === undefined) tableStart = line.from;
    if (tableStart !== undefined) {
      for (const match of line.text.matchAll(/\|[bchr\d-]*/g)) {
        tokens.push({
          from: line.from + match.index,
          to: line.from + match.index + match[0].length,
          protectStart: !tagging,
          kind: 'cell',
        });
      }
      if (line.text === '<$>') {
        tables.push({ from: tableStart, to: line.to });
        tableStart = undefined;
      }
    }
  }
  if (tableStart !== undefined)
    tables.push({ from: tableStart, to: text.length, incomplete: true });
  return { tokens, tables };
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
    const { comments } = markupCommentContext(state.doc.toString());
    tokens = protectedRanges(state, comments, true).tokens;
    tagSourceRanges.set(state.doc, tokens);
  }
  return tagBlock(tokens, from, to);
}

/** The expanded document and every protected range in it, for the insertion safety rules. */
function analyse(state: EditorState, globals: MarkupGlobals) {
  const text = state.doc.toString();
  const context = expandedContext(text, globals);
  if (!context) return null;
  const { tokens, tables } = protectedRanges(state, markupCommentContext(text).comments);
  const tableBlocks = [...context.text.matchAll(/< table [^]+?\n<\$>\n?/g)];
  const preparedTables = tableBlocks.map((block) => ({
    from: context.offsets[block.index],
    to: context.offsets[block.index + block[0].replace(/\n$/, '').length - 1] + 1,
    protectStart: true,
    protectEnd: true,
  }));
  for (const block of tableBlocks) {
    for (const match of block[0].matchAll(/\|[bchr\d-]*/g)) {
      const start = block.index + match.index;
      tokens.push({
        from: context.offsets[start],
        to: context.offsets[start + match[0].length - 1] + 1,
        protectStart: true,
      });
    }
  }
  return { context, tokens, tables, tableBlocks, preparedTables };
}

/**
 * A line style (`<center/>`, `<background/>`, …) may appear only as often as the line can show it,
 * and never on a table's header lines. `heads` are the insertion points, in document positions.
 */
function lineStyleRejection(
  analysis: NonNullable<ReturnType<typeof analyse>>,
  heads: readonly number[],
  name: string,
): Rejection | null {
  const { context, tableBlocks } = analysis;
  const pending = new Map<number, number>();
  for (const head of heads) {
    const position = context.offsets.findIndex((offset) => offset >= head);
    const point = position < 0 ? context.text.length : position;
    const start = point === 0 ? 0 : context.text.lastIndexOf('\n', point - 1) + 1;
    const end = context.text.indexOf('\n', point);
    const line = context.text.slice(start, end < 0 ? undefined : end);
    const inTable = tableBlocks.some(
      (block) => point >= block.index && point < block.index + block[0].length,
    );
    if (inTable && (line.startsWith('< table ') || line === '<$>')) return 'context';
    const allowed = inTable ? markupEmpty : markupLineClasses;
    const capacity = allowed.filter((entry) => entry === name).length;
    const existing = line.split(`<${name}/>`).length - 1;
    const additions = (pending.get(start) ?? 0) + 1;
    if (existing + additions > capacity) return 'line-style';
    pending.set(start, additions);
  }
  return null;
}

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
  elementIcon?: boolean;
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
  const analysed = new Map<string, { probe: EditorState; analysis: ReturnType<typeof analyse> }>();
  return (range, options = {}) => {
    const removes = options.typed && range.from !== range.to;
    const key = removes ? `${range.from}:${range.to}` : '';
    let entry = analysed.get(key);
    if (!entry) {
      const probe = removes
        ? state.update({ changes: { from: range.from, to: range.to } }).state
        : state;
      entry = { probe, analysis: analyse(probe, globals) };
      analysed.set(key, entry);
    }
    const { probe, analysis } = entry;
    const to = options.typed ? range.from : range.to;
    if (options.elementIcon && tagSourceBlock(probe, range.from, to)) return 'context';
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
    if (!analysis) return 'expansion';
    if (options.link && analysis.preparedTables.some((table) => intersects(range.from, to, table)))
      return 'table-link';
    if (
      analysis.tokens.some((token) => intersects(range.from, to, token)) ||
      selected.includes('/>')
    )
      return 'context';
    return options.lineStyle ? lineStyleRejection(analysis, [range.from], options.lineStyle) : null;
  };
}

export const insertionMessages: Record<Rejection, string> = {
  'table-link': 'Links are not supported in table cells. Insert the link outside the table.',
  expansion:
    'Imports or variable expansions may change the surrounding markup. Edit the markup directly.',
  'line-style': 'This line cannot display another of that line style. Edit the markup directly.',
  context: 'Cannot insert markup in this syntax or selection. Edit the markup directly.',
  'tag-output': 'Tagging here would change the rendered tooltip.',
  'tag-unresolved': 'A tooltip variant could not be evaluated.',
  'tag-invisible': 'The tag could not be matched to the selected text in the rendered tooltip.',
  'tag-unclosed':
    'An unclosed maths block or comment in this tooltip or an import could change the tag. Close it first.',
};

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
    if (state.selection.ranges.some(({ head }) => tagSourceBlock(state, head, head)))
      return { rejection: 'context' };
  }
  const analysis = analyse(state, globals);
  if (!analysis) return { rejection: 'expansion' };
  const { tokens, preparedTables } = analysis;
  if (
    option.kind === 'link' &&
    state.selection.ranges.some((range) =>
      preparedTables.some((table) => intersects(range.from, range.to, table)),
    )
  )
    return { rejection: 'table-link' };
  const unsafe = state.selection.ranges.some((range) => {
    const insertAtHead = option.kind === 'icon' || option.kind === 'line';
    const from = insertAtHead ? range.head : range.from;
    const to = insertAtHead ? range.head : range.to;
    const selected = state.sliceDoc(from, to);
    return (
      tokens.some((token) => intersects(from, to, token)) ||
      (!insertAtHead && selected.includes('/>')) ||
      ((option.kind === 'link' || option.kind === 'title') && selected.includes('['))
    );
  });
  if (unsafe) return { rejection: 'context' };

  if (option.kind === 'line') {
    const rejection = lineStyleRejection(
      analysis,
      state.selection.ranges.map((range) => range.head),
      option.name,
    );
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
  const placeholder = view.state.selection.main.empty;
  view.dispatch(result.transaction);
  view.focus();
  // The new link's fields, on the first one to fill in (nothing opens where its code shows).
  if (option.kind === 'link' || option.kind === 'title') {
    const { from } = view.state.selection.main;
    view.dispatch({ effects: openLinkEffect(from, { text: placeholder, target: true }) });
  }
  return 'inserted';
}
