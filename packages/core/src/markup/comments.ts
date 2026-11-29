/** Production comment semantics, shared by preparation and source-preserving keyword lowering. */
const lineComment = /^ *?\/\/.*$\n?|(?<! ) +\/\/.*$/gm;

// The legacy block comment is greedy: it runs from the first opener to the last close.
function blockComment(text: string) {
  const from = text.indexOf('/*');
  if (from < 0) return;
  const close = text.lastIndexOf('*/');
  if (close < from + 2) return;
  return { from, to: close + (text[close + 2] === '\n' ? 3 : 2) };
}

export function markupCommentContext(text: string): {
  text: string;
  offsets: number[];
  comments: { from: number; to: number }[];
} {
  let offsets = Array.from({ length: text.length }, (_, index) => index);
  const comments: { from: number; to: number }[] = [];
  for (const kind of ['carriageReturn', 'block', 'line']) {
    const block = kind === 'block' ? blockComment(text) : undefined;
    const ranges =
      kind === 'block'
        ? block
          ? [block]
          : []
        : Array.from(text.matchAll(kind === 'line' ? lineComment : /\r/g), (match) => ({
            from: match.index,
            to: match.index + match[0].length,
          }));
    if (!ranges.length) continue;
    let remaining = '';
    const remainingOffsets: number[] = [];
    let last = 0;
    for (const { from, to } of ranges) {
      remaining += text.slice(last, from);
      for (let at = last; at < from; at++) remainingOffsets.push(offsets[at]);
      if (kind !== 'carriageReturn')
        comments.push({ from: offsets[from], to: offsets[to - 1] + 1 });
      last = to;
    }
    remaining += text.slice(last);
    for (let at = last; at < text.length; at++) remainingOffsets.push(offsets[at]);
    text = remaining;
    offsets = remainingOffsets;
  }
  return { text, offsets, comments };
}

/** The production comment semantics, shared by preparation and lossless conversion checks. */
export function removeMarkupComments(text: string): string {
  text = text.replace(/\r/g, '');
  const block = blockComment(text);
  if (block) text = text.slice(0, block.from) + text.slice(block.to);
  return text.replace(lineComment, '');
}
