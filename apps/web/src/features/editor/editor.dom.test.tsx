// @vitest-environment jsdom
import { act, type ComponentProps, createElement, createRef, type ReactNode, useLayoutEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest';
import { Overlay, StatusBar } from './StatusBar';
import { ClarityEditor, type RawMarkupControl } from './ClarityEditor';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView, keymap, runScopeHandlers, showTooltip, type ViewUpdate } from '@codemirror/view';
import { useSettingsStore } from '../../stores/settings';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { countConflicts, enhancedMarkupType, exportLegacy, isLegacyAliasStub, lowerElementTags, markupColors, type MarkupGlobals, markupIcons, markupLineClasses, markupRetired, parseMarkup, type Tooltip, writeConflictMarkers, writeVariable } from '@clarity/core';
import { markupEntries, seedMigratedSnippets } from './suggest/snippetTestSupport';
import { requestItems, suggestContext, suggestItems, unavailableReasons } from './suggest/source';
import { offeredHere } from './markupScope';
import { referenceInLine } from './references';
import { drawnSymbolAt, findSymbols, findTags, pinTag, symbolExtensions, toggleRaw, toggleRawView } from './symbols';
import { clarityLanguage } from './language';
import { helpIdAt } from './help/reference';
import { conflictHost, conflictsOf } from './conflicts';
import { history, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext, search, searchKeymap, searchPanelOpen, SearchQuery, setSearchQuery } from '@codemirror/search';
import { chooseSpot, countLabel, currentMatch, findWidgetExtension, findWidgetPanel, type MatchList, maxCounted, openReplace, placeMatch, replaceRowOpen } from './findWidget';
import { readSearchMemory, rememberSearch, resetSearchMemory, restoreSearch } from './searchMemory';
import { listDot } from './listDot';
import { followKeptMarkup, nativeSelectionMatches, nativeTouchSelection } from './selectedText';
import { buildLegacy, type LegacyInput } from '@clarity/export';
import { tagRefusals, tagSelection, tryWrapTransaction } from './elementTags';
import { insertionRejection, insertMarkup, type MarkupOption, markupOptions, markupTransaction } from './markupInsertion';
import { insertItem, suggestConfiguration } from './suggest/state';
import { renderToStaticMarkup } from 'react-dom/server';
import { TooltipPreview } from '../preview/TooltipPreview';

describe("StatusBar", () => {
let host: HTMLDivElement;

let root: Root;

const render = (node: ReactNode) => act(() => root.render(node));

const q = (selector: string) => host.querySelector<HTMLElement>(selector);

const click = (element: HTMLElement | null) => act(() => element!.click());


beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});


const bar = (props: Partial<ComponentProps<typeof StatusBar>> = {}) => (
  <StatusBar
    readOnlyReason={null}
    issues={[]}
    glyphCount={0}
    line={3}
    column={7}
    panel={null}
    onPanel={() => undefined}
    {...props}
  />
);


describe('status bar', () => {
  it('shows the position, the help button and no warning items when all is well', () => {
    render(bar());
    expect(q('[data-editor-status]')?.textContent).toContain('Ln 3, Col 7');
    expect(host.textContent).toContain('Markup help');
    expect(host.textContent).not.toContain('character warning');
    // Issues have their own item, shown only while there are some.
    expect(q('[data-status-issues]')).toBeNull();
    expect(host.textContent).not.toContain('Show preview');
    expect(q('[data-status-reason]')).toBeNull();
  });

  it('says why the text is read only, counts markup issues and glyph warnings', () => {
    render(
      bar({
        readOnlyReason: 'Archived tooltip - read only',
        issues: [
          { severity: 'error', message: 'Unclosed tag', from: 0, to: 1 },
          { severity: 'warning', message: 'Odd glyph', from: 2, to: 3 },
        ],
        glyphCount: 2,
      }),
    );
    expect(q('[data-status-reason]')?.textContent).toBe('Archived tooltip - read only');
    expect(q('[data-status-issues]')?.textContent).toBe('2 issues');
    expect(q('[data-status-help]')?.textContent).toBe('Markup helpHelp');
    expect(host.textContent).toContain('2 character warnings');
    expect(q('[data-severity="error"]')).not.toBeNull();
  });

  it('steps its labels down only as far as the items need to fit, and back up when they fit', () => {
    // jsdom has no layout: each step takes 60px off a 400px row of items in a 300px bar.
    const widths = vi
      .spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return 400 - 60 * Number(this.dataset.fit ?? 0);
      });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
    const status = () => q('[data-editor-status]')!;
    render(bar({ issues: [{ severity: 'warning', message: 'x', from: 0, to: 1 }] }));
    expect(status().dataset.fit).toBe('2');
    // Fewer items: back to the widest step that fits.
    widths.mockImplementation(function (this: HTMLElement) {
      return 280 - 60 * Number(this.dataset.fit ?? 0);
    });
    render(bar());
    expect(status().dataset.fit).toBe('0');
    // Never past the last step, even if that still does not fit.
    widths.mockReturnValue(1000);
    render(bar({ glyphCount: 2 }));
    expect(status().dataset.fit).toBe('5');
    // A read-only reason cut short steps down as far as the short labels, never further.
    widths.mockImplementation(function (this: HTMLElement) {
      return this.matches('[data-status-reason]') ? 900 : 200;
    });
    render(bar({ readOnlyReason: 'Paused: another tab changed your drafts.' }));
    expect(status().dataset.fit).toBe('2');
    // Still cut there: the hints and the position make room for it until the reason fits.
    expect(status().hasAttribute('data-reason-first')).toBe(true);
    widths.mockReturnValue(200);
    render(bar({ readOnlyReason: 'Read-only.' }));
    expect(status().hasAttribute('data-reason-first')).toBe(false);
    // A shown preview item squeezed below its content counts as crowded (its key hint would draw
    // over the position); a visible preview has no item.
    const onShow = () => undefined;
    widths.mockImplementation(function (this: HTMLElement) {
      if (!this.matches('[data-status-preview]')) return 200;
      return Number(this.closest<HTMLElement>('[data-editor-status]')!.dataset.fit) < 4 ? 900 : 200;
    });
    render(bar({ readOnlyReason: null, preview: { collapsed: true, onShow } }));
    expect(status().dataset.fit).toBe('4');
    render(bar({ preview: { collapsed: false, onShow } }));
    expect(status().dataset.fit).toBe('0');
    // The counts keep their words for the text and their full names for assistive technology.
    render(bar({ issues: [{ severity: 'error', message: 'x', from: 0, to: 1 }], glyphCount: 2 }));
    expect(q('[data-status-issues]')?.textContent).toBe('1 issue');
    expect(q('[data-status-issues]')?.getAttribute('aria-label')).toBe('1 markup issue');
    // A caret move alone never measures.
    const measured = widths.mock.calls.length;
    render(
      bar({
        issues: [{ severity: 'error', message: 'x', from: 0, to: 1 }],
        glyphCount: 2,
        line: 9,
      }),
    );
    expect(widths.mock.calls.length).toBe(measured);
    vi.restoreAllMocks();
  });

  it('fits after the browser lays the bar out, never inside the render that mounts it', () => {
    let report: (() => void) | undefined;
    const observed: Element[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          report = () => callback([], this as unknown as ResizeObserver);
        }
        observe(element: Element) {
          observed.push(element);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const widths = vi
      .spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return 400 - 60 * Number(this.dataset.fit ?? 0);
      });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
    const status = () => q('[data-editor-status]')!;
    render(bar({ issues: [{ severity: 'warning', message: 'x', from: 0, to: 1 }] }));
    expect(widths).not.toHaveBeenCalled();
    act(() => report!());
    expect(status().dataset.fit).toBe('2');
    // The same size again (its own steps): nothing to do.
    const measured = widths.mock.calls.length;
    act(() => report!());
    expect(widths.mock.calls.length).toBe(measured);
    // New items: observed afresh, measured when the observer reports after the next layout.
    widths.mockImplementation(function (this: HTMLElement) {
      return 280 - 60 * Number(this.dataset.fit ?? 0);
    });
    const observations = observed.length;
    render(bar());
    expect(widths.mock.calls.length).toBe(measured);
    expect(observed.length).toBe(observations + 1);
    act(() => report!());
    expect(status().dataset.fit).toBe('0');
    vi.restoreAllMocks();
  });

  it('drops "Preview hidden" whole when the short labels still cut it, never showing a fragment', () => {
    // jsdom has no layout: the text is cut while the bar is narrower than it needs.
    const onShow = () => undefined;
    const status = () => q('[data-editor-status]')!;
    let textFitsFrom = Infinity;
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (!this.matches('[data-status-preview-text]')) return 200;
      const bar = this.closest<HTMLElement>('[data-editor-status]')!;
      if (bar.hasAttribute('data-preview-text-dropped')) return 0;
      return Number(bar.dataset.fit) >= textFitsFrom ? 100 : 900;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.matches('[data-status-preview-text]') ? 120 : 300;
    });
    // The short labels make room for it: it stays, whole.
    textFitsFrom = 1;
    render(bar({ preview: { collapsed: true, onShow } }));
    expect(status().dataset.fit).toBe('1');
    expect(status().hasAttribute('data-preview-text-dropped')).toBe(false);
    // It no longer fits at any label step: it drops whole, and the labels, which fit without it,
    // go back to their widest. The button stays.
    textFitsFrom = Infinity;
    render(bar({ preview: { collapsed: true, onShow }, glyphCount: 1 }));
    expect(status().hasAttribute('data-preview-text-dropped')).toBe(true);
    expect(status().dataset.fit).toBe('0');
    expect(q('[data-status-preview] button')?.textContent).toContain('Show preview');
    // Room again (a wider bar): it comes back.
    textFitsFrom = 0;
    render(bar({ preview: { collapsed: true, onShow } }));
    expect(status().hasAttribute('data-preview-text-dropped')).toBe(false);
    expect(status().dataset.fit).toBe('0');
    vi.restoreAllMocks();
  });

  it('offers the preview only while its column is hidden', () => {
    const onShow = vi.fn();
    render(bar({ preview: { collapsed: true, onShow } }));
    expect(host.textContent).toContain('Preview hidden');
    click(
      [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Show preview'))!,
    );
    expect(onShow).toHaveBeenCalledTimes(1);
    render(bar({ preview: { collapsed: false, onShow } }));
    expect(q('[data-status-preview]')).toBeNull();
  });

  it('toggles a panel through its button', () => {
    const onPanel = vi.fn();
    render(bar({ panel: 'help', onPanel }));
    const help = host.querySelector<HTMLElement>('button[aria-controls="editor-panel-help"]')!;
    expect(help.getAttribute('aria-expanded')).toBe('true');
    click(help);
    expect(onPanel).toHaveBeenCalledWith(null);
  });
});


describe('editor overlays', () => {
  const editor = (value: string) => (
    <ClarityEditor
      value={value}
      lang="en"
      onChange={() => undefined}
      globals={{ variables: '', titles: '' }}
      readOnlyReason="Read only"
    />
  );

  it('opens the glyph panel over the text, not inside it, and never touches the text', () => {
    // U+1F81A (an arrow) is not a vetted game glyph, so it warns and offers a replacement.
    render(editor('Deals 20% \u{1F81A} 30%'));
    const content = q('.cm-content')!;
    const before = content.textContent;
    expect(q('[data-editor-overlay]')).toBeNull();
    click(host.querySelector('button[aria-controls="editor-panel-glyphs"]'));
    const overlay = q('[data-editor-overlay]')!;
    expect(overlay.id).toBe('editor-panel-glyphs');
    expect(overlay.closest('.cm-editor')).toBeNull();
    expect(host.querySelector('[data-editor-root]')?.contains(overlay)).toBe(true);
    expect(q('[data-editor-overlay]')?.textContent).toContain('Replace first');
    expect(q('.cm-content')).toBe(content);
    expect(content.textContent).toBe(before);
    click(q('[data-editor-overlay] button[aria-label^="Close"]'));
    expect(q('[data-editor-overlay]')).toBeNull();
  });

  it('closes a panel with Escape in the text before Escape does anything else', () => {
    render(editor('Deals 20% \u{1F81A} damage'));
    click(host.querySelector('button[aria-controls="editor-panel-glyphs"]'));
    expect(q('[data-editor-overlay]')).not.toBeNull();
    const content = q('.cm-content')!;
    act(() => {
      content.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(q('[data-editor-overlay]')).toBeNull();
  });

  it('reports the caret position', () => {
    render(editor('one\ntwo'));
    expect(q('[data-editor-status]')?.textContent).toContain('Ln 1, Col 1');
  });
});


describe('overlay focus', () => {
  const panel = (onClose = () => undefined) => (
    <>
      <div data-editor-status>
        <button id="opener">open</button>
      </div>
      <Overlay id="p" label="Panel" onClose={onClose}>
        <button>inside</button>
      </Overlay>
    </>
  );

  it('takes focus from the bar item that opened it and gives it back on Escape and Close', () => {
    const opener = document.createElement('button');
    opener.dataset.editorStatus = '';
    document.body.append(opener);
    opener.focus();
    const onClose = vi.fn();
    render(panel(onClose));
    // A panel lists one text's own things: it goes at once when the page steps to another.
    expect(q('#p')!.hasAttribute('data-entry-text')).toBe(true);
    expect(document.activeElement).toBe(q('#p'));
    act(() => {
      q('#p')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
    click(q('#p button[aria-label="Close Panel"]'));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('never moves focus when nothing had it (a phone tap): closing leaves it alone', () => {
    (document.activeElement as HTMLElement | null)?.blur();
    const before = document.activeElement;
    render(panel());
    expect(document.activeElement).toBe(before);
    click(q('#p button[aria-label="Close Panel"]'));
    expect(document.activeElement).toBe(before);
  });
});
});


describe("braces", () => {
const highlighter = tagHighlighter([
  { tag: tags.variableName, class: 'variable' },
  { tag: tags.number, class: 'number' },
  { tag: tags.tagName, class: 'tag' },
]);

function highlights(text: string) {
  const ranges: { text: string; kind: string }[] = [];
  highlightTree(clarityLanguage.parser.parse(text), highlighter, (from, to, kind) => {
    ranges.push({ text: text.slice(from, to), kind });
  });
  return ranges;
}


beforeEach(seedMigratedSnippets);


describe('enhanced arrow scope', () => {
  it.each([true, false])(
    'offers the arrow and its snippets only with base/enhanced (%s)',
    (allowed) => {
      const globals = { variables: 'var e = 🡅', titles: '', allowBaseEnhanced: allowed };
      const ids = markupEntries(globals).map((entry) => entry.id);
      for (const id of [
        'base-enhanced-pair',
        'enhanced-arrow',
        'enhanced-formula',
        'enhanced-block',
      ])
        expect(ids.includes(id)).toBe(allowed);
      expect(offeredHere('enhanced-arrow', globals)).toBe(allowed);
      expect(offeredHere('pve', globals)).toBe(true);
    },
  );
  it.each([true, false])(
    'Ctrl+Space lists scoped team snippets with availability %s',
    (allowed) => {
      const globals = { variables: '', titles: '', allowBaseEnhanced: allowed };
      const state = EditorState.create({ doc: '' });
      const items = requestItems(suggestContext(state, true)!, state, globals);
      for (const id of ['base-enhanced-pair', 'enhanced-formula', 'enhanced-block']) {
        const item = items.find((item) => item.id === `snippet:${id}`);
        expect(item).toBeDefined();
        expect(item?.unavailable).toBe(allowed ? undefined : unavailableReasons.enhanced);
      }
    },
  );
  it('writes the symbol, not #e', () => {
    const entries = markupEntries({ variables: '', titles: '', allowBaseEnhanced: true });
    expect(entries.find((entry) => entry.id === 'enhanced-arrow')?.markup).toBe('<enhanced/>');
    expect(entries.find((entry) => entry.id === 'enhanced-formula')?.markup).toBe(
      '<enhanced/>${base+#{d}}',
    );
  });
});


describe('the global e is the arrow, never a variable (visual review MUST-1/2)', () => {
  it.each([true, false])('typing #e offers <enhanced/> only behind the gate (%s)', (allowed) => {
    const globals = { variables: 'var e = 🡅\nvar g = 1', titles: '', allowBaseEnhanced: allowed };
    const state = EditorState.create({ doc: 'Up #e', selection: { anchor: 5 } });
    const context = suggestContext(state, false)!;
    const typed = suggestItems(context, state, globals);
    const requested = requestItems(context, state, globals);
    for (const items of [typed, requested]) {
      const ids = items.map((item) => item.id);
      expect(ids).not.toContain('var:e');
      expect(ids.includes('icon:enhanced-arrow')).toBe(allowed);
      if (allowed)
        expect(items.find((item) => item.id === 'icon:enhanced-arrow')?.insert).toBe('<enhanced/>');
    }
    expect(typed.some((item) => item.id === 'snippet:enhanced-formula')).toBe(allowed);
    const formula = requested.find((item) => item.id === 'snippet:enhanced-formula');
    expect(formula).toBeDefined();
    expect(formula?.unavailable).toBe(allowed ? undefined : unavailableReasons.enhanced);
    const entries = markupEntries(globals).map((entry) => entry.id);
    expect(entries).not.toContain('var:e');
    expect(entries).toContain('var:g');
  });
  it('a local var e stays an ordinary variable', () => {
    const globals = { variables: 'var e = 🡅', titles: '', allowBaseEnhanced: false };
    const state = EditorState.create({ doc: 'var e = 3\n#e', selection: { anchor: 12 } });
    const ids = suggestItems(suggestContext(state, true)!, state, globals).map((item) => item.id);
    expect(ids).toContain('var:e');
  });
});


describe('delimited variables in the editor', () => {
  it('always writes braces (owner 2026-11-14)', () => {
    expect(writeVariable('d')).toBe('#{d}');
  });
  it('a completed variable always gets braces, whatever follows the caret', () => {
    const globals = { variables: 'var dmg = 5', titles: '' };
    for (const doc of ['Deals #dmx', 'Deals #dm more', 'Deals #dm']) {
      const state = EditorState.create({ doc, selection: { anchor: 9 } });
      for (const items of [
        requestItems(suggestContext(state, false)!, state, globals),
        suggestItems(suggestContext(state, true)!, state, globals),
      ])
        expect(items.find((entry) => entry.id === 'var:dmg')?.insert).toBe('#{dmg}');
    }
  });
  it('the markup bar and All write #{name} for every variable', () => {
    const entries = markupEntries({ variables: 'var g = 1', titles: '' }, 'var d = 2');
    for (const id of ['var:d', 'var:g'])
      expect(entries.find((entry) => entry.id === id)?.markup).toMatch(/^#\{[dg]\}$/);
  });
  it('hovers and opens #{name} like #name', () => {
    expect(referenceInLine('Deals #{dmg}x', 8)).toEqual({
      kind: 'variable',
      name: 'dmg',
      braced: true,
      from: 6,
      to: 12,
    });
    expect(referenceInLine('Deals #dmgx', 8)).toEqual({
      kind: 'variable',
      name: 'dmgx',
      from: 6,
      to: 11,
    });
  });
  it('highlights #{name}, also inside math', () => {
    expect(highlights('A #{d}x and ${1+#{d}} and ${#{d}*2}')).toEqual([
      { text: '#{d}', kind: 'variable' },
      { text: '${', kind: 'tag' },
      { text: '1', kind: 'number' },
      { text: '+#{d}', kind: 'variable' },
      { text: '}', kind: 'tag' },
      { text: '${', kind: 'tag' },
      // The first operand takes the base colour, as `${#d*2}` does.
      { text: '#{d}', kind: 'number' },
      { text: '*2', kind: 'variable' },
      { text: '}', kind: 'tag' },
    ]);
  });
  it('help finds the braced variable, the symbol, and its formula', () => {
    const at = (doc: string, pos: number) => helpIdAt(EditorState.create({ doc }), pos);
    expect(at('Deals #{d}x', 7)).toBe('var-braces');
    expect(at('Deals #d more', 7)).toBe('decl-var');
    expect(at('<enhanced/> Faster', 3)).toBe('enhanced-arrow');
    expect(at('Lasts <enhanced/>${7+#{d}} s', 20)).toBe('enhanced-formula');
    expect(at('Lasts ${7+#{d}} s', 10)).toBe('math');
  });
});


describe('the arrow symbol', () => {
  it('draws <enhanced/> and the legacy #e as the same arrow', () => {
    expect(findSymbols('<enhanced/> a #e b <arc/> <enhanced /> <bold/>')).toEqual([
      { from: 0, to: 11, kind: 'icon', name: 'enhanced-arrow' },
      { from: 14, to: 16, kind: 'icon', name: 'enhanced-arrow' },
      { from: 19, to: 25, kind: 'icon', name: 'arc' },
    ]);
  });
});


describe('one-click fixes', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const mount = (value: string) => {
    const changes: string[] = [];
    act(() =>
      root.render(
        <ClarityEditor
          value={value}
          lang="en"
          globals={{ variables: 'var e = 🡅', titles: '' }}
          onChange={(text) => changes.push(text)}
        />,
      ),
    );
    return EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
  };
  const button = (selector: string, label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>(`${selector} button`)].find(
      (item) => item.textContent === label,
    );

  it('the legacy #e offers the symbol; the symbol itself has no fix', () => {
    const view = mount('Up #e and <enhanced/> x');
    act(() => view.dispatch({ selection: { anchor: 3, head: 5 } }));
    expect(document.querySelector('.cm-symbol-legacy')?.textContent).toBe('Old spelling');
    act(() => button('.cm-symbol-popover', 'Update spelling')!.click());
    expect(view.state.doc.toString()).toBe('Up <enhanced/> and <enhanced/> x');
    act(() => view.dispatch({ selection: { anchor: 19, head: 30 } }));
    expect(document.querySelector('.cm-symbol-name')?.textContent).toBe('Enhanced arrow');
    expect(document.querySelector('.cm-symbol-legacy')).toBeNull();
    expect(button('.cm-symbol-popover', 'Update spelling')).toBeUndefined();
  });

  it('a merged variable offers the delimited form in its popover', () => {
    const view = mount('var d = 5\nDeals #dx damage.');
    act(() => view.dispatch({ selection: { anchor: 18 } }));
    act(() => {
      runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'F12', bubbles: true }), 'editor');
    });
    expect(document.querySelector('.clarity-reference-popover')?.textContent).toContain(
      'Variable #d merges with the text after it.',
    );
    act(() => button('.clarity-reference-popover', 'Write #{d}x')!.click());
    expect(view.state.doc.toString()).toBe('var d = 5\nDeals #{d}x damage.');
  });
});
});


describe("conflicts", () => {
let host: HTMLDivElement;

let root: Root;

const q = (selector: string) => host.querySelector<HTMLElement>(selector);

const all = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)];

const buttons = (scope: ParentNode) =>
  [...scope.querySelectorAll('button')].map((b) => b.textContent);


beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});


