// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { useDraftStore } from '../../stores/drafts';
import { restAfterTyping, typed, useDraftsAfterTyping } from './typedDrafts';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const stamp = { updatedAt: '2026-12-24T00:00:00Z', updatedBy: 'owner' };
const set = (text: string) => {
  const base: Tooltip = { hash: 10, associated: [], text: { en: { text, ...stamp } } };
  useDraftStore.setState({ drafts: { 10: { base, next: base, changedAt: stamp.updatedAt } } });
};
const press = (text: string) => act(() => typed(() => set(text)));

let root: Root;
let shown: (string | undefined)[];
let again: () => void;
function Page() {
  const [, render] = useState(0);
  again = () => render((n) => n + 1);
  shown.push(useDraftsAfterTyping()[10]?.next.text.en?.text);
  return null;
}
beforeEach(() => {
  vi.useFakeTimers();
  shown = [];
  root = createRoot(document.createElement('div'));
  act(() => root.render(<Page />));
  shown.length = 0;
});
afterEach(() => {
  act(() => root.unmount());
  useDraftStore.setState({ drafts: {} });
  vi.useRealTimers();
});

it('stores a key at once, and renders the page once after the frame that paints it', () => {
  press('a');
  press('ab');
  expect(useDraftStore.getState().drafts[10]?.next.text.en?.text).toBe('ab');
  expect(shown).toEqual([]);
  act(() => vi.advanceTimersToNextFrame());
  act(() => vi.advanceTimersByTime(1));
  expect(shown).toEqual(['ab']);
  act(() => vi.advanceTimersByTime(100));
  expect(shown).toEqual(['ab']);
});

it('never renders an older text, whatever renders the page first', () => {
  press('a');
  act(() => again());
  expect(shown).toEqual(['a']);
});

it('renders any other change at once, with the keys before it', () => {
  press('a');
  act(() => set('loaded'));
  expect(shown).toEqual(['loaded']);
  act(() => vi.advanceTimersByTime(100));
  expect(shown).toEqual(['loaded']);
});

it('is up to date before a click or a shortcut, and leaves the next letter alone', () => {
  press('a');
  act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' })));
  expect(shown).toEqual([]);
  act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true })));
  expect(shown).toEqual(['a']);
  press('ab');
  act(() => void window.dispatchEvent(new Event('pointerdown')));
  expect(shown).toEqual(['a', 'ab']);
});

it('forgets a pending render when the page leaves', () => {
  press('a');
  act(() => root.unmount());
  act(() => vi.advanceTimersByTime(100));
  expect(shown).toEqual([]);
  root = createRoot(document.createElement('div'));
});

it('takes the time the page was held back off the rest, and not the render itself', () => {
  act(() => vi.advanceTimersByTime(1000));
  expect(restAfterTyping()).toBe(40);
  const pressed = performance.now();
  press('a');
  act(() => vi.advanceTimersToNextFrame());
  act(() => vi.advanceTimersByTime(1));
  expect(shown).toEqual(['a']);
  const rest = restAfterTyping();
  expect(rest).toBeGreaterThan(0);
  expect(rest).toBeLessThan(40);
  expect(rest).toBeGreaterThanOrEqual(40 - (performance.now() - pressed));
  act(() => vi.advanceTimersByTime(30));
  expect(restAfterTyping()).toBe(rest);
  act(() => vi.advanceTimersByTime(200));
  expect(restAfterTyping()).toBe(40);
});
