import { isolateHistory } from '@codemirror/commands';
import {
  EditorState,
  Facet,
  Prec,
  StateEffect,
  StateField,
  type EditorSelection,
  type Extension,
  type Range,
  type Transaction,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  WidgetType,
  keymap,
  showTooltip,
  tooltips,
  type DecorationSet,
  type Rect,
  type Tooltip,
} from '@codemirror/view';
import {
  enhancedArrowMarkup,
  elementTagNames,
  elementTagToken,
  elementTextTinted,
  findRetiredMarkup,
  markupIcons,
  markupRetiredColors,
  type RetiredOccurrence,
} from '@clarity/core';
import { elementLabel } from './elementTags';
import { findLinks, isLink, lineTokens, type TagRange } from './links';
import {
  askGroup,
  groupAsked,
  groupChange,
  groupTitle,
  groupTransaction,
  pairAt,
  type IconPair,
} from './iconPairs';
import { chipHost } from './markupRow/chips';
import { insertionMessages } from './markupInsertion';
import { tagInsertionRefusal } from './tagOracle';
import { dockedBarHeight } from './markupRow/dock';
import { hasDiagnosticWorker, requestDiagnostics } from './diagnosticWorker';
import { nativeTouchSelection } from './selectedText';
import previewStyles from '../preview/TooltipPreview.module.scss';
import type { SymbolReveal } from '../../stores/settings';

/**
 * Symbol view. An icon tag (`<arc/>`) is drawn as one fixed-width symbol widget. A colour tag
 * (`<yellow … />`, `<pve … />`, `<bold … />`) is hidden and the text it encloses is drawn in the tag's
 * colour, like a syntax highlighter. A link (`<link … [address] />`) and a title
 * (`<title … [Name] />`) show only their text, styled as one; their fields open beside them
 * (linkFields.ts). The document is never changed by drawing: only what is shown is replaced, and
 * search, spellcheck and copy all work on the raw text.
 */
export const symbolColours = ['exotic', 'yellow', 'pve', 'pvp', 'bold'] as const;
const icons: ReadonlySet<string> = new Set(markupIcons);
const retiredColours: ReadonlySet<string> = new Set([...markupRetiredColors, 'yellow']);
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

/** The colour tags and element-tagged text alone: what the symbol popover acts on. */
const findColourTags = (text: string, offset = 0) =>
  findTags(text, offset).filter((tag) => !isLink(tag));

/**
 * Where links and titles show their code, whatever the view: their hidden part is what the reader
 * has to see there (a conflict, or a change to an address alone).
 */
export const showCode = Facet.define<
  readonly { from: number; to: number }[],
  readonly { from: number; to: number }[]
>({
  combine: (lists) => lists.flat(),
  compare: (a, b) =>
    a.length === b.length &&
    a.every((range, i) => range.from === b[i].from && range.to === b[i].to),
});

/** Whether a selected range ends inside the hidden code of a link or title (find, go to an issue). */
const selectedInside = (state: EditorState, tag: TagRange) =>
  state.selection.ranges.some(
    (range) =>
      !range.empty &&
      [range.from, range.to].some((pos) => tag.closeFrom < pos && pos < tag.to) &&
      range.from > tag.from,
  );

class SymbolWidget extends WidgetType {
  constructor(
    readonly name: string,
    /** The icon of element-tagged text: it stands for the tag's opening markup. */
    readonly tag = false,
  ) {
    super();
  }
  eq(other: SymbolWidget) {
    return other.name === this.name && other.tag === this.tag;
  }
  toDOM() {
    const element = document.createElement('span');
    element.className = this.tag
      ? 'cm-symbol cm-symbol-icon cm-symbol-tag'
      : 'cm-symbol cm-symbol-icon';
    element.setAttribute('aria-hidden', 'true');
    element.dataset.symbol = this.name;
    // The icon classes are the preview's own, so the light theme's outlined copies come along. The
    // enhanced arrow is the preview's arrow drawing in the same 12px box (ClarityEditor.module.scss).
    element.classList.add(
      this.name === enhancedArrowSymbol ? 'cm-symbol-arrow' : (previewStyles[this.name] ?? ''),
    );
    return element;
  }
  ignoreEvent() {
    return false;
  }
}

export const toggleRaw = StateEffect.define<boolean>();
/** Document-wide raw view: the widgets and tints go away and the markup shows as it is stored. */
export const rawMode = StateField.define<boolean>({
  create: () => false,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(toggleRaw)) return effect.value;
    return value;
  },
});

export const setReveal = StateEffect.define<SymbolReveal>();
const reveal = StateField.define<SymbolReveal>({
  create: () => 'popover',
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setReveal)) return effect.value;
    return value;
  },
});

/** Whether markup is hidden and edited in popovers: not in the raw view, nor with "show at caret". */
export const editsInPopovers = (state: EditorState) =>
  state.field(rawMode, false) === false && state.field(reveal, false) === 'popover';

// Keep the markup that was already revealed while the browser is moving touch handles.
// A collapsed caret, an explicit symbol tap, Find, or an edit can still reveal another token.
const touchRevealSelection = StateField.define<EditorSelection>({
  create: (state) => state.selection,
  update(value, transaction) {
    const selection = transaction.selection;
    const handles = transaction.isUserEvent('select') && !transaction.isUserEvent('select.search');
    if (selection && (selection.main.empty || !handles)) return selection;
    return value.map(transaction.changes);
  },
});

function selectionForReveal(state: EditorState) {
  return state.field(touchRevealSelection, false) ?? state.selection;
}

interface Target {
  from: number;
  to: number;
  /** Set for a colour tag: the document position the popover is anchored to. */
  at?: number;
}
interface Popover extends Target {
  /** Where it came from: the pointer (hover) or a selected symbol/tag (pinned, with actions). */
  source: 'hover' | 'selected';
}
const setHover = StateEffect.define<Target | null>();
/** Pins the popover of the colour tag whose enclosed text is the selection (Alt+click or Alt+Enter only). */
export const pinTag = StateEffect.define<boolean>();

