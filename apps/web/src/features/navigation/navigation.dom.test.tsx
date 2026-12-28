// @vitest-environment jsdom
import { act, createContext, createElement, Profiler, useContext, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dataVersion, type CompendiumData, type Tooltip } from '@clarity/core';
import { checkDataVersion } from '../../services/dataVersion';
import { DraftList, draftRows } from './DraftList';
import { afterPaint, FinderIcon } from './FinderIcon';
import { type EditorData, useDataStore } from '../../stores/data';
import { clashError, useDraftStore } from '../../stores/drafts';
import { upcomingStore } from '../tooltip/UpcomingSwitch.store';
import { contrastRatio } from '../compendium/sheetSurface';
import { readFileSync } from 'node:fs';
import { FinderMarkers } from './FinderMarkers';
import { Missing, Outdated, prepareFinderMarkers, rollupFinderMarkers, savedFinderMarkers } from './finderMarkerState';
import { FinderPicker, type PickerSection } from './FinderPicker';
import { createMemoryRouter, Link, MemoryRouter, Outlet, Route, RouterProvider, Routes, useLocation } from 'react-router-dom';
import { workspaceShortcutsBlocked } from '../../ui/interaction';
import { LeaveGuard } from './LeaveGuard';
import { setUnsavedWork } from '../../stores/leaveGuard';
import { ShellOverlay } from './ShellOverlay';
import { ShellSlot, ShellSlotHost, ShellSlotsProvider } from './ShellSlots';
import { picker } from './finderPicker.testUtils';
import { beginSteppingFrame, disposeSteppingActivity, holdSteppingKey, jumpTo, mayRestOn, publishSteppingTarget, pulseStepping, recordSteppingWorkspaceWork, settleStepping, useSteppingActivity } from './steppingActivity';
import { renderToStaticMarkup } from 'react-dom/server';
import { TooltipPreview } from '../preview/TooltipPreview';
import { editorName, exoticPiece, listName, navigationGroups, sharesAllOwners } from './catalog';
import { presentCategories } from '../../services/categoryLabels';
import { TooltipNavigation } from './TooltipNavigation';
import { exoticArmourRowIcon, previewPieceIcon } from './groupIcons';
import { useConflictStore } from '../../stores/conflicts';
import { useLateSaves } from '../../services/save/lateSaves';
import { useShellNotices } from './useShellNotices';

/** Icons that wait for the paint show in one go: this ends with them, however late the frame is. */
const iconsShown = () => act(() => new Promise<void>((resolve) => afterPaint(resolve)));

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
      { key: 1, time: changedAt },
      { key: 2, time: '2026-11-01T00:00:02Z' },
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
      }).map(({ key }) => key),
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
    const byHash = [...rows].sort((a, b) => Number(a.key) - Number(b.key));
    expect(byHash.map(({ key, kind, languages }) => [key, kind, languages])).toEqual([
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
    const last = rows.at(-1)!.key;
    expect(tree().getAttribute('aria-activedescendant')).toBe(`draft-row-${last}`);
    expect(host.querySelector(`#draft-row-${last}`)).not.toBeNull();
  });
});
});


describe("FinderIcon", () => {
let host: HTMLDivElement;

let root: Root;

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
  // Not awaited: a slow machine could reach the next frame before the check for the empty box.
  act(() => root.render(<FinderIcon icon="/common/a.png" />));
  expect(host.querySelector('span[aria-hidden]')).not.toBeNull();
  expect(image()).toBeNull();
  await iconsShown();
  expect(image()?.getAttribute('src')).toBe('https://www.bungie.net/common/a.png');
});


