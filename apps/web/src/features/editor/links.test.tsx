// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView, keymap, runScopeHandlers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, redo, undo } from '@codemirror/commands';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseMarkup, type MarkupGlobals } from '@clarity/core';
import { ClarityEditor } from './ClarityEditor';
import { applyProposal, hunkExtensions } from '../ai/hunks';
import { insertMarkup, markupOptions } from './markupInsertion';
import {
  closeLink,
  leaveLink,
  linkFieldsExtension,
  openLinkAtCaret,
  openLinkOf,
  removeLink,
  writeLinkField,
} from './linkFields';
import {
  addressNote,
  addressProblem,
  findLinks,
  linkIssues,
  linkTargetsDiffer,
  markedIssues,
} from './links';
import { drawnMarkup, findTags, symbolExtensions, toggleRaw } from './symbols';
import { insertItem } from './suggest/state';
import { leaveStop, setStops, stopsExtension, visibleStops } from './suggest/stops';
import { tagDeletion } from './tagDelete';
import type { SymbolReveal } from '../../stores/settings';

const globals: MarkupGlobals = {
  variables: 'var Guide = https://guide.test/a\nvar damage = 25',
  titles: 'title Refill (\nRefills.\n)',
};
const doc = 'Read <link wiki [https://wiki.test/a] /> and <title more [Refill] /> now';
const link = findLinks(doc)[0]!;
const title = findLinks(doc)[1]!;

const views: EditorView[] = [];
let root: Root | undefined;
afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
  act(() => root?.unmount());
  root = undefined;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function editor(text = doc, mode: SymbolReveal = 'popover') {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc: text,
      extensions: [
        history(),
        symbolExtensions({ mode: () => mode, raw: () => false }),
        tagDeletion,
        linkFieldsExtension(() => undefined),
        stopsExtension(),
        hunkExtensions(),
        keymap.of([...historyKeymap, ...defaultKeymap]),
      ],
    }),
  });
  views.push(view);
  return view;
}
const text = (view: EditorView) => view.state.doc.toString();
const shown = (view: EditorView) => view.contentDOM.textContent;
const caret = (view: EditorView, anchor: number, head = anchor) =>
  view.dispatch({ selection: { anchor, head } });
const key = (view: EditorView, init: KeyboardEventInit) =>
  runScopeHandlers(
    view,
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    'editor',
  );
const input = (view: EditorView, from: number, to: number, insert: string, userEvent: string) =>
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    userEvent,
  });

describe('findLinks', () => {
  it('finds each link and title with its text and its target', () => {
    expect(
      findLinks(doc).map(({ name, openTo, closeFrom, target }) => [
        name,
        doc.slice(openTo, closeFrom),
        doc.slice(target.from, target.to),
      ]),
    ).toEqual([
      ['link', 'wiki', 'https://wiki.test/a'],
      ['title', 'more', 'Refill'],
    ]);
  });

  it.each([
    '<link #e#damage ${1+2} <enhanced/> [#Guide] />',
    '<title +{{5}{10}} [Refill] />',
    '<link wiki  [https://wiki.test/?a=1#gid=2] />',
  ])('reads %s as the parser does', (markup) => {
    const [found] = findLinks(markup);
    expect([found?.from, found?.to]).toEqual([0, markup.length]);
    expect(parseMarkup(markup, globals).lines[0]?.linesContent).toHaveLength(1);
  });

  it.each([
    '<link <solar/> icon [https://wiki.test] />',
    '<link <bold wiki /> [https://wiki.test] />',
    '<link a[1] [https://wiki.test] />',
    '<link wiki [https://wiki.test/?ids[]=1] />',
    '<link wiki [] />',
    '<link  [https://wiki.test] />',
    '<link wiki https://wiki.test />',
    '<link wiki [https://wiki.test]',
    '<link wiki // note [https://wiki.test] />',
    '<bold <link wiki [https://wiki.test] />',
  ])('leaves %s as code', (markup) => {
    expect(findTags(markup).filter((tag) => tag.target)).toEqual([]);
  });
});

