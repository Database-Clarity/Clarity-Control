// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import type { User } from '../../services/api';
import { useAuthStore } from '../../stores/auth';
import { type EditorData, useDataStore } from '../../stores/data';

vi.hoisted(() => vi.stubEnv('VITE_API_URL', 'https://worker.example'));
const reviewSaveChanges = vi.hoisted(() => vi.fn());
vi.mock('../../services/save/state', async (original) => ({
  ...(await original<object>()),
  reviewSaveChanges,
}));
import { DriftPage } from './DriftPage';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const at = '2026-01-01T00:00:00Z';
const saved = (hash: number, name: string): Tooltip => ({
  hash,
  associated: [],
  text: { en: { text: 'English', updatedAt: at, updatedBy: 'editor' } },
  bungieSnapshot: { name, description: 'Reloads.', snapshotAt: at },
});
const item = (hash: number, categoryId: string, more = {}) => ({
  hash,
  name: 'Pulse Monitor',
  icon: '',
  categoryId,
  inGameDescription: 'Reloads.',
  ...more,
});
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  useDataStore.setState({
    data: {
      categories: [],
      items: {
        10: item(10, 'weapon-trait'),
        11: item(11, 'enhanced-weapon-trait', { baseHash: 10, isEnhanced: true }),
        20: item(20, 'weapon-trait'),
      },
      aliases: {},
      bundle: {
        tooltips: {
          10: saved(10, 'Underdog'),
          11: saved(11, 'Underdog'),
          20: saved(20, 'Pulse Monitor'),
        },
      },
    } as unknown as EditorData,
  });
  useAuthStore.setState({ user: { login: 'person', role: 'editor' } as unknown as User });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <MemoryRouter>
        <DriftPage />
      </MemoryRouter>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('shows an enhanced description that differs from its base, labelled', () => {
  const { data } = useDataStore.getState();
  const items = { ...data!.items };
  items[10] = { ...items[10]!, inGameDescription: 'Reloads when wounded.' };
  items[11] = { ...items[11]!, inGameDescription: 'Reloads when lightly wounded.' };
  act(() => useDataStore.setState({ data: { ...data!, items } }));
  expect(host.querySelectorAll('section')).toHaveLength(1);
  expect(host.textContent!.split('Bungie now')).toHaveLength(3);
  expect(host.textContent!.split('Bungie nowEnhanced')).toHaveLength(2);
});

it('labels an enhanced version that changed alone, and links by its base', () => {
  const { data } = useDataStore.getState();
  const items = { ...data!.items };
  items[11] = { ...items[11]!, inGameDescription: 'Reloads when lightly wounded.' };
  const tooltips = { ...data!.bundle.tooltips, 10: saved(10, 'Pulse Monitor') };
  act(() =>
    useDataStore.setState({ data: { ...data!, items, bundle: { ...data!.bundle, tooltips } } }),
  );
  const row = host.querySelector('section')!;
  expect(row.textContent).toContain('(Enhanced, stored');
  expect(row.textContent).toContain('Bungie nowEnhanced');
  expect(row.querySelector('span > a')!.getAttribute('href')).toBe('/t/20');
});

it('counts the entries without a baseline in words', () => {
  const { data } = useDataStore.getState();
  const without = (...hashes: number[]) => {
    const tooltips = { ...data!.bundle.tooltips };
    for (const hash of hashes) tooltips[hash] = { ...tooltips[hash]!, bungieSnapshot: undefined };
    act(() => useDataStore.setState({ data: { ...data!, bundle: { ...data!.bundle, tooltips } } }));
    return host.textContent;
  };
  expect(without(10)).toContain('1 tooltip with English text has no stored');
  expect(without(10, 11)).toContain('2 tooltips with English text have no stored');
});

it('shows a replaced perk once, links the entry with its new name, and reviews both versions', () => {
  expect(host.querySelectorAll('section')).toHaveLength(1);
  const row = host.querySelector('section')!;
  expect(row.textContent).toContain('Replaced or renamed? Underdog → Pulse Monitor');
  expect(row.textContent).not.toContain('Bungie now');
  expect([...row.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
    '/t/10',
    '/t/20',
  ]);
  // Every entry has its baseline, so the count of those without one is gone.
  expect(host.textContent).not.toContain('no stored game name');

  act(() => row.querySelector('button')!.click());
  const [changes] = reviewSaveChanges.mock.lastCall!;
  expect(
    changes.map(({ hash, next }: { hash: number; next: Tooltip }) => [
      hash,
      next.bungieSnapshot?.name,
    ]),
  ).toEqual([
    [10, 'Pulse Monitor'],
    [11, 'Pulse Monitor'],
  ]);
});
