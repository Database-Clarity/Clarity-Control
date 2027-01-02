// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import type { TooltipValidationIssue } from '@clarity/core';
import type { Change } from '../api';
import { SaveSummary } from './SaveSummary';
import { saveGroups, shownGroups } from './saveGroups';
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
    next: {
      ...tooltip,
      hash: 900 + index,
      associated: [{ hash: index + 1, kind: 'related' as const }],
    },
  }));
  const { host, root, onOpen, render } = mount(changes, [
    { severity: 'error', message: 'Broken tag.', hash: 901, lang: 'en', from: 0, to: 1 },
    { severity: 'error', message: 'Broken import.', hash: 901, lang: 'en', from: 2, to: 3 },
    { severity: 'error', message: 'Dependent tooltip.', hash: 123, lang: 'en', from: 0, to: 1 },
  ]);
  document.body.append(host);
  try {
    await act(async () => render());
    expect(host.textContent).toContain('Other changes 5');
    const rows = [...host.querySelectorAll<HTMLButtonElement>('[data-save-row]')];
    expect(rows).toHaveLength(5);
    expect(rows[0].textContent).toContain('Associations changed');
    // The error sits on its own row.
    expect(
      [...rows[1].closest('li')!.querySelectorAll('[data-save-issue]')].map(
        (issue) => issue.textContent,
      ),
    ).toEqual(['Broken tag.', 'Broken import.']);
    expect(host.querySelector('[data-save-issue][data-severity="error"]')?.textContent).toContain(
      'Dependent tooltip.',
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

it.each([true, false])(
  'shows Compendium %s, associations, and Bungie alongside English edits',
  async (linkAdded) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const linked = {
      ...tooltip,
      compendium: {
        gid: '1',
        rowKey: 'Actual sheet row',
        snapshotAt: '2026-11-29T04:00:00Z',
        snapshot: { plain: 'Sheet wording', runs: [{ text: 'Sheet wording' }] },
      },
    };
    const base = linkAdded ? tooltip : linked;
    const next = {
      ...(linkAdded ? linked : tooltip),
      associated: [{ hash: 99, kind: 'related' as const }],
      text: { en: { ...tooltip.text.en!, text: 'New words' } },
      bungieSnapshot: { description: 'Visible Bungie update', snapshotAt: '2026-11-29T04:00:00Z' },
    };
    const { host, root, render } = mount(
      [{ hash: 123, base, next }],
      [],
      new Set(['en:123', 'other:123']),
    );
    try {
      await act(async () => render());
      expect(host.textContent).toContain('New words');
      expect(host.textContent).toContain('Associated tooltips: (none) → 99');
      expect(host.textContent).toContain(linkAdded ? '(link added)' : '(link removed)');
      expect(host.textContent).toContain('Actual sheet row');
      expect(host.textContent).toContain('Sheet wording');
      expect(host.textContent).toContain('Visible Bungie update');
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);

it('shows a Bungie snapshot before marking Drift reviewed', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const next = {
    ...tooltip,
    bungieSnapshot: { description: 'Visible Bungie update', snapshotAt: '2026-11-29T04:00:00Z' },
  };
  const { host, root, render } = mount(
    [{ hash: 123, base: tooltip, next }],
    [],
    new Set(['other:123']),
  );
  try {
    await act(async () => render());
    expect(host.textContent).toContain('Visible Bungie update');
  } finally {
    await act(async () => root.unmount());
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

const english = (hash: number, text: string, associated: number[] = []) => ({
  ...tooltip,
  hash,
  text: { en: { ...tooltip.text.en!, text } },
  associated: associated.map((to) => ({ hash: to, kind: 'related' as const })),
});

it('calls a change an accepted draft only while it is exactly that draft', () => {
  const change = (hash: number, before: string, after: string, associated: number[] = []) => ({
    hash,
    base: english(hash, before),
    next: english(hash, after, associated),
  });
  const draft = (text: string, before: string, associated: number[] = []) => ({
    text,
    unsaved: { before, associated: english(0, '', associated).associated },
  });
  const drafts: Record<number, ReturnType<typeof draft>> = {
    1: draft('Lasts 5 seconds', 'Lasts 9 seconds', [7]),
    2: draft('Lasts 5 seconds', 'Lasts 9 seconds'),
    3: draft('Lasts 5 seconds', 'Lasts 9 seconds'),
    4: draft('Lasts 5 seconds', 'Older saved text'),
    5: draft('Lasts 5 seconds', 'Lasts 9 seconds'),
    7: draft('Lasts 5 seconds', 'Lasts 9 seconds', [7]),
    8: draft('Lasts 5 seconds', 'Lasts 9 seconds'),
    9: draft('Lasts 5 seconds', 'Lasts 9 seconds'),
    10: draft('Lasts 5 seconds', 'Lasts 9 seconds', [7]),
  };
  const more = (hash: number, next: object) => {
    const made = change(hash, 'Lasts 9 seconds', 'Lasts 5 seconds');
    return { ...made, next: { ...made.next, ...next } };
  };
  const groups = saveGroups([
    change(1, 'Lasts 9 seconds', 'Lasts 5 seconds', [7]),
    change(2, 'Lasts 9 seconds', 'Lasts 5 seconds', [8]), // Another association than the draft's.
    change(3, 'Lasts 9 seconds', 'Lasts 6 seconds'), // Edited since.
    change(4, 'Lasts 9 seconds', 'Lasts 5 seconds'), // Accepted over another saved text.
    change(5, 'Lasts 9 seconds', ''), // Cleared since.
    change(6, 'Lasts 9 seconds', 'Lasts 5 seconds'), // Never accepted.
    change(7, 'Lasts 9 seconds', 'Lasts 5 seconds'), // The draft's association taken out again.
    more(8, { custom: { name: 'Another name' } }), // Another field changed since.
    more(9, {
      text: {
        en: { ...tooltip.text.en!, text: 'Lasts 5 seconds' },
        de: { ...tooltip.text.en!, text: 'Dauert 5 Sekunden' },
      },
    }), // A translation with it.
    change(10, 'Lasts 9 seconds', 'Lasts 6 seconds'), // Edited, and its association taken out.
  ]);
  const before = structuredClone(groups);
  const rows = shownGroups(groups, (hash) => drafts[hash]).map(({ kind, rows }) => [
    kind,
    rows.map(({ hash, word, accepted }) => [hash, word, accepted]),
  ]);
  expect(rows).toEqual([
    [
      'text',
      [
        [2, 'Text changed', undefined],
        [3, 'Accepted draft, edited since', 'Lasts 5 seconds'],
        [4, 'Text changed', undefined],
        [5, 'Text cleared', undefined],
        [6, 'Text changed', undefined],
        [7, 'Text changed', undefined],
        [8, 'Text changed', undefined],
        [9, 'Text changed', undefined],
        [10, 'Text changed', undefined],
      ],
    ],
    ['translation', [[9, 'Translation changed', undefined]]],
    [
      'other',
      [
        [2, 'Associations changed', undefined],
        [8, 'Identity changed', undefined],
      ],
    ],
    ['accepted', [[1, 'Accepted draft', undefined]]],
  ]);
  // The commit message is made of the groups themselves.
  expect(groups).toEqual(before);
});

it('keeps accepted drafts closed behind their count, unless one of them blocks the save', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const changes = [
    { hash: 900, base: english(900, 'Lasts 9 seconds'), next: english(900, 'Lasts 5 seconds') },
  ];
  const groups = shownGroups(saveGroups(changes), () => ({
    text: 'Lasts 5 seconds',
    unsaved: { before: 'Lasts 9 seconds', associated: [] },
  }));
  const onOpen = vi.fn();
  const host = document.createElement('div');
  const root = createRoot(host);
  const show = (open: string[], issues: TooltipValidationIssue[] = []) =>
    act(async () =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(SaveSummary, {
            groups,
            issues,
            data: editorData(),
            open: new Set(open),
            onOpen,
            rowState: () => undefined,
          }),
        ),
      ),
    );
  const title = () => host.querySelector<HTMLButtonElement>('h3 button')!;
  await show([]);
  expect(title().textContent).toContain('Accepted drafts 1');
  expect(title().getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('[data-save-row]')).toBeNull();
  await act(async () => title().click());
  expect(onOpen).toHaveBeenLastCalledWith(['group:accepted'], true);
  await show(['group:accepted', 'en:900']);
  expect(host.querySelector('[data-save-row]')!.textContent).toContain('Accepted draft');
  expect(host.querySelector('[data-diff-view]')!.textContent).toContain('Saved');
  await show(
    [],
    [{ severity: 'error', message: 'Broken tag.', hash: 900, lang: 'en', from: 0, to: 1 }],
  );
  expect(host.querySelector('[data-save-issue]')!.textContent).toBe('Broken tag.');
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
