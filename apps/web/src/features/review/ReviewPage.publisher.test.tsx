// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { enhancedPublishPairs, publishableHash, type Tooltip } from '@clarity/core';
import { Layout } from '../navigation/Layout';
import { ReviewDetail } from './ReviewDetail';
import { ReviewPage } from './ReviewPage';
import { PushConfirm } from './PushConfirm';
import type { PendingTooltip } from './model';
import { useDataStore } from '../../stores/data';
import { useAuthStore } from '../../stores/auth';
import { useDraftStore } from '../../stores/drafts';
import { clearSavedOverlay } from '../../stores/savedOverlay';
import { loadGenerator } from '../../services/generator';
import { loadBundle, type Bundle } from '../../services/bundle';
import { useReviewSession } from './session';
import { publishDriver } from './publisher';
import { publishTiming, usePublishState } from './publishDriver';
import type { PublishOp } from '../../services/publisher/opStore';
import { useReviewQueue } from './queueStore';

vi.mock('../../services/generator', () => ({ loadGenerator: vi.fn() }));
vi.mock('../../services/bundle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/bundle')>()),
  loadBundle: vi.fn(),
}));
vi.mock('../../services/globalsFlag', async (original) => ({
  ...(await original<typeof import('../../services/globalsFlag')>()),
  globalsEnabled: true,
}));
vi.mock('../../services/api', async (original) => ({
  ...(await original<typeof import('../../services/api')>()),
  apiUrl: 'https://synthetic.invalid',
  loginUrl: () => 'https://synthetic.invalid/auth/login',
  apiRequest: (path: string, init: RequestInit) => fetch(`https://synthetic.invalid${path}`, init),
}));
vi.mock('../../services/save/SavePanel', () => ({
  SavePanel: () => null,
  SaveController: () => null,
}));
vi.mock('../compendium/CompendiumBadge', () => ({
  CompendiumBadge: () => null,
  CompendiumWarmup: () => null,
  useCompendiumCount: () => ({ state: 'ready', count: 0 }),
}));

const tooltip: Tooltip = {
  hash: 10,
  text: { en: { text: 'Saved', updatedAt: '2026-01-01T00:00:00Z', updatedBy: 'fixture' } },
  associated: [],
};
const user = { id: 1, login: 'fixture', role: 'maintainer' as const };
let bundle: Bundle;
let root: Root;
let host: HTMLDivElement;
let calls: { path: string; method: string; body?: unknown }[];
let statusAnswer: string;
let postAnswer: () => Response;
/** What somebody else saved after the page loaded: the newest commit and its text. */
let newerSave: { commit: string; date: string; author?: string; tooltip: Tooltip } | undefined;
let inspectionIds: Set<string>;
let inspectionResult: (opId: string, page: number) => Response | Promise<Response>;
let inspectionAdmissionLost: boolean;
let inspectionKickConflict: boolean;

it.each(['Removed', 'New'] as const)('shows only authored Raw for a %s entry', async (kind) => {
  const authored = '<bold>Authored text</bold>';
  const removed = kind === 'Removed';
  const live = removed
    ? { ...tooltip, hash: -10, text: { en: { ...tooltip.text.en!, text: 'Effective text' } } }
    : null;
  const published = { status: 'ready', tooltip: live } as const;
  const entry: PendingTooltip = {
    tooltip: removed
      ? { ...tooltip, hash: -10, text: {} }
      : { ...tooltip, text: { en: { ...tooltip.text.en!, text: authored } } },
    name: removed ? 'Removed global' : 'New tooltip',
    category: 'Fixture',
    categoryId: 'fixture',
    categoryOrder: 0,
    markerOnly: false,
    isNew: !removed,
    part: removed
      ? {
          kind: 'titles',
          name: 'Removed global',
          change: 'removed',
          published,
          source: { before: { en: authored }, after: {} },
          pending: {
            id: 'global-removed',
            kind: 'titles',
            name: 'Removed global',
            change: 'removed',
            digest: 'a'.repeat(64),
            languages: { en: { before: authored, after: null } },
            affected: [],
          },
        }
      : undefined,
  };
  await act(async () =>
    root.render(
      <ReviewDetail
        entry={entry}
        published={published}
        classification={{ kind }}
        raw
        onRetry={() => {}}
      />,
    ),
  );
  const bodies = host.querySelectorAll('[data-raw-body]');
  expect(bodies).toHaveLength(1);
  expect(bodies[0].querySelector('code')?.textContent).toBe(authored);
  expect(host.querySelector('[data-rendered-body]')).toBeNull();
  expect(host.textContent).not.toContain('Effective text');
});

function buttons(label: string) {
  return [...host.querySelectorAll('button')].filter(
    (b) => b.textContent === label || b.textContent?.replace(/ \(\d+\)$/, '') === label,
  );
}
function button(label: string) {
  const found = buttons(label)[0];
  if (!found) throw Error(`Missing button ${label}: ${host.textContent}`);
  return found;
}
async function flush() {
  await act(async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
}

// The group header's checkbox selects every publishable change in the group (no "Select page").
async function selectAll() {
  await waitFor(() => {
    const groups = [...host.querySelectorAll<HTMLInputElement>('input[data-review-group-toggle]')];
    expect(groups.length).toBeGreaterThan(0);
    for (const box of groups) {
      expect(box.disabled).toBe(false);
      expect(box.closest('[hidden], [aria-hidden="true"], [inert]')).toBeNull();
    }
  });
  for (const box of host.querySelectorAll<HTMLInputElement>('input[data-review-group-toggle]'))
    await act(async () => box.click());
  await waitFor(() => {
    const publish = headPublish();
    expect(publish).not.toBeNull();
    expect(publish?.disabled).toBe(false);
  });
}
/** The head line's "Publish N", which opens the confirmation. */
function headPublish() {
  return host.querySelector<HTMLButtonElement>('button[data-review-publish]');
}
async function openPublish() {
  await act(async () => headPublish()!.click());
  await flush();
}
async function waitFor(check: () => void) {
  await vi.waitFor(
    async () => {
      await flush();
      check();
    },
    { interval: 1 },
  );
}
async function click(label: string) {
  if (/^Publish \d/.test(label)) await waitFor(() => expect(button(label).disabled).toBe(false));
  await act(async () => button(label).click());
  await flush();
}
async function mount(route = '/review', hasComparison = true) {
  await act(async () =>
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [route] },
        createElement(
          Routes,
          null,
          createElement(
            Route,
            { element: createElement(Layout) },
            createElement(Route, { path: '/review', element: createElement(ReviewPage) }),
          ),
        ),
      ),
    ),
  );
  await waitFor(() => {
    expect(useDataStore.getState().status).toBe('ready');
    if (hasComparison) {
      expect(
        host.querySelector(
          'section[aria-label="Selected change"] section[aria-label$=" comparison"]',
        ),
      ).not.toBeNull();
    }
    const sidebar = host.querySelector('nav[aria-label="Pending saved changes"]');
    expect(sidebar).not.toBeNull();
    expect(sidebar!.querySelector('[aria-busy="true"]')).toBeNull();
  });
}

