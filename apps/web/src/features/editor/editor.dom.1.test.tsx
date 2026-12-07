// @vitest-environment jsdom
import { act, type ComponentProps, type ReactNode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Overlay, StatusBar } from './StatusBar';
import { ClarityEditor } from './ClarityEditor';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView, keymap, runScopeHandlers, type ViewUpdate } from '@codemirror/view';
import { useSettingsStore } from '../../stores/settings';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { countConflicts, writeConflictMarkers, writeVariable } from '@clarity/core';
import { markupEntries, seedMigratedSnippets } from './suggest/snippetTestSupport';
import { requestItems, suggestContext, suggestItems, unavailableReasons } from './suggest/source';
import { offeredHere } from './markupScope';
import { referenceInLine } from './references';
import { findSymbols } from './symbols';
import { clarityLanguage } from './language';
import { helpIdAt } from './help/reference';
import { conflictHost, conflictsOf } from './conflicts';
import { history, undo } from '@codemirror/commands';
import { getSearchQuery, openSearchPanel, search, searchKeymap, searchPanelOpen } from '@codemirror/search';
import { chooseSpot, countLabel, currentMatch, findWidgetExtension, findWidgetPanel, type MatchList, maxCounted, openReplace, placeMatch, replaceRowOpen } from './findWidget';
import { readSearchMemory, rememberSearch, resetSearchMemory, restoreSearch } from './searchMemory';
import { listDot } from './listDot';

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
    // A shown preview item squeezed below its content counts as crowded (its key hint would draw
    // over the position); an idle, unreserved one may shrink freely.
    const onShow = () => undefined;
    widths.mockImplementation(function (this: HTMLElement) {
      if (!this.matches('[data-status-preview]')) return 200;
      return Number(this.closest<HTMLElement>('[data-editor-status]')!.dataset.fit) < 4 ? 900 : 200;
    });
    render(bar({ readOnlyReason: null, preview: { unpreviewed: 1, collapsed: false, onShow } }));
    expect(status().dataset.fit).toBe('4');
    root.unmount();
    root = createRoot(host);
    render(bar({ preview: { unpreviewed: 0, collapsed: false, onShow } }));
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

  it('drops a preview count whole when the short labels still cut it, never showing a fragment', () => {
    // jsdom has no layout: the count text is cut while the bar is narrower than it needs.
    const onShow = () => undefined;
    const status = () => q('[data-editor-status]')!;
    let countFitsFrom = Infinity;
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (!this.matches('[data-status-preview-text]')) return 200;
      const bar = this.closest<HTMLElement>('[data-editor-status]')!;
      if (bar.hasAttribute('data-count-dropped')) return 0;
      return Number(bar.dataset.fit) >= countFitsFrom ? 100 : 900;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.matches('[data-status-preview-text]') ? 120 : 300;
    });
    // The short labels make room for it: it stays, whole.
    countFitsFrom = 1;
    render(bar({ preview: { unpreviewed: 1, collapsed: false, onShow } }));
    expect(status().dataset.fit).toBe('1');
    expect(status().hasAttribute('data-count-dropped')).toBe(false);
    // A longer count no longer fits at any label step: it drops whole, and the labels, which fit
    // without it, go back to their widest.
    countFitsFrom = Infinity;
    render(bar({ preview: { unpreviewed: 12, collapsed: false, onShow } }));
    expect(status().hasAttribute('data-count-dropped')).toBe(true);
    expect(status().dataset.fit).toBe('0');
    // The button stays, with the full count in its title.
    expect(q('[data-status-preview] button')?.title).toBe('12 changes not previewed');
    expect(q('[data-status-preview] button')?.hasAttribute('disabled')).toBe(false);
    // Room again (a wider bar or a shorter count): it comes back.
    countFitsFrom = 0;
    render(bar({ preview: { unpreviewed: 3, collapsed: false, onShow } }));
    expect(status().hasAttribute('data-count-dropped')).toBe(false);
    expect(status().dataset.fit).toBe('0');
    vi.restoreAllMocks();
  });

  it('offers the preview when edits were not previewed or the column is hidden', () => {
    const onShow = vi.fn();
    render(bar({ preview: { unpreviewed: 2, collapsed: true, onShow } }));
    expect(host.textContent).toContain('2 not previewed');
    click(
      [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Show preview'))!,
    );
    expect(onShow).toHaveBeenCalledTimes(1);
    render(bar({ preview: { unpreviewed: 1, collapsed: false, onShow } }));
    expect(host.textContent).toContain('1 not previewed');
    render(bar({ preview: { unpreviewed: 0, collapsed: true, onShow } }));
    expect(host.textContent).toContain('Preview hidden');
    render(bar({ preview: { unpreviewed: 0, collapsed: false, onShow } }));
    expect(q('[data-status-preview]')?.getAttribute('data-inactive')).toBe('true');
    expect(q('[data-status-preview] button')?.hasAttribute('disabled')).toBe(true);
  });

  it('lends the idle preview room to the labels until the preview first shows for that text', () => {
    const onShow = vi.fn();
    const review = (canonical: number) => ({ canonical, scheduled: [], visible: true });
    const reserved = () => q('[data-status-preview]')?.hasAttribute('data-reserved');
    render(bar({ preview: { review: review(1), collapsed: false, onShow } }));
    expect(reserved()).toBe(false);
    render(bar({ preview: { review: review(1), collapsed: true, onShow } }));
    expect(reserved()).toBe(true);
    // Idle again: it keeps its room, so the labels do not change back and forth.
    render(bar({ preview: { review: review(1), collapsed: false, onShow } }));
    expect(q('[data-status-preview]')?.hasAttribute('data-inactive')).toBe(true);
    expect(reserved()).toBe(true);
    // Another text starts unreserved.
    render(bar({ preview: { review: review(2), collapsed: false, onShow } }));
    expect(reserved()).toBe(false);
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
    act(() => button('.cm-symbol-popover', 'Use <enhanced/>')!.click());
    expect(view.state.doc.toString()).toBe('Up <enhanced/> and <enhanced/> x');
    act(() => view.dispatch({ selection: { anchor: 19, head: 30 } }));
    expect(document.querySelector('.cm-symbol-popover code')?.textContent).toBe('<enhanced/>');
    expect(document.querySelector('.cm-symbol-legacy')).toBeNull();
    expect(button('.cm-symbol-popover', 'Use <enhanced/>')).toBeUndefined();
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
