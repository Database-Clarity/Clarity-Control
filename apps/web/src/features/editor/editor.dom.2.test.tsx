// @vitest-environment jsdom
import { act, useLayoutEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { history, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest';
import type { MarkupGlobals } from '@clarity/core';
import { ClarityEditor } from './ClarityEditor';
import { useSettingsStore } from '../../stores/settings';
import { pinTag, toggleRawView } from './symbols';
import { EditorState } from '@codemirror/state';
import { closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext, search, searchPanelOpen, SearchQuery, setSearchQuery } from '@codemirror/search';
import { readSearchMemory, resetSearchMemory } from './searchMemory';
import { guardNativeSelection, nativeSelectionMatches, nativeTouchSelection } from './selectedText';

describe("retired", () => {
const globals: MarkupGlobals = { variables: '', titles: '' };

// The two retired tags of tooltip 2799418574 (Rites of Ember), with a current exotic beside them.
const rites =
  "Daybreak.\n\n<blue Solar Fulmination /> from the <blue Hunter's Journal Artifact /> doubles <exotic it />.";

const clean = 'Daybreak.\n\n<exotic it /> and <bold this />.';


let host: HTMLDivElement;

let root: Root;

let latest = '';


beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useSettingsStore.getState().update({ symbolReveal: 'popover' });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});


/** The editor as the page holds it: the text is state, and tooltips are stepped by swapping it. */
function Harness({ first, second }: { first: string; second?: string }) {
  const [step, setStep] = useState(0);
  const [text, setText] = useState(first);
  return (
    <>
      <button
        data-step
        onClick={() => {
          setStep(1);
          setText(second ?? '');
        }}
      >
        next
      </button>
      <ClarityEditor
        key={step}
        value={text}
        lang="en"
        globals={globals}
        tooltipHash={step + 10}
        onChange={(next) => {
          latest = next;
          setText(next);
        }}
      />
    </>
  );
}


const mount = (first: string, second?: string) => {
  latest = first;
  act(() => root.render(<Harness first={first} second={second} />));
};

const q = <T extends HTMLElement = HTMLElement>(selector: string) =>
  host.querySelector<T>(selector);

const click = (element: HTMLElement | null) => act(() => element!.click());

const view = () => EditorView.findFromDOM(q('.cm-editor')!)!;

const doc = () => view().state.doc.toString();

const status = () => q('[data-status-retired]');

const panel = () => q('#editor-panel-retired');

const fixes = (id: string) => [...host.querySelectorAll<HTMLElement>(`[data-retired-fix="${id}"]`)];


describe('retired markup in the editor', () => {
  it('fixes yellow and hidden export spellings in one click, with undo', () => {
    const old = '<yellow Gjallarhorn />\nexport hidden Bonus (\nText\n)';
    mount(old);
    click(status());
    click(fixes('rename-exotic')[0]!);
    expect(doc()).toContain('<exotic Gjallarhorn />');
    click(fixes('plain-export')[0]!);
    expect(doc()).toBe('<exotic Gjallarhorn />\nexport Bonus (\nText\n)');
    expect(status()).toBeNull();
    act(() => { undo(view()); });
    expect(doc()).toContain('export hidden Bonus');
  });
  it('shows the status item and wavy marks only while retired markup is in the text', () => {
    mount(rites);
    expect(status()?.textContent).toContain('2');
    expect(status()?.getAttribute('aria-label')).toBe('2 retired markup');
    const marks = [...host.querySelectorAll('.clarity-validation-retired')];
    expect(marks.map((mark) => mark.textContent).join('')).toContain('Solar Fulmination');
    expect(host.querySelector('.cm-content')?.textContent).not.toContain('<blue');
    // Exotic is never flagged.
    expect(marks.some((mark) => mark.textContent === 'it')).toBe(false);
  });

  it('never shows the item for clean text, and the markup issue count still counts the warning', () => {
    mount(clean);
    expect(status()).toBeNull();
    expect(q('.clarity-validation-retired')).toBeNull();
    act(() => root.render(<Harness first={rites} />));
  });

  it('lists each occurrence with the fixes in order and closes with Escape, returning focus', () => {
    mount(rites);
    click(status());
    expect(panel()).not.toBeNull();
    expect(status()?.getAttribute('aria-expanded')).toBe('true');
    const items = [...host.querySelectorAll('[data-retired-item]')];
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toContain('Line 3');
    expect(items[0]!.textContent).toContain('<blue Solar Fulmination />');
    expect(items[1]!.textContent).toContain("<blue Hunter's Journal Artifact />");
    const labels = [...items[0]!.querySelectorAll('button')].map((button) => button.textContent);
    expect(labels).toEqual(['Remove tag (keep the text)']);
    expect(q('[data-retired-all]')?.textContent).toBe('Fix all (2)');
    act(() => {
      q('.cm-content')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(panel()).toBeNull();
  });

  it('closing a panel opened with the caret in the text returns focus to the text', () => {
    mount(rites);
    act(() => view().focus());
    click(status());
    expect(panel()).not.toBeNull();
    click(q('#editor-panel-retired button[aria-label^="Close"]'));
    expect(panel()).toBeNull();
    expect(view().hasFocus).toBe(true);
  });

  it('closing the retired panel never calls the editor focus itself (a phone tap must not raise the keyboard)', () => {
    mount(rites);
    const focus = vi.spyOn(EditorView.prototype, 'focus');
    click(status());
    click(q('#editor-panel-retired button[aria-label^="Close"]'));
    expect(panel()).toBeNull();
    expect(focus).not.toHaveBeenCalled();
    focus.mockRestore();
  });

  it('cuts a long tag with an ellipsis and keeps the whole text as the title', () => {
    const long = `<blue ${'word '.repeat(20)}/>`;
    mount(long);
    click(status());
    const code = q('[data-retired-item] code')!;
    expect(code.textContent!.length).toBeLessThanOrEqual(40);
    expect(code.textContent).toMatch(/…$/);
    expect(code.getAttribute('title')).toBe(long);
  });

  it('fixes one form, updates the flag, and one undo restores the text', () => {
    mount(rites);
    click(status());
    click(fixes('remove-tag')[0]!);
    expect(doc()).toBe(
      "Daybreak.\n\nSolar Fulmination from the <blue Hunter's Journal Artifact /> doubles <exotic it />.",
    );
    expect(latest).toBe(doc());
    expect(status()?.getAttribute('aria-label')).toBe('1 retired markup');
    expect(host.querySelectorAll('[data-retired-item]')).toHaveLength(1);
    click(fixes('remove-tag')[0]!);
    expect(doc()).toContain("Hunter's Journal Artifact");
    expect(status()).toBeNull();
    expect(panel()).toBeNull();
    act(() => {
      undo(view());
    });
    expect(doc()).toContain("<blue Hunter's Journal Artifact />");
    act(() => {
      undo(view());
    });
    expect(doc()).toBe(rites);
    expect(status()?.getAttribute('aria-label')).toBe('2 retired markup');
  });

  it('Fix all clears the text in one step, once, and one undo brings it all back', () => {
    mount(rites);
    click(status());
    click(q('[data-retired-all]'));
    expect(doc()).toBe(
      "Daybreak.\n\nSolar Fulmination from the Hunter's Journal Artifact doubles <exotic it />.",
    );
    expect(status()).toBeNull();
    expect(q('[data-retired-all]')).toBeNull();
    act(() => {
      undo(view());
    });
    expect(doc()).toBe(rites);
  });

  it('previews a structural fix before applying it, and Cancel changes nothing', () => {
    const text = 'Before\n< table >\n|only catalyst text\n<$>\nAfter';
    mount(text);
    click(status());
    const remove = fixes('rows-to-lines')[0]!;
    expect(q('[data-retired-all]')).toBeNull();
    click(remove);
    expect(doc()).toBe(text);
    const preview = q('[data-retired-preview]')!;
    expect(preview.textContent).toContain('only catalyst text');
    click([...preview.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!);
    expect(q('[data-retired-preview]')).toBeNull();
    // Keyboard focus is not lost: Cancel hands it back to the button that opened the preview.
    expect(document.activeElement).toBe(remove);
    expect(doc()).toBe(text);
    click(fixes('rows-to-lines')[0]!);
    expect(q('[data-retired-preview]')?.textContent).toContain('only catalyst text');
    click(q('[data-retired-apply]'));
    expect(doc()).toBe('Before\nonly catalyst text\nAfter');
    expect(status()).toBeNull();
    act(() => {
      undo(view());
    });
    expect(doc()).toBe(text);
  });

  it('shows refusal reasons and skipped counts before and after Fix all, with one undo', () => {
    const text = '<blue-x />\n<green good />';
    mount(text);
    click(status());
    expect(panel()?.textContent).toContain('Fix by hand:');
    expect(panel()?.textContent).toContain('1 skipped');
    click(q('[data-retired-all]'));
    expect(doc()).toBe('<blue-x />\ngood');
    expect(panel()?.textContent).toContain('1 skipped');
    expect(q('[data-retired-all]')).toBeNull();
    act(() => { undo(view()); });
    expect(doc()).toBe(text);
    expect(q('[data-retired-all]')).not.toBeNull();
  });

  it('stepping to another tooltip updates the flag and closes a panel that has nothing to show', () => {
    mount(rites, clean);
    click(status());
    expect(panel()).not.toBeNull();
    click(q('[data-step]'));
    expect(status()).toBeNull();
    expect(panel()).toBeNull();
    expect(q('.clarity-validation-retired')).toBeNull();
  });

  it('keeps the flag in the raw view and the symbol view', () => {
    mount(rites);
    act(() => {
      toggleRawView(view());
    });
    expect(host.querySelector('.cm-content')?.textContent).toContain('<blue Solar Fulmination />');
    expect(status()?.getAttribute('aria-label')).toBe('2 retired markup');
    expect(q('.clarity-validation-retired')).not.toBeNull();
    act(() => {
      toggleRawView(view());
    });
    expect(host.querySelector('.cm-content')?.textContent).not.toContain('<blue');
    expect(status()).not.toBeNull();
  });
});


describe('the colour-tag popover on a retired tag', () => {
  const text = 'x <blue ab /> y <exotic cd /> z';
  const key = (init: KeyboardEventInit) =>
    runScopeHandlers(
      view(),
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
      'editor',
    );
  const pin = (at: number) =>
    act(() =>
      view().dispatch({ selection: { anchor: at, head: at + 2 }, effects: pinTag.of(true) }),
    );
  const buttons = () =>
    [...host.querySelectorAll<HTMLElement>('.cm-symbol-fix')].map((button) => button.textContent);

  it('offers the same verified fixes as the status bar, and only for a retired colour', () => {
    mount(text);
    pin(text.indexOf('cd'));
    expect(buttons()).toEqual([]);
    pin(text.indexOf('ab'));
    expect(host.querySelector('.cm-symbol-retired')?.textContent).toBe('Retired');
    expect(buttons()).toEqual(['Remove tag (keep the text)']);
  });

  it('refuses Change to Exotic with the verification reason', () => {
    mount(text);
    pin(text.indexOf('ab'));
    expect(host.querySelector('.cm-symbol-popover')?.textContent).toContain('Fix by hand: Change to Exotic');
    expect(doc()).toBe(text);
    expect(buttons()).toEqual(['Remove tag (keep the text)']);
  });

  it('Remove tag keeps the text, and Backspace still does the same', () => {
    mount(text);
    pin(text.indexOf('ab'));
    click(host.querySelectorAll<HTMLElement>('.cm-symbol-fix')[0]!);
    expect(doc()).toBe('x ab y <exotic cd /> z');
  });

  it('Backspace on the pinned retired tag removes it the same way', () => {
    mount(text);
    pin(text.indexOf('ab'));
    act(() => {
      key({ key: 'Backspace' });
    });
    expect(doc()).toBe('x ab y <exotic cd /> z');
  });

  it('hover only hints (the popover cannot be reached by the pointer); a read-only editor offers no fix', () => {
    mount(text);
    const tint = host.querySelector<HTMLElement>('.cm-tint-blue')!;
    vi.spyOn(view(), 'posAtCoords').mockReturnValue(text.indexOf('ab'));
    act(() => {
      tint.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(host.querySelector('.cm-symbol-hint')?.textContent).toBe('Alt+click to fix');
    expect(buttons()).toEqual([]);
  });
});
});

describe("search", () => {
test.each([false, true])('search and replace obey read-only: %s', (readOnly) => {
  const view = new EditorView({
    state: EditorState.create({
      doc: 'cat cat',
      extensions: [history(), search(), EditorState.readOnly.of(readOnly)],
    }),
  });
  try {
    view.dispatch({
      effects: setSearchQuery.of(new SearchQuery({ search: 'cat', replace: 'dog' })),
    });
    expect(findNext(view)).toBe(true);
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
      'cat',
    );
    findNext(view);
    expect(view.state.selection.main.from).toBe(4);
    findPrevious(view);
    expect(view.state.selection.main.from).toBe(0);
    replaceNext(view);
    if (readOnly) {
      replaceAll(view);
      expect(view.state.doc.toString()).toBe('cat cat');
    } else {
      expect(view.state.doc.toString()).toBe('dog cat');
      replaceAll(view);
      expect(view.state.doc.toString()).toBe('dog dog');
      undo(view);
      expect(view.state.doc.toString()).toBe('dog cat');
    }
  } finally {
    view.destroy();
  }
});
});

describe("searchMemory", () => {
const globals = { variables: '', titles: '' };

let host: HTMLDivElement;

let root: Root;


beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  resetSearchMemory();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetSearchMemory();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});


function render(value: string, tooltipHash?: number, definitions = globals) {
  act(() =>
    root.render(
      <ClarityEditor
        value={value}
        lang="en"
        tooltipHash={tooltipHash}
        globals={definitions}
        onChange={() => {}}
      />,
    ),
  );
  return EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
}


describe('find and replace persistence', () => {
  it('loads an unedited item with a single transaction and retains its view plugins', () => {
    const view = render('Previous item', 10);
    const update = vi.spyOn(view, 'update');
    const next = render('Newest item', 20);
    expect(next).toBe(view);
    expect(update).toHaveBeenCalledOnce();
    expect(update.mock.calls[0][0]).toHaveLength(1);
    expect(update.mock.calls[0][0][0].reconfigured).toBe(false);
    expect(view.state.doc.toString()).toBe('Newest item');
  });
  it('keeps live documents mounted while postponing caret movement until stepping ends', () => {
    const changed = vi.fn();
    const show = (value: string, hash: number, stepping: boolean) =>
      act(() =>
        root.render(
          <ClarityEditor
            value={value}
            tooltipHash={hash}
            lang="en"
            globals={globals}
            onChange={changed}
            stepping={stepping}
            markupRow
          />,
        ),
      );
    show('Previous item', 10, false);
    const editorDOM = host.querySelector<HTMLElement>('.cm-editor')!;
    const view = EditorView.findFromDOM(editorDOM)!;
    const toolbar = host.querySelector('[data-markup-row]');
    act(() => view.focus());
    show('Newest item', 20, true);
    expect(host.querySelector('.cm-editor')).toBe(editorDOM);
    expect(host.querySelector('[data-markup-row]')).toBe(toolbar);
    expect(view.state.doc.toString()).toBe('Newest item');
    expect(view.hasFocus).toBe(true);
    expect(changed).not.toHaveBeenCalled();
    const dispatch = vi.spyOn(view, 'dispatch');
    show('Newest item', 20, false);
    expect(dispatch).not.toHaveBeenCalled();
    expect(view.state.selection.main.head).toBe(0);
    expect(view.hasFocus).toBe(true);
    expect(changed).not.toHaveBeenCalled();
  });
  it('commits the landed document before layout observers can see the resumed editor', () => {
    const snapshots: string[] = [];
    const changed = vi.fn();
    function Probe({
      hash,
      value,
      suspended = false,
    }: {
      hash: number;
      value: string;
      suspended?: boolean;
    }) {
      useLayoutEffect(() => {
        if (!suspended) snapshots.push(host.querySelector('.cm-content')?.textContent ?? '');
      }, [hash, suspended]);
      return (
        <ClarityEditor
          value={value}
          lang="en"
          tooltipHash={hash}
          globals={globals}
          onChange={changed}
          suspended={suspended}
        />
      );
    }
    act(() => root.render(<Probe hash={10} value="Previous item" />));
    act(() => root.render(<Probe hash={10} value="Previous item" suspended />));
    snapshots.length = 0;
    act(() => root.render(<Probe hash={20} value="Landed item" />));
    expect(snapshots).toEqual(['Landed item']);
    expect(changed).not.toHaveBeenCalled();
  });
  it('does not take focus back from another control after a burst', () => {
    const view = render('one', 10);
    const show = (suspended: boolean) =>
      act(() =>
        root.render(
          <ClarityEditor
            value="one"
            lang="en"
            tooltipHash={10}
            globals={globals}
            onChange={() => {}}
            suspended={suspended}
          />,
        ),
      );
    act(() => view.focus());
    show(true);
    const control = document.createElement('button');
    document.body.append(control);
    control.focus();
    show(false);
    expect(document.activeElement).toBe(control);
    control.remove();
  });

  it('does not create an editor for an initially suspended route', () => {
    const show = (suspended: boolean, value: string) =>
      act(() =>
        root.render(
          <ClarityEditor
            value={value}
            lang="en"
            tooltipHash={20}
            globals={globals}
            onChange={() => {}}
            suspended={suspended}
          />,
        ),
      );
    show(true, 'Skipped');
    expect(host.querySelector('.cm-editor')).toBeNull();
    show(false, 'Landed');
    const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
    expect(view.state.doc.toString()).toBe('Landed');
    expect(undoDepth(view.state)).toBe(0);
  });

  it('detaches the editor through a selection burst without losing its state', () => {
    const view = render('one', 10);
    act(() => view.dispatch({ changes: { from: 3, insert: ' cat' }, selection: { anchor: 7 } }));
    const show = (suspended: boolean) =>
      act(() =>
        root.render(
          <ClarityEditor
            value="one cat"
            lang="en"
            tooltipHash={10}
            globals={globals}
            onChange={() => {}}
            suspended={suspended}
          />,
        ),
      );
    show(true);
    expect(host.querySelector('.cm-editor')).toBeNull();
    expect(view.dom.isConnected).toBe(false);
    show(false);
    expect(EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)).toBe(view);
    expect(view.state.doc.toString()).toBe('one cat');
    expect(view.state.selection.main.head).toBe(7);
    expect(undoDepth(view.state)).toBe(1);
  });

  it('uses fresh import diagnostics when typing an import after unrelated snapshot edits', () => {
    const first = { ...globals, imports: { 42: '#missing' } };
    const next = { ...globals, imports: { 42: 'resolved' } };
    const view = render('plain', 10, first);
    render('plain', 10, next);
    act(() => view.dispatch({ changes: { from: 0, to: 5, insert: 'import main from 42' } }));
    render('import main from 42', 10, next);
    expect(view.dom.querySelector('.clarity-validation-warning')).toBeNull();
  });

  it('updates imported title diagnostics even while the document itself has no import', () => {
    const titles = 'title Detail (\nimport main from 42\n)';
    const first = { variables: '', titles, imports: { 42: '#missing' } };
    const next = { variables: '', titles, imports: { 42: 'resolved' } };
    const view = render('<title Label [Detail] />', 10, first);
    expect(view.dom.querySelector('.clarity-validation-warning')).not.toBeNull();
    render('<title Label [Detail] />', 10, next);
    expect(view.dom.querySelector('.clarity-validation-warning')).toBeNull();
  });
  it('reuses the view but resets undo and selection when another tooltip has identical text', () => {
    const view = render('one', 10);
    act(() => view.dispatch({ changes: { from: 3, insert: ' cat' }, selection: { anchor: 7 } }));
    expect(undoDepth(view.state)).toBe(1);
    const next = render('one cat', 20);
    expect(next).toBe(view);
    expect(next.state.doc.toString()).toBe('one cat');
    expect(next.state.selection.main.head).toBe(0);
    expect(undoDepth(next.state)).toBe(0);
  });
  it('loads a document in place without authoring it or undoing deletions from another item', () => {
    const changed = vi.fn();
    const show = (value: string, tooltipHash: number) =>
      act(() =>
        root.render(
          <ClarityEditor
            value={value}
            tooltipHash={tooltipHash}
            lang="en"
            globals={globals}
            onChange={changed}
          />,
        ),
      );
    show('previous document', 10);
    const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
    const editorDOM = view.dom;
    act(() => view.dispatch({ changes: { from: 0, to: 9 }, userEvent: 'delete' }));
    changed.mockClear();
    const update = vi.spyOn(view, 'update');
    const rebuild = vi.spyOn(view, 'setState');
    show('new document', 20);
    expect(view.dom).toBe(editorDOM);
    expect(update).toHaveBeenCalledOnce();
    expect(rebuild).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(undoDepth(view.state)).toBe(0);
    expect(redoDepth(view.state)).toBe(0);
    expect(undo(view)).toBe(false);
    expect(redo(view)).toBe(false);
    expect(view.state.doc.toString()).toBe('new document');
    act(() => view.dispatch({ changes: { from: 12, insert: '!' }, userEvent: 'input.type' }));
    act(() => {
      expect(undo(view)).toBe(true);
    });
    expect(view.state.doc.toString()).toBe('new document');
    expect(changed).toHaveBeenLastCalledWith('new document');
  });
  it('opens at the top of the editor', () => {
    const view = render('one');
    act(() => void openSearchPanel(view));
    expect(host.querySelector('.cm-panels-top .cm-search')).not.toBeNull();
    expect(host.querySelector('.cm-panels-bottom')).toBeNull();
  });

  it('stays open, with its query, replacement and options, when another tooltip loads', () => {
    const view = render('one cat');
    act(() => {
      openSearchPanel(view);
      view.dispatch({
        effects: setSearchQuery.of(
          new SearchQuery({ search: 'cat', replace: 'dog', caseSensitive: true, wholeWord: true }),
        ),
      });
    });
    const next = render('two cat cat');
    expect(next).toBe(view);
    expect(next.state.doc.toString()).toBe('two cat cat');
    expect(searchPanelOpen(next.state)).toBe(true);
    const query = getSearchQuery(next.state);
    expect([
      query.search,
      query.replace,
      query.caseSensitive,
      query.wholeWord,
      query.regexp,
    ]).toEqual(['cat', 'dog', true, true, false]);
    expect(host.querySelector<HTMLInputElement>('input[name=search]')!.value).toBe('cat');
    expect(host.querySelector<HTMLInputElement>('input[name=replace]')!.value).toBe('dog');
  });

  it('does not take focus from the page when it comes back', () => {
    const view = render('one');
    act(() => void openSearchPanel(view));
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    render('two');
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('keeps the caret in the editor when the same editor is rebuilt', () => {
    // Browsers focus a field on select(), which the panel calls when it opens; jsdom does not.
    vi.spyOn(HTMLInputElement.prototype, 'select').mockImplementation(function (
      this: HTMLInputElement,
    ) {
      this.focus();
    });
    const view = render('one');
    act(() => void openSearchPanel(view));
    act(() => view.focus());
    view.contentDOM.focus();
    const before = document.activeElement;
    expect(before).toBe(view.contentDOM);
    render('two');
    expect(document.activeElement).toBe(before);
  });

  it('leaves a second editor that opts out (stored forms) alone', () => {
    const view = render('one');
    act(() => {
      openSearchPanel(view);
      view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'kept' })) });
    });
    const other = document.createElement('div');
    document.body.append(other);
    const otherRoot = createRoot(other);
    act(() =>
      otherRoot.render(
        <ClarityEditor
          value="stored"
          lang="en"
          globals={globals}
          readOnly
          findMemory={false}
          onChange={() => {}}
        />,
      ),
    );
    const second = EditorView.findFromDOM(other.querySelector<HTMLElement>('.cm-editor')!)!;
    expect(searchPanelOpen(second.state)).toBe(false);
    act(() => void openSearchPanel(second));
    expect(readSearchMemory().search).toBe('kept');
    act(() => otherRoot.unmount());
    other.remove();
  });

  it('survives leaving the page and coming back (a fresh editor)', () => {
    const view = render('one');
    act(() => {
      openSearchPanel(view);
      view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'x', replace: 'y' })) });
    });
    act(() => root.render(null));
    const again = render('three');
    expect(searchPanelOpen(again.state)).toBe(true);
    expect(getSearchQuery(again.state).search).toBe('x');
    expect(host.querySelector<HTMLInputElement>('input[name=replace]')!.value).toBe('y');
  });

  it('stays closed once the author closed it', () => {
    const view = render('one');
    act(() => void openSearchPanel(view));
    act(() => void closeSearchPanel(view));
    expect(readSearchMemory().open).toBe(false);
    const next = render('two');
    expect(searchPanelOpen(next.state)).toBe(false);
    expect(host.querySelector('.cm-search')).toBeNull();
  });

  it('is kept per tab in session storage', () => {
    const view = render('one');
    act(() => {
      openSearchPanel(view);
      view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'kept' })) });
    });
    expect(JSON.parse(sessionStorage.getItem('clarity.find')!)).toMatchObject({
      open: true,
      search: 'kept',
    });
  });
});
});

