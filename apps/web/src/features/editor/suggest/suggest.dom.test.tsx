// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest';
import { enhancedMarkupType, type MarkupGlobals } from '@clarity/core';
import { ClarityEditor } from '../ClarityEditor';
import { seedMigratedSnippets } from './snippetTestSupport';
import { suggestState } from './state';
import { MarkupSnippet } from '../../preview/TooltipPreview';
import { documentDefinitions, fuzzyScore, suggestContext, type SuggestItem, suggestItems } from './source';
import { showsBoth } from './SuggestMenu';
import { EditorSelection, EditorState } from '@codemirror/state';
import { recentSuggestions, rememberSuggestion, resetRecentCache } from './recent';
import { corpusUsage } from './usage';
import { numberSource } from '../numbers/model';
import { numberExtension, numberHost } from '../numbers/state';
import { setStops, stopsExtension, stopsField } from './stops';

describe("SuggestMenu", () => {
// A category with base/enhanced markup, so every option is offered (markupScope.ts).
const globals: MarkupGlobals & { allowBaseEnhanced: boolean } = {
  allowBaseEnhanced: true,
  variables: 'var e = 🡅\nvar damage = 25',
  titles: 'title G_refill (\nRefills the magazine.\n)',
};


let host: HTMLDivElement;

let root: Root;

const changes: string[] = [];


beforeEach(() => {
  seedMigratedSnippets();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom has no layout: the caret is "at" a fixed spot on screen.
  vi.spyOn(EditorView.prototype, 'coordsAtPos').mockReturnValue({
    left: 40,
    right: 41,
    top: 100,
    bottom: 116,
  });
  // ...and the editor's scroller spans the screen, so that caret is inside it.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    right: 800,
    top: 0,
    bottom: 600,
    width: 800,
    height: 600,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  changes.length = 0;
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});


const usage = {
  size: 100,
  count: (pattern: RegExp) => (pattern.source.includes('pvp') ? 485 : 7),
};


function mount(doc: string, extra: Partial<Parameters<typeof ClarityEditor>[0]> = {}) {
  act(() =>
    root.render(
      <ClarityEditor
        value={doc}
        lang="en"
        globals={globals}
        usage={usage}
        onChange={(text) => changes.push(text)}
        {...extra}
      />,
    ),
  );
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
  act(() => view.dispatch({ selection: { anchor: view.state.doc.length } }));
  return view;
}

const menu = () => document.body.querySelector<HTMLElement>('[data-suggest-menu]');

const options = () => [...document.body.querySelectorAll<HTMLElement>('[role=option]')];

const selected = () => options().find((option) => option.getAttribute('aria-selected') === 'true');

function press(view: EditorView, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  let handled = false;
  act(() => {
    handled = runScopeHandlers(view, event, 'editor');
  });
  return handled;
}

const type = (view: EditorView, text: string) =>
  act(() => {
    const at = view.state.selection.main.head;
    view.dispatch({
      changes: { from: at, insert: text },
      selection: { anchor: at + text.length },
      userEvent: 'input.type',
    });
  });


describe('typing with an on-screen keyboard', () => {
  /** Every letter as Chrome on Android sends it: a composition of the whole word so far. */
  const compose = (view: EditorView, text: string) => {
    for (const letter of text)
      act(() => {
        const at = view.state.selection.main.head;
        view.dispatch({
          changes: { from: at, insert: letter },
          selection: { anchor: at + 1 },
          userEvent: 'input.type.compose',
        });
      });
  };
  const pointer = (coarse: boolean) =>
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: coarse && query === '(pointer: coarse)',
      addEventListener() {},
      removeEventListener() {},
    }));

  it('opens the menu from a composed < on a touch screen, and takes an option once', () => {
    pointer(true);
    const view = mount('Gains ');
    compose(view, '<so');
    expect(selected()?.textContent).toContain('solar');
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe('Gains <solar/>');
    expect(menu()).toBeNull();
  });

  it('ends the composition before the text changes, so the next key cannot write over it', () => {
    pointer(true);
    const view = mount('Gains ');
    compose(view, '<so');
    // Chrome on Android: the word is composed in the EditContext, which knows only its old place.
    const seen: unknown[] = [];
    const context = {};
    let attached: unknown = context;
    Object.defineProperty(view.contentDOM, 'editContext', {
      configurable: true,
      get: () => attached,
      set: (value) => {
        attached = value;
        seen.push([value, view.state.doc.toString()]);
      },
    });
    // Also when a word was only picked up again, with no letter typed yet.
    vi.spyOn(view, 'compositionStarted', 'get').mockReturnValue(true);
    press(view, 'Enter');
    expect(seen).toEqual([
      [null, 'Gains <so'],
      [context, 'Gains <so'],
    ]);
    expect(view.state.doc.toString()).toBe('Gains <solar/>');
  });

  it('stays quiet for a composition on a computer, which spells another script', () => {
    pointer(false);
    const view = mount('Gains ');
    compose(view, '<so');
    expect(menu()).toBeNull();
  });
});


