// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, test, vi } from 'vitest';
import { TooltipsPage } from './TooltipsPage';

vi.mock('./useSite', () => {
  const site = { status: null, error: null };
  const client = {
    published: async () => ({
      variables: '',
      titles: '',
      texts: { '3703856239': 'Published sandbox text.' },
      types: {},
    }),
    sandboxNames: async () => ({ '3703856239': 'Pinned sandbox perk' }),
  };
  return {
    useSiteRefresh: () => undefined,
    useSiteStore: (pick: (value: typeof site) => unknown) => pick(site),
    usePreview: () => ({ state: { kind: 'ready', client }, newer: null }),
  };
});

test('a published sandbox deep link uses the pinned name when the editor has no item', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/tooltips?hash=3703856239']}>
          <TooltipsPage />
        </MemoryRouter>,
      );
    });
    expect(host.querySelector('[aria-label="Pinned sandbox perk preview"]')).not.toBeNull();
    expect(host.textContent).toContain('Published sandbox text.');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
