export interface WrapPart {
  text?: string;
  symbol?: 'icon' | 'arrow';
  atomic?: boolean;
  ranges?: readonly { from: number; to: number }[];
}

export const arrowGlueLimit = 12;

/** A styled text part can still carry the enhanced glyph on the wire. Split it for display only. */
export function enhancedArrowSlices(text: string) {
  const slices: { from: number; to: number; arrow: boolean }[] = [];
  let from = 0;
  for (const match of text.matchAll(/🡅/gu)) {
    const start = match.index;
    if (from < start) slices.push({ from, to: start, arrow: false });
    from = start + match[0].length;
    slices.push({ from: start, to: from, arrow: true });
  }
  if (from < text.length) slices.push({ from, to: text.length, arrow: false });
  return slices;
}

interface Slice {
  index: number;
  from: number;
  to: number;
  space?: true;
}

/** Keep the symbol and the touching characters together even inside an oversized run. */
export function symbolWrapEdges(parts: WrapPart[], slices: Slice[]) {
  const edges: { glued: boolean; slices: Slice[] }[] = [];
  let edgeHasArrow = false;
  const add = (slice: Slice, glued: boolean, split = false) => {
    const previous = edges.at(-1);
    if (!split && previous?.glued === glued) previous.slices.push(slice);
    else {
      edges.push({ glued, slices: [slice] });
      edgeHasArrow = false;
    }
  };
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const gaps = slices.map(({ index, from, to, space }) => {
    const part = parts[index];
    return (
      !part.symbol &&
      (space || from === to || /^[\u00a0\u202f\u2060]+$/u.test(part.text!.slice(from, to)))
    );
  });
  const neighbour = (index: number, step: number) => {
    for (let at = index + step; slices[at]; at += step) {
      if (!gaps[at]) return parts[slices[at].index].symbol;
    }
  };
  slices.forEach((slice, index) => {
    const { from, to } = slice;
    const part = parts[slice.index];
    if (part.symbol === 'arrow') {
      add(slice, true, edgeHasArrow);
      edgeHasArrow = true;
      return;
    }
    if (part.symbol || gaps[index]) {
      add(slice, true);
      return;
    }
    const previousSymbol = neighbour(index, -1);
    const left = Boolean(previousSymbol);
    const right = neighbour(index, 1) === 'arrow';
    // At a fallback break, an indivisible middle value belongs to the arrow on its right.
    const preferRight = previousSymbol === 'arrow' && right;
    if ((!left && !right) || part.atomic) {
      add(slice, left || right, preferRight);
      return;
    }
    const text = part.text!.slice(from, to);
    const segments = graphemes.segment(text);
    // Find the visible word edge beyond nonbreaking spaces and word joiners.
    const first = left
      ? segments.containing(text.match(/^[\u00a0\u202f\u2060]*/u)![0].length)
      : undefined;
    const last = right
      ? segments.containing(text.length - text.match(/[\u00a0\u202f\u2060]*$/u)![0].length - 1)
      : undefined;
    let head = left ? (first ? from + first.index + first.segment.length : to) : from;
    let tail = right ? from + (last?.index ?? 0) : to;
    for (const range of part.ranges ?? []) {
      if (range.from < head && head < range.to) head = range.to;
      if (range.from < tail && tail < range.to) tail = range.from;
    }
    if (head > tail || head === to || tail === from) add(slice, true, preferRight);
    else {
      if (left) add({ ...slice, to: head }, true);
      if (head < tail) add({ ...slice, from: head, to: tail }, false);
      if (right) add({ ...slice, from: tail }, true, head === tail);
    }
  });
  return edges;
}