const first = writeConflictMarkers(['mine 1'], ['theirs 1'], '(bob, 2026-11-03 18:02)');

const second = writeConflictMarkers(['mine 2a', 'mine 2b'], ['theirs 2']);

const text = `top\n${first}\nmiddle\n${second}\nbottom`;

let latest = text;


function Harness({
  initial = text,
  readOnly = false,
  source,
}: {
  initial?: string;
  readOnly?: boolean;
  source?: Parameters<typeof ClarityEditor>[0]['conflictSource'];
}) {
  const [value, setValue] = useState(initial);
  return (
    <ClarityEditor
      value={value}
      lang="en"
      globals={{ variables: '', titles: '' }}
      readOnly={readOnly}
      conflictSource={source}
      onChange={(next) => {
        latest = next;
        setValue(next);
      }}
    />
  );
}

const mount = (props: Parameters<typeof Harness>[0] = {}) => {
  latest = props.initial ?? text;
  act(() => root.render(<Harness {...props} />));
};

const view = () => EditorView.findFromDOM(q('.cm-editor')!)!;


describe('inline conflicts in the editor', () => {
  it('installs the conflict host in the initial state without a reconfiguration', () => {
    const updates = vi.spyOn(EditorView.prototype, 'update');
    try {
      mount();
      const transactions = updates.mock.calls.flatMap(([transactions]) => transactions);
      expect(
        transactions.some(
          (tr) => tr.startState.facet(conflictHost) !== tr.state.facet(conflictHost),
        ),
      ).toBe(false);
      expect(buttons(q('.cm-conflict-actions')!)).toContain('Compare');
    } finally {
      updates.mockRestore();
    }
  });

  it('colours the blocks and offers the full actions only on the active one', () => {
    mount();
    expect(all('.cm-conflict-mine').length).toBe(3); // mine 1, mine 2a, mine 2b
    expect(all('.cm-conflict-theirs').length).toBe(2);
    expect(all('.cm-conflict-marker').length).toBe(6);
    const widgets = all('.cm-conflict-actions');
    expect(widgets).toHaveLength(2);
    // The actions are inside the first marker line of their block, at its end.
    for (const widget of widgets) expect(widget.closest('.cm-conflict-open')).not.toBeNull();
    expect(buttons(widgets[0]!)).toEqual([
      'Accept mine',
      'Accept theirs',
      'Accept both',
      'Compare',
    ]);
    expect(buttons(widgets[1]!)).toEqual(['Compare']);
    expect(q('[data-status-conflicts]')?.textContent).toBe('2 conflicts');
  });

  it('resolves a block with an undoable edit and moves the actions on', () => {
    mount();
    act(() => all('.cm-conflict-actions')[0]!.querySelectorAll('button')[1]!.click());
    expect(latest).toBe(`top\ntheirs 1\nmiddle\n${second}\nbottom`);
    expect(all('.cm-conflict-actions')).toHaveLength(1);
    expect(buttons(all('.cm-conflict-actions')[0]!)).toContain('Accept both');
    act(() => all('.cm-conflict-actions')[0]!.querySelectorAll('button')[2]!.click());
    expect(latest).toBe('top\ntheirs 1\nmiddle\nmine 2a\nmine 2b\ntheirs 2\nbottom');
    expect(countConflicts(latest)).toBe(0);
    expect(q('[data-status-conflicts]')).toBeNull();
  });

  it('treats a hand edit that removes the markers as resolving it', () => {
    mount();
    const doc = view().state.doc.toString();
    const from = doc.indexOf('<<<<<<< mine');
    const to = doc.indexOf('mine 1');
    act(() => view().dispatch({ changes: { from, to, insert: '' } }));
    const rest = view().state.doc.toString();
    const sep = rest.indexOf('=======');
    const end = rest.indexOf('\nmiddle');
    act(() => view().dispatch({ changes: { from: sep, to: end, insert: '' } }));
    expect(countConflicts(latest)).toBe(1);
    expect(all('.cm-conflict-actions')).toHaveLength(1);
    expect(latest).toContain('top\nmine 1\n\nmiddle');
  });

  it('walks the blocks with F8 and Shift+F8, wrapping round', () => {
    mount();
    const press = (key: string, shiftKey = false) =>
      act(() => {
        q('.cm-content')!.dispatchEvent(
          new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }),
        );
      });
    const at = () => conflictsOf(view().state).active;
    const head = () => view().state.selection.main.head;
    const doc = view().state.doc.toString();
    press('F8');
    expect(head()).toBe(doc.indexOf('<<<<<<< mine'));
    expect(at()).toBe(0);
    press('F8');
    expect(head()).toBe(doc.lastIndexOf('<<<<<<< mine'));
    expect(at()).toBe(1);
    press('F8');
    expect(at()).toBe(0);
    press('F8', true);
    expect(at()).toBe(1);
    // The actions follow: the second block now has the full set.
    expect(buttons(all('.cm-conflict-actions')[1]!)).toContain('Accept mine');
    expect(buttons(all('.cm-conflict-actions')[0]!)).toEqual(['Compare']);
  });

  it('changes no line text or count: the widget is not part of the document', () => {
    mount();
    expect(view().state.doc.toString()).toBe(text);
    expect(view().state.doc.lines).toBe(text.split('\n').length);
    // One decorated line per document line of a block, and no extra lines for the widgets.
    expect(all('.cm-line').length).toBe(text.split('\n').length);
  });

  it('raises no markup issue for the markers', () => {
    mount();
    expect(q('[data-editor-status]')?.textContent).not.toMatch(/issue/);
  });

  it('read-only editors can compare but not resolve', () => {
    mount({ readOnly: true });
    for (const widget of all('.cm-conflict-actions')) expect(buttons(widget)).toEqual(['Compare']);
  });

  it('Compare shows mine, base and theirs and Esc returns', () => {
    mount({
      source: {
        mine: 'M',
        base: 'B',
        theirs: 'T',
        theirsLabel: '(bob, 2026-11-03 18:02)',
      },
    });
    act(() => all('.cm-conflict-actions')[0]!.querySelectorAll('button')[3]!.click());
    const compare = q('[data-conflict-compare]')!;
    expect(compare).not.toBeNull();
    expect(compare.textContent).toContain('Mine');
    expect(compare.textContent).toContain('Base');
    expect(compare.textContent).toContain('Theirs (bob, 2026-11-03 18:02)');
    expect(view().state.doc.toString()).toBe(text);
    act(() => {
      compare.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(q('[data-conflict-compare]')).toBeNull();
  });

  it('Compare without the source falls back to the block itself', () => {
    mount();
    act(() => all('.cm-conflict-actions')[1]!.querySelectorAll('button')[0]!.click());
    const compare = q('[data-conflict-compare]')!;
    expect(compare.textContent).toContain('mine 2a');
    expect(compare.textContent).toContain('theirs 2');
    expect(compare.textContent).toContain('Not available any more');
  });
});
});


describe("findWidget", () => {
const list = (from: number[], width = 3, capped = false): MatchList => ({
  from,
  to: from.map((start) => start + width),
  capped,
});


describe('count label', () => {
  it('finds the match that is exactly the selection', () => {
    const matches = list([2, 10, 40]);
    expect(currentMatch(matches, 10, 13)).toBe(1);
    expect(currentMatch(matches, 10, 12)).toBe(-1);
    expect(currentMatch(matches, 11, 14)).toBe(-1);
    expect(currentMatch(list([]), 0, 0)).toBe(-1);
  });
  it('reads n of m, ? when the selection is elsewhere, and the empty cases', () => {
    const matches = list([2, 10, 40]);
    expect(countLabel(matches, { from: 40, to: 43 }, 'cat', true)).toBe('3 of 3');
    expect(countLabel(matches, { from: 0, to: 0 }, 'cat', true)).toBe('? of 3');
    expect(countLabel(list([]), { from: 0, to: 0 }, 'cat', true)).toBe('No results');
    expect(countLabel(null, { from: 0, to: 0 }, 'cat', true)).toBe('');
    expect(countLabel(matches, { from: 0, to: 0 }, '', true)).toBe('');
    expect(countLabel(null, { from: 0, to: 0 }, '(', false)).toBe('Invalid');
    expect(countLabel(list([1], 1, true), { from: 1, to: 2 }, 'a', true)).toBe(
      `1 of ${maxCounted}+`,
    );
  });
});


describe('keeping the match in view', () => {
  const editor = { left: 0, right: 1000, top: 0, bottom: 600 };
  const strip = { left: 0, right: 1000, top: 0, bottom: 0 };
  const spot = (
    match: Parameters<typeof chooseSpot>[0]['match'],
    side: 'left' | 'right' = 'right',
  ) => ({
    match,
    editor,
    strip,
    width: 400,
    height: 30,
    pad: { x: 14, left: 8, y: 4 },
    view: 800,
    now: { side },
  });
  it('stays put when the match is clear of it', () => {
    expect(chooseSpot(spot({ left: 20, right: 80, top: 10, bottom: 26 }))).toEqual({
      side: 'right',
      offset: 0,
    });
  });
  it('moves to the other side when the match is under it', () => {
    expect(chooseSpot(spot({ left: 700, right: 760, top: 10, bottom: 26 }))).toEqual({
      side: 'left',
      offset: 0,
    });
    expect(chooseSpot(spot({ left: 100, right: 160, top: 10, bottom: 26 }, 'left'))).toEqual({
      side: 'right',
      offset: 0,
    });
  });
  it('drops below the match when both sides are covered', () => {
    const choice = chooseSpot(spot({ left: 100, right: 900, top: 10, bottom: 26 }));
    expect(choice.side).toBe('right');
    expect(choice.offset).toBe(26 + 4 - 4);
  });
  it('rests where it is when nothing fits (no room below the match)', () => {
    const none = chooseSpot({ ...spot({ left: 0, right: 1000, top: 0, bottom: 20 }), view: 40 });
    expect(none).toEqual({ side: 'right', offset: 0 });
  });
  it('stays below the strip that pins it on a phone', () => {
    const phone = {
      ...spot({ left: 0, right: 1000, top: 104, bottom: 120 }),
      strip: { left: 0, right: 1000, top: 100, bottom: 100 },
      editor: { ...editor, bottom: 900 },
      view: 800,
    };
    expect(chooseSpot(phone)).toEqual({ side: 'right', offset: 120 + 4 - (100 + 4) });
  });
  it('treats a match across lines as the full width', () => {
    const box = placeMatch(
      { left: 300, right: 310, top: 10, bottom: 26 },
      { left: 40, right: 50, top: 26, bottom: 42 },
      editor,
    );
    expect(box).toEqual({ left: 0, right: 1000, top: 10, bottom: 42 });
    expect(
      placeMatch(
        { left: 300, right: 310, top: 10, bottom: 26 },
        { left: 340, right: 350, top: 10, bottom: 26 },
        editor,
      ),
    ).toEqual({ left: 300, right: 350, top: 10, bottom: 26 });
  });
});


describe('find widget', () => {
  let parent: HTMLDivElement;
  let view: EditorView;
  beforeEach(() => {
    resetSearchMemory();
    vi.useFakeTimers();
    parent = document.createElement('div');
    document.body.append(parent);
  });
  afterEach(() => {
    view?.destroy();
    parent.remove();
    vi.useRealTimers();
  });

  function make(doc: string, readOnly = false) {
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        extensions: [
          history(),
          search({ top: true, createPanel: findWidgetPanel }),
          findWidgetExtension,
          keymap.of([
            { key: 'Mod-h', run: openReplace, scope: 'editor search-panel' },
            ...searchKeymap,
          ]),
          EditorState.readOnly.of(readOnly),
        ],
      }),
    });
    return view;
  }
  const field = (name: string) => parent.querySelector<HTMLInputElement>(`input[name=${name}]`)!;
  const button = (name: string) => parent.querySelector<HTMLButtonElement>(`button[name=${name}]`)!;
  const count = () => parent.querySelector('.fw-count')!.textContent;
  const type = (name: string, value: string) => {
    const input = field(name);
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const key = (target: Element, init: KeyboardEventInit) =>
    target.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    );

  it('opens as one row with the replace row folded away', () => {
    make('cat cat');
    openSearchPanel(view);
    expect(parent.querySelector('.cm-panels-top .cm-search')).not.toBeNull();
    expect(parent.querySelector('.cm-search')!.getAttribute('data-replace')).toBe('closed');
    expect(button('toggleReplace').getAttribute('aria-expanded')).toBe('false');
    expect(replaceRowOpen(view.state)).toBe(false);
  });

  it('counts after a quiet period, not on the input path', () => {
    make('cat dog cat cat');
    openSearchPanel(view);
    type('search', 'cat');
    expect(getSearchQuery(view.state).search).toBe('cat');
    expect(count()).toBe('');
    vi.advanceTimersByTime(80);
    expect(count()).toBe('? of 3');
    button('next').click();
    expect(count()).toBe('1 of 3');
    button('next').click();
    expect(count()).toBe('2 of 3');
    button('prev').click();
    expect(count()).toBe('1 of 3');
  });

  it('only counts once while the document keeps changing', () => {
    make('cat');
    openSearchPanel(view);
    type('search', 'cat');
    vi.advanceTimersByTime(80);
    expect(count()).toBe('? of 1');
    const now = vi.spyOn(performance, 'now');
    for (let i = 0; i < 5; i++) {
      view.dispatch({ changes: { from: 0, insert: 'cat ' } });
      vi.advanceTimersByTime(90);
    }
    // Still inside the quiet period after the last change: the old text stays, nothing scanned.
    expect(count()).toBe('? of 1');
    expect(now).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(count()).toBe('? of 6');
  });

  it('shows No results and flags an invalid expression', () => {
    make('cat');
    openSearchPanel(view);
    type('search', 'zzz');
    vi.advanceTimersByTime(80);
    expect(count()).toBe('No results');
    button('re').click();
    type('search', '(');
    vi.advanceTimersByTime(80);
    expect(count()).toBe('Invalid');
    expect(field('search').hasAttribute('data-invalid')).toBe(true);
  });

  it('caps the count', () => {
    make('a'.repeat(maxCounted + 500));
    openSearchPanel(view);
    type('search', 'a');
    vi.advanceTimersByTime(500);
    expect(count()).toBe(`? of ${maxCounted}+`);
  });

  it('steps with Enter and Shift+Enter', () => {
    make('cat cat cat');
    openSearchPanel(view);
    type('search', 'cat');
    vi.advanceTimersByTime(80);
    key(field('search'), { key: 'Enter' });
    expect(view.state.selection.main.from).toBe(0);
    key(field('search'), { key: 'Enter' });
    expect(view.state.selection.main.from).toBe(4);
    key(field('search'), { key: 'Enter', shiftKey: true });
    expect(view.state.selection.main.from).toBe(0);
  });

  it('replaces one match with Enter in the replace field, then all', () => {
    make('cat cat cat');
    openSearchPanel(view);
    type('search', 'cat');
    button('toggleReplace').click();
    type('replace', 'dog');
    // The first press lands on the match, the next replaces it (CodeMirror and VS Code alike).
    key(field('replace'), { key: 'Enter' });
    expect(view.state.doc.toString()).toBe('cat cat cat');
    key(field('replace'), { key: 'Enter' });
    expect(view.state.doc.toString()).toBe('dog cat cat');
    button('replaceAll').click();
    expect(view.state.doc.toString()).toBe('dog dog dog');
  });

  it('replaces with a regular expression and honours case', () => {
    make('Cat cat CAT');
    openSearchPanel(view);
    type('search', 'cat');
    type('replace', 'dog');
    button('toggleReplace').click();
    button('case').click();
    expect(button('case').getAttribute('aria-pressed')).toBe('true');
    button('replaceAll').click();
    expect(view.state.doc.toString()).toBe('Cat dog CAT');
    button('case').click();
    type('search', 'd(o)g');
    button('re').click();
    type('replace', '$1$1');
    button('replaceAll').click();
    expect(view.state.doc.toString()).toBe('Cat oo CAT');
  });

  it('toggles with Alt+C, Alt+W, Alt+R', () => {
    make('cat');
    openSearchPanel(view);
    key(field('search'), { key: 'c', altKey: true });
    key(field('search'), { key: 'w', altKey: true });
    key(field('search'), { key: 'r', altKey: true });
    const query = getSearchQuery(view.state);
    expect([query.caseSensitive, query.wholeWord, query.regexp]).toEqual([true, true, true]);
  });

  it('Ctrl+H opens the replace row and focuses the replace field', () => {
    make('cat');
    expect(openReplace(view)).toBe(true);
    expect(parent.querySelector('.cm-search')!.getAttribute('data-replace')).toBe('open');
    expect(replaceRowOpen(view.state)).toBe(true);
    expect(document.activeElement).toBe(field('replace'));
    // Chevron folds it back and returns to the find field.
    button('toggleReplace').click();
    expect(parent.querySelector('.cm-search')!.getAttribute('data-replace')).toBe('closed');
    expect(replaceRowOpen(view.state)).toBe(false);
    expect(document.activeElement).toBe(field('search'));
  });

  it('Escape closes it and gives the editor focus back', () => {
    make('cat');
    view.focus();
    openSearchPanel(view);
    expect(document.activeElement).toBe(field('search'));
    key(field('search'), { key: 'Escape' });
    expect(searchPanelOpen(view.state)).toBe(false);
    expect(parent.querySelector('.cm-search')).toBeNull();
  });

  it('closes from its button', () => {
    make('cat');
    openSearchPanel(view);
    button('closeFind').click();
    expect(searchPanelOpen(view.state)).toBe(false);
  });

  it('has no replace controls in a read-only editor', () => {
    make('cat', true);
    openSearchPanel(view);
    expect(parent.querySelector('input[name=replace]')).toBeNull();
    expect(parent.querySelector('button[name=toggleReplace]')).toBeNull();
    expect(parent.querySelector('button[name=replaceAll]')).toBeNull();
    expect(openReplace(view)).toBe(true);
  });

  it('honors a collapsed replace row when text is left in the replace field', () => {
    make('cat');
    openReplace(view);
    type('search', 'cat');
    type('replace', 'dog');
    button('toggleReplace').click();
    expect(replaceRowOpen(view.state)).toBe(false);
    button('closeFind').click();
    openSearchPanel(view);
    expect(getSearchQuery(view.state).replace).toBe('dog');
    expect(parent.querySelector('.cm-search')!.getAttribute('data-replace')).toBe('closed');
    expect(replaceRowOpen(view.state)).toBe(false);
  });

  it('leaves Enter on a button to the button', () => {
    make('cat cat cat');
    openSearchPanel(view);
    type('search', 'cat');
    vi.advanceTimersByTime(80);
    key(field('search'), { key: 'Enter' });
    key(field('search'), { key: 'Enter' });
    expect(view.state.selection.main.from).toBe(4);
    // Enter on Previous is not "next": the browser's own click does the stepping.
    const before = view.state.selection.main.from;
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    button('prev').dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(view.state.selection.main.from).toBe(before);
    // The combined shortcuts still work from anywhere in the widget.
    const all = new KeyboardEvent('keydown', {
      key: 'Enter',
      altKey: true,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    button('prev').dispatchEvent(all);
    expect(all.defaultPrevented).toBe(true);
  });

  it('restores an open replace row even when both fields are empty', () => {
    make('cat');
    openReplace(view);
    rememberSearch({
      state: view.state,
      startState: EditorState.create({ doc: 'cat' }),
    } as unknown as ViewUpdate);
    expect(readSearchMemory()).toMatchObject({ open: true, replaceOpen: true, search: '' });
    button('closeFind').click();
    rememberSearch({
      state: view.state,
      startState: EditorState.create({ doc: 'cat', extensions: [search({ top: true })] }),
    } as unknown as ViewUpdate);
    expect(readSearchMemory()).toMatchObject({ open: false, replaceOpen: true });
    view.destroy();
    parent.replaceChildren();
    make('dog');
    restoreSearch(view);
    expect(replaceRowOpen(view.state)).toBe(true);
    openSearchPanel(view);
    expect(parent.querySelector('.cm-search')!.getAttribute('data-replace')).toBe('open');
  });

  it('remembers the replace row with the rest of the find state', () => {
    make('cat');
    openReplace(view);
    type('search', 'cat');
    expect(readSearchMemory()).toMatchObject({ open: false });
    rememberSearch({
      state: view.state,
      startState: EditorState.create({ doc: 'cat' }),
    } as unknown as ViewUpdate);
    expect(readSearchMemory()).toMatchObject({ open: true, replaceOpen: true, search: 'cat' });
    view.destroy();
    parent.replaceChildren();
    make('dog');
    restoreSearch(view);
    expect(parent.querySelector('.cm-search')!.getAttribute('data-replace')).toBe('open');
    expect(field('search').value).toBe('cat');
    resetSearchMemory();
  });
});
});


