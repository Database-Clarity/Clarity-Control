// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  composeAliases,
  emptyAliasGroups,
  inactiveRemovalHash,
  publishableHash,
  type AliasGroups,
  type AliasJoinPreview,
  type Tooltip,
} from '@clarity/core';
import { joinEntry, previewJoin } from '../../services/aliasGroups';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { applySavedOverlay, clearSavedOverlay } from '../../stores/savedOverlay';
import { listBatches } from '../../services/scheduled/api';
import { joinedNote, pendingTooltips } from '../review/model';
import { DriftPage } from './DriftPage';
import { brokenReaders } from './joinReaders';

vi.mock('../../services/api', async (original) => ({
  ...(await original<object>()),
  apiUrl: 'https://api.test',
}));
vi.mock('../../services/aliasGroups', () => ({ previewJoin: vi.fn(), joinEntry: vi.fn() }));
vi.mock('../../services/scheduled/api', async (original) => ({
  ...(await original<object>()),
  listBatches: vi.fn(),
}));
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
  expect(joinedNote(row!, data!)).toBe(
    'Apps then show this text for Pulse Monitor (10) too, instead of its own.',
  );
  // From then on it is like any other entry: a later edit says nothing about the perk, and a
  // change that only translators publish folds.
  const edited = { ...kept, text: { en: { ...kept.text.en!, text: 'Edited' } } };
  const later = {
    ...done.bundle,
    tooltips: { 20: edited },
    translationPublish: { only: { tooltips: [20] } },
  };
  const [next] = await pendingTooltips({ ...done, bundle: later } as unknown as EditorData);
  expect(next).toMatchObject({ tooltip: { hash: 20 }, translationOnly: true });
  expect(next!.joined).toBeUndefined();
  // Removing the entry takes the perk out of the apps, and says so.
  const leaving = { 20: { inactive: true as const, by: 1, at } };
  const [removal] = await pendingTooltips({
    ...waiting,
    bundle: { ...waiting.bundle, inactiveMoves: leaving },
  } as unknown as EditorData);
  expect(removal).toMatchObject({ inactiveChange: 'remove', joined: [10] });
  expect(joinedNote(removal!, data!)).toBe(
    'Publishing this also removes Pulse Monitor (10) from the apps.',
  );
  // The entry's published removal took the perk's row too, though its marker is still there.
  const inactiveMoves = { 20: { inactive: true as const, by: 1, at } };
  const gone = { ...same, 20: await inactiveRemovalHash(20) };
  const removed = { ...data!, bundle: { ...data!.bundle, inactiveMoves, pushed: gone } };
  expect(await pendingTooltips(removed as unknown as EditorData)).toEqual([]);
});

it('names a joined perk that still shows another entry until this one publishes', async () => {
  await render();
  await act(async () => button('Join Pulse Monitor')!.click());
  await act(async () => button('Join')!.click());
  const { data } = useDataStore.getState();
  // Its row is a pointer, so the bundle has no marker for it.
  const before = { ...data!.aliases, 11: { to: 20, kind: 'frame' as const } };
  const aliases = { ...before, 10: { to: 20, kind: 'name' as const } };
  delete (before as Record<string, unknown>)[10];
  const marked = (marker?: string) =>
    ({
      ...data!,
      aliases,
      bundle: { ...data!.bundle, pushed: marker ? { 20: marker } : {} },
    }) as EditorData;
  const note = 'Apps then show this text for Pulse Monitor (10) too.';
  for (const marker of [
    undefined,
    await publishableHash(kept, {}),
    await publishableHash(kept, before),
  ]) {
    const [entry] = await pendingTooltips(marked(marker));
    expect(entry).toMatchObject({ joined: [10], markerOnly: false });
    expect(joinedNote(entry!, marked(marker))).toBe(note);
  }
  expect(await pendingTooltips(marked(await publishableHash(kept, aliases)))).toEqual([]);
});

