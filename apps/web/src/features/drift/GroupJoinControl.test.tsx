// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  composeAliases,
  emptyAliasGroups,
  inactiveRemovalHash,
  type AliasGroups,
  type AliasJoinPreview,
  type Tooltip,
} from '@clarity/core';
import { joinEntry, previewJoin } from '../../services/aliasGroups';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { applySavedOverlay, clearSavedOverlay } from '../../stores/savedOverlay';
import { pendingTooltips } from '../review/model';
import { DriftPage } from './DriftPage';
import { brokenReaders } from './joinReaders';

vi.mock('../../services/api', async (original) => ({
  ...(await original<object>()),
  apiUrl: 'https://api.test',
}));
vi.mock('../../services/aliasGroups', () => ({ previewJoin: vi.fn(), joinEntry: vi.fn() }));
vi.mock('../../ui/interaction', async (original) => ({
  ...(await original<object>()),
  useWorkspaceShortcutOwner: vi.fn(),
}));

const at = '2026-01-01T00:00:00Z';
const text = (hash: number, en: string, name = 'Pulse Monitor', de?: string): Tooltip => ({
  hash,
  associated: [],
  text: {
    en: { text: en, updatedAt: at, updatedBy: 'alice' },
    ...(de ? { de: { text: de, updatedAt: at, updatedBy: 'bob', sourceUpdatedAt: at } } : {}),
  },
  bungieSnapshot: { name, description: 'Reloads.', snapshotAt: at },
});
const item = (hash: number) => ({
  hash,
  name: 'Pulse Monitor',
  icon: '',
  categoryId: 'weapon-trait',
  plugCategoryHash: 1,
  inGameDescription: 'Reloads.',
});
const head = 'a'.repeat(40);
const old = text(10, 'Underdog text', 'Underdog', 'Alter Text');
const kept = text(20, 'Pulse text');
const preview: AliasJoinPreview = {
  head,
  pairs: [{ member: 10, canonical: 20, before: old, after: kept }],
  missing: ['de'],
  notes: ['The enhanced version Pulse Monitor (11) keeps its own text: no match.'],
};
const by = { id: '1', login: 'alice' };
const joined: AliasGroups = {
  ...emptyAliasGroups(),
  groups: {
    20: {
      members: [20, 10],
      kind: 'S',
      basis: { name: 'Pulse Monitor', categoryId: 'weapon-trait' },
      by,
      at,
    },
  },
  joined: { 10: { by, at } },
};
let host: HTMLDivElement;
let root: Root;
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (element) => element.textContent === name,
  );
const seed = (tooltips: Tooltip[]) =>
  useDataStore.setState({
    status: 'ready',
    data: {
      categories: [],
      items: { 10: item(10), 20: item(20), 30: { ...item(30), name: 'Reader' } },
      aliases: {},
      sandboxConflicts: {},
      bundle: {
        sourceCommit: 'old',
        generatedAt: at,
        tooltips: Object.fromEntries(tooltips.map((tooltip) => [tooltip.hash, tooltip])),
        pushed: { 10: 'b', 20: 'c' },
      },
    } as unknown as EditorData,
  });
