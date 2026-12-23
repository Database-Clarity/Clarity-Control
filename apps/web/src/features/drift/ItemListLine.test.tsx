// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { itemListStatus } from '../../services/itemListRefresh';
import { useAuthStore } from '../../stores/auth';
import { ItemListLine } from './ItemListLine';

vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  apiUrl: 'https://api.example.com',
}));
vi.mock('../../services/itemListRefresh', () => ({ itemListStatus: vi.fn() }));

const originalAuth = useAuthStore.getState();
afterEach(() => useAuthStore.setState(originalAuth));

it.each([
  [undefined, /^Item list: new Bungie version, refresh starts within the hour, checked /],
  ['2026-12-23T08:00:00Z', /^Item list: new Bungie version, next refresh .+, checked /],
])('says when a waiting refresh starts (%s)', async (retryAt, text) => {
  vi.mocked(itemListStatus).mockResolvedValue({
    state: 'waiting',
    checkedAt: '2026-12-23T02:00:00Z',
    retryAt,
  });
  useAuthStore.setState({ user: { id: 1, login: 'alice', role: 'maintainer' } as never });
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => root.render(<ItemListLine />));
  expect(host.querySelector('[role="status"]')!.textContent).toMatch(text);
  await act(async () => root.unmount());
});
