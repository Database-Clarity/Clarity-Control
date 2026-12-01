// @vitest-environment jsdom
import { enhancedPublishPairs, legacyEnhancedArrowGlobalId, type GlobalRecord } from '@clarity/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FinderSheetCloseContext } from '../navigation/FinderSheetContext';
import type { PendingTooltip } from './model';
import { useReviewQueue } from './queueStore';
import { ReviewSidebar } from './ReviewSidebar';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { memoryStorage } from '../../stores/drafts.storageFlow.testSupport';
import type { PublishOp } from '../../services/publisher/opStore';
import { approvedOldArrowVersions, oldArrowRows } from './oldArrowRows';
import { usePublishState } from './publishDriver';
import { useReviewSession } from './session';

const entry = (
  hash: number,
  categoryId: string,
  { markerOnly = false, unpublishable }: { markerOnly?: boolean; unpublishable?: string } = {},
): PendingTooltip => ({
  tooltip: { hash, text: { en: { text: 'Text', updatedAt: '', updatedBy: '' } }, associated: [] },
  name: `Name ${hash}`,
  category: `Label ${categoryId}`,
  categoryId,
  categoryOrder: 0,
  markerOnly,
  isNew: !markerOnly,
  savedVersion: `saved-${hash}`,
  ...(unpublishable ? { unpublishable } : {}),
});

let host: HTMLDivElement;
let root: Root;
const closeSheet = vi.fn();

function Location() {
  const location = useLocation();
  return <output>{location.pathname + location.search}</output>;
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal('localStorage', memoryStorage());
  // "Include all" is drawn only for a role that can publish.
  useAuthStore.setState({ user: { id: 1, login: 'fixture', role: 'maintainer' } });
  useReviewQueue.setState({
    entries: [
      entry(1, 'a'),
      entry(2, 'a', { unpublishable: 'No generator entry' }),
      entry(4, 'b'),
      entry(3, 'a', { markerOnly: true }),
      entry(5, 'b', { markerOnly: true }),
    ],
    selected: new Set(),
    collapsed: new Set(),
    leftovers: 'hidden',
    scrollTop: 0,
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/review?hash=1']}>
        <FinderSheetCloseContext.Provider value={closeSheet}>
          <ReviewSidebar />
        </FinderSheetCloseContext.Provider>
        <Location />
      </MemoryRouter>,
    ),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useReviewQueue.getState().clearSelection();
  useReviewQueue.setState({ entries: null, selected: new Set(), collapsed: new Set() });
  vi.unstubAllGlobals();
  closeSheet.mockReset();
});

const rows = () =>
  [...host.querySelectorAll<HTMLAnchorElement>('a[data-review-hash]')].map((a) =>
    Number(a.dataset.reviewHash),
  );
const header = (id: string) =>
  host.querySelector<HTMLButtonElement>(`button[data-review-group="${id}"]`)!;
const selected = () => [...useReviewQueue.getState().selected].sort();
const click = (element: Element) => act(async () => (element as HTMLElement).click());
const button = (label: string) =>
  [...host.querySelectorAll('button')].find((element) => element.textContent === label);