describe('drawing', () => {
  it('shows only the text, all of it in the raw view, and never changes the document', () => {
    const view = editor();
    expect(shown(view)).toBe('Read wiki and more now');
    expect(view.contentDOM.querySelector('.cm-ref-link')!.textContent).toBe('wiki');
    expect(view.contentDOM.querySelector('.cm-ref-title')!.textContent).toBe('more');
    view.dispatch({ effects: toggleRaw.of(true) });
    expect(shown(view)).toBe(doc);
    view.dispatch({ effects: toggleRaw.of(false) });
    expect(shown(view)).toBe('Read wiki and more now');
    expect(text(view)).toBe(doc);
  });

  it('shows the code at the caret with that setting, and opens nothing', () => {
    const view = editor(doc, 'caret');
    caret(view, link.openTo + 1);
    expect(shown(view)).toContain('<link wiki [https://wiki.test/a] />');
    expect(openLinkAtCaret(view)).toBe(false);
  });

  it('shows the code while a match inside an address is selected', () => {
    const view = editor();
    caret(view, link.target.from, link.target.to);
    expect(shown(view)).toContain('<link wiki [https://wiki.test/a] />');
    caret(view, 0);
    expect(shown(view)).toBe('Read wiki and more now');
    caret(view, 0, doc.length);
    expect(shown(view)).toBe('Read wiki and more now');
  });

  it('shows the code of a change to an address, not of a change to the text', () => {
    const next = doc.replace('/a]', '/b]');
    const address = editor();
    applyProposal(address, next);
    expect(shown(address)).toContain('[https://wiki.test/');
    const words = editor();
    applyProposal(words, doc.replace('wiki', 'guide'));
    expect(shown(words)).not.toContain('[https://');
  });
});

describe('editing the text in place', () => {
  it('keeps the link around what is left, and drops it with its last letter', () => {
    const view = editor();
    caret(view, link.to);
    key(view, { key: 'Backspace' });
    expect(text(view)).toBe(doc.replace('wiki', 'wik'));
    undo(view);
    expect(text(view)).toBe(doc);
    input(view, link.openTo, link.closeFrom, '', 'delete');
    expect(text(view)).toBe('Read  and <title more [Refill] /> now');
  });

  it('a deletion over the edge takes the visible letters alone', () => {
    const view = editor();
    input(view, link.openTo + 2, link.to + 4, '', 'delete');
    expect(text(view)).toBe('Read <link wi [https://wiki.test/a] /> <title more [Refill] /> now');
  });

  it('pastes plain words, and drops the link for words it cannot hold', () => {
    const view = editor();
    input(view, link.openTo, link.closeFrom, '<bold a /> b', 'input.paste');
    expect(text(view)).toBe(doc.replace('wiki', 'a b'));
    undo(view);
    input(view, link.openTo, link.openTo, 'see [1] ', 'input.paste');
    expect(text(view)).toBe('Read see [1] wiki and <title more [Refill] /> now');
  });

  it('Enter in the text adds no line break', () => {
    const view = editor();
    caret(view, link.openTo + 2);
    key(view, { key: 'Enter' });
    expect(text(view)).toBe(doc);
  });
});

