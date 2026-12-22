import { type EditorSelection } from '@codemirror/state';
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
 * The native selection already represents the editor's current anchor and head. Check the
 * direction too, so a change made by a keyboard command still reaches the browser.
 */
export function nativeSelectionMatches(view: EditorView, selection: Selection): boolean {
  const main = view.state.selection.main;
  if (main.empty || selection.rangeCount === 0 || selection.isCollapsed) return false;
  const { anchorNode, focusNode } = selection;
  if (
    !anchorNode ||
    !focusNode ||
    !view.contentDOM.contains(anchorNode) ||
    !view.contentDOM.contains(focusNode)
  )
    return false;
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
    if (!this.forceSelection && !view.state.selection.main.empty && !view.compositionStarted) {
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