describe('the suggestion menu', () => {
  it('opens on a typed < and browsing it never touches the document', () => {
    const view = mount('Gains ');
    type(view, '<');
    expect(menu()).not.toBeNull();
    expect(menu()!.parentElement).toBe(document.body); // outside the editor, never in the text flow
    const before = view.state.doc.toString();
    const first = selected()!.textContent;
    press(view, 'ArrowDown');
    press(view, 'ArrowDown');
    expect(selected()!.textContent).not.toBe(first);
    act(() => {
      options()[3]!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(selected()).toBe(options()[3]);
    expect(view.state.doc.toString()).toBe(before);
    expect(view.state.doc.toString()).toBe('Gains <');
    expect(changes).toEqual(['Gains <']); // only the typed character ever reached the page
  });

  it('inserts only on Enter (or Tab, or a click) and Esc closes without inserting', () => {
    const view = mount('Gains ');
    type(view, '<');
    press(view, 'Escape');
    expect(menu()).toBeNull();
    expect(view.state.doc.toString()).toBe('Gains <');

    // Esc dismisses until the next trigger: more typing does not bring it back.
    type(view, 'pv');
    expect(menu()).toBeNull();
    expect(view.state.doc.toString()).toBe('Gains <pv');
  });

  it('Enter inserts the highlighted option in place of the typed word and selects its first stop', () => {
    const view = mount('Gains ');
    type(view, '<');
    type(view, 'pve');
    expect(selected()!.textContent).toContain('<pve />');
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe('Gains <pve value />');
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
      'value',
    );
    expect(menu()).toBeNull();
  });

  it('Enter keeps its usual job when the option would only re-type the finished word', () => {
    const view = mount('x' + String.fromCharCode(10));
    type(view, '#');
    type(view, 'damage');
    expect(selected()!.textContent).toContain('#damage');
    press(view, 'Enter'); // the editor's own newline, not a second #damage
    expect(menu()).toBeNull();
    expect(view.state.doc.toString()).toBe(
      'x' + String.fromCharCode(10) + '#damage' + String.fromCharCode(10),
    );
  });

  it('#e + Enter keeps its usual job where the arrow is offered (VAR-BRACES visual round 2)', () => {
    const NL = String.fromCharCode(10);
    const view = mount('Gains ');
    type(view, '#');
    type(view, 'e');
    expect(options().map((option) => option.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('<enhanced/>')]),
    );
    expect(options().some((option) => /#\{?e\}?(?![a-z$])/.test(option.textContent ?? ''))).toBe(
      false,
    );
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe('Gains #e' + NL);
  });

  it('offers <enhanced/> where the arrow is offered, even without a global e', () => {
    const view = mount('Gains ', { globals: { ...globals, variables: 'var damage = 25' } });
    type(view, '#');
    type(view, 'e');
    expect(options().some((option) => option.textContent?.startsWith('<enhanced/>'))).toBe(true);
    for (
      let i = 0;
      i < options().length && !selected()!.textContent?.startsWith('<enhanced/>');
      i++
    )
      press(view, 'ArrowDown');
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe('Gains <enhanced/>');
  });

  it('Tab walks the stops of a pair snippet', () => {
    const view = mount('');
    act(() => {
      press(view, ' ', { ctrlKey: true, keyCode: 32 });
    });
    expect(menu()).not.toBeNull();
    const index = options().findIndex((option) => option.textContent === 'PvE and PvP values');
    expect(index).toBeGreaterThan(-1);
    act(() => options()[index]!.click());
    expect(view.state.doc.toString()).toBe('<pve ? /> <pvp [?] />');
    const picked = () =>
      view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
    expect(picked()).toBe('?');
    expect(view.state.selection.main.from).toBe('<pve '.length);
    press(view, 'Tab');
    expect(view.state.selection.main.from).toBe('<pve ? /> <pvp ['.length);
    expect(picked()).toBe('?');
    press(view, 'Tab'); // past the last stop: the caret ends after it
    expect(view.state.selection.main.empty).toBe(true);
  });

  it('transforms a selection on Ctrl+Space, with Transforms first', () => {
    const view = mount('Reload 6.5 [5] speed');
    act(() => view.dispatch({ selection: { anchor: 7, head: 14 } }));
    press(view, ' ', { ctrlKey: true, keyCode: 32 });
    const first = options()[0]!;
    expect(first.closest('[role=listbox]')!.querySelector('[role=presentation]')!.textContent).toBe(
      'Transforms',
    );
    expect(first.textContent).toContain('X [Y] to PvE and PvP');
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe('Reload <pve 6.5 /> <pvp [5] /> speed');
  });

  it('shows the rendered line and the corpus usage count in the detail pane only', () => {
    const view = mount('Gains ');
    type(view, '<');
    type(view, 'pvp');
    const detail = document.body.querySelector<HTMLElement>('[data-suggest-detail]')!;
    expect(detail.textContent).toContain('<pvp [value] />');
    expect(detail.querySelector('[data-suggest-usage]')!.textContent).toBe('Used in 485 tooltips');
    expect(detail.textContent).toContain('Gains'); // the line, rendered, with the option applied
    expect(document.body.querySelector('[role=listbox]')!.textContent).not.toMatch(/Used in|485/);
  });

  it('shows both variant results for the inline base/enhanced snippet without editing', () => {
    const view = mount('Gains ', { globals: { ...globals, allowBaseEnhanced: true } });
    press(view, ' ', { ctrlKey: true, keyCode: 32 });
    const index = options().findIndex((option) => option.textContent === 'Base and enhanced text');
    expect(index).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < index; i++) press(view, 'ArrowDown');
    const preview = document.body.querySelector('[data-suggest-detail] [aria-label="Preview"]')!;
    expect(preview.textContent).toMatch(/Base.*Gains base.*Enhanced.*Gains enhanced/s);
    expect(changes).toEqual([]);
  });

  it('inserts native pairs with Enter and walks their two editable arms with Tab', () => {
    const view = mount('Gains ', { globals: { ...globals, allowBaseEnhanced: true } });
    press(view, ' ', { ctrlKey: true, keyCode: 32 });
    const index = options().findIndex((option) => option.textContent === 'Base and enhanced text');
    for (let i = 0; i < index; i++) press(view, 'ArrowDown');
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe('Gains {{base}{enhanced}}');
    const picked = () =>
      view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
    expect(picked()).toBe('base');
    act(() => view.dispatch(view.state.replaceSelection('10')));
    press(view, 'Tab');
    expect(picked()).toBe('enhanced');
    act(() => view.dispatch(view.state.replaceSelection('20')));
    press(view, 'Tab');
    expect(view.state.selection.main.empty).toBe(true);
    expect(view.state.doc.toString()).toBe('Gains {{10}{20}}');
    expect(changes.at(-1)).toBe('Gains {{10}{20}}');
  });

  it('inserting an enhanced section fills the enhanced arrow line', () => {
    const view = mount('Base text.\n\nenh');
    press(view, ' ', { ctrlKey: true, keyCode: 32 });
    const index = options().findIndex((option) => option.textContent === 'Enhanced section');
    expect(index).toBeGreaterThan(-1);
    act(() => options()[index]!.click());
    expect(view.state.doc.toString()).toBe('Base text.\n\nenhanced (\n<enhanced/> \n)');
  });

  it('refuses to insert inside a protected line, says why, and leaves the text alone', () => {
    const view = mount('Gains ${2+ ');
    type(view, '<');
    type(view, 'pve');
    expect(menu()).not.toBeNull();
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe('Gains ${2+ <pve');
    expect(menu()!.querySelector('[role=alert]')!.textContent).toBe(
      'The formula ${2+ has no }. Close it first.',
    );
    // The reason stands in one place, not also as a hover note.
    expect(menu()!.textContent!.split('Close it first')).toHaveLength(2);
    expect(menu()!.querySelector('[title]')).toBeNull();
  });

  it('does not open in a read-only editor or while the editor is blurred', () => {
    const view = mount('Gains ', { readOnly: true });
    type(view, '<');
    expect(menu()).toBeNull();
    expect(suggestState(view.state)).toBeNull();
  });

  it('no longer offers the retired line styles', () => {
    const view = mount('Hello ');
    press(view, ' ', { ctrlKey: true, keyCode: 32 });
    const labels = options().map((option) => option.textContent!);
    expect(labels.some((label) => /<center\/>|<background\/>|<breakSpaces\/>/.test(label))).toBe(
      false,
    );
  });

  it('a menu opened on a bare word closes once the caret leaves that word', () => {
    const view = mount('Gains ');
    press(view, ' ', { ctrlKey: true, keyCode: 32 });
    type(view, 'fo');
    expect(menu()).not.toBeNull();
    type(view, 'o ');
    expect(menu()).toBeNull();
    type(view, 'x');
    press(view, 'Enter'); // a plain newline, not a snippet
    expect(view.state.doc.toString()).toBe('Gains foo x' + String.fromCharCode(10));
  });

  it('closes when the caret leaves the word', () => {
    const view = mount('Gains ');
    type(view, '<');
    expect(menu()).not.toBeNull();
    type(view, ' ');
    expect(menu()).toBeNull();
  });

  it('is no wider than an editor a little narrower than itself', () => {
    const view = mount('Text ');
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(
      new DOMRect(40, 0, 528, 800),
    );
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280);
    press(view, ' ', { ctrlKey: true, keyCode: 32 });
    expect(menu()!.style.maxWidth).toBe('528px');
    expect(menu()!.style.getPropertyValue('--menu-left')).toBe('40px');
  });

  it('never covers a multi-line selection: above, it sits on the first line, not the last', () => {
    const view = mount('First line here\nSecond line here\nThird line here');
    const from = 6;
    const to = view.state.doc.line(3).from + 5;
    // The selection runs from y 300 to y 716 of an 800px editor: no room below its last line.
    vi.mocked(EditorView.prototype.coordsAtPos).mockImplementation((pos: number) =>
      pos === from
        ? { left: 40, right: 41, top: 300, bottom: 316 }
        : { left: 40, right: 41, top: 700, bottom: 716 },
    );
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({
      left: 0,
      right: 800,
      top: 0,
      bottom: 800,
      width: 800,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.stubGlobal('innerHeight', 768);
    act(() => view.dispatch({ selection: { anchor: from, head: to } }));
    press(view, ' ', { ctrlKey: true, keyCode: 32 });
    expect(menu()).not.toBeNull();
    // Hangs above the first selected line (300 - 4), not from the last one (700 - 4).
    expect(menu()!.style.getPropertyValue('--menu-top')).toBe('296px');
    expect(menu()!.style.getPropertyValue('--menu-max')).toBe('288px');
  });

  it('above a selection that starts near the top, sits only as low as its least height needs', () => {
    const view = mount('First line here\nSecond line here\nThird line here');
    const from = 6;
    const to = view.state.doc.line(3).from + 5;
    // The first selected line is 60px from the top: 48px above it, 40px below the last line.
    vi.mocked(EditorView.prototype.coordsAtPos).mockImplementation((pos: number) =>
      pos === from
        ? { left: 40, right: 41, top: 60, bottom: 76 }
        : { left: 40, right: 41, top: 700, bottom: 716 },
    );
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({
      left: 0,
      right: 800,
      top: 0,
      bottom: 800,
      width: 800,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.stubGlobal('innerHeight', 768);
    act(() => view.dispatch({ selection: { anchor: from, head: to } }));
    press(view, ' ', { ctrlKey: true, keyCode: 32 });
    // 120px tall, hanging from 128 (8 edge + 4 gap + 120 + 4 gap down): never over the top edge.
    expect(menu()!.style.getPropertyValue('--menu-top')).toBe('128px');
    expect(menu()!.style.getPropertyValue('--menu-max')).toBe('120px');
  });

  it('below a selection only with room for its least height: else lowered above, off the bar', () => {
    const view = mount('First line here\nSecond line here\nThird line here');
    const from = 6;
    const to = view.state.doc.line(3).from + 5;
    // 48px above the first line, 106px below the last: neither fits 120px.
    vi.mocked(EditorView.prototype.coordsAtPos).mockImplementation((pos: number) =>
      pos === from
        ? { left: 40, right: 41, top: 60, bottom: 76 }
        : { left: 40, right: 41, top: 634, bottom: 650 },
    );
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({
      left: 0,
      right: 800,
      top: 0,
      bottom: 800,
      width: 800,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.stubGlobal('innerHeight', 768);
    act(() => view.dispatch({ selection: { anchor: from, head: to } }));
    press(view, ' ', { ctrlKey: true, keyCode: 32 });
    // Not below (it would run 14px past the bottom edge): above, lowered to 120px of room.
    expect(menu()!.style.getPropertyValue('--menu-top')).toBe('128px');
    expect(menu()!.style.getPropertyValue('--menu-max')).toBe('120px');
  });
});
});

describe("previewVariants", () => {
/**
 * The Ctrl+Space preview of a line: the document's definitions, then the line, drawn once with
 * base and once with enhanced globals (SuggestMenu). Real tooltips from the review (2026-11-28).
 */
// The app's globals carry the arrow as `#e` (PreviewColumn.test.tsx).
const base: MarkupGlobals = { variables: 'var e = 🡅', titles: '' };

const enhanced: MarkupGlobals = { ...base, type: enhancedMarkupType };


let root: ReturnType<typeof createRoot> | undefined;

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});


function drawn(text: string, globals: MarkupGlobals) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  act(() => root?.unmount());
  root = createRoot(host);
  act(() => root!.render(<MarkupSnippet text={text} lang="en" globals={globals} />));
  return host.textContent ?? '';
}


/** The first line's preview, as the popover builds it. */
function preview(doc: string) {
  const line = doc.split('\n')[0]!;
  const definitions = documentDefinitions(doc);
  const text = `${definitions}\n${line}`;
  return {
    both: showsBoth(line, definitions),
    base: drawn(text, base),
    enhanced: drawn(text, enhanced),
  };
}


describe('Ctrl+Space preview of base and enhanced', () => {
  test('a variable redefined in the enhanced section keeps its base value in Base (3708227201)', () => {
    const doc =
      'Being within 15 meters of 3 Enemies grants <enhanced/>${140*#d-100}% increased damage.\n\nvar d = 1\nenhanced (\nvar d = 1.05\n<enhanced/> Damage is increased by a further 5%. (40%<arrow/>47%)\n)';
    const result = preview(doc);
    expect(result.both).toBe(true);
    expect(result.base).toContain('grants 40% increased');
    expect(result.enhanced).toContain('47% increased');
  });

  test('a base variable shadowed only in the section still resolves in Base (25606670)', () => {
    const doc =
      'Reloading loads <enhanced/>${1+#d} additional #plural into the magazine at a time.\n\nvar plural = round\n\nenhanced (\nvar plural = rounds\nvar d = 1\n<enhanced/> Loads in 1 more round at a time.\n)';
    const result = preview(doc);
    expect(result.base).toContain('loads 1 additional round into');
    expect(result.enhanced).toContain('2 additional rounds into');
  });

  test('a section without variables still keeps the arrow out of Base (654512643)', () => {
    const doc =
      "Grants 1 stack of 'Gear Shift' for <enhanced/>${15} seconds.\n\nenhanced (\n<enhanced/> Buff duration is increased.\n)";
    const result = preview(doc);
    expect(result.base).toBe("Grants 1 stack of 'Gear Shift' for 15 seconds.");
    expect(result.enhanced).toBe("Grants 1 stack of 'Gear Shift' for 🡅15 seconds.");
  });

  test('a definition after the enhanced section wins in both previews', () => {
    const doc = 'Lasts <enhanced/>${7+#{d}} seconds.\nenhanced (\nvar d = 1\n)\nvar d = 0';
    const result = preview(doc);
    expect(result.base).toBe('Lasts 7 seconds.');
    expect(result.enhanced).toBe('Lasts 🡅7 seconds.');
  });

  test('a pair whose base arm holds a braced variable previews both', () => {
    const result = preview('Loads {{#{rounds} rounds}{3 rounds}}.\n\nvar rounds = 2');
    expect(result.both).toBe(true);
    expect(result.base).toContain('Loads 2 rounds.');
    expect(result.enhanced).toContain('Loads 3 rounds.');
  });
});
});

