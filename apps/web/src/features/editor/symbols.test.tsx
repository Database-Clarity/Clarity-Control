// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseMarkup, type MarkupGlobals } from '@clarity/core';
import { ClarityEditor, type RawMarkupControl } from './ClarityEditor';
import { useSettingsStore } from '../../stores/settings';
import {
  drawnSymbolAt,
  findSymbols,
  findTags,
  pinTag,
  symbolExtensions,
  toggleRaw,
} from './symbols';

const globals: MarkupGlobals = { variables: '', titles: '' };
const doc = 'Deal <arc/> damage <yellow 5 /> <solar/> and <pve 3 /> done.\n<void/>';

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
    // Selecting it (a click or the arrows) opens the same popover with its markup.
    act(() => view.dispatch({ selection: { anchor: 3, head: 5 } }));
    expect(document.querySelector('.cm-symbol-popover code')?.textContent).toBe('#e');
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
    mode: 'popover' | 'caret',
    selection: { anchor: number; head?: number } = { anchor: 0 },
  ) =>
    EditorState.create({
      doc: text,
      selection,
      extensions: symbolExtensions({ mode: () => mode, raw: () => false }),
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
        ...symbolExtensions({ mode: () => 'popover', raw: () => false }),
      ],
    });
    expect(renderedRanges(state)).toEqual(renderedRanges(create(state.doc.toString(), 'popover')));
    state = state.update({ changes: { from: 0, insert: 'new' } }).state;
    expect(renderedRanges(state)).toEqual(renderedRanges(create(state.doc.toString(), 'popover')));
  });
  it.each(['popover', 'caret'] as const)(
    'keeps fresh-render parity through edits, line joins and caret moves in %s mode',
    (mode) => {
      let state = create(`${doc}\n<blue nested <bold text /> tail />\nlast <pvp end />`, mode);
      const compare = () => {
        const current = state.selection.main;
        const fresh = create(state.doc.toString(), mode, {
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
  it.each(['popover', 'caret'] as const)(
    'preserves decorations across varied malformed-markup edits in %s mode',
    (mode) => {
      let seed = 0x7814ab;
      const random = () => {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        return (seed >>> 0) / 0x100000000;
      };
      let state = create(Array.from({ length: 40 }, () => doc).join('\n'), mode);
      const inserts = ['', 'word', '\n', '<arc/>', ' />', '<yellow ', '<blue x />'];
      for (let i = 0; i < 150; i++) {
        const from = Math.floor(random() * (state.doc.length + 1));
        const to = Math.min(state.doc.length, from + Math.floor(random() * 18));
        const insert = inserts[Math.floor(random() * inserts.length)];
        const anchor = Math.floor(random() * (state.doc.length - to + from + insert.length + 1));
        state = state.update({ changes: { from, to, insert }, selection: { anchor } }).state;
        expect(renderedRanges(state)).toEqual(
          renderedRanges(create(state.doc.toString(), mode, { anchor })),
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

  it('popover mode: a selected symbol shows its markup, Enter edits it, Esc cancels', () => {
    const { view } = mount();
    const from = doc.indexOf('<arc/>');
    act(() => view.dispatch({ selection: { anchor: from, head: from + 6 } }));
    expect(host.querySelector('.cm-symbol-popover code')?.textContent).toBe('<arc/>');
    act(() => {
      key(view, { key: 'Enter' });
    });
    const input = host.querySelector<HTMLInputElement>('.cm-symbol-input')!;
    expect(input.value).toBe('<arc/>');
    input.value = '<void/>';
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(view.state.doc.toString()).toBe(doc.replace('<arc/>', '<void/>'));
    expect(host.querySelector('.cm-symbol-input')).toBeNull();
  });

  it('hover shows the popover without touching the document', () => {
    const { view } = mount();
    const widget = symbols()[0];
    act(() => {
      widget.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(view.state.doc.toString()).toBe(doc);
    expect(host.querySelector('.cm-symbol-popover code')?.textContent).toBe('<arc/>');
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
    expect(host.querySelector('.cm-symbol-popover code')?.textContent).toBe('<pve … />');
    act(() => {
      tint.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(host.querySelector('.cm-symbol-popover')).toBeNull();
  });

  it('a pinned tag edits its colour with Enter and loses its markup (keeping the text) with Backspace', () => {
    const { view } = mount();
    const inner = doc.indexOf('3');
    act(() =>
      view.dispatch({ selection: { anchor: inner, head: inner + 1 }, effects: pinTag.of(true) }),
    );
    expect(host.querySelector('.cm-symbol-popover code')?.textContent).toBe('<pve … />');
    expect(host.querySelector('.cm-symbol-hint')?.textContent).toContain('Enter edit');
    act(() => {
      key(view, { key: 'Enter' });
    });
    const input = host.querySelector<HTMLInputElement>('.cm-symbol-input')!;
    expect(input.value).toBe('<pve');
    input.value = '<blue';
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(view.state.doc.toString()).toBe(doc.replace('<pve 3 />', '<blue 3 />'));
    expect(tints().map((t) => t.className)).toContain('cm-tint cm-tint-blue');
    // The text stays selected, so Backspace now removes the tag around it.
    act(() => {
      key(view, { key: 'Backspace' });
    });
    expect(view.state.doc.toString()).toBe(doc.replace('<pve 3 />', '3'));
  });

  it('selecting a tinted word (a double-click) does not pin the tag: no popover, Backspace is plain', () => {
    const { view } = mount('x <yellow ab /> y');
    act(() => view.dispatch({ selection: { anchor: 10, head: 12 } }));
    expect(host.querySelector('.cm-symbol-popover')).toBeNull();
    // Backspace deletes the selected word (the editor's own behaviour), not the tag around it.
    act(() => {
      key(view, { key: 'Backspace' });
    });
    expect(view.state.doc.toString()).toBe('x <yellow  /> y');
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

  it('emptying a tag edit removes the tag cleanly, with no stray " />"', () => {
    const { view } = mount('x <yellow ab /> y');
    act(() => view.dispatch({ selection: { anchor: 10, head: 12 }, effects: pinTag.of(true) }));
    act(() => {
      key(view, { key: 'Enter' });
    });
    const input = host.querySelector<HTMLInputElement>('.cm-symbol-input')!;
    input.value = '  ';
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(view.state.doc.toString()).toBe('x ab y');
    expect(host.querySelector('.cm-symbol-input')).toBeNull();
    expect(view.state.selection.main).toMatchObject({ from: 2, to: 4 });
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
    expect(host.querySelector('.cm-symbol-popover code')?.textContent).toBe('<yellow … />');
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
      expect(host.querySelector('.cm-symbol-popover code')?.textContent).toBe('<yellow … />');
      expect(host.querySelector('.cm-symbol-hint')?.textContent).toContain('Enter edit');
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
      expect(host.querySelector('.cm-symbol-popover code')?.textContent).toBe('<pve … />');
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

    it('leaves an open pinned popover (and its edit input) alone when pressed again', () => {
      const { view } = mount(text);
      act(() => view.dispatch({ selection: { anchor: 11 } }));
      altEnter(view);
      act(() => {
        key(view, { key: 'Enter' });
      });
      const input = host.querySelector<HTMLInputElement>('.cm-symbol-input')!;
      input.value = '<blue';
      altEnter(view);
      expect(host.querySelector<HTMLInputElement>('.cm-symbol-input')).toBe(input);
      expect(input.value).toBe('<blue');
      act(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      // Esc closes the input without editing.
      expect(host.querySelector('.cm-symbol-input')).toBeNull();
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

  it('caret mode shows the raw markup only where the caret is', () => {
    act(() => useSettingsStore.getState().update({ symbolReveal: 'caret' }));
    const { view } = mount();
    act(() => view.dispatch({ selection: { anchor: doc.indexOf('<arc/>') + 2 } }));
    expect(host.querySelector('.cm-content')!.textContent).toContain('<arc/>');
    expect(host.querySelector('.cm-content')!.textContent).not.toContain('<solar/>');
    expect(host.querySelector('.cm-symbol-popover')).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
    // A caret inside a colour tag shows its markup (the text stays tinted); the other tag stays hidden.
    act(() => view.dispatch({ selection: { anchor: doc.indexOf('5 ') + 1 } }));
    expect(content()).toContain('<yellow 5');
    expect(content()).not.toContain('<pve');
    expect(tints().map((t) => t.className)).toContain('cm-tint cm-tint-yellow');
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
