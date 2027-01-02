// @vitest-environment jsdom
import { EditorSelection, EditorState, Transaction } from '@codemirror/state';
import { EditorView, keymap, runScopeHandlers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, isolateHistory, undo } from '@codemirror/commands';
import { afterEach, describe, expect, it } from 'vitest';
import { drawnMarkup, findTags, symbolExtensions, toggleRaw } from './symbols';
import { tagDeletion } from './tagDelete';

// x <solar Scorch /> and <yellow ab /> y
//   2      9     15 18    23       31 33 36
const doc = 'x <solar Scorch /> and <yellow ab /> y';
const solar = { from: 2, openTo: 9, closeFrom: 15, to: 18 };
const yellow = { from: 23, openTo: 31, closeFrom: 33, to: 36 };

const views: EditorView[] = [];
afterEach(() => views.splice(0).forEach((view) => view.destroy()));

function editor(text = doc) {
  const view = new EditorView({
    state: EditorState.create({
      doc: text,
      extensions: [
        EditorState.allowMultipleSelections.of(true),
        history(),
        symbolExtensions({ raw: () => false }),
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

  it('Backspace and Delete work across hidden markup with multiple cursors', () => {
    const view = editor();
    view.dispatch({
      selection: EditorSelection.create([
        EditorSelection.cursor(solar.to),
        EditorSelection.cursor(yellow.to),
      ]),
    });
    key(view, { key: 'Backspace' });
    expect(text(view)).toBe('x <solar Scorc /> and <yellow a /> y');
    undo(view);
    expect(text(view)).toBe(doc);
    expect(view.state.selection.ranges.map((r) => [r.from, r.to])).toEqual([
      [solar.to, solar.to],
      [yellow.to, yellow.to],
    ]);
    view.dispatch({
      selection: EditorSelection.create([
        EditorSelection.cursor(solar.closeFrom),
        EditorSelection.cursor(yellow.closeFrom),
      ]),
    });
    key(view, { key: 'Delete' });
    expect(text(view)).toBe('x <solar Scorch />and <yellow ab />y');
    undo(view);
    expect(text(view)).toBe(doc);
  });
});

describe('deleting a selection', () => {
  it.each(['delete.selection', 'delete.cut', 'input.type'])(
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
});

describe('a keyboard app setting the selection (Android swipe from Backspace)', () => {
  const select = (view: EditorView, anchor: number, head: number) =>
    view.dispatch({ selection: { anchor, head }, userEvent: 'select' });

  it('a range stays as the keyboard set it, also inside markup: corrected, Gboard stops', () => {
    const view = editor();
    const end = doc.length;
    for (const head of [solar.to - 2, solar.from + 1, solar.from + 6, solar.closeFrom + 1]) {
      select(view, end, head);
      expect(view.state.selection.main).toMatchObject({ anchor: end, head });
    }
  });

  it('a slide through a note’s hidden code does not show it; a selection inside it does', () => {
    const note = 'a <title Radiant [t1] /> b';
    const view = editor(note);
    const shown = () => view.contentDOM.textContent;
    for (const end of [note.length, note.indexOf(' b')])
      for (const head of [note.indexOf('> b'), note.indexOf('t1')]) {
        select(view, end, head);
        expect(shown()).toBe('a Radiant b');
      }
    view.dispatch({ selection: { anchor: note.indexOf('t1'), head: note.indexOf(']') } });
    expect(shown()).toBe(note);
  });

  it.each([
    ['its closing', solar.to - 2, 'x <solar Scorch />'],
    ['its icon', solar.from + 3, 'x '],
  ])('a deletion that starts inside %s takes what was selected on screen', (_, from, left) => {
    const view = editor();
    const end = doc.length;
    // On release Gboard puts the caret at the end, then deletes its own range.
    select(view, end, from);
    select(view, end, end);
    input(view, from, end, '', 'input.type');
    expect(text(view)).toBe(left);
    undo(view);
    expect(text(view)).toBe(doc);
  });

  it.each([
    ['a tag’s ending was kept', doc, '/> and', 1],
    ['a tag of two words keeps one', 'a <void Void Breach /> b', 'Breach', 1],
    ['a tag’s opening was kept', 'x <yellow foo bar /> y', '<yellow foo ', 1, 'bar'],
    ['only a tag’s ending was asked for', 'x <solar Scorch />', '/>', 1],
    ['the whole tag went', doc, 'Scorch', 0],
    ['a whole symbol went', 'a <arc/> b', '/>', 0],
    ['only plain text went', 'one two three', 'two', 0],
  ])(
    'the keyboard starts anew when markup was kept: %s',
    async (_, source, start, times, end?: string) => {
      const view = editor(source);
      Object.assign(view.contentDOM, { editContext: {} });
      view.focus();
      let blurs = 0;
      view.contentDOM.addEventListener('blur', () => blurs++);
      const to = end ? source.indexOf(end) : source.length;
      input(view, source.indexOf(start), to, '', 'input.type');
      await Promise.resolve();
      expect(blurs).toBe(times);
      expect(view.hasFocus).toBe(true);
    },
  );

  it('a held Backspace that finds only markup does not start the keyboard anew', async () => {
    const view = editor('<yellow Damage /> up');
    Object.assign(view.contentDOM, { editContext: {} });
    view.focus();
    let blurs = 0;
    view.contentDOM.addEventListener('blur', () => blurs++);
    caret(view, 8);
    key(view, { key: 'Backspace' });
    await Promise.resolve();
    expect(text(view)).toBe('<yellow Damage /> up');
    expect(blurs).toBe(0);
  });

  it.each([
    ['a tag', 'a <solar Scorch />', 'a <solar Scorch />', 'a <solar Scorc />'],
    ['a symbol', 'a <arc/>', 'a ', 'a '],
    ['plain text', 'a b.', 'a b', 'a b'],
  ])(
    'a slide of one character behind %s deletes what it selected; Backspace is as ever',
    (_, source, slid, tapped) => {
      // Gboard selects, goes back to the end, and deletes, which reaches the editor as Backspace.
      for (const [tap, left] of [
        [false, slid],
        [true, tapped],
      ] as const) {
        const view = editor(source);
        Object.assign(view.contentDOM, { editContext: {} });
        select(view, source.length, source.length - 1);
        select(view, source.length, source.length);
        if (tap) view.contentDOM.dispatchEvent(new InputEvent('beforeinput', { bubbles: true }));
        const event = { key: 'Backspace', keyCode: 8, bubbles: true, cancelable: true };
        view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', event));
        expect(text(view)).toBe(left);
        undo(view);
        expect(text(view)).toBe(source);
      }
    },
  );

  it('copies a symbol whole when the selection starts inside it', () => {
    const { state } = editor('a <arc/> b');
    const copy = state.update({ selection: { anchor: 10, head: 6 } }).state;
    const [filter] = copy.facet(EditorView.clipboardOutputFilter);
    expect(filter('/> b', copy)).toBe('<arc/> b');
  });

  it('a caret moves on past hidden markup; other selections are left alone', () => {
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

describe('review round 1', () => {
  it('Enter over all of a tag’s text removes the tag; the break is plain', () => {
    const view = editor();
    input(view, solar.openTo, solar.closeFrom, '\n', 'input');
    expect(text(view)).toBe('x \n and <yellow ab /> y');
    expect(view.state.selection.main.head).toBe(solar.from + 1);
  });

  it('a pasted line break over all of a tag’s text: the text stays in the tag, on one line', () => {
    const view = editor();
    input(view, solar.openTo, solar.closeFrom, 'Ignition\nand Scorch', 'input.paste');
    expect(text(view)).toBe('x <solar Ignition and Scorch /> and <yellow ab /> y');
    expect(view.state.selection.main.head).toBe(solar.openTo + 'Ignition and Scorch'.length);
  });

  it('Ctrl+Delete of the only word leaves no tag around spaces', () => {
    const view = editor('a <yellow Scorch  /> b');
    caret(view, 10);
    key(view, { key: 'Delete', ctrlKey: true });
    expect(text(view)).toBe('a  b');
  });

  it('an unbound key (Alt+Backspace on Windows) leaves the caret where it was', () => {
    const view = editor();
    caret(view, solar.to);
    key(view, { key: 'Backspace', altKey: true });
    expect(view.state.selection.main.head).toBe(solar.to);
    input(view, solar.to, solar.to, '!', 'input.type');
    expect(text(view)).toBe('x <solar Scorch />! and <yellow ab /> y');
  });

  it('undo after Backspace past hidden markup puts the caret back outside the tag', () => {
    const view = editor();
    caret(view, solar.to);
    key(view, { key: 'Backspace' });
    undo(view);
    expect(text(view)).toBe(doc);
    expect(view.state.selection.main.head).toBe(solar.to);
  });

  it('a caret the keyboard app puts inside an opening stays a caret', () => {
    const view = editor();
    caret(view, solar.openTo);
    view.dispatch({ selection: { anchor: solar.from + 3 }, userEvent: 'select' });
    expect(view.state.selection.main).toMatchObject({ anchor: solar.from, head: solar.from });
  });

  it('IME compositions and single-step programmatic edits are left as the editor makes them', () => {
    const view = editor();
    input(view, solar.closeFrom - 3, solar.to + 4, '燃焼', 'input.type.compose');
    expect(text(view)).toBe('x <solar Sco燃焼 <yellow ab /> y');
    const other = editor();
    other.dispatch({
      changes: { from: yellow.openTo, to: yellow.closeFrom },
      annotations: [isolateHistory.of('full'), Transaction.userEvent.of('input.paste')],
    });
    expect(text(other)).toBe('x <solar Scorch /> and <yellow  /> y');
  });

  it('a drag-move keeps the moved text selected and the source tag around what is left', () => {
    const view = editor();
    const moved = '<solar rch /> and';
    view.dispatch({
      changes: [
        { from: 0, insert: moved },
        { from: solar.closeFrom - 3, to: solar.to + 4 },
      ],
      userEvent: 'move.drop',
    });
    expect(text(view)).toBe(`${moved}x <solar Sco /> <yellow ab /> y`);
    expect(view.state.selection.main).toMatchObject({ from: 0, to: moved.length });
  });
});

describe('review round 2', () => {
  it('Backspace with nothing visible before a tag changes nothing, and typing stays in the tag', () => {
    const view = editor('<yellow Damage /> increased.');
    caret(view, 8);
    key(view, { key: 'Backspace' });
    expect(text(view)).toBe('<yellow Damage /> increased.');
    expect(view.state.selection.main.head).toBe(8);
    input(view, 8, 8, '!', 'input.type');
    expect(text(view)).toBe('<yellow !Damage /> increased.');
  });

  it('a drag dropped on its own selection’s edge changes nothing', () => {
    const view = editor();
    const from = solar.closeFrom - 3;
    const to = solar.to + 4;
    view.dispatch({ selection: { anchor: from, head: to } });
    // The editor combines "delete the source, insert it at its end" into one replacement.
    view.dispatch({
      changes: { from, to, insert: '<solar rch /> and' },
      userEvent: 'move.drop',
    });
    expect(text(view)).toBe(doc);
    expect(view.state.selection.main).toMatchObject({ from, to });
  });

  it('so does one of text wholly inside a tag (either edge gives the same replacement)', () => {
    const view = editor();
    const from = solar.openTo + 1;
    const to = solar.openTo + 4; // "cor"
    view.dispatch({ selection: { anchor: from, head: to } });
    const dragged = view.state
      .facet(EditorView.clipboardOutputFilter)
      .reduce((value, filter) => filter(value, view.state), view.state.sliceDoc(from, to));
    expect(dragged).toBe('<solar cor />');
    view.dispatch({ changes: { from, to, insert: dragged }, userEvent: 'move.drop' });
    expect(text(view)).toBe(doc);
    expect(view.state.selection.main).toMatchObject({ from, to });
  });
});

describe('copy, cut, and drag of part of tagged text', () => {
  const copied = (view: EditorView, from: number, to: number) => {
    view.dispatch({ selection: { anchor: from, head: to } });
    const raw = view.state.sliceDoc(from, to);
    return view.state
      .facet(EditorView.clipboardOutputFilter)
      .reduce((value, filter) => filter(value, view.state), raw);
  };

  it('keeps the copied part in its tag; whole tags and plain text are unchanged', () => {
    const view = editor();
    expect(copied(view, solar.closeFrom - 3, solar.to + 4)).toBe('<solar rch /> and');
    expect(copied(view, yellow.from - 4, yellow.openTo + 1)).toBe('and <yellow a />');
    expect(copied(view, solar.openTo + 1, solar.openTo + 3)).toBe('<solar co />');
    expect(copied(view, solar.from, yellow.to)).toBe('<solar Scorch /> and <yellow ab />');
    expect(copied(view, solar.to, yellow.from)).toBe(' and ');
  });

  it('a copy that holds none of a tag’s text brings none of its markup', () => {
    const view = editor();
    expect(copied(view, solar.closeFrom, solar.to + 4)).toBe(' and');
  });
});

describe('line breaks, pastes, and drops landing inside tagged text', () => {
  // Deals <solar damage on increased hits />.
  //       6      13                      37 40
  const line = 'Deals <solar damage on increased hits />.';
  const dragged = (view: EditorView, from: number, to: number) => {
    view.dispatch({ selection: { anchor: from, head: to } });
    return view.state
      .facet(EditorView.clipboardOutputFilter)
      .reduce((value, filter) => filter(value, view.state), view.state.sliceDoc(from, to));
  };

  it('a drag within one tag’s text moves the plain text; no tag inside the tag', () => {
    const view = editor(line);
    const payload = dragged(view, 13, 20);
    expect(payload).toBe('<solar damage  />');
    view.dispatch({
      changes: [
        { from: 13, to: 20 },
        { from: 33, insert: payload },
      ],
      userEvent: 'move.drop',
    });
    expect(text(view)).toBe('Deals <solar on increased damage hits />.');
    expect(view.state.selection.main).toMatchObject({ from: 26, to: 33 });
    undo(view);
    expect(text(view)).toBe(line);
  });

  it('a drag from one tag into another tag’s text inserts the plain text', () => {
    const view = editor();
    const payload = dragged(view, solar.closeFrom - 3, solar.to + 4);
    expect(payload).toBe('<solar rch /> and');
    view.dispatch({
      changes: [
        { from: solar.closeFrom - 3, to: solar.to + 4 },
        { from: yellow.openTo + 1, insert: payload },
      ],
      userEvent: 'move.drop',
    });
    expect(text(view)).toBe('x <solar Sco /> <yellow arch andb /> y');
  });

  it('a drop outside tags keeps the dragged part in its tag', () => {
    const view = editor();
    view.dispatch({
      changes: [{ from: doc.length, insert: '<solar rch /> and' }],
      userEvent: 'input.drop',
    });
    expect(text(view)).toBe(`${doc}<solar rch /> and`);
  });

  it('pasting a partial copy inside another tag’s text inserts it plain', () => {
    const view = editor();
    input(view, yellow.openTo + 1, yellow.openTo + 1, '<solar rch /> and', 'input.paste');
    expect(text(view)).toBe('x <solar Scorch /> and <yellow arch andb /> y');
    expect(view.state.selection.main.head).toBe(yellow.openTo + 1 + 'rch and'.length);
  });

  it('a paste with line breaks inside a tag’s text joins its lines with one space', () => {
    const view = editor();
    input(view, solar.closeFrom, solar.closeFrom, ' long\nburn\n', 'input.paste');
    expect(text(view)).toBe('x <solar Scorch long burn /> and <yellow ab /> y');
    const other = editor();
    input(other, solar.openTo + 3, solar.openTo + 3, '\n\n', 'input.paste');
    expect(text(other)).toBe(doc);
  });

  it('a paste with line breaks outside tags is unchanged', () => {
    const view = editor();
    input(view, solar.to + 4, solar.to + 4, ' one\ntwo', 'input.paste');
    expect(text(view)).toBe('x <solar Scorch /> and one\ntwo <yellow ab /> y');
  });

  it('Enter inside a tag’s text does nothing; at its edges the break goes outside the tag', () => {
    const view = editor();
    caret(view, solar.openTo + 3);
    key(view, { key: 'Enter' });
    expect(text(view)).toBe(doc);
    expect(view.state.selection.main.head).toBe(solar.openTo + 3);
    caret(view, solar.closeFrom);
    key(view, { key: 'Enter' });
    expect(text(view)).toBe('x <solar Scorch />\n and <yellow ab /> y');
    expect(view.state.selection.main.head).toBe(solar.to + 1);
    const start = editor();
    caret(start, solar.openTo);
    key(start, { key: 'Enter' });
    expect(text(start)).toBe('x \n<solar Scorch /> and <yellow ab /> y');
    expect(start.state.selection.main.head).toBe(solar.from + 1);
  });

  it('Enter over a selection inside a tag’s text deletes it and inserts no break', () => {
    const view = editor();
    view.dispatch({ selection: { anchor: solar.openTo + 1, head: solar.openTo + 3 } });
    key(view, { key: 'Enter' });
    expect(text(view)).toBe('x <solar Srch /> and <yellow ab /> y');
    expect(view.state.selection.main.head).toBe(solar.openTo + 1);
    const across = editor();
    across.dispatch({ selection: { anchor: solar.openTo + 2, head: solar.to + 4 } });
    key(across, { key: 'Enter' });
    expect(text(across)).toBe('x <solar Sc /> <yellow ab /> y');
    const before = editor();
    caret(before, solar.to + 4);
    key(before, { key: 'Enter' });
    expect(text(before)).toBe('x <solar Scorch /> and\n<yellow ab /> y');
    caret(before, solar.openTo);
    input(before, solar.openTo, solar.openTo, 'Scorch ', 'input.type');
    caret(before, solar.openTo + 6);
    key(before, { key: 'Enter' });
    expect(text(before)).toBe('x <solar Scorch Scorch /> and\n<yellow ab /> y');
  });
});

describe('review round 5', () => {
  it('symbols and links pasted or dropped inside a tag’s text keep only their words', () => {
    const view = editor();
    input(view, solar.openTo + 3, solar.openTo + 3, '<arc/> Jolt', 'input.paste');
    expect(text(view)).toBe('x <solar Sco Joltrch /> and <yellow ab /> y');
    const link = editor();
    input(
      link,
      solar.openTo + 3,
      solar.openTo + 3,
      '<link Ignition [https://example.com] />',
      'input.paste',
    );
    expect(text(link)).toBe('x <solar ScoIgnitionrch /> and <yellow ab /> y');
    const drop = editor();
    drop.dispatch({
      changes: { from: solar.openTo + 3, insert: '<arc/> Jolt <title Overload [G_overload] />' },
      userEvent: 'input.drop',
    });
    expect(text(drop)).toBe('x <solar Sco Jolt Overloadrch /> and <yellow ab /> y');
  });

  it('markup is read line by line before the lines are joined', () => {
    const view = editor();
    input(
      view,
      yellow.openTo + 1,
      yellow.openTo + 1,
      'bonus if <50%\n<yellow Scorch />',
      'input.paste',
    );
    expect(text(view)).toBe('x <solar Scorch /> and <yellow abonus if <50% Scorchb /> y');
    const other = editor();
    input(other, solar.openTo + 3, solar.openTo + 3, '\n<yellow long />\nburn\n', 'input.paste');
    expect(text(other)).toBe('x <solar Scolong burnrch /> and <yellow ab /> y');
  });

  it('a paste of only line breaks at either edge of a tag’s text adds nothing', () => {
    for (const at of [solar.openTo, solar.closeFrom]) {
      const view = editor();
      input(view, at, at, '\n\n', 'input.paste');
      expect(text(view)).toBe(doc);
    }
  });

  it('Enter over a selection inside a space-padded tag’s text adds no break', () => {
    // x <solar  Scorch  /> y: the text " Scorch " runs from 9 to 17.
    const view = editor('x <solar  Scorch  /> y');
    view.dispatch({ selection: { anchor: 10, head: 16 } });
    key(view, { key: 'Enter' });
    expect(text(view)).toBe('x  y');
  });

  it('typed text is never rewritten, even when the browser sends it in one piece', () => {
    const view = editor();
    input(view, solar.openTo + 3, solar.openTo + 3, '<yellow Jolt />', 'input.type');
    expect(text(view)).toBe('x <solar Sco<yellow Jolt />rch /> and <yellow ab /> y');
    const lines = editor();
    input(lines, solar.openTo + 3, solar.openTo + 3, 'a\nb', 'input.type');
    expect(text(lines)).toBe('x <solar Scoa\nbrch /> and <yellow ab /> y');
  });
});

/** What the editor puts on the clipboard (or a drag) for `from…to`, which it selects. */
const copy = (view: EditorView, from: number, to: number) => {
  view.dispatch({ selection: { anchor: from, head: to } });
  return view.state
    .facet(EditorView.clipboardOutputFilter)
    .reduce((value, filter) => filter(value, view.state), view.state.sliceDoc(from, to));
};
/** A drag-move of `from…to` to `at`, dispatched as the editor does. */
const dragTo = (view: EditorView, from: number, to: number, at: number) => {
  const insert = copy(view, from, to);
  const changes = view.state.changes([
    { from, to },
    { from: at, insert },
  ]);
  view.dispatch({
    changes,
    selection: { anchor: changes.mapPos(at, -1), head: changes.mapPos(at, 1) },
    userEvent: 'move.drop',
  });
};

describe('pasted words are read by the markup parser', () => {
  const paste = (payload: string, from = yellow.openTo + 1, to = from, start = doc) => {
    const view = editor(start);
    view.dispatch({ selection: { anchor: from, head: to } });
    input(view, from, to, payload, 'input.paste');
    const after = text(view);
    undo(view);
    expect(text(view)).toBe(start);
    expect(view.state.selection.main).toMatchObject({ from, to });
    return after;
  };
  const inYellow = (words: string) => `x <solar Scorch /> and <yellow a${words}b /> y`;

  it.each([
    ['bonus if <50% HP, <yellow Scorch />', 'bonus if <50% HP, Scorch'],
    ['<pve Damage [PvE] />', 'Damage [PvE]'],
    ['<link Ignition [https://example.com/skills[1]] />', 'Ignition'],
    ['<title Overload [G_overload] />', 'Overload'],
    ['#e +5% damage', ' +5% damage'],
    ['<enhanced/>${5+#{d}}%', '${5+#{d}}%'],
    ['1<arrow/>2', '12'],
    ['<exotic Gjallarhorn />', 'Gjallarhorn'],
    ['// <exotic 20% />', '// 20%'],
    ['rch /> and', 'rch  and'],
    ['a <5 m and b > c', 'a <5 m and b > c'],
  ])('%s', (payload, words) => {
    expect(paste(payload)).toBe(inYellow(words));
  });

  it.each(['\n\n', '<arc/>', ' <arc/>\n<solar/> '])(
    'over all of a tag’s text, %j inserts nothing and the tag goes with its text',
    (payload) => {
      expect(paste(payload, solar.openTo, solar.closeFrom)).toBe('x  and <yellow ab /> y');
      expect(paste(payload, solar.closeFrom)).toBe(doc);
    },
  );

  it('words an element tag cannot hold take the tag away and stay, as plain text', () => {
    expect(paste('<pve Damage [PvE] />', solar.openTo + 3)).toBe(
      'x ScoDamage [PvE]rch and <yellow ab /> y',
    );
    expect(paste('if <50% HP', solar.openTo, solar.closeFrom)).toBe(
      'x if <50% HP and <yellow ab /> y',
    );
  });
});

describe('a move is one edit of the document before it', () => {
  const padded = 'Deals <yellow  damage /> and <pve 20% />.';

  it('across the padding in its own tag it reorders the text', () => {
    const view = editor(padded);
    dragTo(view, 15, 21, 14);
    expect(text(view)).toBe('Deals <yellow damage  /> and <pve 20% />.');
    expect(view.state.selection.main).toMatchObject({ from: 14, to: 20 });
    undo(view);
    expect(text(view)).toBe(padded);
    expect(view.state.selection.main).toMatchObject({ from: 15, to: 21 });
  });

  it('to where only hidden markup lies between, or of a symbol into a tag, it changes nothing', () => {
    const view = editor();
    dragTo(view, solar.closeFrom - 3, solar.closeFrom, solar.to);
    expect(text(view)).toBe(doc);
    expect(view.state.selection.main).toMatchObject({ from: solar.closeFrom - 3 });
    const icon = editor('<arc/> <yellow ab />');
    dragTo(icon, 0, 6, 16);
    expect(text(icon)).toBe('<arc/> <yellow ab />');
  });
});

describe('any edit', () => {
  // Every visible character is a different one, so what an edit kept, lost, or moved shows exactly.
  const letter = /[\u4E00-\u9FFF]/g;
  const letters = (value: string) => value.match(letter)?.join('') ?? '';
  const names = ['solar', 'void', 'yellow', 'pve', 'exotic', 'blue'];

  function generator(seed: number) {
    let state = seed * 2654435761;
    const int = (n: number) => {
      state = Math.imul(state ^ (state >>> 15), 2246822519) + 0x6d2b79f5;
      return ((state ^ (state >>> 13)) >>> 0) % n;
    };
    const pick = <T>(items: readonly T[]) => items[int(items.length)]!;
    let next = 0x4e00;
    const word = () =>
      Array.from({ length: 1 + int(3) }, () => String.fromCharCode(next++)).join('');
    const words = () =>
      pick(['', '', ' ']) +
      Array.from({ length: 1 + int(3) }, word).join(' ') +
      pick(['', '', ' ']);
    const tag = () => `<${pick(names)} ${words()} />`;
    const piece = () => pick([words, words, tag, tag, () => pick(['<arc/>', '#e ', '<arrow/>'])])();
    const line = () => Array.from({ length: 1 + int(5) }, piece).join(pick(['', ' ']));
    const lines = () => Array.from({ length: 1 + int(3) }, line).join('\n');
    /** Text with what only a paste brings: links, comparisons, brackets, stray closings. */
    const foreign = () =>
      Array.from({ length: 1 + int(4) }, () =>
        pick([
          piece,
          () => `<link ${word()} [https://example.com/a[1]] />`,
          () => `<title ${word()} [G_x] />`,
          () => `<pve ${word()} [${word()}] />`,
          () => `[${word()}]`,
          () => `<5% ${word()}`,
          () => `${word()} />`,
          () => '\n',
        ])(),
      ).join(pick(['', ' ']));
    return { int, pick, lines, foreign, word };
  }

  /** Each visible character with the tag around it. */
  function wrappers(source: string) {
    const around = new Map<string, string>();
    for (const tag of findTags(source))
      for (const char of letters(source.slice(tag.openTo, tag.closeFrom)))
        around.set(char, tag.name);
    return around;
  }
  /** The text without its tags, links, and symbols: any markup left in it is a fragment. */
  const outside = (source: string) =>
    findTags(source)
      .reverse()
      .reduce((rest, tag) => rest.slice(0, tag.from) + rest.slice(tag.to), source)
      .replace(/<(?:link|title) [^<>]*? \[\S+\] \/>|<\w+\/>/g, '');
  const closings = (source: string) => outside(source).split('/>').length - 1;

  it('keeps every other visible character once, in order and in its tag, and leaves no fragment', () => {
    for (let seed = 1; seed <= 1000; seed++) {
      const { int, pick, lines, foreign, word } = generator(seed);
      const start = lines();
      const view = editor(start);
      // A keyboard app can end a deletion inside drawn markup; every other edge is on screen.
      const raw = int(8) === 0;
      const range = (of: EditorView) => {
        const stops = Array.from({ length: text(of).length + 1 }, (_, pos) => pos).filter(
          (pos) =>
            raw || !drawnMarkup(of.state, pos).some((span) => span.from < pos && pos < span.to),
        );
        const [a, b] = [pick(stops), pick(stops)].sort((x, y) => x - y);
        return { from: a!, to: b!, stops };
      };
      const { from, to, stops } = range(view);
      const kind = raw
        ? 'delete'
        : pick(['delete', 'cut', 'type', 'paste', 'paste', 'drop', 'move', 'move', 'enter', 'key']);
      let payload = '';
      let at = from;
      let expected = letters(start.slice(0, from)) + letters(start.slice(to));
      view.dispatch({ selection: { anchor: from, head: to } });
      if (kind === 'delete' || kind === 'cut') input(view, from, to, '', `delete.${kind}`);
      else if (kind === 'type') input(view, from, to, (payload = word()), 'input.type');
      else if (kind === 'enter') key(view, { key: 'Enter' });
      else if (kind === 'key') {
        view.dispatch({ selection: { anchor: from } });
        key(view, { key: pick(['Backspace', 'Delete']), ctrlKey: int(3) === 0 });
      } else if (kind === 'move') {
        at = pick(stops.filter((pos) => pos <= from || pos >= to));
        payload = copy(view, from, to);
        dragTo(view, from, to, at);
      } else {
        // Part of another text, as the editor copies it, or text from elsewhere.
        payload = foreign();
        if (int(2)) {
          const other = editor(lines());
          const part = range(other);
          payload = copy(other, part.from, part.to);
        }
        if (kind === 'drop') {
          expected = letters(start);
          view.dispatch({ changes: { from, insert: payload }, userEvent: 'input.drop' });
        } else input(view, from, to, payload, 'input.paste');
      }
      const after = text(view);
      const hint = `seed ${seed}: ${kind} ${from}-${to} at ${at} ${JSON.stringify(payload)}\n${start}\n→\n${after}`;

      const got = letters(after);
      if (kind === 'key') {
        // One key removes one run of characters, and nothing else.
        const gone = [...letters(start)].filter((char) => !got.includes(char)).join('');
        expect(letters(start).replace(gone, ''), hint).toBe(got);
      } else {
        const before =
          kind === 'drop'
            ? letters(start.slice(0, from)).length
            : at <= from
              ? letters(start.slice(0, at)).length
              : letters(start.slice(0, at)).length - letters(start.slice(from, to)).length;
        expect(got, hint).toBe(
          expected.slice(0, before) + letters(payload) + expected.slice(before),
        );
      }

      for (const tag of findTags(after))
        expect(after.slice(tag.openTo, tag.closeFrom), hint).not.toMatch(/<[a-z]|\/>/);
      // Plain text with a bare `<` before a tag on its line is read as one unknown token, however it
      // got there (typing it does the same), so that tag shows as markup.
      const swallowed = /<5%.*<[a-z]/.test(outside(after));
      if (!swallowed) expect(outside(after), hint).not.toMatch(/<[a-z]/);
      if (!swallowed)
        expect(closings(after), hint).toBeLessThanOrEqual(closings(start) + closings(payload));

      const now = wrappers(after);
      const held = /[[\]<]/.test(payload.replace(/<\w+(?: |\/>)/g, ''));
      for (const tag of findTags(start)) {
        const took = tag.element && from <= tag.from && to >= tag.openTo;
        if (took || swallowed || (tag.element && held) || kind === 'key' || raw) continue;
        for (const char of letters(start.slice(tag.openTo, tag.closeFrom)))
          if (got.includes(char) && !letters(payload).includes(char))
            expect(now.get(char), `${hint}\n${char}`).toBe(tag.name);
      }

      if (after !== start) {
        undo(view);
        expect(text(view), hint).toBe(start);
        expect(view.state.selection.main, hint).toMatchObject(
          kind === 'key' ? { from, to: from } : { from, to },
        );
      }
      views.splice(0).forEach((item) => item.destroy());
    }
  });
});