describe("listDot", () => {
const views: EditorView[] = [];

afterEach(() => views.splice(0).forEach((view) => view.destroy()));

function editor(doc = '-', readOnly = false) {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [history(), listDot, EditorState.readOnly.of(readOnly)],
    }),
  });
  views.push(view);
  return view;
}

function space(view: EditorView) {
  const head = view.state.selection.main.head;
  let handled = false;
  view.state
    .facet(EditorView.inputHandler)
    .some(
      (handler) =>
        (handled = handler(view, head, head, ' ', () =>
          view.state.update({ changes: { from: head, insert: ' ' } }),
        )),
    );
  return handled;
}

function backspace(view: EditorView) {
  view.contentDOM.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }),
  );
}

it('converts after indentation and restores the space with Backspace or undo', () => {
  for (const restore of [backspace, undo]) {
    const view = editor('  -');
    expect(space(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('  • ');
    restore(view);
    expect(view.state.doc.toString()).toBe('  - ');
  }
});

it.each(['word -', '--', '<bold\n-', '<title text [\n-', '/*\n-', '// -'])(
  'refuses protected or non-leading input: %s',
  (doc) => {
    expect(space(editor(doc))).toBe(false);
  },
);

it('refuses read-only and composition, and leaves programmatic/pasted changes alone', () => {
  expect(space(editor('-', true))).toBe(false);
  const view = editor();
  Object.defineProperty(view, 'composing', { value: true, configurable: true });
  expect(space(view)).toBe(false);
  Object.defineProperty(view, 'composing', { value: false });
  expect(space(view)).toBe(true);
  const pasted = editor('');
  pasted.dispatch({ changes: { from: 0, insert: '- ' }, userEvent: 'input.paste' });
  expect(pasted.state.doc.toString()).toBe('- ');
});

it('expires immediate restore after another edit or caret movement', () => {
  for (const edit of [false, true]) {
    const view = editor();
    space(view);
    view.dispatch(edit ? { changes: { from: 2, insert: 'x' } } : { selection: { anchor: 0 } });
    backspace(view);
    expect(view.state.doc.toString()).toContain('•');
  }
});

it('refuses a replacement range and multiple carets', () => {
  const view = editor('-');
  let handled = false;
  view.state.facet(EditorView.inputHandler).some(handler => handled = handler(view, 0, 1, ' ', () => view.state.update({})));
  expect(handled).toBe(false);
  const multiple = new EditorView({ state: EditorState.create({ doc: '-\n-', selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(3)]), extensions: [listDot, EditorState.allowMultipleSelections.of(true)] }) });
  views.push(multiple);
  expect(space(multiple)).toBe(false);
});

it('leaves a dropped hyphen and space unchanged', () => {
  const view = editor('');
  view.dispatch({ changes: { from: 0, insert: '- ' }, userEvent: 'input.drop' });
  expect(view.state.doc.toString()).toBe('- ');
});


