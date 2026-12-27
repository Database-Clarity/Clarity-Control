// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClarityEditor } from '../ClarityEditor';
import { convertTypedNumbers, dismissNumberOffer, insertNumber, insertSourceNumber, insertSourceVariable, numberExtension, numberField, numberHost, orderedNumbers, tabNumber, typedNumberMatches, typedNumberOffer } from './state';
import { deleteCharBackward, history, undo } from '@codemirror/commands';
import { startFromEnglish } from './NumberTools';
import { missingNumberVariables } from './diagnostics';
import { openSuggest, suggestState } from '../suggest/state';
import { setStops } from '../suggest/stops';
import { EditorState, Prec, StateEffect, Transaction } from '@codemirror/state';
import { renderToStaticMarkup } from 'react-dom/server';
import { chipState, markChipShown } from '../markupRow/chips';
import { useSettingsStore } from '../../../stores/settings';
import { numberSource } from './model';
import { useSteppingActivity } from '../../navigation/steppingActivity';

describe("editor", () => {
let host: HTMLDivElement;

let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  const getStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => getStyle(element));
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(EditorView.prototype, 'coordsAtPos').mockReturnValue({
    left: 10,
    right: 10,
    top: 10,
    bottom: 20,
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useSettingsStore.setState((state) => ({
    settings: { ...state.settings, suggestAccept: 'enter' },
  }));
});

function mount(sourceText = 'Gain 5 stacks lasting 5 seconds.', value = '', readOnly = false) {
  const changes: string[] = [];
  act(() =>
    root.render(
      <ClarityEditor
        lang="de"
        value={value}
        sourceText={sourceText}
        globals={{ variables: '', titles: '' }}
        onChange={(value) => changes.push(value)}
        tooltipHash={7}
        markupRow
        readOnly={readOnly}
      />,
    ),
  );
  return {
    view: EditorView.findFromDOM(host.querySelector('.cm-editor') as HTMLElement)!,
    changes,
  };
}

const key = (view: EditorView, name: string) =>
  act(() =>
    runScopeHandlers(
      view,
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
      'editor',
    ),
  );


it('adds no number row controls without English numbers and renders safely on the server', () => {
  mount('No amounts here.');
  expect(host.querySelector('[title="List all numbers"]')).toBeNull();
  expect(host.querySelector('[data-number-chip]')).toBeNull();
  expect(() =>
    renderToStaticMarkup(
      <ClarityEditor
        lang="de"
        value=""
        sourceText="Value 5."
        globals={{ variables: '', titles: '' }}
        onChange={() => {}}
      />,
    ),
  ).not.toThrow();
});


it('gives shared-value chips an adjacent word even when a formula ends a sentence', () => {
  mount('Lasts 5 seconds. Damage ${2+3}.');
  expect([...host.querySelectorAll('[data-number-chip]')].map((chip) => chip.textContent)).toEqual([
    '5 seconds #1',
    '5 ƒ Damage #2',
  ]);
});


it.each([false, true])(
  'never removes a token from a readonly panel (initial readonly: %s)',
  async (initial) => {
    const { view } = mount('Value 5.', '#{=99}', initial);
    await act(async () =>
      (host.querySelector('[data-status-numbers]') as HTMLButtonElement).click(),
    );
    const remove = [...host.querySelectorAll('button')].find(
      (button) => button.textContent === 'Remove token',
    )!;
    if (initial) expect(remove.disabled).toBe(true);
    else
      act(() =>
        view.dispatch({
          effects: StateEffect.appendConfig.of(Prec.highest(EditorState.readOnly.of(true))),
        }),
      );
    expect(view.state.readOnly).toBe(true);
    await act(async () => remove.click());
    expect(view.state.doc.toString()).toBe('#{=99}');
  },
);


it('disables Remove token when an already-open panel becomes readonly through editor props', async () => {
  mount('Value 5.', '#{=99}');
  await act(async () => (host.querySelector('[data-status-numbers]') as HTMLButtonElement).click());
  await act(async () =>
    root.render(
      <ClarityEditor
        lang="de"
        value="#{=99}"
        sourceText="Value 5."
        globals={{ variables: '', titles: '' }}
        onChange={() => {}}
        tooltipHash={7}
        markupRow
        readOnly
      />,
    ),
  );
  const remove = [...host.querySelectorAll('button')].find(
    (button) => button.textContent === 'Remove token',
  )!;
  expect(remove.disabled).toBe(true);
});


it('shows atomic values, the count, and equal-value context through the real Tab keymap', () => {
  const { view, changes } = mount();
  key(view, 'Tab');
  expect(changes.at(-1)).toBe('#{=1}');
  expect(host.querySelector('[data-status-numbers]')?.textContent).toContain('1/2');
  expect(host.querySelector('[data-status-numbers]')?.getAttribute('aria-label')).toBe(
    'Numbers 1/2',
  );
  expect(document.querySelector('[data-number-readout]')?.textContent).toContain('stacks');
  key(view, 'Tab');
  expect(changes.at(-1)).toBe('#{=2}');
  expect(document.querySelector('[data-number-readout]')?.textContent).toContain('seconds');
  // It floats outside the page: gone from the first frame that names another entry.
  act(() => useSteppingActivity.setState({ active: true }));
  expect(document.querySelector('[data-number-readout]')).toBeNull();
  act(() => useSteppingActivity.setState({ active: false }));
  expect(host.querySelector('.clarity-number-token')?.textContent).toBe('5');
});


it('leaves Enter as a newline, dismisses the typed offer with Escape, and keeps Tab available', () => {
  const { view } = mount(undefined, '5');
  act(() => view.dispatch({ selection: { anchor: 1 } }));
  expect(document.querySelector('[data-number-readout]')?.textContent).toContain('Tab');
  key(view, 'Enter');
  expect(view.state.doc.toString()).toBe('5\n');
  act(() => view.dispatch({ selection: { anchor: 1 } }));
  key(view, 'Escape');
  expect(document.querySelector('[data-number-readout]')).toBeNull();
  key(view, 'Tab');
  expect(view.state.doc.toString()).toBe('5#{=1}\n');
});


it('starts empty translations from English, guards existing work, and inserts formulas without W7', () => {
  const english = 'Damage ${5+#d}.\nenhanced (\nvar d = 2\n)';
  const { view } = mount(english);
  key(view, 'Tab');
  expect(missingNumberVariables(view.state.doc.toString(), english, undefined, 'de')).toEqual([]);
  expect(view.state.field(numberField).cycle).not.toBeNull();
  expect(startFromEnglish(view)).toBe(false);
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length } }));
  act(() => expect(startFromEnglish(view)).toBe(true));
  expect(view.state.doc.toString()).toBe('\nenhanced (\nvar d = 2\n)');
});