it('a failed icon leaves the box empty; a recycled row with another icon shows it', async () => {
  await act(async () => root.render(<FinderIcon icon="/common/broken.png" />));
  await iconsShown();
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


describe("LeaveGuard", () => {
type Router = ReturnType<typeof createMemoryRouter>;

let host: HTMLDivElement;

let root: Root;

let router: Router;

let values: Map<string, string>;


function Shell() {
  return (
    <>
      <LeaveGuard />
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
  // As in a browser: the stored keys are the object's own, the methods are not.
  values = new Map();
  vi.stubGlobal(
    'localStorage',
    new Proxy(
      {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
        removeItem: (key: string) => void values.delete(key),
      },
      {
        ownKeys: () => [...values.keys()],
        getOwnPropertyDescriptor: (_, key) => ({
          value: values.get(String(key)),
          enumerable: true,
          configurable: true,
        }),
      },
    ),
  );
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
  delete (window as { matchMedia?: unknown }).matchMedia;
  vi.unstubAllGlobals();
});


describe('LeaveGuard', () => {
  it('lets an edited item be left by a link, Back, push, and replace', async () => {
    useDraftStore.setState({ drafts: { 10: { base: stub(10, 'a'), next: stub(10, 'b') } } });
    mount(['/', '/t/10']);
    await go(() => click('Next item'));
    expect(path()).toBe('/t/12');
    await go(() => router.navigate(-1));
    expect(path()).toBe('/t/10');
    await go(() => router.navigate(-1));
    expect(path()).toBe('/');
    await go(() => router.navigate('/t/10'));
    await go(() => router.navigate('/review', { replace: true }));
    expect(path()).toBe('/review');
    expect(dialog()).toBeNull();
  });

  it('removes the stored records of the old preview rule, for every account, and nothing else', () => {
    values.set('clarity-preview-review:v1:anonymous', '{"10":{"canonical":10}}');
    values.set('clarity-preview-review:v1:7', 'not JSON');
    values.set('clarity-settings:7', '{}');
    mount(['/t/10']);
    expect([...values.keys()]).toEqual(['clarity-settings:7']);
  });

  it('works without browser storage', () => {
    vi.stubGlobal('localStorage', undefined);
    mount(['/t/10']);
    expect(host.textContent).toContain('Item');
  });

  it('undecided AI changes keep the person on the item: the prompt offers only Stay', async () => {
    mount(['/t/12']);
    setUnsavedWork({
      what: '2 AI changes',
      keeps: (to) => to === '/t/12',
      refusal: { title: 'Decide the AI changes first', body: 'Keep or Reject each one.' },
    });
    try {
      click('Review');
      expect(path()).toBe('/t/12');
      expect(dialog()?.textContent).toContain('Decide the AI changes first');
      const names = [...dialog()!.querySelectorAll('footer button')].map((b) => b.textContent);
      expect(names).toEqual(['StayEnter']);
      expect(workspaceShortcutsBlocked(new Event('wheel'))).toBe(true);
      click('Stay');
      expect(dialog()).toBeNull();
      expect(path()).toBe('/t/12');
    } finally {
      setUnsavedWork(null);
    }
    await go(() => router.navigate('/review'));
    expect(path()).toBe('/review');
  });

  it('unsaved permissions ask on Back too: Stay keeps them, Leave discards them', async () => {
    mount(['/', '/t/12']);
    setUnsavedWork({ what: '3 unsaved permission changes', keeps: (to) => to === '/t/12' });
    try {
      await go(() => router.navigate(-1));
      expect(path()).toBe('/t/12');
      expect(dialog()?.textContent).toContain('You have 3 unsaved permission changes.');
      act(() => {
        dialog()!.dispatchEvent(new Event('cancel', { cancelable: true }));
      });
      expect(dialog()).toBeNull();
      expect(path()).toBe('/t/12');
      await go(() => router.navigate(-1));
      await go(() => click('Leave and discard'));
      expect(path()).toBe('/');
      expect(dialog()).toBeNull();
    } finally {
      setUnsavedWork(null);
    }
  });
});


function stub(hash: number, text: string) {
  return { hash, text: { en: { text, updatedAt: '', updatedBy: '' } }, associated: [] };
}
});

describe("ShellOverlay", () => {
let host: HTMLDivElement;

let root: Root;


function Pair({ keepMounted = false, modal = true }: { keepMounted?: boolean; modal?: boolean }) {
  const [open, setOpen] = useState<'a' | 'b' | null>(null);
  const a = useRef<HTMLButtonElement>(null);
  const b = useRef<HTMLButtonElement>(null);
  return (
    <div id="shell-root">
      <button ref={a} type="button" data-testid="open-a" onClick={() => setOpen('a')}>
        A
      </button>
      <button ref={b} type="button" data-testid="open-b" onClick={() => setOpen('b')}>
        B
      </button>
      <ShellOverlay
        open={open === 'a'}
        onClose={() => setOpen((value) => (value === 'a' ? null : value))}
        label="Overlay A"
        anchorRef={a}
        keepMounted={keepMounted}
        modal={modal}
      >
        <button type="button" data-testid="a-first">
          first
        </button>
        <button type="button" data-testid="a-last">
          last
        </button>
        {/* Out of the Tab order (a list row's mouse-only action): never the trap's edge. */}
        <button type="button" tabIndex={-1}>
          skipped
        </button>
      </ShellOverlay>
      <ShellOverlay
        open={open === 'b'}
        onClose={() => setOpen((value) => (value === 'b' ? null : value))}
        label="Overlay B"
        anchorRef={b}
      >
        <button type="button">only</button>
      </ShellOverlay>
    </div>
  );
}


const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;

const click = (element: Element) => act(async () => (element as HTMLElement).click());

async function key(target: Element, name: string, shiftKey = false) {
  const event = new KeyboardEvent('keydown', {
    key: name,
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => void target.dispatchEvent(event));
  return event;
}

/** Past the deferred inert: the next animation frame, then a task after it. */
const afterFrame = () =>
  act(
    async () =>
      void (await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))),
  );

const marker = () =>
  [...document.querySelectorAll('[data-shell-overlay]')].map((e) =>
    e.getAttribute('data-shell-overlay'),
  );


beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.querySelectorAll('dialog').forEach((dialog) => dialog.remove());
  document.body.style.overflow = '';
});


describe('ShellOverlay', () => {
  it('dismisses for a portaled dialog only if it belongs to a different opener', async () => {
    await act(async () => root.render(<Pair />));
    await click(q('open-a'));
    q('a-first').setAttribute('aria-controls', 'save-markup-test');
    const popup = document.createElement('section');
    popup.id = 'save-markup-test';
    popup.setAttribute('role', 'dialog');
    const copy = document.createElement('button');
    popup.append(copy);
    document.body.append(popup);
    try {
      await act(async () => copy.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
      expect(marker()).toEqual(['Overlay A']);
      popup.id = 'unrelated-markup-test';
      await act(async () => copy.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
      expect(marker()).toEqual([]);
    } finally {
      popup.remove();
    }
  });

  it('marks itself, moves focus in, and Escape closes it and returns focus to the anchor', async () => {
    await act(async () => root.render(<Pair />));
    await click(q('open-a'));
    expect(workspaceShortcutsBlocked(new Event('wheel'))).toBe(true);
    expect(marker()).toEqual(['Overlay A']);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Overlay A');
    await key(document.activeElement!, 'Escape');
    expect(workspaceShortcutsBlocked(new Event('wheel'))).toBe(false);
    expect(marker()).toEqual([]);
    expect(document.activeElement).toBe(q('open-a'));
  });

  it('shows one overlay at a time: opening another closes the first', async () => {
    await act(async () => root.render(<Pair />));
    await click(q('open-a'));
    expect(marker()).toEqual(['Overlay A']);
    // The first overlay makes the shell inert, so a second opens from an outside click path:
    await act(async () => q('open-b').click());
    expect(marker()).toEqual(['Overlay B']);
  });

  it('keeps Tab inside a modal overlay and wraps at both ends', async () => {
    await act(async () => root.render(<Pair />));
    await click(q('open-a'));
    q('a-last').focus();
    expect((await key(q('a-last'), 'Tab')).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(q('a-first'));
    expect((await key(q('a-first'), 'Tab', true)).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(q('a-last'));
  });

  it('makes the shell inert only while a modal overlay is open, after its opening frame', async () => {
    await act(async () => root.render(<Pair />));
    const shell = document.getElementById('shell-root')!;
    await click(q('open-a'));
    // Not in the opening commit (it would restyle the page inside the click); focus is in already.
    expect(shell.hasAttribute('inert')).toBe(false);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Overlay A');
    await afterFrame();
    expect(shell.hasAttribute('inert')).toBe(true);
    await key(document.activeElement!, 'Escape');
    expect(shell.hasAttribute('inert')).toBe(false);
  });

  it('a close before the deferred inert lands leaves the shell interactive', async () => {
    await act(async () => root.render(<Pair />));
    const shell = document.getElementById('shell-root')!;
    await click(q('open-a'));
    await key(document.activeElement!, 'Escape');
    await afterFrame();
    expect(shell.hasAttribute('inert')).toBe(false);
  });

  it('switching overlays before the deferral leaves one inert, removed on the last close', async () => {
    await act(async () => root.render(<Pair />));
    const shell = document.getElementById('shell-root')!;
    await click(q('open-a'));
    await click(q('open-b'));
    expect(marker()).toEqual(['Overlay B']);
    await afterFrame();
    expect(shell.hasAttribute('inert')).toBe(true);
    await key(document.activeElement!, 'Escape');
    await afterFrame();
    expect(shell.hasAttribute('inert')).toBe(false);
  });

  it('keeps an inert another owner set before it opened', async () => {
    await act(async () => root.render(<Pair />));
    const shell = document.getElementById('shell-root')!;
    shell.setAttribute('inert', 'other');
    await act(async () => q('open-a').click());
    await afterFrame();
    await key(document.activeElement!, 'Escape');
    await afterFrame();
    expect(shell.getAttribute('inert')).toBe('other');
  });

  it('keeps Tab inside during the opening frame, before the shell is inert', async () => {
    await act(async () => root.render(<Pair />));
    const shell = document.getElementById('shell-root')!;
    await click(q('open-a'));
    expect(shell.hasAttribute('inert')).toBe(false);
    q('a-last').focus();
    expect((await key(q('a-last'), 'Tab')).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(q('a-first'));
    expect((await key(q('a-first'), 'Tab', true)).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(q('a-last'));
  });

  it('a menu (non-modal) leaves the page interactive and closes when Tab leaves it', async () => {
    await act(async () => root.render(<Pair modal={false} />));
    const shell = document.getElementById('shell-root')!;
    await click(q('open-a'));
    expect(shell.hasAttribute('inert')).toBe(false);
    q('a-last').focus();
    await key(q('a-last'), 'Tab');
    expect(marker()).toEqual([]);
  });

  it('closes on an outside press but not on a press inside or on its own anchor', async () => {
    await act(async () => root.render(<Pair modal={false} />));
    await click(q('open-a'));
    await act(async () => {
      q('a-first').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(marker()).toEqual(['Overlay A']);
    await act(async () => {
      q('open-a').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(marker()).toEqual(['Overlay A']);
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(marker()).toEqual([]);
  });

  it('leaves Escape and Tab to a native dialog above it', async () => {
    await act(async () => root.render(<Pair />));
    await click(q('open-a'));
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    document.body.append(dialog);
    const escape = await key(q('a-first'), 'Escape');
    expect(escape.defaultPrevented).toBe(false);
    expect(marker()).toEqual(['Overlay A']);
    expect((await key(q('a-last'), 'Tab')).defaultPrevented).toBe(false);
  });

  it('keeps children mounted but hidden while closed, and unmarked', async () => {
    await act(async () => root.render(<Pair keepMounted />));
    expect(q('a-first')).not.toBeNull();
    expect(q('a-first').closest('[hidden]')).not.toBeNull();
    expect(marker()).toEqual([]);
    await click(q('open-a'));
    expect(q('a-first').closest('[hidden]')).toBeNull();
    expect(marker()).toEqual(['Overlay A']);
  });
});
});


describe("ShellSlots", () => {
let host: HTMLDivElement;

let root: Root;

const Theme = createContext('none');

const slot = (name: string) => host.querySelector(`[data-shell-slot="${name}"]`)!;


function Layout({ children }: { children?: React.ReactNode }) {
  return (
    <ShellSlotsProvider>
      <ShellSlotHost name="left" />
      <ShellSlotHost name="finder" />
      <main>{children}</main>
    </ShellSlotsProvider>
  );
}

function Echo() {
  return <span>{useContext(Theme)}</span>;
}

function show(node: React.ReactNode) {
  act(() => root.render(<Layout>{node}</Layout>));
}


beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});


describe('shell slots', () => {
  it('renders a route’s slot content inside the Layout’s host, not where it was written', () => {
    show(
      <section>
        <ShellSlot name="left">Preview column</ShellSlot>
        Page body
      </section>,
    );
    expect(slot('left').textContent).toBe('Preview column');
    expect(host.querySelector('main')!.textContent).toBe('Page body');
    expect(slot('finder').textContent).toBe('');
  });

  it('keeps the publisher’s own context and state: one subtree, never a second copy', () => {
    let mounts = 0;
    function Counter() {
      const [count, setCount] = useState(() => ++mounts);
      return (
        <button type="button" onClick={() => setCount(count + 10)}>
          {count}
        </button>
      );
    }
    show(
      <Theme.Provider value="dark">
        <ShellSlot name="left">
          <Echo />
          <Counter />
        </ShellSlot>
      </Theme.Provider>,
    );
    expect(slot('left').textContent).toBe('dark1');
    act(() => slot('left').querySelector('button')!.click());
    expect(slot('left').textContent).toBe('dark11');
    show(
      <Theme.Provider value="light">
        <ShellSlot name="left">
          <Echo />
          <Counter />
        </ShellSlot>
      </Theme.Provider>,
    );
    expect(slot('left').textContent).toBe('light11');
    expect(mounts).toBe(1);
  });

  it('empties the slot when its route unmounts', () => {
    show(<ShellSlot name="left">Route A</ShellSlot>);
    show(<p>No publisher</p>);
    expect(slot('left').textContent).toBe('');
  });

  it('lets the newest route own a slot, and a route leaving late cannot clear it', () => {
    function Routes({ a, b }: { a: boolean; b: boolean }) {
      return (
        <>
          {a && <ShellSlot name="left">Route A</ShellSlot>}
          {b && <ShellSlot name="left">Route B</ShellSlot>}
        </>
      );
    }
    show(<Routes a b={false} />);
    expect(slot('left').textContent).toBe('Route A');
    // B arrives while A has not unmounted yet: B owns the slot and A renders nothing.
    show(<Routes a b />);
    expect(slot('left').textContent).toBe('Route B');
    // A's late cleanup finds it is no longer the owner.
    show(<Routes a={false} b />);
    expect(slot('left').textContent).toBe('Route B');
    show(<Routes a={false} b={false} />);
    expect(slot('left').textContent).toBe('');
  });

  it('keeps separate slots independent and survives a strict-mode style remount', () => {
    show(
      <>
        <ShellSlot name="left">Left</ShellSlot>
        <ShellSlot name="finder">Finder</ShellSlot>
      </>,
    );
    expect(slot('left').textContent).toBe('Left');
    expect(slot('finder').textContent).toBe('Finder');
    show(<ShellSlot name="finder">Finder</ShellSlot>);
    expect(slot('left').textContent).toBe('');
    expect(slot('finder').textContent).toBe('Finder');
  });

  it('refuses to be used outside a Layout', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => act(() => root.render(<ShellSlot name="left">x</ShellSlot>))).toThrow('Layout');
    error.mockRestore();
    root = createRoot(host);
  });
});
});


describe("exoticArmour", () => {
// Shapes follow the generator's items.json: the perk carries its owning pieces, not the pieces.
const perk = (hash: number, name: string, extra = {}) => ({
  hash,
  name,
  icon: '',
  categoryId: 'armor-trait-exotic',
  inGameDescription: '',
  ...extra,
});

const contraverse = '/common/destiny2_content/icons/contraverse.jpg';

const aeonOwners = {
  owners: [796577360, 859709617, 1654461647, 2615220262],
  ownerNames: {
    796577360: 'Aeon Safe',
    859709617: 'Aeon Soul',
    1654461647: 'Aeon Safe',
    2615220262: 'Aeon Swift',
  },
};

const data = {
  categories: [
    { id: 'armor-trait-exotic', label: 'Exotic Armor', group: 'Armor', order: 10 },
    { id: 'weapon-perk', label: 'Weapon Parts', group: 'Weapons', order: 20 },
  ],
  items: {
    101: perk(101, 'Chaotic Exchanger', {
      icon: '/common/destiny2_content/icons/perk-101.png',
      itemHash: 1906093346,
      itemName: 'Contraverse Hold',
      owners: [1906093346, 3261527845],
      ownerNames: { 1906093346: 'Contraverse Hold', 3261527845: 'Contraverse Hold' },
      ownerIcons: { 3261527845: '/common/reissue.jpg', 1906093346: contraverse },
    }),
    // Owner-less in the data: only itemHash/itemName name the piece.
    102: perk(102, 'Praxic Lift', { itemHash: 77, itemName: 'Praxic Vestment' }),
    103: perk(103, 'Sect of Force', {
      icon: '/common/destiny2_content/icons/perk-103.png',
      itemHash: 796577360,
      itemName: 'Aeon Safe',
      ...aeonOwners,
    }),
    4: perk(4, 'Sect of Insight', { itemHash: 796577360, itemName: 'Aeon Safe', ...aeonOwners }),
    // Not a piece-linked perk: stays as it is.
    5: perk(5, 'Orphan Perk'),
    20: { ...perk(20, 'Outlaw'), categoryId: 'weapon-perk' },
  },
  aliases: {},
  bundle: {
    sourceCommit: 'fixture',
    generatedAt: '2026-11-03T00:00:00Z',
    tooltips: {},
    permissions: { users: {} },
    pushed: {},
  },
} as unknown as EditorData;


const exotic = (source = data, query = '') =>
  navigationGroups(source, query)
    .flatMap((group) => group.sections)
    .find((section) => section.id === 'armor-trait-exotic');


describe('exotic armour in the list', () => {
  it('lists the armour piece, labelled as exotic armour, and opens the same perk hash', () => {
    const section = exotic()!;
    expect(section.label).toBe('Exotic Armor');
    expect(section.items.map((entry) => [entry.hash, entry.name, entry.perkName])).toEqual([
      [103, 'Aeon Safe/Soul/Swift · Sect of Force', 'Sect of Force'],
      [4, 'Aeon Safe/Soul/Swift · Sect of Insight', 'Sect of Insight'],
      [101, 'Contraverse Hold', 'Chaotic Exchanger'],
      [5, 'Orphan Perk', undefined],
      [102, 'Praxic Vestment', 'Praxic Lift'],
    ]);
  });

  it('leaves other categories and the item data itself unchanged', () => {
    expect(data.items[101].name).toBe('Chaotic Exchanger');
    const weapons = navigationGroups(data, '')
      .flatMap((group) => group.sections)
      .find((section) => section.id === 'weapon-perk')!;
    expect(weapons.label).toBe('Weapon Parts');
    expect(weapons.items.map((entry) => entry.name)).toEqual(['Outlaw']);
    expect(listName(data.items[20], data)).toBe('Outlaw');
    expect(listName(data.items[101], data)).toBe('Contraverse Hold');
  });

  it('finds a piece by its own name, by any of a set, and by its perk name', () => {
    for (const query of ['contraverse', 'CONTRAVERSE hold', 'chaotic', 'exchanger']) {
      expect(exotic(data, query)!.items.map((entry) => entry.hash)).toEqual([101]);
    }
    expect(exotic(data, 'praxic vest')!.items.map((entry) => entry.hash)).toEqual([102]);
    expect(exotic(data, 'lift')!.items.map((entry) => entry.hash)).toEqual([102]);
    expect(exotic(data, 'aeon soul')!.items.map((entry) => entry.hash)).toEqual([103, 4]);
    expect(exotic(data, 'sect of insight')!.items.map((entry) => entry.hash)).toEqual([4]);
    expect(exotic(data, 'nothing here')).toBeUndefined();
  });
});


describe('exotic armour row icons', () => {
  it('shows the piece icon for one piece and the perk icon for several', () => {
    expect(exoticArmourRowIcon(data.items[101])).toBe(contraverse);
    expect(exoticArmourRowIcon(data.items[103])).toBe(
      '/common/destiny2_content/icons/perk-103.png',
    );
    // Owner-less in the data (itemHash only): an unknown piece keeps an empty box.
    expect(exoticArmourRowIcon(data.items[102])).toBe('');
    expect(
      exoticArmourRowIcon(
        perk(7, 'Lone', {
          icon: '/p.png',
          itemHash: 1906093346,
          ownerIcons: { 1906093346: contraverse },
        }) as never,
      ),
    ).toBe(contraverse);
    // Other categories keep the row's own icon.
    expect(exoticArmourRowIcon(data.items[20])).toBeUndefined();
  });

  it('uses itemHash for Eunoia when generator owners are absent, including the preview', () => {
    const eunoia = perk(2826938963, "Consul's Pitch", {
      icon: '/common/destiny2_content/icons/ae8c3388b411cf880f9dd76de7e79072.png',
      itemHash: 3481695565,
      itemName: 'Eunoia',
      ownerIcons: { 3481695565: '/common/eunoia.jpg' },
    });
    const icon = '/common/eunoia.jpg';
    for (const owners of [undefined, []]) {
      const item = { ...eunoia, owners };
      expect(exoticArmourRowIcon(item as never)).toBe(icon);
      expect(exoticPiece(item as never)).toBe('Eunoia');
      expect(editorName(item as never)).toBe("Eunoia · Consul's Pitch");
      expect(previewPieceIcon(item as never)).toBe(icon);
    }
    expect(exoticArmourRowIcon(perk(9, 'Unknown', { icon: '/perk.png' }) as never)).toBe('');
  });

  it('leaves the box empty for a piece without an icon, never another icon', () => {
    const missing = perk(8, 'Unknown Perk', {
      icon: '/common/destiny2_content/icons/perk-8.png',
      owners: [11, 12],
      ownerNames: { 11: 'Unlisted Piece', 12: 'Unlisted Piece' },
    });
    expect(exoticArmourRowIcon(missing as never)).toBe('');
  });
});


describe('exotic class items', () => {
  // Generator shape (v2 f9a3a36): every class item perk is on all three class items.
  const spirit = {
    ...perk(30, 'Spirit of the Swarm', {
      icon: '/common/destiny2_content/icons/spirit-30.png',
      owners: [266021826, 2273643087, 2809120022],
      ownerNames: { 266021826: 'Stoicism', 2273643087: 'Solipsism', 2809120022: 'Relativism' },
    }),
    categoryId: 'armor-trait-exotic-class-item',
  };
  const withClassItems = {
    ...data,
    categories: presentCategories([
      ...data.categories,
      {
        id: 'armor-trait-exotic-class-item',
        label: 'Exotic Class Item Perks',
        group: 'Armor',
        order: 11,
      },
    ]),
    items: { ...data.items, 30: spirit },
  } as unknown as EditorData;
  const sections = () => navigationGroups(withClassItems, '').flatMap((group) => group.sections);

  it('lists every class item perk in its own category, after Exotic Armor', () => {
    const ids = sections().map((section) => section.id);
    expect(ids.indexOf('armor-trait-exotic-class-item')).toBe(
      ids.indexOf('armor-trait-exotic') + 1,
    );
    const section = sections().find((entry) => entry.id === 'armor-trait-exotic-class-item')!;
    expect(section.label).toBe('Exotic Class Items');
    expect(section.grouping).toBeUndefined();
    expect(section.items.map((entry) => [entry.hash, entry.name])).toEqual([
      [30, 'Spirit of the Swarm'],
    ]);
    expect(
      sections()
        .find((entry) => entry.id === 'armor-trait-exotic')!
        .items.some((entry) => entry.hash === 30),
    ).toBe(false);
  });

  it('drops the per-row shared mark only where every entry has the same owners', () => {
    const other = { ...spirit, hash: 31, name: 'Spirit of the Star-Eater' };
    expect(sharesAllOwners([spirit, other] as never)).toBe(true);
    expect(sharesAllOwners([spirit, { ...other, owners: [266021826, 2273643087] }] as never)).toBe(
      false,
    );
    expect(sharesAllOwners([spirit] as never)).toBe(false);
    expect(sharesAllOwners([data.items[101], data.items[102]])).toBe(false);
  });

  it('keeps the perk name and the perk icon', () => {
    expect(editorName(spirit as never)).toBe('Spirit of the Swarm');
    expect(exoticArmourRowIcon(spirit as never)).toBeUndefined();
  });
});


describe('exotic armour in the editor headings', () => {
  it('names the open item "Piece · Perk", and leaves every other item alone', () => {
    expect(editorName(data.items[101])).toBe('Contraverse Hold · Chaotic Exchanger');
    expect(editorName(data.items[102])).toBe('Praxic Vestment · Praxic Lift');
    expect(editorName(data.items[103])).toBe('Aeon Safe/Soul/Swift · Sect of Force');
    expect(editorName(data.items[5])).toBe('Orphan Perk');
    expect(editorName(data.items[20])).toBe('Outlaw');
    expect(exoticPiece(data.items[20])).toBeUndefined();
    expect(data.items[101].name).toBe('Chaotic Exchanger');
  });

  it('keeps the piece of a perk named after it, so the perk name still shows', () => {
    const striders = perk(6, 'Blastwave Striders', {
      itemHash: 1188437342,
      itemName: 'Blastwave Striders',
      owners: [1188437342],
      ownerNames: { 1188437342: 'Blastwave Striders' },
    }) as unknown as EditorData['items'][number];
    expect(exoticPiece(striders)).toBe('Blastwave Striders');
    expect(editorName(striders)).toBe('Blastwave Striders · Blastwave Striders');
  });

  it('shows the piece above the perk in the preview header, only when there is one', () => {
    const markup = (piece?: string, pieceIcon?: string) =>
      renderToStaticMarkup(
        <TooltipPreview
          text=""
          lang="en"
          name="Chaotic Exchanger"
          piece={piece}
          pieceIcon={pieceIcon}
          icon="/common/destiny2_content/icons/perk-101.png"
          globals={{ variables: '', titles: '' }}
        />,
      );
    const header = document.createElement('div');
    header.innerHTML = markup('Contraverse Hold');
    expect(header.querySelector('header')?.textContent).toBe('Contraverse HoldChaotic Exchanger');
    expect(header.querySelector('header [title]')).toBeNull();
    expect(markup()).not.toContain('Contraverse');
    // The piece icon sits in the piece row; the perk keeps its own icon beside the identity.
    const withIcon = markup('Contraverse Hold', '/common/destiny2_content/icons/piece.jpg');
    header.innerHTML = withIcon;
    expect([...header.querySelectorAll('img')].map((image) => image.src)).toEqual([
      'https://www.bungie.net/common/destiny2_content/icons/perk-101.png',
      'https://www.bungie.net/common/destiny2_content/icons/piece.jpg',
    ]);
    expect(
      header.querySelector('img[src$="piece.jpg"]')?.parentElement?.nextElementSibling?.textContent,
    ).toBe('Contraverse Hold');
    // A piece missing from the icon file keeps an empty box; no piece icon without a piece name.
    header.innerHTML = markup('Contraverse Hold', '');
    expect(header.querySelectorAll('img')).toHaveLength(1);
    expect(header.querySelector('[class*="pieceName"]')?.previousElementSibling?.textContent).toBe(
      '',
    );
    expect(markup('', '/common/destiny2_content/icons/piece.jpg')).not.toContain('piece.jpg');
  });

  it('gives the header the piece icon only for a named single piece', () => {
    expect(previewPieceIcon(data.items[101])).toBe(contraverse);
    // Aeon (several pieces) and other categories: no piece icon; unknown pieces: empty box.
    expect(previewPieceIcon(data.items[103])).toBeUndefined();
    expect(previewPieceIcon(data.items[102])).toBe('');
    expect(previewPieceIcon(data.items[20])).toBeUndefined();
    const striders = perk(6, 'Blastwave Striders', {
      itemHash: 1188437342,
      itemName: 'Blastwave Striders',
      owners: [1188437342],
      ownerNames: { 1188437342: 'Blastwave Striders' },
      ownerIcons: { 1188437342: '/common/striders.jpg' },
    });
    // A perk named after its piece shows the piece row, so it gets the piece icon too.
    expect(previewPieceIcon(striders as never)).toBe('/common/striders.jpg');
  });
});


describe('exotic armour in the finder', () => {
  let host: HTMLDivElement;
  let root: Root;
  function Echo() {
    const location = useLocation();
    return <output data-route="">{location.pathname}</output>;
  }
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    disposeSteppingActivity();
    host.remove();
  });
  const mount = (path: string) =>
    act(async () =>
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/t/:hash"
              element={
                <>
                  <TooltipNavigation data={data} />
                  <Echo />
                </>
              }
            />
          </Routes>
        </MemoryRouter>,
      ),
    );
  const field = () => host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  const options = () => [...host.querySelectorAll<HTMLElement>('[role="option"]')];

  it('deep links to a perk hash still open it, shown under its piece name', async () => {
    await mount('/t/101');
    expect(field().value).toBe('Contraverse Hold');
    expect(picker(host, 'Category')!.title).toBe('Exotic Armor');
    await act(async () => root.render(null));
    await mount('/t/4');
    expect(field().value).toBe('Aeon Safe/Soul/Swift · Sect of Insight');
  });

  it('shows the piece icon on a one-piece row and the perk icon on an Aeon row', async () => {
    await mount('/t/101');
    await act(async () => field().click());
    await iconsShown();
    const icon = (text: string) =>
      options()
        .find((option) => option.textContent?.includes(text))!
        .querySelector('img')
        ?.getAttribute('src');
    expect(icon('Contraverse Hold')).toBe(
      `https://www.bungie.net${contraverse}`,
    );
    expect(icon('Sect of Force')).toBe(
      'https://www.bungie.net/common/destiny2_content/icons/perk-103.png',
    );
  });

  it('shows the perk beside the piece, and a search by perk selects the piece row', async () => {
    await mount('/t/101');
    await act(async () => field().click());
    const row = options().find((option) => option.textContent?.includes('Contraverse Hold'))!;
    expect(row.querySelector('small')!.textContent).toBe('Chaotic Exchanger');
    // A set's rows name the pieces once and keep each perk on the right; the slash list is the
    // shared mark, so the small text does not repeat it.
    const aeon = options().filter((option) => option.textContent?.startsWith('Aeon'));
    expect(aeon.map((option) => option.querySelector('[class*=name]')!.textContent)).toEqual([
      'Aeon Safe/Soul/Swift',
      'Aeon Safe/Soul/Swift',
    ]);
    expect(aeon.map((option) => option.querySelector('small')!.textContent)).toEqual([
      'Sect of Force',
      'Sect of Insight',
    ]);
    expect(aeon[0].title).toMatch(/^Shared perk — used on: Aeon Safe, Aeon Soul, Aeon Swift/);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        field(),
        'praxic lift',
      );
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(options().map((option) => option.querySelector('[class*=name]')!.textContent)).toEqual([
      'Praxic Vestment',
    ]);
    await act(async () =>
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    expect(host.querySelector('[data-route]')!.textContent).toBe('/t/102');
  });
});
});


describe("steppingActivity", () => {
afterEach(() => {
  disposeSteppingActivity();
  // Unstub first: a frame stub taken under fake timers would otherwise restore the fake clock's frame.
  vi.unstubAllGlobals();
  vi.useRealTimers();
});


it('gives a costly frame and pending physical input room without extending the burst', () => {
  vi.useFakeTimers();
  let pending = false;
  vi.stubGlobal('navigator', { scheduling: { isInputPending: () => pending } });
  pulseStepping();
  const finish = beginSteppingFrame();
  expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
  vi.advanceTimersByTime(17);
  finish();
  recordSteppingWorkspaceWork(17);
  pulseStepping();
  beginSteppingFrame()();
  expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
  beginSteppingFrame()();
  expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
  vi.advanceTimersByTime(25);
  beginSteppingFrame()();
  expect(useSteppingActivity.getState().deferWorkspace).toBe(false);
  pending = true;
  beginSteppingFrame()();
  expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
  vi.advanceTimersByTime(15);
  expect(useSteppingActivity.getState()).toMatchObject({ active: false, deferWorkspace: false });
});


it('catches up on the next free frame and cancels obsolete handoffs on new input', () => {
  vi.useFakeTimers();
  let pending = true;
  let nextId = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  const cancelled = vi.fn();
  vi.stubGlobal('navigator', { scheduling: { isInputPending: () => pending } });
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    callbacks.set(++nextId, run);
    return nextId;
  });
  vi.stubGlobal('cancelAnimationFrame', cancelled);
  pulseStepping();
  beginSteppingFrame()();
  const obsolete = nextId;
  vi.advanceTimersByTime(4);
  pulseStepping();
  expect(cancelled).toHaveBeenCalledWith(obsolete);
  callbacks.get(obsolete)!(0);
  expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
  beginSteppingFrame()();
  pending = false;
  vi.advanceTimersByTime(8);
  callbacks.get(nextId)!(0);
  expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: false });
});