beforeEach(async () => {
  vi.stubEnv('VITE_PUBLISHER_ENABLED', '1');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute('open');
    },
  });
  useReviewSession.setState({
    acknowledgments: {},
    pushing: false,
    notice: undefined,
    error: undefined,
  });
  useReviewQueue.getState().clearSelection();
  bundle = {
    sourceCommit: 'baseline',
    generatedAt: '2026-01-01T00:00:00Z',
    tooltips: { 10: structuredClone(tooltip) },
    pushed: {},
    permissions: { users: {} },
  };
  vi.mocked(loadGenerator).mockResolvedValue({
    categories: [],
    items: {
      10: { hash: 10, name: 'Tooltip 10', categoryId: 'other', icon: '', inGameDescription: '' },
    } as never,
    aliases: {},
  });
  vi.mocked(loadBundle).mockImplementation(async () => structuredClone(bundle));
  useDataStore.setState({ data: null, status: 'idle', error: null });
  useAuthStore.setState({ user, loading: false, load: async () => {} });
  useDraftStore.setState({
    hydrated: true,
    hydrate: async () => {},
    activate: async () => {},
    drafts: {},
  });
  calls = [];
  clearSavedOverlay();
  newerSave = undefined;
  statusAnswer = 'pending';
  inspectionIds = new Set();
  inspectionAdmissionLost = false;
  inspectionKickConflict = false;
  inspectionResult = (opId) =>
    Response.json({
      operations: [
        {
          opId,
          status: 'done',
          impact: { approval: { opId, scope: 'b'.repeat(64) }, total: 0, page: 0, rows: [] },
        },
      ],
    });
  postAnswer = () => Response.json({ opId: 'x', status: 'pending' }, { status: 202 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace('https://synthetic.invalid', '');
      if (newerSave && path.startsWith('/history/') && !path.includes('live=1'))
        return Response.json(
          path.includes('commit=')
            ? { commit: newerSave.commit, tooltip: newerSave.tooltip }
            : {
                page: 1,
                commits: [
                  {
                    commit: newerSave.commit,
                    author: newerSave.author ?? 'Second editor',
                    date: newerSave.date,
                    message: 'Newer save',
                  },
                ],
              },
        );
      if (path.startsWith('/history/'))
        return Response.json(
          path.includes('live=1') ? { tooltip: null, pushedHash: null } : { page: 1, commits: [] },
        );
      calls.push({
        path,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(init.body as string) : undefined,
      });
      if (path.split('?')[0] === '/publish' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        if (body.impact === 'inspect') {
          inspectionIds.add(body.opId);
          if (inspectionAdmissionLost) {
            inspectionAdmissionLost = false;
            return new Response('Missing response', { status: 503 });
          }
          return Response.json({ opId: body.opId, status: 'pending' }, { status: 202 });
        }
        return postAnswer();
      }
      if (path.startsWith('/publish/status')) {
        const opId = new URL(url).searchParams.get('opId');
        if (opId && inspectionIds.has(opId))
          return inspectionResult(opId, Number(new URL(url).searchParams.get('impactPage') ?? 0));
        return Response.json({ operations: [{ opId, status: statusAnswer }] });
      }
      if (path === '/publish/kick')
        return inspectionKickConflict
          ? Response.json({ error: 'Publish already finished' }, { status: 409 })
          : Response.json({ status: 'pending' }, { status: 202 });
      if (path === '/publish/ack') return Response.json({ acknowledged: true });
      throw Error(`Blocked network: ${url}`);
    }),
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await publishDriver.start('1');
});
afterEach(async () => {
  publishDriver.stop();
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const posts = () =>
  calls.filter(
    (c) =>
      c.path.split('?')[0] === '/publish' &&
      (c.body as { impact?: unknown } | undefined)?.impact !== 'inspect',
  );

it('selects either enhanced transition row as a unit, undoes it, and sends both digests', async () => {
  const { base, enhanced, name, movedBlock } = enhancedPublishPairs[0];
  const row = (hash: number, text: string): Tooltip => ({
    ...tooltip,
    hash,
    text: { en: { ...tooltip.text.en!, text } },
  });
  const before = [row(base, 'Base'), row(enhanced, 'Separate enhanced')];
  const after = [row(base, `Base\n\n${movedBlock}`), row(enhanced, `import main from ${base}`)];
  bundle.tooltips = Object.fromEntries(after.map((row) => [row.hash, row]));
  bundle.pushed = Object.fromEntries(
    await Promise.all(before.map(async (row) => [row.hash, await publishableHash(row)])),
  );
  vi.mocked(loadGenerator).mockResolvedValue({
    categories: [],
    items: Object.fromEntries(
      after.map(({ hash }) => [
        hash,
        {
          hash,
          name: hash === base ? name : `${name} (enhanced)`,
          categoryId: 'other',
          icon: '',
          inGameDescription: '',
        },
      ]),
    ) as never,
    aliases: {},
  });
  const fetchOther = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    for (const row of before)
      if (String(url).includes(`/history/${row.hash}?live=1`))
        return Response.json({ tooltip: row, pushedHash: bundle.pushed[row.hash] });
    return fetchOther(url, init);
  });
  await mount(`/review?hash=${base}`, false);
  const box = (hash: number) =>
    host.querySelector<HTMLInputElement>(`[data-review-toggle="${hash}"]`)!;
  await waitFor(() => {
    expect(box(base)).not.toBeNull();
    expect(box(enhanced)).not.toBeNull();
  });
  await act(async () => box(enhanced).click());
  expect(box(base).checked && box(enhanced).checked).toBe(true);
  await act(async () => box(base).click());
  expect(box(base).checked || box(enhanced).checked).toBe(false);

  const decide = () => host.querySelector<HTMLButtonElement>('footer[aria-label="Decide"] button')!;
  expect(decide().textContent).toContain('Include both');
  await act(async () => decide().click());
  expect(box(base).checked && box(enhanced).checked).toBe(true);
  await act(async () => useReviewQueue.getState().undo(new Set()));
  expect(box(base).checked || box(enhanced).checked).toBe(false);

  await selectAll();
  await openPublish();
  await click('Publish 2');
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(posts()[0]?.body).toMatchObject({
    hashes: expect.arrayContaining([base, enhanced]),
    expected: Object.fromEntries(
      await Promise.all(after.map(async (row) => [row.hash, await publishableHash(row)])),
    ),
  });
});