it('inserts a source variable with its definition as one undo step', () => {
  const { view } = mount('Gain #d stacks.\nvar d = #f\nvar f = 5');
  act(() => expect(insertSourceVariable(view, 'd')).toBe(true));
  expect(view.state.doc.toString()).toBe('#{d}\nvar d = #f\nvar f = #{=1}\n');
  act(() => expect(undo(view)).toBe(true));
  expect(view.state.doc.toString()).toBe('');
  expect(insertSourceVariable(view, 'undefined')).toBe(false);
});


it('names the required section for an enhanced-only variable and inserts it inside that section', () => {
  const english = 'enhanced (\nGrants an additional #d Reload Speed.\nvar d = 5\n)';
  const { view } = mount(english);
  expect(insertSourceVariable(view, 'd')).toBe(
    'Place the caret inside the enhanced section in the translation.',
  );
  expect(view.state.doc.toString()).toBe('');
  const text = 'enhanced (\nGewährt zusätzlich \n)';
  act(() =>
    view.dispatch({ changes: { from: 0, insert: text }, selection: { anchor: text.length - 2 } }),
  );
  act(() => expect(insertSourceVariable(view, 'd')).toBe(true));
  expect(view.state.doc.toString()).toBe('enhanced (\nGewährt zusätzlich #{d}\nvar d = #{=1}\n)');
  act(() => expect(undo(view)).toBe(true));
  expect(view.state.doc.toString()).toBe(text);
});


