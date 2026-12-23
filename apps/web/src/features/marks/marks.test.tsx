// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type Marks } from '@clarity/core/marks';
import { marksPage } from '../../../test/marksWire';
import { apiRequest, type User } from '../../services/api';
import { useAuthStore } from '../../stores/auth';
import { MarksControl, useHeaderMarks } from './MarksControl';
import { FinderEntryMarks } from './FinderEntryMarks';
import { MarkTypes } from './MarkTypes';
import { applyMarkEdit, markEditApplied, queueMarkEdit } from './optimistic';
import { indexMarks, useMarksStore } from './store';

vi.mock('../../services/api', () => ({ apiUrl: 'https://api.test', apiRequest: vi.fn() }));
vi.mock('../../services/session', () => ({ sessionToken: () => 'token' }));
vi.mock('../../ui/interaction', () => ({ useWorkspaceShortcutOwner: vi.fn() }));
const at = '2026-11-15T00:00:00Z';
const marks: Marks = {
  types: [{ id: 'retest', label: 'Needs retesting', colour: 'amber', by: 1, at }],
  entries: { 42: [{ type: 'retest', note: 'Arc damage', by: 2, at }] },
};
let root: Root;
let host: HTMLDivElement;
let state: Marks;
/** Set: the next write is refused with it. */
let refusal: string | undefined;
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (element) =>
      element.getAttribute('aria-label') === text || element.textContent?.trim() === text,
  )!;