// Exact input from the 1130i Review proof after removing Psychohack.
const approvedArrowHashes = `
11551321 11612903 25606670 31345821 47981717 95528736 113508675 124408337 198336270
201365942 243981275 247725512 270582335 280464955 307683764 354401740 365154968 438098033
454085387 460017080 509074078 515704826 557221067 563069569 588594999 591790007 642688932
654512643 657025441 671806388 684456054 691659142 692399809 699525795 706527188 744594675
776531651 816963252 831391274 880644845 908147344 923806249 951095735 957782887 960810156
960997401 968510818 972757866 1015611457 1017229899 1048183818 1069117426 1089671869 1092016998
1115162408 1119449540 1126264488 1134488199 1168162263 1194056669 1195158366 1202584452 1226351311
1275731761 1354429876 1359896290 1365187766 1421772400 1427256713 1428297954 1439600632 1451849462
1464081238 1511100135 1517798362 1523832109 1546142478 1546637391 1556840489 1570042021 1570399071
1583705720 1600092898 1631667848 1645158859 1683379515 1685431615 1749209109 1754714824 1771339417
1774574192 1782407750 1799762209 1807646319 1820235745 1821614984 1847323754 1866048759 1870851715
1888882410 1890422124 1909124648 1918398421 1954620775 1955165503 1966281507 2010801679 2030760728
2039302152 2048641572 2054520291 2077819806 2109543898 2113691818 2117683199 2152442764 2172504645
2173046394 2209918983 2213355989 2224838837 2244851822 2272927194 2284787283 2289534249 2298656195
2305480722 2319119708 2327629476 2360347339 2360754333 2387244414 2396489472 2416023159 2428997981
2450788523 2451262963 2458213969 2458610193 2551157718 2579169598 2586829431 2590710093 2594592626
2610012052 2621346526 2652708987 2679249093 2720533289 2726471870 2779035018 2846385770 2848615171
2859149211 2866798147 2869569095 2888557110 2890807135 2896038713 2897898513 2922950962 2946784966
2980589453 3016987351 3017780555 3018146897 3038247973 3047969693 3078487919 3081867624 3096702027
3108830275 3111271686 3132659494 3156882011 3161816588 3182497402 3194351027 3201496230 3215448563
3218042543 3300816228 3324494224 3350417888 3365897133 3400784728 3414324643 3418782618 3425386926
3436462433 3511092054 3513791699 3523296417 3526486541 3592538738 3619207468 3640170453 3643424744
3650930298 3700496672 3705817207 3708227201 3713215006 3722653512 3731491409 3751912585 3773585912
3800201097 3824105627 3828510309 3891536761 3892542595 3913600130 3927722942 3932949589 3938834702
3966416502 3977735242 3978468247 3987942396 3993379141 4019266109 4042220767 4049631843 4071163871
4082225868 4104185692 4132187021 4152709778 4190679284 4198902903 4274614370 4293542123
`.trim().split(/\s+/).map(Number);

