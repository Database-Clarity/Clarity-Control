import { lowerDelimitedMarkup, lowerExoticMarkup, variableReferences } from './braces.js';
import { numberSlots, numberTargetRanges } from './numberSlots.js';
import { numberVariables } from '../numbers/freeze.js';
import { numberTokens, resolveNumberTokens } from '../numbers/map.js';
import { formatNumbers } from './numberFormat.js';
import { elementTextMarkers, lowerElementTags, markElementTags } from './elementTags.js';
import { markupStrayTags, parseLines } from './lines.js';
import {
  prepareMarkup,
  prepareNativeTitle,
  markupVariableReferences,
  normalizeMarkupWhitespace,
} from './prepare.js';
import type {
  MarkupDiagnostic,
  MarkupGlobals,
  MarkupLine,
  MarkupSpan,
  ParsedMarkup,
} from './types.js';

export type { MarkupGlobals, MarkupLine, MarkupSpan, ParsedMarkup } from './types.js';

const reservedMarker = /[\uE000\uE001]/;
export const reservedMarkerMessage =
  'Remove the private-use character U+E000 or U+E001: the preview reserves it for element-tagged text.';

/**
 * Element-tagged spans. Every document a parse reads (the text, the global variables and titles,
 * each import it resolves) is lowered as consumers receive it, including delimited variables.
 * To tint the tagged text, the
 * parse first runs on the lowered documents with preview markers around each tagged text; when
 * any document held a tag, it also parses the plain lowered documents and keeps the tinted lines
 * only if, without the tint, they render exactly the same. Otherwise (markers changed how
 * preparation read the text, e.g. `<solar #hit />tail` lowers to the variable `#hittail`) the
 * plain lowered render is used. The preview is therefore always the lowered form, plus the tint
 * where it is safe; a wrapper that preparation assembles from pieces stays the bare icon.
 */
export function parseMarkup(
  text: string,
  globals: MarkupGlobals = { variables: '', titles: '' },
  options?: { slots: readonly number[] },
): ParsedMarkup {
  if (options) return parseNumberSlots(text, globals, options.slots);
  return parseOrdinary(text, globals);
}

function parseOrdinary(text: string, globals: MarkupGlobals, indexed = false): ParsedMarkup {
  const numbered = !!globals.numberInput && text.includes('#{=');
  const numberIssues: MarkupDiagnostic[] = [];
  if (numbered) {
    const input = globals.numberInput!;
    if (input.issue) numberIssues.push({ severity: 'error', message: input.issue });
    const tokens = numberTokens(text);
    if (
      input.fallback ||
      tokens.some((token) => token.id !== undefined && input.values.get(token.id) === null)
    )
      return parseMarkup(input.english, { ...globals, numberInput: undefined, lang: 'en' });
    for (const token of [...tokens].reverse())
      if (token.id === undefined || !input.values.has(token.id)) {
        numberIssues.push({
          severity: 'error',
          message:
            token.id === undefined ? 'Malformed number token.' : `Unknown number #{=${token.id}}.`,
        });
        text = text.slice(0, token.from) + '?' + text.slice(token.to);
      }
    try {
      text = resolveNumberTokens(text, input.values);
    } catch (error) {
      numberIssues.push({ severity: 'error', message: String(error) });
      text = '?';
    }
  }
  let reserved = false;
  let tagged = false;
  const clean = (source: string) => {
    if (!reservedMarker.test(source)) return source;
    reserved = true;
    return source.replace(elementTextMarkers, '');
  };
  const mark = (source: string) => {
    source = clean(source);
    const marked = markElementTags(lowerExoticMarkup(source));
    if (marked !== source) tagged = true;
    return lowerDelimitedMarkup(marked);
  };
  const tinted = parseWith(text, globals, mark, numbered, indexed);
  const parsed = tagged
    ? parseWith(
        text,
        globals,
        (source) => lowerDelimitedMarkup(lowerElementTags(lowerExoticMarkup(clean(source)))),
        numbered,
        indexed,
      )
    : tinted;
  const lines =
    tagged && JSON.stringify(untinted(tinted.lines)) === JSON.stringify(untinted(parsed.lines))
      ? tinted.lines
      : parsed.lines;
  const diagnostics = parsed.diagnostics;
  diagnostics.push(...numberIssues);
  if (reserved) diagnostics.push({ severity: 'error', message: reservedMarkerMessage });
  return { lines, diagnostics };
}

