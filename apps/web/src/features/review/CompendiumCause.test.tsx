// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { pendingCell } from '../../services/pendingCopy';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import type { Classification } from './kinds';
import type { PendingTooltip } from './model';
import type { Published } from './published';
import { ReviewDetail } from './ReviewDetail';

const cell = (plain: string) => ({ plain, runs: [{ text: plain }] });
const link = (plain: string, row = 5): Tooltip['compendium'] => ({
  gid: '77',
  rowKey: 'Rampage',
  section: 'Weapon Traits',
  snapshot: cell(plain),
  snapshotAt: '2026-11-01T00:00:00.000Z',
  sourceAnchor: { row, col: 0 },
  cells: [{ dRow: 0, dCol: 2 }],
});
const tooltip = (text: string, compendium?: Tooltip['compendium']): Tooltip => ({
  hash: 10,
  associated: [],
  text: { en: { text, updatedAt: '2026-11-04T00:00:00Z', updatedBy: 'test' } },
  ...(compendium ? { compendium } : {}),
});
const textChanged: Classification = { kind: 'Text changed', languages: ['en'] };
const ready = (before: Tooltip | null): Published => ({ status: 'ready', tooltip: before });

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useDataStore.setState({ copies: 'ready' });
  useAuthStore.setState({ user: null, loading: false });
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  useDataStore.setState({ copies: 'ready' });
  useAuthStore.setState({ user: null });
});

const show = (saved: Tooltip, published: Published | undefined, classification?: Classification) =>
  act(async () =>
    root.render(
      <MemoryRouter>
        <ReviewDetail
          entry={
            {
              tooltip: saved,
              name: 'Rampage',
              category: 'Weapon Traits',
              categoryId: 'trait',
              categoryOrder: 0,
              markerOnly: false,
              isNew: false,
            } satisfies PendingTooltip
          }
          published={published}
          classification={classification}
          raw={false}
          onRetry={() => {}}
        />
      </MemoryRouter>,
    ),
  );
const section = () => host.querySelector('section[aria-label="Compendium cell"]');
const closed = () => host.querySelector('details');
const diff = () => host.querySelector('section[aria-label="Styled Compendium diff"]');

it('compares the two copies of the cell below the text', async () => {
  await show(
    tooltip('Grants 20', link('Damage 20')),
    ready(tooltip('Grants 10', link('Damage 10'))),
    textChanged,
  );
  expect(section()?.textContent).toContain('Compendium change this edit follows');
  expect(diff()?.querySelector('del')?.textContent).toContain('10');
  expect(diff()?.querySelector('ins')?.textContent).toContain('20');
  expect(section()?.querySelector('[data-source-ref]')?.getAttribute('href')).toContain('range=C5');
  const text = host.querySelector('section[aria-label="English comparison"]')!;
  expect(text.compareDocumentPosition(section()!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it('shows the saved cell as it is when no older copy is stored', async () => {
  const saved = tooltip('Grants 20', link('Damage 20'));
  const cases: [Published, Classification | undefined][] = [
    [ready(tooltip('Grants 10')), textChanged],
    [ready(null), { kind: 'New' }],
    [ready(tooltip('Grants 10')), { kind: 'Restored' }],
    [ready(tooltip('Grants 10')), { kind: 'On hold' }],
    [{ status: 'missing' }, undefined],
  ];
  for (const [published, classification] of cases) {
    await show(saved, published, classification);
    expect(section()?.textContent).toContain('No older copy of this cell is stored');
    expect(section()?.textContent).toContain('Damage 20');
    expect(section()?.querySelector('ins, del')).toBeNull();
  }
});

it('keeps an unchanged cell closed below the text and open beside it, but not a link that moved', async () => {
  await show(tooltip('B', link('Same')), ready(tooltip('A', link('Same'))), textChanged);
  expect(closed()?.open).toBe(false);
  expect(closed()?.querySelector('summary')?.textContent).toBe(
    'The Compendium cell is the same as in the published version',
  );
  expect(closed()?.querySelectorAll('[data-source-ref]')).toHaveLength(1);
  expect(section()?.textContent).toContain(
    'The Compendium cell is the same as in the published version',
  );
  expect(section()?.querySelectorAll('[data-source-ref]')).toHaveLength(1);
  expect(section()?.closest('details')).toBeNull();
  await show(tooltip('B', link('Same', 9)), ready(tooltip('A', link('Same'))), textChanged);
  expect(closed()?.querySelector('[data-source-ref]')).toBeNull();
  expect(host.querySelectorAll('[data-source-ref]')).toHaveLength(2);
});

it('shows nothing without a link, for another language, or before the published text is known', async () => {
  const saved = tooltip('B', link('New'));
  const before = ready(tooltip('A', link('Old')));
  const none = () => expect(section() ?? closed() ?? diff()).toBeNull();
  await show(tooltip('B'), ready(tooltip('A')), textChanged);
  none();
  await show(saved, before, { kind: 'Text changed', languages: ['de'] });
  none();
  await show(saved, { status: 'loading' }, { kind: 'Restored' });
  none();
  await show(saved, { status: 'error', error: 'Offline' });
  none();
});

it("keeps the cell's place for a change without one, and a text without an older version apart", async () => {
  const evidence = () => host.querySelector<HTMLElement>('[data-cell]');
  await show(tooltip('B'), ready(tooltip('A')), textChanged);
  expect(evidence()?.children).toHaveLength(2);
  expect(evidence()?.lastElementChild?.childNodes).toHaveLength(0);
  expect(evidence()?.dataset.plain).toBeUndefined();
  await show(tooltip('B'), ready(null), { kind: 'New' });
  expect(evidence()?.dataset.plain).toBe('');
});

it('shows nothing to translators', async () => {
  useAuthStore.setState({
    user: { id: 1, login: 'fixture', role: 'translator', languages: ['de'] },
  });
  await show(tooltip('B', link('New')), ready(tooltip('A', link('Old'))), textChanged);
  expect(section() ?? closed() ?? diff()).toBeNull();
});

it('fills in below the text when the copies arrive', async () => {
  useDataStore.setState({ copies: 'loading' });
  const saved = tooltip('B', { ...link('')!, snapshot: pendingCell('copy') });
  await show(saved, ready(tooltip('A', link('Old'))), textChanged);
  expect(host.querySelector('[role="status"]')?.textContent).toContain('Loading the saved');
  expect(host.textContent).not.toContain('still loading');
  // The copy arrives inside the same tooltip object.
  saved.compendium!.snapshot = cell('New');
  await act(async () => useDataStore.setState({ copies: 'ready' }));
  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(diff()?.textContent).toContain('New');
});
