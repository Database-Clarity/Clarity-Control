// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from '../../services/snippets';
import type { User } from '../../services/api';
import { useAuthStore } from '../../stores/auth';
import { lostBySignOut, useUnsavedWork } from '../../stores/leaveGuard';
import { MySnippets } from './MySnippets';

vi.mock('../../services/snippets', async (original) => ({
  ...(await original<typeof api>()),
  getPersonalSnippets: vi.fn(),
  savePersonalSnippet: vi.fn(),
}));
vi.mock('../editor/suggest/custom', async (original) => ({
  ...(await original<typeof import('../editor/suggest/custom')>()),
  invalidateSnippetCatalogue: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
const mine = { id: 'me:1', label: 'Mine', template: 'Text one' };
const stored = (...snippets: (typeof mine)[]) =>
  vi.mocked(api.getPersonalSnippets).mockResolvedValue({
    snippets: snippets.map((snippet) => ({ snippet, revision: 'r1' })),
  } as unknown as Awaited<ReturnType<typeof api.getPersonalSnippets>>);
const signIn = (id: number) =>
  useAuthStore.setState({ user: { id, login: `u${id}`, role: 'editor' } as User });
/** Settings mounts its content on opening and drops it on closing. */
const open = () =>
  act(async () => {
    root = createRoot(host);
    root.render(<MySnippets />);
  });
const close = () => act(async () => root.unmount());
const button = (name: string) =>
  [...host.querySelectorAll('button')].find(
    (item) => item.getAttribute('aria-label') === name || item.textContent === name,
  );
const click = (name: string) => act(async () => button(name)!.click());
const area = () => host.querySelector('textarea');
const write = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      area(),
      value,
    );
    area()!.dispatchEvent(new Event('input', { bubbles: true }));
  });

beforeEach(async () => {
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  signIn(1);
  stored(mine);
  host = document.createElement('div');
  document.body.append(host);
  await open();
});
afterEach(async () => {
  if (button('Cancel')) await click('Cancel');
  await close();
  host.remove();
});

