// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { HistoryPanel } from './HistoryPanel';
import { HistoryEntry } from './HistoryEntry';
import { legacyRevisionCache } from '../../services/legacyHistory';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';

const getHistory = vi.fn();
const getVersion = vi.fn();
vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  apiUrl: 'https://api.test',
}));
vi.mock('../../services/history', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/history')>()),
  getHistory: (...args: unknown[]) => getHistory(...args),
  getVersion: (...args: unknown[]) => getVersion(...args),
}));

const id = (n: number) => n.toString(16).padStart(40, '0');
const commit = (n: number) => ({
  commit: id(n),
  author: 'Ann',
  date: '2026-10-27T00:00:00Z',
  message: `Edit ${n}`,
});
const stamp = { updatedAt: '2026-10-27T10:00:00Z', updatedBy: 'ann' };
const revision = (en: string, fr?: string): Tooltip => ({
  hash: 10,
  associated: [],
  text: {
    en: { text: en, ...stamp },
    ...(fr === undefined ? {} : { fr: { text: fr, ...stamp } }),
  },
});
const versions: Record<string, Tooltip> = {
  [id(1)]: revision('one'),
  [id(2)]: revision('one two', 'un'),
  [id(3)]: revision('one two three', 'un deux'),
};
const base = revision('current text', 'courant');
let host: HTMLDivElement;
let root: Root;
const originals = {
  data: useDataStore.getState(),
  auth: useAuthStore.getState(),
  drafts: useDraftStore.getState(),
};
const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const entries = () => [...host.querySelectorAll<HTMLButtonElement>('ol li > button')];
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  getHistory.mockReset();
  getVersion.mockReset();
  getHistory.mockResolvedValue({ page: 1, commits: [commit(3), commit(2), commit(1)] });
  getVersion.mockImplementation((_hash: number, sha: string) =>
    Promise.resolve({ commit: sha, tooltip: versions[sha] }),
  );
  useDataStore.setState({
    data: {
      bundle: { tooltips: { 10: base } },
      items: {},
      aliases: {},
      categories: [],
    } as unknown as EditorData,
  });
  useDraftStore.setState({ drafts: {}, hydrated: true });
  useAuthStore.setState({ user: { id: 1, login: 'ann', role: 'editor' } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<HistoryPanel hash={10} />));
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click());
  await wait(410);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useDataStore.setState(originals.data);
  useAuthStore.setState(originals.auth);
  useDraftStore.setState(originals.drafts);
});

it('opens on hover with that revision diffed against its predecessor, per language', async () => {
  expect(dialog()).toBeNull();
  await act(async () => {
    entries()[0].parentElement!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    entries()[0].parentElement!.dispatchEvent(new MouseEvent('mouseenter'));
  });
  await wait(260);
  expect(dialog()).not.toBeNull();
  // Revision 3 against revision 2: only " three" is new in English, " deux" in French.
  // The highlight starts on ink; the space stays with the unchanged text.
  expect(dialog()!.querySelector('[data-rendered-body] ins')!.textContent).toBe('three');
  expect(dialog()!.textContent).not.toContain('French');
  expect(dialog()!.querySelectorAll('[data-rendered-body] ins')).toHaveLength(1);
  expect(dialog()!.querySelector('pre')).toBeNull();
  // The popover floats: it is not inside the list's flow.
  expect(dialog()!.style.left).not.toBe('');
  expect(dialog()!.style.top).not.toBe('');
});

it('waits for click after pointer focus instead of opening twice', async () => {
  await act(async () => {
    entries()[1].dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    entries()[1].focus();
  });
  expect(dialog()).toBeNull();
  await act(async () => entries()[1].click());
  expect(dialog()).not.toBeNull();
  expect(entries()[1].getAttribute('aria-expanded')).toBe('true');
});