describe('the fields', () => {
  it('open on the link at the caret and close when the caret leaves, writing nothing', () => {
    const view = editor();
    expect(openLinkAtCaret(view)).toBe(false);
    caret(view, title.openTo);
    expect(key(view, { key: 'Enter', altKey: true })).toBe(true);
    expect(openLinkOf(view.state)).toMatchObject({ link: { name: 'title' }, focus: 'text' });
    caret(view, title.closeFrom);
    expect(openLinkOf(view.state)).not.toBeNull();
    caret(view, 0);
    expect(openLinkOf(view.state)).toBeNull();
    expect(text(view)).toBe(doc);
  });

  it('write each part, refuse what breaks the markup, and undo in the text', () => {
    const view = editor();
    caret(view, link.openTo);
    openLinkAtCaret(view);
    expect(writeLinkField(view, 'text', 'the guide')).toBe(true);
    expect(writeLinkField(view, 'target', '#{Guide}')).toBe(true);
    const written = 'Read <link the guide [#{Guide}] /> and <title more [Refill] /> now';
    expect(text(view)).toBe(written);
    for (const refused of ['a [b]', '<solar/>', '', ' ', 'a // b'])
      expect(writeLinkField(view, 'text', refused), refused).toBe(false);
    expect(writeLinkField(view, 'target', 'a]b')).toBe(false);
    expect(text(view)).toBe(written);
    undo(view);
    expect(text(view)).toBe(doc.replace('wiki', 'the guide'));
    undo(view);
    expect(text(view)).toBe(doc);
    expect(openLinkOf(view.state)?.link).toEqual(link);
    leaveLink(view);
    expect(view.state.selection.main.head).toBe(link.to);
  });

  it.each(['', ' ok'])('leaving them closes them at the end of a snippet (%j after it)', (rest) => {
    const view = editor('gain X <link wiki [#Guide] />' + rest);
    const at = text(view).indexOf('wiki');
    const end = text(view).length;
    view.dispatch({
      selection: { anchor: 5, head: 6 },
      effects: setStops.of({
        ranges: [
          { from: 5, to: 6 },
          { from: at, to: at + 4, fields: { target: '#Guide' } },
        ],
        end,
      }),
    });
    key(view, { key: 'Tab' });
    expect(openLinkOf(view.state)?.focus).toBe('target');
    expect(leaveStop(view)).toBe(true);
    expect(openLinkOf(view.state)).toBeNull();
    expect(view.state.selection.main).toMatchObject({ from: end, to: end });
  });

  it('stepping back to filled fields shows their values, and empty ones stay empty', () => {
    const view = editor('A <link Text [https://example.com] /> for X');
    const stops = [
      { from: 0, to: 1 },
      { from: 8, to: 12 },
      { from: 14, to: 33 },
      { from: 42, to: 43 },
    ];
    view.dispatch({
      selection: { anchor: 0, head: 1 },
      effects: setStops.of({ ranges: visibleStops(view.state, stops, ''), end: 43 }),
    });
    key(view, { key: 'Tab' });
    expect(openLinkOf(view.state)).toMatchObject({
      focus: 'text',
      blank: { text: true, target: true },
    });
    writeLinkField(view, 'text', 'the guide');
    expect(leaveStop(view)).toBe(true);
    key(view, { key: 'Tab', shiftKey: true });
    expect(openLinkOf(view.state)).toMatchObject({
      focus: 'text',
      blank: { text: false, target: true },
    });
    writeLinkField(view, 'target', '#{Guide}');
    expect(leaveStop(view)).toBe(true);
    key(view, { key: 'Tab', shiftKey: true });
    expect(openLinkOf(view.state)).toMatchObject({
      focus: 'text',
      blank: { text: false, target: false },
    });
    expect(text(view)).toBe('A <link the guide [#{Guide}] /> for X');
  });

  it('replacing the selected text of a new link leaves a caret behind it', () => {
    const view = editor();
    caret(view, link.openTo);
    openLinkAtCaret(view);
    view.dispatch({ selection: EditorSelection.range(link.openTo, link.closeFrom) });
    writeLinkField(view, 'text', 'a');
    expect(view.state.selection.main).toMatchObject({ from: link.openTo + 1, to: link.openTo + 1 });
  });

  it('remove the link and keep its text', () => {
    const view = editor();
    caret(view, link.openTo);
    openLinkAtCaret(view);
    removeLink(view);
    expect(text(view)).toBe('Read wiki and <title more [Refill] /> now');
    expect(openLinkOf(view.state)).toBeNull();
  });

  it('close on any other edit, and when asked', () => {
    const view = editor();
    caret(view, link.openTo + 1);
    openLinkAtCaret(view);
    input(view, link.openTo + 1, link.openTo + 1, 'x', 'input.type');
    expect(openLinkOf(view.state)).toBeNull();
    openLinkAtCaret(view);
    closeLink(view);
    expect(openLinkOf(view.state)).toBeNull();
  });

  it.each([
    [0, 0, 'text', { text: true, target: true }],
    [0, 4, 'target', { text: false, target: true }],
  ] as const)('an insertion over %i-%i opens on %s', (anchor, head, focus, blank) => {
    const view = editor('Read');
    caret(view, anchor, head);
    insertMarkup(
      view,
      markupOptions.find((option) => option.id === 'link')!,
      globals,
    );
    expect(openLinkOf(view.state)).toMatchObject({ focus, blank });
  });

  /** A click or tap on the text of the first link. */
  const tapLink = (view: EditorView) => {
    const [first] = findLinks(text(view));
    caret(view, first!.openTo + 1);
    view.contentDOM
      .querySelector('.cm-ref')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
  };

  it.each([
    ['link', 'https://example.com'],
    ['title', 'Name'],
  ])('a %s left unfilled opens empty again, however it is reached', (id, placeholder) => {
    const view = editor('');
    insertMarkup(
      view,
      markupOptions.find((option) => option.id === id)!,
      globals,
    );
    // Typed over the selected text, which closes the fields.
    const { from, to } = view.state.selection.main;
    input(view, from, to, 'guide', 'input.type');
    expect(openLinkOf(view.state)).toBeNull();
    tapLink(view);
    expect(openLinkOf(view.state)).toMatchObject({
      focus: null,
      blank: { text: false, target: true },
    });
    closeLink(view);
    openLinkAtCaret(view);
    expect(openLinkOf(view.state)).toMatchObject({ blank: { text: false, target: true } });
    expect(text(view)).toBe(`<${id} guide [${placeholder}] />`);
    writeLinkField(view, 'target', 'https://d2clarity.com');
    closeLink(view);
    tapLink(view);
    expect(openLinkOf(view.state)).toMatchObject({ blank: { text: false, target: false } });
  });

  /** A snippet of the team's, at the caret of an empty text. */
  const insertSnippet = (view: EditorView, insert: string, stops: string[], over = 0) =>
    insertItem(
      view,
      {
        id: 'team:own',
        source: 'team',
        category: 'Snippets',
        label: 'Own',
        about: '',
        preview: null,
        keys: '',
        from: 0,
        to: over,
        insert,
        stops: stops.map((word) => ({
          from: insert.indexOf(word),
          to: insert.indexOf(word) + word.length,
        })),
      },
      { typed: false },
    );

  it('an address or title a snippet leaves to fill in opens empty, its words show', () => {
    const view = editor('');
    const insert = '<link Perk [https://light.test/] /> or <title Buff [Pick] />';
    insertSnippet(view, insert, ['Perk', 'https://light.test/', 'Buff', 'Pick']);
    expect(openLinkOf(view.state)).toMatchObject({
      focus: 'text',
      blank: { text: false, target: true },
    });
    // Leaves the snippet, and writes before it.
    caret(view, insert.length);
    input(view, 0, 0, 'See ', 'input.type');
    const [first, second] = findLinks(text(view));
    caret(view, second!.openTo + 1);
    openLinkAtCaret(view);
    expect(openLinkOf(view.state)).toMatchObject({ blank: { text: false, target: true } });
    caret(view, first!.openTo + 1);
    tapLink(view);
    expect(openLinkOf(view.state)).toMatchObject({ blank: { text: false, target: true } });
  });

  it('undo and redo keep what is a placeholder, and only that', () => {
    const view = editor('');
    insertSnippet(view, '<link Perk [https://light.test/] />', ['Perk', 'https://light.test/']);
    const target = () => {
      closeLink(view);
      caret(view, findLinks(text(view))[0]!.openTo + 1);
      openLinkAtCaret(view);
      return openLinkOf(view.state)!.blank.target;
    };
    expect(target()).toBe(true);
    undo(view);
    expect(text(view)).toBe('');
    redo(view);
    expect(target()).toBe(true);
    removeLink(view);
    expect(text(view)).toBe('Perk');
    undo(view);
    expect(target()).toBe(true);
    writeLinkField(view, 'target', 'https://d2clarity.com');
    expect(target()).toBe(false);
    undo(view);
    expect(target()).toBe(true);
    redo(view);
    expect(target()).toBe(false);
  });

  it.each([
    [
      'the selection that went into it',
      'https://d2clarity.com/guide',
      'https://d2clarity.com/guide',
    ],
    [
      'two selected lines that went into two links',
      'https://a.test/1\nhttps://b.test/2',
      'https://a.test/1',
    ],
    ['a stop in a part of it', '', '123'],
  ])('an address with %s shows', (_, selected, stop) => {
    const view = editor(selected);
    const insert = (selected || 'https://light.gg/db/items/123')
      .split('\n')
      .map((address) => `<link Guide [${address}] />`)
      .join('\n');
    insertSnippet(view, insert, [stop], selected.length);
    expect(openLinkOf(view.state)).toMatchObject({ focus: 'target', blank: { target: false } });
    closeLink(view);
    openLinkAtCaret(view);
    expect(openLinkOf(view.state)).toMatchObject({ blank: { target: false } });
  });

  it.each([
    ['<title refills [G_refill] />', 'refills'],
    ['<link Enemy Rank [#CombatantClassifications] />', 'Enemy Rank'],
  ])('a snippet that brings the words and the target shows both: %s', (insert, words) => {
    const view = editor('');
    insertSnippet(view, insert, [words]);
    expect(openLinkOf(view.state)).toMatchObject({
      focus: 'text',
      blank: { text: false, target: false },
    });
  });

  it.each(['link', 'title'])(
    'the first click on a new %s opens it, while its text is still selected',
    (id) => {
      // jsdom has no text boxes; CodeMirror asks whether the press is on the selected text.
      Range.prototype.getClientRects = (() => [new DOMRect(-1, -1, 9, 9)]) as never;
      const view = editor('');
      insertMarkup(
        view,
        markupOptions.find((option) => option.id === id)!,
        globals,
      );
      closeLink(view);
      expect(view.state.selection.main.empty).toBe(false);
      const press = (type: string, detail = 1) =>
        view.contentDOM
          .querySelector('.cm-ref')!
          .dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, detail }));
      // Selecting the text with the mouse opens nothing.
      caret(view, 0);
      press('mousedown');
      const [found] = findLinks(text(view));
      caret(view, found!.openTo, found!.closeFrom);
      press('mouseup');
      press('click');
      expect(openLinkOf(view.state)).toBeNull();
      press('mousedown');
      press('mouseup');
      expect(openLinkOf(view.state)).toMatchObject({
        focus: null,
        blank: { text: true, target: true },
      });
    },
  );

  it('a filled link opens with its values', () => {
    const view = editor();
    tapLink(view);
    expect(openLinkOf(view.state)).toMatchObject({
      focus: null,
      blank: { text: false, target: false },
    });
  });

  it('the caret steps over the hidden code', () => {
    const view = editor();
    const inside = [...drawnMarkup(view.state, 0, doc.length)];
    expect(inside).toHaveLength(4);
  });
});

