// @vitest-environment jsdom
import { history, undo } from '@codemirror/commands';
import { closeSearchPanel, getSearchQuery, openSearchPanel, search } from '@codemirror/search';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findWidgetExtension, findWidgetPanel } from './findWidget';
import { findTags, symbolExtensions, toggleRaw } from './symbols';
import { tagDeletion } from './tagDelete';
import type { SymbolReveal } from '../../stores/settings';

/** Find and replace in the normal view act on what is drawn; hidden code is never found or cut. */
const doc =
  'Defeating targets with <arc Arc damage /> grants <arc Amplified />, see <link the arc wiki [https://arc.example/arc] />.';

let view: EditorView;
beforeEach(() => {
  vi.useFakeTimers();
  // jsdom has no layout; stepping to a match measures it.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
afterEach(() => {
  view.dom.parentElement?.remove();
  view.destroy();
  vi.useRealTimers();
});

function open(text: string, mode: SymbolReveal = 'popover') {
  const parent = document.createElement('div');
  document.body.append(parent);
  view = new EditorView({
    parent,
    state: EditorState.create({
      doc: text,
      extensions: [
        history(),
        search({ top: true, createPanel: findWidgetPanel }),
        findWidgetExtension,
        symbolExtensions({ mode: () => mode, raw: () => false }),
        tagDeletion,
      ],
    }),
  });
  openSearchPanel(view);
}
const element = <T extends Element>(selector: string) => view.dom.querySelector<T>(selector)!;
const press = (name: string) => element<HTMLButtonElement>(`button[name=${name}]`).click();
function type(name: string, value: string) {
  const input = element<HTMLInputElement>(`input[name=${name}]`);
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  vi.advanceTimersByTime(80);
}
const count = () => element('.fw-count').textContent;
const text = () => view.state.doc.toString();
const selected = () =>
  view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
const highlighted = () =>
  [...view.dom.querySelectorAll('.cm-searchMatch')].map((mark) => mark.textContent);

describe('find in the normal view', () => {
  it('counts, highlights, and steps through visible text only', () => {
    open(doc);
    type('search', 'arc');
    expect(count()).toBe('? of 2');
    expect(highlighted()).toEqual(['Arc', 'arc']);
    press('next');
    expect(selected()).toBe('Arc');
    expect(count()).toBe('1 of 2');
    press('next');
    expect(selected()).toBe('arc');
    press('next');
    expect(count()).toBe('1 of 2');
    press('prev');
    expect(count()).toBe('2 of 2');
  });

  it('finds a phrase that runs over hidden markup', () => {
    open(doc);
    type('search', 'damage grants');
    expect(count()).toBe('? of 1');
    press('next');
    expect(selected()).toBe('damage /> grants');
  });

  it('searches the code in the markup view, and switches with it', () => {
    open(doc);
    type('search', 'arc');
    view.dispatch({ effects: toggleRaw.of(true) });
    vi.advanceTimersByTime(80);
    expect(count()).toBe('? of 6');
    expect(highlighted()).toHaveLength(6);
    view.dispatch({ effects: toggleRaw.of(false) });
    vi.advanceTimersByTime(80);
    expect(count()).toBe('? of 2');
  });
});

describe('replace in the normal view', () => {
  it('Replace all changes visible text only, as one undo step', () => {
    open(doc);
    type('search', 'arc');
    type('replace', 'Solar');
    press('replaceAll');
    expect(text()).toBe(
      'Defeating targets with <arc Solar damage /> grants <arc Amplified />, see <link the Solar wiki [https://arc.example/arc] />.',
    );
    undo(view);
    expect(text()).toBe(doc);
  });

  it('Replace steps through the same matches', () => {
    open(doc);
    type('search', 'arc');
    type('replace', 'Solar');
    press('replace');
    expect(selected()).toBe('Arc');
    press('replace');
    expect(text()).toContain('<arc Solar damage />');
    expect(selected()).toBe('arc');
    press('replace');
    expect(text()).toContain('<link the Solar wiki [https://arc.example/arc] />');
    press('replace');
    expect(text().match(/Solar/g)).toHaveLength(2);
  });

  it('Replace on a wider selection goes to the match in it first', () => {
    open(doc);
    type('search', 'arc');
    type('replace', 'Solar');
    view.dispatch({ selection: { anchor: 23, head: 38 } });
    press('replace');
    expect(selected()).toBe('Arc');
    expect(text()).toBe(doc);
  });

  it.each([
    ['damage grants', 'hits give', '<arc Arc hits give /> <arc Amplified />'],
    ['Arc damage grants', 'It gives', '<arc It gives /> <arc Amplified />'],
    ['Amplified', '', '<arc Arc damage /> grants '],
  ])('replacing %j by %j keeps tags whole', (find, by, expected) => {
    open('<arc Arc damage /> grants <arc Amplified />');
    type('search', find);
    type('replace', by);
    press('replaceAll');
    expect(text()).toBe(expected);
  });

  it('protects the code that is shown at the caret', () => {
    open(doc, 'caret');
    type('search', 'arc');
    press('next');
    vi.advanceTimersByTime(80);
    expect(count()).toBe('1 of 2');
    type('replace', 'Solar');
    press('replaceAll');
    expect(text()).toContain('<arc Solar damage />');
    expect(findTags(text())).toHaveLength(3);
  });

  it('a selection opens the search on its visible text', () => {
    open('<arc Arc damage /> grants');
    closeSearchPanel(view);
    view.dispatch({ selection: { anchor: 5, head: 25 } });
    openSearchPanel(view);
    expect(getSearchQuery(view.state).search).toBe('Arc damage grants');
  });
});

/** What the editor draws, read from its page: every symbol as one character. */
function drawn() {
  const page = view.contentDOM.cloneNode(true) as HTMLElement;
  for (const icon of page.querySelectorAll('.cm-symbol')) icon.textContent = '\uFFFC';
  return [...page.querySelectorAll('.cm-line')].map((line) => line.textContent).join('\n');
}
/** Each tag's own code, with its text left out. */
const codes = () =>
  findTags(text()).map(
    (tag) => text().slice(tag.from, tag.openTo) + text().slice(tag.closeFrom, tag.to),
  );

describe('Replace all on random tooltips', () => {
  const words = [
    'arc',
    'Arc damage',
    'solar',
    'title',
    'link',
    'bold',
    'pve',
    'https',
    'enhanced',
    '15',
    'e',
  ];
  let seed = 7;
  const pick = <T>(list: readonly T[]): T => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return list[Math.floor((seed / 2147483648) * list.length)]!;
  };
  const shapes = [
    () => pick(words),
    () => pick(words),
    () => `<${pick(['arc', 'solar', 'strand'])} ${pick(words)} ${pick(words)} />`,
    () => `<${pick(['bold', 'exotic', 'pve', 'pvp', 'yellow'])} ${pick(words)} />`,
    () => `<bold ${pick(words)} <arc/> ${pick(words)}`.replace(' <arc/>', '') + ' />',
    () =>
      `<link ${pick(words)} ${pick(words)} [https://arc.example/${pick(['solar', 'title'])}] />`,
    () => `<title ${pick(words)} [Arc damage] />`,
    () => `{{${pick(words)}}{${pick(words)}}}`,
    () => `\${15+2} ${pick(words)}`,
    () => pick(['<arc/>', '<enhanced/>', '<arrow/>', '<primary/>']),
    () => '\n',
  ];

  it.each(['popover', 'caret'] as const)('changes only what is drawn (%s)', (mode) => {
    for (let round = 0; round < 40; round++) {
      const parts = Array.from({ length: 12 }, () => pick(shapes)());
      const before = parts.join(pick([' ', ' ', '']));
      const find = pick([...words, 'arc arc', 'e ', ' s', 'c d']);
      open(before);
      const seen = drawn();
      const tags = codes();
      view.dom.parentElement!.remove();
      view.destroy();
      open(before, mode);
      type('search', find);
      type('replace', 'Qz');
      const shown = seen.toLowerCase().split(find.toLowerCase()).length - 1;
      expect(count(), before).toBe(shown ? `? of ${shown}` : 'No results');
      press('replaceAll');
      const after = text();
      view.dom.parentElement!.remove();
      view.destroy();
      open(after);
      const expected = seen.replace(new RegExp(find, 'gi'), 'Qz');
      expect(drawn(), `${find} in ${before}`).toBe(expected);
      // A tag goes only when a match took all of its text; nothing else of its code changes.
      const left = codes();
      let at = 0;
      for (const code of tags) if (code === left[at]) at++;
      expect(at, `${find} in ${before} => ${after}`).toBe(left.length);
      view.dom.parentElement!.remove();
    }
  });
});
