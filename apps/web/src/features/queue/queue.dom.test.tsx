// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, type RouterProviderProps, Routes, useBlocker, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { DriftPage } from '../drift/DriftPage';
import { type EditorData, useDataStore } from '../../stores/data';
import { useAuthStore } from '../../stores/auth';
import type { User } from '../../services/api';
import { WorkThroughControl } from './QueueControl';
import { readStoredQueues, resetWorkQueues, useWorkQueues } from './store';
import { useWorkThrough } from './useQueue';
import type { QueueItem, WorkQueue } from './model';
import { TranslationsPage } from '../translations/TranslationsPage';

describe("QueueControl", () => {
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });


const names: Record<number, string> = { 11: 'Alpha', 12: 'Beta', 13: 'Gamma' };

function tooltip(hash: number, snapshot: string): Tooltip {
  return {
    hash,
    associated: [],
    text: {
      en: { text: `English ${hash}`, updatedAt: '2026-02-01T00:00:00.000Z', updatedBy: 'x' },
    },
    bungieSnapshot: { description: snapshot, snapshotAt: '2026-01-01T00:00:00.000Z' },
  };
}

function build(reviewed: number[] = []): EditorData {
  return {
    categories: [{ id: 'perks', label: 'Perks', group: 'Weapons', order: 1 }],
    items: Object.fromEntries(
      Object.entries(names).map(([hash, name]) => [
        hash,
        { hash: Number(hash), name, icon: '', categoryId: 'perks', inGameDescription: 'New' },
      ]),
    ),
    aliases: {},
    bundle: {
      sourceCommit: 'abc',
      generatedAt: '2026-02-01T00:00:00Z',
      tooltips: Object.fromEntries(
        Object.keys(names).map((hash) => [
          hash,
          tooltip(Number(hash), reviewed.includes(Number(hash)) ? 'New' : 'Old'),
        ]),
      ),
      permissions: { users: {} },
      pushed: {},
    },
  } as unknown as EditorData;
}


let host: HTMLDivElement;

let root: Root;

let router: RouterProviderProps['router'];

let location: ReturnType<typeof useLocation>;


/** The editor route, reduced to the work-through control fed the way TooltipPage feeds it. */
let blocking = false;

function Editor() {
  location = useLocation();
  // The editor's leave guard, reduced to refusing every navigation while `blocking` is set.
  useBlocker(() => blocking);
  const work = useWorkThrough(location.state);
  return <div data-editor>{work && <WorkThroughControl work={work} />}</div>;
}

function List() {
  location = useLocation();
  return <DriftPage />;
}


