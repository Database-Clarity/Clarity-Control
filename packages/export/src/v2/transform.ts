// Stage 5, symbol transforms (spec section 3 Compiler, section 6): turns the editor preview's
// resolved lines (core parseMarkup) into what one file holds, for the lines or the text shape.
// Only the file's own rules apply: a symbol the file does not name is dropped (its text kept)
// and reported, so a symbol added later never appears in an existing file until chosen.
import type { MarkupLine, MarkupSpan } from '@clarity/core/markup/parse';
import { elementTagNames } from '@clarity/core/markup/elementTags';
import { enhancedArrowGlyph } from '@clarity/core/markup/braces';
import type { FileFormat, PvpBrackets, SymbolRule } from './config.js';
import { glyphSymbols, isGlyphSymbol, symbolIds, type Shape, type SymbolId } from './vocabulary.js';

/** One span of the resolved lines (internal; toLines writes format v2). Keys only when set. */
export type OutSpan = { text?: string; classNames?: string[]; link?: string; title?: OutLine[] };
/** One resolved line (internal; toLines writes format v2). */
export type OutLine = { classNames?: string[]; linesContent?: OutSpan[] };

/** What a transform noticed: symbols the file drops because it does not name them. */
export type TransformNotes = { unchosen: Set<string>; retired: Set<string>; tables: number };
export const emptyNotes = (): TransformNotes => ({
  unchosen: new Set(),
  retired: new Set(),
  tables: 0,
});

const isSymbol = (name: string): name is SymbolId =>
  (symbolIds as readonly string[]).includes(name);

/** The rule for a class name; undefined means drop it (unchosen or not a format v2 symbol). */
function ruleFor(name: string, format: FileFormat, notes: TransformNotes): SymbolRule | undefined {
  if (!isSymbol(name)) {
    notes.retired.add(name);
    return undefined;
  }
  const rule = format.symbols[name] ?? (name === 'arrow' ? { mode: 'keep' as const } : undefined);
  if (!rule) notes.unchosen.add(name);
  return rule;
}

/** Class names once each, in order: the parser can list one twice (`<bold/>` is both a line
 * style and an empty marker), which must not apply a replacement twice. */
const unique = (names: readonly (string | undefined)[] | undefined): string[] => [
  ...new Set(
    (names ?? [])
      .filter((name): name is string => typeof name === 'string')
      .map((name) => (name === 'yellow' ? 'exotic' : name)),
  ),
];

type Context = { format: FileFormat; shape: Shape; notes: TransformNotes };

const textArrows: Record<'arrow' | 'enhancedArrow', SymbolRule> = {
  arrow: { mode: 'replace', text: '→' },
  enhancedArrow: { mode: 'replace', text: enhancedArrowGlyph },
};
const glyphText = (rule: Extract<SymbolRule, { mode: 'replace' }>) =>
  rule.text ?? (rule.before ?? '') + (rule.after ?? '');

/** Apply the bracket controls to the source text, before any whole-style wrapper. */
function rebracket(parts: MarkupSpan[], rule: PvpBrackets): MarkupSpan[] | undefined {
  let first = 0;
  const leadingArrow = parts[0]?.classNames?.includes('enhancedArrow');
  if (leadingArrow) {
    first++;
    while (parts[first]?.text?.trim() === '') first++;
  }
  const last = parts.length - 1;
  const start = parts[first]?.text;
  const end = parts[last]?.text;
  if (start === undefined || end === undefined) return undefined;
  const offset = leadingArrow ? start.length - start.trimStart().length : 0;
  if (start[offset] !== '[' || !end.endsWith(']')) return undefined;
  const open = (rule.before ?? '') + (rule.open ?? '[');
  const close = (rule.close ?? ']') + (rule.after ?? '');
  const leading = start.slice(0, offset) + open;
  const result = [...parts];
  if (first === last) {
    result[first] = { ...parts[first], text: leading + start.slice(offset + 1, -1) + close };
  } else {
    result[first] = { ...parts[first], text: leading + start.slice(offset + 1) };
    result[last] = { ...parts[last], text: end.slice(0, -1) + close };
  }
  return result;
}

