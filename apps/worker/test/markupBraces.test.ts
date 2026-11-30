import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  exportEngineCapabilitiesPath,
  exportEnginePath,
  exportEnginePinPath,
  missingDormantAssociationsEngineCapability,
  missingEnhancedEngineCapability,
  missingEnhancedOriginEngineCapability,
  type Tooltip,
} from '@clarity/core';
import publisherConfig from '../../../config/publisher.json';
import { blobOid, Fixture, makePrivateKey, tooltip } from './fixture.js';

// Delimited variables (`#{d}`) and the arrow symbol (`<enhanced/>`) on the real save and push
// routes: push-live lowers delimited variables and only sends the native arrow to a capable engine.
// When the publisher is enabled, its PIN must declare `markupBraces` to save either form.
let key: string;
let fixture: Fixture;
beforeAll(async () => {
  key = await makePrivateKey();
});
beforeEach(() => {
  // Each test picks the exporter; the checked-in switch is ON (PUB-ENABLE).
  publisherConfig.enabled = false;
  fixture = new Fixture(key);
});
afterEach(() => {
  publisherConfig.enabled = false;
  vi.unstubAllGlobals();
});

const revision = { updatedAt: '2026-10-02T00:00:00Z', updatedBy: 'bob' };
const save = (base: Tooltip | null, next: Tooltip, user = 1) =>
  fixture.request('/save', 'POST', { changes: [{ hash: 123, base, next }], message: 'Edit' }, user);
const pin = { sourceSha: 'a'.repeat(40), sha256: 'b'.repeat(64) };
const capable = { ...pin, capabilities: ['elementTags', 'markupBraces'] };

describe('save guard for #{name} and <enhanced/>', () => {
  it('saves both forms while push-live exports, exactly as written', async () => {
    const text = 'var d = 5\nDeals #{d}x damage.\nenhanced (\n<enhanced/> Faster.\n)';
    const response = await save(tooltip(), tooltip(text));
    expect(response.status).toBe(200);
    expect((await response.json()).tooltips[0].text.en.text).toBe(text);
    expect(fixture.commits).toHaveLength(1);
  });

  it('saves a merged plain reference with a warning, never a block', async () => {
    const response = await save(tooltip(), tooltip('var d = 5\nDeals #dx damage.'));
    expect(response.status).toBe(200);
  });

  it('refuses holder-shaped variable names whatever the exporter (code review MUST-1)', async () => {
    for (const enabled of [false, true]) {
      publisherConfig.enabled = enabled;
      fixture.moveData({ '.publisher/PIN': capable });
      const response = await save(tooltip(), tooltip('var Zb1wx = ORIGINAL\nDeals #Zb1wx.'));
      expect(response.status).toBe(422);
      expect(((await response.json()) as { error: string }).error).toBe(
        'Tooltip 123 (en): #Zb1wx is a reserved name (braces generate names starting Zb<number>w): rename it.',
      );
    }
    expect((await save(tooltip(), tooltip('var Zoom = 2\n#Zoom'))).status).toBe(200);
  });

  it('publisher on: refuses them when the PIN lacks markupBraces', async () => {
    publisherConfig.enabled = true;
    fixture.moveData({ '.publisher/PIN': { ...pin, capabilities: ['elementTags'] } });
    const response = await save(tooltip(), tooltip('var d = 5\nDeals #{d}x.'));
    expect(response.status).toBe(422);
    expect((await response.json()).error).toBe(
      `Tooltip 123 (en) contains "#{d}", which can't be saved: the publisher installed in the data branch does not lower it yet (.publisher/PIN lacks the "markupBraces" capability). Write #name or #e for now.`,
    );
    const arrow = await save(tooltip(), {
      ...tooltip(),
      text: {
        ...tooltip().text,
        de: {
          text: '<enhanced/> Schneller.',
          ...revision,
          sourceUpdatedAt: '2026-10-01T00:00:00Z',
        },
      },
    });
    expect(arrow.status).toBe(422);
    expect((await arrow.json()).error).toContain('Tooltip 123 (de) contains "<enhanced/>"');
    expect(fixture.commits).toHaveLength(0);
  });

  it('publisher on: saves them when the PIN declares markupBraces', async () => {
    publisherConfig.enabled = true;
    fixture.moveData({ '.publisher/PIN': capable });
    expect((await save(tooltip(), tooltip('var d = 5\n<enhanced/>#{d}x'))).status).toBe(200);
  });

  it('publisher on: the legacy forms never depend on the PIN', async () => {
    publisherConfig.enabled = true;
    expect((await save(tooltip(), tooltip('var d = 5\n#e #d x'))).status).toBe(200);
  });
});

