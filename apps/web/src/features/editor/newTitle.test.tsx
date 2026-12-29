// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { redo, undo } from '@codemirror/commands';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractBlocks,
  parseMarkup,
  removeMarkupBlocks,
  validateText,
  type Lang,
  type MarkupGlobals,
} from '@clarity/core';
import { ClarityEditor } from './ClarityEditor';
import { closeLink, openLinkAtCaret, openLinkOf } from './linkFields';
import { insertMarkup, markupOptions } from './markupInsertion';
import {
  createTitle,
  titleBlockPlace,
  titleNameFrom,
  titleNoteProblem,
  writtenNote,
} from './newTitle';
import { translationParity } from './parity';
import { insertItem } from './suggest/state';
import { stopsField } from './suggest/stops';

const globals: MarkupGlobals = { variables: '', titles: 'title Refill (\nRefills.\n)' };
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** The real editor on a tooltip's text, with a part of it selected. */
function open(
  value: string,
  selected = '',
  { hash = 99, lang = 'en' as Lang, imports = {} as Record<string, string> } = {},
) {
  const host = document.createElement('div');
  document.body.append(host);
  // jsdom lays nothing out: the popover's place is the browser check's.
  vi.spyOn(EditorView.prototype, 'coordsAtPos').mockReturnValue(null);
  root = createRoot(host);
  act(() =>
    root!.render(
      <ClarityEditor
        value={value}
        lang={lang}
        globals={{ ...globals, imports }}
        tooltipHash={hash}
        onChange={() => {}}
      />,
    ),
  );
  const view = EditorView.findFromDOM(host)!;
  const from = value.indexOf(selected);
  act(() => view.dispatch({ selection: { anchor: from, head: from + selected.length } }));
  return view;
}
const reference = (view: EditorView) =>
  act(
    () =>
      void insertMarkup(
        view,
        markupOptions.find((option) => option.id === 'title')!,
        globals,
      ),
  );
