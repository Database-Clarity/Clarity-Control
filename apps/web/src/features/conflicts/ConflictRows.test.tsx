// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { ConflictRows, describe as describeConflict } from './ConflictRows';
import { useConflictStore, type ConflictSession } from '../../stores/conflicts';

it('shows a Compendium link conflict as two sheet locations, never as JSON with a gid', () => {
  const link = (row: number) => ({
    gid: '1662574278',
    rowKey: 'Rampage',
    snapshot: { plain: 'x', runs: [{ text: 'x' }] },
    snapshotAt: '2026-11-01T00:00:00.000Z',
    sourceAnchor: { row, col: 0 },
    cells: [{ dRow: 0, dCol: 2 }],
  });
  const tooltip = (row: number) =>
    ({ hash: 1, associated: [], text: {}, compendium: link(row) }) as unknown as Tooltip;
  const session = { mine: tooltip(5), head: tooltip(9) } as unknown as ConflictSession;
  const text = describeConflict(session, 'compendium', null);
  expect(text.summary).not.toContain('1662574278');
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<>{'detail' in text ? text.detail : null}</>);
  expect(host.textContent).not.toContain('1662574278');
  expect([...host.querySelectorAll('a')].map((a) => a.getAttribute('href')!.split('#')[1])).toEqual(
    ['gid=1662574278&range=C5', 'gid=1662574278&range=C9'],
  );
});

it('asks about two copies of the same cells with one sentence and both texts', async () => {
  const tooltip = (text: string, italic?: true) =>
    ({
      hash: 1,
      associated: [],
      text: {},
      compendium: {
        gid: '1662574278',
        rowKey: 'Rampage',
        snapshot: { plain: text, runs: [{ text, italic }] },
        snapshotAt: '2026-11-01T00:00:00.000Z',
        sourceAnchor: { row: 5, col: 0 },
        cells: [{ dRow: 0, dCol: 2 }],
      },
    }) as unknown as Tooltip;
  const session = {
    mine: tooltip('Deals 20% more damage'),
    head: tooltip('Deals 25% more damage', true),
    rows: { compendium: null },
  } as unknown as ConflictSession;
  const choose = vi.fn();
  const before = useConflictStore.getState();
  useConflictStore.setState({ sessions: { 1: session }, choose });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ConflictRows hash={1} lang="en" onLanguage={() => {}} />));
    expect(host.querySelector('p')!.textContent).toBe(
      'You and someone else saved different text from the same Compendium cells.',
    );
    const side = (name: string) => host.querySelector(`section[aria-label="${name}"]`)!;
    expect(side('Mine').textContent).toBe('MineDeals 20% more damage');
    expect(side('Theirs').textContent).toBe('TheirsDeals 25% more damage');
    expect(side('Theirs').querySelector<HTMLElement>('span span')!.style.fontStyle).toBe('italic');
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('button[aria-label="Use their copy (Compendium link)"]')!
        .click(),
    );
    expect(choose).toHaveBeenCalledWith(1, 'compendium', 'theirs');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useConflictStore.setState(before, true);
  }
});