it('includes the exact old-arrow cohort without changing unrelated or paired selections', async () => {
  vi.stubEnv('VITE_PUBLISHER_ENABLED', '1');
  const previousData = useDataStore.getState();
  const { ops: previousOps, settledOps: previousSettledOps } = usePublishState.getState();
  const previousSession = useReviewSession.getState();
  const at = '2026-01-01T00:00:00Z';
  const arrow: GlobalRecord = {
    version: 1,
    id: legacyEnhancedArrowGlobalId,
    kind: 'variables',
    name: 'e',
    revision: 'arrow-v1',
    definitions: {},
    nameHistory: [],
  };
  const leftover = (hash: number, text = '<enhanced/> Saved'): PendingTooltip => ({
    ...entry(hash, 'a', { markerOnly: true }),
    tooltip: { hash, text: { en: { text, updatedAt: at, updatedBy: 'fixture' } }, associated: [] },
    pushed: `live-${hash}`,
    savedVersion: approvedOldArrowVersions[hash] ?? `saved-${hash}`,
  });
  const pair = enhancedPublishPairs[0];
  const excluded = [
    leftover(3673922083),
    leftover(3764420437),
    leftover(555281244),
    leftover(469285294),
    leftover(2978966579),
    leftover(3018257738),
    leftover(pair.base, `<enhanced/> Saved\n\n${pair.movedBlock}`),
    leftover(pair.enhanced, `import main from ${pair.base}`),
    leftover(80178333, 'import main from 200'),
    leftover(10, 'Saved\n// <enhanced/> only in a comment'),
  ];
  const rows = [...approvedArrowHashes.map((hash) => leftover(hash)), ...excluded, entry(1, 'a')];
  const data: EditorData = {
    items: {},
    categories: [],
    aliases: {},
    bundle: {
      generatedAt: at,
      sourceCommit: 'fixture',
      tooltips: {},
      pushed: {},
      permissions: { users: {} },
      globals: {
        entries: [arrow],
        sync: { status: 'current', causeIds: [], lastFailure: null, causeEntries: {} },
      },
    },
  };
  const action = (count = 233) => button(`Include old-arrow rows (${count})`);
  const setHashFilter = (value: string) =>
    act(async () => {
      const input = host.querySelector('input[type="search"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  try {
    await act(async () => {
      useDataStore.setState({ status: 'ready', data });
      useReviewQueue.getState().setEntries(rows);
    });
    expect(action()).toBeUndefined();
    await click(button('Show')!);
    expect(action()).toBeDefined();
    expect(header('~marker-only').getAttribute('aria-expanded')).toBe('false');

    await act(async () => useReviewSession.setState({ pushing: true }));
    expect(action()?.disabled).toBe(true);
    await click(action()!);
    expect(selected()).toEqual([]);
    await act(async () => useReviewSession.setState({ pushing: false }));

    const held = approvedArrowHashes[0]!;
    const op: PublishOp = {
      opId: 'fixture',
      userId: '1',
      hashes: [held],
      expected: { [held]: approvedOldArrowVersions[held]! },
      previous: {},
      status: 'pending',
      createdAt: 0,
      updatedAt: 0,
    };
    await act(async () =>
      usePublishState.setState({ ops: [op] }),
    );
    await click(action(232)!);
    expect(useReviewQueue.getState().selected).toEqual(
      new Set(approvedArrowHashes.filter((hash) => hash !== held)),
    );
    await act(async () => {
      usePublishState.setState({ ops: [] });
      useReviewQueue.getState().clearSelection();
    });

    await click(host.querySelector('input[data-review-toggle="1"]')!);
    await click(action()!);
    const picks = useReviewQueue.getState().selected;
    await click(action()!);
    expect(useReviewQueue.getState().selected).toBe(picks);
    expect(picks).toEqual(new Set([1, ...approvedArrowHashes]));
    expect(picks.has(3425386926)).toBe(true);
    expect(excluded.every(({ tooltip }) => !picks.has(tooltip.hash))).toBe(true);
    expect(host.querySelector('output')?.textContent).toBe('/review?hash=1');

    await setHashFilter('3425386926');
    await click(action(1)!);
    expect(useReviewQueue.getState().selected).toBe(picks);
    await setHashFilter(String(pair.base));
    expect(host.querySelector('button[data-review-include-arrows]')).toBeNull();
    await click(header('~marker-only'));
    await click(host.querySelector(`input[data-review-toggle="${pair.base}"]`)!);
    expect(useReviewQueue.getState().selected).toEqual(new Set([...picks, pair.base, pair.enhanced]));
    await setHashFilter('');
    expect(action()).toBeDefined();

    await act(async () => {
      useReviewQueue.getState().clearSelection();
      useReviewQueue.getState().setEntries([
        { ...rows[0]!, savedVersion: 'changed' },
        leftover(123456789),
        ...rows.slice(1),
      ]);
    });
    await click(action(232)!);
    expect(useReviewQueue.getState().selected).toEqual(
      new Set(approvedArrowHashes.filter((hash) => hash !== held)),
    );
    await act(async () => useReviewQueue.getState().setEntries(rows));
    expect(action()).toBeDefined();

    // A dismissed partial success still retires the exact successful tick. The held and
    // unrelated rows remain in the ordinary selection.
    const rampage = 3425386926;
    await act(async () => {
      useReviewQueue.getState().clearSelection();
      useReviewQueue.getState().includeAll([held, rampage, 1]);
    });
    const settled: PublishOp = {
      ...op,
      hashes: [held, rampage],
      expected: { ...op.expected, [rampage]: approvedOldArrowVersions[rampage]! },
      previous: { [rampage]: approvedOldArrowVersions[rampage]! },
      status: 'done',
      dismissed: true,
      held: [{ hash: held, name: rows[0]!.name, reason: 'Held' }],
    };
    await act(async () => usePublishState.setState({ settledOps: [settled] }));
    expect(action(232)).toBeDefined();
    expect(useReviewQueue.getState().selected).toEqual(new Set([held, 1]));

    // Rereading the same operation leaves a deliberate manual re-include alone.
    await act(async () => {
      useReviewQueue.getState().includeAll([rampage]);
      usePublishState.setState({ settledOps: [{ ...settled }] });
    });
    expect(useReviewQueue.getState().selected).toEqual(new Set([held, rampage, 1]));

    // A restart rehydrates the same receipt. A distinct success retires the tick again.
    await act(async () => {
      usePublishState.setState({ settledOps: [] });
      usePublishState.setState({ settledOps: [{ ...settled }] });
    });
    expect(useReviewQueue.getState().selected).toEqual(new Set([held, rampage, 1]));

    await act(async () =>
      usePublishState.setState({
        settledOps: [settled, { ...settled, opId: 'fixture-second-publish' }],
      }),
    );
    expect(useReviewQueue.getState().selected).toEqual(new Set([held, 1]));

    await act(async () => {
      const queue = useReviewQueue.getState();
      usePublishState.setState({ settledOps: [] });
      queue.setEntries(rows.map((row) =>
        row.tooltip.hash === rampage ? { ...row, savedVersion: 'newer' } : row,
      ));
      queue.includeAll([rampage]);
      usePublishState.setState({ settledOps: [{ ...settled }] });
    });
    expect(useReviewQueue.getState().versions.get(rampage)).toBe('newer');

    // The real pair rules currently use only unapproved hashes. Exercise the boundary if a
    // normal pair would expand a future eligible approval into an unrelated row.
    const bounded = oldArrowRows(rows, data.bundle.globals, new Set(),
      [{ base: held, enhanced: pair.enhanced }], {}, [], '1');
    expect(new Set(bounded.hashes)).toEqual(new Set(approvedArrowHashes.slice(1)));
    expect(bounded.skipped).toEqual([`${rows[0]!.name} (${held})`]);

    await act(async () => {
      const globals = { ...data.bundle.globals!, entries: [{ ...arrow, tombstone: { at, by: 'fixture' } }] };
      useDataStore.setState({ data: { ...data, bundle: { ...data.bundle, globals } } });
    });
    expect(host.querySelector('button[data-review-include-arrows]')).toBeNull();
  } finally {
    await act(async () => {
      useDataStore.setState(previousData);
      usePublishState.setState({ ops: previousOps, settledOps: previousSettledOps });
      useReviewSession.setState(previousSession);
    });
    vi.unstubAllEnvs();
  }
});

it('lists groups with counts; leftovers are one quiet line until Show adds their collapsed group', async () => {
  expect(rows()).toEqual([1, 2, 4]);
  expect(header('a').textContent).toBe('Label a2');
  expect(header('~marker-only')).toBeNull();
  expect(host.textContent).toContain('2 migration leftovers hidden.');
  expect(host.querySelector('a[aria-current="page"]')?.getAttribute('data-review-hash')).toBe('1');
  // Each row says what it is without a visit.
  expect(host.querySelector('a[data-review-hash="1"] small')?.textContent).toBe('New');
  expect(host.querySelector('a[data-review-hash="2"] small')?.textContent).toBe('On hold');
  await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Show')!);
  expect(host.textContent).not.toContain('leftovers hidden');
  expect(header('~marker-only').textContent).toBe('Migration leftovers2');
  expect(header('~marker-only').getAttribute('aria-expanded')).toBe('false');
  await click(header('~marker-only'));
  expect(rows()).toEqual([1, 2, 4, 3, 5]);
  expect(host.querySelector('a[data-review-hash="3"] small')?.textContent).toBe('Leftover');
  await click(header('a'));
  expect(rows()).toEqual([4, 3, 5]);
  expect(header('a').getAttribute('aria-expanded')).toBe('false');
  await click(header('a'));
  await click(header('~marker-only'));
  expect(rows()).toEqual([1, 2, 4]);
});

it('selects rows and whole groups, never unpublishable or leftover rows in bulk', async () => {
  const groupBox = host.querySelector<HTMLInputElement>('input[data-review-group-toggle="a"]')!;
  expect(host.querySelector<HTMLInputElement>('input[data-review-toggle="2"]')!.disabled).toBe(
    true,
  );
  await click(groupBox);
  expect(selected()).toEqual([1]);
  expect(groupBox.checked).toBe(true);
  await click(host.querySelector('input[data-review-toggle="4"]')!);
  expect(selected()).toEqual([1, 4]);
  await click(groupBox);
  expect(selected()).toEqual([4]);
  // Leftovers can still be picked one at a time, and have no group checkbox.
  await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Show')!);
  expect(host.querySelector('input[data-review-group-toggle="~marker-only"]')).toBeNull();
  await click(header('~marker-only'));
  await click(host.querySelector('input[data-review-toggle="5"]')!);
  expect(selected()).toEqual([4, 5]);
  // Selecting never navigates.
  expect(host.querySelector('output')?.textContent).toBe('/review?hash=1');
});

it('collapses and expands a mixed queue without changing its order, picks, or open row', async () => {
  await click(host.querySelector('input[data-review-toggle="1"]')!);
  await click(header('b'));
  await click(button('Show')!);
  expect(rows()).toEqual([1, 2]);

  await click(button('Collapse all')!);
  expect(rows()).toEqual([]);
  expect(header('a').getAttribute('aria-expanded')).toBe('false');
  expect(header('b').getAttribute('aria-expanded')).toBe('false');
  expect(new Set(JSON.parse(localStorage.getItem('clarity-review-collapsed:v1')!))).toEqual(
    new Set(['a', 'b']),
  );

  await click(button('Expand all')!);
  expect(rows()).toEqual([1, 2, 4]);
  expect(header('~marker-only').getAttribute('aria-expanded')).toBe('false');
  expect(selected()).toEqual([1]);
  expect(host.querySelector('output')?.textContent).toBe('/review?hash=1');
  expect(host.querySelector('a[aria-current="page"]')?.getAttribute('data-review-hash')).toBe('1');
  expect(localStorage.getItem('clarity-review-collapsed:v1')).toBeNull();
});

it('applies the actions to the filtered single group and hides them when nothing matches', async () => {
  const search = host.querySelector<HTMLInputElement>('input[type=search]')!;
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        search,
        value,
      );
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await click(header('b'));
  await type('Label a');
  await click(button('Collapse all')!);
  await click(button('Collapse all')!);
  expect(rows()).toEqual([]);
  await click(button('Expand all')!);
  await click(button('Expand all')!);
  expect(rows()).toEqual([1, 2]);
  expect(search.value).toBe('Label a');
  expect(host.querySelector('output')?.textContent).toBe('/review?hash=1&query=Label+a');

  await type('zzz');
  expect(button('Collapse all')).toBeUndefined();
  expect(button('Expand all')).toBeUndefined();
  await click(button('Clear filters')!);
  expect(rows()).toEqual([1, 2]);
  expect(header('b').getAttribute('aria-expanded')).toBe('false');

  await act(async () => useReviewQueue.setState({ entries: [] }));
  expect(host.textContent).toContain('Nothing is waiting to go live.');
  expect(button('Collapse all')).toBeUndefined();
  expect(button('Expand all')).toBeUndefined();
});

it('keys: arrows and Tab move between rows, Space ticks, a click opens and closes the sheet', async () => {
  const name = (hash: number) =>
    host.querySelector<HTMLAnchorElement>(`a[data-review-hash="${hash}"]`)!;
  const edit = (hash: number) =>
    host.querySelector<HTMLAnchorElement>(`a[data-review-edit="${hash}"]`)!;
  await act(async () => name(1).focus());
  const press = (key: string, shiftKey = false) =>
    act(async () => {
      const event = new KeyboardEvent('keydown', {
        key,
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      document.activeElement!.dispatchEvent(event);
      return event.defaultPrevented;
    });
  await press(' ');
  expect(selected()).toEqual([1]);
  await press(' ');
  expect(selected()).toEqual([]);
  // Tab from a name goes on natively to its editor link; from the link to the next row.
  expect(await press('Tab')).toBe(false);
  await act(async () => edit(1).focus());
  expect(await press('Tab')).toBe(true);
  expect(document.activeElement).toBe(name(2));
  // The unpublishable row keeps Space inert.
  await press(' ');
  expect(selected()).toEqual([]);
  await press('ArrowDown');
  expect(document.activeElement).toBe(header('b'));
  await press('Tab');
  expect(document.activeElement).toBe(name(4));
  await press('ArrowUp');
  await press('ArrowUp');
  expect(document.activeElement).toBe(name(2));
  await click(name(4));
  expect(host.querySelector('output')?.textContent).toBe('/review?hash=4');
  expect(closeSheet).toHaveBeenCalledTimes(1);
});

it('every row opens straight in the editor', async () => {
  const link = host.querySelector<HTMLAnchorElement>('a[data-review-edit="4"]')!;
  expect(link.getAttribute('href')).toBe('/t/4');
  expect(link.getAttribute('aria-label')).toBe('Open Name 4 in editor');
  await click(link);
  expect(host.querySelector('output')?.textContent).toBe('/t/4');
});

it('filters by find and kind; "Include all N" ticks exactly the publishable rows shown', async () => {
  const search = host.querySelector<HTMLInputElement>('input[type=search]')!;
  const kind = host.querySelector<HTMLSelectElement>('select[aria-label="Kind of change"]')!;
  expect([...kind.options].map((option) => option.textContent)).toEqual([
    'All kinds',
    'New (2)',
    'On hold (1)',
  ]);
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        search,
        value,
      );
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const choose = (value: string) =>
    act(async () => {
      kind.value = value;
      kind.dispatchEvent(new Event('change', { bubbles: true }));
    });
  const button = (label: RegExp) =>
    [...host.querySelectorAll('button')].find((b) => label.test(b.textContent ?? ''));
  await type('label a');
  expect(rows()).toEqual([1, 2]);
  expect(host.textContent).toContain('2 shown');
  // The held row is shown but never ticked in bulk.
  expect(button(/^Include all/)?.textContent).toBe('Include all 1');
  await click(button(/^Include all/)!);
  expect(selected()).toEqual([1]);
  expect(button(/^All 1 included$/)?.disabled).toBe(true);
  await type('');
  await choose('New');
  expect(host.querySelector('output')?.textContent).toBe('/review?hash=1&kind=New');
  expect(rows()).toEqual([1, 4]);
  await click(button(/^Include all/)!);
  expect(selected()).toEqual([1, 4]);
  await type('zzz');
  expect(host.textContent).toContain('No change matches.');
  await click(button(/^Clear filters$/)!);
  expect(rows()).toEqual([1, 2, 4]);
  // The open change still matched: it stays open.
  expect(host.querySelector('output')?.textContent).toBe('/review?hash=1');
});

it('"Include all N" ticks only rows on screen, and is not drawn for a role that cannot publish', async () => {
  // Security review 1 findings 3 and 4.
  const kind = host.querySelector<HTMLSelectElement>('select[aria-label="Kind of change"]')!;
  await act(async () => {
    kind.value = 'New';
    kind.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(rows()).toEqual([1, 4]);
  // Collapse group b: its row is no longer shown, so it is no longer counted or ticked.
  await click(header('b'));
  expect(rows()).toEqual([1]);
  expect(host.textContent).toContain('1 shown');
  const all = [...host.querySelectorAll('button')].find((b) =>
    /^Include all/.test(b.textContent ?? ''),
  )!;
  expect(all.textContent).toBe('Include all 1');
  await click(all);
  expect(selected()).toEqual([1]);
  await click(header('b'));
  await act(async () =>
    useAuthStore.setState({ user: { id: 2, login: 'reader', role: 'translator' } }),
  );
  expect(
    [...host.querySelectorAll('button')].some((b) => /^Include all/.test(b.textContent ?? '')),
  ).toBe(false);
});
