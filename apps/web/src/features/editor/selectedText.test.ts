// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
  guardNativeSelection,
  nativeSelectionMatches,
  nativeTouchSelection,
} from './selectedText';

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