it.each([[[12]], [[12, 13]]])(
  'names only the perks (%s) that joined after the last publish',
  async (later) => {
    const { data } = useDataStore.getState();
    const all = [10, ...later];
    const point = (hashes: number[]) =>
      Object.fromEntries(hashes.map((hash) => [hash, { to: 20, kind: 'name' as const }]));
    const [group] = Object.values(joined.groups);
    const next = {
      ...data!,
      aliases: point(all),
      bundle: {
        ...data!.bundle,
        tooltips: { 20: kept },
        aliasGroups: {
          ...joined,
          groups: { 20: { ...group!, members: [20, ...all] } },
          joined: {
            ...Object.fromEntries(later.map((hash) => [hash, { by, at: '2026-12-21T00:00:00Z' }])),
            10: { by, at: '2026-12-20T00:00:00Z' },
          },
        },
        // The entry was published when only the first perk had joined.
        pushed: { 20: await publishableHash(kept, point([10])) },
      },
    } as EditorData;
    const [entry] = await pendingTooltips(next);
    expect(entry).toMatchObject({ tooltip: { hash: 20 }, joined: later, markerOnly: false });
    expect(joinedNote(entry!, next)).not.toContain('(10)');
  },
);

it('waits for the affected batches, or their error, before it can join', async () => {
  vi.stubEnv('VITE_SCHEDULED_ENABLED', '1');
  await render();
  for (const failed of [false, true]) {
    let finish!: () => void;
    vi.mocked(listBatches).mockReturnValueOnce(
      new Promise((resolve, reject) => {
        finish = () =>
          failed
            ? reject(new Error('offline'))
            : resolve({ head: 'a'.repeat(40), index: { batches: [] } } as never);
      }),
    );
    await act(async () => button('Join Pulse Monitor')!.click());
    await act(async () => {});
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Alter Text');
    expect(button('Join')!.disabled).toBe(true);
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
      'Checking the batches…',
    );
    await act(async () => finish());
    expect(button('Join')!.disabled).toBe(false);
    await act(async () => button('Cancel')!.click());
  }
  vi.unstubAllEnvs();
});

it('says nothing about a perk’s own text once the entry’s removal took it out of the apps', async () => {
  await render();
  await act(async () => button('Join Pulse Monitor')!.click());
  await act(async () => button('Join')!.click());
  const { data } = useDataStore.getState();
  // Cleared, published, and rewritten: the publish dropped the perk's own marker, or left it.
  const removal = { 20: await inactiveRemovalHash(20) };
  for (const pushed of [removal, { ...removal, 10: 'b' }]) {
    const rewritten = { ...data!, bundle: { ...data!.bundle, pushed } };
    const [row] = await pendingTooltips(rewritten);
    expect(row).toMatchObject({ inactiveChange: 'restore', joined: [10] });
    expect(joinedNote(row!, rewritten)).toBe(
      'Apps then show this text for Pulse Monitor (10) too.',
    );
  }
});

it('names the open batch that has the perk, and says when batches cannot be read', async () => {
  vi.stubEnv('VITE_SCHEDULED_ENABLED', '1');
  const batch = { id: 'b', revision: 1, notBefore: null, opId: null, at };
  const listing = (status: string, hashes: number[]) =>
    ({
      head: 'a'.repeat(40),
      index: { batches: [{ ...batch, name: 'Season start', status, hashes }] },
    }) as never;
  const text = async () => {
    await act(async () => button('Join Pulse Monitor')!.click());
    await act(async () => {});
    const shown = document.querySelector('[role="dialog"]')!.textContent;
    await act(async () => button('Cancel')!.click());
    return shown;
  };
  await render();
  vi.mocked(listBatches).mockResolvedValueOnce(listing('scheduled', [10, 30]));
  expect(await text()).toContain(
    'Underdog is in the batch “Season start”. That batch will need attention after this.',
  );
  // Also for an enhanced version that comes along.
  const pair = { member: 11, canonical: 21, before: null, after: null };
  vi.mocked(previewJoin).mockResolvedValueOnce({ ...preview, pairs: [...preview.pairs, pair] });
  vi.mocked(listBatches).mockResolvedValueOnce(listing('draft', [11]));
  expect(await text()).toContain('Underdog is in the batch “Season start”.');
  for (const [status, hashes] of [
    ['published', [10]],
    ['scheduled', [20, 30]],
  ] as const) {
    vi.mocked(listBatches).mockResolvedValueOnce(listing(status, [...hashes]));
    expect(await text()).not.toContain('Season start');
  }
  vi.mocked(listBatches).mockRejectedValueOnce(new Error('offline'));
  expect(await text()).toContain('The batches could not be checked for Underdog.');
  vi.unstubAllEnvs();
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