it('shows the effective German change in the tooltip detail and publish confirmation', async () => {
  const id = 'g_refill-0001';
  const en = { ...tooltip.text.en!, text: 'English <title Details [G_refill] />' };
  const live = {
    ...tooltip,
    text: { en, de: { ...en, text: 'Alt <title Details [G_refill] />' } },
  };
  const edited = { ...live, text: { en, de: { ...en, text: 'Neu <title Details [G_refill] />' } } };
  const english = {
    body: 'English note',
    revision: 'r1',
    updatedAt: en.updatedAt,
    updatedBy: en.updatedBy,
  };
  bundle.globals = {
    entries: [
      {
        version: 1,
        id,
        kind: 'titles',
        name: 'G_refill',
        revision: 'r2',
        nameHistory: [],
        definitions: {
          en: english,
          de: { ...english, body: 'Deutsche Notiz', sourceRevision: 'r1' },
        },
      },
    ],
    sync: { status: 'current', causeIds: [], lastFailure: null, causeEntries: {} },
  };
  bundle.globalsPending = [
    {
      id,
      kind: 'titles',
      name: 'G_refill',
      change: 'changed',
      digest: 'a'.repeat(64),
      affected: [10],
      languages: { de: { before: null, after: 'Deutsche Notiz' } },
    },
  ];
  const marker = await publishableHash(live);
  bundle.pushed[10] = marker;
  bundle.tooltips[10] = edited;
  const fetchHistory = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) =>
      url.includes('/history/10?live=1')
        ? Promise.resolve(Response.json({ tooltip: live, pushedHash: marker }))
        : fetchHistory(url, init),
    ),
  );
  await mount('/review?hash=10', false);
  const detail = () => host.querySelector('section[aria-label="Selected change"]');
  await waitFor(() => expect(detail()?.textContent).toContain('No visible change'));
  await selectAll();
  await waitFor(() => {
    expect(detail()?.textContent).toContain('Text changed in German');
    expect(detail()?.querySelector('section[lang="de"]')?.textContent).toContain('Neu');
  });
  const switchMode = async (label: string) => {
    const group = host.querySelector('[aria-label="Diff view"]')!;
    const mode = [...group.querySelectorAll('button')].find((node) => node.textContent === label)!;
    await act(async () => mode.click());
  };
  await switchMode('Raw');
  expect(detail()?.querySelectorAll('[data-raw-body]')).toHaveLength(1);
  expect(detail()?.querySelector('[data-raw-body]')?.textContent).toContain(
    '<title Details [G_refill] />',
  );
  expect(detail()?.querySelector('[data-rendered-body]')).toBeNull();
  await switchMode('Rendered');
  await openPublish();
  await waitFor(() => {
    const dialog = host.querySelector('dialog[open]');
    const row = [...(dialog?.querySelectorAll('li') ?? [])].find((item) =>
      item.textContent?.includes('Tooltip 10'),
    );
    expect(dialog?.textContent).toContain('1 tooltip with changed text');
    expect(row?.textContent).toContain('Text changed');
  });
  await click('Cancel');
  await act(async () => useReviewQueue.getState().clearSelection());
  expect(detail()?.textContent).toContain('No visible change');
  expect(detail()?.querySelector('section[lang="de"]')).toBeNull();
});

it('loads a manually included migration leftover before confirming a removal selection', async () => {
  bundle.pushed[10] = await publishableHash(tooltip);
  bundle.tooltips[20] = { ...structuredClone(tooltip), hash: 20 };
  bundle.inactiveMoves = { 20: { by: 1, at: '2026-11-14T00:00:00Z' } };
  vi.mocked(loadGenerator).mockResolvedValue({
    categories: [],
    items: {
      10: { hash: 10, name: 'Tooltip 10', categoryId: 'other', icon: '', inGameDescription: '' },
    } as never,
    aliases: { 30: { to: 10, kind: 'frame' } },
  });
  await mount();
  await selectAll();
  await click('Show');
  const group = [...host.querySelectorAll('button')].find((node) =>
    node.textContent?.includes('Migration leftovers'),
  )!;
  await act(async () => group.click());
  const row = () => host.querySelector<HTMLAnchorElement>('a[data-review-hash="10"]');
  await waitFor(() => expect(row()).not.toBeNull());
  await act(async () => row()!.click());
  const include = () => host.querySelector<HTMLButtonElement>('footer[aria-label="Decide"] button');
  await waitFor(() => expect(include()?.textContent).toContain('Include'));
  await act(async () => include()!.click());
  await waitFor(() => {
    expect(headPublish()?.textContent).toContain('Publish 2');
    expect(
      vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/history/10?live=1')),
    ).toBe(true);
  });
  await openPublish();
  expect(host.querySelector('dialog[open]')?.textContent).toContain('Publish to live');
  expect(posts()).toHaveLength(0);
});

