import { enhancedArrowMarkup, legacyArrowPattern, lowerExoticMarkup } from './braces.js';
import {
  elementTagNames,
  elementTagToken,
  elementTextClose,
  elementTextMarkers,
  elementTextOpen,
} from './elementTags.js';
import {
  markupColors,
  markupEmpty,
  markupIcons,
  markupLineClasses,
  markupTableClasses,
} from './syntax.js';
import type { MarkupGlobals, MarkupLine, MarkupSpan } from './types.js';
import { weaponSectionHeadings } from './weaponHeadings.js';
import { inlineTokenRanges, markupInlineParts, markupTargetAndLabel } from './inlineTokens.js';

const parserColors = markupColors.filter((name) => name !== 'exotic');
const parserLineClasses = markupLineClasses.filter((name) => name !== 'exotic');

type SpanOptions = Pick<MarkupGlobals, 'styleRuns' | 'legacyEnhancedGlyph'>;

function lineClasses(line: string, allowed: string[], offsets?: number[]) {
  const classNames = allowed.filter((name) => line.includes(`<${name}/>`));
  let cleanLine = line;
  for (const name of classNames) {
    const marker = `<${name}/>`;
    const index = cleanLine.indexOf(marker);
    if (index !== -1) {
      cleanLine = cleanLine.slice(0, index) + cleanLine.slice(index + marker.length);
      offsets?.splice(index, marker.length);
    }
  }
  return {
    classNames,
    cleanLine,
  };
}

export function markupInlineRanges(line: string): { from: number; to: number }[] {
  if (!line.includes('<')) return [];
  return [markupLineClasses, markupEmpty, []].flatMap((allowed) => {
    // Most lines need no class removal, so their match offsets already address the source.
    if (!allowed.some((name) => line.includes(`<${name}/>`)))
      return [...inlineTokenRanges(line, 'source')];
    const offsets = Array.from({ length: line.length }, (_, index) => index);
    const { cleanLine } = lineClasses(line, allowed, offsets);
    return Array.from(inlineTokenRanges(cleanLine, 'source'), ({ from, to }) => ({
      from: offsets[from],
      to: offsets[to - 1] + 1,
    }));
  });
}

/**
 * Text outside a complete `<tag ... />` token that still starts with `<word` is treated as a
 * wrapper by the converter (and by consumers), which can drop or recolour the text. Report it
 * instead of changing the output.
 */
export function markupStrayTags(text: string): string[] {
  const stray: string[] = [];
  for (const line of weaponSectionHeadings(text).split('\n')) {
    if (line.startsWith('< table ') || line.startsWith('<$>')) continue;
    for (const { text: segment, token: isToken } of markupInlineParts(line, 'tags')) {
      const tags = segment.match(/<\w+/g) ?? [];
      // A complete token holds one tag; a second `<word` inside it means a missing `/>`.
      const wrapper = /^<(\w+)(?: |\/>)/.exec(segment)?.[1] ?? '';
      const arrows =
        isToken && [...parserColors, 'background'].includes(wrapper) && segment.endsWith(' />')
          ? (segment.match(/<arrow\/>/g)?.length ?? 0)
          : 0;
      if (tags.length > (isToken ? 1 + arrows : 0)) stray.push(tags[0]!);
      else if (
        isToken &&
        wrapper &&
        ![...parserColors, ...markupIcons, ...markupEmpty, 'link', 'title'].includes(wrapper)
      )
        stray.push(tags[0]!);
    }
  }
  return stray;
}

const elements: ReadonlySet<string> = new Set(elementTagNames);

/** trim() / trimEnd() that also pass over the preview markers at the ends (they are not text). */
function trimMarked(text: string, start = true): string {
  if (!text.includes(elementTextOpen) && !text.includes(elementTextClose))
    return start ? text.trim() : text.trimEnd();
  const end = /(?<![\s\uE000\uE001])[\s\uE000\uE001]*$/.exec(text)![0];
  text = text.slice(0, text.length - end.length) + end.replace(/\s/g, '');
  if (!start) return text;
  const lead = /^[\s\uE000\uE001]*/.exec(text)![0];
  return lead.replace(/\s/g, '') + text.slice(lead.length);
}

/**
 * Whether the line's preview markers alternate open, close. Only tagged text free of arithmetic,
 * braces, comments, and variables is marked (elementTags.ts), so preparation can only drop whole
 * pairs; should a marker still arrive unpaired, the line is drawn without any tint.
 */
