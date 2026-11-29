// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { routes } from '../../App';
import type { User } from '../../services/api';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';

vi.mock('../../services/save/SavePanel', () => ({ SaveController: () => null }));
vi.mock('../translations/TranslationsPage', () => ({ TranslationsPage: () => null }));
vi.mock('../tooltip/TooltipPage', () => ({ TooltipPage: () => null }));

const data = {
  categories: [{ id: 'samples', label: 'Samples', group: 'Test', order: 1 }],
  items: {
    100: { hash: 100, name: 'Sample', icon: '', categoryId: 'samples', inGameDescription: '' },
  },
  aliases: {},
  bundle: { sourceCommit: 'fixture', tooltips: {}, permissions: { users: {} }, pushed: {} },
} as unknown as EditorData;
const translator: User = { id: 1, login: 'translator', role: 'translator', languages: ['de'] };
const manager: User = { ...translator, id: 2, login: 'manager', manages: ['de'] };
const originalAuth = useAuthStore.getState();
const originalData = useDataStore.getState();
const originalDrafts = useDraftStore.getState();
const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
let router: ReturnType<typeof createMemoryRouter>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useAuthStore.setState({ user: null, loading: true, load: async () => {} });
  useDataStore.setState({ data, status: 'ready', load: async () => {} });
  useDraftStore.setState({ hydrated: true, activate: async () => {} });
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  router.dispose();
  host.remove();
  useAuthStore.setState(originalAuth);
  useDataStore.setState(originalData);
  useDraftStore.setState(originalDrafts);
  vi.unstubAllGlobals();
});

async function mount(path: string, user: User) {
  router = createMemoryRouter(routes, { initialEntries: [path] });
  await act(async () => root.render(<RouterProvider router={router} />));
  await act(async () => useAuthStore.setState({ user, loading: false }));
}

async function clickWorkspace(label: string) {
  const links = host.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Workspaces"] a');
  const target = [...links].find((link) => link.textContent === label);
  expect(target).toBeDefined();
  await act(async () => target!.click());
}

it.each([
  { user: translator, start: '/translations?lang=de' },
  { user: manager, start: '/' },
])(
  'opens Editor for $user.login after loading $start without a previous item',
  async ({ user, start }) => {
    await mount(start, user);
    const translations = router.state.location;
    expect(translations.pathname).toBe('/translations');
    await clickWorkspace('Editor');
    expect(router.state.location.pathname).toBe('/t/100');

    await act(async () => router.navigate(-1));
    expect(router.state.location).toMatchObject({
      pathname: '/translations',
      search: translations.search,
    });
    await act(async () => router.navigate(1));
    expect(router.state.location.pathname).toBe('/t/100');
  },
);

it('reopens the previous Editor route with its query', async () => {
  await mount('/t/100?lang=de', translator);
  await clickWorkspace('Translations');
  await clickWorkspace('Editor');
  expect(router.state.location).toMatchObject({ pathname: '/t/100', search: '?lang=de' });
});
