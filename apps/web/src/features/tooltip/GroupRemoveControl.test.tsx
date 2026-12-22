// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyAliasGroups, type AliasGroups, type Tooltip } from '@clarity/core';
import { useAuthStore } from '../../stores/auth';
import { applyGroupRemoval, useDataStore, type EditorData } from '../../stores/data';
import { applySavedOverlay, clearSavedOverlay, rememberSaved } from '../../stores/savedOverlay';
import { getAliasGroupsHead, removeGroupMember } from '../../services/aliasGroups';
import { GroupRemoveControl } from './GroupRemoveControl';

vi.mock('../../services/api', () => ({ apiUrl: 'https://api.test' }));
vi.mock('../../services/aliasGroups', () => ({
  getAliasGroupsHead: vi.fn(),
  removeGroupMember: vi.fn(),
}));
vi.mock('../../ui/interaction', () => ({ useWorkspaceShortcutOwner: vi.fn() }));
let root: Root;
let host: HTMLDivElement;
const head = 'a'.repeat(40);
const item = (hash: number, sandboxPerkHashes?: number[]) => ({
  hash,
  name: 'Frost Renewal',
  categoryId: 'armor-mod-seasonal',
  inGameDescription: 'Same',
  ...(sandboxPerkHashes ? { sandboxPerkHashes } : {}),
});
const groups: AliasGroups = {
  ...emptyAliasGroups(),
  groups: {
    42: {
      members: [42, 43],
      kind: 'S',
      basis: { name: 'Frost Renewal', categoryId: 'armor-mod-seasonal' },
      by: { id: '1', login: 'alice' },
      at: '2026-11-01T00:00:00Z',
    },
  },
};
const stale = '2026-10-01T00:00:00Z';
const text: Tooltip = {
  hash: 42,
  text: {
    en: { text: 'Group text', updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'alice' },
    de: {
      text: 'Gruppe',
      updatedAt: '2026-11-02T00:00:00Z',
      updatedBy: 'bob',
      sourceUpdatedAt: '2026-11-01T00:00:00Z',
    },
  },
  associated: [],
};
function seed(conflicts: Record<string, number[]> = {}) {
  useDataStore.setState({
    status: 'ready',
    data: {
      items: { 42: item(42, [900]), 43: item(43, [901]) },
      aliases: { 43: { to: 42, kind: 'name' }, 901: { to: 42, kind: 'sandbox' } },
      generatorAliases: { 900: { to: 42, kind: 'sandbox' }, 901: { to: 43, kind: 'sandbox' } },
      sandboxConflicts: conflicts,
      categories: [],
      bundle: {
        sourceCommit: 'old',
        generatedAt: stale,
        tooltips: { 42: text },
        pushed: { 42: 'a', 43: 'b' },
        aliasGroups: groups,
      },
    } as unknown as EditorData,
  });
}
const stored: Tooltip = {
  ...text,
  hash: 43,
  text: { ...text.text, en: { ...text.text.en!, text: 'Saved elsewhere' } },
};
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (element) => element.textContent === name,
  )!;