it.each(['// a < comparison\n-', '/* a < comparison */\n-', 'Damage < 10\n-'])(
  'converts after completed comments and comparison prose: %s', doc => {
    const view = editor(doc);
    expect(space(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(doc.slice(0, -1) + '• ');
  },
);

it.each(['<bold value > 10\n-', '<title value > 10 [\n-'])(
  'refuses an unfinished tag even after a bare greater-than: %s', doc => {
    expect(space(editor(doc))).toBe(false);
  },
);
});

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
    expect(buttons()).toEqual(['Untag']);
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
  it('reads the page selection only after the new text is in, so a step lays out once', () => {
    const show = (value: string, hash: number, stepping: boolean) =>
      act(() =>
        root.render(
          <ClarityEditor
            value={value}
            tooltipHash={hash}
            lang="en"
            globals={globals}
            onChange={() => {}}
            stepping={stepping}
          />,
        ),
      );
    show('Previous item', 10, false);
    const content = host.querySelector('.cm-content')!;
    const selection = document.getSelection()!;
    selection.setBaseAndExtent(content.querySelector('.cm-line')!, 0, content, 1);
    const shown: string[] = [];
    const read = vi.spyOn(document, 'getSelection').mockImplementation(() => {
      shown.push(content.textContent ?? '');
      return selection;
    });
    show('Newest item', 20, true);
    read.mockRestore();
    expect(shown.length).toBeGreaterThan(0);
    expect(new Set(shown)).toEqual(new Set(['Newest item']));
    // Another control owns the focus: the old range is gone.
    expect(selection.rangeCount).toBe(0);
  });
  it('keeps the caret and selection when a step ends on the text it began on', () => {
    const show = (stepping: boolean) =>
      act(() =>
        root.render(
          <ClarityEditor
            value="One text"
            tooltipHash={10}
            lang="en"
            globals={globals}
            onChange={() => {}}
            stepping={stepping}
          />,
        ),
      );
    show(false);
    const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
    act(() => view.dispatch({ selection: { anchor: 3, head: 6 } }));
    show(true);
    show(false);
    expect(view.state.selection.main).toMatchObject({ anchor: 3, head: 6 });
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


describe('followKeptMarkup', () => {
  // The keyboard's text, as Android Chrome gives it to CodeMirror.
  it.each([
    ['its hidden ending was kept: the keyboard starts anew', 36, '', 1],
    ['all of it went', 35, '', 0],
    ['more of it went (a whole symbol)', 30, '', 0],
    ['it was typed over', 36, 'w', 0],
  ])('a deletion of 35 to 38, and %s', (_, caret, text, restarts) => {
    const view = new EditorView({ parent: document.body });
    const context = Object.assign(new EventTarget(), { selectionStart: caret });
    Object.assign(view.contentDOM, { editContext: context });
    const stop = followKeptMarkup(view);
    view.focus();
    let blurs = 0;
    view.contentDOM.addEventListener('blur', () => blurs++);
    const deletion = { updateRangeStart: 35, updateRangeEnd: 38, text };
    context.dispatchEvent(Object.assign(new Event('textupdate'), deletion));
    expect(blurs).toBe(restarts);
    expect(document.activeElement).toBe(view.contentDOM);
    stop();
    view.destroy();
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

  it('accepts the browser range that maps to the editor anchor and head', () => {
    const { view, host } = mount('Grants 20%', 0, 6);
    expect(nativeSelectionMatches(view, select(0, 6))).toBe(true);
    expect(nativeSelectionMatches(view, select(0, 6, true))).toBe(false);
    view.dispatch({ selection: { anchor: 6, head: 0 } });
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
  it('accepts the caret where the editor has it, and only there', () => {
    const { view, host } = mount('Grants 20%', 3, 3);
    expect(nativeSelectionMatches(view, select(3, 3))).toBe(true);
    expect(nativeSelectionMatches(view, select(4, 4))).toBe(false);
    expect(nativeSelectionMatches(view, select(3, 5))).toBe(false);
    view.destroy();
    host.remove();
  });

});
});

describe("elementTags", () => {
const globals: MarkupGlobals = { variables: '', titles: '' };

const solar = markupOptions.find((option) => option.id === 'icon:solar')!;

const coolingBaubles =
  'Collecting an Orb of Power or Elemental Pickup dissipates <enhanced/>${33+#d}% Weapon damage.';

const tooltip = (hash: number, text: string): Tooltip => ({
  hash,
  associated: [],
  text: { en: { text, updatedAt: '2026-11-27T00:00:00Z', updatedBy: 'fixture' } },
});


function legacyText(text: string, variables: string, type = 'Weapon Perk') {
  const tooltips = [tooltip(1, ''), tooltip(2, variables), tooltip(3, ''), tooltip(100, text)];
  const facts = Object.fromEntries(tooltips.map(({ hash }) => [hash, { type, name: 'Test' }]));
  const input = JSON.parse(
    JSON.stringify({ perks: exportLegacy(tooltips, 0, facts) }),
  ) as LegacyInput;
  return new TextDecoder().decode(buildLegacy(input, 'clarityV2'));
}


function state(doc: string, from: number, to = from) {
  return EditorState.create({ doc, selection: EditorSelection.range(from, to) });
}

const select = (doc: string, word: string, occurrence = 0) => {
  let from = -1;
  for (let i = 0; i <= occurrence; i++) from = doc.indexOf(word, from + 1);
  return state(doc, from, from + word.length);
};

const wrapTransaction = (at: EditorState, element: string, context: MarkupGlobals) =>
  tryWrapTransaction(at, element, context)?.transaction ?? null;

const wrapped = (doc: string, word: string, element = 'solar', occurrence = 0) =>
  wrapTransaction(select(doc, word, occurrence), element, globals)?.state.doc.toString() ?? null;


describe('wrap rules', () => {
  it('wraps a plain selection, never trimmed, and keeps every other byte', () => {
    expect(wrapped('Gain Scorch stacks.', 'Scorch')).toBe('Gain <solar Scorch /> stacks.');
    expect(wrapped('Gain Scorch stacks.', ' Scorch')).toBe('Gain<solar  Scorch /> stacks.');
    expect(wrapped('a Void Breach b', 'Void Breach', 'void')).toBe('a <void Void Breach /> b');
  });

  it('lowered, a wrap is the old text with the icon in front of the selection', () => {
    for (const [doc, word] of [
      ['Gain Scorch stacks.', 'Scorch'],
      ['<pve/>Applies Jolt.', 'Jolt'],
      ['title Info (\nApplies Slow.\n)', 'Slow'],
      ['Base.\nenhanced (\nLonger Radiant.\n)', 'Radiant'],
      ['<enhanced/>${33+#d}% boosts Scorch.', 'Scorch'],
      ['Gain ${} Scorch.', 'Scorch'],
      ['#Unresolved Scorch.', 'Scorch'],
      ['Gain Scorch /* notes */ now.', 'Scorch'],
      ['Gain /* notes */ Scorch now.', 'Scorch'],
      ['Gain Scorch // notes', 'Scorch'],
      ['Gain /* notes\nMore notes */ Scorch now.', 'Scorch'],
    ]) {
      const at = doc.indexOf(word);
      expect(lowerElementTags(wrapped(doc, word)!)).toBe(
        `${doc.slice(0, at)}<solar/>${doc.slice(at)}`,
      );
    }
  });

  it('exports the tagged Cooling Baubles line as its hand-written legacy equivalent', () => {
    const doc = `var d = 5\n${coolingBaubles}`;
    const tagged = wrapped(doc, 'Elemental Pickup')!;
    const lowered = doc.replace('Elemental Pickup', '<solar/>Elemental Pickup');
    expect(lowerElementTags(tagged)).toBe(lowered);
    // The published text keeps the tag; the export engine lowers it for the legacy files.
    const main = (text: string) => {
      const row = exportLegacy([tooltip(42, text)], 0)[42]!;
      return isLegacyAliasStub(row) ? undefined : row.editor.en?.main;
    };
    expect(main(tagged)).toContain('<solar Elemental Pickup />');
    expect(lowerElementTags(main(tagged)!)).toBe(main(lowered));
  });

  it.each([
    ['#fragment 3} damage.', 'var fragment = ${2+'],
    [
      'title Stats (\n#outer 3} damage.\n)\n<title Stats [Stats] />',
      'var outer = #inner\nvar inner = ${2+',
    ],
  ])(
    'preserves the converter damage in %s when the selected digit is in an expanded formula',
    (doc, variables) => {
      const g = { ...globals, variables };
      const selected = select(doc, '3');
      const view = new EditorView({
        state: EditorState.create({
          doc,
          selection: selected.selection,
          extensions: [suggestConfiguration({ globals: g })],
        }),
      });
      try {
        const item = requestItems(suggestContext(view.state, true)!, view.state, g).find(
          ({ id }) => id === solar.id,
        )!;
        expect(insertItem(view, item, { typed: false })).toBe('tag-unclosed');
        expect(view.state.doc.toString()).toBe(doc);
      } finally {
        view.destroy();
      }
      expect(tryWrapTransaction(selected, 'solar', g)).toEqual({ rejection: 'tag-unclosed' });
      expect(markupTransaction(selected, solar, g)).toBeNull();
      expect(JSON.stringify(parseMarkup(selected.doc.toString(), g).lines)).toContain('5 damage.');
      expect(legacyText(selected.doc.toString(), variables)).toContain('5 damage.');
      expect(legacyText(doc.replace('3}', '<solar 3 />}'), variables)).toContain('2 damage.');
    },
  );

  it('refuses any tag while a variable holds an unclosed comment', () => {
    const doc = 'import main from 42\nHidden text\n*/Scorch.';
    const g = { ...globals, variables: 'var fragment = /*', imports: { '42': '#fragment' } };
    expect(parseMarkup(doc, g).lines[0].linesContent?.[0].text).toBe('Scorch.');
    for (const word of ['Hidden text', 'Scorch'])
      expect(tryWrapTransaction(select(doc, word), 'solar', g)).toEqual({
        rejection: 'tag-unclosed',
      });
    expect(markupTransaction(select(doc, 'Hidden text'), solar, g)).toBeNull();
  });

  it('refuses the catalyst tag that the globals-in-place export would change from 5 to 2', () => {
    const doc = 'Base.\nenhanced (\nEnhanced.\n)\ncatalyst (\n#example 3} damage.\n)';
    const g = { ...globals, variables: 'var example = ${2+', type: 'Weapon Catalyst Exotic' };
    expect(tryWrapTransaction(select(doc, '3'), 'solar', g)).toEqual({ rejection: 'tag-unclosed' });
  });

  it('refuses for an unclosed block in an import, never for closed ones', () => {
    const doc = 'import main from 42\nGain Scorch.';
    const closed = { ...globals, variables: 'var x = ${2+3}', imports: { '42': 'A /* b */ c' } };
    expect(wrapTransaction(select(doc, 'Scorch'), 'solar', closed)?.state.doc.toString()).toBe(
      doc.replace('Scorch', '<solar Scorch />'),
    );
    const open = { ...globals, imports: { '42': 'A /* b' } };
    expect(tryWrapTransaction(select(doc, 'Scorch'), 'solar', open)).toEqual({
      rejection: 'tag-unclosed',
    });
    // An unclosed draft elsewhere in the catalogue that this tooltip does not import is ignored.
    const unrelated = { ...globals, imports: { '42': 'A', '11551321': '/* Check the duration' } };
    expect(wrapTransaction(select(doc, 'Scorch'), 'solar', unrelated)?.state.doc.toString()).toBe(
      doc.replace('Scorch', '<solar Scorch />'),
    );
  });

  it.each([
    ['a line comment', '// was ${2\nGain Scorch.'],
    ['a comment after text', 'Gain Scorch. // was ${2'],
    ['a closed block comment', '/* was ${2\nand ${3 */\nGain Scorch.'],
  ])('ignores an unclosed maths block in %s, here and in an import', (_, doc) => {
    expect(wrapped(doc, 'Scorch')).toBe(doc.replace('Scorch', '<solar Scorch />'));
    const importing = 'import main from 42\nGain Jolt.';
    const g = { ...globals, imports: { '42': doc } };
    expect(wrapTransaction(select(importing, 'Jolt'), 'arc', g)?.state.doc.toString()).toBe(
      importing.replace('Jolt', '<arc Jolt />'),
    );
  });

  it.each([
    ['in an unclosed comment', 'Gain Scorch.\n/* was ${2'],
    ['before a comment that holds another', 'Gain Scorch.\nDeals ${2 // was ${3'],
    ['in the comment of a variable, which goes where the variable does', 'var x = 5 // ${2\nGain Scorch.'],
  ])('still refuses an unclosed maths block %s', (_, doc) => {
    expect(tryWrapTransaction(select(doc, 'Scorch'), 'solar', globals)).toEqual({
      rejection: 'tag-unclosed',
    });
  });

  it('does not take a braced reference for the closing brace of a maths block', () => {
    const open = 'var damage = 20\nApplies Scorch.\nDeals ${#{damage}% damage.';
    expect(tryWrapTransaction(select(open, 'Scorch'), 'solar', globals)).toEqual({
      rejection: 'tag-unclosed',
    });
    const closed = open.replace('#{damage}%', '#{damage}}%');
    expect(wrapTransaction(select(closed, 'Scorch'), 'solar', globals)?.state.doc.toString()).toBe(
      closed.replace('Scorch', '<solar Scorch />'),
    );
  });

  it('judges a table selection that ends at the cell marker by its output', () => {
    const doc = '< table wide >\n| <solar/>Scorch | 10%\n<$>';
    const tagged = doc.replace('<solar/>Scorch ', '<solar Scorch  />');
    expect(legacyText(tagged, '')).toBe(legacyText(doc, ''));
    expect(wrapped(doc, 'Scorch ')).toBe(tagged);
  });

  it('detects the formula that a literal empty marker can form with a later brace', () => {
    const doc = 'Gain ${} Scorch ${3}.';
    expect(parseMarkup(doc, globals).lines[0].linesContent?.[0].text).toBe('Gain 3.');
    expect(tryWrapTransaction(select(doc, 'Scorch'), 'solar', globals)).toEqual({
      rejection: 'tag-invisible',
    });
  });

  it('allows the literal formula shape formed only after comment cleanup', () => {
    const doc = 'Gain $/* cut */{2 Scorch}.';
    const tagged = wrapTransaction(select(doc, 'Scorch'), 'solar', globals);
    expect(tagged?.state.doc.toString()).toBe('Gain $/* cut */{2 <solar Scorch />}.');
    expect(legacyText(doc, '')).toContain('Gain ${2 Scorch}.');
    expect(legacyText(tagged!.state.doc.toString(), '')).toMatch(
      /"classNames":\s*\[\s*"solar"\s*\]/,
    );
  });

  it('refuses a table tag when the legacy consumer applies the icon to the whole row', () => {
    const doc = '< table wide >\n| Amplified | 10%\n<$>';
    expect(tryWrapTransaction(select(doc, 'Amplified'), 'solar', globals)).toEqual({
      rejection: 'tag-output',
    });
  });

  it('groups an existing table icon with its text when the legacy bytes stay identical', () => {
    const doc = '< table wide >\n| <solar/>Scorch | 10%\n<$>';
    const tagged = doc.replace('<solar/>Scorch', '<solar Scorch />');
    expect(legacyText(tagged, '')).toBe(legacyText(doc, ''));
    expect(
      tryWrapTransaction(
        select(doc, 'Scorch'),
        'solar',
        globals,
      )?.transaction?.state.doc.toString(),
    ).toBe(tagged);
  });

  it('tags a common line that renders unchanged across all three condition types', () => {
    const doc =
      'Common Scorch.\nenhanced (\nEnhanced.\n)\ncatalyst (\nCatalyst.\n)\nexotic perk (\nExotic.\n)';
    expect(wrapped(doc, 'Scorch')).toBe(doc.replace('Scorch', '<solar Scorch />'));
  });

  it('checks a translated line with numbered text using the same values as export', () => {
    const doc = 'Scorch inflige #{=1} points.';
    const g = {
      ...globals,
      lang: 'fr' as const,
      numberInput: {
        english: 'Scorch deals 7 damage.',
        lang: 'fr' as const,
        fallback: false,
        values: new Map([[1, '7']]),
      },
    };
    expect(wrapTransaction(select(doc, 'Scorch'), 'solar', g)?.state.doc.toString()).toBe(
      doc.replace('Scorch', '<solar Scorch />'),
    );
  });

  it('refuses a shared-line tag while a variable holds an unclosed formula', () => {
    const doc = '#fragment 3} damage.\nenhanced (\nExtra.\n)';
    const variables = 'var fragment = ${2+';
    const enhanced = 'Weapon Trait Enhanced';
    const g = { ...globals, variables, type: 'Weapon Perk' };
    expect(legacyText(doc, variables, enhanced)).toContain('5 damage.');
    expect(legacyText(doc.replace('3}', '<solar 3 />}'), variables, enhanced)).toContain(
      '2 damage.',
    );
    expect(tryWrapTransaction(select(doc, '3'), 'solar', g)).toEqual({
      rejection: 'tag-unclosed',
    });
  });

  it.each([
    ['enhanced', 'Weapon Trait Enhanced'],
    ['catalyst', 'Weapon Catalyst Exotic'],
    ['exotic perk', 'Weapon Perk Exotic'],
  ])(
    'checks the %s body in its consuming type, including when that body is inactive',
    (condition, type) => {
      const doc = `Base.\n${condition} (\n#start 3} damage and Scorch.\n)`;
      const variables = 'var start = ${2+';
      const g = { ...globals, variables, type: 'Weapon Perk' };
      expect(legacyText(doc, variables, type)).toContain('5 damage and Scorch.');
      for (const word of ['3', 'Scorch'])
        expect(tryWrapTransaction(select(doc, word), 'solar', g)).toEqual({
          rejection: 'tag-unclosed',
        });
    },
  );

  it('rechecks maths formed in a referenced title after comment cleanup', () => {
    const doc = 'title Info (\n$/* cut */{2 Scorch}.\n)\n<title Info [Info] />';
    expect(wrapTransaction(select(doc, 'Scorch'), 'solar', globals)).toBeNull();
  });

  it('refuses tagging while an imported export holds an unclosed comment', () => {
    const doc = 'import main from 42\nignored\n*/10 />\nplain';
    const imported = {
      ...globals,
      imports: {
        '42': 'import Shared from global',
        '1': 'export Shared (\n<bold Damage > /*\n)',
      },
    };
    expect(
      parseMarkup(doc, imported).lines.flatMap((line) => line.linesContent ?? []),
    ).toContainEqual({ text: 'Damage > 10', classNames: ['bold'] });
    expect(wrapTransaction(select(doc, '10'), 'solar', imported)).toBeNull();
    for (const word of ['ignored', 'plain'])
      expect(tryWrapTransaction(select(doc, word), 'solar', imported)).toEqual({
        rejection: 'tag-unclosed',
      });
  });

  it('tags prose after a comment formed by an empty variable, and refuses an unresolved import cycle', () => {
    const doc = '/#empty* hidden\n*/visible';
    const expanded = { ...globals, variables: 'var empty = empty' };
    expect(parseMarkup(doc, expanded).lines[0].linesContent?.[0].text).toBe('visible');
    expect(wrapTransaction(select(doc, 'visible'), 'solar', expanded)?.state.doc.toString()).toBe(
      '/#empty* hidden\n*/<solar visible />',
    );
    const cyclic = 'import main from 42\nplain';
    const imports = { '42': 'import main from 42' };
    expect(tryWrapTransaction(select(cyclic, 'plain'), 'solar', { ...globals, imports })).toEqual({
      rejection: 'tag-unresolved',
    });
  });

  it('absorbs the same icon right before the selection, and no other', () => {
    expect(wrapped('Gain <solar/>Scorch.', 'Scorch')).toBe('Gain <solar Scorch />.');
    expect(lowerElementTags(wrapped('Gain <solar/>Scorch.', 'Scorch')!)).toBe(
      'Gain <solar/>Scorch.',
    );
    // Another element's icon stays; a spaced pair is not absorbed (the space stays outside).
    expect(wrapped('Gain <arc/>Scorch.', 'Scorch')).toBe('Gain <arc/><solar Scorch />.');
    expect(wrapped('Gain <solar/> Scorch.', 'Scorch')).toBe('Gain <solar/> <solar Scorch />.');
    expect(wrapped('<solar/><solar/>Scorch', 'Scorch')).toBe('<solar/><solar Scorch />');
  });

  it('checks the wrap for the element chosen, not only for Solar (code review F2)', () => {
    // The icon before the selection belongs to an unclosed token: it is not absorbed, and
    // whatever is written lowers to the old line plus the icon, or nothing is written.
    for (const element of ['arc', 'solar']) {
      const doc = '<yellow <arc/>Jolt now';
      const result = wrapped(doc, 'Jolt', element);
      if (result !== null)
        expect(lowerElementTags(result)).toBe(doc.replace('Jolt', `<${element}/>Jolt`));
    }
    // Ctrl+Space offers no wrap that fails for its element.
    const view = select('<yellow <arc/>Jolt now', 'Jolt');
    for (const item of requestItems(suggestContext(view, true)!, view, globals))
      if (item.wrap) {
        const next = view
          .update({
            changes: { from: item.from, to: item.to, insert: item.insert },
          })
          .state.doc.toString();
        expect(lowerElementTags(next)).toBe(
          '<yellow <arc/>' + /^<([a-z]+) /.exec(item.insert)![0].trim() + '/>Jolt now',
        );
      }
  });

  it.each([
    ['nothing selected', state('Gain Scorch', 3), 'none'],
    ['two lines', state('Gain\nScorch', 2, 8), tagRefusals.line],
    ['only spaces', select('Gain   Scorch', '   '), tagRefusals.blank],
    ['crosses a tag', select('Gain <yellow Scorch /> now', 'Scorch /> now'), tagRefusals.tag],
    ['inside a colour tag', select('Gain <yellow Scorch /> now', 'Scorch'), tagRefusals.inside],
    ['inside a title', select('See <title details [Info] />', 'details'), tagRefusals.inside],
    ['inside a tag already', select('Gain <solar Scorch /> now', 'Scorch'), tagRefusals.inside],
    ['an icon in it', select('Gain <solar/>Scorch', '<solar/>Scorch'), tagRefusals.tag],
    ['a table pipe', select('< table wide >\n| a | b\n<$>', 'a | b'), tagRefusals.cell],
    ['a variable', select('var X = 1\nGain #X now', '#X now'), tagRefusals.variable],
    ['part of a variable', select('Gain #Scorch now', 'Scorch'), tagRefusals.variable],
    ['part of a number reference', select('Gain #{=33} now', '33'), tagRefusals.variable],
    ['a formula', select('Gain ${2*3} now', '${2*3}'), tagRefusals.formula],
    ['inside maths', select('Gain ${2*3} now', '2*3'), tagRefusals.formula],
    ['a value pair arm', select('Gain {{Slow}{Scorch}} now', 'Scorch'), tagRefusals.formula],
    ['a comment', select('Gain /* x */ now', '/* x */'), tagRefusals.comment],
    ['inside a comment', select('Gain /* notes\nScorch */ now', 'Scorch'), tagRefusals.comment],
    ['inside a line comment', select('Gain // Scorch', 'Scorch'), tagRefusals.comment],
    ['an import line', select('import Scorch from global', 'Scorch'), tagRefusals.declaration],
    ['a declaration line', select('var X = Scorch', 'Scorch'), tagRefusals.declaration],
    ['an unclosed < before it', select('a <b Scorch c', 'Scorch'), tagRefusals.tag],
  ])('%s', (_, at, expected) => {
    const result = tagSelection(at);
    expect(result.kind === 'refused' ? result.reason : result.kind).toBe(expected);
  });

  it('several selections are refused', () => {
    const at = EditorState.create({
      doc: 'Scorch and Jolt',
      extensions: EditorState.allowMultipleSelections.of(true),
      selection: EditorSelection.create([
        EditorSelection.range(0, 6),
        EditorSelection.range(11, 15),
      ]),
    });
    expect(tagSelection(at)).toEqual({ kind: 'refused', reason: tagRefusals.ranges });
  });
});


describe('Ctrl+Space with a selection', () => {
  it('the element symbols wrap a wrappable selection; other symbols go in front as before', () => {
    const at = select('Gain <solar/>Scorch.', 'Scorch');
    const context = suggestContext(at, true)!;
    const items = requestItems(context, at, globals);
    const wrap = items.find((item) => item.id === 'icon:solar')!;
    expect(wrap).toMatchObject({
      hint: 'wrap',
      insert: '<solar Scorch />',
      from: 5,
      to: 19,
      wrap: true,
    });
    expect(wrap.preview).toBe('Gain <solar Scorch />.');
    const other = items.find((item) => item.id === 'icon:primary')!;
    expect(other).toMatchObject({ insert: '<primary/>', from: 13, to: 13 });
  });

  it('a selection that cannot be tagged keeps the icon insert', () => {
    const at = select('Gain Scorch\nnow', 'Scorch\nnow');
    const context = suggestContext(at, true)!;
    const item = requestItems(context, at, globals).find((entry) => entry.id === 'icon:solar')!;
    expect(item.insert).toBe('<solar/>');
    expect(item.wrap).toBeUndefined();
  });
});


describe('in the editor', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  /** The editor as a page holds it: every change comes back as the new value. */
  function Host({ initial }: { initial: string }) {
    const [value, setValue] = useState(initial);
    return (
      <ClarityEditor markupRow value={value} lang="en" globals={globals} onChange={setValue} />
    );
  }
  function mount(value: string) {
    act(() => root.render(<Host initial={value} />));
    const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
    return { view };
  }
  const row = () => host.querySelector('[data-markup-row]')!;
  const label = () => row().querySelector('[data-tag-mode]');
  const button = (id: string) => row().querySelector<HTMLButtonElement>(`[data-entry="${id}"]`)!;
  const key = (view: EditorView, init: KeyboardEventInit) =>
    runScopeHandlers(
      view,
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
      'editor',
    );

  it('the row says "← Tag selection" for a wrappable selection, and the element button wraps it', () => {
    const { view } = mount('Gain Scorch stacks.');
    expect(label()).toBeNull();
    act(() => view.dispatch({ selection: { anchor: 5, head: 11 } }));
    expect(label()?.textContent).toBe('← Tag selection');
    expect(button('icon:solar').getAttribute('aria-label')).toBe('Tag selection as Solar');
    expect(button('icon:solar').dataset.wrap).toBe('true');
    expect(button('icon:primary').dataset.wrap).toBeUndefined();
    act(() => button('icon:solar').click());
    expect(view.state.doc.toString()).toBe('Gain <solar Scorch /> stacks.');
    expect(view.state.selection.main.head).toBe('Gain <solar Scorch />'.length);
    expect(label()).toBeNull();
    // Undo restores the text and the selection; redo tags it again.
    act(() => void undo(view));
    expect(view.state.doc.toString()).toBe('Gain Scorch stacks.');
    act(() => void redo(view));
    expect(view.state.doc.toString()).toBe('Gain <solar Scorch /> stacks.');
  });

  it('a selection that cannot be tagged shows why; the icon goes in at the caret as before', () => {
    const { view } = mount('Gain <yellow Scorch /> now');
    act(() => view.dispatch({ selection: { anchor: 13, head: 19 } }));
    expect(label()?.getAttribute('title')).toBe(tagRefusals.inside);
    act(() => view.dispatch({ selection: { anchor: 23, head: 26 } }));
    expect(label()?.getAttribute('data-tag-mode')).toBe('wrap');
    act(() => view.dispatch({ selection: { anchor: 0, head: 26 } }));
    expect(label()?.getAttribute('title')).toBe(tagRefusals.tag);
    act(() => button('icon:solar').click());
    expect(view.state.doc.toString()).toBe('Gain <yellow Scorch /> now<solar/>');
    expect(row().querySelector('[data-row-note]')?.textContent).toBe(
      `Symbol inserted at the caret. ${tagRefusals.tag}`,
    );
  });

  it('tags Elemental Pickup from the row even when the same line has an unresolved formula', () => {
    const { view } = mount(coolingBaubles);
    const from = coolingBaubles.indexOf('Elemental Pickup');
    act(() =>
      view.dispatch({ selection: { anchor: from, head: from + 'Elemental Pickup'.length } }),
    );
    expect(label()?.getAttribute('data-tag-mode')).toBe('wrap');
    act(() => button('icon:solar').click());
    expect(view.state.doc.toString()).toBe(
      coolingBaubles.replace('Elemental Pickup', '<solar Elemental Pickup />'),
    );
    expect(row().querySelector('[data-row-note]')).toBeNull();
  });

  it('names the formula when a selection inside it is refused', () => {
    const { view } = mount(coolingBaubles);
    const from = coolingBaubles.indexOf('33');
    act(() => view.dispatch({ selection: { anchor: from, head: from + 2 } }));
    expect(label()?.getAttribute('title')).toBe(tagRefusals.formula);
    act(() => button('icon:solar').click());
    expect(row().querySelector('[data-row-note]')?.textContent).toBe(tagRefusals.formula);
    expect(view.state.doc.toString()).toBe(coolingBaubles);
  });

  it('insertMarkup wraps through the All popover path too', () => {
    const { view } = mount('Gain <solar/>Scorch.');
    act(() => view.dispatch({ selection: { anchor: 13, head: 19 } }));
    expect(insertMarkup(view, solar, globals)).toBe('inserted');
    expect(view.state.doc.toString()).toBe('Gain <solar Scorch />.');
  });

  it('symbol view: the icon, then the tinted text; the markup itself is hidden', () => {
    const { view } = mount('Gain <solar Scorch /> stacks.');
    const tint = host.querySelector<HTMLElement>('.cm-tint-el')!;
    expect(tint.classList.contains('cm-el-solar')).toBe(true);
    expect(tint.textContent).toBe('Scorch');
    const icon = host.querySelector<HTMLElement>('.cm-symbol-tag')!;
    expect(icon.dataset.symbol).toBe('solar');
    expect(host.querySelector('.cm-content')!.textContent).toBe('Gain Scorch stacks.');
    // The icon and the first word share one unbreakable run (never split at a line end).
    const glue = icon.closest('.cm-glue')!;
    expect(glue.textContent).toBe('Scorch');
    // Raw view shows the markup with the same tint on the text.
    act(() => view.dispatch({ effects: toggleRaw.of(true) }));
    expect(host.querySelector('.cm-content')!.textContent).toBe('Gain <solar Scorch /> stacks.');
    expect(host.querySelector('.cm-el-solar')?.textContent).toBe('Scorch');
  });

  it('raw view draws bold text bold, over the syntax colours in it, and nothing around it', () => {
    const { view } = mount('Gain <bold a #X 5% <arrow/> b /> now <pve c />');
    act(() => view.dispatch({ effects: toggleRaw.of(true) }));
    const bold = [...host.querySelectorAll('.cm-tint-bold')].map((el) => el.textContent).join('');
    expect(bold.trim()).toBe('a #X 5% <arrow/> b');
  });

  it('raw view draws no bold in a block comment, also at the start of a line', () => {
    const { view } = mount('/*<bold a />\n<bold b />\n*/ <bold c />\n<bold d />');
    act(() => view.dispatch({ effects: toggleRaw.of(true) }));
    const bold = [...host.querySelectorAll('.cm-tint-bold')].map((el) => el.textContent);
    expect(bold).toEqual([' c ', ' d ']);
  });

  it('a multi-word tag: the icon and only its first word share one unbreakable run', () => {
    mount('Gain <void Void Breaches /> now and <solar/>Scorch stacks.');
    const [tagIcon, symbolIcon] = host.querySelectorAll<HTMLElement>('.cm-symbol');
    expect(tagIcon.closest('.cm-glue')?.textContent).toBe('Void');
    expect(symbolIcon.closest('.cm-glue')?.textContent).toBe('Scorch');
  });

  it('text the preview draws untinted (a variable in it) keeps the icon and no tint', () => {
    mount('var X = 1\nGain <solar #X Scorch />.');
    expect(host.querySelector('.cm-symbol-tag')).not.toBeNull();
    expect(host.querySelector('.cm-tint-el')).toBeNull();
  });

  it('the popover of pinned tagged text: Untag, Remove, and Change element', () => {
    const { view } = mount('Gain <solar Scorch /> now');
    const tag = findTags(view.state.doc.toString())[0]!;
    expect(tag).toMatchObject({ name: 'solar', element: true });
    const pin = () =>
      act(() => {
        const [current] = findTags(view.state.doc.toString());
        view.dispatch({
          selection: { anchor: current!.openTo, head: current!.closeFrom },
          effects: pinTag.of(true),
        });
      });
    const popover = () => host.querySelector<HTMLElement>('.cm-symbol-popover')!;
    const click = (label: string) =>
      act(() =>
        [...popover().querySelectorAll<HTMLButtonElement>('button')]
          .find(
            (element) =>
              element.textContent === label || element.getAttribute('aria-label') === label,
          )!
          .click(),
      );
    pin();
    expect(popover().querySelector('.cm-symbol-name')?.textContent).toBe('Solar');
    expect(popover().querySelector('[aria-pressed="true"]')?.getAttribute('aria-label')).toBe(
      'Solar',
    );
    click('Change to Arc');
    expect(view.state.doc.toString()).toBe('Gain <arc Scorch /> now');
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
      'Scorch',
    );
    click('Untag');
    expect(view.state.doc.toString()).toBe('Gain <arc/>Scorch now');
    act(() => void undo(view));
    expect(view.state.doc.toString()).toBe('Gain <arc Scorch /> now');
    pin();
    click('Remove');
    expect(view.state.doc.toString()).toBe('Gain Scorch now');
  });

  it.each([
    ...['bold', 'pve', 'pvp', 'exotic', 'yellow', 'blue'].map((name) => [
      name,
      'Untag',
      'more #X <arrow/> now',
    ]),
    ...['blue', 'green', 'purple'].map((name) => [name, 'Remove tag (keep the text)', 'more']),
  ])(
    'on pinned %s text, %s keeps the words, and one undo brings the tag back',
    (name, label, words) => {
      const tagged = `Gain <${name} ${words} /> ok`;
      const { view } = mount(tagged);
      const pin = () =>
        act(() => {
          const [tag] = findTags(view.state.doc.toString());
          view.dispatch({
            selection: { anchor: tag!.openTo, head: tag!.closeFrom },
            effects: pinTag.of(true),
          });
        });
      pin();
      act(() =>
        [...host.querySelectorAll<HTMLButtonElement>('.cm-symbol-popover button')]
          .find((button) => button.textContent === label)!
          .click(),
      );
      expect(view.state.doc.toString()).toBe(`Gain ${words} ok`);
      act(() => void undo(view));
      expect(view.state.doc.toString()).toBe(tagged);
      pin();
      act(() => void key(view, { key: 'Backspace', altKey: true }));
      expect(view.state.doc.toString()).toBe(`Gain ${words} ok`);
    },
  );

  it.each(['bold', 'pve', 'pvp', 'exotic', 'yellow', 'blue', 'green', 'purple'])(
    'on a touch screen, a tap on %s text offers Untag',
    (name) => {
      const { view } = mount(`Gain <${name} more /> ok`);
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(pointer: coarse)',
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }));
      vi.spyOn(view, 'posAtCoords').mockReturnValue(`Gain <${name} m`.length);
      const mouse = (type: string, relatedTarget?: Element) =>
        act(() => {
          host
            .querySelector('.cm-tint')!
            .dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget }));
        });
      try {
        mouse('mouseover');
        const untag = host.querySelector<HTMLButtonElement>('.cm-symbol-fix')!;
        expect(untag.textContent).toBe('Untag');
        // In a short text it keeps its height, so the button stays inside it.
        const popover = view.state.facet(showTooltip).find((tooltip) => tooltip);
        expect(popover!.create(view).resize).toBe(false);
        // A tap on the button first leaves the text under it.
        mouse('mouseout', untag);
        act(() => untag.click());
        expect(view.state.doc.toString()).toBe('Gain more ok');
        expect(host.querySelector('.cm-symbol-popover')).toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it.each(['Gain <bold a <pve b /> c />', 'Gain #damage<bold s />', 'Gain <bold #damage />s'])('offers no Untag where %s would then read as other markup', (text) => {
    const { view } = mount(text);
    act(() => {
      const [tag] = findTags(view.state.doc.toString());
      view.dispatch({
        selection: { anchor: tag!.openTo, head: tag!.closeFrom },
        effects: pinTag.of(true),
      });
    });
    const popover = host.querySelector('.cm-symbol-popover')!;
    expect(popover.textContent).toContain('Bold');
    expect(popover.textContent).not.toContain('Untag');
  });

  it('the popover follows a change to an element of the same length, both ways', () => {
    const { view } = mount('Gain <stasis Scorch /> now');
    act(() => {
      const [tag] = findTags(view.state.doc.toString());
      view.dispatch({
        selection: { anchor: tag!.openTo, head: tag!.closeFrom },
        effects: pinTag.of(true),
      });
    });
    const popover = () => host.querySelector<HTMLElement>('.cm-symbol-popover')!;
    const button = (label: string) =>
      [...popover().querySelectorAll<HTMLButtonElement>('button')].find(
        (element) => element.textContent === label || element.getAttribute('aria-label') === label,
      )!;
    const pressed = () =>
      popover().querySelector('[aria-pressed="true"]')?.getAttribute('aria-label');
    act(() => button('Change to Strand').click());
    expect(view.state.doc.toString()).toBe('Gain <strand Scorch /> now');
    expect(pressed()).toBe('Strand');
    expect(popover().querySelector('.cm-symbol-name')?.textContent).toBe('Strand');
    act(() => button('Change to Stasis').click());
    expect(view.state.doc.toString()).toBe('Gain <stasis Scorch /> now');
    expect(pressed()).toBe('Stasis');
    act(() => button('Change to Strand').click());
    act(() => button('Untag').click());
    expect(view.state.doc.toString()).toBe('Gain <strand/>Scorch now');
  });

  it('keys on pinned tagged text: Alt+Backspace untags, Backspace removes', () => {
    const { view } = mount('Gain <void Volatile /> now');
    const pin = () =>
      act(() => {
        const [current] = findTags(view.state.doc.toString());
        view.dispatch({
          selection: { anchor: current!.openTo, head: current!.closeFrom },
          effects: pinTag.of(true),
        });
      });
    pin();
    act(() => void key(view, { key: 'Backspace', altKey: true }));
    expect(view.state.doc.toString()).toBe('Gain <void/>Volatile now');
    act(() => void undo(view));
    pin();
    act(() => void key(view, { key: 'Backspace' }));
    expect(view.state.doc.toString()).toBe('Gain Volatile now');
  });

  it('a click on the icon of tagged text pins the tag', () => {
    const { view } = mount('Gain <strand Sever /> now');
    const icon = host.querySelector<HTMLElement>('.cm-symbol-tag')!;
    act(() => {
      icon.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }),
      );
    });
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe('Sever');
    expect(host.querySelector('.cm-symbol-popover')).not.toBeNull();
  });
});
});

