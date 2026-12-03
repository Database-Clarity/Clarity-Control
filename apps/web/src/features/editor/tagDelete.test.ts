// @vitest-environment jsdom
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, runScopeHandlers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, undo } from '@codemirror/commands';
import { afterEach, describe, expect, it } from 'vitest';
import { symbolExtensions, toggleRaw } from './symbols';
import { tagDeletion } from './tagDelete';
import type { SymbolReveal } from '../../stores/settings';

// x <solar Scorch /> and <yellow ab /> y
//   2      9     15 18    23       31 33 36
const doc = 'x <solar Scorch /> and <yellow ab /> y';
const solar = { from: 2, openTo: 9, closeFrom: 15, to: 18 };
const yellow = { from: 23, openTo: 31, closeFrom: 33, to: 36 };

const views: EditorView[] = [];
afterEach(() => views.splice(0).forEach((view) => view.destroy()));

function editor(text = doc, mode: SymbolReveal = 'popover') {
  const view = new EditorView({
    state: EditorState.create({
      doc: text,
      extensions: [
        history(),
        symbolExtensions({ mode: () => mode, raw: () => false }),
        tagDeletion,
        keymap.of([...historyKeymap, ...defaultKeymap]),
      ],
    }),
  });
  document.body.append(view.dom);
  views.push(view);
  return view;
}
const key = (view: EditorView, init: KeyboardEventInit) =>
  runScopeHandlers(
    view,
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    'editor',
  );
const caret = (view: EditorView, pos: number) => view.dispatch({ selection: { anchor: pos } });
/** A user edit of `from…to`, as the editor dispatches it for that input. */
const input = (view: EditorView, from: number, to: number, insert = '', userEvent = 'delete') =>
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    userEvent,
  });
const text = (view: EditorView) => view.state.doc.toString();

describe('Backspace and Delete next to hidden markup', () => {
  it('Backspace after a tag deletes its last letter, not the hidden " />"', () => {
    const view = editor();
    caret(view, solar.to);
    key(view, { key: 'Backspace' });
    expect(text(view)).toBe('x <solar Scorc /> and <yellow ab /> y');
    expect(view.state.selection.main.head).toBe(solar.closeFrom - 1);
  });

  it('Backspace at the start of a colour tag deletes the letter before the tag', () => {
    const view = editor();
    caret(view, yellow.openTo);
    key(view, { key: 'Backspace' });
    expect(text(view)).toBe('x <solar Scorch /> and<yellow ab /> y');
  });

  it('Delete at the end of a colour tag deletes the letter after it; at its start, its first letter', () => {
    const view = editor();
    caret(view, yellow.closeFrom);
    key(view, { key: 'Delete' });
    expect(text(view)).toBe('x <solar Scorch /> and <yellow ab />y');
    caret(view, yellow.from);
    key(view, { key: 'Delete' });
    expect(text(view)).toBe('x <solar Scorch /> and <yellow b />y');
  });

  it('Backspace on the last letter takes the whole tag; one undo brings it back', () => {
    const view = editor('a <yellow b /> c');
    caret(view, 11);
    key(view, { key: 'Backspace' });
    expect(text(view)).toBe('a  c');
    expect(view.state.selection.main.head).toBe(2);
    undo(view);
    expect(text(view)).toBe('a <yellow b /> c');
  });

  it('Ctrl+Backspace after a tag deletes its word and so the whole tag', () => {
    const view = editor();
    caret(view, solar.to);
    key(view, { key: 'Backspace', ctrlKey: true });
    expect(text(view)).toBe('x  and <yellow ab /> y');
  });

  it("Backspace right after element-tagged text's icon removes the tag and keeps the text", () => {
    const view = editor();
    caret(view, solar.openTo);
    key(view, { key: 'Backspace' });
    expect(text(view)).toBe('x Scorch and <yellow ab /> y');
    undo(view);
    expect(text(view)).toBe(doc);
  });

  it('Delete before the icon does the same', () => {
    const view = editor();
    caret(view, solar.from);
    key(view, { key: 'Delete' });
    expect(text(view)).toBe('x Scorch and <yellow ab /> y');
  });
});

