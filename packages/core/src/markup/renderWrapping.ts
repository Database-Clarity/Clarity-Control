export interface WrapPart {
  text?: string;
  symbol?: 'icon' | 'arrow';
  atomic?: boolean;
  ranges?: readonly { from: number; to: number }[];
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
  const add = (slice: Slice, glued: boolean) => {
    const previous = edges.at(-1);
    if (previous?.glued === glued) previous.slices.push(slice);
    else edges.push({ glued, slices: [slice] });
  };
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const neighbour = (index: number, step: number) => {
    for (let at = index + step; slices[at]; at += step) {
      const slice = slices[at];
      const { symbol } = parts[slice.index];
      if (symbol || (!slice.space && slice.from !== slice.to)) return symbol;
    }
  };
  slices.forEach((slice, index) => {
    const { from, to } = slice;
    const part = parts[slice.index];
    if (part.symbol || slice.space) {
      add(slice, true);
      return;
    }
    const left = Boolean(neighbour(index, -1));
    const right = neighbour(index, 1) === 'arrow';
    if ((!left && !right) || part.atomic || from === to) {
      add(slice, left || right);
      return;
    }
    const text = part.text!.slice(from, to);
    const segments = graphemes.segment(text);
    // A nonbreaking space or word joiner beside the arrow is not the visible word edge.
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
    if (head >= tail) add(slice, true);
    else {
      if (left) add({ ...slice, to: head }, true);
      add({ ...slice, from: head, to: tail }, false);
      if (right) add({ ...slice, from: tail }, true);
    }
  });
  return edges;
}

/** Find display runs that must move together, without changing the source parts. */
export function symbolWrapRuns(parts: WrapPart[]) {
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
  parts.forEach(({ text = '', symbol, atomic, ranges }, index) => {
    if (symbol) {
      // Only a regular arrow binds across authored spaces.
      settleSpaces(afterSymbol === 'arrow' || (symbol === 'arrow' && word.length > 0));
      if (!afterSymbol && symbol !== 'arrow') flush();
      glued ||= word.length > 0;
      word.push({ index, from: 0, to: text.length });
      afterSymbol = symbol;
      return;
    }
    if (!text) {
      (spaces.length ? spaces : word).push({ index, from: 0, to: 0 });
      return;
    }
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
    let from = 0;
    for (const chunk of chunks) {
      const slice = { index, from, to: from + chunk.length };
      from = slice.to;
      if (/^[^\S\u00a0\u202f]/.test(chunk)) {
        spaces.push({ ...slice, space: true });
        if (/[^\s]|[\r\n\u2028\u2029]/.test(chunk)) settleSpaces(false);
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