it('leads the chip row with the next unused number and returns panel Escape to the caret', async () => {
  const { view } = mount('Values 10, 20, and 30.');
  act(() => insertNumber(view, 2));
  expect(
    [...host.querySelectorAll('[data-number-chip]')].map((el) =>
      el.getAttribute('data-number-chip'),
    ),
  ).toEqual(['3', '1']);
  await act(async () => (host.querySelector('[data-status-numbers]') as HTMLButtonElement).click());
  const panel = document.getElementById('editor-panel-numbers')!;
  expect(panel.querySelector('li')?.textContent).toContain('To do');
  await act(async () =>
    panel
      .querySelector('input')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(document.getElementById('editor-panel-numbers')).toBeNull();
  expect(view.hasFocus).toBe(true);
});


it('keeps keyboard selection when scrolling brings a row under a stationary pointer', async () => {
  mount('Values 10, 20, and 30.');
  await act(async () => (host.querySelector('[data-status-numbers]') as HTMLButtonElement).click());
  const panel = document.getElementById('editor-panel-numbers')!;
  const rows = panel.querySelectorAll('li');
  act(() =>
    panel
      .querySelector('input')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
  );
  expect(rows[1].hasAttribute('data-active')).toBe(true);
  act(() => rows[0].dispatchEvent(new MouseEvent('pointerover', { bubbles: true })));
  expect(rows[1].hasAttribute('data-active')).toBe(true);
  act(() => rows[0].dispatchEvent(new MouseEvent('mousemove', { bubbles: true })));
  expect(rows[0].hasAttribute('data-active')).toBe(true);
});


it('keeps suggestions, snippets, and Tab-configured markup chips ahead of number Tab', () => {
  const { view } = mount('Value 5.');
  act(() =>
    view.dispatch({
      changes: { from: 0, insert: '<so' },
      selection: { anchor: 3 },
      annotations: Transaction.userEvent.of('input.type'),
    }),
  );
  act(() => openSuggest(view));
  expect(suggestState(view.state)).not.toBeNull();
  key(view, 'Tab');
  expect(view.state.doc.toString()).toBe('<solar/>');
  act(() =>
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: 'AB' },
      selection: { anchor: 0, head: 1 },
      effects: setStops.of({
        ranges: [
          { from: 0, to: 1 },
          { from: 1, to: 2 },
        ],
        end: 2,
      }),
    }),
  );
  key(view, 'Tab');
  expect(view.state.doc.toString()).toBe('AB');
  expect(view.state.selection.main.from).toBe(1);
  expect(view.state.selection.main.to).toBe(2);
  key(view, 'Escape');
  act(() =>
    useSettingsStore.setState((state) => ({
      settings: { ...state.settings, suggestAccept: 'tab' },
    })),
  );
  act(() =>
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: 'pve' },
      selection: { anchor: 3 },
      annotations: Transaction.userEvent.of('input.type'),
    }),
  );
  expect(chipState(view.state)).not.toBeNull();
  // jsdom has no viewport geometry; this is the renderer's visible-chip signal.
  markChipShown(view, true);
  key(view, 'Tab');
  expect(view.state.doc.toString()).toBe('<pve value />');
});


it('falls through to number insertion when a completed-reference suggestion declines Tab', () => {
  const text = 'var d = 1\n#d';
  const { view } = mount('Value 5.', text);
  act(() => view.dispatch({ selection: { anchor: text.length } }));
  act(() => openSuggest(view));
  expect(suggestState(view.state)).not.toBeNull();
  key(view, 'Tab');
  expect(suggestState(view.state)).toBeNull();
  expect(view.state.doc.toString()).toBe(text + '#{=1}');
});
});

describe("state", () => {
const views: EditorView[] = [];

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  vi.useRealTimers();
});

