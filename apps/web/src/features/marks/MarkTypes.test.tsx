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
const notice = 'This mark type changed elsewhere. Your changes are still in the form';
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
  // Save again is the decision: my name, and their scope, which nobody changed here.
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
  expect(host.textContent).toContain(notice);
  expect(type('y')).toBeDefined();
});
it('opens the form again with its words when the save is refused', async () => {
  await click('Edit Yankee');
  await name('Yankee two');
  // Changed on the server only: this page finds out as it saves.
  type('y')!.scope = limited;
  await click('Save type');
  await settled();
  expect(writes).toEqual([]);
  expect(nameField().value).toBe('Yankee two');
  await click('Discard changes');
  expect(nameField().value).toBe('Yankee two');
  await click('Save type');
  await settled();
  expect(type('y')).toMatchObject({ label: 'Yankee two', scope: limited });
  expect(host.querySelector('form')).toBeNull();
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
it('follows the roles somebody else chose when only the languages were changed here', async () => {
  type('y')!.scope = limited;
  await openDuringSave('Yankee', () => tick('In languages', 'All languages'));
  await click('Save type');
  await settled();
  expect(type('y')!.scope?.roles).toEqual(['maintainer']);
  expect(type('y')!.scope?.languages).toBeDefined();
});
it('follows the newer roles after a refused save, too', async () => {
  await click('Edit Yankee');
  await tick('In languages', 'All languages');
  type('y')!.scope = limited;
  await click('Save type');
  await settled();
  await click('Discard changes');
  await click('Save type');
  await settled();
  expect(type('y')!.scope?.roles).toEqual(['maintainer']);
  expect(type('y')!.scope?.languages).toBeDefined();
});
it('keeps the words while Retry fails, and closes once it works', async () => {
  const online = vi.mocked(apiRequest).getMockImplementation()!;
  await click('Edit Yankee');
  await name('Yankee two');
  vi.mocked(apiRequest).mockRejectedValue(new Error('Offline'));
  await click('Save type');
  await settled();
  for (let turn = 0; turn < 2; turn++) {
    await click('Retry mark changes');
    await settled();
    expect(nameField().value).toBe('Yankee two');
    expect(host.textContent).not.toContain(notice);
  }
  vi.mocked(apiRequest).mockImplementation(online);
  await click('Retry mark changes');
  await settled();
  expect(type('y')!.label).toBe('Yankee two');
  expect(host.textContent).not.toContain(notice);
  expect(host.querySelector('form')).toBeNull();
});
it.each([true, false])(
  'keeps the words of two saves in a row when they are refused (second one sent: %s)',
  async (send) => {
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    await click('Edit Yankee');
    await name('Yankee two');
    type('y')!.scope = limited;
    await click('Save type');
    await click('Edit Yankee two');
    await colour('red');
    if (send) await click('Save type');
    await act(async () => {
      gate = undefined;
      release();
    });
    await settled();
    expect(nameField().value).toBe('Yankee two');
    await click('Discard changes');
    await click('Save type');
    await settled();
    expect(type('y')).toMatchObject({ label: 'Yankee two', colour: 'red', scope: limited });
  },
);
const editors = { roles: ['maintainer' as const, 'editor' as const] };
it('follows a second change elsewhere after a refused Retry', async () => {
  await click('Edit Yankee');
  await name('Yankee two');
  type('y')!.scope = editors;
  await click('Save type');
  await settled();
  type('y')!.scope = limited;
  await click('Retry mark changes');
  await settled();
  await click('Discard changes');
  await click('Save type');
  await settled();
  expect(type('y')).toMatchObject({ label: 'Yankee two', scope: limited });
});
it('follows a type saved earlier while the removal of another one is sent', async () => {
  await click('Edit Yankee');
  await name('Yankee two');
  await click('Save type');
  await settled();
  type('y')!.scope = limited;
  let read!: () => void;
  gate = new Promise((resolve) => (read = resolve));
  await click('Edit Xray');
  await click('Remove type and its 0 marks');
  await click('Remove type and marks');
  await click('Edit Yankee two');
  await name('Yankee three');
  let sent!: () => void;
  const held = new Promise<void>((resolve) => (sent = resolve));
  const real = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (init?.method === 'PUT') await held;
    return real(path, init);
  });
  await act(async () => {
    gate = undefined;
    read();
  });
  await click('Save type');
  await act(async () => sent());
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
it('closes after a Retry that works, also when the name ended in a space', async () => {
  const online = vi.mocked(apiRequest).getMockImplementation()!;
  await click('Edit Yankee');
  await name('Yankee two ');
  vi.mocked(apiRequest).mockRejectedValue(new Error('Offline'));
  await click('Save type');
  await settled();
  vi.mocked(apiRequest).mockImplementation(online);
  await click('Retry mark changes');
  await settled();
  expect(type('y')!.label).toBe('Yankee two');
  expect(host.querySelector('form')).toBeNull();
  expect(host.textContent).not.toContain('elsewhere');
});
