// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { focusOnOpen, isTextEntry } from './focus';

const original = window.matchMedia;

function media(coarse: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: coarse && query === '(pointer: coarse)',
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })),
  });
}

afterEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: original,
  });
  document.body.replaceChildren();
});

describe('focusOnOpen', () => {
  it('focuses a text field on a fine pointer', () => {
    media(false);
    const input = document.createElement('input');
    const panel = document.createElement('div');
    panel.tabIndex = -1;
    document.body.append(input, panel);
    expect(focusOnOpen(input, panel)).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  it('skips a text field on a coarse pointer and takes the fallback', () => {
    media(true);
    const input = document.createElement('input');
    const panel = document.createElement('div');
    panel.tabIndex = -1;
    document.body.append(input, panel);
    expect(focusOnOpen(input, panel)).toBe(true);
    expect(document.activeElement).toBe(panel);
    expect(isTextEntry(input)).toBe(true);
  });

  it('leaves focus alone when a coarse pointer has no non-text fallback', () => {
    media(true);
    const input = document.createElement('input');
    document.body.append(input);
    expect(focusOnOpen(input)).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });

  it('focuses buttons and content-editable fields as the surface asks', () => {
    media(true);
    const button = document.createElement('button');
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    document.body.append(button, editable);
    expect(focusOnOpen(button)).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(focusOnOpen(editable)).toBe(false);
    expect(isTextEntry(editable)).toBe(true);
  });
});
