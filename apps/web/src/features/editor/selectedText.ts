import { type EditorSelection } from '@codemirror/state';
import { Decoration, type DecorationSet, ViewPlugin, type ViewUpdate } from '@codemirror/view';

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
