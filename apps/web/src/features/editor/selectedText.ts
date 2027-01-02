import { type EditorSelection, type Transaction } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';

/**
 * Touch screens keep the browser's own selection: `drawSelection` hides the native highlight and
 * caret (their theme sets both transparent), and its drawn selection can lag behind the native
 * handles on Android, which makes copying text on a phone painful. A coarse pointer therefore
 * selects like a plain text field; a mouse keeps the drawn selection. The native selection paints
 * over the enhanced arm's backing, so the `cm-selected-text` mark is only needed with drawSelection.
 */
export function nativeTouchSelection(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
  );
}

/**
 * Whether a transaction is typing that suggestions follow. An on-screen keyboard composes every
 * word it types, so on a touch screen a composition counts, except where it only takes letters
 * away (Backspace). On a computer a composition spells another script, and nothing is offered.
 */
export function isTyping(transaction: Transaction): boolean {
  if (!transaction.docChanged || !transaction.isUserEvent('input.type')) return false;
  if (!transaction.isUserEvent('input.type.compose')) return true;
  if (!nativeTouchSelection()) return false;
  let typed = false;
  transaction.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
    if (inserted.length) typed = true;
  });
  return typed;
}

/**
 * Ends the word an on-screen keyboard is composing, before its text is replaced. Chrome on Android
 * types through an EditContext, which keeps the word's old place while it is composed (also when
 * the caret was only put on it): the next key would write over the start of what took its place.
 * Detaching it ends the composition; the focus, and with it the keyboard, stays.
 */
export function endComposition(view: EditorView): void {
  if (!view.compositionStarted) return;
  const content = view.contentDOM as HTMLElement & { editContext?: unknown };
  const context = content.editContext;
  if (!context) return;
  content.editContext = null;
  content.editContext = context;
}

type KeyboardContext = EventTarget & { selectionStart: number };
type TextUpdate = Event & {
  updateRangeStart: number;
  updateRangeEnd: number;
  text: string;
};

const keyboardContext = (view: EditorView) =>
  (view.contentDOM as { editContext?: KeyboardContext | null }).editContext;

/**
 * A slide on Gboard's delete key can start its deletion inside a tag's hidden ending, which the
 * editor keeps (tagDelete.ts). Gboard still counts that ending as deleted, and its own Undo button
 * would repair the text by that wrong count and damage it. Losing the focus for a moment makes it
 * start anew, without that button and without closing; the editor's Undo brings the text back.
 */
export function followKeptMarkup(view: EditorView): () => void {
  const context = keyboardContext(view);
  if (!context) return () => {};
  // Added after CodeMirror's own listener, so the editor's answer is already in the context.
  const check = (event: Event) => {
    const { updateRangeStart, updateRangeEnd, text } = event as TextUpdate;
    if (text || updateRangeEnd <= updateRangeStart || context.selectionStart <= updateRangeStart)
      return;
    view.contentDOM.blur();
    view.contentDOM.focus({ preventScroll: true });
  };
  context.addEventListener('textupdate', check);
  return () => context.removeEventListener('textupdate', check);
}

/**
 * The native selection already represents the editor's current anchor and head. Check the
 * direction too, so a change made by a keyboard command still reaches the browser.
 */
export function nativeSelectionMatches(view: EditorView, selection: Selection): boolean {
  const main = view.state.selection.main;
  if (selection.rangeCount === 0 || main.empty !== selection.isCollapsed) return false;
  const { anchorNode, focusNode } = selection;
  if (
    !anchorNode ||
    !focusNode ||
    !view.contentDOM.contains(anchorNode) ||
    !view.contentDOM.contains(focusNode)
  )
    return false;
  // Inside a symbol Android closes the keyboard; CodeMirror moves the caret out and reopens it.
  const element = focusNode instanceof Element ? focusNode : focusNode.parentElement;
  if (main.empty && element?.closest('[contenteditable="false"]')) return false;
  try {
    const anchor = view.posAtDOM(anchorNode, selection.anchorOffset);
    const head = view.posAtDOM(focusNode, selection.focusOffset);
    return anchor === main.anchor && head === main.head;
  } catch {
    return false;
  }
}

// CodeMirror's public dispatch API always calls the DOM selection writer, including after
// reading a native range. Keep this integration on the single view instance that needs it.
type SelectionWriter = {
  updateSelection(mustRead?: boolean, fromPointer?: boolean): void;
  forceSelection: boolean;
  impreciseAnchor: unknown;
  impreciseHead: unknown;
};

/** Leave both native handle endpoints in place when CodeMirror has read the same range. */
export function preserveNativeSelection(view: EditorView): () => void {
  if (!nativeTouchSelection()) return () => {};
  const writer = (view as EditorView & { docView?: SelectionWriter }).docView;
  if (!writer?.updateSelection) return () => {};
  const updateSelection = writer.updateSelection;
  writer.updateSelection = function (mustRead, fromPointer) {
    // Widget buffers can give the same document offset two DOM positions. Replacing the
    // browser's endpoint with CodeMirror's preferred one interrupts a slow handle drag.
    // CodeMirror can still force a repair when a redraw invalidates the displayed selection.
    // A caret is left alone only where the keyboard types through an EditContext (Android Chrome):
    // elsewhere typed text goes in at the browser's caret, on the side of a symbol it stands on.
    const caret = view.state.selection.main.empty;
    const handle = !caret || !!keyboardContext(view);
    if (!this.forceSelection && handle && !view.compositionStarted) {
      const selection = view.dom.ownerDocument.getSelection();
      if (selection && nativeSelectionMatches(view, selection)) {
        // These only carry information about a previous programmatic selection write.
        this.impreciseAnchor = this.impreciseHead = null;
        return;
      }
    }
    updateSelection.call(this, mustRead, fromPointer);
  };
  return () => {
    writer.updateSelection = updateSelection;
  };
}

const selected = Decoration.mark({ class: 'cm-selected-text' });

function marks(selection: EditorSelection): DecorationSet {
  const ranges = selection.ranges.filter((range) => !range.empty);
  return ranges.length
    ? Decoration.set(ranges.map((range) => selected.range(range.from, range.to)))
    : Decoration.none;
}

/**
 * Marks the selected text (`cm-selected-text`). drawSelection paints the selection under the text,
 * so a text backing (the light theme's enhanced arm) would hide it; the mark lets that backing give
 * way to the selection colour. An empty selection (every keystroke while typing) adds nothing.
 */
export const selectedText = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: { state: { selection: EditorSelection } }) {
      this.decorations = marks(view.state.selection);
    }
    update(update: ViewUpdate) {
      if (!update.selectionSet && !update.docChanged) return;
      if (update.state.selection.ranges.every((range) => range.empty)) {
        if (this.decorations.size) this.decorations = Decoration.none;
        return;
      }
      this.decorations = marks(update.state.selection);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