/** Find display runs that must move together, without changing the source parts. */
export function symbolWrapRuns(parts: WrapPart[], arrowLimit: number) {
  const runs: { glued: boolean; slices: Slice[] }[] = [];
  let word: Slice[] = [];
  let spaces: Slice[] = [];
  let glued = false;
  let afterSymbol: WrapPart['symbol'];
  const append = (slices: Slice[], slice: Slice) => {
    const last = slices.at(-1);
    if (last?.index === slice.index && last.to === slice.from && !last.space) last.to = slice.to;
    else slices.push(slice);
  };
  const plain = (slice: Slice) => {
    const previous = runs.at(-1);
    if (previous && !previous.glued) append(previous.slices, slice);
    else runs.push({ glued: false, slices: [slice] });
  };
  const flush = () => {
    if (glued) runs.push({ glued: true, slices: word });
    else word.forEach(plain);
    word = [];
    glued = false;
    afterSymbol = undefined;
  };
  const settleSpaces = (join: boolean) => {
    if (!spaces.length) return;
    if (join) word.push(...spaces);
    else {
      flush();
      for (const { index, from, to } of spaces) plain({ index, from, to });
    }
    spaces = [];
  };
  const startsWithSpace = (text: string) => /^[^\S\u00a0\u202f]/u.test(text);
  const isJoiner = (text: string) => /^[\u00a0\u202f\u2060]+$/u.test(text);
  const chunksByPart = parts.map(({ text, symbol, atomic, ranges }) => {
    if (symbol || !text) return [];
    // A link or note must remain a single interactive element.
    const chunks = atomic
      ? [text]
      : (text.match(/[^\S\u00a0\u202f]+|(?:\S|[\u00a0\u202f])+/g) ?? []);
    if (ranges?.length) {
      let boundary = 0;
      for (let i = 0; i < chunks.length - 1; i++) {
        boundary += chunks[i].length;
        while (ranges.some(({ from, to }) => from < boundary && boundary < to)) {
          const next = chunks.splice(i + 1, 1)[0];
          if (next === undefined) break;
          chunks[i] += next;
          boundary += next.length;
        }
      }
    }
    return chunks;
  });
  // Measure the same units the renderer groups, including whole links, notes and slots.
  const arrowSide = (index: number, step: number) => {
    let length = 0;
    let hasText = false;
    let hasIcon = false;
    for (let at = index + step; parts[at]; at += step) {
      const { symbol } = parts[at];
      if (symbol === 'arrow') break;
      if (symbol) {
        if (step > 0 && hasText) break;
        hasIcon = true;
        if (++length > arrowLimit) break;
        continue;
      }
      if (step < 0 && hasIcon) break;
      const chunks = chunksByPart[at];
      for (let i = step > 0 ? 0 : chunks.length - 1; chunks[i] !== undefined; i += step) {
        const chunk = chunks[i];
        if (startsWithSpace(chunk)) {
          if (hasText || hasIcon || /[\r\n\u2028\u2029]/u.test(chunk)) return length;
        } else if (!isJoiner(chunk)) hasText = true;
        length += Array.from(chunk.replaceAll('\u2060', '')).length;
        if (length > arrowLimit) return length;
      }
    }
    return length;
  };
  parts.forEach(({ text = '', symbol }, index) => {
    if (symbol) {
      // Only a regular arrow binds across authored spaces.
      settleSpaces(afterSymbol === 'arrow' || (symbol === 'arrow' && word.length > 0));
      if (!afterSymbol && symbol !== 'arrow') flush();
      glued ||= word.length > 0;
      word.push({ index, from: 0, to: text.length });
      afterSymbol = symbol;
      if (symbol === 'arrow' && arrowSide(index, -1) + 1 + arrowSide(index, 1) > arrowLimit)
        flush();
      return;
    }
    if (!text) {
      (spaces.length ? spaces : word).push({ index, from: 0, to: 0 });
      return;
    }
    let from = 0;
    for (const chunk of chunksByPart[index]) {
      const slice = { index, from, to: from + chunk.length };
      from = slice.to;
      if (startsWithSpace(chunk)) {
        spaces.push({ ...slice, space: true });
        if (/[^\s]|[\r\n\u2028\u2029]/.test(chunk)) settleSpaces(false);
      } else if (isJoiner(chunk)) {
        append(spaces.length ? spaces : word, slice);
      } else {
        settleSpaces(afterSymbol === 'arrow');
        glued ||= Boolean(afterSymbol);
        append(word, slice);
        afterSymbol = undefined;
        if (/[^\S\u00a0\u202f]$/.test(chunk)) flush();
      }
    }
  });
  settleSpaces(false);
  flush();
  return runs;
}