it('coalesces input activity without notifying React until the route frame', () => {
  vi.useFakeTimers();
  const changed = vi.fn();
  const unsubscribe = useSteppingActivity.subscribe(changed);
  for (let packet = 0; packet < 300; packet++) pulseStepping();
  expect(changed).not.toHaveBeenCalled();
  beginSteppingFrame()();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: true });
  unsubscribe();
});


it('resumes the URL on a free frame while a costly async document still waits', () => {
  vi.useFakeTimers();
  let pending = true;
  let nextId = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('navigator', { scheduling: { isInputPending: () => pending } });
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    callbacks.set(++nextId, run);
    return nextId;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const resume = vi.fn();
  pulseStepping(undefined, resume);
  beginSteppingFrame()();
  recordSteppingWorkspaceWork(30);
  pending = false;
  vi.advanceTimersByTime(9);
  callbacks.get(nextId)!(0);
  expect(resume).toHaveBeenCalledOnce();
  expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
  vi.advanceTimersByTime(29);
  callbacks.get(nextId)!(0);
  expect(useSteppingActivity.getState().deferWorkspace).toBe(false);
});


it('uses the boundary fallback frame directly instead of adding another URL handoff frame', () => {
  vi.useFakeTimers();
  let pending = true;
  let nextId = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('navigator', { scheduling: { isInputPending: () => pending } });
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    callbacks.set(++nextId, run);
    return nextId;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const resume = vi.fn();
  pulseStepping(undefined, resume);
  beginSteppingFrame()();
  recordSteppingWorkspaceWork(30);
  pending = false;
  vi.advanceTimersByTime(4);
  pulseStepping();
  const fallback = nextId;
  vi.advanceTimersByTime(8);
  callbacks.get(fallback)!(0);
  expect(resume).toHaveBeenCalledOnce();
  expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
});