it('follows one reviewed request through Queued and Published', async () => {
  await mount();
  expect(host.textContent).toContain('1 change waiting to go live');
  await selectAll();
  await openPublish();
  const dialog = host.querySelector('dialog')!;
  expect(dialog.textContent).toContain('Publish to live');
  expect(dialog.textContent).toContain('1 new tooltip');
  expect(dialog.textContent).toContain('Tooltip 10');
  await waitFor(() =>
    expect(dialog.textContent).toContain('No differences in the generated legacy files.'),
  );
  vi.useFakeTimers({ toFake: ['Date'] });
  await click('Publish 1');
  await waitFor(() => expect(posts()).toHaveLength(1));
  const body = posts()[0]!.body as { opId: string; hashes: number[]; expected: object };
  // One request for the whole confirmed selection.
  expect(Object.keys(body).sort()).toEqual(['expected', 'hashes', 'impact', 'opId', 'selection']);
  expect(body).toMatchObject({
    selection: 'whole',
    impact: { opId: [...inspectionIds][0], scope: 'b'.repeat(64) },
  });
  expect(inspectionIds.size).toBe(1);
  expect(body.hashes).toEqual([10]);
  expect(body.expected).toEqual({ 10: await publishableHash(tooltip) });
  // The legacy path is never used with the flag on.
  expect(calls.some((c) => c.path === '/push-live')).toBe(false);
  await waitFor(() => {
    const activity = host.querySelector('[aria-label="Publish activity"]')!;
    expect(activity.textContent).toContain('Publishing, safe to close.');
    expect(activity.textContent).toContain('1 tooltip');
  });
  // Still pending in the list, but cannot be picked again.
  expect(host.textContent).toContain('1 change waiting to go live');
  expect(host.textContent).toContain('Publishing…');
  expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
  // The Worker finishes: the next status poll turns it into Published and clears the pending count.
  statusAnswer = 'done';
  postAnswer = () => Response.json({ opId: 'x', result: { status: 'done' } });
  vi.setSystemTime(Date.now() + publishTiming.pollMs(0) + 500);
  await act(async () => void (await publishDriver.refresh()));
  await waitFor(() => {
    const activity = host.querySelector('[aria-label="Publish activity"]')!;
    expect(activity.textContent).toContain('Published');
    expect(host.textContent).toContain('0 changes waiting to go live');
  });
  expect(vi.mocked(loadBundle)).toHaveBeenCalledTimes(1);
  expect(useReviewSession.getState().acknowledgments[10]).toEqual({
    digest: await publishableHash(tooltip),
    previous: undefined,
  });
  await click('Dismiss');
  await waitFor(() => expect(host.querySelector('[aria-label="Publish activity"]')).toBeNull());
});

it('names an unselected pending import before confirmation, then publishes its reviewed closure', async () => {
  bundle.tooltips[10]!.text.en!.text = 'import main from 20';
  bundle.tooltips[20] = {
    ...structuredClone(tooltip),
    hash: 20,
    custom: { name: 'Dependency', categoryId: 'other' },
  };
  await mount();
  await waitFor(() => expect(host.querySelector('input[data-review-toggle="10"]')).not.toBeNull());
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[data-review-toggle="10"]')!.click(),
  );
  await openPublish();
  expect(host.querySelector('dialog[open]')).toBeNull();
  expect(host.textContent).toContain('Include Dependency before publishing.');
  expect(posts()).toHaveLength(0);
  expect(useReviewSession.getState().pushing).toBe(false);
  await selectAll();
  await openPublish();
  await click('Publish 2');
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect((posts()[0]!.body as { hashes: number[] }).hashes.sort()).toEqual([10, 20]);
  expect(useReviewSession.getState().error).toBeUndefined();
});

/** Waiting changes that each need the next: 10, 20 (another category), and 30 (translations only). */
async function chain() {
  const row = (hash: number, text: string, ...links: number[]): Tooltip => ({
    ...structuredClone(tooltip),
    hash,
    text: { en: { ...tooltip.text.en!, text } },
    associated: links.map((to) => ({ hash: to, kind: 'related' as const })),
  });
  bundle.tooltips = {
    10: row(10, 'Saved', 20),
    20: row(20, 'Saved', 30),
    30: row(30, 'Saved'),
    40: row(40, 'Unrelated'),
  };
  bundle.pushed = { 30: await publishableHash(row(30, 'Live')) };
  bundle.translationPublish = {
    version: 'translation-publish-v1',
    liveCommit: 'e'.repeat(40),
    lanes: {},
    only: { tooltips: [30], globals: [] },
  };
  const category = { 10: 'other', 20: 'none', 30: 'other', 40: 'none' };
  vi.mocked(loadGenerator).mockResolvedValue({
    categories: [
      { id: 'other', label: 'Other', group: 'Other', order: 0 },
      { id: 'none', label: 'None', group: 'Other', order: 1 },
    ],
    items: Object.fromEntries(
      Object.entries(category).map(([hash, categoryId]) => [
        hash,
        {
          hash: Number(hash),
          name: `Tooltip ${hash}`,
          categoryId,
          icon: '',
          inGameDescription: '',
        },
      ]),
    ) as never,
    aliases: {},
  });
}
const tick = (hash: number) =>
  host.querySelector<HTMLInputElement>(`input[data-review-toggle="${hash}"]`);
const includeNeeded = () => host.querySelector<HTMLButtonElement>('[data-review-include-needed]');
async function press(target: HTMLElement) {
  await act(async () => {
    target.focus();
    target.click();
  });
  await flush();
}
const resetGroups = () =>
  useReviewQueue.setState({ collapsed: new Set(), leftovers: 'hidden', translations: 'hidden' });

it('includes everything a publish still needs with one press, also closed and folded rows', async () => {
  resetGroups();
  await chain();
  await mount();
  await waitFor(() => expect(tick(10)).not.toBeNull());
  await press(tick(10)!);
  await act(async () => useReviewQueue.getState().setGroupsCollapsed(['none'], true));
  expect(tick(20)).toBeNull();
  expect(tick(30)).toBeNull();
  await openPublish();
  expect(host.querySelector('dialog[open]')).toBeNull();
  expect(host.textContent).toContain('Include Tooltip 30 and Tooltip 20 before publishing.');
  expect(includeNeeded()?.textContent).toBe('Include all 2');

  await press(includeNeeded()!);
  // Included and in sight; nothing was published, and the next press is Publish.
  expect([...useReviewQueue.getState().selected].sort()).toEqual([10, 20, 30]);
  expect(tick(20)?.checked && tick(30)?.checked).toBe(true);
  expect(tick(40)?.checked).toBe(false);
  expect(host.textContent).not.toContain('before publishing');
  expect(host.textContent).not.toContain('hidden by your');
  expect(document.activeElement).toBe(headPublish());
  expect(host.querySelector('dialog[open]')).toBeNull();
  expect(posts()).toHaveLength(0);

  await openPublish();
  const dialog = host.querySelector('dialog[open]')!;
  for (const hash of [10, 20, 30]) expect(dialog.textContent).toContain(`Tooltip ${hash}`);
  await click('Publish 3');
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect((posts()[0]!.body as { hashes: number[] }).hashes.sort()).toEqual([10, 20, 30]);
  resetGroups();
});