const hovered = StateField.define<Target | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setHover)) return effect.value;
    if (value && transaction.docChanged) return null;
    return value;
  },
});
/**
 * Enter or Escape closes a pinned popover, but the pointer that pinned it still rests there, and
 * redrawing the text under it counts as a hover. Hovering waits until the pointer really moves.
 */
const setHoverPaused = StateEffect.define<boolean>();
const hoverPaused = StateField.define<boolean>({
  create: () => false,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setHoverPaused)) return effect.value;
    return value;
  },
});

/**
 * A colour tag is pinned only by an explicit Alt+click or Alt+Enter: a double-click, or a keyboard selection that
 * happens to be exactly a tag's text (one tinted word), is just a selection, so Backspace deletes
 * that word instead of silently removing the tag. Any later selection change or edit unpins it.
 */
const tagPinned = StateField.define<boolean>({
  create: () => false,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(pinTag)) return effect.value;
    return value && !transaction.docChanged && !transaction.selection ? value : false;
  },
});

/** The icon that is exactly the selection (chosen with a click or the arrows). */
function selectedSymbol(state: EditorState): SymbolRange | null {
  const { from, to } = state.selection.main;
  if (from === to) return null;
  return (
    findSymbols(state.doc.sliceString(from, to), from).find(
      (s) => s.from === from && s.to === to,
    ) ?? null
  );
}

/** The pinned colour tag: its whole range, or its enclosed text, is exactly the selection. */
function selectedTag(state: EditorState): TagRange | null {
  const { from, to } = state.selection.main;
  if (from === to || !state.field(tagPinned)) return null;
  const line = state.doc.lineAt(from);
  if (to > line.to) return null;
  const matching = findColourTags(line.text, line.from).filter(
    (t) => (t.from === from && t.to === to) || (t.openTo === from && t.closeFrom === to),
  );
  return matching.pop() ?? null;
}

/** The colour tag (or element-tagged text) that starts at the position. */
function tagStartingAt(state: EditorState, pos: number): TagRange | null {
  const line = state.doc.lineAt(pos);
  return findColourTags(line.text, line.from).find((t) => t.from === pos) ?? null;
}

/** The innermost colour tag whose enclosed text contains the position. */
function tagAt(state: EditorState, pos: number): TagRange | null {
  const line = state.doc.lineAt(pos);
  const around = findColourTags(line.text, line.from).filter(
    (t) => t.openTo <= pos && pos <= t.closeFrom,
  );
  return around.pop() ?? null;
}

/**
 * The tag a second press on its button in the markup bar removes: the caret, or the whole selection,
 * is in its text. Where its markup is hidden, a selection that ends on the far side of that markup
 * looks the same, so it counts too.
 */
function removableTag(state: EditorState): TagRange | null {
  if (state.readOnly || state.selection.ranges.length > 1) return null;
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  const tag = findColourTags(line.text, line.from).find(
    (t) =>
      ((t.openTo <= from && from <= t.closeFrom) || (from === t.from && from < to)) &&
      ((t.openTo <= to && to <= t.closeFrom) || (to === t.to && from < to)),
  );
  return tag && (tag.element || canUntag(state, tag)) ? tag : null;
}

/** The tag a button in the markup bar has just made, and the text and selection from before it. */
interface MadeTag {
  tag: TagRange;
  text: string;
  selection: EditorSelection;
}
const setMadeTag = StateEffect.define<MadeTag>();
const madeTag = StateField.define<MadeTag | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setMadeTag)) return effect.value;
    const moved = !transaction.newSelection.eq(transaction.startState.selection);
    return transaction.docChanged || moved ? null : value;
  },
});

/** The tag whose button in the markup bar is switched on: the one just made, or `removableTag`. */
export function switchedOnTag(state: EditorState): TagRange | null {
  if (state.readOnly) return null;
  return state.field(madeTag, false)?.tag ?? removableTag(state);
}

/** After a press on the button of `name`: remembers the tag it made at the selection, if any. */
export function rememberMadeTag(view: EditorView, before: EditorState, name: string) {
  const { state } = view;
  if (before.selection.ranges.length > 1 || state.doc.eq(before.doc)) return;
  const { head } = state.selection.main;
  const line = state.doc.lineAt(head);
  const tag = findColourTags(line.text, line.from).find(
    (t) => t.name === name && t.openTo <= head && head <= t.to,
  );
  if (!tag) return;
  // What the press replaced, when this tag is all it changed (several lines get one tag each).
  const text = before.sliceDoc(tag.from, before.doc.length - (state.doc.length - tag.to));
  if (!state.doc.replace(tag.from, tag.to, state.toText(text)).eq(before.doc)) return;
  view.dispatch({ effects: setMadeTag.of({ tag, text, selection: before.selection }) });
}

/** A second press on a switched-on tag button: a tag it has just made goes as it came, else Untag. */
export function switchOffTag(view: EditorView, tag: TagRange) {
  const made = view.state.field(madeTag, false);
  if (!made) return untag(view, tag);
  view.dispatch({
    changes: { from: tag.from, to: tag.to, insert: made.text },
    selection: made.selection,
    annotations: isolateHistory.of('full'),
  });
}

const glueMark = Decoration.mark({ class: 'cm-glue', inclusiveStart: true });

