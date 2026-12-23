// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RemoveFromWorklist, WorklistPicker, WorklistsManager } from './WorklistsMenu';
import { syncWorklists, useSavedWorklists } from './worklists';
import { applyWorklistOperation } from '../../../../../packages/core/src/worklists';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { usePreviewReviewStore } from '../../stores/previewReview';
import { resetWorkQueues, useWorkQueues } from './store';
import { startQueue } from './start';
import { setEditorDraftFetch } from '../../services/editorDrafts';
import type { User } from '../../services/api';
const api = vi.hoisted(() => vi.fn());
vi.mock('../../services/apiAuth', () => ({ apiRequest: api }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let host: HTMLDivElement;
let rows: Map<string, { name: string; hashes: number[] }>;
let revision: string;
const sessionToken = `${btoa(JSON.stringify({ exp: 4102444800 }))}.test`;
beforeEach(async () => {
  vi.useFakeTimers();
  api.mockReset();
  rows = new Map();
  revision = 'a'.repeat(32);
  api.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/worklists')
      return Response.json({
        lists: [...rows].map(([id, row]) => ({
          id,
          name: row.name,
          count: row.hashes.length,
          revision,
          updatedAt: 1,
        })),
      });
    const id = path.split('/').at(-1)!;
    if (init?.method === 'PUT') {
      const { op } = JSON.parse(String(init.body));
      const next = applyWorklistOperation(rows.get(id) ?? null, op);
      if (next) rows.set(id, next);
      else rows.delete(id);
    }
    return Response.json({
      worklist: rows.has(id) ? { id, ...rows.get(id)! } : null,
      revision: rows.has(id) ? revision : null,
    });
  });
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  sessionStorage.setItem('clarity-editor-session', sessionToken);
  useAuthStore.setState({
    user: { id: 1, role: 'editor', login: 'one' } as User,
    loading: false,
    token: sessionToken,
  });
  useSavedWorklists.setState({
    scope: '1',
    saving: [],
    failed: [],
    lists: [],

    loaded: [],
    index: {},
    notice: '',
  });
  useDataStore.setState({ data: null });
  setEditorDraftFetch(async () => Response.json({ schemaVersion: 1, hashes: [] }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <WorklistsManager />
      </MemoryRouter>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setEditorDraftFetch(undefined);
  resetWorkQueues();
  usePreviewReviewStore.setState({ host: null, entries: {}, prompt: null });
});
const button = (text: string) =>
  [...host.querySelectorAll('button')].find((button) => button.textContent === text)!;
function type(label: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function submit() {
  act(() =>
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
}
it('creates inline, renames through Enter submission, cancels deletion, and confirms deletion', async () => {
  act(() => button('New worklist…').click());
  type('New worklist name', 'Weekend');
  await act(async () => submit());
  expect(useSavedWorklists.getState().lists[0]!.name).toBe('Weekend');
  act(() => button('Rename').click());
  type('Rename worklist', 'Renamed');
  await act(async () => submit());
  expect(useSavedWorklists.getState().lists[0]!.name).toBe('Renamed');
  act(() => button('Delete…').click());
  act(() => button('Cancel').click());
  expect(useSavedWorklists.getState().lists).toHaveLength(1);
  act(() => button('Delete…').click());
  await act(async () => button('Delete').click());
  expect(useSavedWorklists.getState().lists).toHaveLength(0);
});
it('cancels a new name and exposes empty-list opening as disabled', async () => {
  act(() => button('New worklist…').click());
  type('New worklist name', 'Discarded');
  act(() => button('Cancel').click());
  expect(useSavedWorklists.getState().lists).toHaveLength(0);
  await act(async () => {
    await useSavedWorklists.getState().add(null, 'Empty', []);
  });
  expect(button('Open').disabled).toBe(true);
});

it('keeps a save submitted before picker cancellation, without closing the cancelled picker', async () => {
  const id = 'b4d6ed22-4e98-4f25-a55f-11d529c9ae97';
  rows.set(id, { name: 'Existing', hashes: [1] });
  act(() =>
    useSavedWorklists.setState({
      lists: [{ id, name: 'Existing', items: [] }],
      loaded: [],
      index: { [id]: { id, name: 'Existing', count: 1, updatedAt: 1, revision } },
    }),
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = api.getMockImplementation()!;
  api.mockImplementationOnce(async (path, init) => {
    const response = await server(path, init);
    await gate;
    return response;
  });
  const close = vi.fn();
  await act(async () =>
    root.render(<WorklistPicker items={[{ hash: 2, name: 'New entry' }]} close={close} />),
  );
  await act(async () => button('Existing1').click());
  expect(api.mock.calls[0]![1].method).toBe('PUT');
  await act(async () => root.render(null));
  await act(async () => release());
  expect(useSavedWorklists.getState().lists[0]!.items.map((item) => item.hash)).toEqual([1, 2]);
  expect(close).not.toHaveBeenCalled();
});
it('removes an unavailable run entry directly after an index-only cache refresh', async () => {
  const id = 'b4d6ed22-4e98-4f25-a55f-11d529c9ae97';
  rows.set(id, { name: 'Existing', hashes: [1, 2] });
  act(() =>
    useSavedWorklists.setState({
      lists: [{ id, name: 'Existing', items: [] }],
      loaded: [],
      index: { [id]: { id, name: 'Existing', count: 2, updatedAt: 1, revision } },
    }),
  );
  await act(async () => root.render(<RemoveFromWorklist id={id} hash={1} />));
  await act(async () => button('Remove').click());
  expect(useSavedWorklists.getState().lists[0]!.items.map((item) => item.hash)).toEqual([2]);
  expect(api.mock.calls[0]![1].method).toBe('PUT');
});
it.each(['add', 'remove'])(
  'offers explicit Retry when an index-only %s fails offline (F2)',
  async (op) => {
    const id = 'b4d6ed22-4e98-4f25-a55f-11d529c9ae97';
    rows.set(id, { name: 'Existing', hashes: [1, 2] });
    act(() =>
      useSavedWorklists.setState({
        lists: [{ id, name: 'Existing', items: [] }],
        loaded: [],
        index: { [id]: { id, name: 'Existing', count: 2, updatedAt: 1, revision } },
      }),
    );
    await act(async () =>
      root.render(
        op === 'add' ? (
          <WorklistPicker items={[{ hash: 3, name: 'Three' }]} close={() => {}} />
        ) : (
          <RemoveFromWorklist id={id} hash={1} />
        ),
      ),
    );
    api.mockRejectedValueOnce(new Error('offline'));
    await act(async () => button(op === 'add' ? 'Existing2' : 'Remove').click());
    expect(useSavedWorklists.getState().failed[0]!.op.type).toBe(op);
    expect(host.textContent).toContain('Retry');
    expect(api.mock.calls[0]![1].method).toBe('PUT');
  },
);
it('queues a remove click before a later Retry add, even when the row is not loaded (F1)', async () => {
  const id = 'b4d6ed22-4e98-4f25-a55f-11d529c9ae97';
  rows.set(id, { name: 'Existing', hashes: [1, 2] });
  act(() =>
    useSavedWorklists.setState({
      lists: [{ id, name: 'Existing', items: [] }],
      loaded: [],
      index: { [id]: { id, name: 'Existing', count: 2, updatedAt: 1, revision } },
    }),
  );
  api.mockRejectedValueOnce(new Error('offline'));
  await act(async () => {
    await useSavedWorklists.getState().add(id, '', [{ hash: 1, name: 'One' }]);
  });
  // The failed add's Retry lives where adds start (the picker); Remove shows only its own saves.
  await act(async () =>
    root.render(
      <>
        <RemoveFromWorklist id={id} hash={1} />
        <WorklistPicker items={[{ hash: 1, name: 'One' }]} close={() => {}} />
      </>,
    ),
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = api.getMockImplementation()!;
  api.mockImplementationOnce(async (path, init) => {
    const response = await server(path, init);
    await gate;
    return response;
  });
  await act(async () => button('Remove').click());
  await act(async () => button('Retry').click());
  await act(async () => release());
  expect(
    api.mock.calls
      .filter(([, init]) => init?.method === 'PUT')
      .slice(-2)
      .map(([, init]) => JSON.parse(String(init.body)).op.type),
  ).toEqual(['remove', 'add']);
  expect(rows.get(id)!.hashes).toEqual([2, 1]);
});
it('reloads an expanded list after a focus/index refresh invalidates its entries (F3)', async () => {
  await act(async () => {
    await useSavedWorklists.getState().add(null, 'Visible', [{ hash: 1, name: 'One' }]);
  });
  const id = useSavedWorklists.getState().lists[0]!.id;
  const details = host.querySelector('details')!;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
  });
  expect(host.querySelectorAll('ol li')).toHaveLength(1);
  rows.set(id, { name: 'Visible', hashes: [1, 2, 3] });
  revision = 'b'.repeat(32);
  await act(async () => {
    await syncWorklists();
  });
  expect(host.querySelectorAll('ol li')).toHaveLength(3);
  expect(host.textContent).not.toContain('Loading entries…');
  expect(button('Rename').disabled).toBe(false);
});

it('says in plain words that a list could not load, and Retry loads it', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  rows.set(id, { name: 'Far away', hashes: [1, 2] });
  await act(async () => {
    await syncWorklists();
  });
  const answer = api.getMockImplementation()!;
  api.mockImplementation(async () => {
    throw new TypeError('Failed to fetch');
  });
  const details = host.querySelector('details')!;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
  });
  const alert = () => host.querySelector('details [role="alert"]');
  expect(alert()?.textContent).toContain('Could not reach the server');
  await act(async () => {
    await syncWorklists();
  });
  expect(host.textContent).not.toMatch(/Failed to fetch|TypeError/);
  api.mockImplementation(answer);
  await act(async () => alert()!.querySelector('button')!.click());
  expect(alert()).toBeNull();
  expect(host.querySelectorAll('ol li')).toHaveLength(2);
});

it('Open says in plain words that the list could not load, and Retry tries again', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  rows.set(id, { name: 'Far away', hashes: [1] });
  const data = { items: {}, aliases: {}, categories: [], bundle: { tooltips: {} } };
  act(() => useDataStore.setState({ data: data as unknown as EditorData }));
  await act(async () => {
    await syncWorklists();
  });
  const answer = api.getMockImplementation()!;
  api.mockImplementation(async () => {
    throw new TypeError('Failed to fetch');
  });
  await act(async () => button('Open').click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not reach the server');
  api.mockImplementation(answer);
  await act(async () => button('Retry').click());
  // Loaded this time: the list's own problem shows, not the connection's.
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Every entry is unavailable');
});

it.each(['custom', 'drafts'])(
  'keeps the active queue unchanged when preview review refuses %s opening',
  async (source) => {
    const data: EditorData = {
      items: Object.fromEntries(
        [1, 2].map((hash) => [
          hash,
          { hash, name: `Entry ${hash}`, icon: '', categoryId: 'perks', inGameDescription: '' },
        ]),
      ),
      aliases: {},
      categories: [],
      bundle: {
        tooltips: {},
        sourceCommit: 'fixture',
        generatedAt: '',
        permissions: { users: {} },
        pushed: {},
      },
    };
    const id = 'b4d6ed22-4e98-4f25-a55f-11d529c9ae97';
    act(() => {
      useDataStore.setState({ data });
      useSavedWorklists.setState({
        lists: [{ id, name: 'Other list', items: [{ hash: 2, name: 'Two' }] }],
        loaded: [id],
      });
    });
    setEditorDraftFetch(async () => Response.json({ schemaVersion: 1, hashes: [2] }));
    const first = { key: '1', hash: 1, name: 'One' };
    startQueue({
      source: 'custom',
      scope: 'shown',
      items: [first],
      first,
      origin: { path: '/', restore: {} },
    });
    const before = JSON.stringify(useWorkQueues.getState());
    const session = sessionStorage.getItem('clarity-work-through:v1');
    const close = vi.fn();
    await act(async () =>
      root.render(
        <MemoryRouter key="guarded" initialEntries={['/t/1']}>
          <WorklistsManager close={close} />
        </MemoryRouter>,
      ),
    );
    usePreviewReviewStore.setState({
      host: { show: vi.fn() },
      entries: { 1: { canonical: 1, dirty: 2, reviewed: 1 } },
      prompt: null,
    });
    for (let attempt = 0; attempt < 6; attempt++) {
      await act(async () =>
        button(source === 'custom' ? 'Open' : 'Drafts · Other: perks1').click(),
      );
    }
    expect(usePreviewReviewStore.getState().prompt).toBe(1);
    expect(JSON.stringify(useWorkQueues.getState())).toBe(before);
    expect(sessionStorage.getItem('clarity-work-through:v1')).toBe(session);
    expect(close).not.toHaveBeenCalled();
  },
);

it('splits drafts into one worklist per finder category, in finder order, and recounts on save', async () => {
  const entry = (hash: number, categoryId: string) => ({
    hash,
    name: `Entry ${hash}`,
    icon: '',
    categoryId,
    inGameDescription: '',
  });
  const bundle = (saved: number[]): EditorData['bundle'] => ({
    tooltips: Object.fromEntries(
      saved.map((hash) => [hash, { hash, text: { en: { text: 'Saved' } } }]),
    ) as unknown as EditorData['bundle']['tooltips'],
    sourceCommit: 'fixture',
    generatedAt: '',
    permissions: { users: {} },
    pushed: {},
  });
  const data: EditorData = {
    items: Object.fromEntries(
      // The finder hides entry 3; its draft still joins its category's list.
      [
        entry(11, 'second'),
        entry(12, 'first'),
        entry(13, 'second'),
        entry(14, 'empty'),
        entry(3, 'second'),
      ].map((item) => [item.hash, item]),
    ),
    aliases: {},
    // Generator order differs from the finder's: the finder sorts by group, then order.
    categories: [
      { id: 'second', label: 'Second', group: 'Weapons', order: 2 },
      { id: 'empty', label: 'Empty', group: 'Weapons', order: 3 },
      { id: 'first', label: 'First', group: 'Weapons', order: 1 },
    ],
    bundle: bundle([14]),
  };
  setEditorDraftFetch(async () => Response.json({ schemaVersion: 1, hashes: [11, 12, 13, 14, 3] }));
  await act(async () => useDataStore.setState({ data }));
  const rows = () =>
    [...host.querySelectorAll('button')]
      .map((button) => button.textContent!)
      .filter((text) => text.startsWith('Drafts'));
  // Entry 14 has saved English: its category has no drafts and is hidden.
  expect(rows()).toEqual(['Drafts · First1', 'Drafts · Second3']);

  // Saving English on one draft recounts its category; the last one hides it.
  await act(async () => useDataStore.setState({ data: { ...data, bundle: bundle([14, 11]) } }));
  expect(rows()).toEqual(['Drafts · First1', 'Drafts · Second2']);
  await act(async () => useDataStore.setState({ data: { ...data, bundle: bundle([14, 11, 12]) } }));
  expect(rows()).toEqual(['Drafts · Second2']);

  // Each opens its own queue, scoped to its category on Rebuild too.
  await act(async () => button('Drafts · Second2').click());
  const queue = Object.values(useWorkQueues.getState().queues)[0]!;
  expect(queue.source).toBe('drafts');
  expect(queue.items.map((item) => item.hash)).toEqual([13, 3]);
  expect(queue.origin.restore).toEqual({ category: 'second' });
  const { queueSources } = await import('./sources');
  const rebuilt = await queueSources.drafts.rebuild(
    queue,
    { data: { ...data, bundle: bundle([14]) }, user: null, decisions: {} },
    {},
  );
  expect(rebuilt.map((item) => item.hash)).toEqual([11, 13, 3]);
});
it('shows a disabled Drafts row when no drafts need English text', async () => {
  await act(async () =>
    useDataStore.setState({
      data: {
        items: {},
        aliases: {},
        categories: [],
        bundle: {
          tooltips: {},
          sourceCommit: 'fixture',
          generatedAt: '',
          permissions: { users: {} },
          pushed: {},
        },
      },
    }),
  );
  expect(button('Drafts0').disabled).toBe(true);
});
it('shows Saving on the affected list, keeps its saved state on failure, and retries once on click', async () => {
  await act(async () => {
    await useSavedWorklists.getState().add(null, 'Weekend', []);
  });
  const id = useSavedWorklists.getState().lists[0]!.id;
  let reject!: (reason: Error) => void;
  api.mockImplementationOnce(
    () =>
      new Promise<Response>((_, fail) => {
        reject = fail;
      }),
  );
  act(() => button('Rename').click());
  type('Rename worklist', 'Changed');
  await act(async () => submit());
  expect(host.querySelector('summary')!.textContent).toContain('Saving…');
  expect(useSavedWorklists.getState().lists[0]!.name).toBe('Weekend');
  await act(async () => reject(new Error('offline')));
  expect(host.textContent).toContain("Couldn't rename Weekend to Changed.");
  expect(host.querySelector('summary')!.textContent).not.toContain('Saving…');
  const writes = api.mock.calls.filter(([, init]) => init?.method === 'PUT').length;
  await act(async () => button('Sync').click());
  expect(api.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(writes);
  await act(async () => button('Retry').click());
  expect(useSavedWorklists.getState().lists.find((list) => list.id === id)!.name).toBe('Changed');
  expect(api.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(writes + 1);
  expect(host.textContent).not.toContain("Couldn't");
});
it('keeps a failed create retryable in the picker without adding an optimistic list', async () => {
  const close = vi.fn();
  await act(async () =>
    root.render(<WorklistPicker items={[{ hash: 1, name: 'One' }]} close={close} />),
  );
  type('New worklist name', 'New');
  api.mockRejectedValueOnce(new Error('offline'));
  await act(async () => submit());
  expect(useSavedWorklists.getState().lists).toEqual([]);
  expect(close).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Couldn't create New.");
  await act(async () => button('Retry').click());
  expect(useSavedWorklists.getState().lists[0]!.name).toBe('New');
  expect(useSavedWorklists.getState().lists[0]!.items[0]!.hash).toBe(1);
});
it('shows the shared built-in worklists only to the roles /me allows', async () => {
  const has = (prefix: string) =>
    [...host.querySelectorAll('button')].some((entry) => entry.textContent?.startsWith(prefix));
  // An editor from an older Worker (no `worklists`): the default, all three lists.
  expect([has('Compendium parity'), has('Drafts'), has('Trial editor changes')]).toEqual([
    true,
    true,
    true,
  ]);
  await act(async () =>
    useAuthStore.setState({
      user: { id: 3, role: 'trial', login: 'tia', worklists: ['drafts'] } as User,
    }),
  );
  expect([has('Compendium parity'), has('Drafts'), has('Trial editor changes')]).toEqual([
    false,
    true,
    false,
  ]);
  await act(async () =>
    useAuthStore.setState({ user: { id: 4, role: 'translator', login: 'tr' } as User }),
  );
  expect([has('Compendium parity'), has('Drafts'), has('Trial editor changes')]).toEqual([
    false,
    false,
    false,
  ]);
});
it('lists draft updates apart from drafts and drops a rejected one at once', async () => {
  const { blobSha } = await import('../ai/styleGuide');
  const { rejectDraftUpdate } = await import('../ai/rejectedDrafts');
  const createdAt = '2026-12-22T10:00:00Z';
  const basedOnSha = await blobSha(new TextEncoder().encode('Saved'));
  setEditorDraftFetch(async () =>
    Response.json({
      schemaVersion: 1,
      hashes: [1],
      updates: [2, 3].map((hash) => ({ hash, basedOnSha, createdAt })),
    }),
  );
  const saved = (hash: number) => ({ hash, associated: [], text: { en: { text: 'Saved' } } });
  await act(async () =>
    useDataStore.setState({
      data: {
        items: Object.fromEntries(
          [1, 2, 3].map((hash) => [
            hash,
            { hash, name: `Entry ${hash}`, icon: '', categoryId: 'perks', inGameDescription: '' },
          ]),
        ),
        aliases: {},
        categories: [{ id: 'perks', label: 'Perks', group: 'Weapons', order: 1 }],
        bundle: {
          tooltips: { 2: saved(2), 3: saved(3) } as unknown as EditorData['bundle']['tooltips'],
          sourceCommit: 'fixture',
          generatedAt: '',
          permissions: { users: {} },
          pushed: {},
        },
      },
    }),
  );
  const rows = () =>
    [...host.querySelectorAll('button')]
      .map((button) => button.textContent!)
      .filter((text) => text.startsWith('Draft'));
  await vi.waitFor(() => expect(rows()).toEqual(['Drafts · Perks1', 'Draft updates · Perks2']));
  await act(async () => rejectDraftUpdate(2, createdAt));
  await vi.waitFor(() => expect(rows()).toEqual(['Drafts · Perks1', 'Draft updates · Perks1']));
  await act(async () => button('Draft updates · Perks1').click());
  const queue = Object.values(useWorkQueues.getState().queues)[0]!;
  expect(queue.items.map((item) => item.hash)).toEqual([3]);
  expect(queue.origin.restore).toEqual({ category: 'perks', updates: true });
});