describe('physical navigation key holds', () => {
  it('stays suspended through the initial delay and slow or irregular repeats', () => {
    vi.useFakeTimers();
    holdSteppingKey('ArrowDown');
    vi.advanceTimersByTime(600);
    expect(useSteppingActivity.getState().active).toBe(true);
    for (const gap of [47, 250, 800]) {
      pulseStepping();
      vi.advanceTimersByTime(gap);
      expect(useSteppingActivity.getState().active).toBe(true);
    }
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowDown' }));
    vi.advanceTimersByTime(39);
    expect(useSteppingActivity.getState().active).toBe(true);
    vi.advanceTimersByTime(1);
    expect(useSteppingActivity.getState().active).toBe(false);
  });

  it('settles a single tap after 40 ms and ignores unrelated key release', () => {
    vi.useFakeTimers();
    holdSteppingKey('ArrowUp');
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'a' }));
    vi.advanceTimersByTime(100);
    expect(useSteppingActivity.getState().active).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowUp' }));
    vi.advanceTimersByTime(40);
    expect(useSteppingActivity.getState().active).toBe(false);
  });

  it.each(['blur', 'visibilitychange', 'modifier', 'dispose'])('releases on %s', (reason) => {
    vi.useFakeTimers();
    const release = holdSteppingKey('ArrowDown');
    if (reason === 'blur') window.dispatchEvent(new Event('blur'));
    else if (reason === 'visibilitychange') document.dispatchEvent(new Event('visibilitychange'));
    else if (reason === 'modifier')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));
    else release();
    vi.advanceTimersByTime(40);
    expect(useSteppingActivity.getState().active).toBe(false);
    release(); // Cleanup after an external release must remain harmless.
    expect(useSteppingActivity.getState().active).toBe(false);
  });
});


