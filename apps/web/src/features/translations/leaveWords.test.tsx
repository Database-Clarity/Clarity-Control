// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Link, Outlet, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as snippetsApi from '../../services/snippets';
import type { User } from '../../services/api';
import { useAuthStore } from '../../stores/auth';
import { type EditorData, useDataStore } from '../../stores/data';
import { useUnsavedWork } from '../../stores/leaveGuard';
import { LeaveGuard } from '../navigation/LeaveGuard';
import { TranslationsPage } from './TranslationsPage';

vi.mock('../../services/snippets', async (original) => ({
  ...(await original<typeof snippetsApi>()),
  getTeamSnippets: vi.fn(),
  getSnippetTranslations: vi.fn(),
  getLocalizedSnippets: vi.fn(),
}));

let host: HTMLDivElement;
let root: Root;
let router: ReturnType<typeof createMemoryRouter>;
const start = '/translations?lang=de&view=snippets';

const button = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button, a')].find((item) =>
    [item.getAttribute('aria-label'), item.textContent].some((text) => text?.startsWith(name)),
  );
const click = (name: string) =>
  act(async () => {
    const target = button(name);
    if (!target) throw new Error(`No control named ${name}`);
    target.click();
  });
const label = () =>
  [...document.querySelectorAll('label')].find((item) => item.textContent!.startsWith('Label'))
    ?.control as HTMLInputElement | undefined;
const dialog = () => document.querySelector('dialog')?.textContent;
const unloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubEnv('VITE_SCHEDULED_ENABLED', '1');
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.mocked(snippetsApi.getTeamSnippets).mockResolvedValue({
    team: { v: 1, snippets: [{ id: 'team:note', label: 'Editor note', template: '// note' }] },
  } as Awaited<ReturnType<typeof snippetsApi.getTeamSnippets>>);
  vi.mocked(snippetsApi.getSnippetTranslations).mockResolvedValue({ translations: {} });
  vi.mocked(snippetsApi.getLocalizedSnippets).mockResolvedValue({
    snippets: [],
    outdated: [],
    canManage: true,
  });
  useDataStore.setState({
    status: 'ready',
    data: {
      categories: [{ id: 'perks', label: 'Perks', group: 'Weapons', order: 1 }],
      items: {},
      aliases: {},
      bundle: {
        sourceCommit: 'abc',
        generatedAt: '2026-02-01T00:00:00Z',
        tooltips: {},
        permissions: { users: {} },
        pushed: {},
      },
    } as unknown as EditorData,
  });
  useAuthStore.setState({
    user: { id: 1, login: 'boss', role: 'maintainer' } as User,
    loading: false,
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  router = createMemoryRouter(
    [
      {
        element: (
          <>
            <LeaveGuard />
            <Link to="/other">Other page</Link>
            <Outlet />
          </>
        ),
        children: [
          { path: '/translations', element: <TranslationsPage /> },
          { path: '/other', element: <p>Other</p> },
        ],
      },
    ],
    { initialEntries: ['/translations?lang=de', start], initialIndex: 1 },
  );
  await act(async () => root.render(<RouterProvider router={router} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  useAuthStore.setState({ user: null, loading: false });
});

async function write() {
  if (!label()) await click('Translate Editor note');
  await act(async () => {
    const input = label()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Notiz');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('asks before another page, language, category, Back, or a reload drops snippet words', async () => {
  await click('Translate Editor note');
  expect(unloadAsks()).toBe(false);
  await write();
  expect(unloadAsks()).toBe(true);
  for (const leave of [
    () => click('Other page'),
    () => act(async () => void router.navigate('/translations?lang=fr&view=snippets')),
    () => act(async () => void router.navigate(-1)),
  ]) {
    await leave();
    expect(dialog()).toContain('unsaved changes to the German words for “Editor note”');
    await click('Stay');
    expect(label()?.value).toBe('Notiz');
  }
  // The view that is open already: nothing is left, so nothing is asked.
  await click('Snippet words');
  expect(dialog()).toBeUndefined();
  await click('Other page');
  await click('Leave and discard');
  expect(router.state.location.pathname).toBe('/other');
  expect(useUnsavedWork.getState().work).toBeNull();
  expect(unloadAsks()).toBe(false);
});

it('does nothing when the tab that is already shown is pressed on a phone', async () => {
  await act(async () => root.unmount());
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  // List is the remembered tab, and the address names none.
  vi.stubGlobal('localStorage', { getItem: () => 'list', setItem: () => {} });
  root = createRoot(host);
  await act(async () => root.render(<RouterProvider router={router} />));
  await write();
  await click('List');
  expect(dialog()).toBeUndefined();
  expect(label()?.value).toBe('Notiz');
  for (const leave of ['Progress', 'Other page']) {
    await click(leave);
    expect(dialog()).toContain('unsaved changes to the German words for “Editor note”');
    await click('Stay');
    expect(label()?.value).toBe('Notiz');
  }
});

it.each(['', '&tab=progress'])(
  'keeps the words when the window gets narrow while Progress was the tab (address: %s)',
  async (tab) => {
    await act(async () => root.unmount());
    let narrow = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return narrow;
      },
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    }));
    let stored = 'progress';
    vi.stubGlobal('localStorage', {
      getItem: () => stored,
      setItem: (_: string, value: string) => (stored = value),
    });
    root = createRoot(host);
    await act(async () => root.render(<RouterProvider router={router} />));
    await act(async () => void router.navigate(start + tab));
    await write();
    narrow = true;
    await act(async () => listeners.forEach((listener) => listener()));
    expect(label()?.value).toBe('Notiz');
    await click('Progress');
    expect(dialog()).toContain('unsaved changes to the German words for “Editor note”');
    // Typing never makes List the remembered tab.
    expect(stored).toBe('progress');
    await click('Discard changes');
    expect(label()).toBeUndefined();
    expect(button('Progress')?.getAttribute('aria-pressed')).toBe('true');
  },
);

it('asks before the switch to Upcoming, which keeps the address', async () => {
  await write();
  await click('Upcoming');
  expect(dialog()).toContain('Discard unsaved changes?');
  await click('Keep editing');
  expect(label()?.value).toBe('Notiz');
  await click('Upcoming');
  await click('Discard changes');
  expect(label()).toBeUndefined();
  expect(useUnsavedWork.getState().work).toBeNull();
});
