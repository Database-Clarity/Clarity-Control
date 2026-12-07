// @vitest-environment jsdom
import { act, createElement, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import type { CompendiumData, Tooltip } from '@clarity/core';
import { DraftList, draftRows } from './DraftList';
import { FinderIcon } from './FinderIcon';
import { type EditorData, useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { upcomingStore } from '../tooltip/UpcomingSwitch.store';
import { contrastRatio } from '../compendium/sheetSurface';
import { readFileSync } from 'node:fs';
import { FinderMarkers } from './FinderMarkers';
import { Missing, Outdated, prepareFinderMarkers, rollupFinderMarkers, savedFinderMarkers } from './finderMarkerState';
import { FinderPicker, type PickerSection } from './FinderPicker';
import { createMemoryRouter, Link, Outlet, RouterProvider } from 'react-router-dom';
import { reviewKey, usePreviewReviewStore } from '../../stores/previewReview';
import { workspaceShortcutsBlocked } from '../../ui/interaction';
import { PreviewLeaveGuard } from './PreviewLeaveGuard';
import { setUnsavedWork } from '../../stores/leaveGuard';

describe("DraftList", () => {
let host: HTMLDivElement;

let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});


const tip = (hash: number, text: Record<string, string>, compendium?: unknown): Tooltip =>
  ({
    hash,
    text: Object.fromEntries(
      Object.entries(text).map(([lang, value]) => [
        lang,
        { text: value, updatedAt: `2026-11-01T00:00:${String(hash % 60).padStart(2, '0')}Z` },
      ]),
    ),
    associated: [],
    ...(compendium ? { compendium } : {}),
  }) as Tooltip;


const drafts = {
  1: { base: tip(1, { en: 'a' }), next: tip(1, { en: 'b' }) },
  2: { base: tip(2, { en: 'a', de: 'x' }), next: tip(2, { en: 'a', de: 'y' }) },
  3: { base: tip(3, { en: 'a' }), next: tip(3, { en: 'b' }, { sheet: 's', row: 1 }) },
  4: {
    base: { ...tip(4, { en: 'a' }), associated: [] },
    next: { ...tip(4, { en: 'a' }), associated: [{ hash: 7, kind: 'related' as const }] },
  },
};


const handlers = () => ({ onOpen: vi.fn(), onDiscard: vi.fn() });

const render = async (rows: ReturnType<typeof draftRows>, h = handlers()) => {
  await act(async () =>
    root.render(
      createElement(DraftList, {
        rows,
        nameOf: (hash: number) => `Item ${hash}`,
        conflictsOf: () => 0,
        isStale: () => false,
        ...h,
      }),
    ),
  );
  return h;
};

const tree = () => host.querySelector<HTMLElement>('[role="tree"]')!;

const groups = () =>
  [...host.querySelectorAll('[aria-level="1"]')].map((group) => group.textContent);

const rowNames = () =>
  [...host.querySelectorAll('[aria-level="2"]')].map(
    (row) => row.querySelector('span')!.textContent,
  );

const press = async (key: string) =>
  act(async () => void tree().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));


describe('drafts list', () => {
  it('dates and sorts restored text by draft change time, with a fallback for older drafts', () => {
    const changedAt = '2026-11-23T01:00:00.000Z';
    expect(
      draftRows({
        1: { ...drafts[1], changedAt },
        2: { base: tip(2, { en: 'a' }), next: tip(2, { en: 'b' }) },
      }),
    ).toMatchObject([
      { hash: 1, time: changedAt },
      { hash: 2, time: '2026-11-01T00:00:02Z' },
    ]);
  });
  it('sorts mixed timestamp formats by instant and puts undated drafts last', () => {
    const legacy = tip(2, { en: 'b' });
    legacy.text.en!.updatedAt = '2026-11-23T02:00:00+01:00';
    expect(
      draftRows({
        1: { ...drafts[1], changedAt: '2026-11-23T01:00:00.050Z' },
        2: { base: tip(2, { en: 'a' }), next: legacy },
        4: drafts[4],
      }).map(({ hash }) => hash),
    ).toEqual([1, 2, 4]);
  });
  it('groups drafts by what they change, each draft once, with counts', async () => {
    await render(draftRows(drafts));
    expect(groups()).toEqual([
      '▾Compendium link1',
      '▾English text1',
      '▾Translations1',
      '▾Other fields1',
    ]);
    expect(rowNames()).toEqual(['Item 3', 'Item 1', 'Item 2', 'Item 4']);
  });

  it('collapses a group from a click and from the keyboard', async () => {
    await render(draftRows(drafts));
    await act(async () => void host.querySelector<HTMLElement>('[aria-level="1"]')!.click());
    expect(rowNames()).toEqual(['Item 1', 'Item 2', 'Item 4']);
    // Home -> the collapsed Compendium group; Right expands it, Left collapses it again.
    await press('Home');
    await press('ArrowRight');
    expect(rowNames()).toContain('Item 3');
    await press('ArrowLeft');
    expect(rowNames()).not.toContain('Item 3');
  });

  it('moves with the arrows, opens on Enter, and asks to discard on Delete', async () => {
    const h = await render(draftRows(drafts));
    await press('ArrowDown'); // Compendium header
    await press('ArrowDown'); // Item 3
    expect(tree().getAttribute('aria-activedescendant')).toBe('draft-row-3');
    await press('Enter');
    expect(h.onOpen).toHaveBeenCalledWith(3);
    await press('Delete');
    expect(h.onDiscard).toHaveBeenCalledWith(3);
    // Left from a row goes to its group's header.
    await press('ArrowLeft');
    expect(tree().getAttribute('aria-activedescendant')).toBe('draft-group-compendium');
  });

  it('groups text removals by the language removed', () => {
    const rows = draftRows({
      1: { base: tip(1, { en: 'a' }), next: tip(1, {}) },
      2: { base: tip(2, { en: 'a', de: 'x' }), next: tip(2, { en: 'a' }) },
      3: { base: tip(3, { en: 'a', de: 'x' }), next: tip(3, { de: 'y' }) },
    });
    const byHash = [...rows].sort((a, b) => a.hash - b.hash);
    expect(byHash.map(({ hash, kind, languages }) => [hash, kind, languages])).toEqual([
      [1, 'text', ['en']],
      [2, 'translation', ['de']],
      [3, 'text', ['en', 'de']],
    ]);
  });

  it('a scroll that hides the active row drops it; the next key picks an item in view', async () => {
    const h = await render(draftRows(drafts));
    await press('ArrowDown');
    await press('ArrowDown');
    expect(tree().getAttribute('aria-activedescendant')).toBe('draft-row-3');
    // The scrollbar (or PageUp) moves row 3 far below the view.
    const row = host.querySelector('#draft-row-3')!;
    row.getBoundingClientRect = () => ({ top: 5000, bottom: 5028 }) as DOMRect;
    await act(async () => void tree().dispatchEvent(new Event('scroll')));
    expect(tree().getAttribute('aria-activedescendant')).toBeNull();
    await press('Delete');
    expect(h.onDiscard).not.toHaveBeenCalled();
    expect(tree().getAttribute('aria-activedescendant')).toBe('draft-group-compendium');
    // End reaches the last item again after a manual scroll.
    await press('End');
    expect(tree().getAttribute('aria-activedescendant')).toBe('draft-row-4');
    host.querySelector('#draft-row-4')!.getBoundingClientRect = () =>
      ({ top: -5000, bottom: -4972 }) as DOMRect;
    await act(async () => void tree().dispatchEvent(new Event('scroll')));
    await press('End');
    expect(tree().getAttribute('aria-activedescendant')).toBe('draft-row-4');
  });

  it('a click on a group heading keeps that heading as the place', async () => {
    await render(draftRows(drafts));
    const english = () => host.querySelector<HTMLElement>('#draft-group-text')!;
    await act(async () => void english().click());
    expect(tree().getAttribute('aria-activedescendant')).toBe('draft-group-text');
    expect(english().getAttribute('aria-expanded')).toBe('false');
    await act(async () => void english().click());
    expect(english().getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps its place when the active draft is discarded', async () => {
    const h = await render(draftRows(drafts));
    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowDown'); // Item 1, the English text row
    expect(tree().getAttribute('aria-activedescendant')).toBe('draft-row-1');
    const { 1: _gone, ...rest } = drafts;
    void _gone;
    await render(draftRows(rest), h);
    // Its group went with it; the item now at that place takes over: Item 2.
    expect(tree().getAttribute('aria-activedescendant')).toBe('draft-row-2');
  });

  it('keeps a bounded DOM with 400 drafts and reaches the last one from the keyboard', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 400 }, (_, i) => [
        i + 1,
        { base: tip(i + 1, { en: 'a' }), next: tip(i + 1, { en: `b${i}` }) },
      ]),
    );
    const rows = draftRows(many);
    await render(rows);
    expect(host.querySelectorAll('[aria-level="2"]').length).toBeLessThan(60);
    await press('End');
    const last = rows.at(-1)!.hash;
    expect(tree().getAttribute('aria-activedescendant')).toBe(`draft-row-${last}`);
    expect(host.querySelector(`#draft-row-${last}`)).not.toBeNull();
  });
});
});

