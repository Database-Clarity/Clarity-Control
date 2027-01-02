import {
  Annotation,
  type ChangeSet,
  EditorSelection,
  EditorState,
  Prec,
  Transaction,
  type Extension,
  type SelectionRange,
  type StateCommand,
} from '@codemirror/state';
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import {
  deleteCharBackward,
  deleteCharForward,
  deleteGroupBackward,
  deleteGroupForward,
  isolateHistory,
} from '@codemirror/commands';
import { markupWords } from '@clarity/core/markup/words';
import { numberField } from './numbers/state';
import { linkEdit } from './linkFields';
import { isLink, type TagRange } from './links';
import { drawnMarkup, findTags, hiddenTags, rawMode } from './symbols';

/**
 * Editing around markup the editor draws as something else (owner rule 2026-12-03). An edit acts on
 * the visible text, and each tag it touches is then kept or dropped whole: a tag left without text
 * goes, taking element-tagged text's icon removes the tag and keeps the text, and any other tag
 * stays around what is left. Text pasted or dropped into a tag's text goes in as plain words.
 * Only user input is filtered: programmatic changes (snippets, suggestions, fixes, merges, other
 * tabs, single undo steps such as number insertion), IME compositions (rewriting one would leave the
 * keyboard's copy of the text behind the editor's), and the raw view are untouched.
 */

interface Interval {
  from: number;
  to: number;
}

interface Span extends Interval {
  /** Drawn as a symbol (an icon, element-tagged text's icon, a number value); else hidden. */
  widget: boolean;
}

/** Everything drawn in place of markup that touches `from…to`; nothing in the raw view. */
export function drawnAt(state: EditorState, from: number, to = from): Span[] {
  if (state.field(rawMode, false) !== false) return [];
  const found = drawnMarkup(state, from, to);
  state.field(numberField, false)?.decorations.between(from, to, (start, end) => {
    found.push({ from: start, to: end, widget: true });
  });
  return found;
}

/** `pos` moved past the hidden markup beside it: the same spot on screen. */
function pastHidden(state: EditorState, pos: number, forward: boolean): number {
  const next = drawnAt(state, pos).find(
    (span) => !span.widget && span.to > span.from && (forward ? span.from : span.to) === pos,
  );
  return next ? pastHidden(state, forward ? next.to : next.from, forward) : pos;
}

interface Edit {
  from: number;
  to: number;
  /** Where the inserted text goes. */
  at: number;
  insert: string;
}

/**
 * Text as it goes into a tag's text: its words, on one line (one space where a line break stood
 * between words), and nothing when it holds only breaks or symbols. Markup is read per line, as
 * the parser reads it, before the lines are joined; a stray `/>` is leftover markup.
 */
function tagText(text: string): string {
  const lines = text.split('\n').map((line) => markupWords(line).replaceAll('/>', ''));
  const words = lines.join('\n');
  const joined = words.replace(/\s*\n\s*/g, (gap: string, at: number) =>
    at === 0 || at + gap.length === words.length ? '' : ' ',
  );
  return joined.trim() || joined === text ? joined : '';
}

/** Whether the parser reads `text` back whole from inside `tag`'s markup. */
function fits(state: EditorState, tag: TagRange, text: string): boolean {
  const open = state.sliceDoc(tag.from, tag.openTo);
  const close = state.sliceDoc(tag.closeFrom, tag.to);
  if (markupWords(open + text + close) !== markupWords(text)) return false;
  // A link or title stays only while its text is still all its text and its address unchanged.
  const [link] = isLink(tag) ? findTags(open + text + close) : [];
  return (
    !isLink(tag) ||
    (link?.from === 0 &&
      link.openTo === open.length &&
      link.closeFrom === open.length + text.length)
  );
}

const holds = (tag: TagRange, pos: number) => tag.openTo <= pos && pos <= tag.closeFrom;

/** An edit's edge out of drawn markup: a tag's to the tag's outer edge, a symbol taken whole. */
function outOfDrawn(state: EditorState, pos: number, side: 'from' | 'to'): number {
  const span = drawnAt(state, pos).find((item) => item.from < pos && pos < item.to);
  if (!span) return pos;
  const tag = hiddenTags(state, pos).find((item) => item.from < pos && pos < item.to);
  return tag ? (pos < tag.openTo ? tag.from : tag.to) : span[side];
}