describe("markupInsertion", () => {
const globals = { variables: '', titles: 'title Name (\nDescription\n)' };


function preview(text: string, previewGlobals: MarkupGlobals = globals) {
  return renderToStaticMarkup(
    createElement(TooltipPreview, { text, globals: previewGlobals, lang: 'fr', name: 'Fixture' }),
  );
}


/**
 * The retired names are no longer offered (see the last test), but the insertion rules must still
 * protect and recognise existing retired tokens, so these tests build their options by hand.
 */
function option(id: string): MarkupOption {
  const found = markupOptions.find((item) => item.id === id);
  if (found) return found;
  const [kind, name] = id.split(':') as ['inline' | 'line', string];
  if (!markupRetired.includes(name)) throw new Error(`Missing markup option ${id}`);
  return {
    id,
    label: name,
    group: kind === 'inline' ? 'Inline format' : 'Line style',
    kind,
    name,
  };
}


function insert(state: EditorState, markup: MarkupOption) {
  const transaction = markupTransaction(state, markup);
  if (!transaction) throw new Error('Expected insertion to be supported');
  return transaction.state;
}


describe('markup insertion', () => {
  test('offers the parser-defined inline formats, icons and line styles', () => {
    const offered = (name: string) => !markupRetired.includes(name);
    for (const name of [...markupColors, 'background'].filter(offered))
      expect(markupOptions.find((item) => item.id === `inline:${name}`)).toBeTruthy();
    for (const name of markupIcons) expect(option(`icon:${name}`)).toBeTruthy();
    for (const name of markupLineClasses.filter(offered))
      expect(markupOptions.find((item) => item.id === `line:${name}`)).toBeTruthy();
    // Retired names (blue, green, purple, centre, background, break-spaces) are not offered.
    for (const name of markupRetired)
      for (const kind of ['inline', 'line'])
        expect(markupOptions.some((item) => item.id === `${kind}:${name}`)).toBe(false);
    // Tables are retired from the insertion UI: no option writes a table.
    expect(markupOptions.some((item) => item.id.startsWith('table:'))).toBe(false);
    expect(new Set(markupOptions.map((item) => item.id)).size).toBe(markupOptions.length);
  });

  test('wraps a backwards selection and preserves its direction', () => {
    const state = EditorState.create({ doc: 'A word Z', selection: { anchor: 6, head: 2 } });
    const next = insert(state, option('inline:bold'));
    expect(next.doc.toString()).toBe('A <bold word /> Z');
    expect(next.sliceDoc(next.selection.main.from, next.selection.main.to)).toBe('word');
    expect(next.selection.main.anchor).toBeGreaterThan(next.selection.main.head);
  });

  test('wraps each selected line separately, as the parser requires', () => {
    const state = EditorState.create({ doc: 'one\ntwo', selection: { anchor: 0, head: 7 } });
    const next = insert(state, option('inline:blue'));
    expect(next.doc.toString()).toBe('<blue one />\n<blue two />');
    expect(
      parseMarkup(next.doc.toString()).lines.map((line) => line.linesContent?.[0].text),
    ).toEqual(['one', 'two']);
  });

  test.each([
    ['inline:pve', '<pve Text />'],
    ['link', '<link Text [https://example.com] />'],
    ['title', '<title Text [Name] />'],
  ])('inserts %s with selected editable placeholder', (id, expected) => {
    const state = EditorState.create({ doc: 'abc', selection: { anchor: 1 } });
    const next = insert(state, option(id));
    expect(next.doc.toString()).toBe(`a${expected}bc`);
    expect(next.sliceDoc(next.selection.main.from, next.selection.main.to)).toBe('Text');
    expect(markupTransaction(next, option('inline:blue'))).toBeNull();
    const cursor = next.update({ selection: { anchor: next.selection.main.from + 1 } }).state;
    expect(markupTransaction(cursor, option('inline:blue'))).toBeNull();
  });

  test.each([
    ['icon:primary', '<primary/>'],
    ['line:background', '<background/>'],
  ])('%s inserts at the active end without deleting selected text', (id, token) => {
    const state = EditorState.create({ doc: 'abcd', selection: { anchor: 1, head: 3 } });
    expect(insert(state, option(id)).doc.toString()).toBe(`abc${token}d`);
  });

  test('an element icon tags a wrappable selection, and inserts at the active end otherwise', () => {
    const state = EditorState.create({ doc: 'abcd', selection: { anchor: 1, head: 3 } });
    expect(insert(state, option('icon:solar')).doc.toString()).toBe('a<solar bc />d');
    const across = EditorState.create({ doc: 'ab cd', selection: { anchor: 1, head: 4 } });
    const twoLines = across.update({ changes: { from: 2, to: 3, insert: '\n' } }).state;
    expect(insert(twoLines, option('icon:solar')).doc.toString()).toBe(
      ['ab', 'c<solar/>d'].join(String.fromCharCode(10)),
    );
  });

  test('handles multiple selections and leaves insertion separately undoable and redoable', () => {
    let state = EditorState.create({
      doc: 'one two',
      selection: EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(4, 7)]),
      extensions: [history(), EditorState.allowMultipleSelections.of(true)],
    });
    state = insert(state, option('inline:green'));
    expect(state.doc.toString()).toBe('<green one /> <green two />');
    const dispatch = (transaction: { state: EditorState }) => {
      state = transaction.state;
    };
    expect(undo({ state, dispatch })).toBe(true);
    expect(state.doc.toString()).toBe('one two');
    expect(redo({ state, dispatch })).toBe(true);
    expect(state.doc.toString()).toBe('<green one /> <green two />');
  });

  test('undoes insertion separately from preceding typing', () => {
    let state = EditorState.create({ doc: '', extensions: history() });
    state = state.update({ changes: { from: 0, insert: 'word' }, userEvent: 'input.type' }).state;
    state = state.update({ selection: { anchor: 0, head: 4 } }).state;
    state = insert(state, option('inline:bold'));
    const dispatch = (transaction: { state: EditorState }) => {
      state = transaction.state;
    };
    expect(undo({ state, dispatch })).toBe(true);
    expect(state.doc.toString()).toBe('word');
    expect(undo({ state, dispatch })).toBe(true);
    expect(state.doc.toString()).toBe('');
  });

  test.each(['inline:bold', 'inline:blue', 'link', 'title'])(
    'rejects repeated or mixed %s formatting without changing the preview or history',
    (id) => {
      let state = EditorState.create({
        doc: 'French text',
        selection: { anchor: 0, head: 6 },
        extensions: history(),
      });
      state = insert(state, option('inline:bold'));
      const before = state;
      expect(state.doc.toString()).toBe('<bold French /> text');
      expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('French');
      expect(parseMarkup(state.doc.toString()).lines[0].linesContent).toEqual([
        { text: 'French', classNames: ['bold'] },
        { text: ' text' },
      ]);
      expect(markupTransaction(state, option(id))).toBeNull();
      expect(state).toBe(before);
      const dispatch = (transaction: { state: EditorState }) => {
        state = transaction.state;
      };
      expect(undo({ state, dispatch })).toBe(true);
      expect(state.doc.toString()).toBe('French text');
      expect(redo({ state, dispatch })).toBe(true);
      expect(state.doc.toString()).toBe('<bold French /> text');
    },
  );

  test.each([
    ['<bold French />', 'French'],
    ['<link French [https://example.com] />', 'French'],
    ['<title French [Name] />', 'French'],
  ])('rejects selecting inside or across existing token %s', (token, label) => {
    const doc = `before ${token} after`;
    const start = doc.indexOf(token);
    const content = doc.indexOf(label);
    const selections = [
      [content, content + label.length],
      [content + 1, content + 3],
      [start, start + token.length],
      [start - 2, content + 2],
      [content + 2, start + token.length + 2],
      [start + 1, start + 1],
      [content + 1, content + 1],
      [start + token.length - 1, start + token.length - 1],
    ];
    for (const [anchor, head] of selections) {
      for (const id of ['inline:blue', 'link', 'title']) {
        const state = EditorState.create({ doc, selection: { anchor, head } });
        expect(markupTransaction(state, option(id)), `${id}: ${anchor}-${head}`).toBeNull();
        expect(state.doc.toString()).toBe(doc);
        expect(parseMarkup(state.doc.toString())).toEqual(parseMarkup(doc));
      }
    }
  });

  test('rejects insertion at an active cursor within a token for icons and line styles', () => {
    const doc = '<link French [https://example.com] /> text';
    for (const id of ['icon:solar', 'line:background']) {
      const state = EditorState.create({ doc, selection: { anchor: doc.length, head: 7 } });
      expect(markupTransaction(state, option(id))).toBeNull();
    }
  });

  test('preserves actual link and title rendering when formatting their labels is declined', () => {
    const globals = { variables: '', titles: 'title Name (\nDescription\n)' };
    for (const [doc, expected] of [
      ['<link French [https://example.com] />', { text: 'French', link: 'https://example.com' }],
      ['<title French [Name] />', { text: 'French', title: expect.any(Array) }],
    ] as const) {
      const state = EditorState.create({
        doc,
        selection: { anchor: doc.indexOf('French'), head: doc.indexOf('French') + 6 },
      });
      expect(markupTransaction(state, option('inline:bold'))).toBeNull();
      expect(parseMarkup(state.doc.toString(), globals).lines[0].linesContent).toEqual([
        expect.objectContaining(expected),
      ]);
    }
  });

  test('protects variable and math references and ambiguous reference labels', () => {
    for (const doc of ['#damage', '${2+2}', '${2+2']) {
      const state = EditorState.create({ doc, selection: { anchor: 1, head: doc.length } });
      expect(markupTransaction(state, option('inline:bold'))).toBeNull();
    }
    for (const id of ['link', 'title']) {
      for (const doc of [
        'label [other]',
        '[other]',
        'label[other]',
        'label[unfinished',
        'label\t[other]',
        'label\u00a0[other]',
        'first\n[other]',
      ]) {
        const state = EditorState.create({ doc, selection: { anchor: 0, head: doc.length } });
        expect(markupTransaction(state, option(id))).toBeNull();
        expect(parseMarkup(state.doc.toString()).lines.map((line) => line.linesContent)).toEqual(
          doc.split('\n').map((text) => [{ text }]),
        );
        expect(preview(state.doc.toString())).not.toContain('Unsafe link omitted');
      }
    }
  });

  test.each(['inline:bold', 'inline:blue', 'link', 'title', 'icon:solar', 'line:background'])(
    'protects a renderer token after a literal greater-than sign from %s',
    (id) => {
      let state = EditorState.create({
        doc: 'Damage > 10',
        selection: { anchor: 0, head: 11 },
        extensions: history(),
      });
      state = insert(state, option('inline:bold'));
      const doc = state.doc.toString();
      expect(doc).toBe('<bold Damage > 10 />');
      const ten = doc.indexOf('10');
      for (const [anchor, head] of [
        [ten, ten + 2],
        [ten + 2, ten],
        [ten, ten],
        [ten + 1, ten + 1],
        [ten + 2, ten + 2],
        [ten - 1, doc.length - 1],
        [doc.length, ten],
      ]) {
        const selected = state.update({ selection: { anchor, head } }).state;
        const before = preview(selected.doc.toString());
        expect(markupTransaction(selected, option(id)), `${id}: ${anchor}-${head}`).toBeNull();
        expect(selected.selection.main.anchor).toBe(anchor);
        expect(selected.selection.main.head).toBe(head);
        expect(preview(selected.doc.toString())).toBe(before);
        expect(before).toContain('Damage &gt; 10');
        expect(before).not.toContain('&lt;blue');
      }
      const dispatch = (transaction: { state: EditorState }) => {
        state = transaction.state;
      };
      expect(undo({ state, dispatch })).toBe(true);
      expect(state.doc.toString()).toBe('Damage > 10');
      expect(redo({ state, dispatch })).toBe(true);
      expect(preview(state.doc.toString())).toContain('Damage &gt; 10');
    },
  );

  test('protects parser boundaries after stripped line markers and in reference targets', () => {
    for (const doc of [
      '<bold Damage > <blue/> 10 />',
      '<link label [https://example.com/a>b] />',
      '<title label > 10 [Name] />',
      '< table wide >\n| <bold Damage > <background/> 10 />\n<$>',
    ]) {
      const point = doc.includes('example.com') ? doc.indexOf('>b') + 1 : doc.indexOf('10');
      const state = EditorState.create({ doc, selection: { anchor: point, head: point + 1 } });
      for (const id of ['inline:blue', 'icon:solar', 'line:background']) {
        expect(markupTransaction(state, option(id)), `${id}: ${doc}`).toBeNull();
      }
      const html = preview(state.doc.toString());
      expect(html).not.toContain('&lt;blue 10');
      if (doc.startsWith('<link')) {
        expect(parseMarkup(doc, globals).lines[0].linesContent?.[0].link).toBe(
          'https://example.com/a>b',
        );
        expect(html).toContain('href="https://example.com/a&gt;b"');
      }
      if (doc.startsWith('<title')) {
        expect(parseMarkup(doc, globals).lines[0].linesContent?.[0].title).toBeDefined();
        expect(html).toContain('role="tooltip"');
        expect(html).toContain('Description');
      }
    }
    const incomplete = '<bold Damage > 10';
    const state = EditorState.create({
      doc: incomplete,
      selection: { anchor: incomplete.length },
    });
    expect(markupTransaction(state, option('inline:blue'))).toBeNull();
  });

  test('allows adjacent text but rejects mixed selections after an internal greater-than sign', () => {
    const doc = '<bold Damage > 10 /> plain';
    const start = doc.indexOf('plain');
    const adjacent = EditorState.create({ doc, selection: { anchor: start, head: doc.length } });
    const next = insert(adjacent, option('inline:blue'));
    expect(parseMarkup(next.doc.toString()).lines[0].linesContent).toEqual([
      { text: 'Damage > 10', classNames: ['bold'] },
      { text: ' ' },
      { text: 'plain', classNames: ['blue'] },
    ]);
    expect(preview(next.doc.toString())).toContain('Damage &gt; 10');
    const multi = EditorState.create({
      doc,
      selection: EditorSelection.create([
        EditorSelection.range(doc.indexOf('10'), doc.indexOf('10') + 2),
        EditorSelection.range(start, doc.length),
      ]),
      extensions: EditorState.allowMultipleSelections.of(true),
    });
    expect(markupTransaction(multi, option('inline:blue'))).toBeNull();
    expect(multi.doc.toString()).toBe(doc);
    expect(multi.selection.ranges).toHaveLength(2);
  });

  test('preserves resolvable link and title targets for unambiguous labels', () => {
    for (const id of ['link', 'title']) {
      const state = EditorState.create({
        doc: 'label > other]',
        selection: { anchor: 0, head: 14 },
      });
      const next = insert(state, option(id));
      const parsed = parseMarkup(next.doc.toString(), globals).lines[0].linesContent?.[0];
      const html = preview(next.doc.toString());
      if (id === 'link') {
        expect(parsed?.link).toBe('https://example.com');
        expect(html).toContain('href="https://example.com"');
        expect(html).not.toContain('Unsafe link omitted');
      } else {
        expect(parsed?.title?.[0].linesContent?.[0].text).toBe('Description');
        expect(html).toContain('role="tooltip"');
        expect(html).toContain('Description');
      }
      expect(html).toContain('label &gt; other]');
    }
  });

  test.each(['inline:blue', 'link', 'title', 'icon:solar', 'line:blue'])(
    'rejects %s throughout a multiline-comment-joined renderer token',
    (id) => {
      const doc = '<bold Damage > /*\nignored\n*/10 />';
      const ten = doc.indexOf('10');
      const selections = [
        [ten, ten + 2],
        [ten + 2, ten],
        [ten + 1, ten + 1],
        [doc.indexOf('Damage'), ten + 2],
        [ten + 2, doc.indexOf('Damage')],
      ];
      for (const [anchor, head] of selections) {
        let state = EditorState.create({ doc: '', extensions: history() });
        state = state.update({ changes: { from: 0, insert: doc }, userEvent: 'input.type' }).state;
        state = state.update({ selection: { anchor, head } }).state;
        const depth = undoDepth(state);
        const before = preview(doc);
        expect(before).toContain('Damage &gt; 10');
        expect(before).not.toContain('ignored');
        expect(markupTransaction(state, option(id)), `${id}: ${anchor}-${head}`).toBeNull();
        expect(state.doc.toString()).toBe(doc);
        expect(state.selection.main.anchor).toBe(anchor);
        expect(state.selection.main.head).toBe(head);
        expect(undoDepth(state)).toBe(depth);
        expect(preview(state.doc.toString())).toBe(before);
      }
    },
  );

  test('protects comment boundaries atomically without blocking unrelated lines', () => {
    const doc = 'before\n<link label /* comment\nhidden\n*/ [https://example.com] />\nafter';
    const target = doc.indexOf('example');
    const after = doc.indexOf('after');
    const multi = EditorState.create({
      doc,
      selection: EditorSelection.create([
        EditorSelection.range(target, target + 3),
        EditorSelection.range(after, after + 5),
      ]),
      extensions: EditorState.allowMultipleSelections.of(true),
    });
    expect(markupTransaction(multi, option('inline:blue'))).toBeNull();
    expect(preview(doc)).toContain('href="https://example.com"');
    const safe = EditorState.create({ doc, selection: { anchor: after, head: after + 5 } });
    const next = insert(safe, option('inline:blue'));
    expect(next.doc.toString()).toContain('/* comment\nhidden\n*/');
    expect(preview(next.doc.toString())).toContain('href="https://example.com"');
    expect(preview(next.doc.toString())).toContain('after');
  });

  test('wrapping a newline beside a comment-joined line leaves that line as it was', () => {
    const doc = 'before\n<bold x /*\nhidden\n*/ y />\nafter';
    const lineStart = doc.indexOf('<bold');
    const lineEnd = doc.lastIndexOf('\n');
    for (const [anchor, head] of [
      [0, lineStart],
      [lineEnd, doc.length],
    ]) {
      const state = EditorState.create({ doc, selection: { anchor, head } });
      const next = insert(state, option('inline:blue'));
      expect(preview(next.doc.toString())).not.toContain('hidden');
      expect(parseMarkup(next.doc.toString()).lines[1].linesContent).toContainEqual({
        text: 'x  y',
        classNames: ['bold'],
      });
    }
  });

  describe('markup beside math blocks and references', () => {
    const owner =
      'enhanced (\nvar d = 0.5\n)\nTaking any damage while Guarding increases Lunge Distance by 80% for the next swing within ↑${1+#d} ';
    const ids = ['inline:bold', 'inline:blue', 'link', 'title', 'icon:solar', 'line:blue'];
    const enhanced = { variables: '', titles: '', type: enhancedMarkupType };
    const text = (doc: string) =>
      parseMarkup(doc, enhanced)
        .lines.flatMap((line) => line.linesContent ?? [])
        .map((part) => part.text)
        .join('');

    test("inserts at the owner's caret after a math block and a space", () => {
      const state = EditorState.create({ doc: owner, selection: { anchor: owner.length } });
      for (const id of ids) {
        expect(
          insertionRejection(state, { from: owner.length, to: owner.length }, enhanced),
          id,
        ).toBeNull();
        const next = markupTransaction(state, option(id), enhanced);
        expect(next, id).not.toBeNull();
        expect(text(next!.state.doc.toString()), id).toContain('within ↑1.5');
      }
      const bold = insert(state, option('inline:bold')).doc.toString();
      expect(bold.endsWith('↑${1+#d} <bold Text />')).toBe(true);
      expect(parseMarkup(bold, enhanced).lines.at(-1)?.linesContent?.at(-1)).toEqual(
        expect.objectContaining({ text: 'Text', classNames: ['bold'] }),
      );
      // A typed trigger at the same caret (Ctrl+Space, `<` and `#` menus, snippets).
      const typed = EditorState.create({ doc: `${owner}<bo` });
      expect(
        insertionRejection(typed, { from: owner.length, to: owner.length + 3 }, enhanced, {
          typed: true,
        }),
      ).toBeNull();
    });

    test("inserts in Valiant Charge's stored text between the math block and #plural", () => {
      const doc =
        'Taking any damage while Guarding increases Lunge Distance by 80% for the next swing within #e${1+#d} #plural.\n\nvar plural = second\nenhanced (\nvar plural = seconds\nvar d = 0.5\n#e Buff Duration is increased by 0.5 seconds.\n)';
      const host = { ...enhanced, variables: 'var e = 🡅' };
      const point = doc.indexOf('#plural');
      for (const caret of [point - 1, point]) {
        const state = EditorState.create({ doc, selection: { anchor: caret } });
        for (const id of ids)
          expect(markupTransaction(state, option(id), host), `${id}@${caret}`).not.toBeNull();
      }
    });

    test.each([
      ['right after the closing brace', 'Lunge ↑${1+#d}', '↑${1+#d}'.length],
      ['right before the math block', 'Lunge ↑${1+#d}', '↑'.length],
      ['right after a reference', 'Lunge #d more', '#d'.length],
      ['right before a reference', 'Lunge #d more', 0],
      [
        'at a line end after a closing tag',
        'Lunge ${1+#d} <bold big />',
        '${1+#d} <bold big />'.length,
      ],
    ])('allows a caret %s', (_, line, offset) => {
      const doc = `var d = 0.5\n${line}`;
      const point = doc.indexOf(line) + 'Lunge '.length + offset;
      const state = EditorState.create({ doc, selection: { anchor: point } });
      for (const id of ids)
        expect(markupTransaction(state, option(id), enhanced), `${id}: ${point}`).not.toBeNull();
    });

    test('refuses inside math blocks, references, and after an unclosed or empty block', () => {
      for (const [doc, points] of [
        ['var d = 0.5\nx ${1+#d} y', [15, 16, 18, 19]],
        ['var dmg = 2\nx #dmg y', [15, 16]],
        ['x ${1+2 y z', [4, 7, 9, 11]],
        ['x ${} y {{a}{b}} z', [3, 4, 5, 7, 18]],
      ] as const) {
        for (const point of points) {
          const state = EditorState.create({ doc, selection: { anchor: point } });
          for (const id of ids)
            expect(
              markupTransaction(state, option(id), enhanced),
              `${id}: ${doc}@${point}`,
            ).toBeNull();
        }
      }
      // Selections that cross a math block or reference still refuse.
      const doc = 'French ${2+2} text #d';
      for (const [from, to] of [
        [0, doc.length],
        [0, 9],
        [10, 15],
        [17, 20],
      ]) {
        const state = EditorState.create({ doc, selection: { anchor: from, head: to } });
        expect(
          markupTransaction(state, option('inline:bold'), { ...enhanced, variables: 'var d = 1' }),
          `${from}-${to}`,
        ).toBeNull();
      }
    });
  });

  test('a variable that holds whole markup blocks nothing beside it', () => {
    const doc = 'var style = <blue/>\n#style French text';
    const state = EditorState.create({ doc, selection: { anchor: doc.length } });
    for (const id of ['inline:blue', 'link', 'title', 'icon:solar', 'line:bold'])
      expect(markupTransaction(state, option(id)), id).not.toBeNull();
    // The line is blue already, through the variable.
    expect(markupTransaction(state, option('line:blue'))).toBeNull();
    const start = doc.lastIndexOf('\n') + 1;
    const selection = state.update({ selection: { anchor: start, head: doc.length } }).state;
    expect(markupTransaction(selection, option('inline:bold'))).toBeNull();
  });

  test('a variable that opens a tag blocks its own line up to the close, and says so', () => {
    const doc = 'var opener = <bold \nBefore\n#opener 10 /> after\n\nBelow';
    const at = (point: number) => EditorState.create({ doc, selection: { anchor: point } });
    for (const id of ['inline:blue', 'link', 'title', 'icon:solar', 'line:blue']) {
      expect(markupTransaction(at(doc.indexOf('10')), option(id)), id).toBeNull();
      for (const word of ['Before', 'after', 'Below'])
        expect(
          markupTransaction(at(doc.indexOf(word)), option(id)),
          `${id}: ${word}`,
        ).not.toBeNull();
    }
    const point = doc.indexOf('10');
    expect(insertionRejection(at(point), { from: point, to: point }, globals)).toEqual({
      blocked:
        'The value of #opener holds part of a tag that covers this place. Complete it there first.',
    });
  });

  test('markup in an import or a shared variable leaves the rest of the tooltip free', () => {
    const doc = 'import main from 42\n\nDeals #boost damage. Overkill damage counts.\n';
    const host = {
      variables: 'var boost = <pve 20% /> ${1+2}',
      titles: '',
      imports: {
        '42': 'title Note (\nText\n)\n< table wide >\n| one\n<$>\n// note\n<bold/>Uses #boost.',
      },
    };
    const words = doc.indexOf('Overkill damage');
    for (const id of ['inline:bold', 'link', 'title', 'icon:solar', 'line:bold'])
      for (const [anchor, head] of [
        [words, words + 'Overkill damage'.length],
        [doc.indexOf(' #boost'), doc.indexOf(' #boost')],
        [doc.length, doc.length],
        [doc.indexOf('\n\n') + 1, doc.indexOf('\n\n') + 1],
      ]) {
        const state = EditorState.create({ doc, selection: { anchor, head } });
        expect(markupTransaction(state, option(id), host), `${id}: ${anchor}`).not.toBeNull();
      }
  });

  test('says what is in the way, and on which line', () => {
    const reason = (doc: string, mark: string, offset = 1, insert?: string) => {
      const point = doc.indexOf(mark) + offset;
      const state = EditorState.create({ doc });
      const found = insertionRejection(state, { from: point, to: point }, globals, { insert });
      return found && typeof found === 'object' ? found.blocked : found;
    };
    expect(reason('Deals <pve 20% /> more', '20%')).toBe(
      'The tag <pve 20% /> is in the way. Choose a place or words before or after it.',
    );
    expect(reason('Deals ${1+2}', '1+2')).toBe(
      'The formula ${1+2} is in the way. Choose a place or words before or after it.',
    );
    expect(reason('Deals ${1+2 more', 'more')).toBe(
      'The formula ${1+2 more has no }. Close it first.',
    );
    expect(reason('Deals <bold more', 'more')).toBe(
      'The tag <bold more has no />. Close it first.',
    );
    expect(reason('title Name (\nText\n)', 'Name')).toBe(
      'The line “title Name (” must stay as it is. Choose another line.',
    );
    const block = 'title New (\nText\n)';
    expect(reason('title Name (\nText\n\n)', '\n\n', 1, block)).toBe(
      'This is inside the block “title Name (”, and a block cannot go into another. Choose a line after it.',
    );
    expect(reason('title Name (\nText\n)\n\nMore', '\n\n', 1, block)).toBeNull();
  });

  test("markup goes into a variable's value where every use can hold it", () => {
    const at = (doc: string, mark: string, insert?: string) => {
      const point = doc.indexOf(mark) + mark.length;
      return insertionRejection(EditorState.create({ doc }), { from: point, to: point }, globals, {
        insert,
        lineStyle: insert === '<bold/>' ? 'bold' : undefined,
      });
    };
    const used = 'var name = Solar\nvar whole = #name Weapon\nDeals #whole damage';
    expect(at(used, 'Solar')).toBeNull();
    expect(at(used, 'var name = ')).toBeNull();
    expect(at(used, 'var na')).toEqual({
      blocked: 'The line “var name = Solar” must stay as it is. Choose another line.',
    });
    expect(at(used, 'Solar', 'one\ntwo')).not.toBeNull();
    // The word that means "nothing" would show once it holds more.
    expect(at('var name = empty\n#name', 'empty')).not.toBeNull();
    expect(at('var d = 5\n\nDeals ${10+#{d}}', 'var d = 5')).toEqual({
      blocked: 'The variable #d is used on line 3, where this cannot go.',
    });
    // The use can stand in an import.
    const host = {
      ...globals,
      imports: { '7': 'Deals <pve #{d}% /> damage.', '8': 'Deals #{d} damage.' },
    };
    const imported = (source: string) =>
      insertionRejection(
        EditorState.create({ doc: `var d = 5\n\nimport main from ${source}` }),
        { from: 9, to: 9 },
        host,
      );
    expect(imported('7')).toEqual({
      blocked: 'The variable #d is used by the import on line 3, where this cannot go.',
    });
    expect(imported('8')).toBeNull();
    // A comment in a value ends with the formula that uses it.
    expect(at('var d = 1 // note\nDeals ${5*#d}% damage', '% damage')).toBeNull();
    // A comment after the value goes along to the formula; a pair cannot go into a pair.
    const pair = '{{base}{enhanced}}';
    expect(at('var d = 1 // check later\nDeals ${5+#d}', 'check ', pair)).not.toBeNull();
    expect(at('var d = 5\nDeals {{#{d}}{7}}', 'var d = 5', pair)).not.toBeNull();
    expect(at('var d = 5\nDeals {{#{d}}{7}}', 'var d = 5')).toBeNull();
    expect(at('var d = 5\nvar more = <bold #d />\n\n#more', 'var d = 5')).toEqual({
      blocked: 'The variable #d is used by the variable #more on line 4, where this cannot go.',
    });
    expect(at('var d = 5\n<bold/><bold/>#d', 'var d = 5', '<bold/>')).toBe('line-style');
  });

  test('an arrow goes into the words of a colour tag, and nothing else', () => {
    const doc = 'Deals <pve 20%25% /> damage';
    const state = EditorState.create({ doc, selection: { anchor: doc.indexOf('25%') } });
    const next = insert(state, option('icon:arrow')).doc.toString();
    expect(
      parseMarkup(next)
        .lines[0].linesContent?.map((part) => part.text ?? '→')
        .join(''),
    ).toBe('Deals 20%→25% damage');
    for (const id of ['icon:solar', 'inline:bold', 'link', 'line:bold'])
      expect(markupTransaction(state, option(id)), id).toBeNull();
    const before = state.update({ selection: { anchor: doc.indexOf('pve') } }).state;
    expect(markupTransaction(before, option('icon:arrow'))).toBeNull();
    // A `>` among the words and another tag break it together.
    const greater = EditorState.create({
      doc: 'x <pve 5 > 34 /> y',
      selection: { anchor: 'x <pve 5 > 3'.length },
    });
    expect(markupTransaction(greater, option('icon:arrow'))).toBeNull();
    // The same beside an arrow that is there already, and never in its own code.
    for (const arrow of ['<arrow/>', '<enhanced/>']) {
      const held = `x <pve 20%${arrow}25% /> y`;
      const at = (point: number, id: string) =>
        markupTransaction(
          EditorState.create({ doc: held, selection: { anchor: point } }),
          option(id),
        );
      const start = held.indexOf(arrow);
      for (const point of [start, start + arrow.length]) {
        expect(at(point, 'icon:arrow'), held).not.toBeNull();
        for (const id of ['icon:solar', 'inline:bold', 'link']) expect(at(point, id)).toBeNull();
      }
      expect(at(start + 3, 'icon:arrow'), held).toBeNull();
    }
  });

  test('a block comment joins what stands before it to the line below it', () => {
    const doc = 'Text\n\n/* old */\ntitle Name (\nNote\n)';
    const at = (mark: string) =>
      insertionRejection(
        EditorState.create({ doc }),
        { from: doc.indexOf(mark), to: doc.indexOf(mark) },
        globals,
        { insert: '<solar/>' },
      );
    expect(at('/* old')).toEqual({
      blocked: 'The line “title Name (” must stay as it is. Choose another line.',
    });
    expect(at('\ntitle')).toBeNull();
    expect(preview(doc.replace('*/', '*/<solar/>'))).not.toContain('title Name');
  });

  test('says when a table row cannot have a style', () => {
    const doc = '< table wide >\n| word\n<$>';
    const range = { from: doc.indexOf('rd'), to: doc.indexOf('rd') };
    expect(
      insertionRejection(EditorState.create({ doc }), range, globals, { lineStyle: 'exotic' }),
    ).toEqual({ blocked: 'A table row cannot have this style.' });
  });

  test('refuses the first enhanced section only where it would break a variable', () => {
    const insert = 'enhanced (\n<enhanced/> \n)';
    const at = (doc: string, host = globals) =>
      insertionRejection(
        EditorState.create({ doc }),
        { from: doc.length, to: doc.length },
        host,
        { insert },
      );
    const doc = 'var element = Solar\nAfter #element:\n\n';
    expect(preview(doc)).toContain('After Solar:');
    expect(preview(doc + insert)).toContain('After lement:');
    expect(at(doc)).toEqual({
      blocked:
        'An enhanced section would break the variable #element, because its name starts with “e”.',
    });
    expect(at(`${doc}${insert}\n\n`)).toBeNull();
    expect(at('After #element, which has no value:\n\n')).not.toBeNull();
    expect(at('var element = Solar\nText // uses #element\n\n')).toBeNull();
    const host = { ...globals, imports: { '7': 'After #element:' } };
    expect(at('import main from 7\n\nvar element = Solar\n\n', host)).not.toBeNull();
    // The old spelling of the arrow, which the base text is meant to lose.
    expect(at('#e10% more\n\n')).toBeNull();
    expect(at('<enhanced/>10% more #damage\n\n')).toBeNull();
  });

  test('tags words after another tag: which of them takes the space cannot be seen', () => {
    const doc = '<arc Ionic Traces /> move faster';
    const from = doc.indexOf('move');
    const state = EditorState.create({ doc, selection: { anchor: from, head: from + 4 } });
    expect(insert(state, option('icon:solar')).doc.toString()).toBe(
      '<arc Ionic Traces /> <solar move /> faster',
    );
  });

  test('a comment holds anything, but its marks stay whole', () => {
    const allows = (doc: string, point: number, insert?: string) =>
      insertionRejection(EditorState.create({ doc }), { from: point, to: point }, globals, {
        insert,
      }) === null;
    const line = 'Words // a note';
    expect(allows(line, 5)).toBe(true);
    expect(allows(line, 6)).toBe(false);
    expect(allows(line, 7)).toBe(false);
    expect(allows(line, 11)).toBe(true);
    expect(allows(line, line.length)).toBe(true);
    // A second line would end the comment there.
    expect(allows(line, 11, 'one\ntwo')).toBe(false);
    expect(allows('// a note', 0)).toBe(false);
    const block = '/* one\n<bold two */ three';
    expect(allows(block, 0)).toBe(true);
    expect(allows(block, 1)).toBe(false);
    expect(allows(block, block.indexOf('two'))).toBe(true);
    expect(allows(block, block.indexOf('three'))).toBe(true);
    // The comment takes its line break along, so what stands before it would join the next line.
    for (const next of [
      'enhanced (\nMore\n)',
      'title Name (\nMore\n)',
      'var d = 5',
      '< table wide >\n| a\n<$>',
    ])
      expect(allows(`/* old */\n${next}`, 0), next).toBe(false);
    const closed = 'Base\nenhanced (\nMore /* new */\n)';
    expect(allows(closed, closed.length)).toBe(false);
    expect(allows(closed, closed.length - 1)).toBe(false);
    expect(allows('Base /* new */\nenhanced (\nMore\n)', 'Base /* new */\n'.length)).toBe(false);
    expect(allows('Base /* new */\nMore', 'Base /* new */\n'.length)).toBe(true);
    const wrapped = 'Words // see <bold old /> text';
    const inComment = EditorState.create({
      doc: wrapped,
      selection: { anchor: wrapped.indexOf('<'), head: wrapped.indexOf(' text') },
    });
    expect(markupTransaction(inComment, option('inline:pve'))).not.toBeNull();
    // An empty half is still a half.
    const pair = 'var d = empty\nDeals {{#{d}}{7}} damage';
    expect(allows(pair, pair.indexOf('}{') + 1)).toBe(false);
    // Characters of two units before the place do not shift it.
    expect(allows('🡅🡅 <bold ab /> cd', '🡅🡅 <bold ab /> c'.length)).toBe(true);
    expect(allows('🡅🡅 <bold ab /> cd', '🡅🡅 <bold a'.length)).toBe(false);
  });

  test.each(['inline:blue', 'link', 'title', 'icon:solar', 'line:blue'])(
    'rejects %s when a global variable creates a multiline comment',
    (id) => {
      const doc = '<bold Damage > #join\nignored\n*/10 />';
      const expandedGlobals = { variables: 'var join = /*', titles: '' };
      const point = doc.indexOf('10');
      const state = EditorState.create({ doc, selection: { anchor: point, head: point + 2 } });
      expect(parseMarkup(doc, expandedGlobals).lines[0].linesContent).toEqual([
        { text: 'Damage > 10', classNames: ['bold'] },
      ]);
      expect(markupTransaction(state, option(id), expandedGlobals)).toBeNull();
      expect(state.doc.toString()).toBe(doc);
    },
  );

  test('protects comment boundaries created by empty variables and imported text', () => {
    const doc = '/#empty* hidden\n*/visible';
    const globals = { variables: 'var empty = empty', titles: '' };
    const state = EditorState.create({ doc, selection: { anchor: doc.indexOf('visible') } });
    expect(parseMarkup(doc, globals).lines[0].linesContent?.[0].text).toBe('visible');
    expect(markupTransaction(state, option('line:blue'), globals)).not.toBeNull();
  });

  test.each(['inline:blue', 'link', 'title', 'icon:solar', 'line:blue'])(
    'allows %s on independent plain text with harmless expansions and standalone comments',
    (id) => {
      const cases: { doc: string; globals: MarkupGlobals; expected?: string }[] = [
        {
          doc: 'var url = https://example.com\nplain\n<link label [#url] />',
          globals,
          expected: 'href="https://example.com"',
        },
        {
          doc: 'plain\n<link label [#url] />',
          globals: { ...globals, variables: 'var url = https://example.com' },
          expected: 'href="https://example.com"',
        },
        {
          doc: 'import main from 42\nplain',
          globals: { ...globals, imports: { '42': 'Imported text' } },
          expected: 'Imported text',
        },
        { doc: '// translator note\nplain', globals },
        { doc: '/* translator note */\nplain', globals },
      ];
      for (const fixture of cases) {
        const point = fixture.doc.indexOf('plain');
        const state = EditorState.create({
          doc: fixture.doc,
          selection: { anchor: point, head: point + 5 },
          extensions: history(),
        });
        expect(parseMarkup(fixture.doc, fixture.globals).diagnostics).toEqual([]);
        const transaction = markupTransaction(state, option(id), fixture.globals);
        expect(transaction, `${id}: ${fixture.doc}`).not.toBeNull();
        const next = transaction!.state;
        const html = preview(next.doc.toString(), fixture.globals);
        expect(new DOMParser().parseFromString(html, 'text/html').body.textContent).toContain(
          'plain',
        );
        if (fixture.expected) expect(html).toContain(fixture.expected);
        expect(undoDepth(next)).toBe(1);
      }
    },
  );

  test.each(['inline:blue', 'link', 'title', 'line:blue'])(
    'rejects %s only in the text a value takes into a comment',
    (id) => {
      const cases: { doc: string; globals: MarkupGlobals; allowed?: boolean }[] = [
        {
          doc: '<bold Damage > #join\nignored\n*/10 />',
          globals: { ...globals, variables: 'var join = /*' },
        },
        {
          doc: 'import main from 42\nplain\n*/',
          globals: { ...globals, imports: { '42': '/*' } },
        },
        {
          doc: '/#empty* hidden\n*/visible',
          globals: { ...globals, variables: 'var empty = empty' },
          allowed: true,
        },
        {
          doc: 'import main from 42\nplain',
          globals: { ...globals, imports: { '42': '/*' } },
          allowed: true,
        },
        // Nothing is known about these, and they stay as written.
        { doc: 'import main from 42\nplain', globals, allowed: true },
        { doc: '#unknown\nplain', globals, allowed: true },
      ];
      for (const fixture of cases) {
        const point = fixture.doc.includes('10')
          ? fixture.doc.indexOf('10')
          : fixture.doc.includes('visible')
            ? fixture.doc.indexOf('visible')
            : fixture.doc.indexOf('plain');
        const state = EditorState.create({
          doc: fixture.doc,
          selection: { anchor: point, head: point + 1 },
          extensions: history(),
        });
        const before = preview(fixture.doc, fixture.globals);
        const next = markupTransaction(state, option(id), fixture.globals);
        expect(next === null, fixture.doc).toBe(!fixture.allowed);
        expect(state.doc.toString()).toBe(fixture.doc);
        expect(state.selection.main.anchor).toBe(point);
        expect(undoDepth(state)).toBe(0);
        expect(preview(state.doc.toString(), fixture.globals)).toBe(before);
      }
    },
  );

  test.each(['inline:blue', 'link', 'title', 'icon:solar', 'line:blue'])(
    'protects title definition boundaries from %s but allows supported body formatting',
    (id) => {
      const doc = 'title Name (\nDescription\n)\n<title label [Name] />';
      const localGlobals = { variables: '', titles: '' };
      const point = doc.indexOf('Name');
      const initial = preview(doc, localGlobals);
      expect(initial).toContain('role="tooltip"');
      expect(initial).toContain('Description');
      for (const [anchor, head] of [
        [point, point + 4],
        [point + 4, point],
        [point + 2, point + 2],
        [doc.indexOf('('), doc.indexOf('(')],
        [doc.indexOf('\n)') + 1, doc.indexOf('\n)') + 1],
      ]) {
        const state = EditorState.create({
          doc,
          selection: { anchor, head },
          extensions: history(),
        });
        expect(
          markupTransaction(state, option(id), localGlobals),
          `${id}: ${anchor}-${head}`,
        ).toBeNull();
        expect(state.selection.main.anchor).toBe(anchor);
        expect(state.selection.main.head).toBe(head);
        expect(undoDepth(state)).toBe(0);
        expect(preview(state.doc.toString(), localGlobals)).toBe(initial);
        expect(
          parseMarkup(state.doc.toString(), localGlobals).lines[0].linesContent?.[0].title,
        ).toBeDefined();
      }
      const body = doc.indexOf('Description');
      const state = EditorState.create({ doc, selection: { anchor: body, head: body + 11 } });
      const next = markupTransaction(state, option('inline:blue'), localGlobals);
      expect(next).not.toBeNull();
      const html = preview(next!.state.doc.toString(), localGlobals);
      expect(html).toContain('role="tooltip"');
      expect(html).toContain('Description');
      expect(
        parseMarkup(next!.state.doc.toString(), localGlobals).lines[0].linesContent?.[0].title?.[0]
          .linesContent?.[0],
      ).toEqual({ text: 'Description', classNames: ['blue'] });
    },
  );

  test('protects declaration and condition headers without blocking their body text', () => {
    for (const doc of [
      'var damage = 10\nplain',
      'import main from 42\nplain',
      'export Name (\nplain\n)',
      'enhanced (\nplain\n)',
    ]) {
      const fixtureGlobals = { ...globals, imports: { '42': 'Imported text' } };
      const state = EditorState.create({ doc, selection: { anchor: 2, head: 5 } });
      expect(markupTransaction(state, option('inline:blue'), fixtureGlobals), doc).toBeNull();
    }
  });

  test('rejects links in prepared table cells atomically while retaining supported cell actions', () => {
    for (const doc of [
      '< table wide >\n| plain\n<$>',
      '< table /* hidden\n*/wide >\n| plain\n<$>',
      'var kind = table\n< #kind wide >\n| plain\n<$>',
    ]) {
      const point = doc.indexOf('plain');
      for (const [anchor, head] of [
        [point, point + 5],
        [point + 5, point],
        [point + 2, point + 2],
      ]) {
        const state = EditorState.create({
          doc,
          selection: { anchor, head },
          extensions: history(),
        });
        const before = preview(doc);
        expect(markupTransaction(state, option('link'))).toBeNull();
        expect(state.selection.main.anchor).toBe(anchor);
        expect(state.selection.main.head).toBe(head);
        expect(undoDepth(state)).toBe(0);
        expect(preview(state.doc.toString())).toBe(before);
        expect(before).not.toContain('<a ');
      }
      for (const id of ['inline:blue', 'title', 'line:bold']) {
        const state = EditorState.create({ doc, selection: { anchor: point, head: point + 5 } });
        const next = insert(state, option(id));
        const html = preview(next.doc.toString());
        expect(new DOMParser().parseFromString(html, 'text/html').body.textContent).toContain(
          'plain',
        );
        if (id === 'title') {
          expect(html).toContain('role="tooltip"');
          expect(html).toContain('Description');
        }
      }
      const cell = EditorState.create({ doc, selection: { anchor: point, head: point + 5 } });
      // Legacy lowering moves the icon to the row, so it cannot wrap a cell's selected words.
      expect(markupTransaction(cell, option('icon:solar'))).toBeNull();
      const withPlain = `${doc}\noutside`;
      const outside = withPlain.indexOf('outside');
      const multi = EditorState.create({
        doc: withPlain,
        selection: EditorSelection.create([
          EditorSelection.range(point, point + 5),
          EditorSelection.range(outside, outside + 7),
        ]),
        extensions: [history(), EditorState.allowMultipleSelections.of(true)],
      });
      expect(markupTransaction(multi, option('link'))).toBeNull();
      expect(multi.doc.toString()).toBe(withPlain);
      expect(undoDepth(multi)).toBe(0);
      expect(multi.selection.ranges).toHaveLength(2);
      const nested = EditorState.create({ doc, selection: { anchor: point, head: point + 5 } });
      expect(markupTransaction(nested, option('link'))).toBeNull();
      const delimiter = EditorState.create({
        doc,
        selection: { anchor: doc.indexOf('|'), head: point + 5 },
      });
      expect(markupTransaction(delimiter, option('inline:blue'))).toBeNull();
    }
  });

  test('declines repeated and existing line markers without altering history or preview', () => {
    let state = EditorState.create({ doc: 'French text', extensions: history() });
    state = insert(state, option('line:blue'));
    expect(state.doc.toString()).toBe('<blue/>French text');
    const before = preview(state.doc.toString());
    const depth = undoDepth(state);
    expect(before).toContain('French text');
    expect(before).not.toContain('&lt;blue/&gt;');
    expect(markupTransaction(state, option('line:blue'))).toBeNull();
    expect(undoDepth(state)).toBe(depth);
    const dispatch = (transaction: { state: EditorState }) => {
      state = transaction.state;
    };
    expect(undo({ state, dispatch })).toBe(true);
    expect(state.doc.toString()).toBe('French text');
    expect(redo({ state, dispatch })).toBe(true);
    expect(preview(state.doc.toString())).toBe(before);

    const elsewhere = EditorState.create({
      doc: 'French <blue/>text',
      selection: { anchor: 0 },
    });
    expect(markupTransaction(elsewhere, option('line:blue'))).toBeNull();
    expect(preview(elsewhere.doc.toString())).not.toContain('&lt;blue/&gt;');
  });

  test('allows renderer-supported mixed styles, bold capacity and repeated icons', () => {
    let state = EditorState.create({ doc: 'French text' });
    state = insert(state, option('line:blue'));
    state = insert(state, option('line:green'));
    state = insert(state, option('line:bold'));
    state = insert(state, option('line:bold'));
    expect(markupTransaction(state, option('line:bold'))).toBeNull();
    state = insert(state, option('icon:solar'));
    state = insert(state, option('icon:solar'));
    const parsed = parseMarkup(state.doc.toString()).lines[0];
    expect(parsed.classNames).toEqual(expect.arrayContaining(['blue', 'green', 'bold']));
    expect(parsed.linesContent?.filter((part) => part.classNames?.includes('solar'))).toHaveLength(
      2,
    );
    // The second icon and "French" share one unbreakable run (two spans), so compare the text.
    expect(preview(state.doc.toString()).replace(/<[^>]*>/g, '')).toContain('French text');
    expect(preview(state.doc.toString())).not.toContain('&lt;bold/&gt;');
  });

  test('preserves existing line colors and references when wrapping plain multiline text', () => {
    const doc = '<blue/>one\nsecond\n<link target [https://example.com] />';
    const start = doc.indexOf('one');
    const end = doc.indexOf('\n<link');
    const state = EditorState.create({ doc, selection: { anchor: end, head: start } });
    const next = insert(state, option('inline:bold'));
    const lines = parseMarkup(next.doc.toString()).lines;
    expect(lines[0].classNames).toContain('blue');
    expect(lines[0].linesContent).toEqual([{ text: 'one', classNames: ['bold'] }]);
    expect(lines[1].linesContent).toEqual([{ text: 'second', classNames: ['bold'] }]);
    expect(lines[2].linesContent?.[0].link).toBe('https://example.com');
    expect(next.selection.main.anchor).toBeGreaterThan(next.selection.main.head);
    expect(preview(next.doc.toString())).toContain('href="https://example.com"');
  });

  test('checks line-style capacity per renderer table row and multiple cursor', () => {
    const doc = '< table wide >\n| one\n| two\n<$>';
    const first = doc.indexOf('one');
    const row = EditorState.create({ doc, selection: { anchor: first } });
    expect(markupTransaction(row, option('line:blue'))).toBeNull();
    const styled = insert(row, option('line:bold'));
    expect(parseMarkup(styled.doc.toString()).lines[0].table?.[0].classNames).toContain('bold');
    expect(markupTransaction(styled, option('line:bold'))).toBeNull();
    expect(preview(styled.doc.toString())).not.toContain('&lt;bold/&gt;');
    const second = styled.update({
      selection: { anchor: styled.doc.toString().indexOf('two') },
    }).state;
    expect(insert(second, option('line:bold')).doc.toString()).toContain('| <bold/>two');

    const multi = EditorState.create({
      doc: 'one two',
      selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(4)]),
      extensions: EditorState.allowMultipleSelections.of(true),
    });
    expect(markupTransaction(multi, option('line:blue'))).toBeNull();
    expect(multi.doc.toString()).toBe('one two');
  });

  test.each(['inline:blue', 'link', 'title', 'icon:solar', 'line:blue'])(
    'protects table delimiter edges from %s',
    (id) => {
      const doc = '< table wide >\n| one\n<$>';
      for (const point of [0, doc.indexOf('\n'), doc.indexOf('<$>'), doc.length]) {
        const state = EditorState.create({ doc, selection: { anchor: point } });
        expect(markupTransaction(state, option(id)), `${id}: ${point}`).toBeNull();
        expect(preview(state.doc.toString())).toContain('one');
      }
    },
  );

  test('recognizes table rows when comments join a table header', () => {
    const doc = '< table /* hidden\n*/wide >\n| one\n<$>';
    const row = EditorState.create({ doc, selection: { anchor: doc.indexOf('one') } });
    expect(markupTransaction(row, option('line:blue'))).toBeNull();
    const next = insert(row, option('line:bold'));
    expect(parseMarkup(next.doc.toString()).lines[0].table?.[0].classNames).toContain('bold');
    expect(preview(next.doc.toString())).not.toContain('&lt;bold/&gt;');
  });

  test('allows selections adjacent to tokens and protects incomplete tokens', () => {
    const doc = '<bold French /> text';
    const adjacent = EditorState.create({
      doc,
      selection: { anchor: doc.indexOf('text'), head: doc.length },
    });
    const next = insert(adjacent, option('inline:blue'));
    expect(next.doc.toString()).toBe('<bold French /> <blue text />');
    expect(parseMarkup(next.doc.toString()).lines[0].linesContent).toEqual([
      { text: 'French', classNames: ['bold'] },
      { text: ' ' },
      { text: 'text', classNames: ['blue'] },
    ]);
    const incomplete = EditorState.create({ doc: '<bold French', selection: { anchor: 12 } });
    expect(markupTransaction(incomplete, option('inline:blue'))).toBeNull();
  });

  test('rejects table nesting, table cell delimiters and unsafe mixed multi-selections atomically', () => {
    const doc = '< table wide >\n| one | two\n<$>';
    for (const [anchor, head, id] of [
      [doc.indexOf('one'), doc.indexOf('one') + 3, 'link'],
      [doc.indexOf('one'), doc.indexOf('two') + 3, 'inline:bold'],
      [doc.indexOf('|'), doc.indexOf('|'), 'icon:solar'],
      [0, 0, 'inline:bold'],
    ] as const) {
      expect(
        markupTransaction(EditorState.create({ doc, selection: { anchor, head } }), option(id)),
      ).toBeNull();
    }
    const multi = EditorState.create({
      doc: 'plain <bold word />',
      selection: EditorSelection.create([
        EditorSelection.range(0, 5),
        EditorSelection.range(12, 16),
      ]),
      extensions: EditorState.allowMultipleSelections.of(true),
    });
    expect(markupTransaction(multi, option('inline:blue'))).toBeNull();
    expect(multi.doc.toString()).toBe('plain <bold word />');
  });
});
});

