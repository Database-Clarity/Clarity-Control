import {
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type SelectionRange,
  type Text,
  type Transaction,
} from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { findLinks, isLink, placeholderAddress, type LinkRange } from './links';
import { editsInPopovers, hiddenTags, removeTag } from './symbols';

/**
 * The fields of a link or title (owner 2026-12-22): its text is all the editor shows, and a click,
 * a tap, or Alt+Enter on it opens a popover with the two parts of its markup (LinkPopover.tsx).
 * This is the editor's side: which link is open, and each field's edit as an ordinary change of
 * the text. The raw view keeps the code and opens nothing.
 */
export type LinkFieldName = 'text' | 'target';
type Blank = Partial<Record<LinkFieldName, boolean>>;

export interface OpenLink {
  link: LinkRange;
  /** The field that takes the focus; null leaves it in the text. */
  focus: LinkFieldName | null;
  /** The fields an insertion left to fill in: shown empty over the placeholder in the text. */
  blank: Blank;
  /** The whole text before the insertion that opened these fields: one undo brings it back. */
  before?: Text;
  /** A new number each time it is asked for, so asking again moves the focus again. */
  request: number;
}

/** The user event of a field's edit. It joins the undo history like typing. */
export const linkEdit = 'input.type.link';

const open = StateEffect.define<{ pos: number } & Pick<OpenLink, 'focus' | 'blank' | 'before'>>();
const close = StateEffect.define<null>();

/** The link or title drawn as its text alone that touches the position. */
export function hiddenLinkAt(state: EditorState, pos: number): LinkRange | null {
  return (
    hiddenTags(state, pos)
      .filter(isLink)
      .find((tag) => tag.from <= pos && pos <= tag.to) ?? null
  );
}

type Placeholders = Record<LinkFieldName, ReadonlySet<string>>;
const setPlaceholders = StateEffect.define<string[]>();

/**
 * What insertions left in links to be written over, for as long as this text is open. By their
 * words, not their place: undo, redo, and a removed link bring the same words back.
 */
const placeholders = StateField.define<Placeholders>({
  create: () => ({ text: new Set(), target: new Set() }),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setPlaceholders) && effect.value.length)
        value = { ...value, target: new Set([...value.target, ...effect.value]) };
      // A new link opened to be filled in: its words are a placeholder too (in any language).
      if (effect.is(open) && effect.value.blank.text) {
        const link = hiddenLinkAt(tr.state, effect.value.pos);
        const words = link && tr.state.sliceDoc(link.openTo, link.closeFrom);
        if (words) value = { ...value, text: new Set([...value.text, words]) };
      }
    }
    return value;
  },
});

/**
 * Remembers which addresses and titles an insertion left to fill in, so they open empty however
 * they are reached. `state` has the insertion in it, `stops` are its fields, and `kept` is the
 * selection that went in: that one is the author's own, as is an address with a field in only a
 * part of it. The words of a snippet's link are not a placeholder: they are what the snippet is for.
 */
export function rememberPlaceholders(
  state: EditorState,
  stops: readonly { from: number; to: number }[],
  kept: string,
) {
  const links = stops.length ? findLinks(state.doc.toString()) : [];
  return setPlaceholders.of(
    links
      .filter(({ target }) =>
        stops.some((stop) => stop.from <= target.from && target.to <= stop.to),
      )
      .map(({ target }) => state.sliceDoc(target.from, target.to))
      .filter((text) => !kept.includes(text)),
  );
}

/** Which fields of a link still hold their placeholder. */
export function unfilled(state: EditorState, link: LinkRange): Blank {
  const left = state.field(placeholders);
  const text = state.sliceDoc(link.openTo, link.closeFrom);
  const target = state.sliceDoc(link.target.from, link.target.to);
  const usual = link.name === 'title' ? 'Name' : placeholderAddress;
  return {
    text: text === 'Text' || left.text.has(text),
    target: target === usual || left.target.has(target),
  };
}

let requests = 0;

const linkFields = StateField.define<OpenLink | null>({
  create: () => null,
  update(value, tr) {
    let next = value && stillOpen(value, tr);
    for (const effect of tr.effects) {
      if (effect.is(close)) next = null;
      else if (effect.is(open)) {
        const { pos, focus, blank, before } = effect.value;
        const link = editsInPopovers(tr.state) ? hiddenLinkAt(tr.state, pos) : null;
        const left = link && unfilled(tr.state, link);
        next = link && {
          link,
          focus,
          blank: { text: blank.text || left?.text, target: blank.target || left?.target },
          before,
          request: ++requests,
        };
      }
    }
    return next;
  },
});

/** It stays open through its own edits and undo, and closes on any other edit and when left. */
function stillOpen(value: OpenLink, tr: Transaction): OpenLink | null {
  if (!editsInPopovers(tr.state)) return null;
  const { main } = tr.state.selection;
  if (tr.docChanged) {
    if (![linkEdit, 'undo', 'redo'].some((event) => tr.isUserEvent(event))) return null;
    const at = tr.changes.mapPos(value.link.from, -1);
    const link = hiddenTags(tr.state, at)
      .filter(isLink)
      .find((tag) => tag.from === at);
    return link ? { ...value, link } : null;
  }
  if (!tr.selection) return value;
  const left = main.from < value.link.from || main.to > value.link.to;
  return left || (!main.empty && tr.isUserEvent('select')) ? null : value;
}

