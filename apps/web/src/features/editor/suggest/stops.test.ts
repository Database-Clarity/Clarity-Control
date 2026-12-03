// @vitest-environment jsdom
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { afterEach, expect, it, vi } from 'vitest';
import { setStops, stopsExtension, stopsField } from './stops';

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
