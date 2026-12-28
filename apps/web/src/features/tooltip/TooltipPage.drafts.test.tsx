// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { redo, undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defaultSyncedSettings,
  type Association,
  type CompendiumData,
  type Tooltip,
} from '@clarity/core';
import { TooltipPage } from './TooltipPage';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { useCompendiumStore } from '../compendium/store';
import { loadSandboxPerkText, resetSandboxPerkText } from '../manifest/manifestText';
import { loadManifestStats } from '../manifest/manifestStats';
import { setEditorDraftFetch, type EditorDraft } from '../../services/editorDrafts';
import { hunksOf, keepHunks, undoHunks } from '../ai/hunks';
import { useAiHunks } from '../ai/hunkStore';
import { useAiNotes } from '../ai/notes';
import { useSaveState } from '../../services/save/state';
import { rejectedDrafts } from '../ai/rejectedDrafts';
import type { User } from '../../services/api';
import { exactDate } from '../../services/format/date';

vi.mock('../../services/api', async (original) => ({
  ...(await original<typeof import('../../services/api')>()),
  apiUrl: 'https://api.fixture.invalid',
}));
vi.mock('../editor', async (original) => {
  const { ClarityEditor } = await original<typeof import('../editor')>();
  return {
    ClarityEditor: (props: import('../editor').ClarityEditorProps) =>
      useRealEditor ? (
        <ClarityEditor {...props} />
      ) : (
        <div
          data-editor={props.tooltipHash}
          data-enhanced-options={props.globals.allowBaseEnhanced}
        >
          {props.value}
        </div>
      ),
  };
});
vi.mock('../preview', () => ({
  PreviewColumn: () => null,
  TooltipPreview: ({ text, children }: { text: string; children?: ReactNode }) => (
    <div data-draft-preview="">{children || text}</div>
  ),
}));
vi.mock('../history/HistoryPanel', () => ({ HistoryPanel: () => null }));
vi.mock('../compendium/CompendiumPanel', () => ({ CompendiumPanel: () => null }));

const stamp = '2026-11-01T00:00:00Z';
const tooltip = (hash: number, en: string): Tooltip => ({
  hash,
  associated: [],
  text: { en: { text: en, updatedAt: stamp, updatedBy: 'x' } },
});
const related = (...hashes: number[]): Association[] =>
  hashes.map((hash) => ({ hash, kind: 'related' }));
const keyContext = (hash: number): Association => ({ hash, kind: 'key-context' });
const draft = (hash: number): EditorDraft => ({
  schemaVersion: 1,
  hash,
  english: `Drafted text ${hash}`,
  sourceCommit: 'b'.repeat(40),
  source: { tab: 'Weapon Perks', gid: '7', range: 'C3', text: 'Sheet text' },
  styleGuide: 'v1',
  createdAt: stamp,
  model: 'claude-opus-5-5',
});
const compendium = (plain: string) =>
  ({
    fetchedAt: stamp,
    tabs: [
      {
        gid: '7',
        name: 'Weapon Perks',
        rows: [],
        grid: [{ row: 3, col: 2, cell: { plain, runs: [{ text: plain }] } }],
      },
    ],
  }) as unknown as CompendiumData;

