// @vitest-environment jsdom
import { composeAliases, type AliasGroups } from '@clarity/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../stores/auth';
import type { EditorData } from '../../stores/data';
import { groupDrift, groupDriftOf } from './groupDrift';
import { GroupDriftList } from './GroupDriftList';

function fixture(changes: Record<number, string | null>, published: number[] = []) {
  const items = Object.fromEntries(
    [10, 11, 12].map((hash) => [
      hash,
      {
        hash,
        name: 'Underdog',
        categoryId: 'weapon-trait',
        inGameDescription: '',
        plugCategoryHash: 1,
      },
    ]),
  );
  for (const [hash, name] of Object.entries(changes))
    if (name === null) delete items[Number(hash)];
    else items[Number(hash)]!.name = name;
  const aliasGroups: AliasGroups = {
    version: 1,
    rejected: {},
    groups: {
      10: {
        members: [10, 11, 12],
        kind: 'S',
        basis: { name: 'Underdog', categoryId: 'weapon-trait' },
        by: { id: '1', login: 'alice' },
        at: '2026-11-15T00:00:00Z',
      },
    },
  };
  const { aliases, issues } = composeAliases({}, aliasGroups, items);
  return {
    items,
    aliases,
    aliasGroupIssues: issues,
    bundle: {
      aliasGroups,
      pushed: { 10: 'a', ...Object.fromEntries(published.map((hash) => [hash, 'b'])) },
      // Saved is not published: apps go on showing the group's text.
      tooltips: { 11: { hash: 11 } },
    },
  } as unknown as EditorData;
}
afterEach(() => {
  vi.unstubAllGlobals();
  useAuthStore.setState({ user: null });
});

it('says in plain words why a perk left its group and what apps still show', () => {
  expect(groupDrift(fixture({}))).toEqual([]);
  expect(groupDrift(fixture({ 11: 'Pulse Monitor' }))).toEqual([
    {
      hash: 11,
      text: "Pulse Monitor (11) no longer matches its group Underdog, so it left the group. Nothing published changed. Apps still show the group's text for it until its own text is published.",
    },
  ]);
  expect(groupDriftOf(11, fixture({ 11: null }))).toBe(
    "Underdog (11) is no longer in the game data, so it left its group Underdog. Nothing published changed. Apps still show the group's text for it.",
  );
  const own = fixture({ 11: 'Pulse Monitor' }, [11]);
  expect(groupDriftOf(11, own)).toBe(
    'Pulse Monitor (11) no longer matches its group Underdog, so it left the group.',
  );
  expect(groupDriftOf(12, own)).toBeUndefined();
});

it('tells every member when the main entry is the one that changed', () => {
  const data = fixture({ 10: 'Other perk' });
  const text =
    "Other perk (10), the main entry of its group, no longer matches the group, so the group's other perks now open on their own. Nothing published changed. Apps still show its published text for them, so a changed text for it is held until they leave the group and publish their own.";
  expect(groupDrift(data)).toEqual([{ hash: 10, members: [11, 12], text }]);
  for (const hash of [10, 11, 12]) expect(groupDriftOf(hash, data)).toBe(text);
});

it('lists them for maintainers only', () => {
  const data = fixture({ 11: 'Pulse Monitor', 12: null });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  act(() =>
    root.render(
      <MemoryRouter>
        <GroupDriftList data={data} />
      </MemoryRouter>,
    ),
  );
  expect(host.textContent).toBe('');
  act(() =>
    useAuthStore.setState({ user: { id: 1, login: 'alice', role: 'maintainer' } as never }),
  );
  expect(host.querySelectorAll('p')).toHaveLength(2);
  // A perk that is gone from the game data has no entry to open.
  expect([...host.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
    '/t/11',
  ]);
  act(() => root.unmount());
});