export const openLinkOf = (state: EditorState) => state.field(linkFields, false) ?? null;

/** Opens the fields of the link at a position, in the transaction that also moves there. */
export const openLinkEffect = (
  pos: number,
  blank: Blank = {},
  focus: LinkFieldName | null = blank.text ? 'text' : blank.target ? 'target' : null,
  before?: Text,
) => open.of({ pos, blank, focus, before });

/** Closes the fields, in the transaction that also moves away. */
export const closeLinkEffect = close.of(null);

export function closeLink(view: EditorView): void {
  if (openLinkOf(view.state)) view.dispatch({ effects: closeLinkEffect });
}

/** Closes the fields with the caret after the link, where writing goes on. */
export function leaveLink(view: EditorView): void {
  const link = openLinkOf(view.state)?.link;
  if (!link) return;
  view.dispatch({ selection: { anchor: link.to }, effects: close.of(null), scrollIntoView: true });
  view.focus();
}

/** Removes the open link's markup and keeps its text. */
export function removeLink(view: EditorView): void {
  const link = openLinkOf(view.state)?.link;
  if (!link || view.state.readOnly) return;
  removeTag(view, link, [close.of(null)]);
  view.focus();
}

/**
 * Writes one field into the text. False, with nothing written, when the parser would not read the
 * link back whole (`[` in its text, for one).
 */
export function writeLinkField(view: EditorView, field: LinkFieldName, value: string): boolean {
  const { state } = view;
  const link = openLinkOf(state)?.link;
  if (!link || state.readOnly) return false;
  const { from, to } = field === 'text' ? { from: link.openTo, to: link.closeFrom } : link.target;
  if (state.sliceDoc(from, to) === value) return true;
  const start = state.sliceDoc(link.from, from) + value;
  const markup = start + state.sliceDoc(to, link.to);
  const [read] = findLinks(markup);
  const end = read && (field === 'text' ? read.closeFrom : read.target.to);
  if (read?.from !== 0 || read.to !== markup.length || end !== start.length) return false;
  // A selection in the replaced text (a new link's placeholder) cannot be kept: the caret ends it.
  const { main } = state.selection;
  view.dispatch({
    changes: { from, to, insert: value },
    ...(main.from <= to && main.to >= from && { selection: { anchor: from + value.length } }),
    userEvent: linkEdit,
  });
  return true;
}

/** Alt+Enter: the fields of the link at the caret, with the first one focused. */
export function openLinkAtCaret(view: EditorView): boolean {
  const { from, to } = view.state.selection.main;
  const link = editsInPopovers(view.state) ? hiddenLinkAt(view.state, from) : null;
  if (!link || to > link.to) return false;
  view.dispatch({
    effects: open.of({ pos: link.from, focus: 'text', blank: {} }),
    scrollIntoView: true,
  });
  return true;
}

/** The selection a press started on. */
const pressed = new WeakMap<EditorView, SelectionRange>();

const linkEvents = EditorView.domEventHandlers({
  mousedown(_event, view) {
    pressed.set(view, view.state.selection.main);
    return false;
  },
  // A press on text that is selected (a new link's is, once its fields are closed) brings no
  // click of use: the text is drawn again before it, or on a touch screen it is still selected.
  mouseup(event, view) {
    const { main } = view.state.selection;
    if (!main.empty && event.detail === 1 && pressed.get(view)?.eq(main)) openPressed(event, view);
    return false;
  },
  // The click after the press: the caret is already where it was pressed, and a drag or a
  // double-click that selected text is a selection.
  click(event, view) {
    if (view.state.selection.main.empty) openPressed(event, view);
    return false;
  },
});

/** Opens the fields of the link whose text a plain click or tap is on. */
function openPressed(event: MouseEvent, view: EditorView): void {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
    return;
  const text = event.target instanceof Element ? event.target.closest('.cm-ref') : null;
  if (!text) return;
  const pos = view.posAtDOM(text);
  if (openLinkOf(view.state)?.link.openTo !== hiddenLinkAt(view.state, pos)?.openTo)
    view.dispatch({ effects: openLinkEffect(pos) });
}

/** The open link, its keys, and its clicks. `onChange` hears every change of what is open. */
export function linkFieldsExtension(onChange: (value: OpenLink | null) => void): Extension {
  return [
    placeholders,
    linkFields,
    linkEvents,
    Prec.high(
      keymap.of([
        { key: 'Alt-Enter', run: openLinkAtCaret },
        // From the text into the open fields.
        { key: 'Tab', run: (view) => openLinkOf(view.state) !== null && openLinkAtCaret(view) },
        {
          key: 'Escape',
          run(view) {
            if (!openLinkOf(view.state)) return false;
            closeLink(view);
            return true;
          },
        },
      ]),
    ),
    EditorView.updateListener.of((update) => {
      const now = openLinkOf(update.state);
      if (now !== openLinkOf(update.startState)) onChange(now);
    }),
  ];
}