let requests: string[];
let offline: boolean;
let useRealEditor = false;
function setData(tooltips: Record<number, Tooltip>) {
  useDataStore.setState({
    status: 'ready',
    data: {
      aliases: {},
      categories: [{ id: 'perks', label: 'Perks', group: 'Weapons', order: 1 }],
      items: {
        10: { hash: 10, name: 'Empty perk', icon: '', categoryId: 'perks' },
        11: { hash: 11, name: 'Written perk', icon: '', categoryId: 'perks' },
        12: { hash: 12, name: 'Undrafted perk', icon: '', categoryId: 'perks' },
        14: { hash: 14, name: 'Another perk', icon: '', categoryId: 'perks' },
      },
      bundle: {
        sourceCommit: 'test',
        generatedAt: stamp,
        tooltips,
        permissions: { users: {} },
        pushed: {},
      },
    } as unknown as EditorData,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 404 })),
  );
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => setTimeout(run, 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  requests = [];
  offline = false;
  setEditorDraftFetch(async (path) => {
    requests.push(path);
    if (offline) throw new TypeError('Failed to fetch');
    if (path === 'index.json')
      return new Response(JSON.stringify({ schemaVersion: 1, hashes: [10, 11] }));
    if (path === 'drafts/10.json') return new Response(JSON.stringify(draft(10)));
    return new Response('', { status: 404 });
  });
  setData({ 10: tooltip(10, ''), 11: tooltip(11, 'Saved text'), 12: tooltip(12, '') });
  useDraftStore.setState({ hydrated: true, drafts: {} });
  useCompendiumStore.setState({ data: compendium('Sheet text'), load: async () => {} });
  useAuthStore.setState({ user: { id: 1, login: 'pat', role: 'editor' }, loading: false });
});
afterEach(() => {
  useRealEditor = false;
  setEditorDraftFetch(undefined);
  resetSandboxPerkText();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function mount(path: string) {
  // The page starts both bundled-text loads (sandbox perks and manifest stats) on mount. Let them
  // settle before rendering, so a slow lazy chunk cannot finish during a later test and replace
  // the perk text a test set with resetSandboxPerkText.
  await loadSandboxPerkText();
  await loadManifestStats();
  const router = createMemoryRouter([{ path: '/t/:hash', element: <TooltipPage /> }], {
    initialEntries: [path],
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<RouterProvider router={router} />));
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
  const loadButtons = () =>
    [...host.querySelectorAll('button')].filter((node) => node.textContent === 'Load draft…');
  const trigger = () => loadButtons().find((node) => !node.hasAttribute('aria-hidden'));
  /** The hidden stand-in that keeps the header still until the index answers. */
  const slot = () => loadButtons().find((node) => node.hasAttribute('aria-hidden'));
  return {
    host,
    router,
    settle,
    trigger,
    slot,
    async open() {
      await act(async () => trigger()!.click());
      return document.querySelector<HTMLElement>('[role="dialog"]')!;
    },
    async unmount() {
      await act(async () => root.unmount());
      router.dispose();
    },
  };
}

async function clickAssociation(page: Awaited<ReturnType<typeof mount>>, label: string) {
  const row = page.host.querySelector<HTMLButtonElement>(
    'section[aria-label="Associations for 10"] button[aria-expanded="false"]',
  );
  if (row && !row.hasAttribute('data-add')) await act(async () => row.click());
  const buttons = [
    ...page.host.querySelectorAll<HTMLButtonElement>(
      'section[aria-label="Associations for 10"] button',
    ),
  ];
  const button = buttons.find((node) => node.getAttribute('aria-label') === label);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

async function selectAssociation(page: Awaited<ReturnType<typeof mount>>, name: string) {
  const field = page.host.querySelector<HTMLInputElement>(
    '[aria-label="Search associated tooltips"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, name);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const listId = field.getAttribute('aria-controls')!;
  const list = document.getElementById(listId)!;
  const option = [...list.querySelectorAll<HTMLElement>('[role="option"]')].find((row) =>
    row.textContent?.includes(name),
  );
  expect(option).toBeDefined();
  await act(async () => option!.click());
}

it('keeps the focus on the button from one drafted tooltip to the next, and closes its draft', async () => {
  setEditorDraftFetch(async (path) => {
    if (path === 'index.json')
      return new Response(JSON.stringify({ schemaVersion: 1, hashes: [10, 12] }));
    return new Response(JSON.stringify(draft(path === 'drafts/10.json' ? 10 : 12)));
  });
  const page = await mount('/t/10');
  await page.settle();
  const button = page.trigger()!;
  button.focus();
  await page.open();
  await act(async () => page.router.navigate('/t/12'));
  await page.settle();
  expect(page.trigger()).toBe(button);
  expect(document.activeElement).toBe(button);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect((await page.open()).querySelector('[data-draft-preview]')?.textContent).toBe(
    'Drafted text 12',
  );
  // Back on the first one the popover is not open again by itself.
  await act(async () => page.router.navigate('/t/10'));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await page.unmount();
});

it('leaves an open draft closed once AI changes that came meanwhile are decided', async () => {
  const page = await mount('/t/10');
  await page.settle();
  await page.open();
  await act(async () => useAiHunks.setState({ counts: { 10: 1 } }));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => useAiHunks.setState({ counts: {} }));
  expect(page.trigger()).toBeDefined();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await page.unmount();
});

it('offers the draft for an empty tooltip and loads it as an ordinary local edit', async () => {
  setData({ 10: { ...tooltip(10, ''), associated: [keyContext(11)] } });
  const page = await mount('/t/10');
  // The index is not known yet: a hidden slot holds the button's room, so its answer moves nothing.
  expect(page.trigger()).toBeUndefined();
  const slot = page.slot()!;
  expect(slot.style.visibility).toBe('hidden');
  const before = slot.previousElementSibling;
  expect(requests).toEqual([]);
  await page.settle();
  expect(requests).toEqual(['index.json', 'drafts/10.json']);
  expect(page.slot()).toBeUndefined();
  expect(page.trigger()!.previousElementSibling).toBe(before);
  // It goes with this entry's text while a step names the next one.
  expect(page.trigger()!.matches('article [class*="entryControl"]')).toBe(true);
  const dialog = await page.open();
  expect(dialog.querySelector('[data-draft-preview]')?.textContent).toBe('Drafted text 10');
  expect(dialog.textContent).toContain('Weapon Perks');
  expect(dialog.querySelector('a[data-source-ref]')?.getAttribute('href')).toContain(
    'gid=7&range=C3',
  );
  expect(dialog.textContent).not.toContain('changed after');
  expect(written(dialog)).toEqual(writtenAt);
  const load = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Load draft')!;
  await act(async () => load.click());
  // Nothing is saved: the text is this tooltip's unsaved draft, and the control is gone.
  expect(useDraftStore.getState().drafts[10]?.next.text.en?.text).toBe('Drafted text 10');
  expect(useDraftStore.getState().drafts[10]?.next.associated).toEqual([keyContext(11)]);
  expect(page.host.querySelector('[data-editor="10"]')?.textContent).toBe('Drafted text 10');
  expect(page.trigger()).toBeUndefined();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  // Discard (or undo back to empty) offers it again, with no new request.
  await act(async () => useDraftStore.getState().discard(10));
  await page.settle();
  expect(page.trigger()).toBeDefined();
  expect(requests).toEqual(['index.json', 'drafts/10.json']);
  await page.unmount();
});

describe('on a phone and on a wide screen', () => {
  const screen = (phone: boolean) =>
    vi.stubGlobal('matchMedia', (media: string) => ({
      matches: phone && /max-width:\s*700px/.test(media),
      media,
      addEventListener() {},
      removeEventListener() {},
    }));
  const type = (hash: number, text: string) =>
    act(async () =>
      useDraftStore
        .getState()
        .edit(useDataStore.getState().data!.bundle.tooltips[hash]!, 'en', text, 'pat'),
    );

  it.each([true, false])(
    'offers and loads nothing over a typed letter (phone: %s)',
    async (phone) => {
      screen(phone);
      const page = await mount('/t/10');
      await page.settle();
      // The popover is open with its Load button as the letter comes.
      const dialog = await page.open();
      const load = [...dialog.querySelectorAll('button')].find(
        (node) => node.textContent === 'Load draft',
      )!;
      await type(10, 'a');
      await act(async () => load.click());
      await page.settle();
      expect(useDraftStore.getState().drafts[10]?.next.text.en?.text).toBe('a');
      expect(page.trigger()).toBeUndefined();
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      // A phone's row keeps the button's room, out of reach; a wide one gives it up.
      const slot = page.slot();
      expect(!!slot).toBe(phone);
      if (slot) {
        expect(slot.style.visibility).toBe('hidden');
        expect(slot.tabIndex).toBe(-1);
      }
      await page.unmount();
    },
  );

  it('holds no room for a typed letter where none was held before', async () => {
    screen(true);
    const known = await mount('/t/10');
    await known.settle();
    await known.unmount();
    // The index is known now, and does not list this tooltip.
    const page = await mount('/t/12');
    expect(page.slot()).toBeUndefined();
    await type(12, 'a');
    expect(page.slot()).toBeUndefined();
    await page.unmount();
  });
});

it('stages references with the text and keeps existing association edits through undo and redo', async () => {
  useRealEditor = true;
  const base = { ...tooltip(10, ''), associated: [keyContext(11), ...related(15)] };
  setData({ 10: base, 12: tooltip(12, ''), 14: tooltip(14, ''), 15: tooltip(15, '') });
  const data = useDataStore.getState().data!;
  useDataStore.setState({
    data: {
      ...data,
      aliases: {
        13: { to: 12, kind: 'name' },
        16: { to: 11, kind: 'name' },
        19: { to: 10, kind: 'name' },
      },
    },
  });
  useDraftStore
    .getState()
    .updateDraft(base, (next) => ({ ...next, associated: [keyContext(11), ...related(14)] }));
  setEditorDraftFetch(
    async (path) =>
      new Response(
        JSON.stringify(
          path === 'index.json'
            ? { schemaVersion: 1, hashes: [10] }
            : { ...draft(10), references: [keyContext(13), 12, 16, 15, 19, 2, 4294967295] },
        ),
      ),
  );
  const page = await mount('/t/10');
  await page.settle();
  const dialog = await page.open();
  const load = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Load draft')!;
  const getDraft = () => useDraftStore.getState().drafts[10]?.next;
  expect(getDraft()?.text.en?.text).toBe('');
  expect(getDraft()?.associated).toEqual([keyContext(11), ...related(14)]);

  const observed: (Tooltip | undefined)[] = [];
  const stop = useDraftStore.subscribe((state, previous) => {
    if (state.drafts !== previous.drafts) observed.push(state.drafts[10]?.next);
  });
  await act(async () => load.click());
  expect(observed).toEqual([getDraft()]);
  stop();
  expect(getDraft()?.text.en?.text).toBe('Drafted text 10');
  expect(getDraft()?.associated).toEqual([keyContext(11), ...related(14), keyContext(12)]);

  const editor = EditorView.findFromDOM(page.host.querySelector('.cm-editor')!)!;
  await act(async () => {
    expect(undo(editor)).toBe(true);
  });
  expect(getDraft()?.text.en?.text).toBe('');
  expect(getDraft()?.associated).toEqual([keyContext(11), ...related(14)]);
  await act(async () => {
    expect(redo(editor)).toBe(true);
  });
  expect(getDraft()?.text.en?.text).toBe('Drafted text 10');
  expect(getDraft()?.associated).toEqual([keyContext(11), ...related(14), keyContext(12)]);
  expect(data.bundle.tooltips[10]).toEqual(base);
  await act(async () => {
    expect(undo(editor)).toBe(true);
  });
  await clickAssociation(page, 'Add to References');
  await selectAssociation(page, 'Undrafted perk');
  await act(async () => {
    expect(redo(editor)).toBe(true);
  });
  expect(getDraft()?.text.en?.text).toBe('Drafted text 10');
  expect(getDraft()?.associated).toEqual([keyContext(11), ...related(14, 12)]);
  await act(async () => {
    expect(undo(editor)).toBe(true);
  });
  expect(getDraft()?.text.en?.text).toBe('');
  expect(getDraft()?.associated).toEqual([keyContext(11), ...related(14, 12)]);
  await act(async () => useDraftStore.getState().discard(10));
  await page.settle();
  expect(getDraft()).toBeUndefined();
  expect(page.trigger()).toBeDefined();
  await page.unmount();
});

it.each(['replacement', 'alias removal', 'kind edit'] as const)(
  'ends draft ownership after a picker %s',
  async (action) => {
    useRealEditor = true;
    const aliasRefresh = action === 'alias removal';
    const base = {
      ...tooltip(10, ''),
      associated: [keyContext(11), ...related(...(aliasRefresh ? [13] : []))],
    };
    setData({ 10: base, 13: tooltip(13, ''), 14: tooltip(14, '') });
    setEditorDraftFetch(
      async (path) =>
        new Response(
          JSON.stringify(
            path === 'index.json'
              ? { schemaVersion: 1, hashes: [10] }
              : { ...draft(10), references: [keyContext(12), ...related(14)] },
          ),
        ),
    );
    const page = await mount('/t/10');
    await page.settle();
    const dialog = await page.open();
    const load = [...dialog.querySelectorAll('button')].find(
      (b) => b.textContent === 'Load draft',
    )!;
    await act(async () => load.click());
    const editor = EditorView.findFromDOM(page.host.querySelector('.cm-editor')!)!;
    const associated = () => useDraftStore.getState().drafts[10]?.next.associated;
    expect(associated()).toEqual([...base.associated, keyContext(12), ...related(14)]);
    if (aliasRefresh) {
      const data = useDataStore.getState().data!;
      // The first displayed copy now resolves to 12, but the picker removes its stored alias 13.
      await act(async () =>
        useDataStore.setState({
          data: { ...data, aliases: { 13: { to: 12, kind: 'name' } } },
        }),
      );
    }
    await clickAssociation(page, 'Add to References');
    if (action === 'kind edit') {
      await clickAssociation(page, 'Move Undrafted perk');
      const move = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent === 'Move to References',
      )!;
      await act(async () => move.click());
      expect(associated()).toEqual([keyContext(11), ...related(12, 14)]);
    } else {
      // After the alias refresh both groups show this name: the one stored as 13 is a reference.
      await act(async () =>
        page.host
          .querySelector<HTMLElement>(
            `[data-association="${aliasRefresh ? 13 : 12}"] [aria-label="Remove Undrafted perk"]`,
          )!
          .click(),
      );
      expect(associated()).toEqual(
        aliasRefresh
          ? [keyContext(11), keyContext(12), ...related(14)]
          : [keyContext(11), ...related(14)],
      );
      if (!aliasRefresh) await selectAssociation(page, 'Undrafted perk');
    }
    await act(async () => {
      expect(undo(editor)).toBe(true);
    });
    expect(editor.state.doc.toString()).toBe('');
    expect(associated()).toEqual([keyContext(11), aliasRefresh ? keyContext(12) : related(12)[0]]);
    await page.unmount();
  },
);

it('loads, undoes, and redoes an older draft with its saved references intact', async () => {
  useRealEditor = true;
  const base = { ...tooltip(10, ''), associated: [keyContext(11)] };
  setData({ 10: base });
  const page = await mount('/t/10');
  await page.settle();
  const dialog = await page.open();
  const load = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Load draft')!;
  await act(async () => load.click());
  await clickAssociation(page, 'Add to References');
  const editor = EditorView.findFromDOM(page.host.querySelector('.cm-editor')!)!;
  for (const [step, english] of [
    [undo, ''],
    [redo, draft(10).english],
  ] as const) {
    await act(async () => {
      expect(step(editor)).toBe(true);
    });
    expect(editor.state.doc.toString()).toBe(english);
    expect(useDraftStore.getState().drafts[10]?.next.associated ?? base.associated).toEqual([
      keyContext(11),
    ]);
  }
  await page.unmount();
});

it('decides the header from the known index before it paints, so stepping moves nothing', async () => {
  const page = await mount('/t/12');
  await page.settle();
  // Opened before the index arrived, an undrafted tooltip keeps its hidden slot.
  expect(page.slot()).toBeDefined();
  expect(page.trigger()).toBeUndefined();
  for (const [path, offered] of [
    ['/t/10', true],
    ['/t/12', false],
    ['/t/10', true],
  ] as const) {
    // Checked on the first commit of each tooltip, before any timer or request runs.
    await act(async () => void page.router.navigate(path));
    expect(Boolean(page.trigger()), path).toBe(offered);
    expect(page.slot(), path).toBeUndefined();
    await page.settle();
    expect(Boolean(page.trigger()), path).toBe(offered);
  }
  // Back on a drafted tooltip, its button opens the draft.
  await act(async () => void page.router.navigate('/t/12'));
  await act(async () => void page.router.navigate('/t/10'));
  expect((await page.open()).textContent).toContain('Drafted text 10');
  await page.unmount();
});

const cellChanged = 'The Compendium cell changed after this draft was written.';
/** What the page's one date in `root` reads, and the instant behind it. */
const written = (root: ParentNode) => {
  const time = root.querySelector('time')!;
  return { line: time.parentElement!.textContent, at: time.getAttribute('datetime') };
};
const writtenAt = {
  line: `Written ${exactDate(stamp, defaultSyncedSettings)}`,
  at: stamp,
};

it('says when the Compendium source changed since the draft', async () => {
  useCompendiumStore.setState({ data: compendium('Sheet text, since reworded') });
  const page = await mount('/t/10');
  await page.settle();
  const dialog = await page.open();
  expect(dialog.textContent).toContain(cellChanged);
  expect(written(dialog)).toEqual(writtenAt);
  await page.unmount();
});

it('names the in-game description as a manifest draft source, never the Compendium', async () => {
  const load = vi.fn(async () => {});
  useCompendiumStore.setState({ data: null, load });
  resetSandboxPerkText({ 900: ['Perk', 'Grants  a bonus.'] });
  const data = useDataStore.getState().data!;
  useDataStore.setState({
    data: {
      ...data,
      items: { ...data.items, 10: { ...data.items[10]!, sandboxPerkHashes: [900] } },
    },
  });
  setEditorDraftFetch(async (path) =>
    path === 'index.json'
      ? new Response(JSON.stringify({ schemaVersion: 1, hashes: [10] }))
      : new Response(
          JSON.stringify({
            ...draft(10),
            source: { tab: 'Manifest', gid: '0', range: 'A1', text: 'Grants a bonus.' },
          }),
        ),
  );
  const page = await mount('/t/10');
  await page.settle();
  expect(page.trigger()!.title).toContain('in-game description');
  const dialog = await page.open();
  expect(dialog.textContent).toContain('From the in-game description');
  expect(written(dialog)).toEqual(writtenAt);
  expect(dialog.textContent).not.toContain('A1');
  expect(dialog.querySelector('a[data-source-ref]')).toBeNull();
  expect(dialog.textContent).not.toContain('changed after');
  // Bungie rewords it; then its text is unavailable (the bundled perk text failed).
  await act(async () => resetSandboxPerkText({ 900: ['Perk', 'Grants two bonuses.'] }));
  expect(dialog.textContent).toContain(
    'The in-game description changed after this draft was written.',
  );
  await act(async () => resetSandboxPerkText({}));
  expect(dialog.textContent).not.toContain('changed after');
  expect(load).not.toHaveBeenCalled();
  await page.unmount();
});

it('hides the control once the tooltip has text, here or saved elsewhere', async () => {
  const page = await mount('/t/10');
  await page.settle();
  expect(page.trigger()).toBeDefined();
  await act(async () => setData({ 10: tooltip(10, 'Saved by someone else'), 11: tooltip(11, '') }));
  expect(page.trigger()).toBeUndefined();
  await page.unmount();
});

it('asks nothing for written or undrafted tooltips beyond the one index', async () => {
  for (const path of ['/t/11', '/t/12']) {
    const page = await mount(path);
    await page.settle();
    expect(page.trigger()).toBeUndefined();
    await page.unmount();
  }
  expect(requests).toEqual(['index.json']);
});

it('shows nothing when offline', async () => {
  offline = true;
  const page = await mount('/t/10');
  await page.settle();
  expect(page.trigger()).toBeUndefined();
  await page.unmount();
});

it('is for editors and maintainers only, in English', async () => {
  for (const [user, path, shown] of [
    [{ id: 1, login: 'm', role: 'maintainer' }, '/t/10', true],
    [{ id: 2, login: 't', role: 'trial' }, '/t/10', false],
    [{ id: 3, login: 'l', role: 'translator', languages: ['en', 'de'] }, '/t/10', false],
    [{ id: 4, login: 'n', role: null }, '/t/10', false],
    [{ id: 1, login: 'm', role: 'maintainer' }, '/t/10?lang=de', false],
  ] as const) {
    useAuthStore.setState({ user: JSON.parse(JSON.stringify(user)) as User });
    const page = await mount(path);
    await page.settle();
    expect(Boolean(page.trigger()), `${user.role} ${path}`).toBe(shown);
    await page.unmount();
  }
});

it('scopes markup options by category for native and custom identities', async () => {
  setData({
    12: tooltip(12, 'Native without its own enhanced pair'),
    20: { ...tooltip(20, 'Custom perk'), custom: { name: 'Custom perk', categoryId: 'perks' } },
    30: { ...tooltip(30, 'Custom frame'), custom: { name: 'Custom frame', categoryId: 'frame' } },
  });
  const data = useDataStore.getState().data!;
  useDataStore.setState({
    data: {
      ...data,
      categories: [
        { ...data.categories[0]!, legacyType: 'Weapon Trait' },
        {
          id: 'enhanced',
          label: 'Enhanced',
          group: 'Weapons',
          order: 2,
          legacyType: 'Weapon Trait Enhanced',
        },
        { id: 'frame', label: 'Frames', group: 'Weapons', order: 3, legacyType: 'Weapon Frame' },
      ],
      items: { ...data.items, 11: { ...data.items[11]!, categoryId: 'enhanced', baseHash: 10 } },
    },
  });
  const page = await mount('/t/20');
  expect(page.host.querySelector('[data-editor="20"]')?.getAttribute('data-enhanced-options')).toBe(
    'true',
  );
  await act(async () => void (await page.router.navigate('/t/30')));
  expect(page.host.querySelector('[data-editor="30"]')?.getAttribute('data-enhanced-options')).toBe(
    'false',
  );
  await act(async () => void (await page.router.navigate('/t/12')));
  expect(page.host.querySelector('[data-editor="12"]')?.getAttribute('data-enhanced-options')).toBe(
    'true',
  );
  await page.unmount();
});

describe('a draft for a tooltip that has text', () => {
  const saved = 'First line stays.\nDeals 10 damage.\nLasts 4 seconds.';
  const english = 'First line stays.\nDeals 20 damage.\nLasts 6 seconds.';
  const update = (changes: object = {}) => ({
    ...draft(10),
    english,
    basedOn: saved,
    mismatchNote: 'The sheet says 20 damage and 6 seconds.',
    styleGuideSha: 'a'.repeat(40),
    ...changes,
  });
  const serve = (file: object) =>
    setEditorDraftFetch(async (path) => {
      requests.push(path);
      return Response.json(
        path === 'index.json'
          ? {
              schemaVersion: 1,
              hashes: [],
              updates: [{ hash: 10, basedOnSha: 'b'.repeat(40), createdAt: stamp }],
            }
          : file,
      );
    });
  const local = () => useDraftStore.getState().drafts[10]?.next;
  const count = () => useAiHunks.getState().counts[10] ?? 0;
  const editorOf = (page: Awaited<ReturnType<typeof mount>>) =>
    EditorView.findFromDOM(page.host.querySelector('.cm-editor')!)!;
  const press = async (root: ParentNode, label: string) => {
    const button = [...root.querySelectorAll('button')].find(
      (node) => node.textContent === label || node.getAttribute('aria-label') === label,
    );
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
  };
  const load = async (page: Awaited<ReturnType<typeof mount>>) => {
    await page.settle();
    await press(await page.open(), 'Load draft');
  };

  beforeEach(() => {
    useRealEditor = true;
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    });
    useAiHunks.setState({ counts: {}, sessions: {} });
    useAiNotes.setState({ byHash: {} });
    setData({ 10: { ...tooltip(10, saved), associated: [keyContext(11)] }, 12: tooltip(12, '') });
    serve(update());
  });

  it.each([
    [
      'the reasons in its file',
      [{ at: '20 damage', why: 'The cell says 20.' }],
      'The cell says 20.',
    ],
    ['no reasons when they are not readable', 'x', undefined],
  ])('shows %s at the changes', async (_, reasons, shown) => {
    serve(update({ reasons }));
    const page = await mount('/t/10');
    await load(page);
    expect(count()).toBeGreaterThan(0);
    expect(page.host.querySelector('.cm-ai-reason')?.textContent).toBe(shown);
    await page.unmount();
  });

  it('is offered with its note and loads as changes that wait for a decision', async () => {
    const page = await mount('/t/10');
    await page.settle();
    const dialog = await page.open();
    expect(dialog.textContent).toContain('The sheet says 20 damage and 6 seconds.');
    expect(written(dialog)).toEqual(writtenAt);
    expect(dialog.textContent).not.toContain('changed after');
    await act(async () => useCompendiumStore.setState({ data: compendium('Reworded') }));
    expect(dialog.textContent).toContain(cellChanged);
    await press(dialog, 'Load draft');
    expect(editorOf(page).state.doc.toString()).toBe(english);
    expect(count()).toBeGreaterThan(0);
    // An editor without AI access still gets the changes control, in the button's place.
    expect(page.trigger()).toBeUndefined();
    expect(page.slot()).toBeUndefined();
    expect(page.host.textContent).toMatch(/\d changes?/);
    expect(page.host.textContent).not.toContain('Draft with AI');
    await press(page.host, count() === 1 ? '1 change' : `${count()} changes`);
    // Its note is in AI notes, which stay open for the decision.
    expect(document.querySelector('[role="dialog"]')!.textContent).not.toContain('The sheet says');
    await press(document.querySelector('[role="dialog"]')!, 'AI notes');
    const notes = () => page.host.querySelector('#editor-panel-notes');
    expect(notes()!.textContent).toContain('The sheet says 20 damage and 6 seconds.');
    expect(written(notes()!)).toEqual({
      ...writtenAt,
      line: `Draft ${writtenAt.line.replace('W', 'w')}`,
    });
    await press(page.host, count() === 1 ? '1 change' : `${count()} changes`);
    await press(document.body, 'Keep all changes');
    expect(count()).toBe(0);
    expect(notes()).not.toBeNull();
    expect(local()?.text.en?.text).toBe(english);
    expect(rejectedDrafts()).toEqual({});
    // Its text is in the editor already: nothing to load, and no room held for it.
    expect(page.trigger()).toBeUndefined();
    expect(page.slot()).toBeUndefined();
    await page.unmount();
  });

  it('shows its note and reasons again after a reload, until the draft is discarded', async () => {
    serve(update({ reasons: [{ at: '20 damage', why: 'The cell says 20.' }] }));
    let page = await mount('/t/10');
    await load(page);
    await page.unmount();
    // A reload keeps the unsaved text and what lies on the device.
    useAiHunks.setState({ counts: {}, sessions: {} });
    useAiNotes.setState({ byHash: {} });
    page = await mount('/t/10');
    await page.settle();
    expect(count()).toBe(0);
    await press(page.host, 'AI notes');
    const notes = page.host.querySelector('#editor-panel-notes')!;
    expect(notes.textContent).toContain('The sheet says 20 damage and 6 seconds.');
    expect(notes.textContent).toContain('The cell says 20.');
    expect([...notes.querySelectorAll('del, ins')].map((line) => line.textContent)).toEqual([
      expect.stringContaining('Deals 10 damage.'),
      expect.stringContaining('Deals 20 damage.'),
    ]);
    // Another tab discards the draft: here it only goes away.
    await act(async () => useDraftStore.setState({ drafts: {} }));
    expect(page.host.querySelector('[data-status-notes]')).toBeNull();
    await page.unmount();
    page = await mount('/t/10');
    await page.settle();
    expect(page.host.querySelector('[data-status-notes]')).toBeNull();
    await page.unmount();
  });

  it('keeps its AI notes as they are through a save review that is cancelled', async () => {
    serve(update({ reasons: [{ at: '20 damage', why: 'The cell says 20.' }] }));
    const page = await mount('/t/10');
    await load(page);
    await press(page.host, 'AI notes');
    const panel = page.host.querySelector('#editor-panel-notes');
    const notes = useAiNotes.getState().byHash[10];
    expect(notes?.kept).toBeUndefined();
    await act(async () => useSaveState.setState({ locked: true }));
    await act(async () => useSaveState.setState({ locked: false }));
    expect(page.host.querySelector('#editor-panel-notes')).toBe(panel);
    expect(useAiNotes.getState().byHash[10]).toBe(notes);
    await page.unmount();
  });

  it('ends its AI notes when another tab saves a new text, but not for an undo', async () => {
    const page = await mount('/t/10');
    await load(page);
    await press(page.host, count() === 1 ? '1 change' : `${count()} changes`);
    await press(document.body, 'Keep all changes');
    await act(async () => useDraftStore.setState({ drafts: {} }));
    expect(useAiNotes.getState().byHash[10]).toBeDefined();
    await act(async () => setData({ 10: tooltip(10, 'Saved elsewhere.') }));
    expect(useAiNotes.getState().byHash[10]).toBeUndefined();
    await page.unmount();
  });

  it('shows base and enhanced when only the enhanced values change', async () => {
    const offer = async (basedOn: string, english: string) => {
      const data = useDataStore.getState().data!;
      setData({ 10: tooltip(10, basedOn), 13: tooltip(13, basedOn), 12: tooltip(12, '') });
      useDataStore.setState((state) => ({
        data: {
          ...state.data!,
          categories: [
            { ...data.categories[0]!, legacyType: 'Weapon Trait' },
            {
              id: 'enhanced',
              label: 'Enhanced',
              group: 'Weapons',
              order: 2,
              legacyType: 'Weapon Trait Enhanced',
            },
          ],
          items: {
            ...data.items,
            10: { ...data.items[10]!, enhancedHashes: [13] },
            13: {
              ...data.items[11]!,
              hash: 13,
              name: 'Enhanced perk',
              categoryId: 'enhanced',
              baseHash: 10,
            },
          },
        },
      }));
      serve(update({ basedOn, english }));
      const page = await mount('/t/10');
      await page.settle();
      const text = (await page.open()).querySelector('[data-draft-preview]')!.textContent;
      await page.unmount();
      document.body.innerHTML = '';
      return text;
    };
    const base = 'Deals 10 damage.\nenhanced (\nLasts 4 seconds.\n)';
    const only = await offer(base, base.replace('4', '6'));
    expect(only).toContain('Lasts 6 seconds.');
    expect(only).not.toContain('enhanced (');
    // A change the base render shows needs no comparison.
    expect(await offer(base, base.replace('10', '20'))).toContain('enhanced (');
  });

  it('leaves no run for the archive when the kept draft is discarded', async () => {
    const page = await mount('/t/10');
    await load(page);
    await act(async () => void keepHunks(editorOf(page)));
    expect(local()?.text.en?.text).toBe(english);
    expect(useAiHunks.getState().sessions[10]).toHaveLength(1);
    await act(async () => useDraftStore.getState().discard(10));
    expect(editorOf(page).state.doc.toString()).toBe(saved);
    // Discard has no Undo, so nothing can bring the run back.
    await act(async () => void undo(editorOf(page)));
    expect(editorOf(page).state.doc.toString()).toBe(saved);
    expect(useAiHunks.getState().sessions[10]).toBeUndefined();
    await page.unmount();
  });

  it('leaves nothing behind when every change is undone, and Ctrl+Z reopens it', async () => {
    serve(update({ references: [keyContext(12)] }));
    const page = await mount('/t/10');
    await load(page);
    expect(local()?.associated).toEqual([keyContext(11), keyContext(12)]);
    const label = () => (count() === 1 ? '1 change' : `${count()} changes`);
    await press(page.host, label());
    await press(document.body, 'Reject all changes');
    expect(editorOf(page).state.doc.toString()).toBe(saved);
    expect(local()).toBeUndefined();
    expect(rejectedDrafts()).toEqual({ 10: stamp });
    await act(async () => void undo(editorOf(page)));
    expect(count()).toBeGreaterThan(0);
    expect(local()?.associated).toEqual([keyContext(11), keyContext(12)]);
    await press(page.host, label());
    await press(document.body, 'Reject all changes');
    expect(local()).toBeUndefined();
    await page.unmount();
  });

  it('undoes the load after a complete undo was reopened, and redoes both', async () => {
    serve(update({ references: [keyContext(12)] }));
    const page = await mount('/t/10');
    await load(page);
    await press(page.host, count() === 1 ? '1 change' : `${count()} changes`);
    await press(document.body, 'Reject all changes');
    expect(rejectedDrafts()).toEqual({ 10: stamp });
    const step = (run: typeof undo) => act(async () => void run(editorOf(page)));
    await step(undo);
    expect(rejectedDrafts()).toEqual({});
    await step(undo);
    expect(editorOf(page).state.doc.toString()).toBe(saved);
    expect(count()).toBe(0);
    expect(local()).toBeUndefined();
    expect(rejectedDrafts()).toEqual({});
    await step(redo);
    expect(local()?.associated).toEqual([keyContext(11), keyContext(12)]);
    await step(redo);
    expect(local()).toBeUndefined();
    expect(rejectedDrafts()).toEqual({ 10: stamp });
    await page.unmount();
  });

  it('is rejected when a reopened change is undone last', async () => {
    serve(update({ english: 'New first line, reworded.\nDeals 10 damage.\nLasts 6 seconds.' }));
    const page = await mount('/t/10');
    await load(page);
    await press(page.host, 'Reject this change');
    await act(async () => void undo(editorOf(page)));
    const editor = editorOf(page);
    const [first, second] = hunksOf(editor.state).hunks.map((hunk) => hunk.id);
    await act(async () => void undoHunks(editor, [second!]));
    expect(rejectedDrafts()).toEqual({});
    await act(async () => void undoHunks(editor, [first!]));
    expect(rejectedDrafts()).toEqual({ 10: stamp });
    await page.unmount();
  });

  it('takes its association out when its only new line was already deleted by hand', async () => {
    serve(update({ english: `${saved}\nAdded.`, references: [keyContext(12)] }));
    const page = await mount('/t/10');
    await load(page);
    const editor = editorOf(page);
    await act(async () =>
      editor.dispatch({ changes: { from: saved.length, to: editor.state.doc.length } }),
    );
    expect(local()?.associated).toEqual([keyContext(11), keyContext(12)]);
    await act(async () => void undoHunks(editor));
    expect(local()).toBeUndefined();
    await page.unmount();
  });

  it('keeps an added association the person changed when the draft is undone', async () => {
    serve(update({ references: [keyContext(12), ...related(14)] }));
    const page = await mount('/t/10');
    await load(page);
    await act(async () =>
      useDraftStore.getState().updateDraft(local()!, (next) => ({
        ...next,
        associated: [keyContext(11), ...related(12, 14)],
      })),
    );
    await press(page.host, count() === 1 ? '1 change' : `${count()} changes`);
    await press(document.body, 'Reject all changes');
    expect(local()?.associated).toEqual([keyContext(11), ...related(12)]);
    await page.unmount();
  });

  it('keeps the associations when one change is kept', async () => {
    serve(
      update({
        english: 'New first line, reworded.\nDeals 10 damage.\nLasts 6 seconds.',
        references: [keyContext(12)],
      }),
    );
    const page = await mount('/t/10');
    await load(page);
    expect(count()).toBe(2);
    await press(page.host, 'Keep this change');
    await press(page.host, 'Reject this change');
    expect(count()).toBe(0);
    expect(local()?.associated).toEqual([keyContext(11), keyContext(12)]);
    expect(rejectedDrafts()).toEqual({});
    await page.unmount();
  });

  it('is not offered once the saved English differs, and moves nothing', async () => {
    setData({ 10: tooltip(10, `${saved} Edited.`) });
    const page = await mount('/t/10');
    await page.settle();
    expect(requests).toEqual(['index.json', 'drafts/10.json']);
    expect(page.trigger()).toBeUndefined();
    expect(page.slot()).toBeDefined();
    await page.unmount();
  });

  it('is there on the first picture once it is in memory, in the same place', async () => {
    const page = await mount('/t/10');
    await page.settle();
    const asked = [...requests];
    const place = page.trigger()!.previousElementSibling?.textContent;
    const step = (path: string) => act(async () => void (await page.router.navigate(path)));
    await step('/t/12');
    await step('/t/10');
    // No timer ran since the step: this is what the first commit drew.
    expect(page.trigger()!.previousElementSibling?.textContent).toBe(place);
    expect(page.slot()).toBeUndefined();
    await page.settle();
    expect(page.trigger()).toBeDefined();
    expect(requests).toEqual(asked);
    // Somebody else saved another text meanwhile: the room stays, the offer goes.
    await step('/t/12');
    await act(async () => setData({ 10: tooltip(10, `${saved} Edited.`), 12: tooltip(12, '') }));
    await step('/t/10');
    expect(page.trigger()).toBeUndefined();
    expect(page.slot()).toBeDefined();
    await page.unmount();
  });

  it('is gone at once after a sign-out or for an account that may not load it', async () => {
    const page = await mount('/t/10');
    await page.settle();
    expect(page.trigger()).toBeDefined();
    const step = (path: string) => act(async () => void (await page.router.navigate(path)));
    for (const user of [
      null,
      { id: 3, login: 'l', role: 'translator', languages: ['en', 'de'] },
      { id: 2, login: 't', role: 'trial' },
    ]) {
      await act(async () => useAuthStore.setState({ user: user as User | null }));
      expect(page.trigger()).toBeUndefined();
      await step('/t/12');
      await step('/t/10');
      expect(page.trigger()).toBeUndefined();
    }
    await page.unmount();
  });

  it('shows a draft that failed once and then arrived while another tooltip was open', async () => {
    let fail = true;
    let answer: (() => void) | undefined;
    setEditorDraftFetch(async (path) => {
      requests.push(path);
      if (path === 'index.json')
        return Response.json({
          schemaVersion: 1,
          hashes: [],
          updates: [{ hash: 10, basedOnSha: 'b'.repeat(40), createdAt: stamp }],
        });
      if (fail) return new Response('', { status: 429 });
      await new Promise<void>((resolve) => (answer = resolve));
      return Response.json(update());
    });
    const page = await mount('/t/10');
    await page.settle();
    expect(page.trigger()).toBeUndefined();
    const step = (path: string) => act(async () => void (await page.router.navigate(path)));
    fail = false;
    await step('/t/12');
    await step('/t/10');
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)));
    expect(requests).toEqual(['index.json', 'drafts/10.json', 'drafts/10.json']);
    await step('/t/12');
    await act(async () => answer!());
    await page.settle();
    await step('/t/10');
    await page.settle();
    await page.settle();
    expect(page.trigger()).toBeDefined();
    await page.unmount();
  });

  it('closes its popover at a step, also when the next draft is in memory', async () => {
    setData({ 10: tooltip(10, saved), 11: tooltip(11, saved), 12: tooltip(12, '') });
    setEditorDraftFetch(async (path) =>
      path === 'index.json'
        ? Response.json({
            schemaVersion: 1,
            hashes: [],
            updates: [10, 11].map((hash) => ({
              hash,
              basedOnSha: 'b'.repeat(40),
              createdAt: stamp,
            })),
          })
        : Response.json(update({ hash: Number(/\d+/.exec(path)![0]) })),
    );
    const page = await mount('/t/11');
    await page.settle();
    const step = (path: string) => act(async () => void (await page.router.navigate(path)));
    await step('/t/10');
    await page.settle();
    await page.open();
    await step('/t/11');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await page.unmount();
  });

  it('diffs against unsaved edits', async () => {
    const base = useDataStore.getState().data!.bundle.tooltips[10]!;
    useDraftStore.getState().edit(base, 'en', `${saved}\nTyped.`, 'pat');
    const page = await mount('/t/10');
    await load(page);
    expect(editorOf(page).state.doc.toString()).toBe(english);
    await press(page.host, count() === 1 ? '1 change' : `${count()} changes`);
    await press(document.body, 'Reject all changes');
    expect(local()?.text.en?.text).toBe(`${saved}\nTyped.`);
    await page.unmount();
  });
});

it.each([true, false])(
  'Discard gives the editor the focus only without a touch screen (touch: %s)',
  async (coarse) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: coarse && query === '(pointer: coarse)',
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    useRealEditor = true;
    const base = tooltip(12, '');
    setData({ 12: base });
    useDraftStore.setState({ drafts: { 12: { base, next: tooltip(12, 'Typed') } } });
    const page = await mount('/t/12');
    await page.settle();
    const editor = EditorView.findFromDOM(page.host.querySelector<HTMLElement>('.cm-editor')!)!;
    const press = (label: string) =>
      act(async () =>
        [...document.querySelectorAll<HTMLButtonElement>('button')]
          .find((button) => (button.getAttribute('aria-label') ?? button.textContent) === label)!
          .click(),
      );
    (document.activeElement as HTMLElement).blur();
    await press('Discard this draft');
    await press('Discard');
    await page.settle();
    expect(editor.state.doc.toString()).toBe('');
    expect(document.activeElement === editor.contentDOM).toBe(!coarse);
    await page.unmount();
  },
);