describe("source", () => {
beforeEach(seedMigratedSnippets);


// A category with base/enhanced markup, so every option is offered (markupScope.ts).
const globals: MarkupGlobals & { allowBaseEnhanced: boolean } = {
  allowBaseEnhanced: true,
  variables: 'var damage = 25',
  titles: 'title G_refill (\nRefills the magazine.\n)',
};


function at(doc: string, anchor = doc.length, head = anchor) {
  return EditorState.create({ doc, selection: { anchor, head } });
}

function menu(doc: string, explicit = true, anchor?: number, head?: number, recent: string[] = []) {
  const state = at(doc, anchor, head);
  const context = suggestContext(state, explicit);
  return context ? { context, items: suggestItems(context, state, globals, recent) } : null;
}

const labels = (items: SuggestItem[], category?: string) =>
  items.filter((item) => !category || item.category === category).map((item) => item.label);


test('lists five unused numbers plus more, and digit queries include used identities', () => {
  const source = numberSource('Values 10, 20, 30, 40, 50, 60, 70.', undefined, 'de');
  const state = (doc: string) =>
    EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [numberHost.of({ source, lang: 'de' }), numberExtension()],
    });
  const idle = state('#{=1} ');
  const items = suggestItems(suggestContext(idle, true)!, idle, globals, []).filter(
    (item) => item.category === 'Numbers',
  );
  expect(items.map((item) => item.label)).toEqual(['20', '30', '40', '50', '60', '1 more']);
  const query = state('#{=1} 10');
  expect(
    suggestItems(suggestContext(query, true)!, query, globals, []).find(
      (item) => item.numberId === 1,
    )?.label,
  ).toBe('10');
});


