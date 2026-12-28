import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const code = readFileSync(fileURLToPath(new URL('./startGuard.js', import.meta.url)), 'utf8');

type Guard = { failed(): void; worked(): void; reload(): Promise<void> };
type Listener = (event: { target: unknown }) => void;
const styles = { rel: 'stylesheet', getAttribute: () => './assets/index-1.css' };

/** One tab: `open` is one load of the page in it, and its storage outlives them. */
function tab({ blocked = false, bad = [] as string[] } = {}) {
  const stored = new Map<string, string>();
  const reload = vi.fn();
  const kept = new Set(bad);
  const fetched = vi.fn(async (url: string, options?: { cache: string }) => {
    if (options?.cache === 'reload') kept.delete(url);
    return { ok: !kept.has(url), blob: async () => undefined };
  });
  const open = () => {
    const button = { onclick: undefined as undefined | (() => void) };
    const root = {
      html: '',
      firstChild: null as unknown,
      set innerHTML(html: string) {
        this.html = html;
        this.firstChild = {};
      },
      querySelector: () => button,
    };
    const window = {} as { clarityStart: Guard };
    const listeners = new Map<string, Listener>();
    const page = { readyState: 'interactive' };
    const storage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (blocked) throw new Error('blocked');
        stored.set(key, value);
      },
      removeItem: (key: string) => stored.delete(key),
    };
    new Function(
      ...['window', 'document', 'location', 'sessionStorage', 'performance', 'fetch'],
      'addEventListener',
      'removeEventListener',
      code,
    )(
      window,
      {
        get readyState() {
          return page.readyState;
        },
        getElementById: () => root,
        querySelectorAll: () => [{ href: 'https://site/assets/main-1.js' }],
      },
      { origin: 'https://site', reload },
      storage,
      { getEntriesByType: () => [{ name: 'https://other/assets/x.js' }] },
      fetched,
      (type: string, listener: Listener) => listeners.set(type, listener),
      (type: string) => listeners.delete(type),
    );
    const fire = (type: string, target?: unknown) => listeners.get(type)?.({ target });
    const loaded = () => {
      page.readyState = 'complete';
      fire('load');
    };
    return { root, button, guard: window.clarityStart, fire, loaded };
  };
  return { open, reload, fetched, kept };
}

describe('startGuard', () => {
  beforeEach(() => void vi.useRealTimers());

  it('loads the page again once, and starts afresh after a start that worked', async () => {
    const { open, reload } = tab();
    open().guard.failed();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    const second = open();
    second.guard.worked();
    second.loaded();
    expect(second.root.html).toBe('');
    open().guard.failed();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  });

  it('shows the message instead of a second reload, and its button loads the page again', async () => {
    const { open, reload } = tab();
    open().guard.failed();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    const { guard, root, button } = open();
    guard.failed();
    guard.failed();
    expect(root.html).toContain('<p role="alert">The site could not be loaded.</p>');
    await new Promise((done) => setTimeout(done, 20));
    expect(reload).toHaveBeenCalledTimes(1);
    button.onclick!();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  });

  it('never reloads by itself when that cannot be remembered', async () => {
    const { open, reload } = tab({ blocked: true });
    const { guard, root } = open();
    guard.failed();
    await new Promise((done) => setTimeout(done, 20));
    expect(reload).not.toHaveBeenCalled();
    expect(root.html).toContain('could not be loaded');
  });

  it('never touches a page that is on the screen', async () => {
    const { open, reload } = tab();
    const { guard, root } = open();
    root.firstChild = {};
    guard.failed();
    await new Promise((done) => setTimeout(done, 20));
    expect(reload).not.toHaveBeenCalled();
    expect(root.html).toBe('');
  });

  it('acts on the entry file, not on a file fetched early or the styles of a later page', async () => {
    const { open, reload } = tab();
    const { fire } = open();
    fire('error', { rel: 'modulepreload' });
    fire('error', { rel: 'preload' });
    fire('error', { rel: 'stylesheet', getAttribute: () => 'https://site/assets/Later-1.css' });
    await new Promise((done) => setTimeout(done, 20));
    expect(reload).not.toHaveBeenCalled();
    fire('error', { type: 'module' });
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it.each(['before', 'after'])(
    'reloads once for its styles, failing %s the app runs',
    async (when) => {
      const { open, reload } = tab();
      for (const load of [1, 2]) {
        const { guard, fire, loaded, root } = open();
        if (when === 'after') guard.worked();
        fire('error', styles);
        if (when === 'before') guard.worked();
        loaded();
        await new Promise((done) => setTimeout(done, 20));
        expect(root.html).toBe(''); // Without its styles the page still works.
        expect(reload, `load ${load}`).toHaveBeenCalledTimes(1);
      }
    },
  );

  it('does not pull a person back who leaves during the start', async () => {
    const { open, reload } = tab();
    const { guard, fire } = open();
    fire('beforeunload');
    guard.failed();
    await new Promise((done) => setTimeout(done, 20));
    expect(reload).not.toHaveBeenCalled();
  });

  it('asks past the browser cache for a kept bad answer before it reloads, for 3 s at most', async () => {
    const url = 'https://site/assets/main-1.js';
    const { open, reload, fetched, kept } = tab({ bad: [url] });
    reload.mockImplementation(() => expect(kept.size).toBe(0));
    await open().guard.reload();
    expect(fetched.mock.calls).toEqual([[url], [url, { cache: 'reload' }]]);
    expect(reload).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    const slow = tab();
    slow.fetched.mockImplementation(() => new Promise(() => {}));
    void slow.open().guard.reload();
    await vi.advanceTimersByTimeAsync(2900);
    expect(slow.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(slow.reload).toHaveBeenCalledTimes(1);
  });
});