describe("FinderIcon", () => {
let host: HTMLDivElement;

let root: Root;

const afterPaint = () => act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

const image = () => host.querySelector('img');


beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});


it('keeps the box and adds the image after the first paint', async () => {
  await act(async () => root.render(<FinderIcon icon="/common/a.png" />));
  expect(host.querySelector('span[aria-hidden]')).not.toBeNull();
  expect(image()).toBeNull();
  await afterPaint();
  expect(image()?.getAttribute('src')).toBe('https://www.bungie.net/common/a.png');
});


it('a failed icon leaves the box empty; a recycled row with another icon shows it', async () => {
  await act(async () => root.render(<FinderIcon icon="/common/broken.png" />));
  await afterPaint();
  await act(async () => void image()!.dispatchEvent(new Event('error')));
  expect(image()).toBeNull();
  expect(host.querySelector('span[aria-hidden]')).not.toBeNull();
  await act(async () => root.render(<FinderIcon icon="/common/valid.png" />));
  expect(image()?.getAttribute('src')).toBe('https://www.bungie.net/common/valid.png');
  expect(image()!.style.visibility).toBe('');
});
});

describe("FinderMarkers", () => {
const cell = { plain: 'text', runs: [{ text: 'text' }] };

const source: CompendiumData = {
  fetchedAt: '2026-11-15T00:00:00Z',
  tabs: [
    {
      gid: '1',
      name: 'Weapon Perks',
      rows: [{ name: 'Test', nameNorm: 'test', rowIndex: 1, cell }],
    },
  ],
};

const text = (value = 'English', updatedAt = '2026-11-15T00:00:00Z') => ({
  text: value,
  updatedAt,
  updatedBy: 'test',
});

const tooltip: Tooltip = {
  hash: 10,
  associated: [],
  text: { en: text(), de: { ...text('Deutsch'), sourceUpdatedAt: '2026-11-14T00:00:00Z' } },
  compendium: {
    gid: '1',
    rowKey: 'Test',
    snapshot: { plain: 'old', runs: [{ text: 'old' }] },
    snapshotAt: '2026-11-14T00:00:00Z',
  },
};

function fixture(): EditorData {
  return {
    categories: [],
    aliases: {},
    items: {
      10: {
        hash: 10,
        name: 'Test',
        categoryId: 'weapon-perk',
        icon: '',
        inGameDescription: 'Effect',
      },
    },
    bundle: { tooltips: {} },
  } as unknown as EditorData;
}

const original = useDraftStore.getState();

afterEach(() => {
  useDraftStore.setState(original);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});


it('uses saved English, and excludes placeholders, empty frames, stat-only parts, and derived pairs', () => {
  const data = fixture();
  expect(savedFinderMarkers(10, data, null, 'en')).toBe(Missing);
  data.bundle.tooltips[10] = { ...tooltip, text: { en: text('  ') } };
  expect(savedFinderMarkers(10, data, null, 'en')).toBe(Missing);
  data.bundle.tooltips[10] = tooltip;
  expect(savedFinderMarkers(10, data, null, 'en')).toBe(0);
  delete data.bundle.tooltips[10];
  for (const categoryId of ['inactive-placeholder', 'weapon-perk-enhanced', 'weapon-frame']) {
    data.items[10] = { ...data.items[10], categoryId, inGameDescription: '' };
    expect(savedFinderMarkers(10, data, null, 'en'), categoryId).toBe(0);
  }
  data.items[10] = { ...data.items[10], categoryId: 'weapon-perk', hiddenFromEditor: true };
  expect(savedFinderMarkers(10, data, null, 'en')).toBe(0);
  data.items[52780822] = {
    hash: 52780822,
    name: 'Balanced Guard',
    categoryId: 'weapon-perk',
    icon: '',
    inGameDescription: 'Sword Guard has balanced overall defenses.',
  };
  expect(savedFinderMarkers(52780822, data, null, 'en')).toBe(0);
});


it('uses Compendium changes for English and the existing translation rule for other languages', () => {
  const data = fixture();
  data.bundle.tooltips[10] = tooltip;
  expect(savedFinderMarkers(10, data, source, 'en')).toBe(Outdated);
  expect(savedFinderMarkers(10, data, { ...source, tabs: [] }, 'en')).toBe(Outdated);
  expect(savedFinderMarkers(10, data, null, 'de')).toBe(Outdated);
  expect(savedFinderMarkers(10, data, source, 'fr')).toBe(0);
  data.bundle.tooltips[10] = {
    ...tooltip,
    compendium: { ...tooltip.compendium!, snapshot: cell },
    text: {
      ...tooltip.text,
      de: { ...tooltip.text.de!, sourceUpdatedAt: tooltip.text.en!.updatedAt },
    },
  };
  expect(savedFinderMarkers(10, data, source, 'en')).toBe(0);
  expect(savedFinderMarkers(10, data, source, 'de')).toBe(0);
});


it('caches its idle index and rolls the same marker kinds up without counts', async () => {
  const data = fixture();
  data.bundle.tooltips[11] = { ...tooltip, hash: 11 };
  const first = prepareFinderMarkers(data, source, 'en');
  expect(prepareFinderMarkers(data, source, 'en')).toBe(first);
  const index = await first;
  expect(rollupFinderMarkers([10, 11], index)).toBe(Missing | Outdated);
  const refreshed = {
    ...data,
    bundle: { ...data.bundle, tooltips: { ...data.bundle.tooltips, 10: tooltip } },
  };
  expect((await prepareFinderMarkers(refreshed, source, 'en')).get(10)).toBe(Outdated);
});


it('updates drafts, save/discard, and scheduled membership while mounted, with no flag-off store work', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const commits = vi.fn();
  const has = (label: string) => !!host.querySelector(`[role="img"][aria-label="${label}"]`);
  try {
    vi.stubEnv('VITE_SCHEDULED_ENABLED', '0');
    useDraftStore.setState({ drafts: {}, hydrated: true });
    await act(async () =>
      root.render(
        <Profiler id="markers" onRender={commits}>
          <FinderMarkers hashes={[10, 11]} flags={Missing | Outdated} />
        </Profiler>,
      ),
    );
    expect(has('Missing tooltip')).toBe(true);
    expect(has('Outdated')).toBe(true);
    expect(has('Scheduled')).toBe(false);
    expect(host.querySelector('[title]')).toBeNull();
    await act(async () => useDraftStore.getState().edit(tooltip, 'en', 'Draft', 'test'));
    expect(has('Unsaved changes')).toBe(true);
    commits.mockClear();
    await act(async () => useDraftStore.getState().edit(tooltip, 'en', 'Second edit', 'test'));
    expect(commits).not.toHaveBeenCalled();
    expect(host.querySelectorAll('[aria-label="Unsaved changes"]')).toHaveLength(1);
    await act(async () => useDraftStore.getState().discard(10));
    expect(has('Unsaved changes')).toBe(false);
    await act(async () =>
      useDraftStore.setState({ drafts: { 11: { base: tooltip, next: tooltip } } }),
    );
    expect(has('Unsaved changes')).toBe(true);
    await act(async () => useDraftStore.setState({ drafts: {} }));
    expect(has('Unsaved changes')).toBe(false);
    vi.stubEnv('VITE_SCHEDULED_ENABLED', '1');
    upcomingStore().setState({
      memberOf: {
        10: {
          id: 'batch',
          name: 'Batch',
          status: 'scheduled',
          hashes: [10],
          notBefore: null,
          revision: 1,
        },
      },
    });
    await act(async () => root.render(<FinderMarkers hashes={[10, 11]} />));
    expect(has('Scheduled')).toBe(true);
    // Scheduling off the Worker: a pending schedule (target time kept) and a failed one stay
    // marked, with the state in the accessible label; a pending draft save is not Scheduled.
    const member = (status: 'preparing' | 'needs_attention', notBefore: string | null) => ({
      memberOf: {
        10: { id: 'batch', name: 'Batch', status, hashes: [10], notBefore, revision: 2 },
      },
    });
    await act(async () => upcomingStore().setState(member('preparing', '2026-12-01T10:00:00Z')));
    expect(has('Scheduled · preparing')).toBe(true);
    await act(async () =>
      upcomingStore().setState(member('needs_attention', '2026-12-01T10:00:00Z')),
    );
    expect(has('Scheduled · needs attention')).toBe(true);
    expect(host.querySelector('[data-kind="attention"]')).not.toBeNull();
    await act(async () => upcomingStore().setState(member('preparing', null)));
    expect(host.querySelector('[data-kind="scheduled"], [data-kind="attention"]')).toBeNull();
    await act(async () => upcomingStore().setState({ memberOf: {} }));
    expect(has('Scheduled')).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});


it('keeps the marker tokens at 3:1 on base, hover, and selected rows in both themes', () => {
  const css = readFileSync('apps/web/src/ui/tokens.scss', 'utf8');
  for (const theme of ['dark', 'light']) {
    const body = css.split(`@mixin ${theme}-tokens {`)[1].split('\n}')[0];
    const tokens = Object.fromEntries(
      [...body.matchAll(/--([\w-]+):\s*(#[\da-f]{6});/g)].map((m) => [m[1], m[2]]),
    );
    for (const fg of ['warn', 'accent-ink', 'text2'])
      for (const bg of ['raised', 'hover', 'sel'])
        expect(
          contrastRatio(tokens[fg], tokens[bg]),
          `${theme}: ${fg} on ${bg}`,
        ).toBeGreaterThanOrEqual(3);
  }
});


it('defers saved-state indexing during editor focus and resumes after leaving the editor', async () => {
  vi.useFakeTimers();
  const editor = document.createElement('div');
  editor.className = 'cm-content';
  editor.tabIndex = 0;
  document.body.append(editor);
  editor.focus();
  const completed = vi.fn();
  try {
    const pending = prepareFinderMarkers(fixture(), null, 'en').then(completed);
    await vi.advanceTimersByTimeAsync(500);
    expect(completed).not.toHaveBeenCalled();
    editor.blur();
    await vi.runAllTimersAsync();
    await pending;
    expect(completed).toHaveBeenCalledOnce();
    expect(completed.mock.calls[0][0].get(10)).toBe(Missing);
  } finally {
    editor.remove();
    vi.useRealTimers();
  }
});
});

describe("FinderPicker", () => {
let host: HTMLDivElement;

let root: Root;

const change = vi.fn();

const sections: PickerSection[] = [
  {
    label: 'Armor',
    options: [
      { id: 'helm', label: 'Helmet', icon: '/common/a.png' },
      { id: 'gauntlets', label: 'Gauntlets' },
    ],
  },
  {
    label: 'Weapons',
    options: [
      { id: 'gun', label: 'Gun' },
      { id: 'glaive', label: 'Glaive' },
    ],
  },
];

const trigger = () => host.querySelector<HTMLButtonElement>('button[role="combobox"]')!;

const listbox = () => document.querySelector<HTMLElement>('[role="listbox"]');

const active = () => document.getElementById(trigger().getAttribute('aria-activedescendant') ?? '');

async function key(name: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {
    key: name,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  await act(async () => void trigger().dispatchEvent(event));
  return event;
}


beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  change.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <FinderPicker
        label="Category"
        sections={sections}
        value="gauntlets"
        onChange={change}
        icons
      />,
    ),
  );
  trigger().focus();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});


describe('FinderPicker', () => {
  it('is a closed select-only combobox showing the value, with no text field', () => {
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(trigger().getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger().textContent).toBe('Gauntlets');
    expect(document.querySelector('input')).toBeNull();
    expect(listbox()).toBeNull();
  });

  it('opens on ArrowDown at the current option, in labelled groups, with icon boxes', async () => {
    vi.useFakeTimers();
    await key('ArrowDown');
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(trigger().getAttribute('aria-controls')).toBe(listbox()!.id);
    expect(active()?.textContent).toBe('Gauntlets');
    expect(active()?.getAttribute('aria-selected')).toBe('true');
    const groups = [...listbox()!.querySelectorAll('[role="group"]')];
    expect(
      groups.map(
        (group) => document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent,
      ),
    ).toEqual(['Armor', 'Weapons']);
    // Every row has the icon box; only a row with an icon has an image.
    expect(listbox()!.querySelectorAll('[role="option"] > span[aria-hidden]')).toHaveLength(4);
    // The image itself arrives just after the list first paints.
    expect(listbox()!.querySelectorAll('img')).toHaveLength(0);
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(listbox()!.querySelectorAll('img')).toHaveLength(1);
    expect(document.activeElement).toBe(trigger());
  });

  it('moves with arrows and Home/End, and Enter chooses', async () => {
    await key('Enter');
    await key('ArrowDown');
    expect(active()?.textContent).toBe('Gun');
    await key('End');
    expect(active()?.textContent).toBe('Glaive');
    await key('Home');
    expect(active()?.textContent).toBe('Helmet');
    await key('ArrowDown');
    await key('ArrowDown');
    await key('Enter');
    expect(change).toHaveBeenCalledWith('gun');
    expect(listbox()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('type-ahead jumps by the typed prefix and cycles one repeated letter', async () => {
    await key('ArrowDown');
    await key('g', { timeStamp: 1 } as KeyboardEventInit);
    expect(active()?.textContent).toBe('Gun');
    await key('g');
    expect(active()?.textContent).toBe('Glaive');
  });

  it('Escape closes only the list, keeps the value, and does not bubble', async () => {
    await key('ArrowDown');
    await key('ArrowDown');
    const outer = vi.fn();
    document.body.addEventListener('keydown', outer);
    const event = await key('Escape');
    expect(event.defaultPrevented).toBe(true);
    expect(outer).not.toHaveBeenCalled();
    document.body.removeEventListener('keydown', outer);
    expect(listbox()).toBeNull();
    expect(change).not.toHaveBeenCalled();
  });

  it('a click on an option chooses it; choosing the current value reports nothing', async () => {
    await act(async () => trigger().click());
    const gauntlets = listbox()!.querySelector<HTMLElement>('[data-value="gauntlets"]')!;
    await act(async () => gauntlets.click());
    expect(change).not.toHaveBeenCalled();
    await act(async () => trigger().click());
    await act(async () => listbox()!.querySelector<HTMLElement>('[data-value="helm"]')!.click());
    expect(change).toHaveBeenCalledWith('helm');
  });
  it('reveals opening and keyboard highlights, but does not scroll on pointer hover', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      const offsets: Record<string, number> = { helm: 200, gauntlets: 300, gun: 400, glaive: 500 };
      return offsets[this.dataset.value ?? ''] ?? 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(28);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    await key('Enter');
    expect(listbox()!.scrollTop).toBe(228);
    const hover = listbox()!.querySelector<HTMLElement>('[data-value="helm"]')!;
    await act(async () => hover.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })));
    expect(active()).toBe(hover);
    expect(listbox()!.scrollTop).toBe(228);
    await key('End');
    expect(active()?.textContent).toBe('Glaive');
    expect(listbox()!.scrollTop).toBe(428);
    await key('Escape');
    await key('Enter');
    expect(active()?.textContent).toBe('Gauntlets');
    expect(listbox()!.scrollTop).toBe(228);
  });

  it.each(['Home', 'ArrowUp', 'h'])(
    'reveals a hovered row even when %s targets the same index',
    async (name) => {
      vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
        this: HTMLElement,
      ) {
        return this.dataset.value === 'helm' ? 210 : 300;
      });
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(28);
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
      await key('Enter');
      const hover = listbox()!.querySelector<HTMLElement>('[data-value="helm"]')!;
      await act(async () => hover.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })));
      expect(listbox()!.scrollTop).toBe(228);
      await key(name);
      expect(active()).toBe(hover);
      // The row stops below its pinned group heading (every element is 28px tall here).
      expect(listbox()!.scrollTop).toBe(210 - 28);
    },
  );

  it('in two columns scrolls the popup to reveal a row, with no pinned heading', async () => {
    await act(async () =>
      root.render(
        <FinderPicker
          label="Category"
          sections={sections}
          value="gauntlets"
          onChange={change}
          columns
        />,
      ),
    );
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.dataset.value === 'glaive' ? 400 : this.dataset.value === 'helm' ? 210 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(28);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    await key('Enter');
    const popup = listbox()!.parentElement!;
    expect(popup.hasAttribute('data-columns')).toBe(true);
    await key('End');
    expect(popup.scrollTop).toBe(328);
    expect(listbox()!.scrollTop).toBe(0);
    await key('Home');
    expect(popup.scrollTop).toBe(210);
  });
});
});

