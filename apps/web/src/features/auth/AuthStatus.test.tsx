// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../stores/auth';
import { useAuthSession } from './AuthStatus';

const mocks = vi.hoisted(() => ({ getMe: vi.fn() }));
vi.mock('../../services/api', () => ({
  apiUrl: 'https://example.invalid',
  getMe: mocks.getMe,
  subscribeSession: () => () => undefined,
}));
vi.mock('../../services/session', () => ({ sessionToken: () => 'alice' }));

afterEach(() => vi.unstubAllGlobals());

it('asks who is signed in once after a sign-in, and again for a header that comes back', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.getMe.mockResolvedValue({ id: 1, login: 'alice', role: 'editor' });
  const Header = () => {
    useAuthSession();
    return null;
  };
  // The sign-in page asks, then leaves for the page with the header.
  void useAuthStore.getState().load();
  for (const asked of [1, 2]) {
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(createElement(Header)));
    expect(mocks.getMe).toHaveBeenCalledTimes(asked);
    expect(useAuthStore.getState()).toMatchObject({ user: { login: 'alice' }, loading: false });
    await act(async () => root.unmount());
  }
});