it('pauses the panels with the first document of a gesture, until the gesture ends', () => {
  vi.useFakeTimers();
  const paused = () => useSteppingActivity.getState().documentStepping;
  try {
    pulseStepping();
    const finish = beginSteppingFrame();
    // The header's frame: the panels still belong to the entry they show.
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: true });
    expect(paused()).toBe(false);
    finish();
    vi.advanceTimersByTime(39);
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: false });
    expect(paused()).toBe(true);
    // A next notch whose document waits again does not wake them in between.
    pulseStepping();
    useSteppingActivity.setState({ deferWorkspace: true });
    beginSteppingFrame()();
    expect(paused()).toBe(true);
    settleStepping();
    expect(paused()).toBe(false);
  } finally {
    disposeSteppingActivity();
    vi.useRealTimers();
  }
});
it.each([false, true])('disposes pending activity and quiet work (held: %s)', (held) => {
  vi.useFakeTimers();
  const land = vi.fn();
  const resume = vi.fn();
  const release = held ? holdSteppingKey('ArrowDown') : undefined;
  pulseStepping(land, resume);
  publishSteppingTarget('/t/11', land, resume);
  beginSteppingFrame()();
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  disposeSteppingActivity();
  expect(vi.getTimerCount()).toBe(0);
  expect(useSteppingActivity.getState()).toEqual({
    active: false,
    deferWorkspace: false,
    documentStepping: false,
    target: undefined,
  });
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowDown' }));
  window.dispatchEvent(new Event('blur'));
  release?.();
  vi.runAllTimers();
  expect(vi.getTimerCount()).toBe(0);
  expect(land).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
  disposeSteppingActivity();
  pulseStepping();
  vi.advanceTimersByTime(40);
  expect(useSteppingActivity.getState().active).toBe(false);
});