describe("symbols", () => {
const globals: MarkupGlobals = { variables: '', titles: '' };

const doc = 'Deal <arc/> damage <yellow 5 /> <solar/> and <pve 3 /> done.\n<void/>';


let host: HTMLDivElement;

let root: Root;


beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});


function mount(value = doc, extra: Partial<Parameters<typeof ClarityEditor>[0]> = {}) {
  const changes: string[] = [];
  act(() =>
    root.render(
      <ClarityEditor
        value={value}
        lang="en"
        globals={globals}
        onChange={(text) => changes.push(text)}
        {...extra}
      />,
    ),
  );
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
  return { view, changes };
}

const key = (view: EditorView, init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  return runScopeHandlers(view, event, 'editor');
};

const symbols = () => [...host.querySelectorAll<HTMLElement>('.cm-symbol')];

const tints = () => [...host.querySelectorAll<HTMLElement>('.cm-tint')];

const content = () => host.querySelector('.cm-content')!.textContent!;


describe('findSymbols / findTags', () => {
  it('finds icon tags only; unknown and non-colour tags stay raw', () => {
    const found = findSymbols(doc).map((s) => [s.kind, s.name, doc.slice(s.from, s.to)]);
    expect(found).toEqual([
      ['icon', 'arc', '<arc/>'],
      ['icon', 'solar', '<solar/>'],
      ['icon', 'void', '<void/>'],
    ]);
    expect(findSymbols('<unknown/> <notatag >')).toEqual([]);
  });

  it('finds the enhanced arrow #e as a symbol, also before a formula, never inside a longer name', () => {
    const text = '#e Lasts #e${7+#d} s. <yellow #e 5 /> #effect #e2 ##e';
    const found = findSymbols(text).map((s) => [s.name, s.from, text.slice(s.from, s.to)]);
    expect(found).toEqual([
      ['enhanced-arrow', 0, '#e'],
      ['enhanced-arrow', 9, '#e'],
      ['enhanced-arrow', 30, '#e'],
      ['enhanced-arrow', 51, '#e'],
    ]);
  });

  it('draws #e as an arrow symbol that hides in raw view and reveals like an icon', () => {
    const { view } = mount('Up #e and <arc/>');
    expect(symbols().map((s) => s.dataset.symbol)).toEqual(['enhanced-arrow', 'arc']);
    expect(symbols()[0].classList.contains('cm-symbol-arrow')).toBe(true);
    expect(content()).toBe('Up  and ');
    // A drawn #e is a symbol, so the variable's reference hover stays away from it.
    expect([2, 3, 4, 5, 6].map((pos) => drawnSymbolAt(view.state, pos))).toEqual([
      false,
      true,
      true,
      true,
      false,
    ]);
    // Selecting it (a click or the arrows) opens the same popover with its name.
    act(() => view.dispatch({ selection: { anchor: 3, head: 5 } }));
    expect(document.querySelector('.cm-symbol-name')?.textContent).toBe('Enhanced arrow');
    act(() => view.dispatch({ effects: toggleRaw.of(true) }));
    expect(symbols()).toEqual([]);
    expect(content()).toBe('Up #e and <arc/>');
    expect(drawnSymbolAt(view.state, 4)).toBe(false);
  });

  it('pairs colour tags per line with the markup ranges', () => {
    const found = findTags(doc).map((t) => [
      t.name,
      doc.slice(t.from, t.openTo),
      doc.slice(t.openTo, t.closeFrom),
      doc.slice(t.closeFrom, t.to),
    ]);
    expect(found).toEqual([
      ['yellow', '<yellow ', '5', ' />'],
      ['pve', '<pve ', '3', ' />'],
    ]);
  });

  it('does not nest, like the converter: the first /> closes the tag and the rest is plain text', () => {
    const text = '<yellow a <blue b /> c /> d';
    const tags = findTags(text);
    expect(tags.map((t) => t.name)).toEqual(['yellow']);
    expect(text.slice(tags[0].openTo, tags[0].closeFrom)).toBe('a <blue b');
    expect(text.slice(tags[0].to)).toBe(' c /> d');
    // Icons stay symbols wherever they sit, even inside what would be a colour tag.
    expect(findSymbols('<yellow 5 <solar/> /> <arc/>').map((s) => s.name)).toEqual([
      'solar',
      'arc',
    ]);
    expect(findTags('<yellow 5 <solar/> /> <arc/>')).toEqual([]);
    expect(findSymbols('<yellow 5 /> <arc/>').map((s) => s.name)).toEqual(['arc']);
  });

  it('tints exactly the text the preview colours (same renderer rule, nested and stray cases)', () => {
    const colourClasses = ['yellow', 'blue', 'green', 'purple', 'pve', 'pvp', 'bold'];
    for (const line of [
      '<yellow a <blue b /> c /> d',
      'x <pve 5 /> y <pvp [3] /> z',
      'a /> b <green g /> c <bold b2 />',
      '<yellow 1 /><blue 2 /> and <purple 3 />',
    ]) {
      const preview = parseMarkup(line)
        .lines.flatMap((l) => l.linesContent ?? [])
        .filter((span) => span.classNames?.some((name) => colourClasses.includes(String(name))))
        .map((span) => span.text);
      const editor = findTags(line).map((tag) => line.slice(tag.openTo, tag.closeFrom));
      expect(editor, line).toEqual(preview);
    }
  });

  it('leaves unpaired tags, stray closings, other tags and empty tags raw', () => {
    expect(findTags('a /> b <link x /> <center y />')).toEqual([]);
    expect(findTags('<yellow lone')).toEqual([]);
    expect(findTags('<yellow one\ntwo />')).toEqual([]);
    expect(findTags('<pve /> <pvp  />')).toEqual([]);
    // A non-colour tag inside ends the token at its own />, as in the preview.
    expect(findTags('<yellow a <link b /> c />').map((t) => t.name)).toEqual(['yellow']);
    expect(findTags('<yellow a <link b [x] /> c />').map((t) => t.to)).toEqual([24]);
  });
});


