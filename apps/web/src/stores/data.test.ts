import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useDataStore } from './data';
import { clearSavedOverlay, overlayClockSkewMs, rememberSaved } from './savedOverlay';
import { loadBundle } from '../services/bundle';
import { loadGenerator } from '../services/generator';
import { sparesData } from '../services/iconFiles';
import { prepareNavigationGroups } from '../features/navigation/catalog';
import { useMarksStore } from '../features/marks/store';
import { manifestFactsLoaded } from '../features/compendium/manifestFacts';

vi.mock('../services/iconFiles', () => ({ sparesData: vi.fn(() => false) }));
vi.mock('../services/bundle', () => ({ loadBundle: vi.fn() }));
vi.mock('../services/generator', () => ({ loadGenerator: vi.fn() }));
vi.mock('../features/navigation/catalog', () => ({ prepareNavigationGroups: vi.fn() }));
vi.mock('../features/compendium/manifestFacts', () => ({ manifestFactsLoaded: vi.fn() }));
vi.mock('../features/marks/store', () => ({
  useMarksStore: { getState: () => ({ load: marksLoad }) },
}));
const { marksLoad, symbolsAsked } = vi.hoisted(() => ({
  marksLoad: vi.fn(),
  symbolsAsked: vi.fn(),
}));
vi.mock('../features/preview/symbols.scss', () => {
  symbolsAsked();
  throw new Error('offline');
});