function symbolRanges(state: EditorState, from = 0, to = state.doc.length): Range<Decoration>[] {
  const text = state.doc.sliceString(from, to);
  const caret = state.field(reveal) === 'caret' ? selectionForReveal(state) : null;
  const touched = (from: number, to: number) =>
    caret?.ranges.some((r) => r.from <= to && r.to >= from);
  const ranges: Range<Decoration>[] = [];
  // An icon keeps its first word on its line: CodeMirror's caret buffers beside a widget are
  // break opportunities, so the icon and the word after it share one unbreakable mark.
  const glue = (icon: number, word: number) => {
    const length = /^[^\s<]{1,40}/.exec(state.sliceDoc(word, Math.min(word + 40, to)))?.[0].length;
    if (length) ranges.push(glueMark.range(icon, word + length));
  };
  for (const symbol of findSymbols(text, from)) {
    if (touched(symbol.from, symbol.to)) continue;
    ranges.push(
      Decoration.replace({
        widget: new SymbolWidget(symbol.name),
      }).range(symbol.from, symbol.to),
    );
    glue(symbol.from, symbol.to);
  }
  const code = state.facet(showCode);
  for (const tag of findTags(text, from)) {
    if (isLink(tag)) {
      ranges.push(
        Decoration.mark({ class: `cm-ref cm-ref-${tag.name}` }).range(tag.openTo, tag.closeFrom),
      );
      if (
        !touched(tag.from, tag.to) &&
        !selectedInside(state, tag) &&
        !code.some((range) => range.from < tag.to && range.to > tag.from)
      )
        ranges.push(
          Decoration.replace({}).range(tag.from, tag.openTo),
          Decoration.replace({}).range(tag.closeFrom, tag.to),
        );
      continue;
    }
    // Element-tagged text the preview draws untinted (a variable, formula, or comment in it) is
    // drawn the same way here: the icon, then the text with its own syntax colours.
    if (!tag.element || elementTextTinted(state.sliceDoc(tag.openTo, tag.closeFrom)))
      ranges.push(
        Decoration.mark({
          class: tag.element
            ? `cm-tint cm-tint-el cm-el-${tag.name}`
            : `cm-tint cm-tint-${tag.name === 'exotic' ? 'yellow' : tag.name}`,
        }).range(tag.openTo, tag.closeFrom),
      );
    // The markup is hidden (zero width, atomic) unless the caret is in the tag. Element-tagged
    // text keeps its icon: the opening markup is drawn as the element's symbol.
    if (!touched(tag.from, tag.to)) {
      ranges.push(
        (tag.element
          ? Decoration.replace({
              widget: new SymbolWidget(tag.name, true),
            })
          : Decoration.replace({})
        ).range(tag.from, tag.openTo),
      );
      if (tag.element) glue(tag.from, tag.openTo);
      ranges.push(Decoration.replace({}).range(tag.closeFrom, tag.to));
    }
  }
  return ranges;
}

/** Icons and colour tags are line-local. Rebuild only the lines an edit can change. */
function changedLines(transaction: Transaction, revealMoved: boolean, codeMoved: boolean) {
  const lines: { from: number; to: number }[] = [];
  const add = (from: number, to: number) =>
    lines.push({
      from: transaction.state.doc.lineAt(from).from,
      to: transaction.state.doc.lineAt(to).to,
    });
  transaction.changes.iterChangedRanges((_from, _to, from, to) => add(from, to));
  if (revealMoved) {
    // Moving the selection can reveal markup on its new lines and hide it on its former lines.
    for (const range of selectionForReveal(transaction.startState).ranges)
      add(transaction.changes.mapPos(range.from, -1), transaction.changes.mapPos(range.to, 1));
    for (const range of selectionForReveal(transaction.state).ranges) add(range.from, range.to);
  }
  if (codeMoved) {
    const mapped = (range: { from: number; to: number }) =>
      add(transaction.changes.mapPos(range.from, -1), transaction.changes.mapPos(range.to, 1));
    transaction.startState.facet(showCode).forEach(mapped);
    for (const range of transaction.state.facet(showCode)) add(range.from, range.to);
    for (const range of transaction.startState.selection.ranges) if (!range.empty) mapped(range);
    for (const range of transaction.state.selection.ranges)
      if (!range.empty) add(range.from, range.to);
  }
  lines.sort((a, b) => a.from - b.from);
  const merged: typeof lines = [];
  for (const line of lines) {
    const previous = merged.at(-1);
    if (previous && line.from <= previous.to) previous.to = Math.max(previous.to, line.to);
    else merged.push(line);
  }
  return merged;
}

/** Whether the selection before or after a move ends inside a link's hidden code. */
function selectionShowsCode({ startState, state }: Transaction): boolean {
  return [startState, state].some((side) =>
    side.selection.ranges.some(
      (range) =>
        !range.empty &&
        [range.from, range.to].some((pos) => {
          const line = side.doc.lineAt(pos);
          return findLinks(line.text, line.from).some((link) => selectedInside(side, link));
        }),
    ),
  );
}

/**
 * A line-local decoration field: built whole on a mode change, else rebuilt only on the lines an
 * edit (or a caret reveal) can change.
 */
function lineDecorations(
  ranges: (state: EditorState, from?: number, to?: number) => Range<Decoration>[],
  provide: (field: StateField<DecorationSet>) => Extension,
) {
  const build = (state: EditorState) =>
    state.field(rawMode) ? Decoration.none : Decoration.set(ranges(state), true);
  return StateField.define<DecorationSet>({
    create: build,
    update(value, transaction) {
      const modeChanged =
        transaction.startState.field(rawMode) !== transaction.state.field(rawMode) ||
        transaction.startState.field(reveal) !== transaction.state.field(reveal);
      if (modeChanged) return build(transaction.state);
      const revealMoved =
        !!transaction.selection &&
        transaction.state.field(reveal) === 'caret' &&
        selectionForReveal(transaction.startState) !== selectionForReveal(transaction.state);
      const codeMoved =
        transaction.startState.facet(showCode) !== transaction.state.facet(showCode) ||
        (!!transaction.selection && selectionShowsCode(transaction));
      if (!transaction.docChanged && !revealMoved && !codeMoved) return value;
      if (transaction.state.field(rawMode)) return Decoration.none;
      const lines = changedLines(transaction, revealMoved, codeMoved);
      return value.map(transaction.changes).update({
        filterFrom: lines[0].from,
        filterTo: lines.at(-1)!.to,
        filter: (from, to) => !lines.some((line) => from <= line.to && to >= line.from),
        add: lines.flatMap((line) => ranges(transaction.state, line.from, line.to)),
        sort: true,
      });
    },
    provide,
  });
}

const symbolDecorations = lineDecorations(
  (state, from, to) => symbolRanges(state, from, to).filter((range) => range.value !== glueMark),
  (field) => [
    EditorView.decorations.from(field),
    // The icons and the hidden markup are atomic; the tinted text itself is ordinary text.
    EditorView.atomicRanges.of((view) =>
      view.state.field(field).update({ filter: (_from, _to, value) => !value.spec.class }),
    ),
  ],
);