/** What the author's edit means beside tags: where it starts and ends, and the text it brings. */
function visibleEdit(state: EditorState, edit: Edit, kind: 'enter' | 'paste' | 'other'): Edit {
  // Enter also takes the spaces around the caret; in a tag's text only the selection goes.
  const range =
    kind === 'enter' &&
    state.selection.ranges.find((item) => item.from <= edit.to && edit.from <= item.to);
  const at = outOfDrawn(state, range ? range.from : edit.from, 'from');
  const home = hiddenTags(state, at).find((tag) => holds(tag, at));
  const to = Math.max(at, outOfDrawn(state, range && home ? range.to : edit.to, 'to'));
  if (!home || kind === 'other') return { ...edit, from: range && !home ? edit.from : at, to, at };
  if (kind === 'paste') return { from: at, to, at, insert: tagText(edit.insert) };
  // Enter at the edges of a tag's text breaks outside the tag, over all of it replaces the tag,
  // and elsewhere in it adds no break.
  if (at === home.closeFrom) return { from: at, to, at: home.to, insert: edit.insert };
  if (at === home.openTo && to === at) return { from: at, to, at: home.from, insert: edit.insert };
  const all = at === home.openTo && to >= home.closeFrom;
  return { from: at, to, at, insert: all ? edit.insert : '' };
}

/** A tag's text after `edits` (sorted). */
function textAfter(state: EditorState, tag: TagRange, edits: readonly Edit[]): string {
  const inside = (pos: number) => Math.min(Math.max(pos, tag.openTo), tag.closeFrom);
  let text = '';
  let pos = tag.openTo;
  for (const edit of edits) {
    text += state.sliceDoc(pos, Math.max(pos, inside(edit.from)));
    if (holds(tag, edit.at)) text += edit.insert;
    pos = Math.max(pos, inside(edit.to));
  }
  return text + state.sliceDoc(pos, tag.closeFrom);
}

/**
 * `edits` as one change that keeps or drops each touched tag whole. All of it is decided on the
 * document before the edit, so a move's source and target in one tag are one new text.
 */
function tagChanges(state: EditorState, edits: readonly Edit[]): ChangeSet {
  const tags = new Map(
    edits
      .flatMap((edit) => hiddenTags(state, edit.from, edit.to))
      .filter((tag) => edits.some((edit) => edit.from < tag.to && edit.to > tag.from))
      .map((tag) => [tag.from, tag]),
  );
  const kept: Interval[] = [];
  const gone: Interval[] = [];
  for (const tag of tags.values()) {
    const markup: Interval[] = [
      { from: tag.from, to: tag.openTo },
      { from: tag.closeFrom, to: tag.to },
    ];
    const text = textAfter(state, tag, edits);
    const icon =
      tag.element && edits.some((edit) => edit.from <= tag.from && tag.openTo <= edit.to);
    if (!text.trim()) gone.push(tag);
    // Words the format cannot hold in this tag (`[PvE]` in element-tagged text) stay as plain text
    // and the tag goes (root 2026-12-16): no text is lost and no broken tag is left.
    else if (icon || !fits(state, tag, text)) gone.push(...markup);
    else kept.push(...markup);
  }
  kept.sort((a, b) => a.from - b.from);
  for (const { from, to } of edits) {
    let pos = from;
    for (const markup of kept) {
      if (markup.to <= pos || markup.from >= to) continue;
      if (markup.from > pos) gone.push({ from: pos, to: markup.from });
      pos = markup.to;
    }
    if (pos < to) gone.push({ from: pos, to });
  }
  return state.changes([
    ...gone.map(({ from, to }) => ({ from, to })),
    ...edits.map(({ at, insert }) => ({ from: at, insert })),
  ]);
}

/** Replaces text as typing over it does (find and replace); `edits` are sorted and apart. */
export function replaceDrawn(
  state: EditorState,
  edits: readonly { from: number; to: number; insert: string }[],
): ChangeSet {
  return tagChanges(
    state,
    edits.map((edit) => visibleEdit(state, { ...edit, at: edit.from }, 'other')),
  );
}

/**
 * The user input that deletes or inserts shaped text: keys, cut, typing (Enter is plain `input`),
 * pasting, dropping, a moved drag.
 */
const editEvents = ['delete', 'input.type', 'input.paste', 'input.drop', 'move.drop'];

/** A keyboard app's deletion that kept hidden markup inside the range it was asked to delete. */
const keptMarkup = Annotation.define<boolean>();