describe('incremental symbol rendering', () => {
  const create = (
    text: string,
    selection: { anchor: number; head?: number } = { anchor: 0 },
  ) =>
    EditorState.create({
      doc: text,
      selection,
      extensions: symbolExtensions({ raw: () => false }),
    });
  const renderedRanges = (state: EditorState) => {
    const ranges: { from: number; to: number; tint?: string; icon?: string }[] = [];
    for (const decorations of state.facet(EditorView.decorations)) {
      if (typeof decorations === 'function') continue;
      decorations.between(0, state.doc.length, (from, to, value) => {
        ranges.push({ from, to, tint: value.spec.class, icon: value.spec.widget?.name });
      });
    }
    return ranges.sort(
      (a, b) =>
        a.from - b.from || a.to - b.to || JSON.stringify(a).localeCompare(JSON.stringify(b)),
    );
  };
  it('keeps document offsets when a custom line separator is configured', () => {
    let state = EditorState.create({
      doc: 'first\r\n<arc/> <yellow second />\r\n<void/>',
      extensions: [
        EditorState.lineSeparator.of('\r\n'),
        ...symbolExtensions({ raw: () => false }),
      ],
    });
    expect(renderedRanges(state)).toEqual(renderedRanges(create(state.doc.toString())));
    state = state.update({ changes: { from: 0, insert: 'new' } }).state;
    expect(renderedRanges(state)).toEqual(renderedRanges(create(state.doc.toString())));
  });
  it(
    'keeps fresh-render parity through edits, line joins and caret moves',
    () => {
      let state = create(`${doc}\n<blue nested <bold text /> tail />\nlast <pvp end />`);
      const compare = () => {
        const current = state.selection.main;
        const fresh = create(state.doc.toString(), {
          anchor: current.anchor,
          head: current.head,
        });
        expect(renderedRanges(state)).toEqual(renderedRanges(fresh));
      };
      compare();
      // Replacing newline boundaries must rebuild both sides, while ordinary
      // typing and selections leave all unrelated line decorations intact.
      const edits = [
        { from: 2, insert: 'plain' },
        { from: 14, insert: '\n' },
        { from: 14, to: 15, insert: '' },
        { from: 0, to: 6, insert: '<void/>' },
        { from: 11, to: 28, insert: '<green joined />\n' },
      ];
      for (const changes of edits) {
        state = state.update({ changes, selection: { anchor: changes.from } }).state;
        compare();
        state = state.update({ selection: { anchor: state.doc.length } }).state;
        compare();
      }
      state = state.update({
        changes: [
          { from: 0, insert: '<arc/>' },
          { from: state.doc.length, insert: '\n<solar/>' },
        ],
      }).state;
      compare();
      state = state.update({ changes: { from: 0, to: state.doc.length, insert: '' } }).state;
      compare();
    },
  );
  it(
    'preserves decorations across varied malformed-markup edits',
    () => {
      let seed = 0x7814ab;
      const random = () => {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        return (seed >>> 0) / 0x100000000;
      };
      let state = create(Array.from({ length: 40 }, () => doc).join('\n'));
      const inserts = ['', 'word', '\n', '<arc/>', ' />', '<yellow ', '<blue x />'];
      for (let i = 0; i < 150; i++) {
        const from = Math.floor(random() * (state.doc.length + 1));
        const to = Math.min(state.doc.length, from + Math.floor(random() * 18));
        const insert = inserts[Math.floor(random() * inserts.length)];
        const anchor = Math.floor(random() * (state.doc.length - to + from + insert.length + 1));
        state = state.update({ changes: { from, to, insert }, selection: { anchor } }).state;
        expect(renderedRanges(state)).toEqual(
          renderedRanges(create(state.doc.toString(), { anchor })),
        );
      }
    },
  );
});