it('keeps the message in step with what is included by hand', async () => {
  resetGroups();
  await chain();
  await mount();
  await waitFor(() => expect(tick(10)).not.toBeNull());
  await press(tick(10)!);
  await openPublish();
  await press(tick(20)!);
  expect(host.textContent).toContain('Include Tooltip 30 before publishing.');
  expect(includeNeeded()?.textContent).toBe('Include it');
  // Without the change that needed them, nothing is asked for.
  await press(tick(10)!);
  expect(host.textContent).not.toContain('before publishing');
  expect(includeNeeded()).toBeNull();
});

it('asks again only after Publish, not when a change is taken out by hand', async () => {
  resetGroups();
  await chain();
  await mount();
  await waitFor(() => expect(tick(10)).not.toBeNull());
  await press(tick(10)!);
  await openPublish();
  await press(includeNeeded()!);
  await press(tick(20)!);
  expect(host.textContent).not.toContain('before publishing');
  await openPublish();
  expect(host.textContent).toContain('Include Tooltip 20 before publishing.');
  await click('Clear');
  await press(tick(10)!);
  expect(host.textContent).not.toContain('before publishing');
  resetGroups();
});

it('drops the message once a change it names starts to publish, or is live', async () => {
  resetGroups();
  await chain();
  await mount();
  await waitFor(() => expect(tick(10)).not.toBeNull());
  const running = (...hashes: number[]) =>
    act(async () =>
      usePublishState.setState({
        ops: hashes.length
          ? [
              {
                opId: 'other',
                userId: '1',
                createdAt: Date.now(),
                status: 'pending',
                expected: {},
                hashes,
              } as never as PublishOp,
            ]
          : [],
      }),
    );
  await press(tick(10)!);
  await openPublish();
  expect(includeNeeded()?.textContent).toBe('Include all 2');
  // Another tab publishes one of them.
  await running(20);
  expect(host.textContent).not.toContain('before publishing');
  await openPublish();
  // The rest of the chain hangs on the running one.
  expect(host.textContent).toContain(
    "Tooltip 20 must publish too, but can't be included yet. It is being published.",
  );
  expect(includeNeeded()).toBeNull();
  await act(async () =>
    useReviewSession.setState({
      acknowledgments: {
        20: { digest: await publishableHash(bundle.tooltips[20]!), previous: undefined },
      },
    }),
  );
  await running();
  await waitFor(() => expect(tick(20)).toBeNull());
  expect(host.textContent).not.toContain("can't be included yet");
  await openPublish();
  expect(host.querySelector('dialog[open]')?.textContent).toContain('Tooltip 10');
});

it('includes both halves of a base and enhanced pair with the button', async () => {
  resetGroups();
  const { base, enhanced, movedBlock } = enhancedPublishPairs[0];
  const row = (hash: number, text: string): Tooltip => ({
    ...structuredClone(tooltip),
    hash,
    text: { en: { ...tooltip.text.en!, text } },
    custom: { name: `Tooltip ${hash}`, categoryId: 'other' },
  });
  bundle.tooltips = {
    10: { ...row(10, 'Saved'), associated: [{ hash: base, kind: 'related' }] },
    [base]: row(base, `Base\n\n${movedBlock}`),
    [enhanced]: row(enhanced, `import main from ${base}`),
  };
  await mount('/review?hash=10');
  await waitFor(() => expect(tick(10)).not.toBeNull());
  await press(tick(10)!);
  await openPublish();
  expect(includeNeeded()?.textContent).toBe('Include all 2');
  await press(includeNeeded()!);
  expect(tick(base)?.checked && tick(enhanced)?.checked).toBe(true);
  expect(headPublish()?.textContent).toContain('Publish 3');
});

it('opens the leftovers and translations only for the rows that are in them', async () => {
  resetGroups();
  bundle.tooltips[20] = {
    ...structuredClone(tooltip),
    hash: 20,
    custom: { name: 'Leftover', categoryId: 'other' },
  };
  await mount();
  const { entries, reveal } = useReviewQueue.getState();
  await act(async () =>
    useReviewQueue.setState({
      entries: entries!.map((entry) =>
        entry.tooltip.hash === 20 ? { ...entry, markerOnly: true } : entry,
      ),
    }),
  );
  await act(async () => reveal([10]));
  expect(useReviewQueue.getState()).toMatchObject({ leftovers: 'hidden', translations: 'hidden' });
  await act(async () => reveal([20]));
  expect(useReviewQueue.getState()).toMatchObject({ leftovers: 'open', translations: 'hidden' });
  resetGroups();
});

it.each([
  ['query=Tooltip+10', '2 included changes are hidden by your search.'],
  ['kind=New', '1 included change is hidden by your filters.'],
  ['kind=New&query=Tooltip+10', '2 included changes are hidden by your search and filters.'],
])('says that %s hides included rows, only after its button', async (filters, line) => {
  resetGroups();
  await chain();
  await mount(`/review?hash=10&${filters}`);
  await waitFor(() => expect(tick(10)).not.toBeNull());
  await press(tick(10)!);
  await openPublish();
  expect(host.textContent).not.toContain('hidden by your');
  await press(includeNeeded()!);
  expect(useReviewQueue.getState().selected.size).toBe(3);
  expect(host.textContent).toContain(line);
  // The filters stay until the person clears them; then every included row shows.
  expect(tick(30)).toBeNull();
  await press(button('Clear filters'));
  await waitFor(() => expect(tick(20)?.checked && tick(30)?.checked).toBe(true));
  expect(host.textContent).not.toContain('hidden by your');
  expect(document.activeElement).toBe(headPublish());
  resetGroups();
});