describe("PreviewLeaveGuard", () => {
type Router = ReturnType<typeof createMemoryRouter>;

let host: HTMLDivElement;

let root: Root;

let router: Router;

let show: Mock<() => void>;

let stopHost: () => void;


function Shell() {
  return (
    <>
      <PreviewLeaveGuard />
      <Link to="/review">Review</Link>
      <Link to="/t/12">Next item</Link>
      <Link to="/t/11">Variant</Link>
      <Outlet />
    </>
  );
}

function mount(entries: string[]) {
  router = createMemoryRouter(
    [
      {
        element: <Shell />,
        children: [
          { path: '/', element: <p>Start</p> },
          { path: '/t/:hash', element: <p>Item</p> },
          { path: '/review', element: <p>Review page</p> },
          { path: '/settings', element: <p>Settings</p> },
        ],
      },
    ],
    { initialEntries: entries, initialIndex: entries.length - 1 },
  );
  act(() => root.render(<RouterProvider router={router} />));
}

const path = () => router.state.location.pathname;

const dialog = () => host.querySelector('dialog');

const button = (name: string) =>
  [...host.querySelectorAll('button, a')].find(
    (element) => element.textContent?.replace(/(Enter|Esc)$/, '') === name,
  ) as HTMLElement | undefined;

function click(name: string) {
  act(() => {
    button(name)!.click();
  });
}

async function go(action: () => void | Promise<void>) {
  await act(async () => {
    await action();
  });
}


beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const values = new Map<string, string>([
    [reviewKey('anonymous'), JSON.stringify({ 10: { canonical: 10, dirty: 2, reviewed: 1 } })],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  });
  // jsdom has no modal dialogs: model the part the guard and the shortcut check rely on.
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  useDataStore.setState({
    data: {
      items: {
        10: { hash: 10, name: 'Demolitionist', categoryId: 'a', icon: '', enhancedHashes: [11] },
        11: { hash: 11, name: 'Enhanced', categoryId: 'a', icon: '', baseHash: 10 },
      },
      aliases: {},
      categories: [],
      bundle: { tooltips: {}, sourceCommit: 'abc' },
    } as unknown as EditorData,
  });
  useDraftStore.setState({ hydrated: true, drafts: {}, owner: null });
  usePreviewReviewStore.setState({ scope: null, entries: {}, prompt: null, host: null });
  show = vi.fn<() => void>();
  stopHost = usePreviewReviewStore.getState().registerHost({ show });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query }),
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  stopHost();
  delete (window as { matchMedia?: unknown }).matchMedia;
  vi.unstubAllGlobals();
});


