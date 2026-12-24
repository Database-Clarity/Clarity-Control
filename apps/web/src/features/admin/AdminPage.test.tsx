// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Link, Outlet, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Permissions } from '@clarity/core';
import * as permissionsApi from '../../services/permissions';
import * as snippetsApi from '../../services/snippets';
import { useAuthStore } from '../../stores/auth';
import { askBeforeSignOut, useUnsavedWork } from '../../stores/leaveGuard';
import { useMarksStore } from '../marks/store';
import type { User } from '../../services/api';
import { LeaveGuard } from '../navigation/LeaveGuard';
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
vi.mock('../../services/snippets', async (original) => ({
  ...(await original<typeof snippetsApi>()),
  getTeamSnippets: vi.fn(),
  getPersonalSnippets: vi.fn(),
  getSnippetTranslations: vi.fn(),
  getLocalizedSnippets: vi.fn(),
  saveSnippetTranslation: vi.fn(),
  saveTeamSnippet: vi.fn(),
}));
vi.mock('../editor/suggest/custom', async (original) => ({
  ...(await original<typeof import('../editor/suggest/custom')>()),
  invalidateSnippetCatalogue: vi.fn(),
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
      <LeaveGuard />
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
const field = (label: string) =>
  [...document.querySelectorAll('label')].find((item) => item.textContent!.startsWith(label))!
    .control as HTMLInputElement;
async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function choose(label: string, value: string) {
  const select = document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
const dialog = () => document.querySelector('dialog');
const path = () => router.state.location.pathname;
/** The prompt a tab close or reload gets. */
const unloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const media = (matching: (query: string) => boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: matching(query),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
const people = () => [...host.querySelectorAll('[role=row] a')].map((link) => link.textContent);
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
  vi.mocked(snippetsApi.getTeamSnippets).mockResolvedValue({
    team: {
      v: 1,
      snippets: [
        { id: 'team:note', label: 'Editor note', template: '// note' },
        { id: 'team:refill', label: 'Refills', template: 'Refills ammo' },
      ],
    },
  } as Awaited<ReturnType<typeof snippetsApi.getTeamSnippets>>);
  vi.mocked(snippetsApi.getPersonalSnippets).mockResolvedValue({
    snippets: [],
  } as unknown as Awaited<ReturnType<typeof snippetsApi.getPersonalSnippets>>);
  vi.mocked(snippetsApi.getSnippetTranslations).mockResolvedValue({ translations: {} });
  vi.mocked(snippetsApi.getLocalizedSnippets).mockResolvedValue({
    snippets: [],
    outdated: [],
    canManage: true,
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
  vi.unstubAllGlobals();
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

describe('Unsaved work in Management', () => {
  const at = '2026-11-15T00:00:00Z';
  const marks = () =>
    act(async () =>
      useMarksStore.getState().accept({
        types: [
          { id: 'x', label: 'Xray', colour: 'amber', by: 1, at },
          { id: 'y', label: 'Yankee', colour: 'amber', by: 1, at },
        ],
        entries: {},
      }),
    );

  it('Marks asks before another section, another page, another type, or closing drops a form', async () => {
    await mount('/management/marks');
    await marks();
    await click('Edit Xray');
    // An untouched form asks nothing.
    expect(unloadAsks()).toBe(false);
    await click('Edit Yankee');
    expect(dialog()).toBeNull();
    await click('Edit Xray');
    await type(field('Name'), 'Xray two');
    expect(unloadAsks()).toBe(true);

    for (const leave of ['Snippets', 'Translations']) {
      await click(leave);
      expect(dialog()?.textContent).toContain('unsaved changes to the mark type “Xray”');
      await click('Stay');
      expect(path()).toBe('/management/marks');
    }
    for (const leave of ['Edit Yankee', 'Edit Xray', 'New mark type']) {
      await click(leave);
      expect(dialog()?.textContent).toContain('unsaved changes to the mark type “Xray”');
      await click('Keep editing');
      expect(dialog()).toBeNull();
      expect(field('Name').value).toBe('Xray two');
    }
    await click('Edit Yankee');
    await click('Discard changes');
    expect(field('Name').value).toBe('Yankee');
    expect(document.activeElement).toBe(field('Name'));
    expect(unloadAsks()).toBe(false);
    await click('Snippets');
    expect(path()).toBe('/management/snippets');
  });

  it('keeps the permission changes guarded when a form in another section is left', async () => {
    await mount('/management/team');
    await click('Edit ed');
    await click('Trial editor');
    await click('Done');
    await click('Marks');
    await marks();
    await click('New mark type');
    await type(field('Name'), 'Zulu');
    // Another section keeps the permission changes, so only the form is named.
    await click('Snippets');
    expect(dialog()?.textContent).toContain('You have unsaved changes to a new mark type.');
    await click('Stay');
    await click('Translations');
    expect(dialog()?.textContent).toContain(
      '1 unsaved permission change and unsaved changes to a new mark type',
    );
    await click('Stay');
    await click('Snippets');
    await click('Leave and discard');
    expect(path()).toBe('/management/snippets');
    await click('Translations');
    expect(dialog()?.textContent).toContain('You have 1 unsaved permission change.');
    await click('Stay');
    await click('Team');
    expect(status()).toBe('1 unsaved change');
  });

  it('Snippets asks before another section, other words, or a new snippet drops a form', async () => {
    await mount('/management/snippets');
    await click('Edit Editor note');
    await type(field('Text'), '// changed');
    expect(unloadAsks()).toBe(true);
    await click('Marks');
    expect(dialog()?.textContent).toContain('unsaved changes to the snippet “Editor note”');
    await click('Stay');
    await choose('Words', 'de');
    expect(dialog()).not.toBeNull();
    await click('Keep editing');
    await click('New snippet');
    expect(dialog()).not.toBeNull();
    await click('Keep editing');
    expect(field('Text').value).toBe('// changed');

    await choose('Words', 'de');
    await click('Discard changes');
    expect(host.textContent).toContain('While translating into German');
    await click('Translate Editor note');
    await type(field('Label'), 'Notiz');
    expect(unloadAsks()).toBe(true);
    for (const leave of [() => choose('Words', 'en'), () => click('Translate Refills')]) {
      await leave();
      expect(dialog()?.textContent).toContain('the German words for “Editor note”');
      await click('Keep editing');
      expect(field('Label').value).toBe('Notiz');
    }
    await click('Translations');
    await click('Leave and discard');
    expect(path()).toBe('/translations');
    expect(useUnsavedWork.getState().work).toBeNull();
    expect(unloadAsks()).toBe(false);
  });

  it('removing the words of another snippet keeps the translation being typed', async () => {
    vi.mocked(snippetsApi.getSnippetTranslations).mockResolvedValue({
      translations: {
        'team:refill': { label: 'Nachladen', keywords: '', template: 'x', enHash: '0'.repeat(64) },
      },
    });
    vi.mocked(snippetsApi.saveSnippetTranslation).mockResolvedValue({
      translations: {
        'team:note': { label: 'Theirs', keywords: '', template: '// x', enHash: '0'.repeat(64) },
      },
    });
    await mount('/management/snippets');
    await choose('Words', 'de');
    await click('Translate Editor note');
    await type(field('Label'), 'Notiz');
    await click('Remove the German words for Refills');
    await click('Remove translation');
    expect(field('Label').value).toBe('Notiz');
    // The removal also brought words somebody else saved here: the save still names what the form
    // was opened on, so the server refuses it instead of losing theirs.
    await click('Save translation');
    await vi.waitFor(() => expect(snippetsApi.saveSnippetTranslation).toHaveBeenCalledTimes(2));
    expect(vi.mocked(snippetsApi.saveSnippetTranslation).mock.lastCall![1]).toMatchObject({
      id: 'team:note',
      base: null,
    });
  });

  it('searching snippets keeps the form in edit, says why Edit is grey, and counts one snippet', async () => {
    await mount('/management/snippets');
    await type(named('Search snippets') as HTMLInputElement, 'refills');
    expect(host.textContent).toContain('Label · 1 snippet');
    expect(host.textContent).not.toContain('1 snippets');
    await type(named('Search snippets') as HTMLInputElement, '');
    await click('Edit Editor note');
    await type(field('Text'), '// changed');
    await type(named('Search snippets') as HTMLInputElement, 'refills');
    expect(field('Text').value).toBe('// changed');
    const other = named('Edit Refills') as HTMLButtonElement;
    expect(other.disabled).toBe(true);
    expect(other.title).toBe('Save or cancel the open snippet first');
    await click('Cancel');
    await choose('Words', 'de');
    await type(named('Search snippets') as HTMLInputElement, '');
    await click('Translate Editor note');
    await type(field('Label'), 'Notiz');
    await type(named('Search snippets') as HTMLInputElement, 'refills');
    expect(field('Label').value).toBe('Notiz');
  });

  it('refreshing the sign-in keeps an open form', async () => {
    await mount('/management/snippets');
    await click('Edit Editor note');
    await type(field('Text'), '// changed');
    await act(async () => useAuthStore.setState({ loading: true }));
    await act(async () => useAuthStore.setState({ loading: false }));
    expect(field('Text').value).toBe('// changed');
  });

  it('takes no permission edits while a save is on its way', async () => {
    let refuse!: () => void;
    vi.mocked(permissionsApi.putPermissions).mockReturnValue(
      new Promise((_, reject) => (refuse = () => reject(new Error('Offline')))),
    );
    await mount('/management/team');
    await click('Edit ed');
    await click('Trial editor');
    // Saved from the keyboard with the editor still open.
    await click('Save permissions');
    expect(named('Trial editor')).toBeUndefined();
    expect((named('Edit gerda') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => refuse());
    expect((named('Edit gerda') as HTMLButtonElement).disabled).toBe(false);
    expect(status()).toBe('1 unsaved change');
  });

  it('closes the question when the form is saved meanwhile', async () => {
    let done!: () => void;
    vi.mocked(snippetsApi.saveTeamSnippet).mockReturnValue(
      new Promise((resolve) => {
        done = () =>
          resolve({ team: { v: 1, snippets: [] } } as unknown as Awaited<
            ReturnType<typeof snippetsApi.saveTeamSnippet>
          >);
      }),
    );
    await mount('/management/snippets');
    await click('Edit Editor note');
    await type(field('Text'), '// changed');
    await click('Save changes');
    await choose('Words', 'de');
    expect(dialog()).not.toBeNull();
    await act(async () => done());
    expect(dialog()).toBeNull();
    expect(document.querySelector('textarea')).toBeNull();
  });

  const conflict = () => new snippetsApi.SnippetConflictError(null as never);
  const teamOf = (...snippets: { id: string; label: string; template: string }[]) =>
    ({ team: { v: 1, snippets } }) as Awaited<ReturnType<typeof snippetsApi.getTeamSnippets>>;
  const note = { id: 'team:note', label: 'Editor note', template: '// note' };
  const alerts = () =>
    [...document.querySelectorAll('[role=alert]')].map((item) => item.textContent).join(' ');

  it('says in the form, by its buttons, that a snippet was not saved', async () => {
    vi.mocked(snippetsApi.saveTeamSnippet).mockRejectedValue(new Error('Not today'));
    await mount('/management/snippets');
    await click('Edit Editor note');
    await type(field('Text'), '// changed');
    await click('Save changes');
    const alert = document.querySelector('[role=alert]');
    expect(alert?.textContent).toContain('Not today');
    expect(document.querySelector('form [role=alert] + div [data-save]')).not.toBeNull();
    // The list's own actions still answer above the list.
    await click('Add the starter snippets');
    expect(alerts()).toContain('Not today');
    expect(document.querySelector('form [role=alert]')).toBeNull();
    // Closed, the form takes its message along.
    await click('Save changes');
    await click('Cancel');
    expect(document.querySelector('[role=alert]')).toBeNull();
  });

  it('Reload after a snippet conflict keeps the text and shows the newer version', async () => {
    vi.mocked(snippetsApi.saveTeamSnippet).mockRejectedValue(conflict());
    await mount('/management/snippets');
    await click('Edit Editor note');
    await type(field('Text'), '// changed');
    await click('Save changes');
    const newer = { ...note, template: '// theirs' };
    vi.mocked(snippetsApi.getTeamSnippets).mockResolvedValue(teamOf(newer));
    await click('Reload');
    expect(field('Text').value).toBe('// changed');
    expect(alerts()).toContain('// theirs');
    expect(unloadAsks()).toBe(true);
    expect(snippetsApi.saveTeamSnippet).toHaveBeenCalledTimes(1);
    await click('Save changes');
    expect(snippetsApi.saveTeamSnippet).toHaveBeenLastCalledWith({
      id: note.id,
      base: newer,
      next: { ...note, template: '// changed' },
    });
  });

  it('a form nobody typed in shows the newer version after Reload', async () => {
    vi.mocked(snippetsApi.saveTeamSnippet).mockRejectedValue(conflict());
    await mount('/management/snippets');
    await click('Edit Editor note');
    await click('Delete snippet');
    await click('Delete “Editor note”');
    vi.mocked(snippetsApi.getTeamSnippets).mockResolvedValue(
      teamOf({ ...note, template: '// theirs' }),
    );
    await click('Reload');
    expect(field('Text').value).toBe('// theirs');
    expect(named('Delete “Editor note”')).toBeUndefined();
  });

  it('keeps the form of a team snippet deleted elsewhere, and never saves it back', async () => {
    await mount('/management/snippets');
    await click('Edit Editor note');
    await type(field('Text'), '// changed');
    // Another write brings the newer list, without the snippet.
    vi.mocked(snippetsApi.saveTeamSnippet).mockResolvedValueOnce(
      teamOf({ id: 'team:refill', label: 'Refills', template: 'Refills ammo' }) as Awaited<
        ReturnType<typeof snippetsApi.saveTeamSnippet>
      >,
    );
    await click('Add the starter snippets');
    expect(field('Text').value).toBe('// changed');
    expect(alerts()).toContain('was deleted somewhere else');
    vi.mocked(snippetsApi.saveTeamSnippet).mockRejectedValue(conflict());
    await click('Save changes');
    // Still named against the old version, so the server refuses it.
    expect(vi.mocked(snippetsApi.saveTeamSnippet).mock.lastCall![0].base).toEqual(note);
    expect(field('Text').value).toBe('// changed');
  });

  it('closes “Leave without saving?” when the save under it has ended', async () => {
    let saved!: () => void;
    vi.mocked(permissionsApi.putPermissions).mockImplementation(
      (permissions) =>
        new Promise((resolve) => {
          saved = () => resolve({ permissions, revision: 'b'.repeat(40) });
        }),
    );
    await mount('/management/team');
    await click('Edit ed');
    await click('Trial editor');
    await click('Done');
    await click('Save permissions');
    await click('Translations');
    expect(dialog()?.textContent).toContain('Leave without saving?');
    await act(async () => saved());
    expect(dialog()).toBeNull();
    expect(path()).toBe('/management/team');
    await click('Translations');
    expect(path()).toBe('/translations');
  });

  it('says who was not added when the lookup fails after its form closed', async () => {
    let fail!: () => void;
    vi.mocked(permissionsApi.resolveGitHubLogin).mockReturnValue(
      new Promise((_, reject) => (fail = () => reject(new Error('Offline')))),
    );
    await mount('/management/team');
    await click('Add person');
    const login = document.querySelector<HTMLInputElement>('input[aria-label="GitHub login"]')!;
    await type(login, 'Neu');
    await click('Trial editor');
    await act(async () => login.form!.requestSubmit());
    // The button again closes the form, as a press anywhere else does.
    await click('Add person');
    await act(async () => fail());
    expect(alerts()).toContain('Neu was not added. Offline');
  });

  it('asks before leaving while a person is still being looked up', async () => {
    let found!: (account: { id: number; login: string }) => void;
    let fail!: () => void;
    vi.mocked(permissionsApi.resolveGitHubLogin).mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          found = resolve;
          fail = () => reject(new Error('Offline'));
        }),
    );
    await mount('/management/team');
    const add = async () => {
      await click('Add person');
      const login = document.querySelector<HTMLInputElement>('input[aria-label="GitHub login"]')!;
      await type(login, 'Neu');
      await click('Trial editor');
      await act(async () => login.form!.requestSubmit());
    };
    await add();
    expect(unloadAsks()).toBe(true);
    await click('Translations');
    expect(dialog()?.textContent).toContain('1 unsaved permission change');
    expect(path()).toBe('/management/team');
    // Nobody was found: nothing is left to lose.
    await act(async () => fail());
    expect(dialog()).toBeNull();
    expect(unloadAsks()).toBe(false);
    await click('Add person');
    await add();
    await click('Translations');
    // The answer comes under the question, which stays: the person is a change now.
    await act(async () => found({ id: 9, login: 'Neu' }));
    expect(dialog()?.textContent).toContain('1 unsaved permission change');
    await click('Stay');
    expect(people()).toContain('Neu');
  });

  it('signing out asks before it drops a form or permission changes', async () => {
    const signOut = vi.fn(() => useAuthStore.setState({ user: null }));
    await mount('/management/team');
    await click('Edit ed');
    await click('Trial editor');
    await click('Done');
    await click('Snippets');
    await click('Edit Editor note');
    await type(field('Text'), '// changed');
    await act(async () => askBeforeSignOut(signOut));
    expect(dialog()?.textContent).toContain(
      '1 unsaved permission change and unsaved changes to the snippet “Editor note”',
    );
    await click('Stay');
    expect(dialog()).toBeNull();
    expect(signOut).not.toHaveBeenCalled();
    expect(field('Text').value).toBe('// changed');
    await act(async () => askBeforeSignOut(signOut));
    await click('Leave and discard');
    expect(signOut).toHaveBeenCalledOnce();
    expect(dialog()).toBeNull();
    expect(unloadAsks()).toBe(false);
    // Nothing is open: no question.
    await act(async () => askBeforeSignOut(signOut));
    expect(signOut).toHaveBeenCalledTimes(2);
  });

  it('keeps a person whose lookup ends while a save is on its way, and edits made during it', async () => {
    let found!: (account: { id: number; login: string }) => void;
    vi.mocked(permissionsApi.resolveGitHubLogin).mockReturnValue(
      new Promise((resolve) => (found = resolve)),
    );
    let saved!: () => void;
    vi.mocked(permissionsApi.putPermissions).mockImplementation(
      (permissions) =>
        new Promise((resolve) => {
          saved = () => resolve({ permissions, revision: 'b'.repeat(40) });
        }),
    );
    await mount('/management/team');
    await click('Add person');
    const login = document.querySelector<HTMLInputElement>('input[aria-label="GitHub login"]')!;
    await type(login, 'Neu');
    await click('Trial editor');
    await act(async () => login.form!.requestSubmit());
    // Another person is edited and saved while GitHub has not answered yet.
    await click('Edit ed');
    await click('Remove from team');
    await click('Save permissions');
    await act(async () => found({ id: 9, login: 'Neu' }));
    await act(async () => saved());
    expect(people()).toEqual(['boss', 'gerda', 'Neu']);
    expect(status()).toBe('1 unsaved change');
  });

  it('Discard asks in place, and Cancel keeps every permission change', async () => {
    await mount('/management/team');
    await click('Edit ed');
    await click('Trial editor');
    await click('Done');
    await click('Discard');
    expect(status()).toBe('1 unsaved change');
    expect(document.body.textContent).toContain('Discard 1 permission change?');
    await click('Cancel');
    expect(status()).toBe('1 unsaved change');
    await click('Discard');
    await click('Discard changes');
    expect(status()).toBe('Unsaved permission changes discarded.');
  });

  it('Translator to Editor and back returns the languages until Done', async () => {
    await mount('/management/team');
    await click('Edit gerda');
    await click('Editor');
    expect((named('gerda: German') as HTMLInputElement).checked).toBe(false);
    await click('gerda: French');
    await click('Translator');
    expect((named('gerda: German') as HTMLInputElement).checked).toBe(true);
    expect((named('gerda manages German') as HTMLInputElement).checked).toBe(true);
    expect(status()).toBe('No unsaved changes');
    await click('Editor');
    expect((named('gerda: French') as HTMLInputElement).checked).toBe(true);
    await click('Done');
    await click('Edit gerda');
    await click('Translator');
    expect((named('gerda: German') as HTMLInputElement).checked).toBe(false);
  });

  it('filters by role and language together, in the list and in the selects', async () => {
    await mount('/management/team');
    const row = (label: string) =>
      [...host.querySelectorAll('button')].find(
        (button) => button.querySelector('span')?.textContent === label,
      )!;
    await act(async () => row('German').click());
    expect(people()).toEqual(['ed', 'gerda']);
    await act(async () => row('Translators').click());
    expect(people()).toEqual(['gerda']);
    expect(row('German').getAttribute('aria-pressed')).toBe('true');
    // The chosen row again clears that filter alone.
    await act(async () => row('Translators').click());
    expect(people()).toEqual(['ed', 'gerda']);
    await act(async () => row('Everyone').click());
    expect(people()).toEqual(['boss', 'ed', 'gerda']);

    await act(async () => root.unmount());
    root = createRoot(host);
    media((query) => query.includes('999px'));
    await mount('/management/team');
    await choose('Role', 'translator');
    await choose('Language', 'de');
    expect(document.querySelector<HTMLSelectElement>('select[aria-label=Role]')!.value).toBe(
      'translator',
    );
    expect(people()).toEqual(['gerda']);
  });

  it('opens Add person, New mark type, and New snippet without the keyboard on touch', async () => {
    media((query) => query === '(pointer: coarse)');
    const typing = () => document.activeElement?.matches('input:not([type=radio]), textarea');
    await mount('/management/team');
    await click('Add person');
    expect(typing()).toBe(false);
    expect(document.activeElement).not.toBe(document.body);
    await click('Marks');
    await marks();
    await click('New mark type');
    expect(typing()).toBe(false);
    expect(document.activeElement).not.toBe(document.body);
    await click('Snippets');
    await click('New snippet');
    expect(typing()).toBe(false);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('reloading after a save conflict keeps my edits to people nobody else changed', async () => {
    vi.mocked(permissionsApi.putPermissions).mockRejectedValue(
      new Error(permissionsApi.permissionsChangedMessage),
    );
    await mount('/management/team');
    await click('Edit ed');
    await click('Trial editor');
    await click('Done');
    await click('Edit gerda');
    await click('Editor');
    await click('Done');
    await click('Save permissions');
    vi.mocked(permissionsApi.getPermissions).mockResolvedValue({
      permissions: {
        users: {
          ...team.users,
          3: { login: 'gerda', role: 'translator', languages: ['fr'] },
          4: { login: 'newbie', role: 'trial' },
        },
      },
      revision: 'b'.repeat(40),
    });
    await click('Reload permissions');
    await vi.waitFor(() => expect(host.textContent).toContain('newbie'));
    expect(status()).toBe('1 unsaved change');
    expect(host.querySelector('[role=alert]')?.textContent).toBe(
      'Someone else also changed gerda. Your changes there were dropped.',
    );
    vi.mocked(permissionsApi.putPermissions).mockClear();
    await click('Save permissions');
    expect(permissionsApi.putPermissions).toHaveBeenCalledWith(
      {
        users: {
          1: team.users[1],
          2: { login: 'ed', role: 'trial' },
          3: { login: 'gerda', role: 'translator', languages: ['fr'] },
          4: { login: 'newbie', role: 'trial' },
        },
      },
      'b'.repeat(40),
      undefined,
    );
  });
});