function inlinePvpBrackets(parts: MarkupSpan[], rule: PvpBrackets): MarkupSpan[] {
  const result: MarkupSpan[] = [];
  for (let first = 0; first < parts.length; first++) {
    const part = parts[first]!;
    if (!part.classNames?.includes('pvp')) {
      result.push(part);
      continue;
    }
    // Adjacent PvP tags still have separate identities when arrows split them into spans.
    let last = first;
    const tag = part.styleRun;
    while (tag && parts[last + 1]?.styleRun === tag) last++;
    const run = parts.slice(first, last + 1);
    result.push(...(rebracket(run, rule) ?? run));
    first = last;
  }
  return result;
}

/** A style tag split around kept arrows is one run: a replaced style wraps it once, not each part. */
function styleRuns(parts: MarkupSpan[], context: Context): MarkupSpan[] {
  const result: MarkupSpan[] = [];
  for (let first = 0; first < parts.length; first++) {
    const run = parts[first]!.styleRun;
    let last = first;
    while (run && parts[last + 1]?.styleRun === run) last++;
    const group = parts.slice(first, last + 1);
    first = last;
    // The parser writes Exotic as `yellow`; the rule is named `exotic`, as unique() maps it.
    const tag = group[0]!.classNames?.[0];
    const [style] = unique([tag]);
    const rule =
      group.length > 1 && style ? ruleFor(style, context.format, context.notes) : undefined;
    if (rule?.mode !== 'replace') result.push(...group);
    else
      result.push(
        { text: rule.before ?? '' },
        ...group.map((part) => ({
          ...part,
          classNames: part.classNames?.filter((name) => name !== tag),
        })),
        { text: rule.after ?? '' },
      );
  }
  return result;
}

function span(input: MarkupSpan, context: Context): OutSpan[] {
  const { format, shape } = context;
  const text = input.text ?? '';
  const names = unique(input.classNames);
  // With element tags off, a tagged word is plain text.
  if (!format.elementTags && names.includes('elementText')) return [{ text }];
  // The element on tagged text names its tint, not another standalone icon. Only the
  // elementText rule transforms this span; keeping it also keeps its element metadata.
  const tint = names.includes('elementText')
    ? names.find((name) => (elementTagNames as readonly string[]).includes(name))
    : undefined;
  if (tint) {
    // The parser keeps the spaces around tagged words in their span. The part holds only the
    // words: a symbol then touches them, and Markdown does not print the asterisks of `*Jolt *`.
    const [, before, words, after] = /^(\s*)([^]*?)(\s*)$/.exec(text)!;
    if (before || after)
      return [
        { text: before },
        ...(words ? span({ ...input, text: words }, context) : []),
        { text: after },
      ];
    names.splice(names.indexOf(tint), 1);
  }
  // Resolve the standalone drawing before applying any surrounding text style.
  for (const arrow of ['enhancedArrow', 'arrow'])
    if (names.includes(arrow)) names.unshift(...names.splice(names.indexOf(arrow), 1));
  if (names.includes('link') && input.link !== undefined) {
    const rule = format.links;
    if (rule.mode === 'keep' && shape === 'lines')
      return [{ text, link: input.link, classNames: ['link'] }];
    if (rule.mode === 'replace') {
      const [before, after, linkBefore, linkAfter] = rule.pattern;
      return [{ text: `${before}${text}${after}${linkBefore}${input.link}${linkAfter}` }];
    }
    return [{ text }];
  }
  if (names.includes('title')) {
    const rule = format.titles;
    if (rule.mode === 'keep' && shape === 'lines' && input.title) {
      const title = lines(input.title, context);
      return [title.length ? { text, title, classNames: ['title'] } : { text }];
    }
    if (rule.mode === 'inline' && input.title) {
      // The title body follows the label in the same line, with the file's own rules: kept
      // symbols stay spans (lines shape), and its lines are joined with a space.
      const [before, after, innerBefore, innerAfter] = rule.pattern;
      const body = lines(input.title, context).flatMap((line, index) => [
        ...(index ? [{ text: ' ' }] : []),
        ...(line.linesContent ?? []).map((part) =>
          line.classNames
            ? { ...part, classNames: unique([...(part.classNames ?? []), ...line.classNames]) }
            : part,
        ),
      ]);
      return [{ text: `${before}${text}${after}${innerBefore}` }, ...body, { text: innerAfter }];
    }
    return [{ text }];
  }
  // A glyph symbol is the part itself: the enhanced arrow's source glyph is not part text.
  let out: OutSpan = input.text === undefined || names.includes('enhancedArrow') ? {} : { text };
  for (const name of names) {
    let rule = ruleFor(name, format, context.notes);
    // The text shape has no symbol parts: a kept arrow is printed as its character.
    if (rule?.mode === 'keep' && shape === 'text' && Object.hasOwn(textArrows, name))
      rule = textArrows[name as keyof typeof textArrows];
    if (rule?.mode === 'keep' && shape === 'lines') {
      out = { ...out, classNames: [...(out.classNames ?? []), name] };
    } else if (rule?.mode === 'replace') {
      out = {
        ...out,
        text: isGlyphSymbol(name)
          ? glyphText(rule)
          : (rule.before ?? '') + (out.text ?? '') + (rule.after ?? ''),
      };
    }
  }
  if (tint && out.classNames?.includes('elementText')) out.classNames.push(tint);
  return out.text === undefined && !out.classNames ? [] : [out];
}