const text = (view: EditorView) => view.state.doc.toString();
const dialog = () => document.querySelector('[role="dialog"]')!;
const field = (label: string) => {
  const id = [...dialog().querySelectorAll('label')].find((item) => item.textContent === label)!;
  return document.getElementById(id.htmlFor) as HTMLInputElement | HTMLTextAreaElement;
};
const type = (element: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!.call(
      element,
      value,
    );
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
const press = (name: string) =>
  act(() => {
    const control = [...dialog().querySelectorAll<HTMLElement>('button, [role="option"]')].find(
      (item) => item.textContent!.startsWith(name),
    );
    if (!control) throw new Error(`No ${name}`);
    control.click();
  });

describe('where the block goes', () => {
  const place = (doc: string) => {
    const found = titleBlockPlace(doc);
    return found && `${doc.slice(0, found.at)}${found.before}@${doc.slice(found.at)}`;
  };
  it.each([
    ['', '@'],
    ['Text.', 'Text.\n\n@'],
    ['Text.\n', 'Text.\n\n@'],
    ['Text.\n\n', 'Text.\n\n@'],
    ['title A (\na\n)', 'title A (\na\n)\n\n@'],
    ['title A (\na\n)\n\nText.', 'title A (\na\n)\n\n@\n\nText.'],
    // No blank line comes into the text the reader sees.
    ['One.\ntitle A (\na\n)\nTwo.', 'One.\ntitle A (\na\n)\n@\nTwo.'],
    ['title A (\na\n)\n\nenhanced (\nb\n)', 'title A (\na\n)\n\n@\n\nenhanced (\nb\n)'],
    ['enhanced (\nb\n)', 'enhanced (\nb\n)\n\n@'],
    ['export A (\na\n)\n// note', 'export A (\na\n)\n// note\n\n@'],
    ['/* title A (\na\n) */\nText.', '/* title A (\na\n) */\nText.\n\n@'],
    ['title A (\na\n) // note\nText.', 'title A (\na\n) // note\n@\nText.'],
    ['title A (\na\n)/* b\nc */\n\nText.', 'title A (\na\n)/* b\nc */\n\n@\n\nText.'],
  ])('%j', (doc, expected) => expect(place(doc)).toBe(expected));

  it('is nowhere behind a block that never closes', () => {
    expect(place('enhanced (\nText.')).toBeNull();
    // The comment takes the line break with it, so the parser reads `)Text.`.
    expect(place('title A (\na\n)/* b */\nText.')).toBeNull();
    expect(place('title A (\na\n)\n\nenhanced (\nText.')).not.toBeNull();
    // This one takes the `)` of the section in it, and that one's `)` counts only without comments.
    expect(place('A word.\n\ntitle Old (\nx\n\nenhanced (\nMore.\n)')).toBeNull();
    expect(place('A word.\nenhanced (\nMore.\n) // check\nRest.')).toBeNull();
    expect(place('A word.\n/* enhanced\nenhanced (\nMore. */\nRest.')).toBeNull();
  });

  it('leaves what the reader sees as it was', () => {
    const doc = 'One <title a [A] />.\ntitle A (\na\n)\nTwo.\n\nThree.';
    const { at, before } = titleBlockPlace(doc)!;
    const next = `${doc.slice(0, at)}${before}title B (\nb\n)${doc.slice(at)}`;
    expect(parseMarkup(next, globals).lines).toEqual(parseMarkup(doc, globals).lines);
  });
});

describe('the name and the note', () => {
  it.each([
    ['jolted', 'jolted'],
    ["Warlock's  Über-Melee!", 'Warlocks Uber Melee'],
    ['#{damage} ${1+2} <enhanced/> more', 'more'],
    ['Subtitle text', 'text'],
    ['痺れ', ''],
  ])('%j gives the name %j', (words, name) => expect(titleNameFrom(words)).toBe(name));

  it('refuses a note that would end its block, hold another one, or hide in a comment', () => {
    for (const note of ['a\n)', ')', 'a\n) \nb', 'enhanced (', 'export X (', 'a // b', '//a', '/*'])
      expect(titleNoteProblem(note), note).not.toBeNull();
    for (const note of ['a (b)', 'a )', '(a\nb)', 'See https://a.test/b', 'title holder (rare)'])
      expect(titleNoteProblem(note), note).toBeNull();
    expect(writtenNote('\n \n a\n\nb \n')).toBe(' a\n\nb');
  });
});

describe('from selected words', () => {
  it('writes the reference and the block, and one undo takes both back', () => {
    const doc = 'Targets are jolted by it.';
    const view = open(doc, 'jolted');
    reference(view);
    expect(dialog().querySelector('[role="option"]')!.textContent).toContain('New title');
    press('New title');
    expect(text(view)).toBe(doc.replace('jolted', '<title jolted [Name] />'));
    expect(field('Name').value).toBe('jolted');
    expect(document.activeElement).toBe(field('Note'));
    type(field('Name'), ' Jolt  effect ');
    type(field('Note'), 'Chains lightning.\n\nLasts 10 seconds.\n');
    press('Create title');
    const written =
      'Targets are <title jolted [Jolt effect] /> by it.\n\ntitle Jolt effect (\nChains lightning.\n\nLasts 10 seconds.\n)';
    expect(text(view)).toBe(written);
    expect(openLinkOf(view.state)).toBeNull();
    expect(view.state.selection.main.head).toBe(written.indexOf(' by it'));
    expect(view.hasFocus).toBe(true);
    expect(validateText(written, 'en', globals)).toEqual([]);
    act(() => void undo(view));
    expect(text(view)).toBe(doc);
    expect(view.state.selection.main).toMatchObject({ from: 12, to: 18 });
    act(() => void redo(view));
    expect(text(view)).toBe(written);
  });

  it('gives every line of the selection the new title', () => {
    const doc = 'One here\ntwo there';
    const view = open(doc, 'here\ntwo');
    reference(view);
    press('New title');
    expect(field('Name').value).toBe('here');
    type(field('Note'), 'N.');
    press('Create title');
    expect(text(view)).toBe(
      'One <title here [here] />\n<title two [here] /> there\n\ntitle here (\nN.\n)',
    );
    act(() => void undo(view));
    expect(text(view)).toBe(doc);
  });

  it('gives it to every line also after the first one got another title', () => {
    const view = open('One here\ntwo there', 'here\ntwo');
    reference(view);
    press('Refill');
    type(field('Title'), 'Refills');
    press('New title');
    type(field('Note'), 'N.');
    press('Create title');
    expect(text(view)).toBe(
      'One <title here [Refills] />\n<title two [Refills] /> there\n\ntitle Refills (\nN.\n)',
    );
  });

  it('puts the caret into the new block, with what was typed', () => {
    const view = open('A word.\n\ntitle Own (\nx\n)', 'word');
    reference(view);
    press('New title');
    press('Continue in text');
    const written = 'A <title word [word] />.\n\ntitle Own (\nx\n)\n\ntitle word (\n\n)';
    expect(text(view)).toBe(written);
    expect(view.state.selection.main.head).toBe(written.length - 2);
    expect(view.hasFocus).toBe(true);
    // What is written there is a step of its own.
    act(() => view.dispatch({ ...view.state.replaceSelection('Hi'), userEvent: 'input.type' }));
    act(() => void undo(view));
    expect(text(view)).toBe(written);
    act(() => void undo(view));
    expect(text(view)).toBe('A word.\n\ntitle Own (\nx\n)');
  });

  it('refuses a used name, no name, and a bad note with the reason, and keeps what was typed', () => {
    const doc = 'A word.\n\ntitle Own (\nx\n)';
    const view = open(doc, 'word');
    reference(view);
    press('New title');
    const before = text(view);
    const refused = (label: string, value: string, reason: string) => {
      type(field(label), value);
      press('Create title');
      expect(dialog().textContent).toContain(reason);
      expect(field(label).value).toBe(value);
      expect(text(view)).toBe(before);
    };
    refused('Note', '', 'Write the note.');
    refused('Note', 'a\n)\nb', 'would end the note');
    type(field('Note'), 'Fine.');
    refused('Name', 'Own', 'This tooltip already has a title named Own.');
    refused('Name', 'Refill', 'There is already a global title named Refill.');
    refused('Name', '', 'Give the title a name.');
    refused('Name', 'A-b', 'letters A to Z');
    refused('Name', 'Sub title', 'the word “title”');
    expect(document.activeElement).toBe(field('Name'));
  });

  it('closing writes nothing, and what was typed is there the next time', () => {
    const view = open('A word.', 'word');
    reference(view);
    press('New title');
    const before = text(view);
    type(field('Note'), 'Half a no');
    act(() => closeLink(view));
    expect(text(view)).toBe(before);
    act(() => void openLinkAtCaret(view));
    press('New title');
    expect(field('Note').value).toBe('Half a no');
    // This time the reference was there before the fields opened.
    press('Create title');
    act(() => void undo(view));
    expect(text(view)).toBe(before);
  });

  it('keeps what was typed when the words come last', () => {
    const view = open('A  b.');
    act(() => view.dispatch({ selection: { anchor: 2 } }));
    reference(view);
    press('New title');
    type(field('Name'), 'Jolt');
    type(field('Note'), 'A long note');
    // Also when it was brought back in between, and not typed again.
    act(() => closeLink(view));
    act(() => void openLinkAtCaret(view));
    press('New title');
    type(field('Text'), 'zap');
    act(() => closeLink(view));
    expect(text(view)).toBe('A <title zap [Name] /> b.');
    act(() => void openLinkAtCaret(view));
    press('New title');
    expect([field('Name').value, field('Note').value]).toEqual(['Jolt', 'A long note']);
  });

  it('refuses the name of a title that an import brings', () => {
    const view = open('A word.\nimport main from 8', 'word', {
      imports: { '8': 'title Deep (\nx\n)' },
    });
    reference(view);
    press('New title');
    type(field('Name'), 'Deep');
    expect(dialog().textContent).toContain('This tooltip already has a title named Deep.');
  });

  it('Back shows the titles again', () => {
    const view = open('A word.', 'word');
    reference(view);
    press('New title');
    press('Back');
    expect(document.activeElement).toBe(field('Title'));
    press('Refill');
    expect(text(view)).toBe('A <title word [Refill] />.');
  });
});

describe('from a name no title has', () => {
  it('starts with that name, from the list and from the button', () => {
    const doc = 'A <title word [Gone] />.';
    const view = open(doc);
    act(() => view.dispatch({ selection: { anchor: 9 } }));
    act(() => void openLinkAtCaret(view));
    expect(dialog().textContent).toContain('There is no title named Gone.');
    press('New title');
    expect(field('Name').value).toBe('Gone');
    press('Back');
    type(field('Title'), 'Zap');
    expect(dialog().textContent).toContain('There is no title named Zap.');
    act(() => {
      field('Title').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(field('Name').value).toBe('Zap');
    type(field('Note'), 'N.');
    press('Create title');
    expect(text(view)).toBe('A <title word [Zap] />.\n\ntitle Zap (\nN.\n)');
    act(() => void undo(view));
    expect(text(view)).toBe(doc);
  });

  it('is not offered for a title that exists, nor on a global', () => {
    let view = open('A <title word [Refill] />.');
    act(() => view.dispatch({ selection: { anchor: 9 } }));
    act(() => void openLinkAtCaret(view));
    act(() => field('Title').click());
    expect(dialog().querySelectorAll('[role="option"]')).toHaveLength(1);
    expect(dialog().textContent).not.toContain('New title');
    act(() => root!.unmount());
    view = open('A word.', 'word', { hash: 3 });
    reference(view);
    expect(dialog().textContent).not.toContain('New title');
  });
});

it('one undo also takes back a reference from the suggestions', () => {
  const view = open('A <ti', '<ti');
  act(
    () =>
      void insertItem(
        view,
        {
          id: 'tag:title',
          source: 'markup',
          category: 'Tags',
          label: 'title',
          about: '',
          preview: null,
          keys: '',
          from: 2,
          to: 5,
          insert: '<title Text [Name] />',
          stops: [
            { from: 7, to: 11 },
            { from: 13, to: 17 },
          ],
        } as never,
        { typed: true },
      ),
  );
  type(field('Text'), 'zap');
  type(field('Text'), 'zapped');
  press('New title');
  expect(field('Name').value).toBe('zapped');
  act(() => void createTitle(view, 'zapped', 'N.'));
  expect(text(view)).toBe('A <title zapped [zapped] />\n\ntitle zapped (\nN.\n)');
  act(() => void undo(view));
  expect(text(view)).toBe('A <ti');
});

describe('in a snippet with more fields', () => {
  /** `text` inserted at the end of "A ", its fields in `[…]`. */
  const snippet = (written: string) => {
    const view = open('A ');
    const stops: { from: number; to: number }[] = [];
    let insert = '';
    for (const [index, part] of written.split('|').entries()) {
      if (index % 2) stops.push({ from: insert.length, to: insert.length + part.length });
      insert += part;
    }
    const item = {
      id: 'snippet:x',
      source: 'snippet',
      category: 'Snippets',
      label: 'x',
      about: '',
    };
    act(
      () =>
        void insertItem(
          view,
          { ...item, preview: null, keys: '', from: 2, to: 2, insert, stops } as never,
          { typed: true },
        ),
    );
    return view;
  };
  const typeOn = (view: EditorView, words: string) =>
    act(() => view.dispatch(view.state.replaceSelection(words)));

  it('the new block is no part of the field before it', () => {
    const view = snippet('<title |Text| [|Name|] /> deals |10|');
    type(field('Text'), 'zap');
    press('New title');
    type(field('Note'), 'my note');
    press('Create title');
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
      '10',
    );
    typeOn(view, '25');
    expect(text(view)).toBe('A <title zap [zap] /> deals 25\n\ntitle zap (\nmy note\n)');
  });

  it('nor after undo and redo, or when the note goes on in the text', () => {
    let view = snippet('<title |Text| [|Name|] /> deals |10|');
    type(field('Text'), 'zap');
    press('New title');
    type(field('Note'), 'my note');
    press('Create title');
    const written = text(view);
    act(() => void undo(view));
    act(() => void redo(view));
    expect(text(view)).toBe(written);
    expect(view.state.field(stopsField)).toBeNull();
    act(() => root!.unmount());

    view = snippet('<title |Text| [|Name|] /> deals |10|');
    type(field('Text'), 'zap');
    press('New title');
    type(field('Note'), 'my note');
    press('Continue in text');
    expect(view.state.field(stopsField)).toBeNull();
    typeOn(view, '\nSecond line');
    expect(text(view)).toBe(
      'A <title zap [zap] /> deals 10\n\ntitle zap (\nmy note\nSecond line\n)',
    );
  });

  it('nor when the title is put on one of its fields', () => {
    const view = snippet('|one| deals |two|');
    reference(view);
    press('New title');
    type(field('Note'), 'my note');
    press('Create title');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const selected = view.state.selection.main;
    typeOn(view, 'X');
    expect(text(view)).toContain('\n\ntitle one (\nmy note\n)');
    expect(selected.empty ? 'caret' : 'field').toBe('field');
    expect(text(view)).toBe('A <title one [one] /> deals X\n\ntitle one (\nmy note\n)');
  });
});

it('a new title in a translation leaves the checks against English as they were', () => {
  const english = 'Targets are <title jolted [Jolt] />.\n\ntitle Jolt (\nChains 5 times.\n)';
  const german = 'Ziele werden geschockt.\nKettet 5 Mal.';
  const view = open(german, 'geschockt', { lang: 'de' });
  reference(view);
  press('New title');
  type(field('Note'), 'Kettet 5 Mal.');
  press('Create title');
  const written = text(view);
  expect(Object.keys(extractBlocks(written, 'title'))).toEqual(['geschockt']);
  expect(translationParity(english, german)).toEqual([]);
  expect(translationParity(english, written)).toEqual([]);
  expect(validateText(written, 'de', globals)).toEqual([]);
  // The rest of the text is untouched.
  expect(removeMarkupBlocks(written, /^title .+ \(/gm).trim()).toBe(
    german.replace('geschockt', '<title geschockt [geschockt] />'),
  );
});