describe('what the menu would replace', () => {
  test.each([
    ['<so', 'tag', 'so', 0],
    ['Gains #da', 'variable', 'da', 'Gains '.length],
    ['<title More [De', 'title-name', 'De', '<title More ['.length],
    ['import ', 'import-name', '', 'import '.length],
    ['import main from 4', 'import-source', '4', 'import main from '.length],
  ])('%s is a %s context', (doc, kind, query, from) => {
    const found = menu(doc, false)!;
    expect(found.context).toMatchObject({ kind, query, from });
  });
  test('a bare word only opens on request', () => {
    expect(menu('Gains sta', false)).toBeNull();
    expect(menu('Gains sta', true)?.context).toMatchObject({ kind: 'word', query: 'sta' });
  });
  test('a selection only opens on request and is what gets replaced', () => {
    expect(menu('6.5 [5]', false, 0, 7)).toBeNull();
    expect(menu('6.5 [5]', true, 0, 7)?.context).toMatchObject({
      kind: 'selection',
      from: 0,
      to: 7,
      selection: '6.5 [5]',
    });
  });
});


describe('options', () => {
  test('typed globals come from the document and the globals, by name', () => {
    expect(labels(menu('var local = 1\n#lo', false)!.items)).toContain('#local');
    expect(labels(menu('#da', false)!.items)).toContain('#damage');
    expect(labels(menu('<title More [Re', false)!.items)).toContain('G_refill');
  });

  test('"<pv" offers separate PvE and PvP tags next to the pair preset', () => {
    const found = menu('<pv', false)!;
    expect(labels(found.items, 'Tags')).toEqual(expect.arrayContaining(['<pve />', '<pvp />']));
    expect(labels(found.items, 'Snippets')).toContain('PvE and PvP values');
    expect(found.items[0]!.category).toBe('Tags');
  });

  test('no option anywhere offers a table', () => {
    const all = menu('', true)!.items;
    expect(all.length).toBeGreaterThan(30);
    for (const item of all)
      expect(`${item.id} ${item.label} ${item.insert}`).not.toMatch(/table|<\$>/i);
  });

  test('the enhanced section is offered on a free line and carries the enhanced arrow', () => {
    const free = menu('enh', true)!;
    const block = free.items.find((item) => item.id === 'snippet:enhanced-block')!;
    expect(block.insert).toContain('\n<enhanced/> ');
    expect(block.preview).toContain('enhanced (');
    // Not in the middle of a sentence, where a multi-line declaration cannot go.
    expect(
      menu('Gains enh', true)!.items.some((item) => item.id === 'snippet:enhanced-block'),
    ).toBe(false);
  });

  test('a selection lists Transforms first, then snippets that wrap or take it as a value', () => {
    const found = menu('6.5 [5]', true, 0, 7)!;
    expect(found.items[0]).toMatchObject({
      category: 'Transforms',
      insert: '<pve 6.5 /> <pvp [5] />',
      from: 0,
      to: 7,
    });
    const categories = [...new Set(found.items.map((item) => item.category))];
    expect(categories[0]).toBe('Transforms');
    expect(found.items.find((item) => item.id === 'tag:exotic')!.insert).toBe('<exotic 6.5 [5] />');
    // Block declarations and Globals do not apply to a selection.
    expect(categories).not.toContain('Globals');
    expect(found.items.some((item) => item.id === 'snippet:decl-var')).toBe(false);
  });

  test('"XX [YY]" with the owner example becomes the PvE/PvP pair', () => {
    const found = menu('XX [YY]', true, 0, 7)!;
    // Not numeric, so there is no transform; the pair snippet still takes it as its first value.
    expect(found.items.some((item) => item.category === 'Transforms')).toBe(false);
    expect(found.items.find((item) => item.id === 'snippet:pair')!.insert).toBe(
      '<pve XX [YY] /> <pvp [?] />',
    );
  });

  test('an icon goes in front of a selection without replacing it; an element icon tags it', () => {
    const found = menu('Solar', true, 0, 5)!;
    const icon = found.items.find((item) => item.id === 'icon:primary')!;
    expect(icon).toMatchObject({ from: 0, to: 0, insert: '<primary/>' });
    expect(found.items.find((item) => item.id === 'icon:solar')).toMatchObject({
      from: 0,
      to: 5,
      insert: '<solar Solar />',
      hint: 'wrap',
    });
    expect(found.items.find((item) => item.id === 'transform:element-icon')!.insert).toBe(
      '<solar/>Solar',
    );
    // The element wraps come before the tags (shown without scrolling), and lead the symbols;
    // Enter still takes what it took before (the first transform or snippet).
    const ids = found.items.map((item) => item.id);
    const firstWrap = found.items.findIndex((item) => item.wrap);
    expect(firstWrap).toBeLessThan(ids.findIndex((id) => id.startsWith('tag:')));
    expect(firstWrap).toBeLessThan(ids.indexOf('icon:primary'));
    expect(found.items[0].wrap).toBeFalsy();
  });

  test('each option previews the line as it will read, with its insert applied', () => {
    const found = menu('Reload speed <pv', false)!;
    const tag = found.items.find((item) => item.id === 'tag:pve')!;
    expect(tag.preview).toBe('Reload speed <pve value />');
    // A declaration shows nothing, so it has no rendered preview.
    expect(
      menu('var', true)!.items.find((item) => item.id === 'snippet:decl-var')!.preview,
    ).toBeNull();
  });

  test('every option that counts uses has a usage pattern', () => {
    const all = menu('', true)!.items.filter((item) => item.category !== 'Globals');
    for (const item of all) expect(item.usage, item.id).toBeInstanceOf(RegExp);
  });
});