describe('push-live lowers #{name} and checks native enhanced symbol support', () => {
  type Live = {
    perks: Record<string, { editor: Record<string, { main: string; secondary: string }> }>;
  };
  const exported = (hash: number) => (fixture.live as Live).perks[hash]!.editor.en!;

  it.each([
    ['Deals #{d} damage.', 'Deals #d damage.'],
    ['var d = 5\nDeals #{d}x.', 'var d = 5\nDeals #d#Zb1wx.\nvar Zb1wx = x'],
  ])('pushes %j as %j', async (text, lowered) => {
    fixture.moveData({ 'tooltips/123.json': tooltip(text) });
    const response = await fixture.request('/push-live', 'POST', { hashes: [123] });
    expect(response.status).toBe(200);
    expect(exported(123)).toEqual({ main: lowered, secondary: lowered });
    expect(JSON.stringify(fixture.live)).not.toMatch(/#\{[a-zA-Z0-9]+\}|<enhanced\/>/);
  });

  const arrow = 'enhanced (\n<enhanced/> Faster.\n)';
  const engine = 'Compatible fixture engine';
  const enginePin = 'b'.repeat(40) + '\n';
  const installEngine = (
    binary: string,
    capable: boolean,
    {
      enhancedOriginVariant,
      typedAssociations,
    }: { enhancedOriginVariant?: boolean; typedAssociations?: boolean } = {},
  ) => {
    fixture.moveLive({
      [exportEnginePath]: binary,
      [exportEnginePinPath]: enginePin,
      [exportEngineCapabilitiesPath]: capable
        ? {
            version: 1,
            enhancedSymbol: true,
            ...(enhancedOriginVariant ? { enhancedOriginVariant: true } : {}),
            ...(typedAssociations ? { dormantAssociations: true } : {}),
            engineOid: blobOid(engine),
            pinOid: blobOid(enginePin),
          }
        : undefined,
    });
  };

  it('writes the native symbol unchanged when the target has the capability', async () => {
    installEngine(engine, true);
    fixture.moveData({ 'tooltips/123.json': tooltip(arrow) });
    const response = await fixture.request('/push-live', 'POST', { hashes: [123] });
    expect(response.status).toBe(200);
    expect(exported(123)).toEqual({ main: arrow, secondary: arrow });
    expect(fixture.commits).toHaveLength(2);
    expect(fixture.writes).toHaveLength(0);
    expect(fixture.current()['live/pushed.json']).toHaveProperty('123');
  });

  it.each([false, true])(
    'refuses an old engine before mutation (stale record %s)',
    async (stale) => {
      installEngine('Pre-A5 engine', stale);
      const before = JSON.stringify(fixture.live);
      fixture.moveData({ 'tooltips/123.json': tooltip(arrow) });
      const { dataHead, liveHead } = fixture;
      const response = await fixture.request('/push-live', 'POST', { hashes: [123] });
      expect(response.status).toBe(422);
      expect((await response.json()).error).toBe(missingEnhancedEngineCapability);
      expect(JSON.stringify(fixture.live)).toBe(before);
      expect(fixture.liveHead).toBe(liveHead);
      expect(fixture.dataHead).toBe(dataHead);
      expect(fixture.commits).toHaveLength(0);
      expect(fixture.writes).toHaveLength(0);
    },
  );

  it('does not advance LIVE if the engine rolls back during the native write', async () => {
    installEngine(engine, true);
    fixture.moveData({ 'tooltips/123.json': tooltip(arrow) });
    const before = JSON.stringify(fixture.live);
    fixture.beforeLive = () => installEngine('Pre-A5 engine', true);
    const response = await fixture.request('/push-live', 'POST', { hashes: [123] });
    expect(response.status).toBe(422);
    expect((await response.json()).error).toBe(missingEnhancedEngineCapability);
    expect(JSON.stringify(fixture.live)).toBe(before);
    expect(fixture.current()['live/pushed.json']).toEqual({});
  });

  it('checks a native symbol already present in the outgoing LIVE document', async () => {
    fixture.live = {
      ...fixture.live,
      perks: { 999: { hash: 999, editor: { en: { main: '<enhanced/> Existing.' } } } },
    };
    installEngine('Pre-A5 engine', false);
    const response = await fixture.request('/push-live', 'POST', { hashes: [123] });
    expect(response.status).toBe(422);
    expect((await response.json()).error).toBe(missingEnhancedEngineCapability);
    expect(fixture.commits).toHaveLength(0);
    expect(fixture.writes).toHaveLength(0);
  });

  it.each(['arrow-only', 'held', 'production-held', 'rollback'] as const)(
    'binds enhanced origin variant text to the Worker destination parent (%s)',
    async (mode) => {
      if (mode === 'production-held') fixture.env.LIVE_BRANCH = 'converter';
      fixture.canonicalFacts = { categoryId: 'weapon-trait-origin-enhanced' };
      fixture.extraCategories = [
        { id: 'weapon-trait-origin-enhanced', legacyType: 'Weapon Trait Origin' },
      ];
      fixture.moveData({
        'tooltips/123.json': tooltip('Base.\n\nenhanced (\nEnhanced text.\n)'),
      });
      installEngine(engine, true, { enhancedOriginVariant: mode !== 'arrow-only' });
      let expectedHead = fixture.liveHead;
      if (mode === 'rollback')
        fixture.beforeLive = () => {
          installEngine(engine, true);
          expectedHead = fixture.liveHead;
        };
      const before = JSON.stringify(fixture.live);
      const response = await fixture.request('/push-live', 'POST', { hashes: [123] });
      if (mode === 'held' || mode === 'production-held') {
        expect(response.status).toBe(200);
        expect((fixture.live as Live).perks[123]).toMatchObject({
          type: 'Weapon Trait Origin',
          isEnhancedOrigin: true,
        });
        expect(fixture.writes).toHaveLength(0);
      } else {
        expect(response.status).toBe(422);
        expect((await response.json()).error).toBe(missingEnhancedOriginEngineCapability);
        expect(JSON.stringify(fixture.live)).toBe(before);
        expect(fixture.liveHead).toBe(expectedHead);
        expect(fixture.commits).toHaveLength(mode === 'rollback' ? 1 : 0);
        expect(fixture.current()['live/pushed.json']).toEqual({});
      }
    },
  );

  it.each(['old engine', 'compatible parent', 'parent moved'] as const)(
    'fences a compatibility write carrying typed references (%s)',
    async (mode) => {
      const reference = { hash: 888, kind: 'key-context' };
      fixture.live.perks = {
        888: { hash: 888, editor: { en: { main: 'Context', secondary: 'Context' } } },
        999: {
          hash: 999,
          editor: { en: { main: 'Published', secondary: 'Published' } },
          associated: [reference],
        },
      };
      installEngine(engine, true, { typedAssociations: mode !== 'old engine' });
      let moved = false;
      if (mode === 'parent moved') {
        const send = fetch;
        vi.stubGlobal('fetch', (request: RequestInfo | URL, init?: RequestInit) => {
          const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
          if (!moved && body?.variables?.p0 === exportEngineCapabilitiesPath) {
            moved = true;
            installEngine('Engine without typed references', true, { typedAssociations: true });
          }
          return send(request, init);
        });
      }
      const before = structuredClone(fixture.live);
      const response = await fixture.request('/push-live', 'POST', { hashes: [123] });
      expect(moved).toBe(mode === 'parent moved');
      expect(fixture.writes).toHaveLength(0);
      if (mode === 'compatible parent') {
        expect(response.status).toBe(200);
        expect(fixture.commits).toHaveLength(2);
        expect(fixture.live).toMatchObject({ perks: { 999: { associated: [reference] } } });
      } else {
        expect(response.status).toBe(422);
        expect((await response.json()).error).toBe(missingDormantAssociationsEngineCapability);
        expect(fixture.commits).toHaveLength(0);
        expect(fixture.live).toEqual(before);
      }
    },
  );

  it.each([false, true])(
    'checks an existing marked alias with a concrete source (%s)',
    async (eligible) => {
      fixture.live = {
        ...fixture.live,
        perks: {
          998: { hash: 998, aliasOf: 999, aliasKind: 'frame', isEnhancedOrigin: true },
          ...(eligible
            ? { 999: { hash: 999, editor: { en: { main: 'enhanced (\nEnhanced text.\n)' } } } }
            : {}),
        },
      };
      installEngine(engine, true);
      const response = await fixture.request('/push-live', 'POST', { hashes: [123] });
      expect(response.status).toBe(eligible ? 422 : 200);
      if (eligible)
        expect((await response.json()).error).toBe(missingEnhancedOriginEngineCapability);
    },
  );

  it('refuses stored holder-shaped names in a pushed document and in its imports (code review 2 MUST-1b; checked in refuseBaseEnhanced, since push.ts is source-pinned)', async () => {
    const before = JSON.stringify(fixture.live);
    fixture.moveData({
      'tooltips/123.json': tooltip('var d = 5\nvar Zb1wx = ORIGINAL\n#{d}x and #Zb1wx'),
    });
    const direct = await fixture.request('/push-live', 'POST', { hashes: [123] });
    expect(direct.status).toBe(422);
    expect(((await direct.json()) as { error: string }).error).toBe(
      'Tooltip 123 (en): #Zb1wx is a reserved name (braces generate names starting Zb<number>w): rename it.',
    );
    fixture.moveData({
      'tooltips/123.json': tooltip('import main from 456\nvar d = 5\n#{d}x'),
      'tooltips/456.json': { ...tooltip('var Zb1wx = WRONG'), hash: 456 },
    });
    const imported = await fixture.request('/push-live', 'POST', { hashes: [123] });
    expect(imported.status).toBe(422);
    expect(JSON.stringify(fixture.live)).toBe(before);
  });
});