describe('editor data loading', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    clearSavedOverlay();
    useDataStore.setState({ status: 'idle', data: null, error: null });
  });
  it('exposes loading and ready only after both sources finish, deduplicating in-flight loads', async () => {
    const catalog = {
      categories: [],
      items: {},
      aliases: {},
    };
    const bundle = {
      sourceCommit: 'abc',
      generatedAt: '2026-10-27T00:00:00Z',
      tooltips: {},
      permissions: { users: {} },
      pushed: {},
    };
    let resolveCatalog!: (value: typeof catalog) => void;
    vi.mocked(loadGenerator).mockReturnValue(
      new Promise((resolve) => {
        resolveCatalog = resolve;
      }),
    );
    vi.mocked(loadBundle).mockResolvedValue(bundle);
    // The marks never answer: the editor opens all the same.
    marksLoad.mockReturnValue(new Promise(() => {}));
    vi.mocked(sparesData).mockReturnValue(true);
    const loading = useDataStore.getState().load();
    expect(useDataStore.getState().status).toBe('loading');
    await useDataStore.getState().load();
    expect(loadGenerator).toHaveBeenCalledTimes(1);
    expect(useMarksStore.getState().load).toHaveBeenCalledTimes(1);
    expect(useDataStore.getState().data).toBeNull();
    // On a phone the text symbols come after the data. Without them the editor opens as well.
    expect(symbolsAsked).not.toHaveBeenCalled();
    resolveCatalog(catalog);
    await loading;
    await vi.waitFor(() => expect(symbolsAsked).toHaveBeenCalled());
    expect(useDataStore.getState()).toMatchObject({
      status: 'ready',
      data: { ...catalog, bundle },
      error: null,
    });
  });
  it('surfaces source errors instead of showing an empty success and allows retry', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(loadGenerator).mockResolvedValue({
        categories: [],
        items: {},
        aliases: {},
      });
      vi.mocked(loadBundle).mockRejectedValueOnce(new Error('bundle HTTP404'));
      const failed = useDataStore.getState().load();
      await vi.runAllTimersAsync();
      await failed;
      expect(useDataStore.getState()).toMatchObject({
        status: 'error',
        data: null,
        error: 'bundle HTTP404',
      });
      vi.mocked(loadBundle).mockResolvedValue({
        sourceCommit: 'abc',
        generatedAt: '2026-10-27T00:00:00Z',
        tooltips: {},
        permissions: { users: {} },
        pushed: {},
      });
      await useDataStore.getState().load();
      expect(useDataStore.getState().status).toBe('ready');
    } finally {
      vi.useRealTimers();
    }
  });
  it('shows no data without the item facts, and loads both again on retry', async () => {
    const bundle = {
      sourceCommit: 'abc',
      generatedAt: '2026-10-27T00:00:00Z',
      tooltips: {},
      permissions: { users: {} },
      pushed: {},
    };
    vi.mocked(loadGenerator).mockResolvedValue({ categories: [], items: {}, aliases: {} });
    vi.mocked(loadBundle).mockResolvedValue(bundle);
    vi.mocked(manifestFactsLoaded).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await useDataStore.getState().load();
    expect(useDataStore.getState()).toMatchObject({
      status: 'error',
      data: null,
      error: expect.stringMatching(/^Could not reach the server/),
    });
    await useDataStore.getState().load();
    expect(useDataStore.getState()).toMatchObject({ status: 'ready', error: null });
    expect(manifestFactsLoaded).toHaveBeenCalledTimes(2);
    expect(loadBundle).toHaveBeenCalledTimes(2);
  });
  it('applies saves made during fetch resolution and retires them on a newer bundle', async () => {
    const at = Date.parse('2026-11-01T00:00:00Z');
    const tooltip = (text: string) => ({
      hash: 10,
      text: { en: { text, updatedAt: new Date(at).toISOString(), updatedBy: 'user' } },
      associated: [],
    });
    const stale = {
      sourceCommit: 'abc',
      generatedAt: new Date(at).toISOString(),
      tooltips: { 10: tooltip('old') },
      permissions: { users: {} },
      pushed: {},
    };
    vi.mocked(loadGenerator).mockResolvedValue({ categories: [], items: {}, aliases: {} });
    let resolve!: (value: typeof stale) => void;
    vi.mocked(loadBundle).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const loading = useDataStore.getState().load();
    rememberSaved([tooltip('mine')], [], Date.now());
    resolve(stale);
    await loading;
    expect(useDataStore.getState().data?.bundle.tooltips[10]).toEqual(tooltip('mine'));
    vi.mocked(loadBundle).mockResolvedValue({
      ...stale,
      generatedAt: new Date(Date.now() + overlayClockSkewMs + 1).toISOString(),
      tooltips: { 10: tooltip('theirs') },
    });
    await useDataStore.getState().load();
    expect(useDataStore.getState().data?.bundle.tooltips[10]).toEqual(tooltip('theirs'));
  });
  it('groups the catalog for the finder before publishing it, and still shows a save made meanwhile', async () => {
    const at = Date.parse('2026-11-01T00:00:00Z');
    const tooltip = (text: string) => ({
      hash: 10,
      text: { en: { text, updatedAt: new Date(at).toISOString(), updatedBy: 'user' } },
      associated: [],
    });
    vi.mocked(loadGenerator).mockResolvedValue({ categories: [], items: {}, aliases: {} });
    vi.mocked(loadBundle).mockResolvedValue({
      sourceCommit: 'abc',
      generatedAt: new Date(at).toISOString(),
      tooltips: { 10: tooltip('old') },
      permissions: { users: {} },
      pushed: {},
    });
    const grouped: unknown[] = [];
    vi.mocked(prepareNavigationGroups).mockImplementation((data) => {
      expect(useDataStore.getState().status).toBe('loading');
      grouped.push(data);
    });
    await useDataStore.getState().load();
    // The finder's first render finds the very data it was grouped for.
    expect(grouped).toEqual([useDataStore.getState().data]);
    expect(grouped[0]).toBe(useDataStore.getState().data);
    // A save that lands between the grouping and the publish is not lost.
    useDataStore.setState({ status: 'idle' });
    vi.mocked(prepareNavigationGroups).mockImplementation(() =>
      rememberSaved([tooltip('mine')], [], Date.now()),
    );
    await useDataStore.getState().load();
    expect(useDataStore.getState().data?.bundle.tooltips[10]).toEqual(tooltip('mine'));
  });
});