describe('problems', () => {
  it('names an address that opens nothing, and leaves unknown variables to validation', () => {
    const messages = (target: string) =>
      linkIssues(`<link a [${target}] />`, globals).map((issue) => issue.message);
    expect(messages('https://wiki.test')).toEqual([]);
    expect(messages('#Guide')).toEqual([]);
    expect(messages('#{Guide}?x=1')).toEqual([]);
    expect(messages('#Nowhere')).toEqual([]);
    expect(messages('wiki page')).toEqual([
      'This link needs a web address that starts with https://.',
    ]);
    expect(messages('javascript:alert(1)')).toHaveLength(1);
    expect(messages('https://example.com')).toEqual(['This link has no address yet.']);
    expect(linkIssues('// <link a [todo] />', globals)).toEqual([]);
    expect(linkIssues('var Mine = https://a.test\n<link a [#Mine] />', globals)).toEqual([]);
  });

  it('explains the warning about a working address', () => {
    const sheet = 'https://sheet.test/edit?gid=1#gid=1';
    expect(addressProblem(sheet, globals)).toBeNull();
    expect(addressNote(sheet, globals)).toContain('no variable named gid');
    expect(addressNote('#{Guide}?x=1', globals)).toBeNull();
    expect(addressNote('https://wiki.test', globals)).toBeNull();
  });

  it('marks an issue inside the hidden code, or about the whole link, on the text too', () => {
    const marks = (from: number, to: number) =>
      markedIssues(doc, [{ from, to }]).map((issue) => [issue.mark, issue.from, issue.to]);
    expect(marks(link.target.from, link.target.to)[1]).toEqual([
      'text',
      link.openTo,
      link.closeFrom,
    ]);
    expect(marks(title.from, title.to)[1]).toEqual(['text', title.openTo, title.closeFrom]);
    expect(marks(0, doc.length)).toEqual([[undefined, 0, doc.length]]);
  });

  it('compares what two texts point to', () => {
    expect(linkTargetsDiffer(doc, doc.replace('wiki', 'guide'))).toBe(false);
    expect(linkTargetsDiffer(doc, doc.replace('/a]', '/b]'))).toBe(true);
    expect(linkTargetsDiffer('Read', doc)).toBe(false);
  });
});

