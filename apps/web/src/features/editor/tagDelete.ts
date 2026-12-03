import {
  EditorSelection,
  EditorState,
  Prec,
  Transaction,
  type Extension,
  type StateCommand,
  type TransactionSpec,
} from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import {
  deleteCharBackward,
  deleteCharForward,
  deleteGroupBackward,
  deleteGroupForward,
  isolateHistory,
} from '@codemirror/commands';
import { numberField } from './numbers/state';
import { converterToken, drawnMarkup, hiddenTags, rawMode } from './symbols';

/**
 * Deleting around markup the editor draws as something else (owner rule 2026-12-03). Deletions act
 * on the visible text: typing or deleting inside tagged text works as plain text; a deletion that
 * takes all of a tag's text takes the whole tag; one that only cuts into the hidden markup leaves the
 * markup wrapping what is left; taking element-tagged text's icon removes the tag and keeps the text
 * plain (the popover's Remove). Text typed or pasted over the deletion goes where it starts, so it
 * stays in the tag when that is inside the tag's text (one line of text with a letter in it).
 * Only user input is filtered: programmatic changes (snippets, suggestions, fixes, merges, other
 * tabs, single undo steps such as number insertion), IME compositions (rewriting one would leave the
 * keyboard's copy of the text behind the editor's), and the raw view are untouched.
 */

interface Span {
  from: number;
  to: number;
  /** Drawn as a symbol (an icon, element-tagged text's icon, a number value); else hidden. */
  widget: boolean;
}

/** Everything drawn in place of markup that touches `from…to`; nothing in the raw view. */
function drawnAt(state: EditorState, from: number, to = from): Span[] {
  if (state.field(rawMode, false) !== false) return [];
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
 * Text that lands inside a tag's text (owner 2026-12-03): line breaks go ("pretend there's no line
 * break"; one space where a break stood between words) and markup in it keeps only its text (tags
 * and links their words, symbols nothing), so a paste or drop never splits or nests a tag. Markup
 * is read per line, as the editor reads it, before the lines are joined.
 */
function textForTag(text: string): string {
  const plain = text
    .split('\n')
    .map((line) =>
      line
        .replace(
          converterToken,
          (token) => /^<\w+ (.*?)(?: \[[^\]]*\])? \/>$/s.exec(token)?.[1] ?? '',
        )
        .replace(/<\w+\/>|\/>/g, ''),
    )
    .join('\n');
  return plain.replace(/[ \t\r]*(?:\n[ \t\r]*)+/g, (match: string, offset: number) =>
    offset === 0 || offset + match.length === plain.length ? '' : ' ',
  );
}

/**
 * How an edit's inserted text is treated: `clean` for a paste or drop (made plain inside a tag's
 * text), `enter` for Enter (no break inside a tag's text), and as typed otherwise.
 */
export type InsertKind = 'clean' | 'enter' | undefined;

/**
 * One edit under the rule, in `state`'s positions. Returns the edits to make instead, where the
 * inserted text goes and its length, or null when the edit stays as it is.
 */
export function visibleDeletion(
  state: EditorState,
  edit: Edit,
  kind?: InsertKind,
): { edits: Edit[]; at: number; length: number } | null {
  // Typing never comes here: only deletions next to drawn markup, Enter, and pastes or drops that
  // hold a line break or markup.
  const shaped = kind === 'enter' || (kind === 'clean' && /[\n<>]/.test(edit.insert));
  if (edit.to <= edit.from ? !shaped : !shaped && !drawnAt(state, edit.from, edit.to).length)
    return null;
  const tags = hiddenTags(state, edit.from, edit.to);
  if (!tags.length && !drawnAt(state, edit.from, edit.to).length) return null;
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
  const inTag = shaped && kind === 'clean' ? textForTag(edit.insert) : edit.insert;
  let deleted: Interval[] = to > from ? [[from, to]] : [];
  let host: (typeof tags)[number] | undefined;
  for (const tag of tags) {
    const holds = tag.openTo <= at && at <= tag.closeFrom;
    if (tag.to <= from || tag.from >= to || (from <= tag.from && to >= tag.to)) continue;
    // Only text with a letter in it counts: a tag around nothing but spaces is not a tag.
    const left =
      state.sliceDoc(tag.openTo, Math.max(tag.openTo, Math.min(from, tag.closeFrom))) +
      state.sliceDoc(Math.min(tag.closeFrom, Math.max(to, tag.openTo)), tag.closeFrom);
    const textLeft = /\S/.test(left);
    const typedInside = /\S/.test(inTag) && holds;
    if (!textLeft && !typedInside) deleted = add(deleted, tag.from, tag.to);
    else if (tag.element && from <= tag.from && to >= tag.openTo)
      deleted = add(deleted, tag.closeFrom, tag.to);
    else {
      deleted = subtract(subtract(deleted, tag.from, tag.openTo), tag.closeFrom, tag.to);
      if (holds) host = tag;
    }
  }
  let insert = edit.insert;
  let place = at;
  if (kind === 'enter') {
    // Enter with the caret or a selection inside a tag's text adds no break (the selection still
    // goes by the rule), even when the deletion leaves the tag nothing but spaces. A caret at the
    // start or end of the text puts the break just outside the tag. A selection of exactly all of
    // the text replaces the tag, as typing over it does.
    const inside =
      tags.find(
        (tag) =>
          tag.openTo <= edit.from &&
          edit.to <= tag.closeFrom &&
          edit.to - edit.from < tag.closeFrom - tag.openTo,
      ) ?? host;
    if (inside) {
      if (at === inside.closeFrom) place = inside.to;
      else if (at === inside.openTo && edit.to === edit.from) place = inside.from;
      else insert = '';
    }
  } else if (host && insert) insert = inTag;
  if (
    place === edit.from &&
    insert === edit.insert &&
    (deleted.length === 0
      ? edit.to === edit.from
      : deleted.length === 1 && deleted[0]![0] === edit.from && deleted[0]![1] === edit.to)
  )
    return null;
  const edits: Edit[] = deleted.map(([a, b]) => ({ from: a, to: b, insert: '' }));
  if (insert) {
    const piece = edits.find((item) => item.from <= place && place <= item.to);
    if (piece) piece.insert = insert;
    else edits.push({ from: place, to: place, insert });
  }
  return { edits, at: place, length: insert.length };
}

