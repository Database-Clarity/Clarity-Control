// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { routes } from './App';
import { useAuthStore } from './stores/auth';
import { useDataStore, type EditorData } from './stores/data';
import { useDraftStore } from './stores/drafts';

const page = (title: string) => () => <h1>{title}</h1>;
vi.mock('./services/save/SavePanel', () => ({ SaveController: () => null }));
vi.mock('./features/tooltip/TooltipPage', () => ({ TooltipPage: () => <h1>Editor page</h1> }));
vi.mock('./features/reports/queue/ReportsQueuePage', () => ({ ReportsQueuePage: page('Page') }));
vi.mock('./features/lost-text/LostTextPage', () => ({ LostTextPage: page('Page') }));
vi.mock('./features/exports/ExportsPage', () => ({ ExportsPage: page('Page') }));
vi.mock('./features/exports/ProjectPage', () => ({ ProjectPage: page('Page') }));
vi.mock('./features/exports/TooltipsPage', () => ({ TooltipsPage: page('Page') }));

const originalAuth = useAuthStore.getState();
const originalData = useDataStore.getState();
const originalDrafts = useDraftStore.getState();
const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const user = { id: 1, login: 'maintainer', role: 'maintainer' as const };
  useAuthStore.setState({ user, loading: false, load: async () => {} });
  const data = {
    categories: [],
    items: {},
    aliases: {},
    bundle: { sourceCommit: 'fixture', tooltips: {}, permissions: { users: {} }, pushed: {} },
  } as unknown as EditorData;
  useDataStore.setState({ data, status: 'ready', load: async () => {} });
  useDraftStore.setState({ hydrated: true, activate: async () => {} });
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useAuthStore.setState(originalAuth);
  useDataStore.setState(originalData);
  useDraftStore.setState(originalDrafts);
  vi.unstubAllGlobals();
});

it.each(['/reports', '/lost-text', '/exports', '/exports/sample', '/tooltips'])(
  'shows no loading picture when %s opens again',
  async (path) => {
    const router = createMemoryRouter(routes, { initialEntries: [path] });
    await act(async () => root.render(<RouterProvider router={router} />));
    await vi.waitFor(() => expect(host.querySelector('h1')?.textContent).toBe('Page'));
    await act(async () => router.navigate('/t/100'));
    expect(host.querySelector('h1')?.textContent).toBe('Editor page');

    const loading: string[] = [];
    const observer = new MutationObserver(() => {
      if (/Loading/.test(host.querySelector('main')?.textContent ?? '')) loading.push(path);
    });
    observer.observe(host, { childList: true, subtree: true, characterData: true });
    await act(async () => router.navigate(path));
    observer.disconnect();
    expect(host.querySelector('h1')?.textContent).toBe('Page');
    expect(loading).toEqual([]);
    router.dispose();
  },
);