it('the popover edits the text of the editor it belongs to', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const onChange = vi.fn();
  // jsdom lays nothing out: the popover's place is the browser check's (link-fields-browser.mjs).
  vi.spyOn(EditorView.prototype, 'coordsAtPos').mockReturnValue(null);
  root = createRoot(host);
  act(() =>
    root!.render(<ClarityEditor value={doc} lang="en" globals={globals} onChange={onChange} />),
  );
  const view = EditorView.findFromDOM(host)!;
  act(() => caret(view, title.openTo));
  act(() => void openLinkAtCaret(view));
  const dialog = document.querySelector('[role="dialog"]')!;
  const [words, name] = dialog.querySelectorAll('input');
  expect([words!.value, name!.value]).toEqual(['more', 'Refill']);
  expect(dialog.textContent).toContain('Refills.');
  const type = (field: HTMLInputElement, value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  type(words!, 'details');
  expect(onChange).toHaveBeenLastCalledWith(doc.replace('more', 'details'));
  type(name!, 'Missing');
  expect(dialog.textContent).toContain('There is no title named Missing.');
  expect(view.state.doc.toString()).toBe(doc.replace('more', 'details'));
});

it('on a touch screen only a link just inserted takes the focus, to be filled in', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)',
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  const host = document.createElement('div');
  document.body.append(host);
  vi.spyOn(EditorView.prototype, 'coordsAtPos').mockReturnValue(null);
  root = createRoot(host);
  try {
    act(() =>
      root!.render(<ClarityEditor value="" lang="en" globals={globals} onChange={() => {}} />),
    );
    const view = EditorView.findFromDOM(host)!;
    act(() => {
      insertMarkup(
        view,
        markupOptions.find((option) => option.id === 'link')!,
        globals,
      );
    });
    const fields = () => [...document.querySelectorAll<HTMLInputElement>('[role="dialog"] input')];
    expect(document.activeElement).toBe(fields()[0]);
    expect(fields().map((field) => field.value)).toEqual(['', '']);
    const type = (field: HTMLInputElement, value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          field,
          value,
        );
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    type(fields()[0]!, 'guide');
    act(() => closeLink(view));
    // Back by a tap: nothing takes the focus, and the address is still empty.
    act(() => {
      view.focus();
      caret(view, findLinks(text(view))[0]!.openTo + 1);
      host
        .querySelector('.cm-ref')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    });
    expect(document.activeElement).toBe(view.contentDOM);
    expect(fields().map((field) => field.value)).toEqual(['guide', '']);
    type(fields()[1]!, 'https://d2clarity.com');
    expect(text(view)).toBe('<link guide [https://d2clarity.com] />');
  } finally {
    vi.unstubAllGlobals();
  }
});