describe('ranking', () => {
  test('prefix beats word start beats substring beats subsequence', () => {
    const scores = ['pve', 'a pve', 'xpve', 'pxvxe'].map((text) => fuzzyScore(text, 'pve')!);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(fuzzyScore('solar', 'sx')).toBeNull();
    expect(fuzzyScore('anything', '')).toBe(0);
  });

  test('document variables and global variables are separate categories', () => {
    const doc = 'var local = 5' + String.fromCharCode(10) + 'Gains #';
    const state = at(doc, doc.length);
    const context = suggestContext(state, true)!;
    const items = suggestItems(context, state, globals);
    const variables = items
      .filter((item) => item.category === 'Variables')
      .map((item) => item.label);
    const global = items.filter((item) => item.category === 'Globals').map((item) => item.label);
    expect(variables).toEqual(['#local']);
    expect(global).toContain('#damage');
    expect(global).not.toContain('#local');
    expect(items.findIndex((item) => item.category === 'Variables')).toBeLessThan(
      items.findIndex((item) => item.category === 'Globals'),
    );
  });

  test('the retired markup options are not suggested, but still parse', () => {
    const ids = menu('', true)!.items.map((item) => item.id);
    for (const id of [
      'snippet:stack-list',
      'snippet:decl-catalyst',
      'snippet:decl-exotic-perk',
      'style:center',
      'style:background',
      'style:breakSpaces',
      'tag:center',
      'tag:background',
      'tag:blue',
      'tag:green',
      'tag:purple',
    ])
      expect(ids, id).not.toContain(id);
    expect(ids).toEqual(expect.arrayContaining(['style:bold', 'tag:exotic', 'tag:bold']));
  });

  test('recently used options come first when nothing is typed', () => {
    const fresh = menu('', true)!.items.filter((item) => item.category === 'Snippets');
    const pinned = menu('', true, undefined, undefined, ['snippet:enhanced-block'])!.items.filter(
      (item) => item.category === 'Snippets',
    );
    expect(fresh[0]!.id).not.toBe('snippet:enhanced-block');
    expect(pinned[0]!.id).toBe('snippet:enhanced-block');
  });

  test('the category holding the best match leads when something is typed', () => {
    expect(menu('<sol', false)!.items[0]!.category).toBe('Symbols');
    expect(menu('<exo', false)!.items[0]!.category).toBe('Tags');
  });
});