function markersPair(parts: readonly string[]): boolean {
  let open = false;
  for (const part of parts) {
    if (part === elementTextOpen) {
      if (open) return false;
      open = true;
    } else if (part === elementTextClose) {
      if (!open) return false;
      open = false;
    }
  }
  return !open;
}

/**
 * The spans of one line. Element-tagged text arrives lowered (parseMarkup): the icon, then its
 * text between preview markers, which tint that text and are dropped, so the result is exactly
 * the lowered form's spans with the tagged text as its own tinted span. Spaces the markers split
 * off (between the icon and its text, or right after the text) join the tinted span, as they
 * stay in the text span of the lowered form; table cells drop whitespace-only spans.
 */
function spans(
  line: string,
  titles: Record<string, MarkupLine[]>,
  options: SpanOptions = {},
): MarkupSpan[] {
  const parts = markupInlineParts(line, 'preview').map((part) => part.text);
  const tinting = parts.length > 1 && markersPair(parts);
  let tint: string | undefined;
  /** Where the spaces after the icon start, until the tinted text takes them. */
  let lead = -1;
  /** The tinted span just closed, which takes the spaces right after it. */
  let closed: MarkupSpan | undefined;
  const out: MarkupSpan[] = [];
  const space = (span: MarkupSpan) =>
    span.text !== undefined && !span.classNames && !span.text.trim();
  for (const part of parts) {
    if (!part) continue;
    if (part === elementTextOpen) {
      if (!tinting) continue;
      closed = undefined;
      // The lowered icon before the text (past its leading spaces) names the element.
      let at = out.length - 1;
      while (at >= 0 && space(out[at])) at--;
      const icon = out[at];
      const element = icon && icon.text === undefined ? icon.classNames?.[0] : undefined;
      tint = element && elements.has(element) ? element : undefined;
      lead = tint ? at + 1 : -1;
      continue;
    }
    if (part === elementTextClose) {
      const last = out.at(-1);
      closed = tint && last?.classNames?.[0] === 'elementText' ? last : undefined;
      tint = undefined;
      lead = -1;
      continue;
    }
    const text = part.replace(elementTextMarkers, '');
    if (!text) continue;
    for (const span of lineSpans(text, titles, options)) {
      if (tint && span.text !== undefined && !span.classNames) {
        const spaces =
          lead >= 0
            ? out
                .splice(lead)
                .map((s) => s.text)
                .join('')
            : '';
        lead = -1;
        out.push({ text: spaces + span.text, classNames: ['elementText', tint] });
      } else if (closed && space(span)) {
        closed.text += span.text!;
      } else {
        lead = -1;
        out.push(span);
      }
      closed = undefined;
    }
  }
  return out;
}

/** One token or plain-text part, as before element tags. */
function lineSpans(
  text: string,
  titles: Record<string, MarkupLine[]>,
  { styleRuns, legacyEnhancedGlyph }: SpanOptions,
): MarkupSpan[] {
  if (text === '🡅') return [{ text, classNames: ['enhancedArrow'] }];
  const wrapper = text.match(/<\w+/)?.[0].slice(1);
  if (wrapper === undefined) return [{ text }];
  if ([...parserColors, 'background', 'bold'].includes(wrapper)) {
    const inner = text.replace(new RegExp(`^<${wrapper} | />$`, 'g'), '');
    // The enhanced arrow splits out like <arrow/>; the legacy files keep it in the text.
    const glyph = !legacyEnhancedGlyph && inner.includes('🡅');
    if (inner.includes('<arrow/>') || glyph) {
      const styleRun = styleRuns ? Symbol() : undefined;
      return inner
        .split(glyph ? /(<arrow\/>|🡅)/u : /(<arrow\/>)/)
        .filter(Boolean)
        .map((part) =>
          part === '<arrow/>'
            ? { classNames: [wrapper, 'arrow'], ...(styleRun ? { styleRun } : {}) }
            : part === '🡅'
              ? {
                  text: part,
                  classNames: [wrapper, 'enhancedArrow'],
                  ...(styleRun ? { styleRun } : {}),
                }
              : { text: part, classNames: [wrapper], ...(styleRun ? { styleRun } : {}) },
        );
    }
    return [{ text: text.replace(new RegExp(`<${wrapper} | />`, 'g'), ''), classNames: [wrapper] }];
  }
  if ([...markupIcons, ...markupEmpty].includes(wrapper)) return [{ classNames: [wrapper] }];
  const { target, label } = markupTargetAndLabel(text);
  if (!target || !label) return [];
  if (wrapper === 'link')
    return [{ text: label.replace('<link ', ''), link: target, classNames: ['link'] }];
  if (wrapper === 'title')
    return [{ text: label.replace('<title ', ''), title: titles[target], classNames: ['title'] }];
  // Stat formulas were intentionally removed in v2.
  return [];
}