// Paint the existing widgets after CodeMirror updates the DOM. Changing the replacement
// decorations during a selection move can recreate caret buffers and move native endpoints.
const paintSelectedSymbols = EditorView.updateListener.of((update) => {
  if (
    !update.selectionSet &&
    !update.viewportChanged &&
    update.startState.field(symbolDecorations) === update.state.field(symbolDecorations)
  )
    return;
  const selected = update.state.selection.ranges.filter((range) => !range.empty);
  if (!selected.length && update.startState.selection.ranges.every((range) => range.empty)) return;
  for (const symbol of update.view.contentDOM.querySelectorAll('.cm-symbol')) {
    const parent = symbol.parentNode!;
    const index = Array.prototype.indexOf.call(parent.childNodes, symbol);
    const from = update.view.posAtDOM(symbol);
    const to = update.view.posAtDOM(parent, index + 1);
    symbol.classList.toggle(
      'cm-symbol-selected',
      selected.some((range) => range.from < to && range.to > from),
    );
  }
});

/**
 * The markup drawn as something else now that touches `from…to`: icons and element-tagged text's
 * icon (`widget`), and hidden tag markup (no widget). None in the raw view.
 */
export function drawnMarkup(
  state: EditorState,
  from: number,
  to = from,
): { from: number; to: number; widget: boolean }[] {
  const found: { from: number; to: number; widget: boolean }[] = [];
  state.field(symbolDecorations, false)?.between(from, to, (start, end, value) => {
    if (!value.spec.class) found.push({ from: start, to: end, widget: Boolean(value.spec.widget) });
  });
  return found;
}

/** The tags (colours, element-tagged text, links, titles) on the lines of `from…to` whose markup is hidden now. */
export function hiddenTags(state: EditorState, from: number, to = from): TagRange[] {
  const decorations = state.field(symbolDecorations, false);
  if (!decorations || state.field(rawMode)) return [];
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(to);
  const lines = first.number === last.number ? [first] : [first, last];
  return lines
    .flatMap((line) => findTags(line.text, line.from))
    .filter((tag) => {
      let hidden = false;
      decorations.between(tag.closeFrom, tag.to, (start, end, value) => {
        if (start === tag.closeFrom && end === tag.to && !value.spec.class) hidden = true;
      });
      return hidden;
    });
}

/**
 * The icon-and-first-word runs, at the lowest precedence: CodeMirror draws lower-precedence marks
 * outside higher ones, so a longer tint or syntax mark (`<void Void Breaches />`) never splits the
 * run around the icon.
 */
const glueDecorations = lineDecorations(
  (state, from, to) => symbolRanges(state, from, to).filter((range) => range.value === glueMark),
  (field) => Prec.lowest(EditorView.decorations.from(field)),
);

/**
 * Whether a drawn symbol (an icon or the `#e` arrow) covers the position. The symbol's own popover
 * is its hover, so the reference hover stays away from a drawn `#e` (raw view keeps it).
 */
export function drawnSymbolAt(state: EditorState, pos: number): boolean {
  const decorations = state.field(symbolDecorations, false);
  if (!decorations) return false;
  let found = false;
  decorations.between(pos, pos, (from, to, value) => {
    if (value.spec.widget && from <= pos && pos <= to) found = true;
  });
  return found;
}

function popoverFor(state: EditorState): Popover | null {
  // "Group with icon" asks, or says why not, in the icon's popover, whatever the reveal mode.
  const asked = state.field(groupAsked);
  if (asked !== null) {
    const symbol = selectedSymbol(state);
    if (symbol?.from === asked.icon)
      return { from: symbol.from, to: symbol.to, source: 'selected' };
  }
  if (state.field(rawMode) || state.field(reveal) !== 'popover') return null;
  const symbol = selectedSymbol(state);
  if (symbol) {
    return { from: symbol.from, to: symbol.to, source: 'selected' };
  }
  const tag = selectedTag(state);
  if (tag) {
    return {
      from: tag.from,
      to: tag.to,
      at: tag.openTo,
      source: 'selected',
    };
  }
  const hover = state.field(hoverPaused) ? null : state.field(hovered);
  if (hover) return { ...hover, source: 'hover' };
  return null;
}

/** What a tag or symbol is called in the popover: its plain name, never its markup. */
const plainName = (name: string) =>
  ({ pve: 'PvE', pvp: 'PvP', [enhancedArrowSymbol]: 'Enhanced arrow' })[name] ?? elementLabel(name);
/** A retired fix's label, naming the replacement in words too. */
const plainFix = (label: string) => label.replace('<exotic … />', 'Exotic');