it('keeps a half-written snippet while Settings is closed, for the same account only', async () => {
  await click('New snippet');
  await write('Half written');
  await close();
  await open();
  expect(area()?.value).toBe('Half written');
  // Reopening Settings does not jump into the form.
  expect(host.contains(document.activeElement)).toBe(false);
  await close();
  signIn(2);
  await open();
  expect(area()).toBeNull();
  await close();
  signIn(1);
  await open();
  expect(area()).toBeNull();
});
it('forgets the text after Cancel or a save', async () => {
  await click('New snippet');
  await write('Half written');
  await click('Cancel');
  await close();
  await open();
  expect(area()).toBeNull();
  await click('Edit Mine');
  await write('Text two');
  vi.mocked(api.savePersonalSnippet).mockResolvedValue({
    snippet: { ...mine, template: 'Text two' },
    revision: 'r2',
  } as Awaited<ReturnType<typeof api.savePersonalSnippet>>);
  await click('Save changes');
  await close();
  await open();
  expect(area()).toBeNull();
});
it('forgets the text when Settings closes while it is being saved', async () => {
  let done!: () => void;
  vi.mocked(api.savePersonalSnippet).mockReturnValue(
    new Promise((resolve) => {
      done = () =>
        resolve({ snippet: { ...mine, template: 'Text two' }, revision: 'r2' } as Awaited<
          ReturnType<typeof api.savePersonalSnippet>
        >);
    }),
  );
  await click('Edit Mine');
  await write('Text two');
  await click('Save changes');
  await close();
  await act(async () => done());
  await open();
  expect(area()).toBeNull();
});
it('never saves kept text over a snippet that changed or went meanwhile', async () => {
  for (const meanwhile of [[{ ...mine, template: 'Elsewhere' }], []]) {
    stored(mine);
    await close();
    await open();
    await click('Edit Mine');
    await write('My text');
    await close();
    stored(...meanwhile);
    await open();
    expect(area()?.value).toBe('My text');
    await click('Save changes');
    expect(api.savePersonalSnippet).not.toHaveBeenCalled();
    expect(host.querySelector('[role=alert]')?.textContent).toContain('changed somewhere else');
    expect(area()?.value).toBe('My text');
    await click('Cancel');
  }
});
it('asks before another snippet or a new one drops the text', async () => {
  stored(mine, { id: 'me:2', label: 'Other', template: 'Other text' });
  await close();
  await open();
  await click('Edit Mine');
  await write('My text');
  for (const other of ['Edit Other', 'New snippet']) {
    await click(other);
    expect(host.querySelector('dialog')).not.toBeNull();
    await click('Keep editingEnter');
    expect(area()?.value).toBe('My text');
  }
  await click('Edit Other');
  await click('Discard changes');
  expect(area()?.value).toBe('Other text');
});
it('the browser asks before a reload loses the text, also while Settings is closed', async () => {
  const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  await click('Edit Mine');
  expect(asks()).toBe(false);
  await write('My text');
  expect(asks()).toBe(true);
  await close();
  expect(asks()).toBe(true);
  await open();
  await click('Cancel');
  expect(asks()).toBe(false);
});
it('Reload after a conflict keeps the text and shows the newer version', async () => {
  const newer = { ...mine, template: 'Elsewhere' };
  vi.mocked(api.savePersonalSnippet).mockRejectedValueOnce(new api.SnippetConflictError(null));
  await click('Edit Mine');
  await write('My text');
  await click('Save changes');
  // A failed read keeps the form too.
  vi.mocked(api.getPersonalSnippets).mockRejectedValueOnce(new Error('Offline'));
  await click('Reload');
  expect(area()?.value).toBe('My text');
  vi.mocked(api.getPersonalSnippets).mockResolvedValue({
    snippets: [{ snippet: newer, revision: 'r2' }],
  } as unknown as Awaited<ReturnType<typeof api.getPersonalSnippets>>);
  await click('Reload');
  expect(area()?.value).toBe('My text');
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Elsewhere');
  expect(api.savePersonalSnippet).toHaveBeenCalledTimes(1);
  // Save again is the decision, against the version that was shown.
  vi.mocked(api.savePersonalSnippet).mockResolvedValueOnce({
    snippet: { ...mine, template: 'My text' },
    revision: 'r3',
  } as Awaited<ReturnType<typeof api.savePersonalSnippet>>);
  await click('Save changes');
  expect(api.savePersonalSnippet).toHaveBeenLastCalledWith(
    'me:1',
    { ...mine, template: 'My text' },
    'r2',
  );
  expect(area()).toBeNull();
});
it('Reload after a refused removal keeps the open form of another snippet', async () => {
  stored(mine, { id: 'me:2', label: 'Other', template: 'Other text' });
  await close();
  await open();
  await click('Edit Mine');
  await write('My text');
  vi.mocked(api.savePersonalSnippet).mockRejectedValueOnce(new api.SnippetConflictError(null));
  await click('Delete Other');
  await click('Delete “Other”');
  await click('Reload');
  expect(area()?.value).toBe('My text');
  expect(host.querySelector('[role=alert]')).toBeNull();
});
it('signing out names the text kept while Settings is closed, and drops it', async () => {
  await click('Edit Mine');
  await write('My text');
  await close();
  expect(lostBySignOut()).toContain('the snippet “Mine”');
  act(() => useUnsavedWork.getState().kept!.drop());
  expect(lostBySignOut()).toBe('');
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
  await open();
  expect(area()).toBeNull();
});
it('keeps the newer version in sight as long as the form is open', async () => {
  const other = { id: 'me:2', label: 'Other', template: 'Other text' };
  stored(mine, other);
  await close();
  await open();
  await click('Edit Mine');
  await write('My text');
  vi.mocked(api.savePersonalSnippet).mockRejectedValueOnce(new api.SnippetConflictError(null));
  await click('Save changes');
  stored({ ...mine, template: 'Elsewhere' }, other);
  await click('Reload');
  await click('Delete Other');
  await click('Keep');
  expect(host.querySelector('form')?.textContent).toContain('Elsewhere');
  // A Reload for another row found nothing new about this one.
  vi.mocked(api.savePersonalSnippet).mockRejectedValueOnce(new api.SnippetConflictError(null));
  await click('Delete Other');
  await click('Delete “Other”');
  await click('Reload');
  expect(host.querySelector('form')?.textContent).toContain('Elsewhere');
  await close();
  await open();
  expect(area()?.value).toBe('My text');
  expect(host.querySelector('form')?.textContent).toContain('Elsewhere');
  vi.mocked(api.savePersonalSnippet).mockRejectedValueOnce(new api.SnippetConflictError(null));
  await click('Save changes');
  stored(other);
  await click('Reload');
  expect(area()?.value).toBe('My text');
  expect(host.textContent).toContain('was deleted somewhere else');
  expect(host.querySelector('form')?.textContent).not.toContain('Elsewhere');
});
