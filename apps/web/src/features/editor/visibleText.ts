import { elementTagToken } from '@clarity/core/markup/elementTags';
import { markupIcons, markupRetiredColors } from '../../../../../packages/core/src/markup/syntax';
import { markupTargetAndLabel } from '../../../../../packages/core/src/markup/inlineTokens';

/**
 * What the editor's normal view shows of a text: which markup it draws as symbols or hides, and the
 * words that are left. Nothing here touches the page, so the search worker reads it too
 * (and imports only the parts of core it needs, so that worker stays small).
 */

/** A paired colour tag: `from…openTo` is the opening markup, `closeFrom…to` the closing one. */
export interface TagRange {
  from: number;
  openTo: number;
  closeFrom: number;
  to: number;
  /** The colour name (`yellow`, `pve`, `bold`, …), or the element of element-tagged text. */
  name: string;
  /** Element-tagged text (`<solar Scorch />`): drawn as the icon, then the text in its tint. */
  element?: boolean;
  /** A link or title (`name`): its address or title name, between the brackets of the closing markup. */
  target?: { from: number; to: number };
}

/** A link or title: a tag whose closing markup holds an address or a title's name. */
export type LinkRange = TagRange & Required<Pick<TagRange, 'target'>>;
export const isLink = (tag: TagRange): tag is LinkRange => tag.target !== undefined;

/**
 * The converter's own tokenizer (`<.+?\/>`, per line): a token runs from a `<` to the FIRST `/>`
 * after it, so colour tags do not nest. `<yellow a <blue b />` is one yellow token whose text is
 * `a <blue b`, and the ` c />` after it is plain text. The preview renders exactly this, so the
 * editor tints exactly this (UI-FIXES-2B 7). Icons are separate: they stay symbols wherever they
 * sit (PRODUCT.md "icons stay symbols"), so they are found on their own, not through these tokens.
 */
const converterToken =
  /<(?:blue|green|purple|yellow|exotic|center|bold|pve|pvp|background) (?:(?:<arrow\/>)|[^<>])*? \/>|<.+?\/>/g;

function* lineTokens(text: string, offset: number) {
  let lineFrom = offset;
  for (const line of text.split('\n')) {
    for (const match of line.matchAll(converterToken))
      yield { text: match[0], from: lineFrom + (match.index ?? 0) };
    lineFrom += line.length + 1;
  }
}

/**
 * Finds the links and titles whose text the editor can show alone. The parser reads `<link … />` up
 * to the first `/>` and drops it whole without a text and an address; one it reads differently from
 * the plain `text [address]` (another tag in the text, brackets inside the address) stays as code.
 */
