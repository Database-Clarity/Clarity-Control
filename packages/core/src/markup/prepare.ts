import { markupCommentContext, removeMarkupComments } from './comments.js';
export { markupCommentContext, removeMarkupComments } from './comments.js';
import { baseEnhancedMessage, enhancedMarkupType, scanBaseEnhanced } from './baseEnhanced.js';
import { evaluateMarkupMath } from './arithmetic.js';
import { formatNumbers } from './numberFormat.js';
import { lowerDelimitedMarkup } from './braces.js';
import {
  extractBlocks,
  extractVariables,
  hiddenExportBlockOpen,
  markupBlocks,
  removeMarkupBlocks,
  titleBlockOpen,
  unusedTitleBlockOpen,
} from './syntax.js';
import type { MarkupDiagnostic, MarkupGlobals } from './types.js';

/**
 * Dependencies are recognised before comments are removed, exactly as production expands them.
 * Reads the legacy form: preparation lowers `#{name}` first (braces.ts).
 */
export function markupVariableReferences(text: string): string[] {
  return text.match(/#[a-zA-Z0-9]+/g) ?? [];
}

export function markupImports(text: string): string[] {
  return [
    ...(text.match(/^import [A-z0-9 ]+? from (\d+|global) *?$/gm) ?? []),
    ...(text.match(/^import self *?$/gm) ?? []),
  ];
}

export const markupConditions = [
  ['enhanced', enhancedMarkupType],
  ['catalyst', 'Weapon Catalyst Exotic'],
  ['exotic perk', 'Weapon Perk Exotic'],
] as const;

/** Shared recognition, including the production pre-comment boundary rules. */
export function markupConditionMatches(text: string, keyword: string): RegExpExecArray[] {
  return Array.from(markupBlocks(text, new RegExp(`^${keyword} \\(`, 'gm')), ({ from, to }) => {
    const match: [string] = [text.slice(from, to)];
    return Object.assign(match, { index: from, input: text, groups: undefined });
  });
}

const unusedMarkup = {
  exportOpen: /^export .* \( *$\n/gm,
  enhancedOpen: /^enhanced \($\n/gm,
  close: /\n^\) *$/gm,
  variables: /^var .* = .+$\n?/gm,
  blanks: /\n\n\n+/gm,
};

/** Production blank-line and boundary-whitespace normalisation; does not discard authored text. */
export function normalizeMarkupWhitespace(text: string): string {
  return text.replace(unusedMarkup.blanks, '\n\n').trim();
}

export function removeUnusedText(text: string, removeTitles = true): string {
  text = removeMarkupBlocks(removeMarkupComments(text), hiddenExportBlockOpen)
    .replace(unusedMarkup.exportOpen, '')
    .replace(unusedMarkup.enhancedOpen, '');
  if (removeTitles) {
    text = removeMarkupBlocks(text, unusedTitleBlockOpen).replace(unusedMarkup.close, '');
  }
  return normalizeMarkupWhitespace(text.replace(unusedMarkup.variables, ''));
}

function resolveImports(
  text: string,
  globals: MarkupGlobals,
  diagnostics: MarkupDiagnostic[],
): string {
  for (let pass = 0; pass < 5; pass++) {
    const imports = markupImports(text);
    if (!imports.length) return text;
    for (const line of imports) {
      const visible = removeUnusedText(text, false).includes(line.trim());
      if (line.includes('import self')) {
        if (visible)
          diagnostics.push({
            severity: 'error',
            message: 'import self requires the removed secondary editor.',
          });
        text = text.replace(line, '');
        continue;
      }
      const name = line.match(/(?<=import) .+ (?=from)/)?.[0].trim() ?? '';
      const from = line.match(/(?<=from) (\d+|global)/)?.[0].trim() ?? '';
      const raw =
        globals.imports?.[from] ?? (from === 'global' ? globals.imports?.['1'] : undefined);
      // Each document is read in its legacy form (`#{name}`, `<enhanced/>`; braces.ts), as the
      // exporters lower every tooltip before the converter extracts an export from it.
      const source = raw === undefined ? undefined : lowerDelimitedMarkup(raw);
      let imported = source;
      if (name !== 'main' && name !== 'secondary') {
        const blocks = extractBlocks(source ?? '', 'export');
        imported = Object.hasOwn(blocks, name) ? blocks[name] : undefined;
      }
      if (imported === undefined && visible) {
        diagnostics.push({
          severity: 'error',
          message: `Unresolved import "${name}" from ${from}.`,
        });
      }
      text = text.replace(line, () => imported ?? '');
    }
  }
  if (/^import /m.test(text)) {
    diagnostics.push({
      severity: 'error',
      message: 'Import expansion exceeded the converter limit of five passes (possible cycle).',
    });
  }
  return text;
}

export type NativePiece = string | { base: string; enhanced: string; rendered?: string };
const pairSource = (piece: Exclude<NativePiece, string>) => `{{${piece.base}}{${piece.enhanced}}}`;
const pieceLength = (piece: NativePiece) =>
  typeof piece === 'string' ? piece.length : pairSource(piece).length;
const nativeSource = (pieces: readonly NativePiece[]) =>
  pieces.map((piece) => (typeof piece === 'string' ? piece : pairSource(piece))).join('');
const nativeStructure = (pieces: readonly NativePiece[]) =>
  pieces
    .map((piece) => (typeof piece === 'string' ? piece : '\uFFFC'.repeat(pieceLength(piece))))
    .join('');
const renderNative = (pieces: readonly NativePiece[]) =>
  pieces.map((piece) => (typeof piece === 'string' ? piece : piece.rendered!)).join('');

/** Native inline nodes stay opaque through variable, math, and title preparation. */
function nativePieces(text: string): NativePiece[] {
  if (!text.includes('{{')) return [text];
  const pieces: NativePiece[] = [];
  const visible = markupCommentContext(text);
  let at = 0;
  // Authored structure was validated before conditions; legacy #e removal may empty an arm.
  for (const pair of scanBaseEnhanced(visible.text, true).pairs) {
    const from = visible.offsets[pair.from],
      to = visible.offsets[pair.to - 1] + 1;
    pieces.push(text.slice(at, from), { base: pair.base, enhanced: pair.enhanced });
    at = to;
  }
  pieces.push(text.slice(at));
  return pieces;
}
function nativeSlice(pieces: readonly NativePiece[], from: number, to: number): NativePiece[] {
  const output: NativePiece[] = [];
  let at = 0;
  for (const piece of pieces) {
    const end = at + pieceLength(piece);
    if (end > from && at < to) {
      if (typeof piece === 'string')
        output.push(piece.slice(Math.max(0, from - at), Math.min(piece.length, to - at)));
      else {
        if (from > at || to < end)
          throw new Error('Structural cleanup crossed a native inline token');
        output.push(piece);
      }
    }
    at = end;
  }
  return output;
}
function nativeKeep(pieces: readonly NativePiece[], offsets: readonly number[]): NativePiece[] {
  const output: NativePiece[] = [];
  for (let index = 0; index < offsets.length;) {
    const from = offsets[index++];
    let to = from + 1;
    while (index < offsets.length && offsets[index] === to) {
      index++;
      to++;
    }
    output.push(...nativeSlice(pieces, from, to));
  }
  return output;
}
function nativeRemove(pieces: NativePiece[], pattern: RegExp, keepPrefix = 0): NativePiece[] {
  const output: NativePiece[] = [];
  const source = nativeStructure(pieces);
  let at = 0;
  for (const match of source.matchAll(pattern)) {
    output.push(...nativeSlice(pieces, at, match.index + keepPrefix));
    at = match.index + match[0].length;
  }
  output.push(...nativeSlice(pieces, at, source.length));
  return output;
}
function nativeRemoveBlocks(pieces: NativePiece[], opener: RegExp): NativePiece[] {
  const output: NativePiece[] = [];
  const source = nativeStructure(pieces);
  let at = 0;
  for (const { from, to } of markupBlocks(source, opener)) {
    output.push(...nativeSlice(pieces, at, from));
    at = to;
  }
  output.push(...nativeSlice(pieces, at, source.length));
  return output;
}
function cleanNative(pieces: NativePiece[], removeTitles = true): NativePiece[] {
  // Use the same deletion grammar as removeUnusedText, on an AST structural view.
  // Masked node widths preserve ranges; their contents never become declarations or comments.
  pieces = nativeKeep(pieces, markupCommentContext(nativeStructure(pieces)).offsets);
  pieces = nativeRemoveBlocks(pieces, hiddenExportBlockOpen);
  for (const pattern of [unusedMarkup.exportOpen, unusedMarkup.enhancedOpen])
    pieces = nativeRemove(pieces, pattern);
  if (removeTitles)
    pieces = nativeRemove(nativeRemoveBlocks(pieces, unusedTitleBlockOpen), unusedMarkup.close);
  pieces = nativeRemove(pieces, unusedMarkup.variables);
  pieces = nativeRemove(pieces, unusedMarkup.blanks, 2);
  const source = nativeStructure(pieces);
  return nativeSlice(pieces, source.length - source.trimStart().length, source.trimEnd().length);
}
function replaceNativeVariable(
  pieces: NativePiece[],
  variable: string,
  value: string,
): NativePiece[] {
  const output: NativePiece[] = [];
  const append = (piece: NativePiece) => {
    const last = output.length - 1;
    if (typeof piece === 'string' && typeof output[last] === 'string') output[last] += piece;
    else output.push(piece);
  };
  for (const piece of pieces) {
    if (typeof piece !== 'string' || !piece.includes(variable)) {
      append(piece);
      continue;
    }
    if (!value.includes('{{')) {
      append(piece.replaceAll(variable, value));
      continue;
    }
    piece.split(variable).forEach((part, index) => {
      if (index) nativePieces(value).forEach(append);
      append(part);
    });
  }
  return output;
}
function prepareNativePieces(pieces: NativePiece[], globals: MarkupGlobals): NativePiece[] {
  // References inside arms never drive surrounding legacy prefix replacement.
  const references = pieces.flatMap((piece) =>
    typeof piece === 'string' ? markupVariableReferences(piece) : [],
  );
  for (const variable of references) {
    const variables = {
      ...extractVariables(nativeSource(pieces)),
      ...extractVariables(globals.variables),
    };
    globals.onVariable?.(variable.slice(1));
    const value = Object.hasOwn(variables, variable.slice(1))
      ? variables[variable.slice(1)]
      : undefined;
    if (value !== undefined) pieces = replaceNativeVariable(pieces, variable, value);
  }
  const variables = {
    ...extractVariables(nativeSource(pieces)),
    ...extractVariables(globals.variables),
  };
  return pieces.map((piece) => {
    if (typeof piece === 'string') return evaluateMarkupMath(piece);
    if (piece.rendered !== undefined) return piece;
    let arm = globals.type === enhancedMarkupType ? piece.enhanced : piece.base;
    for (const variable of markupVariableReferences(arm)) {
      globals.onVariable?.(variable.slice(1));
      const value = Object.hasOwn(variables, variable.slice(1))
        ? variables[variable.slice(1)]
        : undefined;
      if (value !== undefined) arm = arm.replaceAll(variable, value);
    }
    return { ...piece, rendered: evaluateMarkupMath(arm) };
  });
}
export function prepareNativeTitle(pieces: NativePiece[], globals: MarkupGlobals): string {
  // Preserve legacy re-preparation for ordinary title text, while resolved nodes
  // stay opaque: a literal # or dollar boundary can never turn into a new lookup.
  return formatNumbers(
    renderNative(cleanNative(prepareNativePieces(pieces, globals))),
    globals.lang,
  );
}
function prepareNativeDocument(text: string, globals: MarkupGlobals) {
  const pieces = prepareNativePieces(nativePieces(text), globals);
  const titlePieces = cleanNative(pieces, false);
  const source = nativeStructure(titlePieces);
  const titles: Record<string, string> = Object.create(null);
  const nativeTitles: Record<string, NativePiece[]> = Object.create(null);
  const globalTitles = extractBlocks(globals.titles, 'title');
  for (const { from, to } of markupBlocks(source, titleBlockOpen)) {
    const firstLine = source.indexOf('\n', from);
    const name = source
      .slice(from, firstLine)
      .replace(/title|\(.*/gi, '')
      .trim();
    const body = nativeSlice(titlePieces, firstLine + 1, to - 2);
    titles[name] = renderNative(body);
    if (!Object.hasOwn(globalTitles, name) && body.some((piece) => typeof piece !== 'string'))
      nativeTitles[name] = body;
  }
  return {
    text: renderNative(cleanNative(pieces)),
    titles: { ...titles, ...globalTitles },
    nativeTitles,
  };
}

export function prepareMarkup(
  text: string,
  globals: MarkupGlobals,
  diagnostics: MarkupDiagnostic[],
  onCondition?: (name: string, block: string) => void,
) {
  // Delimited variables and the arrow symbol are read in their legacy form, exactly as every
  // consumer receives them (braces.ts). Idempotent, and the same strings when there are none.
  text = lowerDelimitedMarkup(text);
  if (globals.variables.includes('#{') || globals.variables.includes('<enhanced/>'))
    globals = { ...globals, variables: lowerDelimitedMarkup(globals.variables) };
  if (globals.titles.includes('#{') || globals.titles.includes('<enhanced/>'))
    globals = { ...globals, titles: lowerDelimitedMarkup(globals.titles) };
  text = resolveImports(text, globals, diagnostics);
  const nativePairs =
    text.includes('{{') || globals.variables.includes('{{') || globals.titles.includes('{{');
  // Ordinary documents keep the existing preparation path. Native syntax is validated
  // before conditions or unused declarations can hide malformed structure.
  if (nativePairs) {
    for (const source of [text, globals.variables, globals.titles]) {
      if (source.includes('{{') && scanBaseEnhanced(removeMarkupComments(source)).issues.length) {
        diagnostics.push({ severity: 'error', message: baseEnhancedMessage });
      }
    }
  }
  for (const [keyword, type] of markupConditions) {
    const matches = markupConditionMatches(text, keyword);
    for (const [block] of matches) onCondition?.(keyword, block);
    if (matches.length && globals.type !== type) {
      let at = 0;
      let kept = '';
      for (const match of matches) {
        kept += text.slice(at, match.index);
        at = match.index + match[0].length;
      }
      text = kept + text.slice(at);
      if (keyword === 'enhanced') text = text.replaceAll('#e', '');
    }
  }
  let native: ReturnType<typeof prepareNativeDocument> | undefined;
  if (nativePairs) {
    native = prepareNativeDocument(text, globals);
    text = native.text;
  } else {
    // The established converter path is unchanged for ordinary documents.
    let variables: Record<string, string> | undefined;
    const unchanged = new Set<string>();
    for (const variable of markupVariableReferences(text)) {
      variables ??= { ...extractVariables(text), ...extractVariables(globals.variables) };
      globals.onVariable?.(variable.slice(1));
      const value = variables[variable.slice(1)];
      if (value !== undefined && !unchanged.has(variable)) {
        const updated = text.replaceAll(variable, value);
        if (updated === text) {
          unchanged.add(variable);
        } else {
          text = updated;
          variables = undefined;
          unchanged.clear();
        }
      }
    }
    text = evaluateMarkupMath(text);
  }
  const cleanText = native ? text : removeUnusedText(text.trim());
  for (const variable of new Set(markupVariableReferences(cleanText))) {
    diagnostics.push({ severity: 'warning', message: `Unknown variable ${variable}.` });
  }
  return {
    text: formatNumbers(cleanText, globals.lang),
    nativeTitles: native?.nativeTitles,
    // Title bodies are prepared independently; shared titles still contain unevaluated maths.
    titles: native?.titles ?? {
      ...extractBlocks(removeUnusedText(text, false), 'title'),
      ...extractBlocks(globals.titles, 'title'),
    },
  };
}
