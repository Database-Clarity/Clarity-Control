import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadStyleGuide, setStyleGuideFetcher, styleGuideUrl } from './styleGuide';

afterEach(() => setStyleGuideFetcher());

describe('style guide', () => {
  it('reads the editor-data file once per session', async () => {
    const fetcher = vi.fn(async () => new Response('# Guide\n- Short.'));
    setStyleGuideFetcher(fetcher);
    expect(await loadStyleGuide()).toEqual({ status: 'ready', text: '# Guide\n- Short.' });
    await loadStyleGuide();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(styleGuideUrl);
    expect(styleGuideUrl).toMatch(/\/editor-data\/ai\/style-guide\.md$/);
  });

  it('a missing or empty file is "missing", and stays so for the session', async () => {
    const fetcher = vi.fn(async () => new Response('Not found', { status: 404 }));
    setStyleGuideFetcher(fetcher);
    expect(await loadStyleGuide()).toEqual({ status: 'missing' });
    await loadStyleGuide();
    expect(fetcher).toHaveBeenCalledTimes(1);
    setStyleGuideFetcher(async () => new Response('  \n'));
    expect(await loadStyleGuide()).toEqual({ status: 'missing' });
  });

  it('a failed read is tried again next time', async () => {
    const fetcher = vi
      .fn<() => Promise<Response>>()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(new Response('Guide'));
    setStyleGuideFetcher(fetcher);
    expect(await loadStyleGuide()).toEqual({ status: 'failed' });
    await Promise.resolve();
    expect(await loadStyleGuide()).toEqual({ status: 'ready', text: 'Guide' });
  });
});
