// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { CompendiumLink, Tooltip } from '@clarity/core';
import { pendingCell } from '../../services/pendingCopy';
import { useDataStore } from '../../stores/data';
import { CompendiumChanges } from '../history/TooltipDiff';
import { WithCopies } from './CopiesPending';
import { SavedCompendiumPane } from './SavedCompendiumPane';

const link = (snapshot: CompendiumLink['snapshot']): CompendiumLink => ({
  gid: '1',
  rowKey: 'Row',
  snapshot,
  snapshotAt: '2026-10-01T00:00:00Z',
});
const cell = { plain: 'Deals damage.', runs: [{ text: 'Deals damage.' }] };
const tooltip = (compendium: CompendiumLink): Tooltip => ({
  hash: 10,
  text: {},
  associated: [],
  compendium,
});

let host: HTMLDivElement;
let root: Root;
const original = useDataStore.getState();
const render = (node: ReactNode) => act(() => root.render(node));
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useDataStore.setState(original, true);
});

it('shows the saved copy only once it is here, and offers Retry after a failure', () => {
  useDataStore.setState({ status: 'ready', copies: 'loading' });
  const base = tooltip(link(pendingCell('0'.repeat(32))));
  render(<SavedCompendiumPane base={base} />);
  expect(host.textContent).toContain('Loading the saved Compendium copies');
  act(() => useDataStore.setState({ copies: 'failed' }));
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('did not load');
  expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Retry')).toBe(true);

  base.compendium!.snapshot = cell;
  act(() => useDataStore.setState({ copies: 'ready' }));
  expect(host.textContent).toContain('Deals damage.');
  expect(host.textContent).not.toContain('Compendium copies');
});

it('never shows a difference, or none, against a copy that is still loading', () => {
  useDataStore.setState({ status: 'ready', copies: 'loading' });
  const current = tooltip(link(pendingCell('0'.repeat(32))));
  render(<CompendiumChanges before={tooltip(link(cell))} current={current} />);
  expect(host.textContent).toBe('Loading the saved Compendium copies…');

  current.compendium!.snapshot = structuredClone(cell);
  act(() => useDataStore.setState({ copies: 'ready' }));
  expect(host.textContent).toBe('');
});

it('holds a page that compares whole tooltips until the copies are here', () => {
  useDataStore.setState({ status: 'ready', copies: 'loading' });
  render(<WithCopies>Review</WithCopies>);
  expect(host.textContent).toBe('Loading the saved Compendium copies…');
  act(() => useDataStore.setState({ copies: 'ready' }));
  expect(host.textContent).toBe('Review');
});