const render = () =>
  act(async () =>
    root.render(
      <MemoryRouter>
        <DriftPage />
      </MemoryRouter>,
    ),
  );

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  useAuthStore.setState({ user: { id: 1, login: 'alice', role: 'maintainer' }, token: 'token' });
  seed([old, kept]);
  vi.mocked(previewJoin).mockResolvedValue(preview);
  vi.mocked(joinEntry).mockResolvedValue({
    head: 'b'.repeat(40),
    config: joined,
    issues: [],
    affectedCanonicals: [10, 20],
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  clearSavedOverlay();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('shows both texts and what is lost, joins what it showed, and drops the row', async () => {
  await render();
  expect(previewJoin).not.toHaveBeenCalled();
  await act(async () => button('Join Pulse Monitor')!.click());
  expect(previewJoin).toHaveBeenCalledWith(10, 20, expect.anything());
  const dialog = document.querySelector('[role="dialog"]')!;
  for (const part of [
    'Join Underdog (10) with Pulse Monitor (20)?',
    'The text of Underdog stays in the history.',
    'Pulse Monitor has no German text, so that text of Underdog will no longer be used.',
    preview.notes[0]!,
    'Alter Text',
  ])
    expect(dialog.textContent).toContain(part);
  await act(async () => button('Join')!.click());
  expect(joinEntry).toHaveBeenCalledWith(preview);
  const { data } = useDataStore.getState();
  expect(host.textContent).toContain('No changes.');
  expect(data!.aliases[10]).toEqual({ to: 20, kind: 'name' });
  expect(data!.bundle.tooltips).not.toHaveProperty('10');
  // An in-app reload of an older bundle keeps the join, until a bundle has it.
  const fetched = { sourceCommit: 'old', generatedAt: at, tooltips: { 10: old, 20: kept } };
  const reloaded = applySavedOverlay({ ...fetched, pushed: { 10: 'b' } } as never);
  expect([Object.keys(reloaded.tooltips), reloaded.aliasGroups, reloaded.pushed]).toEqual([
    ['20'],
    joined,
    { 10: 'b' },
  ]);
  const caught = { ...fetched, tooltips: { 20: kept }, aliasGroups: joined };
  expect(applySavedOverlay(caught as never)).toBe(caught);
});

it('lists the entry in Review until its perk stops showing its own text', async () => {
  await render();
  await act(async () => button('Join Pulse Monitor')!.click());
  await act(async () => button('Join')!.click());
  const { data } = useDataStore.getState();
  const [row] = await pendingTooltips(data!);
  expect(row).toMatchObject({ tooltip: { hash: 20 }, joined: [10], markerOnly: false });
  // Also when the entry's own marker already names this perk.
  const same: Record<string, string> = { ...data!.bundle.pushed, 20: row!.savedVersion! };
  const waiting = { ...data!, bundle: { ...data!.bundle, pushed: same } };
  expect(await pendingTooltips(waiting)).toMatchObject([{ joined: [10] }]);
  const { 10: own, ...published } = same;
  void own;
  const done = { ...data!, bundle: { ...data!.bundle, pushed: published } };
  expect(await pendingTooltips(done)).toEqual([]);
  // The entry's published removal took the perk's row too, though its marker is still there.
  const inactiveMoves = { 20: { inactive: true as const, by: 1, at } };
  const gone = { ...same, 20: await inactiveRemovalHash(20) };
  const removed = { ...data!, bundle: { ...data!.bundle, inactiveMoves, pushed: gone } };
  expect(await pendingTooltips(removed as unknown as EditorData)).toEqual([]);
});

it('names the tooltips that import a part the entry lacks, and joins nothing', async () => {
  const before = text(10, 'Underdog text\nexport Extra (\nMore\n)', 'Underdog');
  const reader = text(30, 'import Extra from 10\nimport main from 10', 'Reader');
  const pairs = [{ member: 10, canonical: 20, before, after: kept }];
  expect(brokenReaders(pairs, { 30: reader })).toEqual([{ hash: 30, part: 'Extra', from: 10 }]);
  expect(brokenReaders([{ ...pairs[0]!, after: before }], { 30: reader })).toEqual([]);
  vi.mocked(previewJoin).mockResolvedValue({ ...preview, pairs });
  seed([old, kept, reader]);
  await render();
  await act(async () => button('Join Pulse Monitor')!.click());
  expect(document.querySelector('[role="alert"]')!.textContent).toContain(
    'Reader (30) imports Extra from 10',
  );
  expect(button('Join')!.disabled).toBe(true);
});

it('says a refusal plainly, and asks to retry only when that can help', async () => {
  await render();
  const open = async (error: Error) => {
    vi.mocked(previewJoin).mockRejectedValueOnce(error);
    await act(async () => button('Join Pulse Monitor')!.click());
    const shown = document.querySelector('[role="alert"]')!.textContent;
    expect(button('Join')!.disabled).toBe(true);
    await act(async () => button('Cancel')!.click());
    return shown;
  };
  expect(await open(Object.assign(new Error('Take it out first'), { refused: true }))).toBe(
    'Take it out first.',
  );
  expect(await open(new Error('Failed to fetch'))).toBe(
    'Failed to fetch. Close and reopen to reload, then try again.',
  );
});

it.each(['editor', 'trial', 'translator'] as const)(
  'offers nothing to the role %s',
  async (role) => {
    useAuthStore.setState({ user: { id: 2, login: 'bob', role } as never });
    await render();
    expect(host.textContent).toContain('Another entry already has this name');
    expect(button('Join Pulse Monitor')).toBeUndefined();
  },
);

it('offers nothing when the other entry has no English text', async () => {
  seed([old, { ...kept, text: {} }]);
  await render();
  expect(host.textContent).toContain('Another entry already has this name');
  expect(button('Join Pulse Monitor')).toBeUndefined();
});

it('gives every changed perk of a group a way out', async () => {
  const items = { 10: { ...item(10), name: 'Other' }, 20: item(20), 30: item(30) };
  const aliasGroups: AliasGroups = {
    ...joined,
    joined: undefined,
    groups: { 10: { ...joined.groups[20]!, members: [10, 20, 30] } },
  };
  delete aliasGroups.joined;
  const { aliases, issues } = composeAliases({}, aliasGroups, items);
  const { data } = useDataStore.getState();
  useDataStore.setState({
    data: {
      ...data!,
      items: items as never,
      aliases,
      aliasGroupIssues: issues,
      bundle: { ...data!.bundle, aliasGroups },
    },
  });
  await render();
  const list = host.querySelector('[aria-label="Changed groups"]')!;
  expect(list.querySelectorAll('button')).toHaveLength(2);
  expect(list.textContent).toContain('Pulse Monitor (30)');
});