describe('symbol view', () => {
  it('draws icons as fixed-width symbols and tints the text of colour tags, never changing the document', () => {
    const { view, changes } = mount();
    expect(view.state.doc.toString()).toBe(doc);
    expect(changes).toEqual([]);
    expect(symbols().map((s) => s.dataset.symbol)).toEqual(['arc', 'solar', 'void']);
    expect(tints().map((t) => [t.className, t.textContent])).toEqual([
      ['cm-tint cm-tint-yellow', '5'],
      ['cm-tint cm-tint-pve', '3'],
    ]);
    // The markup is hidden; the text is not.
    expect(content()).not.toMatch(/<arc\/>|<yellow|<pve| \/>/);
    expect(content()).toContain('Deal');
    expect(content()).toContain('and');
    // Copying selects the raw text.
    expect(view.state.sliceDoc(0, view.state.doc.length)).toBe(doc);
  });

  it('tints a tag up to its first />, as the preview does, and leaves an unpaired tag raw', () => {
    mount('<yellow a <blue b /> c /> <green lone');
    // The preview shows "a <blue b" in yellow and " c />" as plain text.
    expect(tints().map((t) => [t.className, t.textContent])).toEqual([
      ['cm-tint cm-tint-yellow', 'a <blue b'],
    ]);
    expect(content()).toContain('a <blue b c /> <green lone');
    expect(content()).not.toContain('<yellow');
  });

  it('marks bold as bold (no colour of its own)', () => {
    mount('<bold strong /> and <pve 3 />');
    expect(tints().map((t) => t.className)).toEqual([
      'cm-tint cm-tint-bold',
      'cm-tint cm-tint-pve',
    ]);
  });

  it('hides the markup atomically: the caret steps over a hidden opening tag', () => {
    const { view } = mount('<yellow ab />');
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    act(() => {
      key(view, { key: 'ArrowRight' });
    });
    expect(view.state.selection.main.head).toBeGreaterThanOrEqual('<yellow '.length);
  });

  it('are atomic: Backspace removes the whole tag and only that', () => {
    const { view } = mount();
    const end = doc.indexOf('<arc/>') + '<arc/>'.length;
    act(() => view.dispatch({ selection: { anchor: end } }));
    act(() => {
      key(view, { key: 'Backspace' });
    });
    expect(view.state.doc.toString()).toBe(doc.replace('<arc/>', ''));
  });

  it('raw toggle (Ctrl+Shift+.) shows the markup, drops the tints and survives a document switch', () => {
    const { view } = mount();
    act(() => {
      key(view, { key: '.', code: 'Period', ctrlKey: true, shiftKey: true });
    });
    expect(symbols()).toHaveLength(0);
    expect(tints()).toHaveLength(0);
    expect(content()).toContain('<arc/>');
    expect(content()).toContain('<yellow 5');
    expect(view.state.doc.toString()).toBe(doc);
    act(() =>
      root.render(
        <ClarityEditor value="<arc/> x" lang="en" globals={globals} onChange={() => {}} />,
      ),
    );
    expect(host.querySelectorAll('.cm-symbol')).toHaveLength(0);
    act(() => {
      key(view, { key: '.', code: 'Period', ctrlKey: true, shiftKey: true });
    });
    expect(host.querySelectorAll('.cm-symbol')).toHaveLength(1);
  });

  it('lets the touch toolbar toggle raw markup in a read-only editor and reflects the shortcut', () => {
    const rawControlRef = createRef<RawMarkupControl>();
    const { view, changes } = mount(doc, { readOnly: true, rawControlRef });
    expect(rawControlRef.current?.active).toBe(false);
    expect(host.querySelector('button[title^="Show the raw markup"]')).toBeNull();
    act(() => rawControlRef.current!.toggle());
    expect(rawControlRef.current?.active).toBe(true);
    expect(content()).toContain('<arc/>');
    act(() => {
      key(view, { key: '.', code: 'Period', ctrlKey: true, shiftKey: true });
    });
    expect(rawControlRef.current?.active).toBe(false);
    expect(symbols()).toHaveLength(3);
    expect(view.state.doc.toString()).toBe(doc);
    expect(changes).toEqual([]);
  });

  it('paints every symbol a selection covers, and clears it when the selection collapses', () => {
    const text = 'Deal <arc/> and <solar Scorch /> now.';
    const { view } = mount(text);
    act(() => view.dispatch({ selection: { anchor: 0, head: text.length } }));
    expect(
      [...host.querySelectorAll<HTMLElement>('.cm-symbol')].map((symbol) => [
        symbol.dataset.symbol,
        symbol.classList.contains('cm-symbol-selected'),
      ]),
    ).toEqual([
      ['arc', true],
      ['solar', true],
    ]);
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    expect(host.querySelectorAll('.cm-symbol-selected')).toHaveLength(0);
  });

  it('a selected icon shows its plain name; Enter keeps it and puts the caret after it', () => {
    const { view } = mount();
    const from = doc.indexOf('<arc/>');
    act(() => view.dispatch({ selection: { anchor: from, head: from + 6 } }));
    expect(host.querySelector('.cm-symbol-popover')?.textContent).toBe(
      'ArcGroup with iconBackspace remove',
    );
    act(() => {
      key(view, { key: 'Enter' });
    });
    expect(host.querySelector('.cm-symbol-popover')).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
    expect(view.state.selection.main).toMatchObject({ from: from + 6, to: from + 6 });
  });

  it('hover shows the popover without touching the document', () => {
    const { view } = mount();
    const widget = symbols()[0];
    act(() => {
      widget.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(view.state.doc.toString()).toBe(doc);
    expect(host.querySelector('.cm-symbol-name')?.textContent).toBe('Arc');
    act(() => {
      widget.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(host.querySelector('.cm-symbol-popover')).toBeNull();
  });

  it('hover on tinted text shows the tag in a popover without touching the document', () => {
    const { view } = mount();
    const tint = tints()[1];
    vi.spyOn(view, 'posAtCoords').mockReturnValue(doc.indexOf('3'));
    act(() => {
      tint.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(view.state.doc.toString()).toBe(doc);
    expect(host.querySelector('.cm-symbol-name')?.textContent).toBe('PvE');
    act(() => {
      tint.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(host.querySelector('.cm-symbol-popover')).toBeNull();
  });

  it('Enter on a pinned tag puts the caret at the end of its text', () => {
    for (const name of ['bold', 'exotic', 'pve', 'pvp', 'solar', 'yellow']) {
      const text = `x <${name} ab /> y`;
      const { view } = mount(text);
      const from = text.indexOf('ab');
      act(() => view.dispatch({ selection: { anchor: from + 1 } }));
      act(() => {
        key(view, { key: 'Enter', altKey: true });
      });
      // The pointer rests on the text too, as after an Alt+click.
      const at = vi.spyOn(view, 'posAtCoords').mockReturnValue(from + 1);
      act(() => {
        tints()[0]!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
      at.mockRestore();
      expect(host.querySelector('.cm-symbol-hint')?.textContent).toContain('Enter edit text');
      act(() => {
        key(view, { key: 'Enter' });
      });
      expect(host.querySelector('.cm-symbol-popover')).toBeNull();
      expect(view.state.doc.toString()).toBe(text);
      expect(view.state.selection.main).toMatchObject({ from: from + 2, to: from + 2 });
      // What is typed there is in the tag.
      act(() => view.dispatch(view.state.replaceSelection('c'), { userEvent: 'input.type' }));
      expect(view.state.doc.toString()).toBe(`x <${name} abc /> y`);
    }
  });

  it('a pinned tag loses its markup (keeping the text) with Backspace', () => {
    const { view } = mount('x <yellow 3 /> y');
    act(() => view.dispatch({ selection: { anchor: 10, head: 11 }, effects: pinTag.of(true) }));
    // Named in words, its fix too.
    expect(host.querySelector('.cm-symbol-popover')?.textContent).toBe(
      'YellowRetiredChange to ExoticUntagEnter edit text',
    );
    act(() => {
      key(view, { key: 'Backspace' });
    });
    expect(view.state.doc.toString()).toBe('x 3 y');
  });

  it('selecting a tinted word (a double-click) does not pin the tag: no popover, Backspace deletes it', () => {
    const { view } = mount('x <yellow ab /> y');
    act(() => view.dispatch({ selection: { anchor: 10, head: 12 } }));
    expect(host.querySelector('.cm-symbol-popover')).toBeNull();
    // Backspace deletes the selected word; with all of its text gone the tag goes too (owner rule
    // 2026-12-03), never an empty "<yellow  />".
    act(() => {
      key(view, { key: 'Backspace' });
    });
    expect(view.state.doc.toString()).toBe('x  y');
    act(() =>
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: 'x <yellow ab /> y' },
      }),
    );
    // Neither does selecting the whole tag with the keyboard.
    act(() => view.dispatch({ selection: { anchor: 2, head: 15 } }));
    expect(host.querySelector('.cm-symbol-popover')).toBeNull();
  });

  it('a pin ends with the next selection change or edit', () => {
    const { view } = mount('x <yellow ab /> y');
    act(() => view.dispatch({ selection: { anchor: 10, head: 12 }, effects: pinTag.of(true) }));
    expect(host.querySelector('.cm-symbol-popover')).not.toBeNull();
    act(() => view.dispatch({ selection: { anchor: 10, head: 11 } }));
    expect(host.querySelector('.cm-symbol-popover')).toBeNull();
  });

  it('Alt+click on tinted text pins the tag: it selects the tag text and shows its popover', () => {
    const { view } = mount('x <yellow ab /> y');
    vi.spyOn(view, 'posAtCoords').mockReturnValue(11);
    act(() => {
      tints()[0].dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, altKey: true, button: 0 }),
      );
    });
    expect(view.state.selection.main).toMatchObject({ from: 10, to: 12 });
    expect(host.querySelector('.cm-symbol-name')?.textContent).toBe('Yellow');
  });

  describe('Alt+Enter pins the tag at the caret', () => {
    const text = 'x <yellow ab /> y <pve 3 /> z';
    const altEnter = (view: EditorView) =>
      act(() => {
        key(view, { key: 'Enter', altKey: true });
      });

    it('selects the enclosed text and shows the same popover as Alt+click', () => {
      const { view } = mount(text);
      act(() => view.dispatch({ selection: { anchor: 11 } }));
      expect(host.querySelector('.cm-symbol-popover')).toBeNull();
      altEnter(view);
      expect(view.state.selection.main).toMatchObject({ from: 10, to: 12 });
      expect(host.querySelector('.cm-symbol-name')?.textContent).toBe('Yellow');
      expect(host.querySelector('.cm-symbol-hint')?.textContent).toContain('Enter edit text');
      // The pinned tag edits and removes exactly like the Alt+click one.
      act(() => {
        key(view, { key: 'Backspace' });
      });
      expect(view.state.doc.toString()).toBe(text.replace('<yellow ab />', 'ab'));
    });

    it('works from the edges of the tagged text and from a selection inside it', () => {
      const { view } = mount(text);
      act(() => view.dispatch({ selection: { anchor: 10 } }));
      altEnter(view);
      expect(view.state.selection.main).toMatchObject({ from: 10, to: 12 });
      act(() => view.dispatch({ selection: { anchor: 12 } }));
      expect(host.querySelector('.cm-symbol-popover')).toBeNull();
      altEnter(view);
      expect(view.state.selection.main).toMatchObject({ from: 10, to: 12 });
      const three = text.indexOf('3');
      act(() => view.dispatch({ selection: { anchor: three, head: three + 1 } }));
      altEnter(view);
      expect(host.querySelector('.cm-symbol-name')?.textContent).toBe('PvE');
    });

    it('does nothing without a tag at the caret, or for a selection outside or spanning tags', () => {
      const { view } = mount(text);
      act(() => view.dispatch({ selection: { anchor: 1 } }));
      expect(key(view, { key: 'Enter', altKey: true })).toBe(false);
      act(() => view.dispatch({ selection: { anchor: 8, head: 22 } }));
      expect(key(view, { key: 'Enter', altKey: true })).toBe(false);
      expect(view.state.selection.main).toMatchObject({ from: 8, to: 22 });
      expect(host.querySelector('.cm-symbol-popover')).toBeNull();
      expect(view.state.doc.toString()).toBe(text);
    });

    it('is unhandled in the raw view', () => {
      const { view } = mount(text);
      act(() => view.dispatch({ selection: { anchor: 11 } }));
      act(() => {
        key(view, { key: '.', code: 'Period', ctrlKey: true, shiftKey: true });
      });
      expect(key(view, { key: 'Enter', altKey: true })).toBe(false);
      act(() => {
        key(view, { key: '.', code: 'Period', ctrlKey: true, shiftKey: true });
      });
      expect(key(view, { key: 'Enter', altKey: true })).toBe(true);
    });
  });

  it('shows no code at the caret, also with the removed setting still stored', () => {
    useSettingsStore.getState().update({ symbolReveal: 'caret' } as object);
    const { view } = mount();
    for (const at of [doc.indexOf('<arc/>') + 2, doc.indexOf('5 ') + 1]) {
      act(() => view.dispatch({ selection: { anchor: at } }));
      expect(content()).not.toContain('<');
    }
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('Enter on a selected icon keeps it, and starts a new line in the raw view', () => {
    const { view } = mount();
    const from = doc.indexOf('<arc/>');
    const select = () => act(() => view.dispatch({ selection: { anchor: from, head: from + 6 } }));
    select();
    act(() => void key(view, { key: 'Enter' }));
    expect(view.state.doc.toString()).toBe(doc);
    expect(view.state.selection.main).toMatchObject({ anchor: from + 6, head: from + 6 });
    act(() => view.dispatch({ effects: toggleRaw.of(true) }));
    select();
    act(() => void key(view, { key: 'Enter' }));
    expect(view.state.doc.line(1).text).toBe('Deal ');
    expect(view.state.doc.line(2).text).toMatch(/^damage /);
  });

  it('on a touch screen, neither the handles nor Find open the code of a match', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: coarse)',
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const { view } = mount();
    const at = doc.indexOf('5');
    for (const userEvent of ['select', 'select.pointer', 'select.search']) {
      act(() => view.dispatch({ selection: { anchor: at, head: at + 1 }, userEvent }));
      expect(content()).not.toContain('<yellow');
    }
  });

  it('are absent when the editor shows stored forms', () => {
    mount(doc, { symbols: false, readOnly: true });
    expect(symbols()).toHaveLength(0);
    expect(tints()).toHaveLength(0);
    expect(content()).toContain('<yellow 5');
  });
});


it('tints the whole text wrapper around an inline arrow', () => {
  expect(findTags('<pve 20%<arrow/>25% />')).toMatchObject([{ from: 0, to: 22, name: 'pve' }]);
});
});
