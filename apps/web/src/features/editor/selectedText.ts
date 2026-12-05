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
 * A native selection whose endpoints map to exactly the editor's current range. A hidden-markup
 * widget puts the browser's endpoint on the widget's boundary, which maps to the same position as
 * the range's end; CodeMirror would then write its own text-node position back, cancelling the
 * handle's step. Recognising this case lets the guard below leave the browser's own selection be.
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
    // Either handle may be the one being dragged, so the native range may be reversed.
    const matches =
      (anchor === main.from && head === main.to) || (anchor === main.to && head === main.from);
    return matches;
  } catch {
    return false;
  }
}

/**
 * Keeps a native touch selection moving across hidden markup. When the browser's selection still
 * maps to the current range, the guard stops that `selectionchange` from reaching CodeMirror, so
 * CodeMirror cannot snap the handle back to its canonical text-node position at a widget's edge.
 * The next change that maps to a new range is handled normally. Coarse pointers only.
 */
export function guardNativeSelection(view: EditorView): () => void {
  if (!nativeTouchSelection()) return () => {};
  const win = view.dom.ownerDocument.defaultView;
  if (!win) return () => {};
  const onSelectionChange = (event: Event) => {
    const selection = win.getSelection();
    if (selection && nativeSelectionMatches(view, selection)) event.stopPropagation();
  };
  win.addEventListener('selectionchange', onSelectionChange, true);
  return () => win.removeEventListener('selectionchange', onSelectionChange, true);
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