/**
 * Carry source identities through the real preparation pipeline. Declaration values are
 * deliberately unmarked: expanding a variable must never create a clickable source slot.
 * Alphabetic ids cannot be reformatted as decimal numbers by preparation.
 */
function parseNumberSlots(
  text: string,
  globals: MarkupGlobals,
  ids: readonly number[],
): ParsedMarkup {
  const open = '\uE100',
    close = '\uE101';
  if (text.includes(open) || text.includes(close)) return parseMarkup(text, globals);
  const variables = numberVariables(text);
  const slots = numberSlots(text);
  const markers: { from: number; to: number; key: string }[] = [];
  let source = '',
    at = 0;
  for (const [index, slot] of slots.entries()) {
    const id = ids[index];
    if (
      id === undefined ||
      variables.some(
        (variable) =>
          variable.from <= slot.from && !text.slice(variable.from, slot.from).includes('\n'),
      )
    )
      continue;
    const key = id
      .toString(16)
      .replace(/[0-9a-f]/g, (char) => String.fromCharCode(103 + parseInt(char, 16)));
    markers.push({ from: slot.from, to: slot.to, key });
  }
  for (const ref of variableReferences(text)) {
    if (
      ref.name === 'e' ||
      slots.some((slot) => ref.from >= slot.from && ref.to <= slot.to) ||
      variables.some(
        (variable) =>
          variable.from <= ref.from && !text.slice(variable.from, ref.from).includes('\n'),
      )
    )
      continue;
    const lineStart = text.lastIndexOf('\n', ref.from - 1) + 1;
    const lineEnd = text.indexOf('\n', ref.to);
    const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
    if (
      numberTargetRanges(line).some(
        (range) => ref.from - lineStart >= range.from && ref.from - lineStart < range.to,
      )
    )
      continue;
    markers.push({ from: ref.from, to: ref.to, key: 'w' + ref.name });
  }
  for (const marker of markers.sort((a, b) => a.from - b.from)) {
    source +=
      text.slice(at, marker.from) +
      open +
      marker.key +
      close +
      text.slice(marker.from, marker.to) +
      open +
      close;
    at = marker.to;
  }
  source += text.slice(at);
  const parsed = parseOrdinary(source, globals, true);
  const spans = (parts: MarkupSpan[]): MarkupSpan[] => {
    let active: number | string | undefined;
    return parts.flatMap((part) => {
      const title = part.title ? lines(part.title) : undefined;
      if (!part.text || (!part.text.includes(open) && active === undefined))
        return [{ ...part, ...(title && { title }) }];
      const slots: { id: number; from: number; to: number }[] = [];
      const variables: { name: string; from: number; to: number }[] = [];
      let output = '';
      let at = 0,
        slot = active;
      for (const marker of part.text.matchAll(/\uE100(w[a-zA-Z0-9]+|[g-v]*)\uE101/g)) {
        if (marker.index > at) {
          const from = output.length;
          output += part.text.slice(at, marker.index);
          if (typeof slot === 'number') slots.push({ id: slot, from, to: output.length });
          else if (slot) variables.push({ name: slot, from, to: output.length });
        }
        slot = marker[1].startsWith('w')
          ? marker[1].slice(1)
          : marker[1]
            ? parseInt(
                [...marker[1]].map((char) => (char.charCodeAt(0) - 103).toString(16)).join(''),
                16,
              )
            : undefined;
        at = marker.index + marker[0].length;
      }
      if (at < part.text.length) {
        const from = output.length;
        output += part.text.slice(at);
        if (typeof slot === 'number') slots.push({ id: slot, from, to: output.length });
        else if (slot) variables.push({ name: slot, from, to: output.length });
      }
      active = slot;
      if (!output && !part.classNames?.length && !part.link && !part.title) return [];
      return [
        {
          ...part,
          text: output,
          ...(slots.length && { slots }),
          ...(variables.length && { variables }),
          ...(title && { title }),
        },
      ];
    });
  };
  const lines = (input: MarkupLine[]): MarkupLine[] =>
    input.map((line) => ({
      ...line,
      ...(line.linesContent && { linesContent: spans(line.linesContent) }),
      ...(line.table && {
        table: line.table.map((row) => ({
          ...row,
          ...(row.rowContent && {
            rowContent: row.rowContent.map((cell) => ({
              ...cell,
              cellContent: spans(cell.cellContent),
            })),
          }),
        })),
      }),
    }));
  return { ...parsed, lines: lines(parsed.lines) };
}

