import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorMessage } from '../../services/httpError';

// The page's own start: a browser page, outside the test mode that waits for the facts.
const asset = vi.hoisted(() => ({ load: vi.fn<() => Promise<{ default: unknown }>>() }));
const facts = { source: { manifestVersion: 'v1' }, items: { 1: { inventory: null } } };

describe('item facts on a page', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('MODE', 'production');
    vi.stubGlobal('document', {});
    vi.doMock('./manifest-facts.json', () => asset.load());
  });
  afterEach(() => {
    vi.doUnmock('./manifest-facts.json');
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    asset.load.mockReset();
  });

  it('lets every reader start without them, and throws when they are read too early', async () => {
    let arrive!: (module: { default: unknown }) => void;
    asset.load.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    const { loadManifestFacts, manifestFactsLoaded } = await import('./manifestFacts');
    const { manifestPlug } = await import('./itemClassification');
    const { currentArtifactOwners } = await import('./artifactIdentity');
    await import('./reviewCategories');
    await import('./manifestRule');
    await import('./safeSourceRules');
    await import('../archive/archive');
    const early = /item facts were read before they were loaded/;
    expect(() => loadManifestFacts().items).toThrow(early);
    expect(() => loadManifestFacts().source).toThrow(early);
    expect(() => manifestPlug(1)).toThrow(early);
    expect(() => currentArtifactOwners(1)).toThrow(early);

    arrive({ default: facts });
    await manifestFactsLoaded();
    expect(loadManifestFacts()).toEqual(facts);
    expect(manifestPlug(1)).toEqual({ plug: undefined, description: '' });
  });

  it('has them ready when the code of a worker starts', async () => {
    vi.stubGlobal('document', undefined);
    asset.load.mockResolvedValue({ default: facts });
    const { loadManifestFacts } = await import('./manifestFacts');
    expect(loadManifestFacts()).toEqual(facts);
  });

  it('reports a failed download as the data does, and asks again on the next load', async () => {
    asset.load.mockRejectedValueOnce(new Error('error loading dynamically imported module'));
    asset.load.mockResolvedValue({ default: facts });
    const { loadManifestFacts, manifestFactsLoaded } = await import('./manifestFacts');
    const failure = await manifestFactsLoaded().catch((error: unknown) => error);
    expect(errorMessage(failure)).toBe(errorMessage(new TypeError('Failed to fetch')));
    await manifestFactsLoaded();
    expect(loadManifestFacts().source.manifestVersion).toBe('v1');
  });
});