/**
 * The user input that deletes or inserts shaped text: keys, cut, typing (Enter is plain `input`),
 * pasting, dropping, a moved drag.
 */
const deletionEvents = ['delete', 'input.type', 'input.paste', 'input.drop', 'move.drop'];

const deletionFilter = EditorState.transactionFilter.of((tr) => {
  if (
    !tr.docChanged ||
    !(
      tr.annotation(Transaction.userEvent) === 'input' ||
      deletionEvents.some((event) => tr.isUserEvent(event))
    ) ||
    tr.isUserEvent('input.type.compose') ||
    tr.annotation(isolateHistory) !== undefined
  )
    return tr;
  const state = tr.startState;
  const userEvent = tr.annotation(Transaction.userEvent);
  // A paste or drop is made plain inside a tag's text; typing is never rewritten.
  const clean = ['input.paste', 'input.drop', 'move.drop'].some((event) => tr.isUserEvent(event));
  const edits: Edit[] = [];
  const places: { at: number; length: number; insertOnly: boolean }[] = [];
  let rewritten = false;
  let selfDrop = false;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    const edit = { from: fromA, to: toA, insert: inserted.toString() };
    // Enter also takes the spaces around the caret; inside a tag's text, where it inserts no
    // break, only the selection goes, so the edit is the selection it replaces.
    const enter = userEvent === 'input' && /^\s*\n\s*$/.test(edit.insert);
    const range = enter
      ? state.selection.ranges.find((item) => item.from <= toA && fromA <= item.to)
      : undefined;
    const next = visibleDeletion(
      state,
      range ? { ...edit, from: Math.max(fromA, range.from), to: Math.min(toA, range.to) } : edit,
      enter ? 'enter' : clean ? 'clean' : undefined,
    );
    if (next) rewritten = true;
    // A drag dropped on its own selection's edge arrives as one replacement (its dragged text,
    // wrapped in its tag, differs from the source): it moves nothing.
    if (toA > fromA && inserted.length && tr.isUserEvent('move.drop')) selfDrop = true;
    edits.push(...(next?.edits ?? [edit]));
    places.push({
      at: next?.at ?? fromA,
      length: next?.length ?? edit.insert.length,
      insertOnly: toA === fromA,
    });
  });
  if (selfDrop)
    return { selection: state.selection, userEvent: tr.annotation(Transaction.userEvent) };
  if (!rewritten) return tr;
  // Nothing visible to delete (Backspace at the start of a tag at the start of the text): the
  // key does nothing, and the caret stays where typing went before.
  if (edits.every((edit) => edit.from === edit.to && !edit.insert))
    return { selection: state.selection, userEvent: tr.annotation(Transaction.userEvent) };
  edits.sort((a, b) => a.from - b.from || a.to - b.to);
  // Two rewritten deletions that meet (several cursors in one tag) keep the editor's own change.
  if (edits.some((edit, i) => i > 0 && edit.from < edits[i - 1]!.to)) return tr;
  const changes = state.changes(edits);
  const cursors = places.map(({ at, length }) => changes.mapPos(at, -1) + length);
  // A moved drag keeps the moved text selected, as the editor does.
  const dropped = tr.isUserEvent('move.drop')
    ? places.find((place) => place.insertOnly && place.length)
    : undefined;
  const start = dropped && changes.mapPos(dropped.at, -1);
  const selection =
    dropped && start !== undefined
      ? EditorSelection.range(start, start + dropped.length)
      : cursors.length === state.selection.ranges.length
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
    const head = outOfMarkup(tr.startState, range.head, range.head - old.head);
    // A caret stays a caret.
    const anchor = range.empty
      ? head
      : outOfMarkup(tr.startState, range.anchor, range.anchor - old.anchor);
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
 * Backspace and Delete next to hidden markup act on the text beyond it: the key's command runs from
 * past the markup (the same spot on screen), as one transaction, so undo puts the caret back where it
 * was. Without this the key would delete the hidden ` />` alone. Keys and commands are CodeMirror's.
 */
function acrossHidden(forward: boolean, command: StateCommand) {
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
    if (pos === range.head) return false;
    let result: Transaction | null = null;
    command({
      state: state.update({ selection: { anchor: pos } }).state,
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
function copiedText(state: EditorState, from: number, to: number): string {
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
  deletionFilter,
  selectionFilter,
  tagClipboard,
];