describe('recents and usage', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    });
    resetRecentCache();
  });
  afterEach(() => vi.unstubAllGlobals());
  test('recents persist per device, newest first, without duplicates, and survive bad data', () => {
    rememberSuggestion('a');
    rememberSuggestion('b');
    rememberSuggestion('a');
    expect(recentSuggestions()).toEqual(['a', 'b']);
    resetRecentCache();
    expect(recentSuggestions()).toEqual(['a', 'b']);
    localStorage.setItem('clarity-suggest-recent:v1', '{"nope":1}');
    resetRecentCache();
    expect(recentSuggestions()).toEqual([]);
  });

  test('usage counts tooltips (not occurrences) from saved English text, once per pattern', () => {
    const tooltip = (en?: string) =>
      ({ text: en === undefined ? {} : { en: { text: en } } }) as never;
    const corpus = corpusUsage({
      '1': tooltip('<pve 1 /> <pvp [2] /> and <pve 3 /> <pvp [4] />'),
      '2': tooltip('<pve 5 />'),
      '3': tooltip(),
    });
    expect(corpus.size).toBe(2);
    expect(corpus.count(/<pve /g)).toBe(2);
    expect(corpus.count(/<pve [^<>]*\/>\s*<pvp /)).toBe(1);
    expect(corpus.count(/<pve /g)).toBe(2);
  });
});