const editFilter = EditorState.transactionFilter.of((tr) => {
  const userEvent = tr.annotation(Transaction.userEvent);
  if (
    !tr.docChanged ||
    !(userEvent === 'input' || editEvents.some((event) => tr.isUserEvent(event))) ||
    tr.isUserEvent('input.type.compose') ||
    tr.isUserEvent(linkEdit) ||
    tr.annotation(isolateHistory) !== undefined
  )
    return tr;
  const state = tr.startState;
  const move = tr.isUserEvent('move.drop');
  const drop = move || tr.isUserEvent('input.drop');
  const paste = drop || tr.isUserEvent('input.paste');
  const before: Edit[] = [];
  tr.changes.iterChanges((from, to, _from, _to, text) =>
    before.push({ from, to, at: from, insert: text.toString() }),
  );
  const isEnter = (edit: Edit) => userEvent === 'input' && /^\s*\n\s*$/.test(edit.insert);
  // Typing at a caret is never rewritten.
  if (!paste && before.every((edit) => edit.from === edit.to && !isEnter(edit))) return tr;
  const edits = before.map((edit) =>
    visibleEdit(state, edit, paste ? 'paste' : isEnter(edit) ? 'enter' : 'other'),
  );
  const nothing = { selection: state.selection, userEvent };
  if (move) {
    // Dropped on its own edge (the editor makes that one replacement), or where only hidden markup
    // lies between, or with no words to bring into a tag: nothing moves.
    const source = before.find((edit) => edit.to > edit.from);
    const target = before.find((edit) => edit.insert);
    if (
      source &&
      (!target ||
        (pastHidden(state, source.from, false) <= target.at &&
          target.at <= pastHidden(state, source.to, true)) ||
        edits.every((edit) => !edit.insert))
    )
      return nothing;
  }
  const changes = tagChanges(state, edits);
  if (JSON.stringify(changes) === JSON.stringify(tr.changes)) return tr;
  // Keys (`delete`) are left out: holding Backspace must not start the keyboard anew each time.
  const kept =
    tr.isUserEvent('input.type') &&
    before.some(
      ({ from, to, insert }) => !insert && changes.mapPos(from, -1) < changes.mapPos(to, 1),
    );
  const annotations = kept ? keptMarkup.of(true) : undefined;
  // Nothing visible to delete (Backspace at the start of a tag at the start of the text): the
  // key does nothing, and the caret stays where typing went before.
  if (changes.empty) return { ...nothing, annotations };
  const placed = edits.map(({ at, insert }) => {
    const start = changes.mapPos(at, -1);
    return EditorSelection.range(drop ? start : start + insert.length, start + insert.length);
  });
  // A drop keeps the dropped text selected, as the editor does.
  const dropped = drop ? placed.filter((range) => !range.empty) : [];
  return {
    changes,
    selection: dropped.length
      ? dropped[0]
      : placed.length === state.selection.ranges.length
        ? EditorSelection.create(placed, state.selection.mainIndex)
        : EditorSelection.cursor(placed.at(-1)!.head),
    effects: tr.effects,
    scrollIntoView: tr.scrollIntoView,
    userEvent,
    annotations,
  };
});

/**
 * Gboard counts markup that such a deletion kept as deleted, and its own Undo button would repair
 * the text by that wrong count and damage it. Losing the focus for a moment makes the keyboard start
 * anew, without that button and without closing; the editor's Undo brings the text back. It waits
 * until CodeMirror has handled the keyboard's event.
 */
const restartKeyboard = EditorView.updateListener.of(({ view, transactions }) => {
  const content = view.contentDOM as HTMLElement & { editContext?: unknown };
  if (!content.editContext || !transactions.some((tr) => tr.annotation(keptMarkup))) return;
  queueMicrotask(() => {
    if (!view.hasFocus) return;
    content.blur();
    content.focus({ preventScroll: true });
  });
});

/**
 * A slide on the delete key that selected one character, such as the hidden `>` of a tag. Gboard
 * selects it, goes back to its end, and deletes it, which CodeMirror takes for Backspace, and that
 * deletes the visible letter before the tag. It is deleted as every longer slide instead. A real
 * Backspace comes with a `beforeinput` event, which a slide does not have.
 */
const shortSlide = ViewPlugin.fromClass(
  class {
    range: SelectionRange | null = null;
    update({ docChanged, selectionSet, startState, state }: ViewUpdate) {
      if (!docChanged && !selectionSet) return;
      const { main } = startState.selection;
      const back =
        !docChanged && state.selection.main.empty && state.selection.main.head === main.to;
      this.range = back && main.to - main.from === 1 ? main : null;
    }
  },
  {
    eventHandlers: {
      beforeinput() {
        this.range = null;
      },
      keydown(event, view) {
        const { range } = this;
        const { editContext } = view.contentDOM as { editContext?: unknown };
        if (!range || event.key !== 'Backspace' || !editContext) return false;
        view.dispatch({ changes: { from: range.from, to: range.to }, userEvent: 'input.type' });
        return true;
      },
    },
  },
);

/**
 * A caret the keyboard app sets (Android hands it the raw text, so a swipe on the space bar steps
 * through `<solar` and `/>`) never rests inside drawn markup: it moves on in the direction it was
 * moving, so the next step starts past the markup instead of inside it.
 *
 * A range stays as the keyboard app set it. Gboard counts the words of a slide on the delete key
 * itself: told of any other range, it stops following the finger and deletes nothing at the end. An
 * edge inside markup shows at the markup, and the deletion is shaped by `editFilter`.
 */
