import type { Tooltip } from '@clarity/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchJson = vi.hoisted(() => vi.fn());
const retire = vi.hoisted(() => vi.fn());
vi.mock('./http', () => ({ fetchJson }));
vi.mock('./api', () => ({ apiRequest: vi.fn() }));
vi.mock('../features/compendium/workerBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../features/compendium/workerBridge')>()),
  retireSourceWorker: retire,
}));
vi.mock('../stores/data', () => ({ whenCopiesReady: async () => {} }));

const data = (fetchedAt: string) => ({ fetchedAt, tabs: [] });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
}

describe('loadCompendium', () => {
  beforeEach(() => {
    vi.resetModules();
    fetchJson.mockReset();
  });

  it('joins an in-flight request for ordinary loads', async () => {
    const first = deferred<unknown>();
    fetchJson.mockReturnValueOnce(first.promise);
    const { loadCompendium } = await import('./compendium');
    const a = loadCompendium();
    const b = loadCompendium();
    first.resolve(data('one'));
    await Promise.all([a, b]);
    expect(fetchJson).toHaveBeenCalledTimes(1);
  });

  it('never lets a forced reload reuse an older in-flight request', async () => {
    const older = deferred<unknown>();
    const newer = deferred<unknown>();
    fetchJson.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const { loadCompendium } = await import('./compendium');
    const stale = loadCompendium();
    const fresh = loadCompendium(true);
    expect(fetchJson).toHaveBeenCalledTimes(2);
    newer.resolve(data('after refresh'));
    expect((await fresh).fetchedAt).toBe('after refresh');
    // The older response lands late: it must not replace the newer cache.
    older.resolve(data('before refresh'));
    expect((await stale).fetchedAt).toBe('before refresh');
    expect((await loadCompendium()).fetchedAt).toBe('after refresh');
    expect(fetchJson).toHaveBeenCalledTimes(2);
  });
});

describe('the Compendium fetched while Save is open', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    fetchJson.mockReset();
    retire.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  /** The page has shown 'shown'; Save opens and fetches `ahead`. */
  async function opened(ahead: Promise<unknown>) {
    const module = await import('./compendium');
    fetchJson.mockResolvedValueOnce(data('shown'));
    const shown = await module.loadCompendium();
    fetchJson.mockReturnValueOnce(ahead);
    return { ...module, shown, giveUp: module.fetchCompendiumAhead() };
  }

  it('is what the save uses, without a request of its own', async () => {
    const { shown, loadCompendium, loadCompendiumForSave } = await opened(
      Promise.resolve(data('ahead')),
    );
    await vi.advanceTimersByTimeAsync(59_000);
    // Until the click the page keeps its data, and the worker that belongs to it.
    expect(await loadCompendium()).toBe(shown);
    expect(retire).not.toHaveBeenCalled();
    const saved = await loadCompendiumForSave();
    expect(saved.fetchedAt).toBe('ahead');
    expect(fetchJson).toHaveBeenCalledTimes(2);
    expect(retire.mock.calls).toEqual([[shown]]);
    // A second click, such as after the question about a changed source, asks again.
    fetchJson.mockResolvedValueOnce(data('newest'));
    expect((await loadCompendiumForSave()).fetchedAt).toBe('newest');
  });

  it('is waited for when the click comes first', async () => {
    const slow = deferred<unknown>();
    const { loadCompendiumForSave } = await opened(slow.promise);
    const saved = loadCompendiumForSave();
    slow.resolve(data('ahead'));
    expect((await saved).fetchedAt).toBe('ahead');
    expect(fetchJson).toHaveBeenCalledTimes(2);
  });

  it('is fetched again once it is a minute old', async () => {
    const { loadCompendiumForSave } = await opened(Promise.resolve(data('ahead')));
    await vi.advanceTimersByTimeAsync(60_000);
    fetchJson.mockResolvedValueOnce(data('at the click'));
    expect((await loadCompendiumForSave()).fetchedAt).toBe('at the click');
  });

  it('never replaces newer data the page loaded meanwhile', async () => {
    const { loadCompendium, loadCompendiumForSave } = await opened(Promise.resolve(data('ahead')));
    fetchJson.mockResolvedValueOnce(data('refreshed'));
    await loadCompendium(true);
    fetchJson.mockResolvedValueOnce(data('at the click'));
    expect((await loadCompendiumForSave()).fetchedAt).toBe('at the click');
  });

  it('is not used while the page fetches newer data', async () => {
    const { loadCompendium, loadCompendiumForSave } = await opened(Promise.resolve(data('ahead')));
    const refresh = deferred<unknown>();
    fetchJson.mockReturnValueOnce(refresh.promise);
    const refreshed = loadCompendium(true);
    fetchJson.mockResolvedValueOnce(data('at the click'));
    expect((await loadCompendiumForSave()).fetchedAt).toBe('at the click');
    refresh.resolve(data('refreshed'));
    await refreshed;
    expect((await loadCompendium()).fetchedAt).toBe('at the click');
  });

  it('is fetched again after a failure, and that failure is the one shown', async () => {
    const { loadCompendiumForSave } = await opened(Promise.reject(new Error('offline')));
    fetchJson.mockRejectedValueOnce(new Error('still offline'));
    await expect(loadCompendiumForSave()).rejects.toThrow('still offline');
  });

  it('is given up when the review closes, also before it arrives', async () => {
    const slow = deferred<unknown>();
    const { shown, giveUp, loadCompendium, loadCompendiumForSave } = await opened(slow.promise);
    giveUp();
    slow.resolve(data('ahead'));
    await vi.advanceTimersByTimeAsync(0);
    expect(retire.mock.calls.map(([source]) => source.fetchedAt)).toEqual(['ahead']);
    expect(await loadCompendium()).toBe(shown);
    fetchJson.mockResolvedValueOnce(data('at the click'));
    expect((await loadCompendiumForSave()).fetchedAt).toBe('at the click');
  });

  it('does not start while the page has no Compendium yet', async () => {
    const { fetchCompendiumAhead } = await import('./compendium');
    fetchCompendiumAhead()();
    expect(fetchJson).not.toHaveBeenCalled();
  });
});