describe('deleting a selection', () => {
  it.each(['delete.selection', 'delete.cut', 'input.type', 'input.type.compose'])(
    'all of a tag’s text takes the whole tag (%s)',
    (event) => {
      const view = editor();
      input(view, yellow.openTo, yellow.closeFrom, '', event);
      expect(text(view)).toBe('x <solar Scorch /> and  y');
      undo(view);
      expect(text(view)).toBe(doc);
    },
  );

  it('a selection across the end of a tag keeps the tag around what is left', () => {
    const view = editor();
    // "rch and": the hidden " />" in between stays.
    input(view, solar.closeFrom - 3, solar.to + 4);
    expect(text(view)).toBe('x <solar Sco /> <yellow ab /> y');
    expect(view.state.selection.main.head).toBe(solar.closeFrom - 3);
    undo(view);
    expect(text(view)).toBe(doc);
  });

  it('a selection across the start of a colour tag keeps its hidden opening', () => {
    const view = editor();
    input(view, yellow.from - 1, yellow.openTo + 1);
    expect(text(view)).toBe('x <solar Scorch /> and<yellow b /> y');
  });

  it('a selection that takes the icon and part of the text removes the tag, keeps the rest plain', () => {
    const view = editor();
    input(view, solar.from - 1, solar.openTo + 3);
    expect(text(view)).toBe('xrch and <yellow ab /> y');
  });

  it('a selection over whole tags and the text between takes them all', () => {
    const view = editor();
    input(view, solar.from, yellow.to);
    expect(text(view)).toBe('x  y');
  });

  it('a selection over the last tag text into the next tag keeps neither as a fragment', () => {
    const view = editor();
    // From "Scorch" (all of it) through " and " into "a" of "ab".
    input(view, solar.openTo, yellow.openTo + 1);
    expect(text(view)).toBe('x <yellow b /> y');
  });

  it('an edge inside hidden markup (the keyboard app sees raw text) snaps to the tag’s edge', () => {
    const view = editor();
    // From inside " />" to after " and": only " and" goes.
    input(view, solar.closeFrom + 1, solar.to + 4);
    expect(text(view)).toBe('x <solar Scorch /> <yellow ab /> y');
    // From inside "<yellow " to after "a": the tag keeps "b".
    input(view, 22, 28);
    expect(text(view)).toBe('x <solar Scorch /> <yellow b /> y');
    // Ending inside "<solar": the tag is untouched.
    input(view, 0, 5);
    expect(text(view)).toBe('<solar Scorch /> <yellow b /> y');
  });

  it('an edge inside an icon takes the whole icon', () => {
    const view = editor('a <arc/> b');
    input(view, 0, 5);
    expect(text(view)).toBe(' b');
  });
});

describe('typing and pasting', () => {
  it('typing over all of a tag’s text keeps the new text in the tag', () => {
    const view = editor();
    input(view, yellow.openTo, yellow.closeFrom, 'Q', 'input.type');
    expect(text(view)).toBe('x <solar Scorch /> and <yellow Q /> y');
    expect(view.state.selection.main.head).toBe(yellow.openTo + 1);
  });

  it('typing over a selection that starts before a tag removes the tag; the new text is plain', () => {
    const view = editor();
    input(view, yellow.from - 1, yellow.closeFrom, 'Q', 'input.type');
    expect(text(view)).toBe('x <solar Scorch /> andQ y');
    expect(view.state.selection.main.head).toBe(yellow.from);
  });

  it('pasting over a selection across a tag’s end puts the text inside the tag', () => {
    const view = editor();
    input(view, solar.closeFrom - 3, solar.to + 4, 'P', 'input.paste');
    expect(text(view)).toBe('x <solar ScoP /> <yellow ab /> y');
    expect(view.state.selection.main.head).toBe(solar.closeFrom - 2);
  });

  it.each([
    [yellow.openTo, 'x <solar Scorch /> and <yellow Qab /> y'],
    [yellow.closeFrom, 'x <solar Scorch /> and <yellow abQ /> y'],
    [yellow.from, 'x <solar Scorch /> and Q<yellow ab /> y'],
    [yellow.to, 'x <solar Scorch /> and <yellow ab />Q y'],
  ])('typing at %i (the tag’s edges) is unchanged', (at, expected) => {
    const view = editor();
    input(view, at, at, 'Q', 'input.type');
    expect(text(view)).toBe(expected);
  });

  it('typing between adjacent tags is unchanged', () => {
    const view = editor('<yellow a /><pve b />');
    input(view, 12, 12, 'Q', 'input.type');
    expect(text(view)).toBe('<yellow a />Q<pve b />');
    input(view, 12, 13, '', 'input.type');
    expect(text(view)).toBe('<yellow a /><pve b />');
  });

  it('editing inside a tag’s text is plain', () => {
    const view = editor();
    input(view, solar.openTo + 1, solar.openTo + 3, 'X', 'input.type');
    expect(text(view)).toBe('x <solar SXrch /> and <yellow ab /> y');
    input(view, solar.openTo, solar.openTo + 1);
    expect(text(view)).toBe('x <solar Xrch /> and <yellow ab /> y');
  });
});