const click = (text: string) => act(async () => button(text).click());
const render = () => act(async () => root.render(<MarksControl hash={42} />));
function input(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}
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
  state = structuredClone(marks);
  refusal = undefined;
  useAuthStore.setState({ user: { id: 1, login: 'alice', role: 'maintainer' }, token: 'token' });
  useMarksStore.getState().discard();
  useMarksStore.getState().accept(structuredClone(state));
  vi.mocked(apiRequest).mockImplementation(async (_path, init) => {
    if (init?.method === 'PUT') {
      const value = JSON.parse(init.body as string);
      if (refusal) {
        const error = refusal;
        refusal = undefined;
        return Response.json({ error }, { status: 502 });
      }
      if (value.onlyIfMissing && state.entries[value.change.hash])
        return Response.json(
          { error: 'This entry already has a mark of this type. Its existing mark was kept.' },
          { status: 409 },
        );
      const change = value.change;
      if (change.action === 'mark')
        state.entries[42] = [{ type: change.type, note: change.note, by: 1, at }];
      if (change.action === 'unmark') state.entries = {};
      if (change.action === 'remove-type') {
        state.types = [];
        state.entries = {};
      }
      if (change.action === 'edit-type')
        state.types[0] = {
          ...state.types[0],
          label: change.label,
          colour: change.colour,
          scope: change.scope,
        };
      if (change.action === 'create-type')
        state.types.push({
          id: change.id,
          label: change.label,
          colour: change.colour,
          scope: change.scope,
          by: 1,
          at,
        });
      return Response.json({ by: 1, at });
    }
    return Response.json(marksPage(state));
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('precomputes labels and notes once per document for hash lookups', () => {
  expect(indexMarks(marks).get(42)).toEqual([
    { ...marks.entries[42][0], label: 'Needs retesting', colour: 'amber' },
  ]);
  expect(indexMarks(marks).get(99)).toBeUndefined();
});
it.each(['translator', 'trial'] as const)(
  'shows attribution and notes, read-only for %s',
  async (role) => {
    useAuthStore.setState({ user: { id: 4, login: 'dan', role }, token: null });
    useMarksStore.getState().accept(structuredClone(state));
    await render();
    await click('Needs retesting');
    expect(document.body.textContent).toContain('Arc damage');
    expect(document.body.textContent).toContain('GitHub user 2');
    expect(document.body.textContent).toContain('Marks are read-only');
    expect(document.querySelector('textarea')).toBeNull();
    expect(button('Resolve Needs retesting')).toBeUndefined();
    expect(button('Add mark')).toBeUndefined();
    expect(apiRequest).not.toHaveBeenCalled();
  },
);
it('claims no empty entry while the marks load, or when they cannot be read', async () => {
  useMarksStore.setState({ ready: false, marks: { types: [], entries: {} }, index: new Map() });
  await render();
  await click('Entry marks');
  expect(document.body.textContent).toContain('Loading current marks');
  expect(document.body.textContent).not.toContain('No marks on this entry');
  await act(async () => useMarksStore.setState({ error: 'The marks could not be loaded.' }));
  expect(document.body.textContent).toContain('The marks could not be loaded.');
  expect(document.body.textContent).not.toContain('No marks on this entry');
});
it('says nothing of unreadable marks to visitors without a role, who never get any', async () => {
  function Header() {
    const { shown } = useHeaderMarks(42, 'en');
    return <output>{String(shown)}</output>;
  }
  for (const [user, shown] of [
    [null, false],
    [{ id: 9, login: 'visitor' } as User, false],
    [{ id: 3, login: 'carol', role: 'trial' } as User, true],
  ] as const) {
    await act(async () => {
      useAuthStore.setState({ user });
      useMarksStore.setState({
        ready: false,
        marks: { types: [], entries: {} },
        index: new Map(),
        error: 'The marks could not be loaded.',
      });
      root.render(
        <>
          <Header />
          <MarksControl hash={42} />
        </>,
      );
    });
    expect(host.querySelector('output')!.textContent).toBe(String(shown));
    expect(!!host.textContent!.match('Marks unavailable')).toBe(shown);
  }
});
it('resolves a mark in one click and Undo restores the same type and note', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const original = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (init?.method === 'PUT') await held;
    return original(path, init);
  });
  await render();
  await click('Needs retesting');
  // With marks listed, the create form waits behind Add mark.
  expect(document.querySelector('form')).toBeNull();
  await click('Resolve Needs retesting');
  expect(JSON.parse(vi.mocked(apiRequest).mock.calls.at(-1)![1]!.body as string).change).toEqual({
    action: 'unmark',
    hash: 42,
    type: 'retest',
  });
  expect(useMarksStore.getState().index.get(42)).toBeUndefined();
  // In place: the struck name, "Resolved", and Undo (focused); no empty-state create form.
  expect(document.querySelector('[data-resolved]')!.textContent).toContain('Needs retesting');
  expect(document.querySelector('[data-resolved] [role=status]')!.textContent).toBe('Resolved');
  expect(document.activeElement).toBe(button('Undo: restore Needs retesting'));
  expect(document.querySelector('form')).toBeNull();
  expect(document.body.textContent).not.toContain('No marks on this entry');
  await click('Undo: restore Needs retesting');
  expect(apiRequest).toHaveBeenCalledTimes(1);
  expect(useMarksStore.getState().index.get(42)?.[0].note).toBe('Arc damage');
  await act(async () => release());
  expect(JSON.parse(vi.mocked(apiRequest).mock.calls.at(-1)![1]!.body as string).change).toEqual({
    action: 'mark',
    hash: 42,
    type: 'retest',
    note: 'Arc damage',
  });
  expect(useMarksStore.getState().index.get(42)).toMatchObject([
    { type: 'retest', note: 'Arc damage' },
  ]);
  expect(document.querySelector('[data-resolved]')).toBeNull();
  expect(document.activeElement).toBe(button('Resolve Needs retesting'));
});
function selectMarkType() {
  const select = document.querySelector('select')!;
  select.value = 'retest';
  select.dispatchEvent(new Event('change', { bubbles: true }));
}
it('adds a mark for another role and language while hiding its note in this view', async () => {
  state.types[0].scope = { roles: ['translator'], languages: ['de'] };
  state.entries = {};
  useMarksStore.getState().accept(structuredClone(state));
  await render();
  await click('Entry marks');
  await act(async () => selectMarkType());
  expect(document.body.textContent).toContain('Shown to translators in German.');
  await act(async () => input(document.querySelector('textarea')!, 'Translator follow-up'));
  await click('Save mark');
  expect(state.entries[42]?.[0].note).toBe('Translator follow-up');
  expect(document.body.textContent).toContain('Mark added. Its scope hides it in this view.');
  expect(document.body.textContent).not.toContain('Translator follow-up');
  expect(button('Resolve Needs retesting')).toBeUndefined();
});
it('keeps a hidden mark when an out-of-scope add races another tab and gets retried', async () => {
  state.types[0].scope = { roles: ['translator'], languages: ['de'] };
  state.entries = {};
  useMarksStore.getState().accept(structuredClone(state));
  await render();
  await click('Entry marks');
  await act(async () => selectMarkType());
  await act(async () => input(document.querySelector('textarea')!, 'New draft'));
  state.entries[42] = [{ type: 'retest', note: 'Existing hidden note', by: 2, at }];
  await click('Save mark');
  expect(document.body.textContent).toContain('Its existing mark was kept.');
  await click('Retry mark changes');
  expect(vi.mocked(apiRequest).mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual([
    'PUT',
    'GET',
  ]);
  expect(state.entries[42][0].note).toBe('Existing hidden note');
  expect(document.body.textContent).toContain('Its existing mark was kept.');
  expect(document.body.textContent).not.toContain('Existing hidden note');
  await click('Discard changes');
  await act(async () => selectMarkType());
  expect(document.body.textContent).toContain('This entry already has this mark.');
  expect(button('Save mark').disabled).toBe(true);
  expect(document.querySelector('textarea')).toBeNull();
});
it('rolls back rather than overwriting a newer note found by an in-flight reload', async () => {
  let respond!: (response: Response) => void;
  vi.mocked(apiRequest).mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        respond = resolve;
      }),
  );
  await render();
  await click('Needs retesting');
  await click('Reload marks');
  await click('Resolve Needs retesting');
  expect(useMarksStore.getState().index.get(42)).toBeUndefined();
  state.entries[42][0].note = 'Changed in another tab';
  await act(async () => respond(Response.json(marksPage(state))));
  expect(useMarksStore.getState().index.get(42)?.[0].note).toBe('Changed in another tab');
  expect(apiRequest).toHaveBeenCalledTimes(1);
  expect(button('Retry mark changes')).toBeDefined();
});
it('does not repeat a committed write after its response was lost', async () => {
  const original = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementationOnce(async (path, init) => {
    await original(path, init);
    throw new Error('Connection lost');
  });
  await render();
  await click('Needs retesting');
  await click('Resolve Needs retesting');
  expect(useMarksStore.getState().index.get(42)).toHaveLength(1);
  await click('Retry mark changes');
  expect(useMarksStore.getState().index.get(42)).toBeUndefined();
  expect(vi.mocked(apiRequest).mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual([
    'PUT',
    'GET',
  ]);
});
it('rolls back queued edits and ignores the in-flight response on sign-out', async () => {
  const warnsBeforeLeaving = () =>
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const original = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (init?.method === 'PUT') await held;
    return original(path, init);
  });
  await render();
  await click('Needs retesting');
  await click('Resolve Needs retesting');
  await click('Undo: restore Needs retesting');
  expect(warnsBeforeLeaving()).toBe(true);
  await act(async () => useAuthStore.setState({ user: null, token: null }));
  await act(async () => release());
  expect(warnsBeforeLeaving()).toBe(true);
  expect(apiRequest).toHaveBeenCalledTimes(1);
  // Marks are for the team: signing out takes them, and the answer that was on its way, off screen.
  expect(useMarksStore.getState()).toMatchObject({
    saving: false,
    syncFailure: null,
    ready: false,
    marks: { types: [], entries: {} },
  });
  expect(document.querySelector('[role=dialog]')).toBeNull();
  await act(async () =>
    useAuthStore.setState({ user: { id: 2, login: 'other', role: 'editor' }, token: 'other' }),
  );
  expect(useMarksStore.getState().syncFailure).toBeNull();
  await act(async () =>
    useAuthStore.setState({ user: { id: 1, login: 'alice', role: 'maintainer' }, token: 'token' }),
  );
  expect(useMarksStore.getState().syncFailure?.edits).toHaveLength(2);
  expect(warnsBeforeLeaving()).toBe(true);
  await act(async () => useMarksStore.getState().discard());
  expect(warnsBeforeLeaving()).toBe(false);
});
it('keeps the mark and says why when resolving fails', async () => {
  await render();
  await click('Needs retesting');
  refusal = 'The database is busy';
  await click('Resolve Needs retesting');
  expect(useMarksStore.getState().index.get(42)).toHaveLength(1);
  expect(document.querySelector('[data-resolved]')).toBeNull();
  const alerts = [...document.querySelectorAll('[role=alert]')].map((alert) => alert.textContent);
  expect(alerts).toEqual([
    expect.stringContaining('A mark change could not sync. The database is busy'),
  ]);
  expect(button('Resolve Needs retesting').disabled).toBe(true);
  await click('Retry mark changes');
  expect(useMarksStore.getState().index.get(42)).toBeUndefined();
});
it('ignores a Resolve that finishes after the entry changed (no Undo for another entry)', async () => {
  await render();
  await click('Needs retesting');
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const original = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (init?.method === 'PUT') await held;
    return original(path, init);
  });
  const clicked = click('Resolve Needs retesting');
  await act(async () => root.render(<MarksControl hash={43} />));
  await act(async () => release());
  await clicked;
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-haspopup]')!.click());
  expect(document.querySelector('[data-resolved]')).toBeNull();
  expect(button('Undo: restore Needs retesting')).toBeUndefined();
  expect(
    vi.mocked(apiRequest).mock.calls.filter(([, init]) => init?.method === 'PUT'),
  ).toHaveLength(1);
});
it('keeps resolved rows in their places and returns focus from Cancel', async () => {
  state.types.push({ id: 'copy', label: 'Copy edit', colour: 'blue', by: 1, at });
  state.entries[42].push({ type: 'copy', note: 'Typo', by: 2, at });
  useMarksStore.getState().accept(structuredClone(state));
  vi.mocked(apiRequest).mockImplementation(async (_path, init) => {
    if (init?.method === 'PUT') {
      const change = JSON.parse(init.body as string).change;
      const kept = (state.entries[42] ?? []).filter((entry) => entry.type !== change.type);
      if (change.action === 'mark') kept.push({ type: change.type, note: change.note, by: 1, at });
      state.entries[42] = kept;
      if (!state.entries[42].length) delete state.entries[42];
    }
    return Response.json({ by: 1, at });
  });
  await render();
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-haspopup]')!.click());
  await click('Resolve Needs retesting');
  await click('Resolve Copy edit');
  expect(
    [...document.querySelectorAll('[data-resolved]')].map(
      (row) => row.textContent?.split('Resolved')[0],
    ),
  ).toEqual(['Needs retesting', 'Copy edit']);
  await click('Undo: restore Copy edit');
  await click('Add mark');
  expect(document.activeElement?.tagName).toBe('SELECT');
  await click('Cancel');
  expect(document.activeElement).toBe(button('Add mark'));
});
it('forgets resolved marks when the popover closes', async () => {
  await render();
  await click('Needs retesting');
  await click('Resolve Needs retesting');
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  await click('Entry marks');
  expect(document.querySelector('[data-resolved]')).toBeNull();
  expect(document.body.textContent).toContain('No marks on this entry');
  expect(document.querySelector('form')).not.toBeNull();
});
it('edits notes, removes a mark, and marks an empty entry', async () => {
  await render();
  await click('Needs retesting');
  await click('Edit mark');
  await act(async () => input(document.querySelector('textarea')!, 'Test again'));
  await act(async () =>
    document
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(useMarksStore.getState().index.get(42)![0].note).toBe('Test again');
  await click('Edit mark');
  await click('Remove mark');
  expect(useMarksStore.getState().index.get(42)).toBeUndefined();
  await act(async () => {
    const select = document.querySelector('select')!;
    select.value = 'retest';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () =>
    document
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(useMarksStore.getState().index.get(42)).toHaveLength(1);
});
it('rolls back a refused note and retries the exact draft after loading the latest marks', async () => {
  await render();
  await click('Needs retesting');
  await click('Edit mark');
  await act(async () => input(document.querySelector('textarea')!, 'Test again'));
  refusal = 'The database is busy';
  await act(async () =>
    document
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(document.querySelector('[role=alert]')!.textContent).toContain('The database is busy');
  expect(useMarksStore.getState().index.get(42)![0].note).toBe('Arc damage');
  expect(button('Edit mark').disabled).toBe(true);
  await click('Retry mark changes');
  expect(useMarksStore.getState().index.get(42)![0].note).toBe('Test again');
});
it.each(['edit', 'resolve'] as const)(
  'refuses every retry of a failed %s once the mark changed elsewhere',
  async (action) => {
    await render();
    await click('Needs retesting');
    refusal = 'The database is busy';
    state.entries[42][0].note = 'New note from another tab';
    if (action === 'edit') {
      await click('Edit mark');
      await act(async () => input(document.querySelector('textarea')!, 'My draft'));
      await click('Save mark');
      await act(async () => root.render(<MarksControl hash={43} />));
      await click('Entry marks');
    } else {
      let release!: () => void;
      const original = vi.mocked(apiRequest).getMockImplementation()!;
      vi.mocked(apiRequest).mockImplementationOnce(async (path, init) => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return original(path, init);
      });
      await click('Resolve Needs retesting');
      await click('Undo: restore Needs retesting');
      await act(async () => release());
    }
    await click('Retry mark changes');
    if (action === 'edit')
      expect(document.body.textContent).not.toContain('New note from another tab');
    else expect(document.body.textContent).toContain('New note from another tab');
    expect(document.querySelector('[role=alert]')!.textContent).toContain('changed elsewhere');
    await click('Retry mark changes');
    expect(vi.mocked(apiRequest).mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual([
      'PUT',
      'GET',
      'GET',
    ]);
    expect(state.entries[42]?.[0].note).toBe('New note from another tab');
    await click('Discard changes');
    expect(document.querySelector('[role=alert]')).toBeNull();
  },
);
it('clears selection when a mark type disappears on reload, and closes on sign-out', async () => {
  await render();
  await click('Needs retesting');
  expect(apiRequest).not.toHaveBeenCalled();
  await click('Edit mark');
  state = { types: [], entries: {} };
  await click('Reload marks');
  expect(document.querySelector('textarea')).toBeNull();
  expect(document.body.textContent).toContain('No marks on this entry');
  await act(async () => useAuthStore.setState({ user: null, token: null }));
  expect(document.querySelector('[role=dialog]')).toBeNull();
});
it('fails closed on malformed reloads while retaining read-only display', async () => {
  vi.mocked(apiRequest).mockResolvedValue(Response.json({ marks: {} }));
  await render();
  await click('Needs retesting');
  await click('Reload marks');
  expect(document.querySelector('[role=alert]')!.textContent).toBe(
    'The marks could not be loaded. Choose Reload marks to try again.',
  );
  expect(button('Resolve Needs retesting').disabled).toBe(true);
  expect(button('Add mark').disabled).toBe(true);
  expect(document.body.textContent).toContain('Arc damage');
});
it('requires an in-page confirmation before removing a type and all its marks', async () => {
  await act(async () => root.render(<MarkTypes />));
  await click('Edit Needs retesting');
  await click('Remove type and its 1 mark');
  expect(apiRequest).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('its marks on 1 entry');
  await click('Keep');
  expect(document.querySelector('[aria-label="Confirm mark type removal"]')).toBeNull();
  await click('Remove type and its 1 mark');
  await click('Remove type and marks');
  expect(useMarksStore.getState().marks).toEqual({ types: [], entries: {} });
  expect(JSON.parse(vi.mocked(apiRequest).mock.calls.at(-1)![1]!.body as string).change).toEqual({
    action: 'remove-type',
    id: 'retest',
    force: true,
  });
});
it('lists each type with its scope and use, and renames and recolours one in place', async () => {
  await act(async () => root.render(<MarkTypes />));
  const line = document.querySelector('[role=row]:not(:first-child)')!;
  expect(line.textContent).toContain('Everyone');
  expect(line.textContent).toContain('All languages');
  expect(line.textContent).toContain('1 entry');
  await click('Edit Needs retesting');
  await click('Cancel');
  expect(document.querySelector('form')).toBeNull();
  await click('Edit Needs retesting');
  await act(async () => input(document.querySelector('form input')!, 'Retest'));
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[type=radio][value=red]')!.click(),
  );
  await act(async () =>
    document
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(useMarksStore.getState().marks.types[0]).toMatchObject({
    label: 'Retest',
    colour: 'red',
    by: 1,
    at,
  });
});
it.each([
  ['Everyone', { languages: ['en'] }],
  ['All languages', { roles: ['maintainer'] }],
] as const)('restores legacy unrestricted visibility through %s', async (label, expected) => {
  state.types[0].scope = { roles: ['maintainer'], languages: ['en'] };
  useMarksStore.getState().accept(structuredClone(state));
  await act(async () => root.render(<MarkTypes />));
  await click('Edit Needs retesting');
  const all = [...document.querySelectorAll('label')].find((item) => item.textContent === label)!;
  await act(async () => all.querySelector('input')!.click());
  await click('Save type');
  expect(state.types[0].scope).toEqual(expected);
  if (label === 'Everyone') {
    useAuthStore.setState({ user: { id: 4, login: 'dan', role: 'translator' }, token: null });
    useMarksStore.getState().accept(structuredClone(state));
    await render();
    await click('Needs retesting');
    expect(document.body.textContent).toContain('Arc damage');
  }
});
it.each([
  [{ languages: ['en'] }, { languages: ['en'] }],
  [{ roles: ['maintainer'] }, { roles: ['maintainer'] }],
  [{}, undefined],
] satisfies [NonNullable<Marks['types'][number]['scope']>, Marks['types'][number]['scope']][])(
  'projects full scope replacements and verifies both dimensions on retry (%j)',
  (scope, expected) => {
    const original = structuredClone(marks);
    original.types[0].scope = { roles: ['maintainer'], languages: ['en'] };
    const edit = queueMarkEdit(
      { action: 'edit-type', id: 'retest', label: 'Needs retesting', colour: 'amber', scope },
      1,
      original,
      false,
    );
    expect(markEditApplied(original, edit)).toBe(false);
    const projected = applyMarkEdit(original, edit);
    expect(projected.types[0].scope).toEqual(expected);
    expect(markEditApplied(projected, edit)).toBe(true);
  },
);
it('starts every new mark type with both permission lists empty', async () => {
  await act(async () => root.render(<MarkTypes />));
  await click('New mark type');
  await act(async () => input(document.querySelector('form input')!, 'Needs testing'));
  expect(document.querySelector('form input[type=checkbox]:checked')).toBeNull();
  await act(async () =>
    document
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(useMarksStore.getState().marks.types).toHaveLength(2);
  expect(useMarksStore.getState().marks.types[1]).toMatchObject({
    label: 'Needs testing',
    colour: 'neutral',
    scope: { roles: [], languages: [] },
    by: 1,
  });
});
it.each(['roles', 'languages'] as const)(
  'clears only %s, keeps the type configurable, and hides its marks and add option',
  async (field) => {
    state.types[0].scope = { roles: ['maintainer', 'editor'], languages: ['en'] };
    useMarksStore.getState().accept(structuredClone(state));
    await act(async () => root.render(<MarkTypes />));
    await click('Edit Needs retesting');
    expect(document.querySelectorAll('form input[type=checkbox]:checked')).toHaveLength(3);
    await click(field === 'roles' ? 'Clear roles' : 'Clear languages');
    expect(document.querySelectorAll('form input[type=checkbox]:checked')).toHaveLength(
      field === 'roles' ? 1 : 2,
    );
    await click('Cancel');
    await click('Edit Needs retesting');
    expect(document.querySelectorAll('form input[type=checkbox]:checked')).toHaveLength(3);
    await click(field === 'roles' ? 'Clear roles' : 'Clear languages');
    await click('Save type');
    expect(state.types[0].scope).toEqual({
      roles: ['maintainer', 'editor'],
      languages: ['en'],
      [field]: [],
    });
    expect(button('Edit Needs retesting')).toBeDefined();
    expect(state.entries[42]).toEqual(marks.entries[42]);
    await render();
    await click('Entry marks');
    expect(document.body.textContent).not.toContain('Arc damage');
    expect(document.querySelector('select option[value=retest]')).toBeNull();
  },
);
it('closes the mark editor when navigation changes the current entry', async () => {
  await render();
  await click('Needs retesting');
  await act(async () => root.render(<MarksControl hash={43} />));
  expect(document.querySelector('[role=dialog]')).toBeNull();
});
it('shows static row marks without an action, menu, or request', async () => {
  await act(async () =>
    root.render(
      <>
        <FinderEntryMarks entries={useMarksStore.getState().index.get(42)} />
        <FinderEntryMarks entries={undefined} />
      </>,
    ),
  );
  expect(host.querySelector('[role=img]')?.getAttribute('aria-label')).toBe('Needs retesting');
  expect(host.querySelector('button')).toBeNull();
  expect(host.querySelector('[tabindex]')).toBeNull();
  expect(document.querySelector('[role=dialog]')).toBeNull();
  expect(apiRequest).not.toHaveBeenCalled();
});