function outOfMarkup(state: EditorState, pos: number, direction: number) {
  for (const span of drawnAt(state, pos))
    if (span.from < pos && pos < span.to)
      return direction < 0
        ? span.from
        : direction > 0
          ? span.to
          : pos - span.from < span.to - pos
            ? span.from
            : span.to;
  return pos;
}

const selectionFilter = EditorState.transactionFilter.of((tr) => {
  if (tr.docChanged || !tr.selection || tr.annotation(Transaction.userEvent) !== 'select')
    return tr;
  const before = tr.startState.selection;
  let moved = false;
  const ranges = tr.selection.ranges.map((range, i) => {
    if (!range.empty) return range;
    const old = before.ranges[i] ?? before.main;
    const head = outOfMarkup(tr.startState, range.head, range.head - old.head);
    if (head === range.head) return range;
    moved = true;
    return EditorSelection.cursor(head);
  });
  if (!moved) return tr;
  return {
    selection: EditorSelection.create(ranges, tr.selection.mainIndex),
    effects: tr.effects,
    scrollIntoView: tr.scrollIntoView,
    userEvent: 'select',
  };
});

/**
 * Backspace and Delete next to hidden markup act on the text beyond it: the key's command runs from
 * past the markup (the same spot on screen), as one transaction, so undo puts the caret back where it
 * was. Without this the key would delete the hidden ` />` alone. Keys and commands are CodeMirror's.
 */
function acrossHidden(forward: boolean, command: StateCommand) {
  return (view: EditorView) => {
    const { state } = view;
    if (state.readOnly) return false;
    let moved = false;
    const ranges = state.selection.ranges.map((range) => {
      if (!range.empty) return range;
      const pos = pastHidden(state, range.head, forward);
      if (pos === range.head) return range;
      moved = true;
      return EditorSelection.cursor(pos);
    });
    if (!moved) return false;
    let result: Transaction | null = null;
    command({
      state: state.update({ selection: EditorSelection.create(ranges, state.selection.mainIndex) })
        .state,
      dispatch: (tr) => (result = tr),
    });
    const done = result as Transaction | null;
    if (!done) return false;
    view.dispatch({
      changes: done.changes,
      selection: done.selection,
      scrollIntoView: true,
      userEvent: done.annotation(Transaction.userEvent),
    });
    return true;
  };
}

/**
 * `from…to` as copied: the part of a tag's text in the range keeps its tag around it, and none of
 * the tag's markup comes along without its text.
 */
function copiedText(state: EditorState, start: number, end: number): string {
  const from = outOfDrawn(state, start, 'from');
  const to = Math.max(from, outOfDrawn(state, end, 'to'));
  let out = '';
  let pos = from;
  for (const tag of hiddenTags(state, from, to)) {
    if (tag.to <= from || tag.from >= to || (from <= tag.from && to >= tag.to)) continue;
    out += state.sliceDoc(pos, Math.max(pos, tag.from));
    const part = state.sliceDoc(
      Math.max(from, tag.openTo),
      Math.max(from, Math.min(to, tag.closeFrom)),
    );
    out += /\S/.test(part)
      ? state.sliceDoc(tag.from, tag.openTo) + part + state.sliceDoc(tag.closeFrom, tag.to)
      : part;
    pos = Math.min(tag.to, to);
  }
  return out + state.sliceDoc(pos, to);
}

/**
 * Copy, cut, and drag of part of tagged text carry that part in its tag (owner 2026-12-03), so a
 * paste or drop keeps the icon and colour and never brings a stray `/>` along.
 */
const tagClipboard = EditorView.clipboardOutputFilter.of((text, state) => {
  const ranges = state.selection.ranges.filter((range) => !range.empty);
  for (const list of [ranges, [state.selection.main]]) {
    if (list.map((range) => state.sliceDoc(range.from, range.to)).join(state.lineBreak) === text)
      return list.map((range) => copiedText(state, range.from, range.to)).join(state.lineBreak);
  }
  return text;
});

export const tagDeletion: Extension = [
  Prec.highest(
    keymap.of([
      {
        key: 'Backspace',
        run: acrossHidden(false, deleteCharBackward as unknown as StateCommand),
        shift: acrossHidden(false, deleteCharBackward as unknown as StateCommand),
      },
      { key: 'Delete', run: acrossHidden(true, deleteCharForward as unknown as StateCommand) },
      {
        key: 'Mod-Backspace',
        mac: 'Alt-Backspace',
        run: acrossHidden(false, deleteGroupBackward as unknown as StateCommand),
      },
      {
        key: 'Mod-Delete',
        mac: 'Alt-Delete',
        run: acrossHidden(true, deleteGroupForward as unknown as StateCommand),
      },
    ]),
  ),
  editFilter,
  restartKeyboard,
  Prec.highest(shortSlide),
  selectionFilter,
  tagClipboard,
];