/** Adjacent plain-text spans merge, empty ones go: the smallest equivalent line. */
function compact(spans: OutSpan[]): OutSpan[] {
  const output: OutSpan[] = [];
  for (const part of spans) {
    const plain = Object.keys(part).length === 1 && part.text !== undefined;
    if (plain && part.text === '') continue;
    const last = output[output.length - 1];
    if (plain && last && Object.keys(last).length === 1 && last.text !== undefined) {
      last.text += part.text;
    } else output.push(plain ? { text: part.text } : part);
  }
  return output;
}

/**
 * Tagged text names its element itself, so the symbol the parser draws before it goes. That symbol
 * is the last one before the tinted text: a symbol the author typed before a tag stays.
 */
function withoutTagSymbols(parts: MarkupSpan[]): MarkupSpan[] {
  return parts.map((part, index) => {
    if (part.text !== undefined || part.classNames?.length !== 1) return part;
    const element = part.classNames[0]!;
    if (!(elementTagNames as readonly string[]).includes(element)) return part;
    // A leading enhanced arrow splits out before the tag's first tinted span.
    for (let at = index + 1; at < parts.length; at++) {
      const next = parts[at]!;
      if (
        next.classNames?.[0] === 'enhancedArrow' ||
        (next.text?.trim() === '' && !next.classNames?.length)
      )
        continue;
      // Keep the boundary until span() drops the empty span: arrow handling must not join
      // two separate tagged words merely because the icon between them is suppressed.
      if (next.classNames?.[0] === 'elementText' && next.classNames[1] === element) return {};
      break;
    }
    return part;
  });
}

