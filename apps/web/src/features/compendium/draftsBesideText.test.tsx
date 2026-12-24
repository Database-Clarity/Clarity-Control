// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { useDraftStore } from '../../stores/drafts';
import type { Drafts } from '../../services/draftStorage';
import { sameBesideText, useDraftsBesideText } from './draftsBesideText';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const stamp = { updatedAt: '2026-12-24T00:00:00Z', updatedBy: 'owner' };
const tip = (hash: number): Tooltip => ({
  hash,
  associated: [],
  text: { en: { text: `Text ${hash}`, ...stamp } },
});
const base = tip(10);
const other = { base: tip(20), next: tip(20), changedAt: stamp.updatedAt };
const draft = { base, next: { ...base }, changedAt: stamp.updatedAt };
const typed = (text: string) => ({
  ...draft,
  next: { ...draft.next, text: { en: { text, ...stamp } } },
  changedAt: '2026-12-24T00:00:01Z',
});

let root: Root;
beforeEach(() => {
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
  act(() => useDraftStore.setState({ drafts: {} }));
});

it('sees every difference except a text and its time', () => {
  const drafts: Drafts = { 10: draft, 20: other };
  expect(sameBesideText(drafts, { 10: typed('More'), 20: other })).toBe(true);
  expect(sameBesideText(drafts, { 10: draft })).toBe(false);
  expect(sameBesideText({ 10: draft }, drafts)).toBe(false);
  expect(sameBesideText({ 10: draft }, { 20: other })).toBe(false);
  for (const changed of [
    { ...draft, next: { ...draft.next, associated: [{ hash: 20, kind: 'enhanced' }] } },
    { ...draft, next: { ...draft.next, compendium: { snapshotAt: 'now' } } },
    { ...draft, compendiumReviewAt: 'now' },
    { ...draft, base: { ...base } },
  ])
    expect(sameBesideText(drafts, { 10: changed, 20: other } as unknown as Drafts)).toBe(false);
});

it('renders for a new or changed draft, and not for a typed text', () => {
  const seen: Drafts[] = [];
  function Reader() {
    seen.push(useDraftsBesideText());
    return null;
  }
  act(() => useDraftStore.setState({ drafts: { 20: other } }));
  act(() => root.render(<Reader />));
  act(() => useDraftStore.setState({ drafts: { 10: draft, 20: other } }));
  expect(seen).toHaveLength(2);
  for (const text of ['M', 'Mo', 'Mor'])
    act(() => useDraftStore.setState({ drafts: { 10: typed(text), 20: other } }));
  expect(seen).toHaveLength(2);
  act(() => useDraftStore.setState({ drafts: { 20: other } }));
  expect(Object.keys(seen[2]!)).toEqual(['20']);
});