describe('PreviewLeaveGuard', () => {
  it('lets an item with nothing unreviewed be left freely', async () => {
    mount(['/t/12']);
    await go(() => router.navigate('/review'));
    expect(path()).toBe('/review');
    expect(dialog()).toBeNull();
  });

  it('restores the unreviewed change after a reload and blocks a link before the page unmounts', async () => {
    mount(['/t/10']);
    expect(usePreviewReviewStore.getState().unreviewed(10)).toEqual([10]);
    click('Review');
    expect(path()).toBe('/t/10');
    expect(host.textContent).toContain('Item');
    expect(dialog()?.hasAttribute('open')).toBe(true);
    expect(dialog()?.textContent).toContain('Your changes to Demolitionist');
    expect(button('Show preview')?.hasAttribute('autofocus')).toBe(true);
  });

  it('undecided AI changes keep the person on the item: the prompt offers only Stay', async () => {
    mount(['/t/12']);
    setUnsavedWork({
      what: '2 AI changes',
      keeps: (to) => to === '/t/12',
      refusal: { title: 'Decide the AI changes first', body: 'Keep or Undo each one.' },
    });
    try {
      click('Review');
      expect(path()).toBe('/t/12');
      expect(dialog()?.textContent).toContain('Decide the AI changes first');
      const names = [...dialog()!.querySelectorAll('footer button')].map((b) => b.textContent);
      expect(names).toEqual(['StayEnter']);
      click('Stay');
      expect(dialog()).toBeNull();
      expect(path()).toBe('/t/12');
    } finally {
      setUnsavedWork(null);
    }
    await go(() => router.navigate('/review'));
    expect(path()).toBe('/review');
  });

  it('offers only Show preview and Stay, and Stay resets without replaying the target', async () => {
    mount(['/t/10']);
    click('Review');
    const names = [...dialog()!.querySelectorAll('footer button')].map((item) => item.textContent);
    expect(names).toEqual(['Show previewEnter', 'StayEsc']);
    expect(dialog()?.textContent).toContain('Leaving is possible once the preview has been shown.');
    click('Stay');
    expect(dialog()).toBeNull();
    expect(path()).toBe('/t/10');
    expect(show).not.toHaveBeenCalled();
    await go(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(path()).toBe('/t/10');
  });

  it('Escape means Stay, and the compact prompt has no separate close button', async () => {
    mount(['/t/10']);
    click('Review');
    act(() => {
      dialog()!.dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    expect(dialog()).toBeNull();
    expect(path()).toBe('/t/10');
    click('Review');
    expect(dialog()!.querySelector('[aria-label="Close dialog"]')).toBeNull();
  });

  it('Show preview stays on the item and then shows the column once the dialog is gone', async () => {
    mount(['/t/10']);
    click('Review');
    show.mockImplementation(() => expect(dialog()).toBeNull());
    click('Show preview');
    expect(path()).toBe('/t/10');
    expect(show).toHaveBeenCalledTimes(1);
    click('Review');
    expect(path()).toBe('/t/10');
  });

  it('allows a deliberate navigation after the preview rendered the change, and re-arms on a later edit', async () => {
    mount(['/t/10']);
    click('Review');
    click('Stay');
    act(() => usePreviewReviewStore.getState().acknowledge(10, 2));
    click('Review');
    expect(path()).toBe('/review');
    expect(dialog()).toBeNull();
    await go(() => router.navigate('/t/10'));
    act(() => {
      usePreviewReviewStore.setState({
        entries: { 10: { canonical: 10, dirty: 3, reviewed: 2 } },
      });
    });
    await go(() => router.navigate('/'));
    expect(path()).toBe('/t/10');
    expect(dialog()).not.toBeNull();
  });

  it('blocks Back, Forward and programmatic navigation, both push and replace', async () => {
    mount(['/', '/t/10']);
    for (const target of ['/review', '/']) {
      await go(() => router.navigate(target));
      expect(path()).toBe('/t/10');
      click('Stay');
    }
    await go(() => router.navigate('/review', { replace: true }));
    expect(path()).toBe('/t/10');
    click('Stay');
    await go(() => router.navigate(-1));
    expect(path()).toBe('/t/10');
    expect(dialog()).not.toBeNull();
    click('Stay');
    expect(dialog()).toBeNull();
    expect(router.state.historyAction).toBe('POP');
  });

  it('does not block moving between an item and its variants, or opening Settings', async () => {
    mount(['/t/10']);
    await go(() => click('Variant'));
    expect(path()).toBe('/t/11');
    expect(dialog()).toBeNull();
    await go(() => router.navigate('/t/10'));
    await go(() => router.navigate('/settings'));
    expect(path()).toBe('/settings');
  });

  it('does not guard phones', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({ matches: query.includes('700px'), media: query }),
    });
    mount(['/t/10']);
    click('Review');
    expect(path()).toBe('/review');
  });

  it('is invisible without a preview host', async () => {
    stopHost();
    mount(['/t/10']);
    usePreviewReviewStore.setState({ entries: { 10: { canonical: 10, dirty: 1, reviewed: 0 } } });
    click('Review');
    expect(path()).toBe('/review');
  });

  it('shows a prompt for a refused stepping gesture and keeps the shortcut check closed while it is open', async () => {
    mount(['/t/10']);
    expect(workspaceShortcutsBlocked(new Event('wheel'))).toBe(false);
    act(() => {
      expect(usePreviewReviewStore.getState().requestLeave('/t/10', '/t/12')).toBe(false);
    });
    expect(dialog()?.hasAttribute('open')).toBe(true);
    expect(workspaceShortcutsBlocked(new Event('wheel'))).toBe(true);
    click('Stay');
    expect(dialog()).toBeNull();
    expect(usePreviewReviewStore.getState().prompt).toBeNull();
    expect(workspaceShortcutsBlocked(new Event('wheel'))).toBe(false);
  });

  it('stops watching the drafts when it unmounts', async () => {
    mount(['/t/10']);
    act(() => root.unmount());
    root = createRoot(host);
    useDraftStore.setState({ drafts: { 12: { base: stub(12, 'a'), next: stub(12, 'b') } } });
    expect(usePreviewReviewStore.getState().entries[12]).toBeUndefined();
  });
});


function stub(hash: number, text: string) {
  return { hash, text: { en: { text, updatedAt: '', updatedBy: '' } }, associated: [] };
}
});