it('shows stale and failed outcomes and leaves the tooltips pending', async () => {
  await mount();
  await selectAll();
  await openPublish();
  vi.useFakeTimers({ toFake: ['Date'] });
  await click('Publish 1');
  await waitFor(() => expect(posts()).toHaveLength(1));
  statusAnswer = 'stale';
  // The status carries no reasons: the exact POST replays the terminal result.
  postAnswer = () =>
    Response.json({
      opId: 'x',
      result: {
        status: 'stale',
        held: [{ hash: 10, code: 'changed', reason: 'Saved text changed after review.' }],
      },
    });
  vi.setSystemTime(Date.now() + publishTiming.pollMs(0) + 500);
  await act(async () => void (await publishDriver.refresh()));
  await waitFor(() => {
    const activity = host.querySelector('[aria-label="Publish activity"]')!;
    expect(activity.textContent).toContain('Attention');
    expect(activity.textContent).toContain(
      'Not published: Tooltip 10 (Saved text changed after review).',
    );
  });
  expect(host.textContent).toContain('1 change waiting to go live');
  expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(false);
  expect(useReviewSession.getState().acknowledgments).toEqual({});
});

const laterText = (text: string): NonNullable<typeof newerSave> => ({
  commit: 'c'.repeat(40),
  date: '2026-01-01T00:05:00Z',
  tooltip: {
    ...tooltip,
    text: { en: { text, updatedAt: '2026-01-01T00:05:00Z', updatedBy: 'second' } },
  },
});
const detail = () => host.querySelector('section[aria-label="Selected change"]')!.textContent;

it('shows the new text after a refused publish and never publishes it unseen', async () => {
  newerSave = {
    commit: 'b'.repeat(40),
    date: '2026-01-01T00:02:00Z',
    author: 'First editor',
    tooltip,
  };
  await mount();
  await waitFor(() => expect(detail()).toContain('First editor'));
  await selectAll();
  await openPublish();
  vi.useFakeTimers({ toFake: ['Date'] });
  await click('Publish 1');
  await waitFor(() => expect(posts()).toHaveLength(1));
  // The publish runs into somebody else's save.
  newerSave = laterText('Their newer text');
  statusAnswer = 'stale';
  postAnswer = () =>
    Response.json({
      opId: 'x',
      result: {
        status: 'stale',
        held: [{ hash: 10, code: 'changed', reason: 'Saved text changed after review.' }],
      },
    });
  vi.setSystemTime(Date.now() + publishTiming.pollMs(0) + 500);
  await act(async () => void (await publishDriver.refresh()));
  await waitFor(() => expect(detail()).toContain('Their newer text'));
  expect(detail()).not.toContain('First editor');
  await waitFor(() => expect(detail()).toContain('Second editor'));
  expect(host.textContent).toContain(
    'Tooltip 10 changed after this list loaded. Review the new text before you publish it.',
  );
  expect(useReviewQueue.getState().selected.size).toBe(0);
  expect(headPublish()!.disabled).toBe(true);
  // Included again, the notice goes, and the new text is what gets published.
  await selectAll();
  expect(host.textContent).not.toContain('changed after this list loaded');
  await openPublish();
  await click('Publish 1');
  const sent = () =>
    new Map(
      posts().map(({ body }) => {
        const { opId, expected } = body as { opId: string; expected: Record<string, string> };
        return [opId, expected[10]];
      }),
    );
  await waitFor(() => expect(sent().size).toBe(2));
  expect([...sent().values()]).toEqual([
    await publishableHash(tooltip),
    await publishableHash(newerSave.tooltip),
  ]);
});

it('never shows an older text under the name of a newer save', async () => {
  newerSave = laterText('Their newer text');
  await mount();
  await waitFor(() => expect(detail()).toContain('Their newer text'));
  // The last saver is asked for again once the new text has been open for a moment.
  await waitFor(() => expect(detail()).toContain('Second editor'));
  expect(host.textContent).toContain('Tooltip 10 changed after this list loaded.');
});

it('takes a tooltip out of the selection when a newer save appears for it', async () => {
  bundle.tooltips[20] = {
    ...structuredClone(tooltip),
    hash: 20,
    custom: { name: 'Second', categoryId: 'other' },
  };
  await mount('/review?hash=20');
  await selectAll();
  expect(useReviewQueue.getState().selected.size).toBe(2);
  newerSave = laterText('Their newer text');
  await click('Skip S');
  await waitFor(() => expect(host.textContent).toContain('Tooltip 10 changed after this list'));
  expect([...useReviewQueue.getState().selected]).toEqual([20]);
});

it('recovers an older whole request and keeps its held row pending and selectable', async () => {
  bundle.tooltips[20] = {
    ...structuredClone(tooltip),
    hash: 20,
    custom: { name: 'Second', categoryId: 'other' },
  };
  await mount();
  vi.useFakeTimers({ toFake: ['Date'] });
  const inputs = await Promise.all(
    [10, 20].map(async (hash) => ({
      hash,
      digest: await publishableHash(bundle.tooltips[hash]!),
      previous: undefined,
      name: hash === 20 ? 'Second' : 'Tooltip 10',
    })),
  );
  await act(async () => {
    await publishDriver.create(inputs);
  });
  await waitFor(() => expect(posts()).toHaveLength(1));
  statusAnswer = 'done';
  postAnswer = () =>
    Response.json({
      opId: 'x',
      result: {
        status: 'done',
        held: [{ hash: 20, code: 'changed', reason: 'Saved text changed after review.' }],
      },
    });
  vi.setSystemTime(Date.now() + publishTiming.pollMs(0) + 500);
  await act(async () => void (await publishDriver.refresh()));
  await waitFor(() => {
    const activity = host.querySelector('[aria-label="Publish activity"]')!;
    expect(activity.textContent).toContain('Partly live');
    expect(activity.textContent).toContain(
      'Not published: Second (Saved text changed after review). The rest is live.',
    );
    expect(host.textContent).toContain('1 change waiting to go live');
  });
  expect(Object.keys(useReviewSession.getState().acknowledgments)).toEqual(['10']);
  // Touch and keyboard open the full reasons (no hover title there).
  const reasons = host.querySelector<HTMLElement>(
    '[aria-label="Publish activity"] [role="button"]',
  )!;
  expect(reasons.getAttribute('aria-expanded')).toBe('false');
  await act(async () => reasons.click());
  expect(reasons.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('[aria-label="Publish activity"] ul')!.getAttribute('aria-live')).toBe(
    'polite',
  );
  expect(host.querySelector<HTMLInputElement>('input[data-review-toggle="20"]')!.disabled).toBe(
    false,
  );
  // Dismissing a partly held publish acknowledges it for the account's other devices.
  await click('Dismiss');
  await waitFor(() =>
    expect(calls.find((c) => c.path === '/publish/ack')?.body).toMatchObject({
      opId: (posts()[0]!.body as { opId: string }).opId,
    }),
  );
});