it('opens an in-memory revision with its comparison in the first commit', () => {
  const cache = legacyRevisionCache({
    hash: 10,
    sourceHash: 10,
    verified: true,
    revisions: [{ ...commit(1), text: { en: 'Old' } }, { ...commit(2), text: { en: 'New' } }],
  });
  const load = vi.spyOn(cache, 'load');
  const commits = cache.peekPage(1)!;
  act(() => {
    root.render(
      <ol>
        <HistoryEntry
          entry={commits[0]}
          index={0}
          commits={commits}
          page={1}
          hasMore={false}
          cache={cache}
          translator={false}
          canRestore={false}
          onRestore={() => undefined}
          legacy
        />
      </ol>,
    );
  });
  act(() => entries()[0].click());
  expect(dialog()?.querySelector('[data-rendered-body] ins')?.textContent).toBe('New');
  expect(load).not.toHaveBeenCalled();
});

it('keeps History open for a press inside an owned portaled dialog', async () => {
  await act(async () => entries()[0].click());
  const history = dialog()!;
  const trigger = document.createElement('button');
  trigger.setAttribute('aria-controls', 'history-markup-test');
  history.append(trigger);
  const popup = document.createElement('section');
  popup.id = 'history-markup-test';
  popup.setAttribute('role', 'dialog');
  const copy = document.createElement('button');
  popup.append(copy);
  document.body.append(popup);
  try {
    await act(async () => copy.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    expect(history.isConnected).toBe(true);
    popup.id = 'unrelated-markup-test';
    await act(async () => copy.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    expect(history.isConnected).toBe(false);
  } finally {
    popup.remove();
    trigger.remove();
  }
});

it('is keyboard reachable: focus opens it and Esc closes it and keeps focus on the entry', async () => {
  await act(async () => entries()[1].focus());
  await wait(0);
  expect(dialog()).not.toBeNull();
  expect(entries()[1].getAttribute('aria-expanded')).toBe('true');
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(entries()[1]);
});

it('positions from ResizeObserver sizes without synchronously measuring the new diff', async () => {
  const observers: ResizeObserverCallback[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(callback);
      }
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => {
    throw new Error('Synchronous popover height read');
  });
  const row = entries()[0].parentElement!;
  const bounds = vi
    .spyOn(row, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(100, 600, 200, 50));
  try {
    await act(async () => entries()[0].click());
    expect(bounds).toHaveBeenCalled();
    await act(async () =>
      observers[0](
        [
          {
            target: dialog()!.firstElementChild!.firstElementChild,
            borderBoxSize: [{ blockSize: 298.4 }],
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      ),
    );
    expect(dialog()!.style.top).toBe(`${window.innerHeight - 300 - 8}px`);
    expect(dialog()!.style.left).toBe('322px');
    bounds.mockReturnValue(new DOMRect(100, 200, 200, 50));
    await act(async () =>
      observers[0](
        [
          {
            target: row.parentElement,
            borderBoxSize: [{ blockSize: 1000 }],
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      ),
    );
    expect(dialog()!.style.top).toBe('200px');
    expect(height).not.toHaveBeenCalled();
  } finally {
    height.mockRestore();
    bounds.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('click pins it past mouse leave; a press outside closes it', async () => {
  await act(async () => entries()[0].click());
  expect(dialog()).not.toBeNull();
  await act(async () => {
    entries()[0].parentElement!.dispatchEvent(new MouseEvent('mouseleave'));
  });
  await wait(260);
  expect(dialog()).not.toBeNull();
  await act(async () => {
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  });
  expect(dialog()).toBeNull();
});

it('cancels pending hover on a closed row when another revision is pinned', async () => {
  await act(async () => {
    entries()[0].parentElement!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  });
  await act(async () => entries()[1].click());
  await wait(260);
  expect(entries()[0].getAttribute('aria-expanded')).toBe('false');
  expect(entries()[1].getAttribute('aria-expanded')).toBe('true');
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
});

it('the first revision is shown as all new, and the cache means one request per commit', async () => {
  await act(async () => entries()[2].click());
  await wait(0);
  expect(dialog()!.textContent).toContain('First revision');
  await act(async () => entries()[2].click());
  expect(dialog()).toBeNull();
  await act(async () => entries()[2].click());
  await act(async () => entries()[1].click());
  await wait(0);
  // Revisions 1 and 2 were each fetched once however often they were opened.
  expect(getVersion.mock.calls.filter(([, sha]) => sha === id(1))).toHaveLength(1);
  expect(getVersion.mock.calls.filter(([, sha]) => sha === id(2))).toHaveLength(1);
});

it('compares with the current draft from inside the popover', async () => {
  await act(async () => entries()[0].click());
  await wait(0);
  const compare = [...dialog()!.querySelectorAll('button')].find(
    (b) => b.textContent === 'Up to your draft',
  )!;
  await act(async () => compare.click());
  expect(compare.getAttribute('aria-pressed')).toBe('true');
  expect(dialog()!.textContent).not.toContain('courant');
});

it('restores inside the popover after confirming, and never offers it on a read-only page', async () => {
  await act(async () => entries()[1].click());
  await wait(0);
  const button = (label: string) =>
    [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === label);
  await act(async () => button('Restore this revision')!.click());
  expect(useDraftStore.getState().drafts[10]).toBeUndefined();
  await act(async () => button('Load as draft')!.click());
  expect(useDraftStore.getState().drafts[10]?.next.text.en?.text).toBe('one two');
  expect(dialog()).toBeNull();
  expect(host.textContent).toContain('loaded as a local draft');
  expect(document.activeElement).toBe(entries()[1]);
  await act(async () => root.render(<HistoryPanel hash={10} readOnly />));
  await act(async () => entries()[1].click());
  await wait(0);
  expect(button('Restore this revision')).toBeUndefined();
});

it('keeps the translator rule: a note, and only assigned languages are restored', async () => {
  await act(async () => {
    useAuthStore.setState({
      user: { id: 2, login: 'tess', role: 'translator', languages: ['fr'] },
    });
    root.render(<HistoryPanel hash={10} language="fr" />);
  });
  await wait(410);
  await act(async () => entries()[1].click());
  await wait(0);
  expect(dialog()!.textContent).toContain('only the shown, assigned translation language');
  const button = (label: string) =>
    [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === label)!;
  await act(async () => button('Restore this revision').click());
  await act(async () => button('Load as draft').click());
  const next = useDraftStore.getState().drafts[10]?.next;
  expect(next?.text.fr?.text).toBe('un');
  expect(next?.text.en?.text).toBe('current text');
});

it('Esc from inside the popover closes it for good, not reopened by the returning focus', async () => {
  await act(async () => entries()[0].focus());
  await wait(0);
  const inside = dialog()!.querySelector<HTMLButtonElement>('button')!;
  await act(async () => inside.focus());
  await act(async () => {
    inside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await wait(0);
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(entries()[0]);
});

it('shows one popover at a time and keeps links out of the trigger button', async () => {
  await act(async () => entries()[0].click());
  await act(async () => entries()[1].click());
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(host.querySelector('ol button a')).toBeNull();
  await wait(0);
  const compare = [...dialog()!.querySelectorAll('button')].find(
    (b) => b.textContent === 'Up to your draft',
  )!;
  expect(compare.getAttribute('aria-pressed')).toBe('false');
});

it('shows restored and deleted revisions without retrying immutable file absence', async () => {
  getVersion.mockImplementation((_hash: number, sha: string) =>
    sha === id(2)
      ? Promise.reject(new Error('API HTTP 404: {"error":"Tooltip did not exist at that commit"}'))
      : Promise.resolve({ commit: sha, tooltip: versions[sha] }),
  );
  getVersion.mockClear();
  await act(async () =>
    useAuthStore.setState({ user: { id: 10, login: 'delete-test', role: 'editor' } }),
  );
  await wait(410);
  await act(async () => entries()[0].click());
  await wait(0);
  expect(dialog()!.textContent).toContain('Restored in this revision.');
  expect(dialog()!.textContent).not.toContain('Retry');
  await act(async () => entries()[1].click());
  await wait(0);
  // A deleted revision: one label ("Removed in" this revision) and the old text, unmarked.
  expect(dialog()!.textContent).toContain('Removed in');
  expect(dialog()!.textContent).not.toContain('Restore this revision');
  expect(dialog()!.querySelector('[data-rendered-body]')!.textContent).toContain('one');
  expect(dialog()!.querySelector('[data-rendered-body] del')).toBeNull();
  await act(async () => entries()[0].click());
  await wait(0);
  expect(getVersion.mock.calls.filter(([, sha]) => sha === id(2))).toHaveLength(1);
});

it('keeps the desktop fallback placement left of the reserved scrollbar gutter', async () => {
  // A classic 15px scrollbar: innerWidth counts the gutter, the root's own box does not.
  Object.defineProperty(document.documentElement, 'offsetWidth', {
    value: window.innerWidth - 15,
    configurable: true,
  });
  const row = entries()[0].parentElement!;
  // An entry near the right edge: no room beside it, so the popover goes below, right-aligned.
  const bounds = vi
    .spyOn(row, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(window.innerWidth - 424, 200, 400, 50));
  try {
    await act(async () => entries()[0].click());
    const right = parseFloat(dialog()!.style.left) + parseFloat(dialog()!.style.width);
    expect(dialog()!.style.top).toBe('272px');
    expect(right).toBe(window.innerWidth - 15 - 8);
  } finally {
    bounds.mockRestore();
    delete (document.documentElement as { offsetWidth?: number }).offsetWidth;
  }
});

it('never covers its entry when neither side fits: the larger side, height capped', async () => {
  const observers: ResizeObserverCallback[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(callback);
      }
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  const row = entries()[0].parentElement!;
  // No room beside (near the right edge); a 600px diff fits neither below nor above.
  const bounds = vi
    .spyOn(row, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(window.innerWidth - 424, 300, 400, 50));
  const size = () =>
    act(async () =>
      observers[0](
        [
          {
            target: dialog()!.firstElementChild!.firstElementChild,
            borderBoxSize: [{ blockSize: 598 }],
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      ),
    );
  try {
    await act(async () => entries()[0].click());
    await size();
    // Below has more room (768 - 8 - 372 = 388 against 300 - 4 - 8 = 288).
    expect([dialog()!.style.top, dialog()!.style.maxHeight]).toEqual(['372px', '388px']);
    // Lower down, above has more room: held 4px over the entry, capped to the top edge.
    bounds.mockReturnValue(new DOMRect(window.innerWidth - 424, 450, 400, 50));
    window.dispatchEvent(new Event('resize'));
    await size();
    expect([dialog()!.style.top, dialog()!.style.maxHeight]).toEqual(['8px', '438px']);
  } finally {
    bounds.mockRestore();
    vi.unstubAllGlobals();
  }
});

describe('phone placement', () => {
  let phone = true;
  const viewport = Object.assign(new EventTarget(), { offsetTop: 0, height: 772, width: 390 });
  beforeEach(() => {
    phone = true;
    viewport.height = 772;
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('700px') ? phone : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('innerHeight', 772);
    vi.stubGlobal('innerWidth', 390);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('follows the visual viewport (an iOS keyboard) while open', async () => {
    await act(async () => entries()[1].focus());
    await wait(0);
    const before = dialog()!.style.maxHeight;
    viewport.height = 300;
    await act(async () => void viewport.dispatchEvent(new Event('resize')));
    expect(dialog()!.style.maxHeight).not.toBe(before);
    expect(parseFloat(dialog()!.style.maxHeight)).toBeLessThanOrEqual(300);
  });

  it('drops the phone bottom anchor when the layout turns desktop', async () => {
    await act(async () => entries()[1].focus());
    await wait(0);
    dialog()!.style.bottom = '172px';
    phone = false;
    await act(async () => void window.dispatchEvent(new Event('resize')));
    expect(dialog()!.style.bottom).toBe('auto');
  });
});

it('filters against original parents and resets popovers when the language or role changes', async () => {
  getHistory.mockResolvedValue({
    commits: [commit(5), commit(4), commit(3), commit(2), commit(1)],
  });
  const scoped = {
    [id(1)]: revision('one'),
    [id(2)]: revision('one', 'un'), // hidden French-only revision
    [id(3)]: revision('two', 'un'),
    [id(4)]: revision('two', 'deux'), // hidden French-only revision
    [id(5)]: { ...revision('two', 'deux'), associated: [20] },
  };
  getVersion.mockImplementation((_hash: number, sha: string) =>
    Promise.resolve({ tooltip: scoped[sha] }),
  );
  await act(async () => {
    useAuthStore.setState({ user: { id: 4, login: 'new', role: 'maintainer' } });
  });
  await wait(410);
  expect(entries().map((button) => button.textContent)).toEqual([
    expect.stringContaining('Edit 5'),
    expect.stringContaining('Edit 3'),
    expect.stringContaining('Edit 1'),
  ]);
  expect(host.textContent).toContain('2 changes hidden in this view');
  await act(async () => entries()[1].click());
  await wait(0);
  expect(dialog()!.textContent).not.toContain('French');
  await act(async () => root.render(<HistoryPanel hash={10} language="fr" />));
  await wait(410);
  expect(dialog()).toBeNull();
  expect(entries()).toHaveLength(5);
  expect(host.querySelector('[aria-label="Published before migration"]')).toBeNull();
  await act(async () => entries()[1].click());
  await wait(0);
  expect(dialog()!.textContent).toContain('French');
  await act(async () => useAuthStore.setState({ user: null }));
  expect(dialog()).toBeNull();
  expect(entries()).toHaveLength(0);
});

it('keeps a portaled popover open for its own pointer events and closes on outside presses', async () => {
  await act(async () => entries()[0].click());
  await wait(0);
  expect(dialog()!.parentElement).toBe(document.body);
  await act(async () => dialog()!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
  expect(dialog()).not.toBeNull();
  await act(async () =>
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })),
  );
  expect(dialog()).toBeNull();
});

it('bridges Tab into a portaled revision and Shift+Tab back to its trigger', async () => {
  await act(async () => entries()[0].focus());
  await wait(0);
  const compare = dialog()!.querySelector<HTMLButtonElement>('button')!;
  await act(async () =>
    entries()[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
    ),
  );
  expect(document.activeElement).toBe(compare);
  await act(async () =>
    compare.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }),
    ),
  );
  expect(document.activeElement).toBe(entries()[0]);
  expect(dialog()).not.toBeNull();
  await act(async () => entries()[1].focus());
  await act(async () =>
    entries()[1].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }),
    ),
  );
  // Focus enters the previous revision's last control on the frame after it renders; wait for
  // that hand-off itself rather than a fixed delay (a slow runner can be later than 30 ms).
  await act(async () =>
    vi.waitFor(() => expect(document.activeElement?.textContent).toBe('Restore this revision')),
  );
  expect(entries()[0].getAttribute('aria-expanded')).toBe('true');
});

/**
 * Shows a tooltip whose revisions are not cached yet (revisions are cached per tooltip) and holds
 * their loads until the returned release, so a revision has no controls when focus reaches it.
 * Each caller passes its own hash: the cache outlives a test.
 */
async function holdRevisionLoads(hash: number) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  getVersion.mockImplementation(async (_hash: number, sha: string) => {
    await gate;
    return { commit: sha, tooltip: { ...versions[sha], hash } };
  });
  // Trailers classify the list without loading any revision.
  getHistory.mockResolvedValue({
    page: 1,
    commits: [3, 2, 1].map((n) => ({
      ...commit(n),
      message: `Edit ${n}

Clarity-Changed: ${hash}=en`,
    })),
  });
  useDataStore.setState({
    data: {
      bundle: { tooltips: { 10: base, [hash]: { ...base, hash } } },
      items: {},
      aliases: {},
      categories: [],
    } as unknown as EditorData,
  });
  await act(async () => root.render(<HistoryPanel hash={hash} />));
  await wait(410);
  return release;
}

it('Shift+Tab into a revision that is still loading enters its last control once it loads', async () => {
  const release = await holdRevisionLoads(12);
  await act(async () => entries()[1].focus());
  await act(async () =>
    entries()[1].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }),
    ),
  );
  await wait(50);
  expect(dialog()!.textContent).not.toContain('Restore this revision');
  expect(document.activeElement).toBe(entries()[0]);
  await act(async () => release());
  await act(async () =>
    vi.waitFor(() => expect(document.activeElement?.textContent).toBe('Restore this revision')),
  );
  expect(entries()[0].getAttribute('aria-expanded')).toBe('true');
});

it('drops a pending Shift+Tab hand-off when focus moves on before the revision loads', async () => {
  const release = await holdRevisionLoads(13);
  await act(async () => entries()[1].focus());
  await act(async () =>
    entries()[1].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }),
    ),
  );
  expect(document.activeElement).toBe(entries()[0]);
  await act(async () => entries()[2].focus());
  await act(async () => release());
  await wait(50);
  expect(document.activeElement).toBe(entries()[2]);
  // A later keyboard open of the first revision does not jump into it either.
  await act(async () => entries()[0].focus());
  await wait(50);
  expect(document.activeElement).toBe(entries()[0]);
});