beforeEach(() => {
  blocking = false;
  resetWorkQueues();
  useDataStore.setState({ data: build() });
  useAuthStore.setState({ user: { login: 'person', role: 'editor' } as unknown as User });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  router = createMemoryRouter(
    [
      { path: '/drift', element: <List /> },
      { path: '/t/:hash', element: <Editor /> },
    ],
    { initialEntries: ['/drift'] },
  );
  act(() => root.render(<RouterProvider router={router} />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});


const button = (text: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (entry) =>
      entry.textContent?.includes(text) || entry.getAttribute('aria-label')?.includes(text),
  );

const link = (label: string) =>
  [...host.querySelectorAll<HTMLAnchorElement>('a')].find(
    (entry) => entry.getAttribute('aria-label')?.startsWith(label) || entry.textContent === label,
  );

const check = (name: string) =>
  host.querySelector<HTMLInputElement>(`input[aria-label="Select ${name}"]`)!;

const position = () => host.querySelector('[data-queue] [role="status"]')?.textContent;


describe('work through Bungie drift', () => {
  it('selected rows: frozen order, skip, done, finish, Leave restores the selection', async () => {
    act(() => check('Alpha').click());
    act(() => check('Gamma').click());
    expect(button('Work through all 3 shown')).toBeDefined();
    await act(async () => button('Work through 2 selected')!.click());
    expect(location.pathname).toBe('/t/11');
    expect(position()).toBe('1 of 2');
    // Focus lands on the queue (its position menu).
    expect(document.activeElement).toBe(host.querySelector('[data-queue] button[aria-haspopup]'));
    // No Previous before the first item.
    expect(
      host.querySelector('[aria-label="Previous in queue"][aria-disabled="true"]'),
    ).not.toBeNull();

    // Alt+PageDown presses Next: the open item passed by Next is skipped.
    await act(async () =>
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', altKey: true })),
    );
    expect(location.pathname).toBe('/t/13');
    expect(position()).toBe('2 of 2');
    expect(Object.values(useWorkQueues.getState().queues)[0]!.skipped).toEqual(['11']);

    // A newly drifting row never joins; a finished one reads "Done".
    act(() => useDataStore.setState({ data: build([13]) }));
    expect(position()).toBe('Done · 1 left');

    // Next on the last item ends the queue there.
    act(() => button('›')!.click());
    expect(position()).toBe('End · 1 skipped');
    expect(link('Revisit')).toBeDefined();

    await act(async () => link('Bungie drift')!.click());
    expect(location.pathname).toBe('/drift');
    // Focus returns to the bar the queue started from.
    expect(document.activeElement?.closest('[aria-label="Work through"]')).not.toBeNull();
    expect(check('Alpha').checked).toBe(true);
    expect(check('Beta')).toBeDefined();
    expect(check('Beta').checked).toBe(false);
    expect(useWorkQueues.getState().active).toBeNull();
  });

  it('an ordinary visit pauses the queue; Resume returns to its item; Back finds the queue', async () => {
    await act(async () => button('Work through all 3 shown')!.click());
    expect(position()).toBe('1 of 3');
    await act(async () => link('Next in queue')!.click());
    expect(position()).toBe('2 of 3');
    // The finder or a link: an ordinary visit, no Previous or Next.
    await act(async () => router.navigate('/t/13'));
    expect(host.querySelector('[aria-label^="Next in queue"]')).toBeNull();
    expect(host.textContent).toContain('Bungie drift · paused');
    await act(async () => link('Resume')!.click());
    expect(location.pathname).toBe('/t/12');
    expect(position()).toBe('2 of 3');
    // Back and Forward keep the queue (history state names it).
    await act(async () => router.navigate(-1));
    expect(location.pathname).toBe('/t/13');
    await act(async () => router.navigate(-1));
    expect(location.pathname).toBe('/t/12');
    expect(position()).toBe('2 of 3');
  });

  it('Rebuild queue in the menu, then Escape, keeps the page working', async () => {
    // Chrome's scrollIntoView returns a promise: an effect must never hand it back as a cleanup.
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = () => Promise.resolve() as unknown as void;
    onTestFinished(() => {
      Element.prototype.scrollIntoView = original;
    });
    act(() => check('Alpha').click());
    await act(async () => button('Work through 1 selected')!.click());
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-queue] button[aria-haspopup]')!.click(),
    );
    const rebuild = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (entry) => entry.textContent === 'Rebuild queue',
    )!;
    await act(async () => rebuild.click());
    for (let wait = 0; wait < 100 && !document.body.textContent?.includes('Rebuilt'); wait++)
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(document.body.textContent).toContain('Rebuilt: 1 items, 0 new, 0 gone.');
    await act(async () =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      ),
    );
    expect(position()).toBe('1 of 1');
  });

  it('End stops the paused queue', async () => {
    await act(async () => button('Work through all 3 shown')!.click());
    await act(async () => router.navigate('/t/12'));
    act(() => button('End')!.click());
    expect(host.querySelector('[data-queue]')).toBeNull();
  });

  it('Leave and Revisit change the queue only once their navigation lands', async () => {
    await act(async () => button('Work through all 3 shown')!.click());
    const id = useWorkQueues.getState().active;
    expect(id).not.toBeNull();

    // A refused Leave (the leave guard says no) keeps the queue working where it was.
    blocking = true;
    await act(async () => link('Bungie drift')!.click());
    expect(location.pathname).toBe('/t/11');
    expect(useWorkQueues.getState().active).toBe(id);
    expect(position()).toBe('1 of 3');

    // A modified click opens another tab: this tab's queue stays as it is.
    blocking = false;
    // (jsdom cannot open the tab itself.)
    const noTab = (event: Event) => event.preventDefault();
    host.addEventListener('click', noTab);
    onTestFinished(() => host.removeEventListener('click', noTab));
    await act(async () => {
      link('Bungie drift')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }),
      );
    });
    expect(location.pathname).toBe('/t/11');
    expect(useWorkQueues.getState().active).toBe(id);

    // Next to the end, then a refused Revisit leaves it ended; an accepted one reopens it.
    await act(async () => link('Next in queue')!.click());
    await act(async () => link('Next in queue')!.click());
    act(() => button('›')!.click());
    expect(position()).toBe('End · 3 skipped');
    blocking = true;
    await act(async () => link('Revisit')!.click());
    expect(useWorkQueues.getState().queues[id!]!.finished).toBe(true);
    blocking = false;
    await act(async () => link('Revisit')!.click());
    expect(location.pathname).toBe('/t/11');
    expect(useWorkQueues.getState().queues[id!]!.finished).toBe(false);
    expect(position()).toBe('1 of 3');

    // An accepted Leave ends it once the list is reached; Back to the entry does not restart it.
    await act(async () => link('Bungie drift')!.click());
    expect(location.pathname).toBe('/drift');
    expect(useWorkQueues.getState().active).toBeNull();
  });

  it('Revisit works again after a second Finish on the same item', async () => {
    act(() => check('Alpha').click());
    await act(async () => button('Work through 1 selected')!.click());
    const id = useWorkQueues.getState().active!;
    for (let cycle = 0; cycle < 2; cycle++) {
      act(() => button('›')!.click());
      expect(position()).toBe('End · 1 skipped');
      await act(async () => link('Revisit')!.click());
      expect(location.pathname).toBe('/t/11');
      expect(useWorkQueues.getState().queues[id]!.finished).toBe(false);
      expect(position()).toBe('1 of 1');
    }
  });
});
});