export function lines(input: readonly MarkupLine[], context: Context): OutLine[] {
  const output: OutLine[] = [];
  for (const line of input) {
    if (line.table) {
      context.notes.tables++;
      continue;
    }
    const names = unique(line.classNames);
    if (names.includes('spacer')) {
      if (context.format.spacer === 'keep') output.push({ classNames: ['spacer'] });
      continue;
    }
    let parts = withoutTagSymbols(line.linesContent ?? []);
    const brackets = context.format.pvpBrackets;
    if (brackets) {
      const wholeLine = names.includes('pvp') ? rebracket(parts, brackets) : undefined;
      parts = wholeLine ?? inlinePvpBrackets(parts, brackets);
    }
    for (const symbol of ['arrow', 'enhancedArrow'] as const) {
      if (!parts.some((part) => part.classNames?.includes(symbol))) continue;
      // An unset enhanced arrow is unchosen (reported, dropped); an unset arrow is kept.
      const arrowRule: SymbolRule =
        symbol === 'arrow'
          ? (context.format.symbols.arrow ??
            (context.shape === 'text' ? textArrows.arrow : { mode: 'keep' }))
          : (ruleFor(symbol, context.format, context.notes) ?? { mode: 'drop' });
      if (arrowRule.mode === 'keep') continue;
      const joined: MarkupSpan[] = [];
      for (const input of parts) {
        const arrow = input.classNames?.includes(symbol);
        if (arrow && arrowRule.mode === 'drop') continue;
        const part = arrow
          ? {
              ...input,
              text: arrowRule.mode === 'replace' ? glyphText(arrowRule) : '',
              classNames: input.classNames?.filter((name) => name !== symbol),
            }
          : input;
        const last = joined.at(-1);
        // Resolve the drawing's text before wrapping, so one bold run stays one Markdown pair.
        if (
          last &&
          last.text !== undefined &&
          part.text !== undefined &&
          !last.link &&
          !last.title &&
          !part.link &&
          !part.title &&
          last.styleRun === part.styleRun &&
          JSON.stringify(last.classNames ?? []) === JSON.stringify(part.classNames ?? [])
        )
          joined[joined.length - 1] = { ...last, text: last.text + part.text };
        else joined.push(part);
      }
      parts = joined;
    }
    let content = styleRuns(parts, context).flatMap((part) => span(part, context));
    const classNames: string[] = [];
    for (const name of names) {
      const rule = ruleFor(name, context.format, context.notes);
      if (rule?.mode === 'keep' && context.shape === 'lines') classNames.push(name);
      else if (rule?.mode === 'replace')
        content = [{ text: rule.before ?? '' }, ...content, { text: rule.after ?? '' }];
    }
    content = compact(content);
    if (!content.length) continue;
    output.push(
      classNames.length ? { classNames, linesContent: content } : { linesContent: content },
    );
  }
  // Spacers only separate lines: none at the start or the end.
  const isSpacer = (line: OutLine | undefined) =>
    line?.classNames?.[0] === 'spacer' && !line.linesContent;
  while (isSpacer(output[0])) output.shift();
  while (isSpacer(output[output.length - 1])) output.pop();
  return output;
}

/** The text shape: one string, lines joined by `separator` (a spacer is an empty line). */
export function renderText(input: readonly OutLine[], separator = '\n'): string {
  return input
    .map((line) => (line.linesContent ?? []).map((part) => part.text ?? '').join(''))
    .join(separator)
    .trim();
}

/**
 * One part of a line in format v2 (spec section 7): a `symbol` (the 16 game symbols, `arrow`, and
 * `enhancedArrow`), or `text` with an optional `style` (bold,
 * exotic, pve, pvp), `element` (tagged element text), `link`, or `note` (the hover explanation).
 */
export type Part = {
  symbol?: string;
  text?: string;
  style?: string[];
  element?: string;
  link?: string;
  note?: Line[];
};
/** One line of format v2: its parts and line-wide `style`, or a spacer. */
export type Line = { spacer: true } | { style?: string[]; parts: Part[] };

const glyphNames = new Set<string>(glyphSymbols);

function toPart(span: OutSpan): Part {
  const names = (span.classNames ?? []).filter((name) => name !== 'link' && name !== 'title');
  let element: string | undefined;
  if (names.includes('elementText')) {
    // span() above adds the tint as the last class name, after `elementText`.
    const last = names[names.length - 1]!;
    if ((elementTagNames as readonly string[]).includes(last)) element = names.pop();
    names.splice(names.indexOf('elementText'), 1);
  }
  const symbol = names.find((name) => glyphNames.has(name));
  const style = names.filter((name) => name !== symbol);
  return {
    ...(symbol ? { symbol } : {}),
    ...(span.text !== undefined ? { text: span.text } : {}),
    ...(style.length ? { style } : {}),
    ...(element ? { element } : {}),
    ...(span.link !== undefined ? { link: span.link } : {}),
    ...(span.title ? { note: toLines(span.title) } : {}),
  };
}

/** The lines shape as format v2 writes it: `parts`, `style`, `symbol`, `note`, and `spacer`. */
export function toLines(input: readonly OutLine[]): Line[] {
  return input.map((line) =>
    line.classNames?.[0] === 'spacer' && !line.linesContent
      ? { spacer: true }
      : {
          ...(line.classNames ? { style: line.classNames } : {}),
          parts: (line.linesContent ?? []).map(toPart),
        },
  );
}

/** Transforms one resolved description for a file. */
export function transform(
  input: readonly MarkupLine[],
  format: FileFormat,
  shape: Shape,
  notes: TransformNotes,
): Line[] | string {
  const output = lines(input, { format, shape, notes });
  return shape === 'lines' ? toLines(output) : renderText(output);
}