function popoverDom(view: EditorView, popover: Popover) {
  const dom = document.createElement('div');
  dom.className = 'cm-symbol-popover';
  const tag =
    popover.at === undefined
      ? null
      : (findColourTags(
          view.state.doc.lineAt(popover.from).text,
          view.state.doc.lineAt(popover.from).from,
        ).find((t) => t.from === popover.from && t.to === popover.to) ?? null);
  const markup = view.state.sliceDoc(popover.from, popover.to);
  const name = document.createElement('span');
  name.className = 'cm-symbol-name';
  name.textContent = plainName(tag?.name ?? findSymbols(markup)[0]?.name ?? '');
  dom.append(name);
  const retired = tag !== null && retiredColours.has(tag.name);
  if (retired) {
    const note = document.createElement('span');
    note.className = 'cm-symbol-retired';
    note.textContent = 'Retired';
    dom.append(note);
  }
  // The legacy arrow `#e` still renders but is no longer offered (owner 2026-11-14).
  const legacyArrow = !tag && markup === '#e';
  if (legacyArrow) {
    const note = document.createElement('span');
    note.className = 'cm-symbol-legacy';
    note.textContent = 'Old spelling';
    note.title = 'This arrow is written the old way. It still works.';
    dom.append(note);
  }
  if (popover.source === 'selected' && !view.state.readOnly && legacyArrow) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-symbol-fix';
    button.textContent = 'Update spelling';
    button.title = 'Write this arrow the current way. It looks the same.';
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      if (view.state.sliceDoc(popover.from, popover.to) === '#e')
        view.dispatch({
          changes: { from: popover.from, to: popover.to, insert: enhancedArrowMarkup },
          selection: { anchor: popover.from, head: popover.from + enhancedArrowMarkup.length },
          userEvent: 'input.fix',
        });
      view.focus();
    });
    dom.append(button);
  }
  const untaggable = tag !== null && !view.state.readOnly && canUntag(view.state, tag);
  if (popover.source === 'selected' && !view.state.readOnly) {
    if (tag && retired) {
      const actions = document.createComment('verified retired fixes');
      dom.append(actions);
      const actionNodes: HTMLElement[] = [];
      const text = view.state.doc.toString();
      const populate = (occurrence: RetiredOccurrence | undefined) => {
        for (const node of actionNodes.splice(0)) node.remove();
        const reasons = occurrence
          ? (occurrence.manualFixes?.map((fix) => `${plainFix(fix.label)}: ${fix.reason}`) ??
            (occurrence.refusalReason ? [occurrence.refusalReason] : []))
          : ['An exact source token could not be mapped.'];
        for (const fix of occurrence?.fixes ?? []) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'cm-symbol-fix';
          button.textContent = plainFix(fix.label);
          button.addEventListener('mousedown', (event) => event.preventDefault());
          button.addEventListener('click', () => {
            const live = findRetiredMarkup(view.state.doc.toString())
              .find((item) => item.from === tag.from && item.to === tag.to)
              ?.fixes.find((item) => item.id === fix.id);
            if (live) view.dispatch({ changes: live.edits, effects: pinTag.of(false) });
            view.focus();
          });
          dom.insertBefore(button, actions);
          actionNodes.push(button);
        }
        // "Remove tag" does the same where it is among the fixes.
        if (untaggable && !occurrence?.fixes.some((fix) => fix.id === 'remove-tag')) {
          const untag = untagButton(view, tag);
          dom.insertBefore(untag, actions);
          actionNodes.push(untag);
        }
        if (reasons.length) {
          const manual = document.createElement('span');
          manual.className = 'cm-symbol-hint';
          manual.textContent = `Fix by hand: ${reasons.join(' ')}`;
          dom.insertBefore(manual, actions);
          actionNodes.push(manual);
        }
      };
      if (hasDiagnosticWorker()) {
        void requestDiagnostics({
          text,
          lang: 'en',
          globals: { variables: '', titles: '' },
          requireEnglish: false,
        }).then(
          (result) => {
            if (actions.isConnected && view.state.doc.toString() === text)
              populate(result.retired.find((item) => item.from === tag.from && item.to === tag.to));
          },
          () => {
            if (actions.isConnected) populate(undefined);
          },
        );
      } else
        populate(
          findRetiredMarkup(text).find((item) => item.from === tag.from && item.to === tag.to),
        );
    }
    if (tag?.element) dom.append(...elementActions(view, tag));
    else if (untaggable && !retired) dom.append(untagButton(view, tag));
    const pair = tag ? null : selectedPair(view.state);
    const asked = view.state.field(groupAsked);
    if (pair) dom.append(...groupActions(view, pair));
    if (pair && asked && !asked.refusal) return dom;
    const hint = document.createElement('span');
    hint.className = 'cm-symbol-hint';
    // The two fixes are buttons, so a retired tag's hint stays short (the popover must fit).
    hint.textContent = !tag
      ? 'Backspace remove'
      : retired || tag.element || untaggable
        ? 'Enter edit text'
        : 'Enter edit text · Backspace remove tag';
    dom.append(hint);
  } else if (untaggable && nativeTouchSelection()) {
    // A touch screen has no Alt+click to pin the tag: a tap on its text offers the button.
    dom.append(untagButton(view, tag));
  } else if (retired) {
    const hint = document.createElement('span');
    hint.className = 'cm-symbol-hint';
    hint.textContent = view.state.readOnly ? '' : 'Alt+click to fix';
    if (hint.textContent) dom.append(hint);
  }
  return dom;
}

// The tooltip object stays the same while nothing about it changed, so its DOM is kept.
const symbolPopover = StateField.define<{ key: string; tooltip: Tooltip } | null>({
  create: () => null,
  update(value, transaction) {
    const popover = popoverFor(transaction.state);
    if (!popover) return null;
    // The opening markup is part of the key: changing a tag's element (same length, same range)
    // must rebuild the popover, or its pressed element and actions would act on the old one.
    const head = transaction.state.sliceDoc(popover.from, Math.min(popover.to, popover.from + 12));
    const asked = transaction.state.field(groupAsked);
    const key = `${popover.source}:${popover.from}:${popover.to}:${asked && (asked.refusal ?? 'ask')}:${head}`;
    if (value?.key === key) return value;
    const anchor = popover.at ?? popover.from;
    // A pinned popover opens below the whole logical line (above it when the space below is
    // short), so it never covers the wrapped line it acts on; a hover stays at the pointer's line.
    const pinned = popover.source === 'selected';
    return {
      key,
      tooltip: {
        pos: anchor,
        end: popover.at === undefined ? popover.to : anchor,
        above: !pinned,
        // A phone (docked markup bar): the bar's scroll margins are measured from the viewport,
        // while tooltips apply them from the editor's top, so near the top of the text every popover
        // counted as covered and was hidden. The page scrolls there, so the popover is never left
        // floating outside the editor.
        clip: dockedBarHeight() === 0,
        create: (view: EditorView) => ({
          dom: popoverDom(view, popover),
          ...(pinned && { getCoords: (pos: number) => logicalLineBox(view, pos) }),
          // In a text too short for it, one with buttons (pinned, or tapped on a touch screen)
          // keeps its height: squeezed, its words and buttons would run out of it.
          ...((pinned || nativeTouchSelection()) && { resize: false }),
        }),
      },
    };
  },
  provide: (field) => showTooltip.from(field, (value) => value?.tooltip ?? null),
});

/**
 * The box a pinned popover is placed against: the anchor's x, from the top of the logical line's
 * first wrapped row to the bottom of its last. A line end off screen falls back to the anchor's row.
 */
