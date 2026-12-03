// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Link, Outlet, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Permissions } from '@clarity/core';
import * as permissionsApi from '../../services/permissions';
import { useAuthStore } from '../../stores/auth';
import type { User } from '../../services/api';
import { PreviewLeaveGuard } from '../navigation/PreviewLeaveGuard';
import { AdminPage } from './AdminPage';

vi.mock('../../services/api', async (original) => ({
  ...(await original<typeof import('../../services/api')>()),
  apiUrl: 'https://api.test',
}));
vi.mock('../../services/permissions', async (original) => ({
  ...(await original<typeof permissionsApi>()),
  getPermissions: vi.fn(),
  putPermissions: vi.fn(),
  resolveGitHubLogin: vi.fn(),
}));
vi.mock('../queue/WorklistsMenu', () => ({ WorklistsManager: () => <p>My lists</p> }));

const team: Permissions = {
  users: {
    1: { login: 'boss', role: 'maintainer' },
    2: { login: 'ed', role: 'editor', languages: ['de'] },
    3: { login: 'gerda', role: 'translator', languages: ['de'], manages: ['de'] },
  },
};
let host: HTMLDivElement;
let root: Root;
let router: ReturnType<typeof createMemoryRouter>;

function Shell() {
  return (
    <>
      <PreviewLeaveGuard />
      <Link to="/translations">Translations</Link>
      <Outlet />
    </>
  );
}
async function mount(path = '/management') {
  router = createMemoryRouter(
    [
      {
        element: <Shell />,
        children: [
          { path: '/management/:section?', element: <AdminPage /> },
          { path: '/translations', element: <p>Translations page</p> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  await act(async () => root.render(<RouterProvider router={router} />));
}
const all = () => [...document.querySelectorAll<HTMLElement>('button, a, input')];
const named = (name: string) =>
  all().find(
    (element) =>
      element.getAttribute('aria-label') === name ||
      element.textContent?.replace(/(Enter|Esc)$/, '') === name,
  );
const click = (name: string) =>
  act(async () => {
    const element = named(name);
    if (!element) throw new Error(`No control named ${name}`);
    element.click();
  });
const status = () => host.querySelector('[role=status]')?.textContent;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.mocked(permissionsApi.getPermissions).mockResolvedValue({
    permissions: team,
    revision: 'a'.repeat(40),
  });
  useAuthStore.setState({
    user: { id: 1, login: 'boss', role: 'maintainer' } as User,
    loading: false,
    load: async () => {},
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe('Management', () => {
  it('filters the team by role and language, with counts from the document', async () => {
    await mount();
    const filters = host.querySelector('[aria-label="Filter the team"]')!;
    const row = (label: string) =>
      [...filters.querySelectorAll('button')].find(
        (button) => button.querySelector('span')?.textContent === label,
      )!;
    expect(row('Everyone').textContent).toContain('3');
    // German: one manager, two people (the editor who may edit it and the translator).
    expect([...row('German').querySelectorAll('span')].map((span) => span.textContent)).toEqual([
      'German',
      '1',
      '2',
    ]);
    await act(async () => row('Translators').click());
    expect([...host.querySelectorAll('[role=row] a')].map((link) => link.textContent)).toEqual([
      'gerda',
    ]);
    expect(host.textContent).toContain('German');
  });

  it('stages edits across Team and Worklists, saves them together, and asks before leaving', async () => {
    vi.mocked(permissionsApi.putPermissions).mockImplementation(async (permissions) => ({
      permissions,
      revision: 'b'.repeat(40),
    }));
    await mount('/management/team');
    expect(status()).toBe('No unsaved changes');
    await click('Edit ed');
    await click('Trial editor');
    expect(status()).toBe('1 unsaved change');
    expect(host.textContent).toContain('Edited');
    await click('Done');
    // Another section keeps the draft (no prompt).
    await click('Worklists');
    expect(router.state.location.pathname).toBe('/management/worklists');
    await click('Compendium parity: Trial editors');
    expect(status()).toBe('2 unsaved changes');
    // Leaving Management asks first; Stay keeps everything.
    await click('Translations');
    expect(document.querySelector('dialog')?.textContent).toContain('2 unsaved permission changes');
    await click('Stay');
    expect(router.state.location.pathname).toBe('/management/worklists');
    expect(status()).toBe('2 unsaved changes');
    await click('Save permissions');
    expect(permissionsApi.putPermissions).toHaveBeenCalledWith(
      {
        users: { ...team.users, 2: { login: 'ed', role: 'trial' } },
        worklists: { drafts: ['editor'], parity: ['editor', 'trial'] },
      },
      'a'.repeat(40),
      // An older Worker sends no AI grants: the save sends none and the stored ones stay.
      undefined,
    );
    expect(named('ed: AI drafting')).toBeUndefined();
    expect(status()).toBe('Permissions saved.');
    // Saved: leaving no longer asks.
    await click('Translations');
    expect(router.state.location.pathname).toBe('/translations');
  });

  it('ticks AI drafting per person and saves the grants with their revision', async () => {
    vi.mocked(permissionsApi.getPermissions).mockResolvedValue({
      permissions: team,
      revision: 'a'.repeat(40),
      ai: { revision: 'c'.repeat(40), users: { 3: 'own-key' } },
    });
    vi.mocked(permissionsApi.putPermissions).mockImplementation(async (permissions, _, ai) => ({
      permissions,
      revision: 'b'.repeat(40),
      ai: { revision: 'd'.repeat(40), users: ai!.users },
    }));
    await mount('/management/team');
    await click('Edit boss');
    const boss = named('boss: AI drafting') as HTMLInputElement;
    expect(boss.checked).toBe(true);
    expect(boss.disabled).toBe(true);
    await click('Done');
    await click('Edit ed');
    expect((named('ed: AI drafting') as HTMLInputElement).checked).toBe(false);
    await click('ed: AI drafting');
    expect(status()).toBe('1 unsaved change');
    expect(host.textContent).toContain('Edited');
    await click('ed: AI drafting');
    expect(status()).toBe('No unsaved changes');
    await click('ed: AI drafting');
    await click('Done');
    // Unticking gerda and making ed a maintainer: maintainers are never listed.
    await click('Edit gerda');
    await click('gerda: AI drafting');
    await click('Done');
    expect(status()).toBe('2 unsaved changes');
    await click('Save permissions');
    expect(permissionsApi.putPermissions).toHaveBeenCalledWith(team, 'a'.repeat(40), {
      revision: 'c'.repeat(40),
      users: { 2: 'own-key' },
    });
    expect(status()).toBe('Permissions saved.');
  });

  it('discards on Leave and discard', async () => {
    await mount('/management/team');
    await click('Edit ed');
    await click('Remove from team');
    expect(host.textContent).toContain('Removed');
    await click('Translations');
    await click('Leave and discard');
    expect(router.state.location.pathname).toBe('/translations');
  });

  it('adds a person with an explicit role, the chosen language translator preselected', async () => {
    vi.mocked(permissionsApi.resolveGitHubLogin).mockResolvedValue({ id: 9, login: 'Neu' });
    await mount('/management/team');
    await act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Filter the team"] button')]
        .find((button) => button.querySelector('span')?.textContent === 'German')!
        .click(),
    );
    await click('Add person');
    const login = document.querySelector<HTMLInputElement>('input[aria-label="GitHub login"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(login, 'Neu');
      login.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(named('Translator · German')?.getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      login.form!.requestSubmit();
    });
    expect(host.textContent).toContain('New');
    expect(status()).toBe('1 unsaved change');
    // The new person's editor is open, as a German translator.
    expect(
      document.querySelector<HTMLInputElement>('input[aria-label="Neu: German"]')?.checked,
    ).toBe(true);
  });
});