it.each(['cancel', 'account', 'publish'] as const)(
  'ignores inspection arriving after %s',
  async (change) => {
    let release: (() => void) | undefined;
    const ready = inspectionResult;
    inspectionResult = async (id) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return ready(id, 0);
    };
    await mount();
    await selectAll();
    await openPublish();
    await waitFor(() => expect(release).toBeDefined());
    const releaseOriginal = release;
    expect(button('Publish 1').disabled).toBe(false);
    expect(host.querySelector('dialog[open]')?.textContent).toContain(
      '1 new tooltip selected for publishing.',
    );
    if (change === 'cancel') await click('Cancel');
    else if (change === 'account')
      await act(async () => useAuthStore.setState({ user: { ...user, id: 2 } }));
    else {
      await act(async () => {
        const confirm = button('Publish 1');
        confirm.click();
        confirm.click();
      });
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0]?.body).not.toHaveProperty('impact');
    }
    if (change === 'cancel') await openPublish();
    await act(async () => releaseOriginal?.());
    if (change === 'cancel') {
      expect(host.querySelector('dialog[open]')?.textContent).toContain(
        'Checking generated publish impact',
      );
      expect(host.querySelector('dialog[open]')?.textContent).not.toContain('No differences');
    } else expect(host.querySelector('dialog[open]')).toBeNull();
    expect(posts()).toHaveLength(change === 'publish' ? 1 : 0);
  },
);

it('publishes the selected rows without approval after inspection fails', async () => {
  inspectionResult = (opId) => Response.json({ operations: [{ opId, status: 'failed' }] });
  await mount();
  await selectAll();
  await openPublish();
  await waitFor(() => expect(host.textContent).toContain('Generated impact unavailable.'));
  await click('Publish 1');
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(posts()[0]?.body).toMatchObject({ hashes: [10], selection: 'whole' });
  expect(posts()[0]?.body).not.toHaveProperty('impact');
});

it('keeps Cancel as the alternate action when confirming a translation removal', async () => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const entry: PendingTooltip = {
    tooltip,
    name: 'Tooltip 10',
    category: 'Fixture',
    categoryId: 'fixture',
    categoryOrder: 0,
    markerOnly: false,
    isNew: false,
    lane: {
      key: '10:de',
      hash: 10,
      lang: 'de',
      row: undefined,
      identity: '10',
      saved: undefined,
      editorPath: '/t/10?lang=de',
    },
  };
  await act(async () =>
    root.render(
      <PushConfirm
        entries={[entry]}
        kinds={new Map()}
        background
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    ),
  );
  await click('Publish 1');
  expect(document.activeElement).toBe(button('Cancel'));
  expect(onConfirm).not.toHaveBeenCalled();
  await click('Cancel');
  expect(onCancel).not.toHaveBeenCalled();
  await click('Publish 1');
  await click('Remove and publish 1');
  expect(onConfirm).toHaveBeenCalledOnce();
});

it('keeps all impact rows reachable for a selection larger than one result page', async () => {
  inspectionResult = (opId, page) =>
    Response.json({
      operations: [
        {
          opId,
          status: 'done',
          impact: {
            approval: { opId, scope: 'b'.repeat(64) },
            total: 81,
            page,
            rows: Array.from({ length: page ? 1 : 80 }, (_, index) => ({
              hash: 100 + page * 80 + index,
              name: page ? 'Last linked reader' : `Reader ${index}`,
              dependent: true,
              descriptions: ['dim'],
              metadata: [],
            })),
          },
        },
      ],
    });
  await mount();
  await selectAll();
  await openPublish();
  await waitFor(() => expect(host.textContent).toContain('Page 1 of 2'));
  await click('Next page');
  await waitFor(() => expect(host.textContent).toContain('Last linked reader'));
  expect(host.textContent).toContain('Generated output changes for 81 tooltips.');
  await click('Previous page');
  await waitFor(() => expect(host.textContent).toContain('Page 1 of 2'));
  await click('Publish 1');
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(posts()[0]?.body).toMatchObject({
    impact: { opId: [...inspectionIds][0], scope: 'b'.repeat(64) },
  });
});

it.each([false, true])(
  'shows exact kept and held rows before confirming (all held=%s)',
  async (allHeld) => {
    bundle.tooltips[20] = {
      ...structuredClone(tooltip),
      hash: 20,
      custom: { name: 'Second', categoryId: 'other' },
    };
    inspectionResult = (opId) =>
      Response.json({
        operations: [
          {
            opId,
            status: 'done',
            impact: {
              approval: { opId, scope: 'b'.repeat(64) },
              total: 2,
              page: 0,
              partial: { kept: allHeld ? 0 : 1, held: allHeld ? 2 : 1 },
              rows: [
                {
                  kind: 'tooltip',
                  id: '20',
                  name: 'Second',
                  disposition: 'held',
                  reason: 'Saved text changed.',
                },
                allHeld
                  ? {
                      kind: 'tooltip',
                      id: '10',
                      name: 'Tooltip 10',
                      disposition: 'held',
                      reason: 'Blocked by a dependency.',
                    }
                  : { kind: 'tooltip', id: '10', name: 'Tooltip 10', disposition: 'kept' },
              ],
            },
          },
        ],
      });
    await mount();
    await selectAll();
    await openPublish();
    await waitFor(() => expect(host.textContent).toContain('Held · Saved text changed.'));
    const visible = host.querySelector('[aria-label="Selected rows and output changes"]')!;
    expect(visible.textContent).toContain('Second');
    expect(visible.textContent).toContain('Tooltip 10');
    const inspected = calls.find(
      (call) => (call.body as { impact?: string } | undefined)?.impact === 'inspect',
    )?.body as { hashes: number[] };
    expect([...inspected.hashes].sort((a, b) => a - b)).toEqual([10, 20]);
    if (allHeld) {
      expect(visible.textContent).toContain('Held · Blocked by a dependency.');
      await click('Publish selection');
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0]?.body).toMatchObject({ hashes: inspected.hashes, selection: 'whole' });
      expect(posts()[0]?.body).not.toHaveProperty('impact');
    } else {
      expect(visible.textContent).toContain('Included in this publish');
      await click('Publish 1');
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0]?.body).toMatchObject({
        hashes: inspected.hashes,
        impact: { opId: [...inspectionIds][0], scope: 'b'.repeat(64) },
      });
    }
  },
);

