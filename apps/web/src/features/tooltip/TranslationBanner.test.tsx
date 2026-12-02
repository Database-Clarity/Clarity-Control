// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { translationMaxAge, type Tooltip } from '@clarity/core';
import { editorData, english } from '../../services/save/fixtures.testSupport';
import { TranslationBanner } from './TranslationBanner';

it('shows the pending History restore without offering to confirm the already-current saved text', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const saved: Tooltip = {
    hash: 123,
    associated: [],
    text: { en: english, de: { ...english, text: 'Deutsch.', sourceUpdatedAt: english.updatedAt } },
  };
  const sourceUpdatedAt = '2020-01-01T00:00:00.000Z';
  const onConfirm = vi.fn();
  const data = editorData();
  try {
    await act(async () =>
      root.render(
        <TranslationBanner
          saved={saved}
          base={saved}
          next={saved}
          lang="de"
          data={data}
          suspended={false}
          translationRevisions={{ de: { commit: 'a'.repeat(40), sourceUpdatedAt, restore: true } }}
          onConfirm={onConfirm}
        />,
      ),
    );
    expect(host.querySelector('[data-level="published"]')).not.toBeNull();
    expect(host.querySelector('button')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('counts through equality and uses published wording only for the committed English fallback', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const source = '2025-01-01T00:00:00.000Z';
  const first = '2025-01-02T00:00:00.000Z';
  const deadline = Date.parse(first) + translationMaxAge;
  const saved: Tooltip = {
    hash: 123,
    associated: [],
    englishSuccessors: { [source]: first },
    text: { en: english, de: { ...english, text: 'Deutsch.', sourceUpdatedAt: source } },
  };
  const data = editorData();
  data.bundle.translationFallbacks = { tooltips: {}, globals: {} };
  const show = (snapshot = data) =>
    act(async () => root.render(
      <TranslationBanner saved={saved} lang="de" data={snapshot} suspended
        base={undefined} next={undefined} onConfirm={vi.fn()} />,
    ));
  const banner = () => host.querySelector('[role="status"]')?.getAttribute('title');
  try {
    vi.setSystemTime(deadline);
    await show();
    expect(banner()).toContain('1 day until English replaces this on publish.');
    vi.setSystemTime(deadline + 1);
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(banner()).toContain('English will replace this on the next publish.');
    expect(banner()).not.toContain('Published in English');
    await show({
      ...data,
      bundle: {
        ...data.bundle,
        translationFallbacks: {
          globals: {},
          tooltips: { 123: { evaluatedAt: deadline + 1, languages: { de: 'age' } } },
        },
      },
    });
    expect(banner()).toContain('Published in English');
    expect(saved.text.de?.text).toBe('Deutsch.');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