const render = (hash = 43) =>
  act(async () => root.render(<GroupRemoveControl hash={hash} name="Frost Renewal" />));
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  useAuthStore.setState({ user: { id: 1, login: 'alice', role: 'maintainer' }, token: 'token' });
  seed();
  vi.mocked(getAliasGroupsHead).mockResolvedValue(head);
  vi.mocked(removeGroupMember).mockResolvedValue({
    head: 'b'.repeat(40),
    config: {
      ...groups,
      groups: {},
      removed: {
        43: { canonical: 42, by: { id: '1', login: 'alice' }, at: '2026-11-23T00:00:00Z' },
      },
    },
    issues: [],
    affectedCanonicals: [42, 43],
    // The server's copy, newer than this tab's canonical.
    tooltip: stored,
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

it('removes a member after an in-place confirm and shows it as its own entry with the copied text', async () => {
  await render();
  await act(async () => button('Remove from group').click());
  expect(document.body.textContent).toContain('starts with a copy of the group');
  await act(async () => button('Remove').click());
  expect(removeGroupMember).toHaveBeenCalledWith(head, 42, 43);
  const data = useDataStore.getState().data!;
  expect(data.bundle.aliasGroups?.groups).toEqual({});
  expect(data.bundle.tooltips[43]).toEqual(stored);
  expect(data.bundle.pushed).toEqual({ 42: 'a' });
  // Its own sandbox perk now opens it, not the former group.
  expect(data.aliases[43]).toBeUndefined();
  expect(data.aliases[901]).toEqual({ to: 43, kind: 'sandbox' });
  // An in-app reload of an older bundle keeps both, until a bundle lists the removal.
  const old = {
    sourceCommit: 'old',
    generatedAt: stale,
    tooltips: { 42: text },
    aliasGroups: groups,
  };
  const kept = applySavedOverlay(old as never);
  expect([kept.aliasGroups?.groups, kept.tooltips[43]]).toEqual([{}, stored]);
  const caught = {
    ...old,
    tooltips: { 42: text, 43: stored },
    aliasGroups: data.bundle.aliasGroups,
  };
  expect(applySavedOverlay(caught as never)).toBe(caught);
});

it('keeps earlier saves and removals of this tab through an in-app reload', () => {
  const edited: Tooltip = { ...text, associated: [{ hash: 7, kind: 'related' as const }] };
  rememberSaved([edited]);
  const data = useDataStore.getState().data!;
  useDataStore.setState({
    data: { ...data, bundle: { ...data.bundle, tooltips: { 42: edited } } },
  });
  const removal = { canonical: 42, by: { id: '1', login: 'alice' }, at: '2026-11-23T00:00:00Z' };
  const response = (removed: AliasGroups['removed'], tooltip: Tooltip) => ({
    head,
    config: { ...groups, groups: {}, removed },
    issues: [],
    affectedCanonicals: [],
    tooltip,
  });
  const other = { ...stored, hash: 44 };
  applyGroupRemoval(response({ 43: removal }, stored), 43);
  applyGroupRemoval(response({ 43: removal, 44: removal }, other), 44);
  const reloaded = applySavedOverlay({
    sourceCommit: 'old',
    generatedAt: stale,
    tooltips: { 42: text },
    pushed: { 42: 'a', 43: 'b', 44: 'c' },
    aliasGroups: groups,
  } as never);
  expect(reloaded.tooltips).toEqual({ 42: edited, 43: stored, 44: other });
  expect(reloaded.pushed).toEqual({ 42: 'a' });
  expect(Object.keys(reloaded.aliasGroups!.removed!)).toEqual(['43', '44']);
});

it('keeps the publish marker of a joined perk when its join is undone, through a reload', () => {
  const data = useDataStore.getState().data!;
  const by = { id: '1', login: 'alice' };
  const at = '2026-11-23T00:00:00Z';
  const joined = { ...groups, joined: { 43: { by, at } } };
  // Apps still show its own text: the publisher takes the marker once they show the entry's.
  useDataStore.setState({ data: { ...data, bundle: { ...data.bundle, aliasGroups: joined } } });
  applyGroupRemoval(
    {
      head,
      config: { ...groups, groups: {}, removed: { 43: { canonical: 42, by, at } } },
      issues: [],
      affectedCanonicals: [],
      tooltip: stored,
    },
    43,
  );
  const pushed = { 42: 'a', 43: 'b' };
  expect(useDataStore.getState().data!.bundle.pushed).toEqual(pushed);
  const old = { sourceCommit: 'old', generatedAt: stale, tooltips: { 42: text }, pushed };
  expect(applySavedOverlay({ ...old, aliasGroups: joined } as never).pushed).toEqual(pushed);
});

it('offers nothing for the main entry, editors, or translators', async () => {
  await render(42);
  expect(host.textContent).toBe('');
  for (const role of ['editor', 'translator'] as const) {
    useAuthStore.setState({ user: { id: 2, login: 'bob', role } });
    await render();
    expect(host.textContent).toBe('');
  }
  expect(getAliasGroupsHead).not.toHaveBeenCalled();
});

it('says a refusal plainly, and asks to retry only when that can help', async () => {
  const refuse = async (error: Error) => {
    vi.mocked(removeGroupMember).mockRejectedValueOnce(error);
    await act(async () => button('Remove from group').click());
    await act(async () => button('Remove').click());
    const shown = document.querySelector('[role="alert"]')?.textContent;
    await act(async () => button('Cancel').click());
    return shown;
  };
  await render();
  expect(
    await refuse(Object.assign(new Error('Remove the enhanced one first'), { refused: true })),
  ).toBe('Remove the enhanced one first.');
  expect(await refuse(new Error('Failed to fetch'))).toBe(
    'Failed to fetch. Close and reopen to reload, then try again.',
  );
});

it('shows the refusal instead of the action for a shared sandbox perk', async () => {
  seed({ 901: [42, 43] });
  await render();
  expect(host.textContent).toBe("Can't remove: shared sandbox perk");
  expect(host.querySelector('span')?.title).toBe('Another item also uses sandbox perk 901');
});

it('offers the action despite a shared sandbox perk once the perk was joined by hand or changed', async () => {
  const shared = { 901: [42, 43, 44] };
  const change = (next: (data: EditorData) => Partial<EditorData>) =>
    act(async () => {
      const data = useDataStore.getState().data!;
      useDataStore.setState({ data: { ...data, ...next(data) } });
    });
  seed(shared);
  await render();
  expect(button('Remove from group')).toBeUndefined();
  const made = groups.groups[42]!;
  await change(({ bundle }) => ({
    bundle: {
      ...bundle,
      aliasGroups: { ...groups, joined: { 43: { by: made.by, at: made.at } } },
    },
  }));
  expect(button('Remove from group')).toBeDefined();
  // Bungie changed it, so it opens on its own.
  seed(shared);
  await change(({ aliases }) => ({ aliases: { 901: aliases[901]! } }));
  expect(button('Remove from group')).toBeDefined();
});

it('says which entry a perk shows once the game data points it elsewhere', async () => {
  seed();
  useDataStore.setState({
    data: {
      ...useDataStore.getState().data!,
      items: { 42: item(42), 43: item(43), 50: { ...item(50), name: 'Other entry' } },
      aliases: { 43: { to: 50, kind: 'name' } },
    } as unknown as EditorData,
  });
  await render();
  await act(async () => button('Remove from group').click());
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
    'The game data now shows it as Other entry (50), so it gets no text of its own.',
  );
});