describe('a first frame that overran a frame', () => {
  function frames() {
    let nextId = 0;
    const callbacks = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('navigator', { scheduling: { isInputPending: () => false } });
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
      callbacks.set(++nextId, run);
      return nextId;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
    return () => {
      const [id, run] = [...callbacks].at(-1)!;
      callbacks.delete(id);
      run(0);
    };
  }

  it('keeps the next frame free of document work, then admits it', () => {
    vi.useFakeTimers();
    const nextFrame = frames();
    const resume = vi.fn();
    pulseStepping(undefined, resume);
    const finish = beginSteppingFrame();
    vi.advanceTimersByTime(30);
    finish();
    // The following frame catches the address up but still holds the document.
    nextFrame();
    expect(resume).toHaveBeenCalledTimes(1);
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: true });
    // The burst stays open past the 40 ms quiet timer while the frame is held.
    vi.advanceTimersByTime(16);
    nextFrame();
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: false });
  });

  it('lets a second packet that arrives in the held frame keep the document deferred', () => {
    vi.useFakeTimers();
    const nextFrame = frames();
    pulseStepping();
    const finish = beginSteppingFrame();
    vi.advanceTimersByTime(30);
    finish();
    nextFrame();
    vi.advanceTimersByTime(16);
    pulseStepping();
    beginSteppingFrame()();
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: true });
  });

  it('holds after a cheap first frame when the last document took longer than two frames', () => {
    vi.useFakeTimers();
    const nextFrame = frames();
    // The first gesture's document takes 40 ms.
    const slow = useSteppingActivity.subscribe((state, before) => {
      if (before.deferWorkspace && !state.deferWorkspace && state.active)
        vi.advanceTimersByTime(40);
    });
    pulseStepping();
    beginSteppingFrame()();
    vi.advanceTimersByTime(16);
    nextFrame();
    slow();
    settleStepping();
    // The next gesture's header is cheap, but its document will not be.
    pulseStepping();
    beginSteppingFrame()();
    vi.advanceTimersByTime(16);
    nextFrame();
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: true });
    vi.advanceTimersByTime(16);
    nextFrame();
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: false });
  });

  it.each([
    ['lets the pane follow a single step after a rest', 5, true],
    ['keeps the pane waiting when the document took longer than a frame', 20, false],
  ])('%s', (_, cost, follows) => {
    vi.useFakeTimers();
    const nextFrame = frames();
    const work = useSteppingActivity.subscribe((state, before) => {
      if (before.deferWorkspace && !state.deferWorkspace && state.active)
        vi.advanceTimersByTime(cost);
    });
    vi.advanceTimersByTime(300);
    pulseStepping();
    beginSteppingFrame()();
    vi.advanceTimersByTime(16);
    nextFrame();
    work();
    const state = useSteppingActivity.getState();
    expect(state).toMatchObject({ active: true, deferWorkspace: false });
    expect(mayRestOn(state, 20)).toBe(follows);
  });

  it.each([
    ['shows the document in the first frame when the last name and document fit into one', 3, 10, false],
    ['still does when both together took a little longer than a frame', 8, 14, false],
    ['shows the name alone when both together took much longer than a frame', 8, 20, true],
  ])('%s', (_, name, document, alone) => {
    vi.useFakeTimers();
    const nextFrame = frames();
    const work = useSteppingActivity.subscribe((state, before) => {
      if (before.deferWorkspace && !state.deferWorkspace && state.active)
        vi.advanceTimersByTime(document);
    });
    // Nothing is known before the first gesture, so its name goes first.
    pulseStepping();
    const finish = beginSteppingFrame();
    vi.advanceTimersByTime(name);
    finish();
    expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
    vi.advanceTimersByTime(16);
    nextFrame();
    work();
    settleStepping();
    vi.advanceTimersByTime(60);
    pulseStepping();
    beginSteppingFrame();
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: alone });
  });

  it('shows a jump with its text in one update once a step has shown that both fit', () => {
    vi.useFakeTimers();
    const nextFrame = frames();
    const landed = () => {
      const { deferWorkspace, target } = useSteppingActivity.getState();
      return [deferWorkspace, target];
    };
    const navigate = vi.fn();
    // Nothing is known yet: the name goes first, its text right after the paint.
    jumpTo('/t/20', navigate);
    expect(landed()).toEqual([true, '/t/20']);
    expect(navigate).toHaveBeenCalledOnce();
    nextFrame();
    vi.advanceTimersByTime(1);
    expect(landed()).toEqual([false, undefined]);
    const work = useSteppingActivity.subscribe((state, before) => {
      if (before.deferWorkspace && !state.deferWorkspace && state.active)
        vi.advanceTimersByTime(5);
    });
    vi.advanceTimersByTime(300);
    pulseStepping();
    const finish = beginSteppingFrame();
    vi.advanceTimersByTime(3);
    finish();
    vi.advanceTimersByTime(16);
    nextFrame();
    work();
    settleStepping();
    jumpTo('/t/30', navigate);
    expect(landed()).toEqual([false, '/t/30']);
    nextFrame();
    vi.advanceTimersByTime(1);
    expect(useSteppingActivity.getState()).toMatchObject({ active: false, target: undefined });
  });

  it('shows the text of a jump while a stepping key is still held', () => {
    vi.useFakeTimers();
    const nextFrame = frames();
    const release = holdSteppingKey('ArrowDown');
    settleStepping();
    jumpTo('/t/20', vi.fn());
    expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
    vi.advanceTimersByTime(16);
    nextFrame();
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: false });
    release();
    vi.advanceTimersByTime(40);
    expect(useSteppingActivity.getState()).toMatchObject({ active: false, target: undefined });
  });

  it.each([
    ['settled', settleStepping],
    ['disposed', disposeSteppingActivity],
  ])('leaves nothing behind when a jump is %s before its text', (_, end) => {
    vi.useFakeTimers();
    const nextFrame = frames();
    const removed = vi.spyOn(window, 'removeEventListener');
    const added = vi.spyOn(window, 'addEventListener');
    jumpTo('/t/20', vi.fn());
    nextFrame();
    const listeners = added.mock.calls.length;
    end();
    expect(useSteppingActivity.getState()).toMatchObject({
      active: false,
      deferWorkspace: false,
      target: undefined,
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(listeners).toBeGreaterThan(0);
    for (const [type, listener] of added.mock.calls)
      expect(removed.mock.calls.some((call) => call[0] === type && call[1] === listener)).toBe(true);
  });

  it('goes back to the name alone once a shared first frame overran', () => {
    vi.useFakeTimers();
    const nextFrame = frames();
    const work = useSteppingActivity.subscribe((state, before) => {
      if (before.deferWorkspace && !state.deferWorkspace && state.active)
        vi.advanceTimersByTime(10);
    });
    const rest = () => {
      settleStepping();
      vi.advanceTimersByTime(60);
      pulseStepping();
    };
    pulseStepping();
    const alone = beginSteppingFrame();
    vi.advanceTimersByTime(3);
    alone();
    vi.advanceTimersByTime(16);
    nextFrame();
    work();
    // Both fitted last time, so this frame shows both, but its document is a long one.
    rest();
    const shared = beginSteppingFrame();
    expect(useSteppingActivity.getState().deferWorkspace).toBe(false);
    vi.advanceTimersByTime(40);
    shared();
    rest();
    beginSteppingFrame();
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: true });
  });

  it('does not hold after a cheap first frame', () => {
    vi.useFakeTimers();
    const nextFrame = frames();
    pulseStepping();
    const finish = beginSteppingFrame();
    vi.advanceTimersByTime(8);
    finish();
    vi.advanceTimersByTime(8);
    nextFrame();
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: false });
  });
});
});


