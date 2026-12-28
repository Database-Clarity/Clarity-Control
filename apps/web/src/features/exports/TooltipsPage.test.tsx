// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, test, vi } from 'vitest';
import { showcaseTooltipHash } from '@clarity/core/markup/showcase';
import { TooltipsPage } from './TooltipsPage';

const failures = vi.hoisted(() => ({ left: 0, language: 'en' }));
vi.mock('./useSite', () => {
  const site = { status: null, error: null };
  const client = {
    published: async (language: string) => {
      if (language === failures.language && failures.left-- > 0)
        throw new Error('The preview stopped.');
      return {
        variables: '',
        titles: '',
        texts: {
          '3703856239': 'Published sandbox text.',
          [showcaseTooltipHash]: 'Stale sample text.',
          '77': 'Wert 4.5.',
          '78': 'import main from 79\nDamage 4.5.',
          '79': language === 'en' ? 'Shared 1.5.' : 'Geteilt 1.5.',
        },
        types: {},
        english: { '78': true },
      };
    },
    sandboxNames: async () => ({
      '3703856239': 'Pinned sandbox perk',
      [showcaseTooltipHash]: 'Feature showcase',
    }),
  };
  return {
    useSiteRefresh: () => undefined,
    useSiteStore: (pick: (value: typeof site) => unknown) => pick(site),
    usePreview: () => ({ state: { kind: 'ready', client }, newer: null }),
  };
});

test('writes numbers in the language, and English ones where English stands in', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  for (const [hash, text] of [
    ['77', 'Wert 4,5.'],
    ['78', 'Shared 1.5.Damage 4.5.'],
  ]) {
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={[`/tooltips?hash=${hash}&lang=de`]}>
          <TooltipsPage />
        </MemoryRouter>,
      ),
    );
    expect(host.textContent).toContain(text);
    await act(async () => root.unmount());
  }
});

test('hides the reserved editor hash from published tooltip links, recents, and search', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) =>
      key === 'exports:recent:tooltips'
        ? JSON.stringify([{ hash: String(showcaseTooltipHash), name: 'Feature showcase' }])
        : null,
  });
  try {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/tooltips?hash=${showcaseTooltipHash}`]}>
          <TooltipsPage />
        </MemoryRouter>,
      );
    });
    expect(host.textContent).not.toContain('Stale sample text.');
    expect(host.textContent).not.toContain('Feature showcase');

    const field = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    const search = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          field,
          value,
        );
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    await search(String(showcaseTooltipHash));
    expect(host.querySelector('[role="option"]')).toBeNull();
    await search('Feature showcase');
    expect(host.querySelector('[role="option"]')).toBeNull();
    await search('Pinned sandbox perk');
    expect(host.querySelector('[role="option"]')?.textContent).toContain('Pinned sandbox perk');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    host.remove();
  }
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

test.each([
  ['3703856239', 'Published sandbox text.'],
  // English that stands in for the German text is read on its own.
  ['78&lang=de', 'Shared 1.5.Damage 4.5.'],
])('says when %s cannot be read, and Retry reads it again', async (hash, text) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  failures.left = 1;
  try {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/tooltips?hash=${hash}`]}>
          <TooltipsPage />
        </MemoryRouter>,
      );
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('The preview stopped.');
    await act(async () => host.querySelector<HTMLButtonElement>('[data-retry]')!.click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain(text);
  } finally {
    failures.left = 0;
    await act(async () => root.unmount());
    host.remove();
  }
});