it('focuses the restore confirmation and returns Cancel to Restore, keeping Escape usable', async () => {
  await act(async () => entries()[0].click());
  await wait(0);
  const button = (label: string) =>
    [...dialog()!.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === label,
    )!;
  await act(async () => button('Restore this revision').click());
  await act(async () =>
    vi.waitFor(() => expect(document.activeElement).toBe(button('Load as draft'))),
  );
  await act(async () => button('Cancel').click());
  expect(document.activeElement).toBe(button('Restore this revision'));
  expect(useDraftStore.getState().drafts[10]).toBeUndefined();
  await act(async () =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  );
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(entries()[0]);
});

it('Esc on an open term inside the revision closes the term first, then the revision', async () => {
  // Another tooltip: revisions are cached per tooltip, and this one's are not loaded yet.
  const term = 'title Detail (\nA definition\n)\nSee <title Details [Detail] /> now';
  const terms: Record<string, Tooltip> = {
    [id(3)]: { ...revision(`${term} three`), hash: 11 },
    [id(2)]: { ...revision(term), hash: 11 },
    [id(1)]: { ...revision('one'), hash: 11 },
  };
  getVersion.mockImplementation((hash: number, sha: string) =>
    Promise.resolve({ commit: sha, tooltip: (hash === 11 ? terms : versions)[sha] }),
  );
  useDataStore.setState({
    data: {
      bundle: { tooltips: { 10: base, 11: { ...base, hash: 11 } } },
      items: {},
      aliases: {},
      categories: [],
    } as unknown as EditorData,
  });
  await act(async () => root.render(<HistoryPanel hash={11} />));
  await wait(410);
  await act(async () => entries()[0].click());
  const anchor = await vi.waitFor(() => {
    const found = dialog()?.querySelector<HTMLElement>('[aria-describedby]');
    if (!found) throw Error('No term in the rendered revision yet');
    return found;
  });
  await act(async () => anchor.focus());
  const box = document.getElementById(anchor.getAttribute('aria-describedby')!)!;
  expect(box.hasAttribute('data-open')).toBe(true);
  const escape = () =>
    act(async () => {
      anchor.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
  await escape();
  // The term closed; the revision (its host) stays open.
  expect(box.hasAttribute('data-open')).toBe(false);
  expect(dialog()).not.toBeNull();
  await escape();
  expect(dialog()).toBeNull();
});

it('shows carried languages for this tooltip from a trailer after Clarity-Changed', async () => {
  const release = await holdRevisionLoads(17);
  getHistory.mockResolvedValue({
    page: 1,
    commits: [
      {
        ...commit(4),
        message: 'Balance\n\nClarity-Changed: 18=en;19=de\nClarity-Carried: 18=de,fr;19=it',
      },
    ],
  });
  useDataStore.setState((state) => ({
    data: {
      ...state.data!,
      bundle: { ...state.data!.bundle, tooltips: { 18: { ...base, hash: 18 } } },
    },
  }));
  await act(async () => root.render(<HistoryPanel hash={18} />));
  await wait(410);
  expect(host.textContent).toContain('Numbers carried to de, fr');
  expect(host.textContent).not.toContain('Numbers carried to it');
  release();
});
