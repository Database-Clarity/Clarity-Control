// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type Marks } from '@clarity/core/marks';
import { marksPage } from '../../../test/marksWire';
import { apiRequest } from '../../services/api';
import { useAuthStore } from '../../stores/auth';
import { MarkTypes } from './MarkTypes';
import { applyMarkEdit, type MarkEdit } from './optimistic';
import { useMarksStore } from './store';

vi.mock('../../services/api', () => ({ apiUrl: 'https://api.test', apiRequest: vi.fn() }));
vi.mock('../../services/session', () => ({ sessionToken: () => 'token' }));
const at = '2026-11-15T00:00:00Z';
const loaded: Marks = {
  types: [
    { id: 'x', label: 'Xray', colour: 'amber', by: 1, at },
    { id: 'y', label: 'Yankee', colour: 'amber', by: 1, at },
  ],
  entries: { 42: [{ type: 'y', note: 'Private', by: 2, at }] },
};
const limited = { roles: ['maintainer' as const] };
const notice = 'This mark type changed elsewhere.';
let root: Root;
let host: HTMLDivElement;
/** The marks on the server, which other people change too. */
let server: Marks;
let writes: MarkEdit[];
/** Set: reads wait for it, and then answer with the marks as they are. */
let gate: Promise<void> | undefined;
const button = (text: string) =>
  [...host.querySelectorAll('button')].find(
    (element) =>
      element.getAttribute('aria-label') === text || element.textContent?.trim() === text,
  );
const click = (text: string) => act(async () => button(text)!.click());
const colour = (value: string) =>
  act(async () => host.querySelector<HTMLInputElement>(`input[value=${value}]`)!.click());
const nameField = () => host.querySelector<HTMLInputElement>('form input:not([type])')!;
const name = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      nameField(),
      value,
    );
    nameField().dispatchEvent(new Event('input', { bubbles: true }));
  });
const settled = () =>
  act(async () => vi.waitFor(() => expect(useMarksStore.getState().saving).toBe(false)));
const type = (id: string) => server.types.find((item) => item.id === id);