function editor(english: string, doc = '') {
  const source = numberSource(english, undefined, 'de');
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [history(), numberHost.of({ source, lang: 'de' }), numberExtension()],
    }),
  });
  views.push(view);
  return view;
}

const text = (view: EditorView) => view.state.doc.toString();


it('keeps the number field unchanged for ordinary typing when there is no translation source', () => {
  const state = EditorState.create({
    doc: 'English text '.repeat(1000),
    extensions: [numberHost.of({ source: null, lang: 'en' }), numberExtension()],
  });
  const field = state.field(numberField);
  const next = state.update({ changes: { from: state.doc.length, insert: 'x' } }).state;
  expect(next.field(numberField)).toBe(field);
});


it('bulk conversion keeps local decimals and stacks whole and never splits an unmatched decimal', () => {
  const view = editor('Lasts 4.5 seconds. Gain 4 stacks and 5 damage.', 'Dauer 4,5 Sekunden.');
  expect(typedNumberMatches(view.state).map((match) => match.ids)).toEqual([[1]]);
  convertTypedNumbers(view);
  expect(text(view)).toBe('Dauer #{=1} Sekunden.');
  const unmatched = editor('Gain 4 stacks and 5 damage.', 'Dauer 4,5 Sekunden.');
  expect(convertTypedNumbers(unmatched)).toBe(false);
  const stack = editor('Values 1.5|2.5.', 'Werte 1,5|2,5.');
  convertTypedNumbers(stack);
  expect(text(stack)).toBe('Werte #{=1}.');
  const grouped = editor('Value 2,985.', 'Wert 2,985.');
  convertTypedNumbers(grouped);
  expect(text(grouped)).toBe('Wert #{=1}.');
  const ambiguous = editor('Value 2.985 and 2,985.', 'Wert 2,985.');
  expect(convertTypedNumbers(ambiguous)).toBe(false);
});


it('inserts transitive local variables with the formula in one undo and without W7', () => {
  const english = 'var a = 2\nvar d = #a\nDamage ${5+#d}.';
  const view = editor(english);
  insertNumber(view, 2);
  expect(text(view)).toContain('var a = #{=1}');
  expect(text(view)).toContain('var d = #a');
  expect(missingNumberVariables(text(view), english, undefined, 'de')).toEqual([]);
  undo(view);
  expect(text(view)).toBe('');
});


it('ends the word an on-screen keyboard composes before a number takes its place', () => {
  const view = editor('Value 5.', 'Word');
  const seen: unknown[] = [];
  const context = {};
  let attached: unknown = context;
  Object.defineProperty(view.contentDOM, 'editContext', {
    configurable: true,
    get: () => attached,
    set: (value) => {
      attached = value;
      seen.push([value, text(view)]);
    },
  });
  Object.defineProperty(view, 'compositionStarted', { value: true });
  insertNumber(view, 1, { from: 0, to: 4 });
  expect(seen).toEqual([[null, 'Word'], [context, 'Word']]);
  expect(text(view)).toBe('#{=1}');
});


it('inserts source clicks at the end before caret placement and then retains selections', () => {
  const view = editor('Value 5.', 'Word');
  expect(insertSourceNumber(view, 1)).toBe(true);
  expect(text(view)).toBe('Word#{=1}');
  view.dispatch({ selection: { anchor: 1, head: 3 } });
  insertSourceNumber(view, 1);
  expect(text(view)).toBe('W#{=1}d#{=1}');
});


it('has no typed offer for unmatched literals and explains when all live numbers are used', () => {
  const view = editor('Value 5.', '999');
  view.dispatch({ selection: { anchor: 3 } });
  expect(typedNumberOffer(view.state)).toBeNull();
  const complete = editor('Value 5.', '#{=1}');
  complete.dispatch({ selection: { anchor: 5 } });
  tabNumber(complete);
  expect(complete.state.field(numberField).message).toBe('All numbers used');
  expect(text(complete)).toBe('#{=1}');
});