describe("useShellNotices.conflicts", () => {
const entry = (text: string) => ({
  text,
  updatedAt: '2026-11-03T10:00:00.000Z',
  updatedBy: 'alice',
});

const tooltip = (text: string): Tooltip => ({
  hash: 10,
  text: { en: entry(text) },
  associated: [],
});

const marked = '<<<<<<< mine\nm\n=======\nt\n>>>>>>> theirs';


function Probe() {
  renders++;
  const notices = (shell = useShellNotices());
  return createElement(
    'ul',
    null,
    notices.map((notice) =>
      createElement(
        'li',
        { key: notice.id, 'data-id': notice.id },
        notice.text,
        ...(notice.actions ?? []).map((action) =>
          createElement('button', { key: action.label, onClick: action.onClick }, action.label),
        ),
      ),
    ),
  );
}


let shell: ReturnType<typeof useShellNotices> = [];

let host: HTMLDivElement;

let root: Root;

let renders = 0;

const original = useDraftStore.getState();

const ids = () => [...host.querySelectorAll('li')].map((li) => li.getAttribute('data-id'));

const render = () =>
  act(() => root.render(createElement(MemoryRouter, null, createElement(Probe))));


beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  renders = 0;
  useDraftStore.setState({ drafts: {}, hydrated: true, external: false, clashes: [], canRetry: true, error: null, pending: 0 });
  useConflictStore.setState({ scope: '1', sessions: {} });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useDraftStore.setState(original);
  useConflictStore.setState({ scope: null, sessions: {} });
  vi.useRealTimers();
});


