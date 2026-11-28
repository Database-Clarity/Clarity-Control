const colors =
  /<(?:blue|green|purple|yellow|center|bold|pve|pvp|background) (?:(?:<arrow\/>)|[^<>])*? \/>/y;
const sourceColors =
  /<(?:blue|green|purple|yellow|exotic|center|bold|pve|pvp|background) (?:(?:<arrow\/>)|[^<>])*? \/>/y;

/** Preserve colour-wrapper precedence and the legacy one-line fallback. */
export function* inlineTokenRanges(
  text: string,
  mode: 'element' | 'source' | 'tags' | 'legacy' | 'preview',
) {
  const candidates = mode === 'preview' ? /<|🡅|[\uE000\uE001]/g : mode === 'legacy' ? /<|🡅/g : /</g;
  const breaks = /[\r\n\u2028\u2029]/g;
  const color = mode === 'source' ? sourceColors : colors;
  let nextBreak = -1;
  let nextClose = -1;
  for (let candidate; (candidate = candidates.exec(text));) {
    const from = candidate.index;
    let to = candidates.lastIndex;
    if (candidate[0] === '<') {
      if (mode !== 'element') {
        color.lastIndex = from;
        if (color.test(text)) {
          to = candidates.lastIndex = color.lastIndex;
          yield { from, to };
          continue;
        }
      }
      if (nextClose < from + 2) {
        const close = text.indexOf('/>', from + 2);
        nextClose = close < 0 ? Infinity : close;
      }
      if (nextBreak <= from) {
        breaks.lastIndex = from + 1;
        nextBreak = breaks.exec(text)?.index ?? text.length;
      }
      if (nextClose >= nextBreak) continue;
      to = candidates.lastIndex = nextClose + 2;
    }
    yield { from, to };
  }
}

export function markupInlineParts(text: string, mode: 'tags' | 'legacy' | 'preview') {
  const parts: { text: string; token: boolean }[] = [];
  let at = 0;
  for (const { from, to } of inlineTokenRanges(text, mode)) {
    if (from > at) parts.push({ text: text.slice(at, from), token: false });
    parts.push({ text: text.slice(from, to), token: true });
    at = to;
  }
  if (at < text.length) parts.push({ text: text.slice(at), token: false });
  return parts;
}

function bracketRange(line: string, open: string, close: string) {
  const from = line.indexOf(open);
  const end = line.lastIndexOf(close);
  if (from >= 0 && end > from + open.length) return { from, to: end + close.length };
}

/** Match the first opening bracket and last closing bracket on the same line. */
export function markupTargetRange(text: string) {
  for (const line of text.matchAll(/.+/g)) {
    const range = bracketRange(line[0], '[', ']');
    if (range) return { from: line.index + range.from, to: line.index + range.to };
  }
}

export function markupTargetAndLabel(text: string) {
  const range = markupTargetRange(text);
  if (!range) return { target: undefined, label: text };
  return {
    target: text.slice(range.from, range.to).replace(/\[|\]/g, ''),
    label: text.replace(/.+/g, (line) => {
      const suffix = bracketRange(line, ' [', '] />');
      return suffix ? line.slice(0, suffix.from) + line.slice(suffix.to) : line;
    }),
  };
}