describe('documentDefinitions', () => {
  test('keeps a variable declared in an enhanced section inside one', () => {
    const text = 'var a = 1\nUp ↑${50-#d}%\n\nenhanced (\nvar d = 10\n<enhanced/> More.\n)';
    expect(documentDefinitions(text)).toBe('var a = 1\nenhanced (\nvar d = 10\n)');
  });
});


describe('suggestContext inEnhanced', () => {
  const at = (doc: string, anchor: number) =>
    suggestContext(EditorState.create({ doc, selection: { anchor } }), true)?.inEnhanced;
  test('is set only for a line inside an enhanced section', () => {
    const doc = 'Base line\n\nenhanced (\nvar d = 1\nMore text\n)\nAfter';
    expect(at(doc, 3)).toBe(false);
    expect(at(doc, doc.indexOf('More') + 2)).toBe(true);
    expect(at(doc, doc.indexOf('After') + 2)).toBe(false);
  });
});
});

describe("stops", () => {
// `<pve 1 /> <pvp [2] />`: two stops inside the snippet; the snippet ends after `/>`.
const text = '<pve 1 /> <pvp [2] />';

const first = { from: 5, to: 6 },
  second = { from: 16, to: 17 };


let view: EditorView | undefined;

afterEach(() => {
  view?.destroy();
  view = undefined;
  vi.unstubAllGlobals();
});


function start(coarse: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: coarse && query === '(pointer: coarse)',
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }));
  view = new EditorView({
    state: EditorState.create({ doc: text, extensions: stopsExtension() }),
    parent: document.body.appendChild(document.createElement('div')),
  });
  view.dispatch({
    selection: EditorSelection.range(first.from, first.to),
    effects: setStops.of({ ranges: [first, second], end: text.length }),
  });
  return view;
}