it('converts unique typed values with formula variables in one undo and leaves equal choices literal', () => {
  const view = editor(
    'Damage ${5+#d} for 10 seconds. Gain 5 stacks, lose 5 stacks.\nenhanced (\nvar d = 2\n)',
    'Schaden 5 für 10 Sekunden.',
  );
  // 5 is shared by three slots; 10 has exactly one source identity.
  expect(convertTypedNumbers(view)).toBe(true);
  expect(text(view)).toBe('Schaden 5 für #{=2} Sekunden.');
  expect(undo(view)).toBe(true);
  expect(text(view)).toBe('Schaden 5 für 10 Sekunden.');
  const formula = editor('Damage ${5+#d}.\nenhanced (\nvar d = 2\n)', 'Schaden 5.');
  expect(convertTypedNumbers(formula)).toBe(true);
  expect(text(formula)).toContain('var d = #{=2}');
  expect(undo(formula)).toBe(true);
  expect(text(formula)).toBe('Schaden 5.');
});


it('inserts a median five-number translation in five keys, with no lookup', () => {
  const view = editor(
    'Deals 5 damage for 6 seconds. Hits 7 enemies up to 8 times within 9 meters.',
  );
  for (let i = 0; i < 5; i++) {
    expect(tabNumber(view)).toBe(true);
    if (i < 4) view.dispatch(view.state.replaceSelection(' '));
  }
  expect(text(view)).toBe('#{=1} #{=2} #{=3} #{=4} #{=5}');
  expect(orderedNumbers(view.state)).toEqual([]);
});


it('cycles both ways across long pauses, then undoes the whole cycle once', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const view = editor('Grants 5 stacks lasting 5 seconds. Maximum 10 stacks.', 'Wort');
  view.dispatch({ selection: { anchor: 4 } });
  tabNumber(view);
  vi.setSystemTime(Date.now() + 1500);
  tabNumber(view);
  expect(text(view)).toBe('Wort#{=2}');
  vi.setSystemTime(Date.now() + 1500);
  tabNumber(view, -1);
  expect(text(view)).toBe('Wort#{=1}');
  expect(undo(view)).toBe(true);
  expect(text(view)).toBe('Wort');
});


it('ends a cycle on typing or a caret move, and orders after the nearest token', () => {
  const view = editor('Values 10, 20, and 30.');
  insertNumber(view, 2);
  view.dispatch(view.state.replaceSelection(' '));
  expect(orderedNumbers(view.state)).toEqual([3, 1]);
  tabNumber(view);
  view.dispatch({ selection: { anchor: 0 } });
  expect(view.state.field(numberField).cycle).toBeNull();
  tabNumber(view);
  expect(text(view)).toBe('#{=1}#{=2} #{=3}');
});


it('brings formula declarations inside the enhanced block, and removes both when cycling', () => {
  const view = editor('Damage ${5+#d}.\nenhanced (\nvar d = 2\n)\nOther 9.');
  tabNumber(view);
  expect(text(view)).toBe('#{=1}\nenhanced (\nvar d = #{=2}\n)');
  tabNumber(view);
  expect(text(view)).toBe('#{=3}');
  undo(view);
  expect(text(view)).toBe('');
});


it('does not duplicate an existing scoped declaration and refuses formula interiors', () => {
  const view = editor(
    'Damage ${5+#d}.\nenhanced (\nvar d = 2\n)',
    '\nenhanced (\nvar d = #{=2}\n)',
  );
  insertNumber(view, 1);
  expect(text(view).match(/var d/g)).toHaveLength(1);
  const other = editor('Value 5.', '${2*3}');
  other.dispatch({ selection: { anchor: 3 } });
  tabNumber(other);
  expect(text(other)).toBe('${2*3}');
  expect(other.state.field(numberField).message).toBe("Numbers can't go here");
});


it('keeps raw clipboard text, renders translated decimals, and maps deletion and undo', () => {
  const view = editor('Lasts 4.5 seconds.', '#{=1}');
  expect(view.dom.querySelector('.clarity-number-token')?.textContent).toBe('4,5');
  expect(text(view)).toBe('#{=1}');
  view.dispatch({ changes: { from: 0, to: 5 } });
  expect(orderedNumbers(view.state)).toEqual([1]);
  undo(view);
  expect(orderedNumbers(view.state)).toEqual([]);
});