function logicalLineBox(view: EditorView, pos: number): Rect {
  const line = view.state.doc.lineAt(pos);
  const anchor = view.coordsAtPos(pos, 1) ?? view.coordsAtPos(pos, -1);
  if (!anchor) return { left: -1e5, right: -1e5, top: -1e5, bottom: -1e5 };
  const first = view.coordsAtPos(line.from, 1);
  const last = view.coordsAtPos(line.to, -1);
  return {
    left: anchor.left,
    right: anchor.left,
    top: Math.min(anchor.top, first?.top ?? anchor.top),
    bottom: Math.max(anchor.bottom, last?.bottom ?? anchor.bottom),
  };
}

const closestIn = (event: Event, selector: string) =>
  event.target instanceof Element ? event.target.closest(selector) : null;

const symbolEvents = EditorView.domEventHandlers({
  mousemove(event, view) {
    if (view.state.field(hoverPaused) && (event.movementX || event.movementY))
      view.dispatch({ effects: setHoverPaused.of(false) });
    return false;
  },
  mouseover(event, view) {
    const tagIcon = closestIn(event, '.cm-symbol-tag');
    if (tagIcon) {
      const tag = tagStartingAt(view.state, view.posAtDOM(tagIcon));
      const current = view.state.field(hovered);
      if (tag && (current?.from !== tag.from || current.to !== tag.to))
        view.dispatch({ effects: setHover.of({ from: tag.from, to: tag.to, at: tag.openTo }) });
      return false;
    }
    const symbol = closestIn(event, '.cm-symbol');
    if (symbol) {
      const from = view.posAtDOM(symbol);
      const found = findSymbols(view.state.doc.toString()).find((s) => s.from === from);
      if (found) view.dispatch({ effects: setHover.of({ from: found.from, to: found.to }) });
      return false;
    }
    if (closestIn(event, '.cm-tint')) {
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      const tag = pos === null ? null : tagAt(view.state, pos);
      const current = view.state.field(hovered);
      if (tag && (current?.from !== tag.from || current.to !== tag.to)) {
        view.dispatch({
          effects: setHover.of({ from: tag.from, to: tag.to, at: pos ?? tag.openTo }),
        });
      }
    }
    return false;
  },
  mouseout(event, view) {
    const related = event.relatedTarget instanceof Element ? event.relatedTarget : null;
    const leaving = closestIn(event, '.cm-symbol') ?? closestIn(event, '.cm-tint');
    // Moving between the nested pieces of one tinted run keeps the popover, and so does a tap on
    // its button.
    const kept = nativeTouchSelection() ? '.cm-tint, .cm-symbol-fix' : '.cm-tint';
    if (leaving && !related?.closest(kept) && view.state.field(hovered)) {
      view.dispatch({ effects: setHover.of(null) });
    }
    return false;
  },
  mousedown(event, view) {
    if (event.button !== 0) return false;
    // The icon of element-tagged text is the tag's handle: a click pins the tag (its popover).
    const tagIcon = closestIn(event, '.cm-symbol-tag');
    if (tagIcon) {
      const tag = tagStartingAt(view.state, view.posAtDOM(tagIcon));
      if (!tag) return false;
      event.preventDefault();
      view.dispatch({
        selection: { anchor: tag.openTo, head: tag.closeFrom },
        effects: pinTag.of(true),
      });
      view.focus();
      return true;
    }
    const symbol = closestIn(event, '.cm-symbol');
    if (symbol) {
      const from = view.posAtDOM(symbol);
      const found = findSymbols(view.state.doc.toString()).find((s) => s.from === from);
      if (!found) return false;
      event.preventDefault();
      view.dispatch({ selection: { anchor: found.from, head: found.to } });
      view.focus();
      return true;
    }
    // Alt+click on tinted text selects the tag's enclosed text; the popover then acts on the tag.
    if (event.altKey && closestIn(event, '.cm-tint')) {
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      const tag = pos === null ? null : tagAt(view.state, pos);
      if (!tag) return false;
      event.preventDefault();
      view.dispatch({
        selection: { anchor: tag.openTo, head: tag.closeFrom },
        effects: pinTag.of(true),
      });
      view.focus();
      return true;
    }
    return false;
  },
});

/** A popover's button. It never takes focus from the text, so the pinned selection stays put. */
function actionButton(view: EditorView, label: string, title: string, run: () => void) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = 'cm-symbol-fix';
  element.textContent = label;
  element.title = title;
  element.addEventListener('mousedown', (event) => event.preventDefault());
  element.addEventListener('click', () => {
    run();
    view.focus();
  });
  return element;
}

/**
 * Whether a colour tag's text reads the same without it. An unclosed `<` in it would take the text
 * after the tag into its own markup, and a `#name` on one side would run on into the other.
 */
function canUntag(state: EditorState, tag: TagRange): boolean {
  if (tag.element) return false;
  const line = state.doc.lineAt(tag.from);
  const words = state.sliceDoc(tag.openTo, tag.closeFrom);
  const joins = (before: string, after: string) =>
    /#[a-zA-Z0-9]*$/.test(before) && /^[a-zA-Z0-9]/.test(after);
  return (
    !words.replaceAll('<arrow/>', '').includes('<') &&
    !joins(state.sliceDoc(line.from, tag.from), words) &&
    !joins(words, state.sliceDoc(tag.to, line.to))
  );
}

/** A colour tag's Untag: the tag goes, its text stays. */
function untagButton(view: EditorView, tag: TagRange): HTMLElement {
  const button = actionButton(view, 'Untag', 'Remove the tag, keep the text', () =>
    untag(view, tag),
  );
  button.setAttribute('aria-keyshortcuts', 'Alt+Backspace');
  return button;
}

/**
 * Element-tagged text's actions: Untag (today's `<solar/>Scorch`: the icon stays, the tint goes),
 * Remove (the text alone), and the seven elements (Change element; the current one is pressed).
 */
