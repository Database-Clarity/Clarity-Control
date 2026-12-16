import { enhancedArrowMarkup, legacyArrowPattern } from './braces.js';
import { elementTagToken } from './elementTags.js';
import { inlineTokenRanges } from './inlineTokens.js';
import { lineClasses, lineSpans } from './lines.js';
import { markupLineClasses } from './syntax.js';

/**
 * The words of one source line, with everything that is not markup as written: a tag keeps its
 * text, a link or title its label, and a symbol, an enhanced arrow, or a line style nothing.
 * Formulas and variables stay source. A token the parser draws nothing for is not markup, so its
 * `<` is text and reading goes on right after it (`<50% HP, <yellow Scorch />`).
 */
export function markupWords(line: string): string {
  const source = line.replaceAll(enhancedArrowMarkup, '').replace(legacyArrowPattern, '');
  let rest = lineClasses(source, markupLineClasses).cleanLine;
  let words = '';
  for (;;) {
    const [token] = inlineTokenRanges(rest, 'source');
    if (!token) return words + rest;
    const text = rest.slice(token.from, token.to);
    const tagged = elementTagToken(text)?.text;
    const spans =
      /^<\w/.test(text) && tagged === undefined
        ? lineSpans(text.startsWith('<exotic ') ? '<yellow' + text.slice(7) : text, {}, {})
        : [];
    const known = tagged !== undefined || spans.length > 0;
    words +=
      rest.slice(0, token.from) +
      (known ? (tagged ?? spans.map((span) => span.text ?? '').join('')) : '<');
    rest = rest.slice(known ? token.to : token.from + 1);
  }
}