it('converts a typed number, cycles equal values, and restores the literal with one undo', () => {
  const view = editor('Gain 5 stacks lasting 5 seconds.', 'Dauer 5');
  view.dispatch({ selection: { anchor: 7 } });
  expect(typedNumberOffer(view.state)?.ids).toEqual([1, 2]);
  tabNumber(view);
  expect(text(view)).toBe('Dauer #{=1}');
  tabNumber(view);
  expect(text(view)).toBe('Dauer #{=2}');
  undo(view);
  expect(text(view)).toBe('Dauer 5');
  expect(dismissNumberOffer(view)).toBe(true);
  expect(typedNumberOffer(view.state)).toBeNull();
  tabNumber(view);
  expect(text(view)).toBe('Dauer 5#{=1}');
});


it('deletes a token atomically with Backspace', () => {
  const view = editor('Value 5.', 'Wort #{=1}');
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  deleteCharBackward(view);
  expect(text(view)).toBe('Wort ');
  undo(view);
  expect(text(view)).toBe('Wort #{=1}');
});


it('renders frozen retired values and unknown ids, while read-only commands cannot insert', () => {
  const source = numberSource('Damage 5.', { ids: [7], next: 8, retired: { 2: '4.5' } }, 'de');
  const view = new EditorView({
    state: EditorState.create({
      doc: '#{=7} #{=2} #{=99}',
      extensions: [
        numberHost.of({ source, lang: 'de' }),
        numberExtension(),
        EditorState.readOnly.of(true),
      ],
    }),
  });
  views.push(view);
  expect(view.dom.querySelector('[data-number-id="7"]')?.textContent).toBe('5');
  expect(view.dom.querySelector('[data-number-id="2"]')?.textContent).toBe('4,5');
  expect(view.dom.querySelector('[data-number-id="2"]')?.getAttribute('data-severity')).toBe(
    'warning',
  );
  expect(view.dom.querySelector('[data-number-id="99"]')?.textContent).toBe('?');
  expect(view.dom.querySelector('[data-number-id="99"]')?.getAttribute('data-severity')).toBe(
    'error',
  );
  expect(insertNumber(view, 7)).toBe(false);
  expect(text(view)).toBe('#{=7} #{=2} #{=99}');
});


it('offers both the English and local decimal spelling without automatic conversion', () => {
  for (const literal of ['4.5', '4,5']) {
    const view = editor('Lasts 4.5 seconds.', literal);
    view.dispatch({ selection: { anchor: literal.length } });
    expect(text(view)).toBe(literal);
    expect(typedNumberOffer(view.state)?.ids).toEqual([1]);
    tabNumber(view);
    expect(text(view)).toBe('#{=1}');
  }
});


it('refuses unfinished maths, reference targets, variable names, and import lines', () => {
  for (const [doc, head] of [
    ['${2*', 4],
    ['<link Label [target', 19],
    ['#{d}', 2],
    ['import main from 12', 10],
  ] as const) {
    const view = editor('Value 5.', doc);
    view.dispatch({ selection: { anchor: Math.min(head, view.state.doc.length) } });
    tabNumber(view);
    expect(text(view)).toBe(doc);
    expect(view.state.field(numberField).message).toBe("Numbers can't go here");
  }
});


it('keeps command reads bounded on an unbroken long line', () => {
  const view = editor('Value 5.', 'word '.repeat(2000));
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  const original = view.state.doc.sliceString.bind(view.state.doc);
  let largest = 0;
  const spy = vi.spyOn(view.state.doc, 'sliceString').mockImplementation((from, to, separator) => {
    largest = Math.max(largest, (to ?? view.state.doc.length) - (from ?? 0));
    return original(from, to, separator);
  });
  tabNumber(view);
  spy.mockRestore();
  expect(largest).toBeLessThanOrEqual(4);
  expect(text(view).endsWith('#{=1}')).toBe(true);
});
});