export function findLinks(text: string, offset = 0): LinkRange[] {
  if (!/<(?:link|title) /.test(text)) return [];
  const found: LinkRange[] = [];
  // The parser lowers the arrow `<enhanced/>` first, so its `/>` never ends a link.
  const lowered = text.replaceAll('<enhanced/>', (arrow) => 'e'.repeat(arrow.length));
  for (const token of lineTokens(lowered, offset)) {
    const open = /^<(link|title) /.exec(token.text);
    const at = token.text.indexOf(' [');
    if (!open || at <= open[0].length || !token.text.endsWith('] />')) continue;
    const words = token.text.slice(open[0].length, at);
    const target = token.text.slice(at + ' ['.length, -'] />'.length);
    const read = markupTargetAndLabel(token.text);
    if (
      !words.trim() ||
      !target.trim() ||
      /<|\[|\/\/|\/\*/.test(words) ||
      /\/\*|(?:^|\s)\/\//.test(target) ||
      read.target !== target ||
      read.label !== token.text.slice(0, at)
    )
      continue;
    const targetFrom = token.from + at + ' ['.length;
    found.push({
      from: token.from,
      openTo: token.from + open[0].length,
      closeFrom: token.from + at,
      to: token.from + token.text.length,
      name: open[1],
      target: { from: targetFrom, to: targetFrom + target.length },
    });
  }
  return found;
}

export const symbolColours = ['exotic', 'yellow', 'pve', 'pvp', 'bold'] as const;
const icons: ReadonlySet<string> = new Set(markupIcons);
/**
 * The colours drawn as tints: the current ones plus the retired ones, which the parser and the
 * preview still render, so existing text looks as it always did until it is fixed (P0a).
 */
const colours: ReadonlySet<string> = new Set([...symbolColours, ...markupRetiredColors]);

export interface SymbolRange {
  from: number;
  to: number;
  kind: 'icon';
  /** The icon name (the same names the markup row uses). */
  name: string;
}

/** The symbol name of the enhanced arrow, written `<enhanced/>` (or the legacy `#e`). */
export const enhancedArrowSymbol = 'enhanced-arrow';

/**
 * Finds every icon tag in a text, including one written inside another tag, and every enhanced
 * arrow (`<enhanced/>`, also the one in front of `<enhanced/>${base+#{d}}`), which is drawn as a
 * symbol like the icons. The legacy spelling `#e` is drawn the same way.
 */
export function findSymbols(text: string, offset = 0): SymbolRange[] {
  const found: SymbolRange[] = [];
  for (const match of text.matchAll(/<(\w+)\/>|#e(?![A-Za-z0-9])/g)) {
    const arrow = match[1] === undefined || match[1] === 'enhanced';
    const name = arrow ? enhancedArrowSymbol : match[1]!;
    if (!arrow && !icons.has(name)) continue;
    const from = offset + (match.index ?? 0);
    found.push({ from, to: from + match[0].length, kind: 'icon', name });
  }
  return found;
}

/**
 * Finds every paired colour tag, link, and title, sorted by position. A tag is one converter token,
 * `<name … />`: it closes at the first `/>` and does not nest. Tags pair per line, so an opening
 * without its ` />` (or a stray ` />`) is left raw, and so is a tag that encloses nothing.
 */
export function findTags(text: string, offset = 0): TagRange[] {
  const found: TagRange[] = [];
  for (const token of lineTokens(text, offset)) {
    const open = /^<(\w+) /.exec(token.text);
    if (!open || !token.text.endsWith(' />')) continue;
    const element = elementTagToken(token.text) !== undefined;
    if (!element && !colours.has(open[1])) continue;
    const openTo = token.from + open[0].length;
    const to = token.from + token.text.length;
    const closeFrom = to - ' />'.length;
    if (closeFrom > openTo)
      found.push({
        from: token.from,
        openTo,
        closeFrom,
        to,
        name: open[1],
        ...(element && { element }),
      });
  }
  const links = findLinks(text, offset);
  return links.length ? [...found, ...links].sort((a, b) => a.from - b.from) : found;
}

/** A symbol counts as one character of its own, so words on both sides of it are not one phrase. */
export const symbolCharacter = '\uFFFC';

/** Markup drawn as something else: as a symbol (`widget`), else hidden. */
export interface DrawnSpan {
  from: number;
  to: number;
  widget: boolean;
}

/** The markup of a text at rest; `numbers`: its `#{=1}` are drawn as values (a translation). */
export function drawnSpans(text: string, numbers: boolean): DrawnSpan[] {
  const spans: DrawnSpan[] = findSymbols(text).map(({ from, to }) => ({ from, to, widget: true }));
  for (const tag of findTags(text))
    spans.push(
      { from: tag.from, to: tag.openTo, widget: !isLink(tag) && Boolean(tag.element) },
      { from: tag.closeFrom, to: tag.to, widget: false },
    );
  if (numbers)
    for (const { index, 0: token } of text.matchAll(/#\{=[1-9]\d*\}/g))
      spans.push({ from: index, to: index + token.length, widget: true });
  return spans;
}

export interface VisibleText {
  text: string;
  /** A match in the visible text, placed in the document. */
  toDoc<T extends { from: number; to: number }>(match: T): T;
  /** How much of the visible text is before a document position. */
  toText(pos: number): number;
}

/** The visible text of a document whose markup is drawn as `spans`. */
export function visibleText(doc: string, spans: DrawnSpan[]): VisibleText {
  // Runs of visible text: where each starts in the visible text and in the document.
  const runs: { at: number; from: number; to: number; length: number }[] = [];
  let text = '';
  const add = (from: number, to: number, shown: string) => {
    if (!shown) return;
    runs.push({ at: text.length, from, to, length: shown.length });
    text += shown;
  };
  let pos = 0;
  for (const span of spans.sort((a, b) => a.from - b.from || b.to - a.to)) {
    if (span.from < pos) continue;
    add(pos, span.from, doc.slice(pos, span.from));
    if (span.widget) add(span.from, span.to, symbolCharacter);
    pos = span.to;
  }
  add(pos, doc.length, doc.slice(pos));
  /** The last run that starts at or before `value`. */
  const runAt = (key: 'at' | 'from', value: number) => {
    let low = 0;
    let high = runs.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (runs[mid]![key] <= value) low = mid;
      else high = mid - 1;
    }
    return runs[low];
  };
  const start = (at: number) => {
    const run = runAt('at', at);
    return !run || at >= text.length ? doc.length : run.from + at - run.at;
  };
  const end = (at: number) => {
    const run = runAt('at', at - 1)!;
    return at === run.at + run.length ? run.to : run.from + at - run.at;
  };
  return {
    text,
    toDoc(match) {
      if (match.to > match.from) return { ...match, from: start(match.from), to: end(match.to) };
      // A line's start (`^`) is before a tag that opens there.
      const opens = !match.from || text[match.from - 1] === '\n';
      const at = !opens ? start(match.from) : match.from && end(match.from);
      return { ...match, from: at, to: at };
    },
    toText(at) {
      const run = runAt('from', at);
      if (!run || at < run.from) return 0;
      return run.at + (at >= run.to ? run.length : Math.min(at - run.from, run.length - 1));
    },
  };
}
