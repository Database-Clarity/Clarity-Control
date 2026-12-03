import {
  EditorSelection,
  EditorState,
  Prec,
  Transaction,
  type Extension,
  type TransactionSpec,
} from '@codemirror/state';
import { keymap, type EditorView } from '@codemirror/view';
import { numberField } from './numbers/state';
import { drawnMarkup, hiddenTags } from './symbols';

/**
 * Deleting around markup the editor draws as something else (owner rule 2026-12-03). Deletions act
 * on the visible text: typing or deleting inside tagged text works as plain text; a deletion that
 * takes all of a tag's text takes the whole tag; one that only cuts into the hidden markup leaves the
 * markup wrapping what is left; taking element-tagged text's icon removes the tag and keeps the text
 * plain (the popover's Remove). Text typed or pasted over the deletion goes where it starts, so it
 * stays in the tag when that is inside the tag's text. Only user input is filtered: programmatic
 * changes (snippets, suggestions, fixes, merges, other tabs) and the raw view are untouched.
 */

interface Span {
  from: number;
  to: number;
  /** Drawn as a symbol (an icon, element-tagged text's icon, a number value); else hidden. */
  widget: boolean;
}

/** Everything drawn in place of markup that touches `from…to`. */
function drawnAt(state: EditorState, from: number, to = from): Span[] {
  const found = drawnMarkup(state, from, to);
  state.field(numberField, false)?.decorations.between(from, to, (start, end) => {
    found.push({ from: start, to: end, widget: true });
  });
  return found;
}

type Interval = [number, number];

function add(list: Interval[], from: number, to: number): Interval[] {
  const merged: Interval[] = [];
  for (const [a, b] of [...list, [from, to] as Interval].sort((x, y) => x[0] - y[0])) {
    const last = merged.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

function subtract(list: Interval[], from: number, to: number): Interval[] {
  return list.flatMap(([a, b]): Interval[] =>
    b <= from || a >= to
      ? [[a, b]]
      : (
          [
            [a, from],
            [to, b],
          ] as Interval[]
        ).filter(([x, y]) => y > x),
  );
}

export interface Edit {
  from: number;
  to: number;
  insert: string;
}

/**
 * One deletion (with what replaces it) under the rule, in `state`'s positions. Returns the edits to
 * make instead and where the inserted text goes, or null when the deletion stays as it is.
 */
export function visibleDeletion(
  state: EditorState,
  edit: Edit,
): { edits: Edit[]; at: number } | null {
  if (edit.to <= edit.from || !drawnAt(state, edit.from, edit.to).length) return null;
  const tags = hiddenTags(state, edit.from, edit.to);
  let { from, to } = edit;
  // An edge inside an icon or a drawn number takes all of it.
  for (const span of drawnAt(state, from, to)) {
    if (!span.widget || tags.some((tag) => tag.from === span.from)) continue;
    if (span.from < from && from < span.to) from = span.from;
    if (span.from < to && to < span.to) to = span.to;
  }
  // An edge inside a tag's markup snaps to the tag's outer edge.
  for (const tag of tags) {
    if (tag.from < from && from < tag.openTo) from = tag.from;
    else if (tag.closeFrom < from && from < tag.to) from = tag.to;
    if (tag.from < to && to < tag.openTo) to = tag.from;
    else if (tag.closeFrom < to && to < tag.to) to = tag.to;
  }
  to = Math.max(from, to);
  const at = from;
  let deleted: Interval[] = to > from ? [[from, to]] : [];
  for (const tag of tags) {
    if (tag.to <= from || tag.from >= to || (from <= tag.from && to >= tag.to)) continue;
    const textLeft = from > tag.openTo || to < tag.closeFrom;
    const typedInside = edit.insert !== '' && tag.openTo <= at && at <= tag.closeFrom;
    if (!textLeft && !typedInside) deleted = add(deleted, tag.from, tag.to);
    else if (tag.element && from <= tag.from && to >= tag.openTo)
      deleted = add(deleted, tag.closeFrom, tag.to);
    else deleted = subtract(subtract(deleted, tag.from, tag.openTo), tag.closeFrom, tag.to);
  }
  if (
    at === edit.from &&
    deleted.length === 1 &&
    deleted[0]![0] === edit.from &&
    deleted[0]![1] === edit.to
  )
    return null;
  const edits: Edit[] = deleted.map(([a, b]) => ({ from: a, to: b, insert: '' }));
  if (edit.insert) {
    const host = edits.find((piece) => piece.from === at);
    if (host) host.insert = edit.insert;
    else edits.push({ from: at, to: at, insert: edit.insert });
  }
  return { edits, at };
}

/** The user input that deletes: keys, cut, typing or pasting over a selection, a moved drag. */
const deletionEvents = ['delete', 'input.type', 'input.paste', 'move.drop'];

const deletionFilter = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !deletionEvents.some((event) => tr.isUserEvent(event))) return tr;
  const state = tr.startState;
  const edits: Edit[] = [];
  const places: { at: number; length: number }[] = [];
  let rewritten = false;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    const edit = { from: fromA, to: toA, insert: inserted.toString() };
    const next = visibleDeletion(state, edit);
    if (next) rewritten = true;
    edits.push(...(next?.edits ?? [edit]));
    places.push({ at: next?.at ?? fromA, length: edit.insert.length });
  });
  if (!rewritten) return tr;
  edits.sort((a, b) => a.from - b.from || a.to - b.to);
  // Two rewritten deletions that meet (several cursors in one tag) keep the editor's own change.
  if (edits.some((edit, i) => i > 0 && edit.from < edits[i - 1]!.to)) return tr;
  const changes = state.changes(edits);
  const cursors = places.map(({ at, length }) => changes.mapPos(at, -1) + length);
  const selection =
    cursors.length === state.selection.ranges.length
      ? EditorSelection.create(
          cursors.map((pos) => EditorSelection.cursor(pos)),
          state.selection.mainIndex,
        )
      : EditorSelection.cursor(cursors.at(-1)!);
  const spec: TransactionSpec = {
    changes,
    selection,
    effects: tr.effects,
    scrollIntoView: tr.scrollIntoView,
    annotations: [
      Transaction.userEvent.of(tr.annotation(Transaction.userEvent)!),
      ...(tr.annotation(Transaction.addToHistory) === false
        ? [Transaction.addToHistory.of(false)]
        : []),
    ],
  };
  return spec;
});