/** The lines as drawn without the tint: tinted text joins its neighbouring plain text. */
function untinted(lines: readonly MarkupLine[]): unknown[] {
  const spans = (parts: readonly MarkupSpan[]) => {
    const out: MarkupSpan[] = [];
    for (const part of parts) {
      const span: MarkupSpan = part.classNames?.includes('elementText')
        ? { text: part.text }
        : part.title
          ? { ...part, title: untinted(part.title) as MarkupLine[] }
          : part;
      const last = out.at(-1);
      // Table cells spell plain text with undefined classNames and title keys.
      const plain = (value: MarkupSpan) =>
        value.text !== undefined &&
        Object.entries(value).every(([key, field]) => key === 'text' || field === undefined);
      if (last && plain(last) && plain(span))
        out[out.length - 1] = { text: last.text! + span.text! };
      else out.push(span);
    }
    return out;
  };
  return lines.map((line) => ({
    ...line,
    ...(line.linesContent && { linesContent: spans(line.linesContent) }),
    ...(line.table && {
      table: line.table.map((row) => ({
        ...row,
        rowContent: row.rowContent?.map((cell) => ({
          ...cell,
          cellContent: spans(cell.cellContent),
        })),
      })),
    }),
  }));
}

function parseWith(
  text: string,
  globals: MarkupGlobals,
  lower: (source: string) => string,
  numbered = false,
  indexed = false,
): ParsedMarkup {
  const diagnostics: MarkupDiagnostic[] = [];
  text = lower(text);
  globals = {
    ...globals,
    variables: lower(globals.variables),
    titles: lower(globals.titles),
    ...(globals.imports && {
      imports: new Proxy(globals.imports, {
        get(target, key, receiver) {
          const value: unknown = Reflect.get(target, key, receiver);
          if (typeof key === 'string' && globals.numberInput?.hasImportedNumbers?.(key))
            numbered = true;
          return typeof value === 'string' ? lower(value) : value;
        },
      }),
    }),
  };
  const prepared = prepareMarkup(text, globals, diagnostics);
  // An empty variable must disappear before ordinary whitespace and line parsing.
  const tidy = (text: string) =>
    indexed
      ? normalizeMarkupWhitespace(text.replace(/\uE100w[a-zA-Z0-9]+\uE101\uE100\uE101/g, ''))
      : text;
  const format = (text: string) =>
    numbered && globals.lang === undefined ? formatNumbers(text, globals.numberInput?.lang) : text;
  const titleBodies = prepared.nativeTitles
    ? Object.entries(prepared.titles).map(([name, content]) =>
        prepared.nativeTitles![name]
          ? prepareNativeTitle(prepared.nativeTitles![name], globals)
          : prepareMarkup(content, globals, []).text,
      )
    : Object.values(prepared.titles).map((content) => prepareMarkup(content, globals, []).text);
  for (const tag of new Set([prepared.text, ...titleBodies].flatMap(markupStrayTags))) {
    diagnostics.push({
      severity: 'warning',
      message: `Unclosed or unknown tag "${tag}": text after it is read as markup and may be dropped or recoloured. Write a complete "${tag} text />" tag, or remove the "<".`,
    });
  }
  const titles: Record<string, MarkupLine[]> = {};
  for (const [name, content] of Object.entries(prepared.titles)) {
    const native = prepared.nativeTitles?.[name];
    // Surrounding title text keeps legacy preparation; native nodes stay opaque.
    const body = native
      ? prepareNativeTitle(native, globals)
      : prepareMarkup(content, globals, diagnostics).text;
    if (native) {
      for (const variable of new Set(markupVariableReferences(body))) {
        diagnostics.push({ severity: 'warning', message: `Unknown variable ${variable}.` });
      }
    }
    titles[name] = parseLines(format(tidy(body)), {}, globals.groupInlinePvp);
  }
  return {
    lines: parseLines(format(tidy(prepared.text)), titles, globals.groupInlinePvp),
    diagnostics,
  };
}