/**
 * The words of one source line, with everything that is not markup as written: a tag keeps its
 * text, a link or title its label, and a symbol, an enhanced arrow, or a line style nothing.
 * Formulas and variables stay source. A token the parser draws nothing for is not markup, so its
 * `<` is text and reading goes on right after it (`<50% HP, <yellow Scorch />`).
 */
export function markupWords(line: string): string {
  const source = lowerExoticMarkup(line)
    .replaceAll(enhancedArrowMarkup, '')
    .replace(legacyArrowPattern, '');
  let rest = lineClasses(source, parserLineClasses).cleanLine;
  let words = '';
  for (;;) {
    const [token] = inlineTokenRanges(rest, 'source');
    if (!token) return words + rest;
    const text = rest.slice(token.from, token.to);
    const tagged = elementTagToken(text)?.text;
    const spans = /^<\w/.test(text) && tagged === undefined ? lineSpans(text, {}, {}) : [];
    const known = tagged !== undefined || spans.length > 0;
    words +=
      rest.slice(0, token.from) +
      (known ? (tagged ?? spans.map((span) => span.text ?? '').join('')) : '<');
    rest = rest.slice(known ? token.to : token.from + 1);
  }
}

function tableRow(line: string, titles: Record<string, MarkupLine[]>, options: SpanOptions) {
  const { classNames, cleanLine } = lineClasses(line, markupEmpty);
  return {
    classNames,
    rowContent: (cleanLine.match(/\|.*?((?=\|)|$)/g) ?? []).map((cell) => {
      const span = cell.match(/\|([bchr\d-]+)?/)?.[0].match(/-\d|\d/g);
      const colSpan = span?.filter((value) => Number(value) > 0)[0];
      const rowSpan = span?.filter((value) => Number(value) < 0)[0];
      const classes: Record<string, string> = {
        b: 'bold',
        c: 'center',
        h: 'background',
        r: 'right',
      };
      return {
        colSpan: colSpan ? Number(colSpan) : undefined,
        rowSpan: rowSpan ? -Number(rowSpan) : undefined,
        classNames: cell
          .match(/\|[bchr\d-]+/)?.[0]
          .split('')
          .filter((char) => classes[char])
          .map((char) => classes[char]),
        cellContent: spans(trimMarked(cell.replace(/\|[bchr\d-]+|\|/, '')), titles, {
          legacyEnhancedGlyph: options.legacyEnhancedGlyph,
        }).flatMap((part) => {
          if (!part.text?.trim() && !part.classNames?.some((name) => typeof name === 'string'))
            return [];
          // Legacy tables omit link targets; preserve their output.
          return [{ text: part.text, classNames: part.classNames, title: part.title }];
        }),
      };
    }),
  };
}

export function parseLines(
  text: string,
  titles: Record<string, MarkupLine[]>,
  options: SpanOptions = {},
): MarkupLine[] {
  const blocks = weaponSectionHeadings(text).match(/(< table [^]+?\n<\$>\n?)|(.+\n?|\n)/g) ?? [];
  return blocks.flatMap((block): MarkupLine[] => {
    block = block.trimEnd();
    if (block.startsWith('< table ')) {
      const rows = block.split('\n');
      if (rows.length < 3) return [];
      const names = rows[0]
        .replace(/< table | >/g, '')
        .match(/(\w+)/g)
        ?.filter((name) => markupTableClasses.includes(name));
      return [
        {
          table: rows.slice(1, -1).map((row) => tableRow(row, titles, options)),
          classNames: [...(names ?? []), 'table'],
          isFormula: names?.includes('formula'),
        },
      ];
    }
    if (!block.trim()) return [{ classNames: ['spacer'] }];
    const { classNames, cleanLine } = lineClasses(block, parserLineClasses);
    return [
      {
        classNames,
        linesContent: spans(
          trimMarked(cleanLine, !block.includes('<breakSpaces/>')),
          titles,
          options,
        ),
      },
    ];
  });
}