function elementActions(view: EditorView, tag: TagRange): HTMLElement[] {
  const untag = actionButton(view, 'Untag', 'Keep the icon, drop the colour', () =>
    untagText(view, tag),
  );
  untag.setAttribute('aria-keyshortcuts', 'Alt+Backspace');
  const remove = actionButton(view, 'Remove', 'Remove the icon and the colour, keep the text', () =>
    removeTag(view, tag, [pinTag.of(false)]),
  );
  remove.setAttribute('aria-keyshortcuts', 'Backspace');
  const group = document.createElement('span');
  group.className = 'cm-symbol-elements';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Change element');
  for (const name of elementTagNames) {
    const choice = document.createElement('button');
    choice.type = 'button';
    choice.className = 'cm-symbol-element';
    choice.title = name === tag.name ? elementLabel(name) : `Change to ${elementLabel(name)}`;
    choice.setAttribute('aria-label', choice.title);
    choice.setAttribute('aria-pressed', String(name === tag.name));
    const icon = new SymbolWidget(name).toDOM();
    choice.append(icon);
    choice.addEventListener('mousedown', (event) => event.preventDefault());
    choice.addEventListener('click', () => {
      if (name !== tag.name) changeElement(view, tag, name);
      view.focus();
    });
    group.append(choice);
  }
  return [untag, remove, group];
}

/** The pair whose icon is exactly the selection, when "Group with icon" can group it. */
function selectedPair(state: EditorState): IconPair | null {
  if (state.readOnly) return null;
  const pair = pairAt(state);
  const { from, to } = state.selection.main;
  if (!pair || from !== pair.iconFrom || to !== pair.iconTo) return null;
  return groupChange(state, pair) ? pair : null;
}

/** Groups the pair now (a joined pair) or after the author agrees (a spaced pair drops its space). */
function groupPair(view: EditorView, pair: IconPair, confirmed: boolean): boolean {
  const change = groupChange(view.state, pair);
  if (!change) return false;
  // Said beside the button, in the icon's popover: the icon is selected so it shows.
  const say = (refusal?: string) =>
    view.dispatch({
      selection: { anchor: pair.iconFrom, head: pair.iconTo },
      effects: [
        askGroup.of({ icon: pair.iconFrom, refusal }),
        ...(refusal ? [EditorView.announce.of(refusal)] : []),
      ],
      scrollIntoView: true,
    });
  if (change.dropsSpace && !confirmed) {
    say();
    return true;
  }
  const source = view.state.doc.toString();
  const expected = change.dropsSpace
    ? source.slice(0, pair.iconTo) + source.slice(pair.from)
    : source;
  const refusal = tagInsertionRefusal(source, change, view.state.facet(chipHost).globals, expected);
  if (refusal) {
    say(insertionMessages[refusal]);
    return true;
  }
  view.dispatch(groupTransaction(view.state, change));
  return true;
}

/**
 * The icon popover's "Group with icon": one button, or, for a spaced pair once pressed, what it
 * drops and the two answers right beside it (Enter groups, Escape cancels). A refusal shows its
 * reason in their place.
 */
function groupActions(view: EditorView, pair: IconPair): HTMLElement[] {
  const asked = view.state.field(groupAsked);
  if (!asked) {
    const group = actionButton(view, 'Group with icon', `${groupTitle(pair)} (Alt+Enter)`, () =>
      groupPair(view, pair, false),
    );
    group.dataset.group = '';
    group.setAttribute('aria-keyshortcuts', 'Alt+Enter');
    return [group];
  }
  const question = document.createElement('span');
  question.className = 'cm-symbol-ask';
  question.setAttribute('role', 'status');
  question.textContent = asked.refusal ?? `Drop the space before “${pair.text}”?`;
  if (asked.refusal) return [question];
  const yes = actionButton(view, 'Group', `${groupTitle(pair)} (Enter)`, () =>
    groupPair(view, pair, true),
  );
  yes.dataset.groupConfirm = '';
  yes.setAttribute('aria-keyshortcuts', 'Enter');
  const no = actionButton(view, 'Cancel', 'Keep the space (Escape)', () =>
    view.dispatch({ effects: askGroup.of(null) }),
  );
  no.setAttribute('aria-keyshortcuts', 'Escape');
  // The two answers stay side by side when a narrow popover wraps.
  const answers = document.createElement('span');
  answers.className = 'cm-symbol-answers';
  answers.append(yes, no);
  return [question, answers];
}

/**
 * Alt+Enter on a pair (the caret on its icon or in its words, or either selected): the quick fix
 * "Group with icon". A spaced pair asks first in the icon's popover.
 */
export function groupPairAtCaret(view: EditorView): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const pair = pairAt(state);
  return pair !== null && groupPair(view, pair, false);
}

/** Enter while a spaced pair is asked about: group it. After a refusal: past the icon, which stays. */
function confirmGroup(view: EditorView): boolean {
  const asked = view.state.field(groupAsked);
  if (asked === null) return false;
  const pair = selectedPair(view.state);
  if (!pair || pair.iconFrom !== asked.icon) return false;
  if (!asked.refusal) return groupPair(view, pair, true);
  // A mouse resting on the icon waits for its next move, or the icon's name would take the place of
  // the reason that was just answered.
  view.dispatch({
    selection: { anchor: pair.iconTo },
    effects: setHoverPaused.of(true),
    scrollIntoView: true,
  });
  return true;
}

/** Escape while asking, or after a refusal: keep the pair as it is. */
function cancelGroup(view: EditorView): boolean {
  if (view.state.field(groupAsked) === null) return false;
  view.dispatch({ effects: askGroup.of(null) });
  return true;
}

/** `<solar Scorch />` becomes `<solar/>Scorch` (its lowered form); the text stays selected. */
function untagText(view: EditorView, tag: TagRange) {
  const icon = `<${tag.name}/>`;
  const start = tag.from + icon.length;
  view.dispatch({
    changes: [
      { from: tag.from, to: tag.openTo, insert: icon },
      { from: tag.closeFrom, to: tag.to },
    ],
    selection: { anchor: start, head: start + (tag.closeFrom - tag.openTo) },
    effects: pinTag.of(false),
    annotations: isolateHistory.of('full'),
  });
}