it('retries the exact inspection ID and kicks it once if the runner stalls', async () => {
  const pace = vi
    .spyOn(publishTiming as { pollMs(age: number): number }, 'pollMs')
    .mockReturnValue(10);
  try {
    inspectionAdmissionLost = true;
    inspectionResult = (opId) => Response.json({ operations: [{ opId, status: 'pending' }] });
    await mount();
    vi.useFakeTimers({ toFake: ['Date'] });
    await selectAll();
    await openPublish();
    const inspections = () =>
      calls.filter(
        (entry) => (entry.body as { impact?: string } | undefined)?.impact === 'inspect',
      );
    await waitFor(() => expect(inspections()).toHaveLength(2));
    expect(inspections()[0].body).toEqual(inspections()[1].body);
    vi.setSystemTime(Date.now() + publishTiming.waitingMs + 1);
    await waitFor(() =>
      expect(calls.filter((entry) => entry.path === '/publish/kick')).toHaveLength(1),
    );
    expect(calls.find((entry) => entry.path === '/publish/kick')?.body).toEqual({
      opId: [...inspectionIds][0],
    });
    expect(posts()).toHaveLength(0);
    await click('Cancel');
  } finally {
    pace.mockRestore();
  }
});
it('recovers a completed inspection when its kick returns a conflict', async () => {
  const pace = vi
    .spyOn(publishTiming as { pollMs(age: number): number }, 'pollMs')
    .mockReturnValue(10);
  try {
    const ready = inspectionResult;
    inspectionKickConflict = true;
    inspectionResult = (opId, page) =>
      calls.some((call) => call.path === '/publish/kick')
        ? ready(opId, page)
        : Response.json({ operations: [{ opId, status: 'pending' }] });
    await mount();
    vi.useFakeTimers({ toFake: ['Date'] });
    await selectAll();
    await openPublish();
    await waitFor(() => expect(inspectionIds.size).toBe(1));
    vi.setSystemTime(Date.now() + publishTiming.waitingMs + 1);
    await waitFor(() =>
      expect(host.textContent).toContain('No differences in the generated legacy files.'),
    );
    await click('Publish 1');
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(calls.filter((call) => call.path === '/publish/kick')).toHaveLength(1);
    expect(inspectionIds.size).toBe(1);
  } finally {
    pace.mockRestore();
  }
});

it('retains the tick on unchanged text if the Worker refuses the queued publish', async () => {
  await mount();
  postAnswer = () => Response.json({ error: 'Upload lock is held' }, { status: 423 });
  await selectAll();
  await openPublish();
  await click('Publish 1');
  await waitFor(() =>
    expect(host.querySelector('[aria-label="Publish activity"]')?.textContent).toContain(
      'HTTP 423',
    ),
  );
  expect(useReviewQueue.getState().selected.has(10)).toBe(true);
});

it('keeps the operation and offers Retry once it has waited three minutes', async () => {
  await mount();
  await selectAll();
  await openPublish();
  vi.useFakeTimers({ toFake: ['Date'] });
  await click('Publish 1');
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(buttons('Retry')).toHaveLength(0);
  vi.setSystemTime(Date.now() + publishTiming.waitingMs + 5_000);
  await act(async () => void (await publishDriver.refresh()));
  await waitFor(() => {
    expect(host.querySelector('[aria-label="Publish activity"]')!.textContent).toContain('Waiting');
    expect(buttons('Retry')).toHaveLength(1);
  });
  // Manual recovery is available before the automatic kick threshold.
  expect(calls.filter((c) => c.path === '/publish/kick')).toHaveLength(0);
  await click('Retry');
  await waitFor(() => expect(calls.filter((c) => c.path === '/publish/kick')).toHaveLength(1));
});

it('lists requests other editors queued from the bundle, with Retry', async () => {
  const opId = '01M6GMFKG0JPP01N49ZMR9Z9TS';
  bundle.publishQueue = [
    {
      opId,
      requester: { id: 9, login: 'other' },
      hashes: [10],
      createdAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    },
  ];
  await mount();
  const activity = host.querySelector('[aria-label="Publish activity"]')!;
  expect(activity.textContent).toContain('1 publish request waiting');
  await click('Retry');
  await waitFor(() =>
    expect(calls.find((c) => c.path === '/publish/kick')?.body).toEqual({ opId }),
  );
});

it('rebuilds the in-flight state from storage after a reload and never mints a second opId', async () => {
  postAnswer = () => new Response('offline', { status: 503 });
  await mount();
  await selectAll();
  await openPublish();
  await click('Publish 1');
  await waitFor(() => expect(posts()).toHaveLength(1));
  const first = (posts()[0]!.body as { opId: string }).opId;
  // "Reload": new page load, same storage.
  publishDriver.stop();
  await act(async () => root.unmount());
  root = createRoot(host);
  postAnswer = () => Response.json({ opId: first, status: 'pending' }, { status: 202 });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 10_000);
  await publishDriver.start('1');
  await mount();
  await waitFor(() => expect(posts().length).toBeGreaterThanOrEqual(2));
  expect(new Set(posts().map((c) => (c.body as { opId: string }).opId))).toEqual(new Set([first]));
  expect(host.querySelector('[aria-label="Publish activity"]')!.textContent).toContain(
    'Publishing, safe to close.',
  );
});

it('shows no publish controls or activity to accounts that cannot publish', async () => {
  useAuthStore.setState({ user: { ...user, role: 'trial' } });
  await mount();
  expect(host.querySelector('[aria-label="Publish activity"]')).toBeNull();
  expect(headPublish()).toBeNull();
  expect(host.textContent).toContain('Sign in as an editor or maintainer to publish.');
});

it('flag off: the legacy push path and wording are unchanged and nothing is stored or polled', async () => {
  vi.stubEnv('VITE_PUBLISHER_ENABLED', '');
  await mount();
  await selectAll();
  await openPublish();
  expect(host.querySelector('dialog')!.textContent).toContain('Push to live');
  expect(buttons('Push 1 live')).toHaveLength(1);
  expect(host.querySelector('[aria-label="Publish activity"]')).toBeNull();
  expect(calls.filter((c) => c.path.startsWith('/publish'))).toEqual([]);
});