describe("selectedText", () => {
const original = window.matchMedia;


function media(matches: boolean) {
  const mock = vi.fn((query: string) => ({
    matches: matches && query === '(pointer: coarse)',
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }));
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: mock,
  });
  return mock;
}


afterEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: original,
  });
});


describe('nativeTouchSelection', () => {
  it('keeps the browser selection on a coarse pointer', () => {
    const mock = media(true);
    expect(nativeTouchSelection()).toBe(true);
    expect(mock).toHaveBeenCalledWith('(pointer: coarse)');
  });
  it('keeps the drawn selection for a mouse', () => {
    media(false);
    expect(nativeTouchSelection()).toBe(false);
  });
  it('keeps the drawn selection where matchMedia is missing', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    expect(nativeTouchSelection()).toBe(false);
  });
});


describe('nativeSelectionMatches', () => {
  function mount(doc: string, anchor: number, head: number) {
    const host = document.createElement('div');
    document.body.append(host);
    const view = new EditorView({
      parent: host,
      state: EditorState.create({ doc, selection: { anchor, head } }),
    });
    return { view, host };
  }
  function select(start: number, end: number, reverse = false) {
    const line = document.querySelector('.cm-content .cm-line')!;
    const text = line.firstChild!;
    const range = document.createRange();
    range.setStart(text, Math.min(start, end));
    range.setEnd(text, Math.max(start, end));
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    if (reverse) {
      selection.collapse(text, end);
      selection.extend(text, start);
    }
    return selection;
  }

  it('accepts the browser range that maps to the editor range, in either direction', () => {
    const { view, host } = mount('Grants 20%', 0, 6);
    expect(nativeSelectionMatches(view, select(0, 6))).toBe(true);
    expect(nativeSelectionMatches(view, select(0, 6, true))).toBe(true);
    view.destroy();
    host.remove();
  });
  it('rejects a range that maps to another editor range, or is collapsed', () => {
    const { view, host } = mount('Grants 20%', 0, 6);
    expect(nativeSelectionMatches(view, select(0, 5))).toBe(false);
    expect(nativeSelectionMatches(view, select(3, 3))).toBe(false);
    view.destroy();
    host.remove();
  });

  it('stops a selectionchange only when the browser range maps to the editor range', () => {
    media(true);
    const { view, host } = mount('Grants 20%', 0, 6);
    const stop = guardNativeSelection(view);
    const seen = vi.fn();
    document.addEventListener('selectionchange', seen);
    select(0, 6);
    document.dispatchEvent(new Event('selectionchange'));
    expect(seen).not.toHaveBeenCalled();
    select(0, 5);
    document.dispatchEvent(new Event('selectionchange'));
    expect(seen).toHaveBeenCalledTimes(1);
    document.removeEventListener('selectionchange', seen);
    stop();
    view.destroy();
    host.remove();
  });
});
});