/** Untag, for every tag: the tag goes and its text stays (an element's icon too), selected. */
function untag(view: EditorView, tag: TagRange) {
  if (tag.element) untagText(view, tag);
  else removeTag(view, tag, [pinTag.of(false)]);
}

/** Another element for the same tagged text; the tag stays pinned. */
function changeElement(view: EditorView, tag: TagRange, name: string) {
  const shift = name.length - tag.name.length;
  view.dispatch({
    changes: { from: tag.from + 1, to: tag.from + 1 + tag.name.length, insert: name },
    selection: { anchor: tag.openTo + shift, head: tag.closeFrom + shift },
    effects: pinTag.of(true),
    annotations: isolateHistory.of('full'),
  });
}

/** Alt+Backspace on a pinned tag: untag it. */
function untagSelected(view: EditorView): boolean {
  if (view.state.readOnly || view.state.field(reveal) !== 'popover') return false;
  const tag = selectedTag(view.state);
  if (!tag || (!tag.element && !canUntag(view.state, tag))) return false;
  untag(view, tag);
  return true;
}

/** Removes a tag's (or link's, or title's) markup and keeps the text it enclosed (selected afterwards). */
export function removeTag(
  view: EditorView,
  tag: TagRange,
  effects: readonly StateEffect<unknown>[] = [],
) {
  view.dispatch({
    changes: [
      { from: tag.from, to: tag.openTo },
      { from: tag.closeFrom, to: tag.to },
    ],
    selection: { anchor: tag.from, head: tag.closeFrom - (tag.openTo - tag.from) },
    effects,
    annotations: isolateHistory.of('full'),
  });
}

/** A pinned colour tag: remove the markup, keep the text it enclosed. */
function removeSelectedTag(view: EditorView): boolean {
  if (view.state.readOnly || view.state.field(reveal) !== 'popover') return false;
  const tag = selectedTag(view.state);
  if (!tag) return false;
  removeTag(view, tag);
  return true;
}

/** Ctrl+Shift+. : shows every symbol as its markup, or draws them again. A listed reflow exception. */
export function toggleRawView(view: EditorView): boolean {
  view.dispatch({ effects: toggleRaw.of(!view.state.field(rawMode)) });
  return true;
}

/**
 * Alt+Enter: the keyboard twin of Alt+click. Pins the colour tag around the caret (or around a
 * selection inside one tag): its enclosed text is selected and the popover opens, where Enter edits
 * its text and Backspace removes the tag. Without a tag there, the key falls through unhandled.
 * Pressed again while that tag is pinned it changes nothing.
 */
export function pinTagAtCaret(view: EditorView): boolean {
  const { state } = view;
  if (state.field(rawMode) || state.field(reveal) !== 'popover') return false;
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  if (to > line.to) return false;
  const tag = findColourTags(line.text, line.from)
    .filter((t) => t.openTo <= from && to <= t.closeFrom)
    .pop();
  if (!tag) return false;
  if (selectedTag(state)?.from === tag.from) return true;
  view.dispatch({
    selection: { anchor: tag.openTo, head: tag.closeFrom },
    effects: pinTag.of(true),
    scrollIntoView: true,
  });
  return true;
}

const symbolKeys = keymap.of([
  { key: 'Enter', run: confirmGroup },
  { key: 'Escape', run: cancelGroup },
  {
    key: 'Escape',
    run(view) {
      // The selection's own Escape closes the popover; the resting pointer must not reopen it.
      if (selectedSymbol(view.state) || selectedTag(view.state))
        view.dispatch({ effects: setHoverPaused.of(true) });
      return false;
    },
  },
  {
    key: 'Enter',
    run(view) {
      if (view.state.readOnly || !editsInPopovers(view.state)) return false;
      // A tag's text is edited in place, from its end. An icon has nothing to edit: the caret goes
      // after it, so Enter never replaces the selected icon with a line break.
      const end = selectedSymbol(view.state)?.to ?? selectedTag(view.state)?.closeFrom;
      if (end === undefined) return false;
      view.dispatch({
        selection: { anchor: end },
        effects: setHoverPaused.of(true),
        scrollIntoView: true,
      });
      return true;
    },
  },
  { key: 'Backspace', run: removeSelectedTag },
  { key: 'Alt-Backspace', run: untagSelected },
  { key: 'Delete', run: removeSelectedTag },
  { key: 'Alt-Enter', run: (view) => pinTagAtCaret(view) || groupPairAtCaret(view) },
  { key: 'Mod-Shift-.', run: toggleRawView },
  { key: 'Mod-Shift->', run: toggleRawView },
]);

/**
 * The symbol widgets, tints, popover and keys. The reveal mode (device setting) and the raw toggle are
 * read when a state is built, so a new document keeps the user's choice.
 */
export function symbolExtensions(initial: { mode(): SymbolReveal; raw(): boolean }): Extension[] {
  return [
    rawMode.init(() => initial.raw()),
    reveal.init(() => initial.mode()),
    ...(nativeTouchSelection() ? [touchRevealSelection] : []),
    hovered,
    hoverPaused,
    tagPinned,
    madeTag,
    groupAsked,
    symbolDecorations,
    glueDecorations,
    paintSelectedSymbols,
    symbolPopover,
    symbolEvents,
    symbolKeys,
    // Bound to the scroller so a line-1 popover flips below the line instead of covering the header.
    // On a phone the page's edge inset stays clear on both sides (PRODUCT "Popover placement").
    tooltips({
      tooltipSpace: (view) => {
        const rect = view.scrollDOM.getBoundingClientRect();
        const inset = parseFloat(getComputedStyle(view.dom).getPropertyValue('--page-x')) || 0;
        if (!inset) return rect;
        const edge =
          inset * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
        return {
          left: Math.max(rect.left, edge),
          right: Math.min(rect.right, window.innerWidth - edge),
          top: rect.top,
          bottom: rect.bottom,
        };
      },
    }),
  ];
}

export function setSymbolReveal(view: EditorView, mode: SymbolReveal) {
  if (view.state.field(reveal) !== mode) view.dispatch({ effects: setReveal.of(mode) });
}