describe("store", () => {
const items: QueueItem[] = ['a', 'b', 'c'].map((key, at) => ({ key, hash: at + 1, name: key }));

const queue = (id = 'q1', createdAt = 1): WorkQueue => ({
  version: 1,
  id,
  source: 'drift',
  scope: 'selected',
  origin: { path: '/drift', restore: { query: 'x', selected: [1, 2, 3] } },
  items,
  skipped: [],
  current: 'a',
  finished: false,
  createdAt,
  destination: null,
});


beforeEach(() => resetWorkQueues());


describe('work-through store', () => {
  it('skips an open item passed by Next, never one passed backwards', () => {
    const store = useWorkQueues.getState();
    store.start(queue());
    store.visit('q1', 'b', true);
    expect(useWorkQueues.getState().queues.q1!.skipped).toEqual(['a']);
    store.visit('q1', 'a', true);
    expect(useWorkQueues.getState().queues.q1!.skipped).toEqual(['a']);
    store.visit('q1', 'c', false);
    expect(useWorkQueues.getState().queues.q1!.skipped).toEqual(['a']);
    expect(useWorkQueues.getState().queues.q1!.current).toBe('c');
  });

  it('survives a reload: the session copy reads back the same', () => {
    const store = useWorkQueues.getState();
    store.start(queue());
    store.visit('q1', 'b', true);
    store.finish('q1', 'c', true);
    const reread = readStoredQueues();
    expect(reread.active).toBe('q1');
    expect(reread.queues.q1).toMatchObject({ current: 'c', finished: true, skipped: ['a', 'c'] });
  });

  it('Leave ends the tab’s queue but keeps it for Back; a visit makes it active again', () => {
    const store = useWorkQueues.getState();
    store.start(queue());
    store.end('q1');
    expect(useWorkQueues.getState().active).toBeNull();
    expect(useWorkQueues.getState().queues.q1).toBeDefined();
    store.visit('q1', 'a', false);
    expect(useWorkQueues.getState().active).toBe('q1');
  });

  it('rebuild replaces membership, keeps skipped items it still lists, and leaves the end state', () => {
    const store = useWorkQueues.getState();
    store.start(queue());
    store.visit('q1', 'b', true);
    store.finish('q1', 'b', true);
    store.rebuild('q1', [items[1]!, { key: 'd', hash: 4, name: 'd' }]);
    const rebuilt = useWorkQueues.getState().queues.q1!;
    expect(rebuilt.items.map((item) => item.key)).toEqual(['b', 'd']);
    expect(rebuilt.skipped).toEqual(['b']);
    expect(rebuilt.finished).toBe(false);
    expect(rebuilt.current).toBe('b');
  });

  it('keeps the five newest queues', () => {
    for (let at = 1; at <= 7; at++) useWorkQueues.getState().start(queue(`q${at}`, at));
    expect(Object.keys(useWorkQueues.getState().queues).sort()).toEqual([
      'q3',
      'q4',
      'q5',
      'q6',
      'q7',
    ]);
  });

  it('a step writes only the small record, never the frozen items; old queues drop theirs', () => {
    for (let at = 1; at <= 6; at++) useWorkQueues.getState().start(queue(`q${at}`, at));
    expect(sessionStorage.getItem('clarity-work-through:v1:items:q1')).toBeNull();
    expect(sessionStorage.getItem('clarity-work-through:v1:items:q6')).not.toBeNull();
    const frozen = sessionStorage.getItem('clarity-work-through:v1:items:q6')!;
    // A sentinel in the items key survives a step: the step never rewrites it.
    sessionStorage.setItem('clarity-work-through:v1:items:q6', JSON.stringify(['sentinel']));
    useWorkQueues.getState().visit('q6', 'b', true);
    expect(sessionStorage.getItem('clarity-work-through:v1:items:q6')).toBe('["sentinel"]');
    expect(sessionStorage.getItem('clarity-work-through:v1')).not.toContain('"items"');
    sessionStorage.setItem('clarity-work-through:v1:items:q6', frozen);
    expect(readStoredQueues().queues.q6!.current).toBe('b');
    expect(readStoredQueues().queues.q6!.items).toEqual(items);
  });

  it('ignores unreadable session data', () => {
    sessionStorage.setItem('clarity-work-through:v1', '{not json');
    expect(readStoredQueues()).toEqual({ active: null, queues: {} });
  });

  it.each(['{}', 'null', '[null]', '{bad json'])(
    'keeps valid queues when another batch queue has corrupt items: %s',
    (corrupt) => {
      vi.stubEnv('VITE_SCHEDULED_ENABLED', '1');
      try {
        useWorkQueues.getState().start(queue('valid'));
        useWorkQueues.getState().start({
          ...queue('broken'),
          source: 'translations',
          destination: {
            kind: 'batch',
            batchId: '01JF00000000000000000000AA',
            batchName: 'December patch',
          },
        });
        sessionStorage.setItem('clarity-work-through:v1:items:broken', corrupt);
        const restored = readStoredQueues();
        expect(Object.keys(restored.queues)).toEqual(['valid']);
        expect(restored.queues.valid).toEqual(queue('valid'));
        expect(restored.active).toBeNull();
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
});


it('restores only valid batch destinations while scheduled changes are enabled', () => {
  vi.stubEnv('VITE_SCHEDULED_ENABLED', '1');
  try {
    const batchId = '01JF00000000000000000000AA';
    const item = {
      key: 'batch:1:de',
      hash: 1,
      name: 'One',
      detail: { batchId, path: '/t/1?lang=de' },
    };
    const batchQueue = {
      ...queue(),
      source: 'translations' as const,
      items: [item],
      current: item.key,
      destination: { kind: 'batch' as const, batchId, batchName: 'December patch' },
    };
    useWorkQueues.getState().start(batchQueue);
    expect(readStoredQueues().queues.q1?.destination).toEqual(batchQueue.destination);
    vi.stubEnv('VITE_SCHEDULED_ENABLED', '0');
    expect(readStoredQueues().queues.q1).toBeUndefined();
    vi.stubEnv('VITE_SCHEDULED_ENABLED', '1');
    useWorkQueues
      .getState()
      .start({ ...batchQueue, destination: { ...batchQueue.destination, batchId: 'bad' } });
    expect(readStoredQueues().queues.q1).toBeUndefined();
    useWorkQueues
      .getState()
      .start({ ...batchQueue, items: [{ ...item, detail: { batchId: 'wrong' } }] });
    expect(readStoredQueues().queues.q1).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});
});

describe("translations", () => {
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });


const stamp = { updatedBy: 'x' };

function tooltip(hash: number, source?: string): Tooltip {
  return {
    hash,
    associated: [],
    text: {
      en: { text: `English ${hash}`, updatedAt: '2026-02-01T00:00:00.000Z', ...stamp },
      ...(source
        ? { de: { text: 'Zwei', updatedAt: source, sourceUpdatedAt: source, ...stamp } }
        : {}),
    },
  };
}

const categories = [
  { id: 'perks', label: 'Perks', group: 'Weapons', order: 1 },
  { id: 'mods', label: 'Mods', group: 'Armor', order: 2 },
];

const names: Record<number, [string, string]> = {
  1: ['Zeta Perk', 'perks'],
  2: ['Old Perk', 'perks'],
  3: ['Current Perk', 'perks'],
  4: ['Alpha Mod', 'mods'],
  5: ['Older Mod', 'mods'],
  6: ['Beta Perk', 'perks'],
};

function build(tooltips: Tooltip[]): EditorData {
  return {
    categories,
    items: Object.fromEntries(
      Object.entries(names).map(([hash, [name, categoryId]]) => [
        hash,
        { hash: Number(hash), name, icon: '', categoryId, inGameDescription: '' },
      ]),
    ),
    aliases: {},
    bundle: {
      sourceCommit: 'abc',
      generatedAt: '2026-02-01T00:00:00Z',
      tooltips: Object.fromEntries(tooltips.map((entry) => [entry.hash, entry])),
      permissions: { users: {} },
      pushed: {},
    },
  };
}

const current = '2026-02-01T00:00:00.000Z';

const initial = () => [
  tooltip(1),
  tooltip(2, '2026-01-20T00:00:00.000Z'),
  tooltip(3, current),
  tooltip(4),
  tooltip(5, '2026-01-01T00:00:00.000Z'),
  tooltip(6),
];

const editor = { login: 'person', role: 'editor' } as unknown as User;


let host: HTMLDivElement;

let root: Root;

let location: ReturnType<typeof useLocation>;


function Probe() {
  location = useLocation();
  return null;
}

/** The editor route, reduced to the queue control fed the way TooltipPage feeds it. */
function Editor() {
  const { state } = useLocation();
  const work = useWorkThrough(state);
  return work ? <WorkThroughControl work={work} /> : <p>Ordinary visit</p>;
}

async function mount(path: string, tooltips = initial()) {
  useDataStore.setState({ status: 'ready', data: build(tooltips) });
  useAuthStore.setState({ user: editor, loading: false });
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Probe />
        <Routes>
          <Route path="/translations" element={<TranslationsPage />} />
          <Route path="/t/:hash" element={<Editor />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
}

const rows = () => [...host.querySelectorAll<HTMLAnchorElement>('li[data-index] a')];

const position = () => host.querySelector('[data-queue] [role=status]')?.textContent;

const link = (label: string) =>
  host.querySelector<HTMLAnchorElement>(`[data-queue] a[aria-label^="${label}"]`);

const click = (element: Element) => act(async () => (element as HTMLElement).click());

const save = (hash: number) =>
  act(async () =>
    useDataStore.setState({
      data: build(initial().map((entry) => (entry.hash === hash ? tooltip(hash, current) : entry))),
    }),
  );


beforeEach(() => {
  resetWorkQueues();
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => setTimeout(run, 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useAuthStore.setState({ user: null, loading: false });
  vi.unstubAllGlobals();
});


describe('Translations queue on the shared model', () => {
  // More than one language: the way back names the language (the left side's category level).
  it.each([
    ['/translations', '/translations?lang=de'],
    ['/translations?cat=perks', '/translations?lang=de&cat=perks'],
    ['/translations?q=perk&state=missing', '/translations?lang=de&q=perk&state=missing'],
  ])(
    'steps through exactly the rows of the Translations tab, in its order: %s',
    async (path, back) => {
      await mount(path);
      const listed = rows().map((row) => row.getAttribute('href'));
      expect(listed.length).toBeGreaterThan(1);
      await click(rows()[0]!);
      const visited = [`${location.pathname}${location.search}`];
      expect(link('Previous in queue')).toBeNull();
      for (let next = link('Next in queue'); next; next = link('Next in queue')) {
        expect(position()).toBe(`${visited.length} of ${listed.length}`);
        await click(next);
        visited.push(`${location.pathname}${location.search}`);
      }
      expect(visited).toEqual(listed);
      expect(position()).toBe(`${listed.length} of ${listed.length}`);
      // And back again: Previous retraces it.
      for (let back = link('Previous in queue'); back; back = link('Previous in queue'))
        await click(back);
      expect(`${location.pathname}${location.search}`).toBe(listed[0]);
      // The way back restores the same view.
      await click(host.querySelector('[data-queue] a[href^="/translations"]')!);
      expect(`${location.pathname}${location.search}`).toBe(back);
      expect(rows().map((row) => row.getAttribute('href'))).toEqual(listed);
    },
  );

  it('exists only in queue mode', async () => {
    await mount('/t/2?lang=de');
    expect(host.textContent).toBe('Ordinary visit');
  });

  it('drops a saved tooltip from the list at once and goes on to what followed it', async () => {
    // Queue: outdated 5 (oldest), 2; then missing 6, 1 (Perks by name), 4 (Mods).
    await mount('/translations');
    expect(rows().map((row) => row.getAttribute('href')!.slice(3, 4))).toEqual([
      '5',
      '2',
      '6',
      '1',
      '4',
    ]);
    await click(rows()[1]!);
    expect(position()).toBe('2 of 5');
    await save(2);
    expect(position()).toBe('Done · 4 left');
    expect(link('Next in queue')?.getAttribute('href')).toBe('/t/6?lang=de');
    expect(link('Previous in queue')?.getAttribute('href')).toBe('/t/5?lang=de');
    await click(link('Next in queue')!);
    expect(position()).toBe('2 of 4');
    // Saving the last entry leaves nothing after it; saving everything ends the queue.
    await click(link('Next in queue')!);
    await click(link('Next in queue')!);
    expect(position()).toBe('4 of 4');
    expect(link('Next in queue')).toBeNull();
    await act(async () =>
      useDataStore.setState({
        data: build(initial().map((entry) => tooltip(entry.hash, current))),
      }),
    );
    expect(position()).toBe('Queue done');
    expect(host.querySelector('[data-queue] [role=link]')).toBeNull();
    expect(host.querySelector('[data-queue] a')?.getAttribute('href')).toBe(
      '/translations?lang=de',
    );
  });

  it('a reload keeps the queue: a saved entry still reads Done and Next goes on', async () => {
    await mount('/translations');
    await click(rows()[0]!);
    await save(5);
    expect(position()).toBe('Done · 4 left');
    // A reload forgets where the tooltip was: Next starts at the top of what is left.
    await act(async () => root.unmount());
    root = createRoot(host);
    useDataStore.setState({
      data: build(initial().map((entry) => (entry.hash === 5 ? tooltip(5, current) : entry))),
    });
    await act(async () =>
      root.render(
        <MemoryRouter
          initialEntries={[{ pathname: '/t/5', search: '?lang=de', state: location.state }]}
        >
          <Probe />
          <Routes>
            <Route path="/t/:hash" element={<Editor />} />
          </Routes>
        </MemoryRouter>,
      ),
    );
    // Membership is frozen: the reloaded queue still knows where the saved entry was.
    expect(position()).toBe('Done · 4 left');
    expect(link('Previous in queue')).toBeNull();
    expect(link('Next in queue')?.getAttribute('href')).toBe('/t/2?lang=de');
  });

  it('membership is frozen: an entry that needs work later does not join', async () => {
    await mount('/translations');
    await click(rows()[0]!);
    expect(position()).toBe('1 of 5');
    // Tooltip 3 falls behind English elsewhere: the tab lists it, the open queue does not.
    await act(async () =>
      useDataStore.setState({
        data: build(
          initial().map((entry) =>
            entry.hash === 3 ? tooltip(3, '2026-01-10T00:00:00.000Z') : entry,
          ),
        ),
      }),
    );
    expect(position()).toBe('1 of 5');
    expect(Object.values(useWorkQueues.getState().queues)[0]!.items).toHaveLength(5);
  });

  it('a modified click (new tab) starts no queue', async () => {
    await mount('/translations');
    // jsdom cannot open a new tab: stop the browser's own follow-up once the app has seen the click.
    const stop = (event: Event) => event.preventDefault();
    document.addEventListener('click', stop);
    await act(async () => {
      rows()[1]!.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }),
      );
    });
    document.removeEventListener('click', stop);
    expect(useWorkQueues.getState().active).toBeNull();
  });

  it('steps with Alt+PageDown and Alt+PageUp, and leaves other keys alone', async () => {
    await mount('/translations');
    await click(rows()[0]!);
    const press = (init: KeyboardEventInit) =>
      act(async () => {
        const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
        window.dispatchEvent(event);
        return event;
      });
    await press({ key: 'PageDown', altKey: true });
    expect(location.pathname).toBe('/t/2');
    await press({ key: 'PageDown' });
    await press({ key: 'PageDown', altKey: true, shiftKey: true });
    await press({ key: 'PageDown', altKey: true, repeat: true });
    expect(location.pathname).toBe('/t/2');
    await press({ key: 'PageUp', altKey: true });
    expect(location.pathname).toBe('/t/5');
    await press({ key: 'PageUp', altKey: true });
    expect(location.pathname).toBe('/t/5');
  });
});


describe('Translations queue on a phone', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width: 700px'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });

  it('is one stepper: Previous, the position opening the menu, Next; Alt+PageDown and Alt+PageUp step', async () => {
    await mount('/translations');
    const total = rows().length;
    await click(rows()[0]!);
    // Only the visible segments are in the joined group (its first and last are the arrows).
    const segments = [...host.querySelectorAll('[data-queue] > *')];
    expect(segments.map((segment) => segment.getAttribute('aria-label'))).toEqual([
      'Previous in queue',
      `Translations queue: 1 of ${total}`,
      expect.stringMatching(/^Next in queue: /),
    ]);
    expect(segments[1]!.textContent).toBe(`1 of ${total}`);
    expect(segments[1]!.getAttribute('aria-haspopup')).not.toBeNull();
    // The status line stays for screen readers only.
    expect(host.querySelector('[data-queue] [role="status"]')).toBeNull();
    expect(host.querySelector('[role="status"].sr-only')!.textContent).toBe(`1 of ${total}`);
    const press = (init: KeyboardEventInit) =>
      act(async () => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
        );
      });
    const status = () => host.querySelector('[role="status"].sr-only')?.textContent;
    await press({ key: 'PageDown', altKey: true });
    expect(location.pathname).toBe('/t/2');
    expect(status()).toBe(`2 of ${total}`);
    await press({ key: 'PageUp', altKey: true });
    expect(status()).toBe(`1 of ${total}`);
    // Leave is in the menu the position opens.
    await click(host.querySelector<HTMLButtonElement>('[data-queue] button[aria-haspopup]')!);
    const leave = [...document.querySelectorAll<HTMLAnchorElement>('a')].find(
      (entry) => entry.textContent === 'Leave queue',
    )!;
    await click(leave);
    expect(location.pathname).toBe('/translations');
  });
});
});