/**
 * A selection the keyboard app sets (Android hands it the raw text, so a swipe from Backspace or the
 * space bar steps through `<solar` and `/>`) never rests inside drawn markup: an edge there moves on
 * in the direction it was moving, so the next step starts past the markup instead of inside it.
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
    const old = before.ranges[i] ?? before.main;
    const anchor = outOfMarkup(tr.startState, range.anchor, range.anchor - old.anchor);
    const head = outOfMarkup(tr.startState, range.head, range.head - old.head);
    if (anchor === range.anchor && head === range.head) return range;
    moved = true;
    return EditorSelection.range(anchor, head);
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
 * Backspace and Delete next to hidden markup act on the text beyond it: the caret first moves past
 * the markup (it sits at the same spot on screen), then the key runs as usual. Without this the key
 * would delete the hidden ` />` alone.
 */
function acrossHidden(forward: boolean) {
  return (view: EditorView) => {
    const { state } = view;
    const range = state.selection.main;
    if (state.readOnly || state.selection.ranges.length > 1 || !range.empty) return false;
    let pos = range.head;
    for (let moved = true; moved;) {
      moved = false;
      for (const span of drawnAt(state, pos)) {
        if (span.widget || span.to === span.from || (forward ? span.from : span.to) !== pos)
          continue;
        pos = forward ? span.to : span.from;
        moved = true;
        break;
      }
    }
    if (pos !== range.head) view.dispatch({ selection: { anchor: pos } });
    return false;
  };
}

const backward = acrossHidden(false);
const forward = acrossHidden(true);

export const tagDeletion: Extension = [
  Prec.highest(
    keymap.of([
      ...['Backspace', 'Shift-Backspace', 'Mod-Backspace', 'Alt-Backspace'].map((key) => ({
        key,
        run: backward,
      })),
      ...['Delete', 'Mod-Delete', 'Alt-Delete'].map((key) => ({ key, run: forward })),
    ]),
  ),
  deletionFilter,
  selectionFilter,
];