describe('data file notices', () => {
  const data = useDataStore.getState();
  afterEach(() => useDataStore.setState(data, true));
  it('shows one notice for all saves that failed after their page had closed', () => {
    const late = { at: 1, keys: ['10'], more: 0, browser: 'elsewhere', reason: null };
    useDataStore.setState({
      data: { bundle: { tooltips: {} }, items: { 10: { name: 'Rampage' } } } as never,
    });
    render();
    act(() =>
      useLateSaves.setState({
        saves: [
          { ...late, id: 'a', ended: 'changed' },
          { ...late, id: 'b', ended: 'lost' },
        ],
      }),
    );
    expect(ids()).toEqual(['late-saves']);
    expect(host.textContent).toContain('Not saved: Rampage (somebody else changed it first).');
    act(() => shell[0]!.onDismiss!());
    expect(useLateSaves.getState().saves).toEqual([]);
    expect(ids()).toEqual([]);
  });
  it('says when the copies did not load, with Retry, and lists unreadable tooltips', () => {
    render();
    const bundle = { unreadable: [10, 11] };
    act(() =>
      useDataStore.setState({
        status: 'ready',
        copies: 'failed',
        data: { items: { 10: { name: 'Rampage' } }, bundle } as unknown as EditorData,
      }),
    );
    expect(ids()).toEqual(['unreadable-tooltips', 'compendium-copies']);
    expect(host.textContent).toContain('cannot read 2 tooltips: Rampage, 11. They cannot be edited');
    const retry = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!;
    act(() => retry.click());
    expect(useDataStore.getState().copies).toBe('loading');
    expect(ids()).toEqual(['unreadable-tooltips']);
  });
  it('says when a refresh got no copies, and Retry refreshes again', () => {
    render();
    const load = vi.fn(async () => {});
    act(() => useDataStore.setState({ status: 'ready', refreshFailed: true, load }));
    expect(ids()).toEqual(['refresh-failed']);
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!.click());
    expect(load).toHaveBeenCalledWith({ background: true });
  });
});

describe('conflict notices', () => {
  it('keeps brief draft writes out of shell renders and preserves slow-write and error notices', () => {
    vi.useFakeTimers();
    render();
    const initial = renders;
    for (let i = 0; i < 3; i++) {
      act(() => useDraftStore.setState({ pending: 1 }));
      act(() => vi.advanceTimersByTime(100));
      act(() => useDraftStore.setState({ pending: 0 }));
    }
    expect(renders).toBe(initial);
    expect(ids()).toEqual([]);
    act(() => useDraftStore.setState({ pending: 1 }));
    act(() => vi.advanceTimersByTime(799));
    expect(renders).toBe(initial);
    act(() => vi.advanceTimersByTime(1));
    expect(ids()).toEqual(['draft-saving']);
    act(() => useDraftStore.setState({ pending: 0 }));
    expect(ids()).toEqual([]);
    act(() => useDraftStore.setState({ pending: 1, error: 'Storage failed' }));
    expect(ids()).toEqual(['draft-storage']);
    expect(host.textContent).toContain('Storage failed');
  });

  it('says nothing about text blocks (the editor shows those)', () => {
    useDraftStore.setState({ drafts: { 10: { base: tooltip('a'), next: tooltip(marked) } } });
    render();
    expect(ids()).toEqual([]);
  });

  it('points to the rows when a conflict needs a choice', () => {
    useDraftStore.setState({ drafts: { 10: { base: tooltip('a'), next: tooltip('b') } } });
    useConflictStore.setState({
      sessions: {
        10: {
          hash: 10,
          base: tooltip('a'),
          head: null,
          mine: tooltip('b'),
          rows: { $exists: null },
        },
      },
    });
    render();
    expect(ids()).toEqual(['conflict-rows']);
    expect(host.textContent).toContain('1 conflict needs your choice before saving');
  });

  it('asks Reload or Keep mine when two tabs changed the same tooltip', () => {
    useDraftStore.setState({
      external: true,
      clashes: ['10'],
      error: clashError,
      drafts: { 10: { base: tooltip('a'), next: tooltip('b') } },
    });
    render();
    expect(host.textContent).toContain('You changed the same tooltip here and in another tab: 10.');
    // The question says it: no second notice, and no retry that cannot help.
    expect(ids()).toEqual(['drafts-other-tab']);
    const labels = [...host.querySelectorAll('button')].map((button) => button.textContent);
    expect(labels).toEqual(['Reload', 'Keep mine']);
    // A failed answer is said too, and the question stays.
    act(() => useDraftStore.setState({ error: 'Cannot reload.' }));
    expect(ids()).toEqual(['drafts-other-tab', 'draft-storage']);
    expect(host.querySelectorAll('button')).toHaveLength(2);
    act(() => useDraftStore.setState({ external: false, clashes: [], error: null }));
    expect(ids()).toEqual([]);
  });

  it('offers Retry only when it can help', () => {
    const labels = () => [...host.querySelectorAll('button')].map((button) => button.textContent);
    useDraftStore.setState({ error: 'Drafts are NOT safely stored: the disk is full.' });
    render();
    expect(labels()).toEqual(['Retry draft storage']);
    act(() => useDraftStore.setState({ canRetry: false }));
    expect(ids()).toEqual(['draft-storage']);
    expect(labels()).toEqual([]);
  });

  it('Reload and Keep mine call the draft store', () => {
    const reload = vi.fn().mockResolvedValue(undefined);
    const keep = vi.fn().mockResolvedValue(undefined);
    useDraftStore.setState({
      external: true,
      drafts: { 10: { base: tooltip('a'), next: tooltip(marked) } },
      reloadFromStorage: reload,
      keepMine: keep,
    });
    render();
    const [reloadButton, keepButton] = [...host.querySelectorAll('button')];
    act(() => reloadButton!.click());
    expect(reload).toHaveBeenCalledTimes(1);
    act(() => keepButton!.click());
    expect(keep).toHaveBeenCalledTimes(1);
  });
});

// Last: only a page reload takes this back.
it('asks for a reload once the data is newer than this build', () => {
  render();
  act(() => checkDataVersion(dataVersion));
  expect(ids()).toEqual([]);
  act(() => checkDataVersion(dataVersion + 1));
  expect(ids()).toEqual(['site-updated']);
  expect(host.textContent).toContain('Reload this page before you save. Your drafts are kept.');
  expect(host.querySelector('button')!.textContent).toBe('Reload');
});
});