const press = (view: EditorView, key: string, shiftKey = false) =>
  runScopeHandlers(view, new KeyboardEvent('keydown', { key, shiftKey }), 'editor');

const hint = (view: EditorView) => view.contentDOM.getAttribute('enterkeyhint');

const selected = (view: EditorView) => {
  const { from, to } = view.state.selection.main;
  return { from, to };
};


it('on touch, Enter steps to the next field, then ends after the snippet', () => {
  const view = start(true);
  expect(hint(view)).toBe('next');
  expect(press(view, 'Enter')).toBe(true);
  expect(selected(view)).toEqual(second);
  expect(hint(view)).toBe('done');
  expect(press(view, 'Enter')).toBe(true);
  expect(selected(view)).toEqual({ from: text.length, to: text.length });
  expect(view.state.field(stopsField)).toBeNull();
  expect(hint(view)).toBeNull();
  expect(view.state.doc.toString()).toBe(text);
  // Outside a session Enter keeps its usual job.
  expect(press(view, 'Enter')).toBe(false);
});


it('a tap into the last field reads done, and Enter then finishes after the snippet', () => {
  const view = start(true);
  view.dispatch({ selection: EditorSelection.cursor(second.from + 1) });
  expect(hint(view)).toBe('done');
  expect(press(view, 'Enter')).toBe(true);
  expect(selected(view)).toEqual({ from: text.length, to: text.length });
  expect(hint(view)).toBeNull();
});


it('Tab steps on from a field reached by a click', () => {
  const view = start(false);
  view.dispatch({ selection: EditorSelection.cursor(second.from) });
  press(view, 'Tab', true);
  expect(selected(view)).toEqual(first);
});


it('the snippet end follows edits inside the fields', () => {
  const view = start(true);
  view.dispatch({ changes: { from: first.from, to: first.to, insert: '12' } });
  press(view, 'Enter');
  press(view, 'Enter');
  expect(view.state.selection.main.head).toBe(text.length + 1);
});


it('on desktop, Enter is untouched and Tab still steps and finishes at the last field', () => {
  const view = start(false);
  expect(press(view, 'Enter')).toBe(false);
  expect(selected(view)).toEqual(first);
  expect(press(view, 'Tab')).toBe(true);
  expect(selected(view)).toEqual(second);
  expect(press(view, 'Tab', true)).toBe(true);
  expect(selected(view)).toEqual(first);
  press(view, 'Tab');
  press(view, 'Tab');
  expect(selected(view)).toEqual({ from: second.to, to: second.to });
  expect(view.state.field(stopsField)).toBeNull();
});
});
