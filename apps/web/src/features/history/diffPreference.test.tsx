// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { TooltipDiff } from './TooltipDiff';
import { BatchLanguageDiff } from './BatchRenderedDiff';

it('defaults to rendered, synchronizes switches, and remembers Raw across remounts', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    clear: () => storage.clear(),
  });
  localStorage.clear();
  const host = document.createElement('div'),
    root = createRoot(host);
  const tooltip = (text: string) => ({
    hash: 10,
    associated: [],
    text: { en: { text, updatedBy: 'test', updatedAt: '2026-11-11' } },
  });
  const diff = <TooltipDiff before={tooltip('<pve Old />')} current={tooltip('<pvp New />')} />;
  try {
    await act(async () =>
      root.render(
        <>
          {diff}
          {diff}
        </>,
      ),
    );
    const choice = (view: 'Rendered' | 'Raw', index = 0) => {
      const group = host.querySelectorAll('[role="group"][aria-label="Diff view"]').item(index);
      return [...group.querySelectorAll('button')].find((button) => button.textContent === view)!;
    };
    const rawMark = () => host.querySelector('[data-diff-view] > [data-raw-body] del');
    expect(rawMark()).toBeNull();
    expect(host.querySelector('[data-rendered-body] del')?.textContent).toBe('Old');
    expect(choice('Raw').getAttribute('aria-pressed')).toBe('false');
    await act(async () => choice('Raw').click());
    expect(choice('Raw', 1).getAttribute('aria-pressed')).toBe('true');
    // Raw replaces the rendered body; a tag is one token.
    expect(host.querySelector('[data-rendered-body]')).toBeNull();
    expect(rawMark()?.textContent).toBe('<pve Old />');
    await act(async () => root.render(null));
    await act(async () => root.render(diff));
    expect(choice('Raw').getAttribute('aria-pressed')).toBe('true');
    await act(async () => choice('Rendered').click());
    expect(rawMark()).toBeNull();
    expect(host.querySelector('[data-rendered-body] ins')?.textContent).toBe('New');
    vi.stubGlobal('localStorage', {
      getItem: () => 'false',
      setItem: () => {
        throw new Error('quota');
      },
      clear: () => {},
    });
    await act(async () => choice('Raw').click());
    expect(choice('Raw').getAttribute('aria-pressed')).toBe('true');
    expect(rawMark()?.textContent).toBe('<pve Old />');
    await act(async () => choice('Rendered').click());
  } finally {
    await act(async () => root.unmount());
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it('keeps the batch comparison layout and names both sides in Rendered and Raw', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const tooltip = (text: string) => ({
    hash: 10,
    associated: [],
    text: { en: { text, updatedBy: 'test', updatedAt: '2026-11-11' } },
  });
  try {
    await act(async () =>
      root.render(
        <TooltipDiff
          before={tooltip('Old wording')}
          current={tooltip('New wording')}
          renderLanguage={(comparison) => (
            <BatchLanguageDiff {...comparison} beforeLabel="Current" afterLabel="Seasonal batch" />
          )}
        />,
      ),
    );
    const labels = () => [...host.querySelectorAll('strong')].map((node) => node.textContent);
    const toggle = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Raw diff"]')!;
    expect(host.querySelector('[data-diff-view]')).toBeNull();
    expect(labels()).toEqual(['Current', 'Seasonal batch']);
    await act(async () => toggle.click());
    expect(labels()).toEqual(['Current', 'Seasonal batch']);
    expect([...host.querySelectorAll('pre')].map((node) => node.textContent)).toEqual([
      'Old wording',
      'New wording',
    ]);
    expect(host.querySelector('del')?.textContent).toBe('Old');
    await act(async () => toggle.click());
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