describe('a save waiting for the Compendium while the pane holds back other answers', () => {
  let answers: (() => void)[];
  beforeEach(() => {
    // The bridge and the pane's pause must be the ones the page uses.
    vi.doUnmock('../features/compendium/workerBridge');
    vi.resetModules();
    answers = [];
    vi.stubGlobal(
      'Worker',
      class {
        onmessage?: (event: { data: unknown }) => void;
        postMessage({ id }: { id: number }) {
          const value = data(`request ${answers.length}`);
          answers.push(() => this.onmessage?.({ data: { id, value } }));
        }
        terminate() {}
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  /** The pane opens an entry and has not shown it yet. */
  async function paused() {
    const { createPaneDecodeGuard } = await import('../features/compendium/paneDecodeActivity');
    createPaneDecodeGuard().begin(5);
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('gets an answer it asked for on the click', async () => {
    const { loadCompendium, loadCompendiumForSave } = await import('./compendium');
    await paused();
    const saved = loadCompendiumForSave();
    answers[0]();
    expect((await saved).fetchedAt).toBe('request 0');
    // A load that no save waits for still gives way to the pane.
    const other = vi.fn();
    void loadCompendium(true).then(other);
    answers[1]();
    await settle();
    expect(other).not.toHaveBeenCalled();
  });

  it.each(['its own load', 'the load under way'])('of a batch gets %s', async (which) => {
    const { loadCompendium } = await import('./compendium');
    const { compendiumEnricher } = await import('./save/enrichers/compendium');
    await paused();
    if (which === 'the load under way') {
      void loadCompendium();
      answers[0]();
      await settle();
    }
    const link = { tab: 'A', gid: 1, rowKey: 'A', section: '', snapshotAt: '', snapshot: {} };
    const tooltip = (text: string) =>
      ({ hash: 1, text: { en: { text } }, compendium: link }) as unknown as Tooltip;
    const saved = compendiumEnricher({ before: tooltip('Old'), next: tooltip('New') });
    if (which === 'its own load') answers[0]();
    // The answer has no rows, so the save is refused, not left waiting.
    await expect(saved).rejects.toThrow('needs relinking');
    expect(answers).toHaveLength(1);
  });

  it.each(['before', 'after'])('gets the one fetched ahead, arrived %s the click', async (when) => {
    const { fetchCompendiumAhead, loadCompendium, loadCompendiumForSave } =
      await import('./compendium');
    const first = loadCompendium();
    answers[0]();
    await first;
    await paused();
    fetchCompendiumAhead();
    if (when === 'before') {
      answers[1]();
      await settle();
    }
    const saved = loadCompendiumForSave();
    if (when === 'after') answers[1]();
    expect((await saved).fetchedAt).toBe('request 1');
    expect(answers).toHaveLength(2);
  });
});

describe('Compendium refresh errors', () => {
  it('reads as a plain message, with the raw body kept as the cause', async () => {
    const { apiRequest } = await import('./api');
    const { requestCompendiumRefresh, compendiumRefreshStatus } = await import('./compendium');
    vi.mocked(apiRequest).mockResolvedValueOnce(
      Response.json({ error: 'Refresh already running' }, { status: 409 }),
    );
    await expect(requestCompendiumRefresh()).rejects.toThrow(
      new Error('Compendium refresh: Refresh already running'),
    );
    vi.mocked(apiRequest).mockResolvedValueOnce(new Response('<html>oops</html>', { status: 502 }));
    const failed = await compendiumRefreshStatus().catch((error: Error) => error);
    expect(failed).toBeInstanceOf(Error);
    expect((failed as Error).message).toBe(
      'Compendium refresh status failed (the server answered 502).',
    );
    expect((failed as Error).cause).toBe('<html>oops</html>');
  });
});
