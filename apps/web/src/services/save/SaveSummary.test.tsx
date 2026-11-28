// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import type { TooltipValidationIssue } from '@clarity/core';
import type { Change } from '../api';
import { SaveSummary } from './SaveSummary';
import { saveGroups } from './saveGroups';
import { editorData, tooltip } from './fixtures.testSupport';

function mount(changes: Change[], issues: TooltipValidationIssue[] = [], open = new Set<string>()) {
  const host = document.createElement('div');
  const root = createRoot(host);
  const onVisit = vi.fn();
  const onOpen = vi.fn();
  const Route = () => {
    const { pathname, search } = useLocation();
    return createElement('output', null, pathname + search);
  };
  const render = () =>
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(
          'div',
          { 'data-save-list': '' },
          createElement(SaveSummary, {
            groups: saveGroups(changes),
            issues,
            data: editorData(),
            open,
            onOpen,
            rowState: () => undefined,
            onVisit,
          }),
        ),
        createElement(Route),
      ),
    );
  return { host, root, onVisit, onOpen, render };
}

it('opens a named validation warning at its tooltip variant and language', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const { host, root, onVisit, render } = mount(
    [
      {
        hash: 456,
        base: null,
        next: { ...tooltip, hash: 456, custom: { name: 'Custom variant', categoryId: 'perk' } },
      },
    ],
    [
      {
        severity: 'warning',
        message: 'Check this glyph.',
        hash: 456,
        lang: 'de',
        from: 0,
        to: 1,
      },
    ],
  );
  try {
    await act(async () => render());
    // Warnings never block: one folded line at the end of the list.
    expect(host.querySelector('details summary')?.textContent).toBe('1 warning, not blocking');
    const link = host.querySelector<HTMLAnchorElement>('details a')!;
    expect(link.textContent).toBe('Custom variant · German');
    expect(link.getAttribute('href')).toBe('/t/123?lang=de&variant=456');
    await act(async () => link.click());
    expect(onVisit).toHaveBeenCalledOnce();
    expect(host.querySelector('output')?.textContent).toBe('/t/123?lang=de&variant=456');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('shows a blocking error on its row and moves between rows with the arrow keys', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const changes = Array.from({ length: 5 }, (_, index) => ({
    hash: 900 + index,
    base: { ...tooltip, hash: 900 + index },
    next: { ...tooltip, hash: 900 + index, associated: [index + 1] },
  }));
  const { host, root, onOpen, render } = mount(changes, [
    { severity: 'error', message: 'Broken tag.', hash: 901, lang: 'en', from: 0, to: 1 },
  ]);
  document.body.append(host);
  try {
    await act(async () => render());
    expect(host.textContent).toContain('Other changes 5');
    const rows = [...host.querySelectorAll<HTMLButtonElement>('[data-save-row]')];
    expect(rows).toHaveLength(5);
    expect(rows[0].textContent).toContain('Associations changed');
    // The error sits on its own row.
    expect(rows[1].closest('li')?.querySelector('[data-save-issue]')?.textContent).toBe(
      'Broken tag.',
    );
    rows[0].focus();
    await act(async () =>
      rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
    );
    expect(document.activeElement).toBe(rows[1]);
    await act(async () =>
      rows[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })),
    );
    expect(onOpen).toHaveBeenLastCalledWith(['other:901'], true);
    await act(async () =>
      rows[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })),
    );
    expect(onOpen).toHaveBeenLastCalledWith(['other:901'], false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('labels the first group with the diff label line and opens a row to its diff', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const next = { ...tooltip, text: { en: { ...tooltip.text.en!, text: 'New words' } } };
  const { host, root, render } = mount(
    [{ hash: 123, base: tooltip, next }],
    [],
    new Set(['en:123']),
  );
  try {
    await act(async () => render());
    expect(host.textContent).toContain('Tooltip text 1');
    expect(host.textContent).toContain('Saved → Your edits');
    expect(host.querySelector('[aria-label="Diff view"]')).not.toBeNull();
    expect(host.querySelector('[data-save-row]')?.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[data-diff-view]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