/** Saves Xray, opens a form while the store reads the marks again, then lets that read answer. */
async function openDuringSave(name: string, meanwhile?: () => Promise<void>) {
  let release!: () => void;
  gate = new Promise((resolve) => (release = resolve));
  await click('Edit Xray');
  await colour('red');
  await click('Save type');
  await click(`Edit ${name}`);
  expect(host.querySelector('form')).not.toBeNull();
  await meanwhile?.();
  await act(async () => {
    gate = undefined;
    release();
  });
  await settled();
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  server = structuredClone(loaded);
  writes = [];
  gate = undefined;
  useAuthStore.setState({ user: { id: 1, login: 'alice', role: 'maintainer' }, token: 'token' });
  useMarksStore.getState().discard();
  useMarksStore.getState().accept(structuredClone(loaded));
  vi.mocked(apiRequest).mockImplementation(async (_path, init) => {
    await gate;
    if (init?.method !== 'PUT') return Response.json(marksPage(server));
    const { change } = JSON.parse(init.body as string) as { change: MarkEdit };
    const stamp = { by: 1, at };
    writes.push(change);
    const edit = { change, stamp, expected: undefined, onlyIfMissing: false };
    server = applyMarkEdit(server, edit) as Marks;
    return Response.json(stamp);
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<MarkTypes />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('A: keeps the form of another type that changed elsewhere, and never saves its older scope', async () => {
  type('y')!.scope = limited;
  await openDuringSave('Yankee', () => name('Yankee two'));
  expect(useMarksStore.getState().syncFailure).toBeNull();
  expect(host.textContent).toContain(notice);
  expect(nameField().value).toBe('Yankee two');
  expect(type('y')!.label).toBe('Yankee');
  expect(host.textContent).toContain('The name you typed is still here');
  // Save again is the decision: my name, and their scope.
  await click('Save type');
  await settled();
  expect(host.textContent).not.toContain(notice);
  expect(type('y')).toMatchObject({ label: 'Yankee two', colour: 'amber', scope: limited });
});
it('B: an untouched form follows its type, reopened before its own save was refused', async () => {
  type('x')!.scope = limited;
  await openDuringSave('Xray');
  expect(useMarksStore.getState().syncFailure?.message).toContain('changed elsewhere');
  await click('Discard changes');
  expect(host.textContent).toContain(notice);
  expect(writes).toEqual([]);
  await colour('green');
  await click('Save type');
  await settled();
  expect(type('x')).toMatchObject({ colour: 'green', scope: limited });
});
it('C: takes back a removal that was asked for another number of marks', async () => {
  server.entries[43] = [{ type: 'y', by: 2, at }];
  server.entries[44] = [{ type: 'y', by: 2, at }];
  await openDuringSave('Yankee', async () => {
    await name('Yankee two');
    await click('Remove type and its 1 mark');
    expect(host.textContent).toContain('its marks on 1 entry?');
  });
  expect(button('Remove type and marks')).toBeUndefined();
  expect(button('Remove type and its 3 marks')).toBeDefined();
  expect(nameField().value).toBe('Yankee two');
  expect(host.textContent).toContain('Confirm the removal again');
  expect(type('y')).toBeDefined();
});
it("keeps the form of a type opened again during one's own save", async () => {
  await openDuringSave('Xray');
  expect(host.textContent).not.toContain(notice);
  await colour('green');
  await click('Save type');
  await settled();
  expect(writes).toHaveLength(2);
  expect(type('x')!.colour).toBe('green');
});
it('keeps the form of a type removed elsewhere, cannot save it, and forgets it on sign-out', async () => {
  server.types.pop();
  server.entries = {};
  await openDuringSave('Yankee', () => name('Yankee two'));
  expect(nameField().value).toBe('Yankee two');
  expect(host.textContent).toContain('This mark type was removed elsewhere');
  expect((button('Save type') as HTMLButtonElement).disabled).toBe(true);
  expect(button('Remove type and its 0 marks')).toBeUndefined();
  const { user } = useAuthStore.getState();
  await act(async () => useAuthStore.setState({ user: null, token: null }));
  await act(async () => useAuthStore.setState({ user, token: 'token' }));
  await act(async () => useMarksStore.getState().accept(structuredClone(server)));
  expect(host.textContent).toContain('Xray');
  expect(host.textContent).not.toContain('elsewhere');
  expect(host.querySelector('form')).toBeNull();
});
/** One box of "Shown to" or "In languages". */
const tick = (legend: string, label: string) =>
  act(async () =>
    [...host.querySelectorAll('fieldset')]
      .filter((item) => item.querySelector(':scope > legend')?.textContent === legend)
      .flatMap((item) => [...item.querySelectorAll('label')])
      .find((item) => item.textContent?.trim() === label)!
      .querySelector('input')!
      .click(),
  );
it('takes back the languages picked here when the roles changed elsewhere, and keeps the name', async () => {
  type('y')!.scope = limited;
  await openDuringSave('Yankee', async () => {
    await name('Yankee two');
    await tick('In languages', 'All languages');
    await colour('green');
  });
  await click('Save type');
  await settled();
  expect(type('y')).toMatchObject({ label: 'Yankee two', colour: 'amber' });
  expect(type('y')!.scope).toEqual(limited);
});
it('a mark added elsewhere leaves the form as it is', async () => {
  server.entries[43] = [{ type: 'y', by: 2, at }];
  await openDuringSave('Yankee', () => colour('green'));
  expect(host.textContent).not.toContain('elsewhere');
  await click('Save type');
  await settled();
  expect(type('y')!.colour).toBe('green');
});
it('a refused save stays with Retry and Discard, and the form opens on the newest version', async () => {
  await click('Edit Yankee');
  await name('Yankee two');
  type('y')!.scope = { roles: ['maintainer', 'editor'] };
  await click('Save type');
  await settled();
  expect(host.querySelector('form')).toBeNull();
  type('y')!.scope = limited;
  await click('Retry mark changes');
  await settled();
  expect(host.querySelector('form')).toBeNull();
  await click('Discard changes');
  await click('Edit Yankee');
  await colour('red');
  await click('Save type');
  await settled();
  expect(type('y')).toMatchObject({ label: 'Yankee', colour: 'red', scope: limited });
});
it('sends no second save while one is on its way, and follows the type meanwhile', async () => {
  type('y')!.scope = limited;
  let sent!: () => void;
  const held = new Promise<void>((resolve) => (sent = resolve));
  const real = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (init?.method === 'PUT') await held;
    return real(path, init);
  });
  await click('Edit Xray');
  await click('Remove type and its 0 marks');
  await click('Remove type and marks');
  await click('Edit Yankee');
  await name('Yankee three');
  expect((button('Save type') as HTMLButtonElement).disabled).toBe(true);
  await act(async () => host.querySelector('form')!.requestSubmit());
  await act(async () => sent());
  await settled();
  expect(writes).toHaveLength(1);
  await click('Save type');
  await settled();
  expect(type('y')).toMatchObject({ label: 'Yankee three', scope: limited });
});
it('says nothing about a form that another account had open', async () => {
  await click('Edit Yankee');
  await name('Yankee two');
  await act(async () =>
    useAuthStore.setState({ user: { id: 2, login: 'bob', role: 'maintainer' }, token: 'token' }),
  );
  await act(async () => useMarksStore.getState().accept(structuredClone(server)));
  expect(host.textContent).not.toContain('elsewhere');
});