describe('left alone', () => {
  it('programmatic changes (snippets, fixes, merges, other tabs) are not filtered', () => {
    for (const userEvent of [undefined, 'input.complete', 'input.fix', 'input.conflict']) {
      const view = editor();
      view.dispatch({ changes: { from: solar.closeFrom, to: solar.to }, userEvent });
      expect(text(view)).toBe('x <solar Scorch and <yellow ab /> y');
    }
  });

  it('the raw view edits the markup as plain text', () => {
    const view = editor();
    view.dispatch({ effects: toggleRaw.of(true) });
    caret(view, solar.to);
    key(view, { key: 'Backspace' });
    expect(text(view)).toBe('x <solar Scorch / and <yellow ab /> y');
    input(view, yellow.openTo - 1, yellow.closeFrom - 1);
    expect(text(view)).toBe('x <solar Scorch / and <yellow  /> y');
  });

  it('caret reveal: a tag shown as markup at the caret edits as plain text', () => {
    const view = editor(doc, 'caret');
    caret(view, solar.to);
    key(view, { key: 'Backspace' });
    expect(text(view)).toBe('x <solar Scorch / and <yellow ab /> y');
  });
});

describe('a keyboard app setting the selection (Android swipe from Backspace)', () => {
  const select = (view: EditorView, anchor: number, head: number) =>
    view.dispatch({ selection: { anchor, head }, userEvent: 'select' });

  it('a head that steps into hidden markup moves on past it, both ways', () => {
    const view = editor();
    const end = doc.length;
    select(view, end, solar.to);
    select(view, end, solar.to - 2); // the keyboard's word "/>"
    expect(view.state.selection.main.head).toBe(solar.closeFrom);
    select(view, end, solar.openTo);
    select(view, end, solar.from + 1); // the word "<solar": inside the icon
    expect(view.state.selection.main.head).toBe(solar.from);
    // Dragging back to the right.
    select(view, end, solar.from + 6);
    expect(view.state.selection.main.head).toBe(solar.openTo);
    select(view, end, solar.closeFrom + 1);
    expect(view.state.selection.main.head).toBe(solar.to);
  });

  it('a caret moved by the keyboard app does the same; other selections are left alone', () => {
    const view = editor();
    view.dispatch({ selection: { anchor: yellow.to }, userEvent: 'select' });
    view.dispatch({ selection: { anchor: yellow.to - 1 }, userEvent: 'select' });
    expect(view.state.selection.main.head).toBe(yellow.closeFrom);
    view.dispatch({ selection: { anchor: yellow.from + 2 }, userEvent: 'select.search' });
    expect(view.state.selection.main.head).toBe(yellow.from + 2);
  });

  it('deleting the swiped selection follows the rule', () => {
    const view = editor();
    const end = doc.length;
    select(view, end, solar.to);
    select(view, end, solar.to - 2);
    select(view, end, solar.closeFrom - 6 + 3); // "rch"
    view.dispatch(view.state.replaceSelection(''), { userEvent: 'input.type' });
    expect(text(view)).toBe('x <solar Sco />');
  });
});
