// G-BUILD (spec section 9): per-file retention, language splits, and vocabulary freeze outcomes.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { planRetained } from '../../../../apps/worker/src/exports.js';
import { configSchema } from '../../src/config.js';
import { buildDist, fixturesDir, Harness } from './harness.js';
import {
  edited,
  expectOk,
  fixtureText,
  legacyFile,
  plainSymbols,
  project,
  readJson,
  sha256,
  style,
} from './buildHelpers.js';

let harness: Harness;
beforeAll(() => buildDist(), 120_000);
afterEach(() => harness?.cleanup());

describe('build-site per-file outcomes', () => {
  it('keeps the previous deployment until the pin advertises the current parent names', async () => {
    harness = new Harness();
    await harness.seed({ input: fixtureText() });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun());
    const before = harness.served('_build/manifest.json');
    harness.commit('converter', {
      '.exports/full-engine.mjs': readFileSync(join(harness.exports, 'engine.mjs')),
      '.exports/engine.mjs':
        "export * from './full-engine.mjs';\nexport const itemKeys = ['name', 'itemHash', 'itemName'];\n",
    });
    expectOk(harness.legacyRun());
    const waiting = harness.siteRun();
    expectOk(waiting);
    expect(waiting.result).toMatchObject({ deploy: false, reason: 'format-pin' });
    expect(harness.served('_build/manifest.json')).toEqual(before);
  }, 180_000);

  it('upgraded scripts keep serving protected entries from a pin with the previous config API', async () => {
    harness = new Harness();
    const retained = [
      {
        path: 'alpha/v1/old.json',
        uid: 'alpha00009',
        formatVersion: 1,
        snapshot: legacyFile('old', 'alpha00009', 'dim'),
        until: '2030-01-01T00:00:00.000Z',
      },
    ];
    await harness.seed({
      input: fixtureText(),
      projects: { alpha: project('alpha', [legacyFile('main', 'alpha00001', 'dim')], retained) },
    });
    const currentConfig = readFileSync(join(harness.exports, 'config.mjs'));
    // Use the previous namespace API through the real pin/checkout/import paths.
    const pinned = harness.commit('converter', {
      '.exports/full-config.mjs': currentConfig,
      '.exports/config.mjs':
        "export { migrateConfig, unknownCategories } from './full-config.mjs';\n",
    });
    expectOk(harness.legacyRun());
    const pin = readJson(harness.show('export-pins', 'pins/latest.json'));
    expect(pin.converterSha).toBe(pinned);
    harness.commit('converter', { '.exports/config.mjs': currentConfig });
    expectOk(harness.siteRun({ extra: ['--now', '2029-12-01T00:00:00.000Z'] }));
    const published = harness.served('alpha/v1/old.json');
    expect(published).toBeDefined();
    expectOk(harness.siteRun({ extra: ['--now', '2030-02-01T00:00:00.000Z'] }));
    expect(harness.served('alpha/v1/old.json')).toEqual(published);
    expect(
      harness
        .servedJson<{ files: { path: string; status: string }[] }>('alpha/index.json')
        .files.find((file) => file.path.endsWith('/old.json'))?.status,
    ).toBe('frozen');
    expect(readJson(harness.show('export-pins', 'pins/latest.json'))).toEqual(pin);
  }, 180_000);

  it('carried bytes keep the languages they hold in index.json (failed build and budget skip)', async () => {
    harness = new Harness();
    const file = style('main', 'alpha00001');
    await harness.seed({ input: fixtureText(), projects: { alpha: project('alpha', [file]) } });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun());
    const published = harness.served('alpha/v2/main.json');
    file.data = { ...file.data, languages: ['de', 'en'] };
    harness.commit('editor-data', {
      'exports/projects/alpha.json': JSON.stringify(project('alpha', [file])),
    });
    const entry = () =>
      harness.servedJson<{ files: { languages: string[]; status: string }[] }>('alpha/index.json')
        .files[0];
    for (const extra of [
      ['--max-bytes', '20'],
      ['--carry-after', '0'],
    ]) {
      expectOk(harness.siteRun({ extra }));
      expect(harness.served('alpha/v2/main.json')).toEqual(published);
      expect(entry()).toMatchObject({ languages: ['en'], status: 'stale' });
      expect(readJson(harness.served('alpha/v2/main.json')).languages).toEqual(['en']);
    }
    expectOk(harness.siteRun());
    expect(entry()).toMatchObject({ languages: ['en', 'de'], status: 'current' });
  }, 180_000);

  it('a file split per language publishes one URL per language from one build; a retained one keeps its URL set', async () => {
    harness = new Harness();
    const split = (id: string, uid: string) => {
      const file = style(id, uid);
      file.data = { ...file.data, languages: ['en', 'de', 'fr'], languageFiles: 'perLanguage' };
      return file;
    };
    const until = '2099-01-01T00:00:00.000Z';
    const retained = [
      {
        path: 'alpha/v2/old',
        uid: 'alpha00009',
        formatVersion: 2,
        snapshot: split('old', 'alpha00009'),
        until,
      },
    ];
    await harness.seed({
      input: fixtureText(),
      projects: { alpha: project('alpha', [split('main', 'alpha00001')], retained) },
    });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun());
    const index = harness.servedJson<{
      files: { path: string; languages: string[]; status: string; updatesUntil?: string }[];
    }>('alpha/index.json');
    const languages = ['en', 'de', 'fr'];
    expect(
      index.files.map((file) => [file.path, file.languages, file.status, file.updatesUntil]),
    ).toEqual([
      ...languages.map((language) => [
        `alpha/v2/main/${language}.json`,
        [language],
        'current',
        undefined,
      ]),
      ...languages.map((language) => [
        `alpha/v2/old/${language}.json`,
        [language],
        'current',
        until,
      ]),
    ]);
    const english = readJson(harness.served('alpha/v2/main/en.json'));
    for (const language of languages) {
      const file = readJson(harness.served(`alpha/v2/main/${language}.json`));
      expect(file.languages).toEqual([language]);
      // Complete in every language: the fixture's untranslated perks carry the English text.
      expect(Object.keys(file.perks)).toEqual(Object.keys(english.perks));
    }
    // One build per file: attempts are kept per file (its URL key), outcomes per URL.
    const manifest = harness.servedJson<{
      files: Record<string, { outcome: string }>;
      attempts: Record<string, string>;
    }>('_build/manifest.json');
    expect(
      Object.keys(manifest.attempts)
        .filter((path) => path.startsWith('alpha/'))
        .sort(),
    ).toEqual(['alpha/v2/main', 'alpha/v2/old']);
    expect(manifest.files['alpha/v2/main/de.json']!.outcome).toBe('built');
  }, 180_000);

  it('removed languages update for three months, re-additions reclaim URLs, and expired URLs disappear', async () => {
    harness = new Harness();
    const catalog = JSON.parse(
      gunzipSync(readFileSync(join(fixturesDir, 'catalog-c3fed8c.json.gz'))).toString('utf8'),
    );
    const hash = Object.keys(catalog.items).find(
      (hash) => catalog.items[hash].categoryId === 'weapon-trait',
    )!;
    const input = (text: string) => {
      const data = JSON.parse(fixtureText());
      data.perks[hash] = {
        ...data.perks['1001'],
        hash: Number(hash),
        associated: [],
        editor: { en: { main: text, secondary: text } },
      };
      return JSON.stringify(data);
    };
    const split = style('main', 'alpha00001');
    split.data = { ...split.data, languages: ['en', 'de', 'fr'], languageFiles: 'perLanguage' };
    let config = configSchema.parse(project('alpha', [split]));
    await harness.seed({ input: input('Before'), projects: { alpha: config } });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun({ extra: ['--now', '2026-11-17T00:00:00.000Z'] }));
    const before = harness.served('alpha/v2/main/de.json');
    const middle = structuredClone(config);
    if ('data' in middle.files[0]!) middle.files[0].data.languages = ['en', 'fr'];
    middle.retained = planRetained(config, middle, new Date('2026-11-17T00:00:00.000Z')).retained;
    config = configSchema.parse(middle);
    const next = structuredClone(config);
    if ('data' in next.files[0]!) next.files[0].data.languages = ['en'];
    next.retained = planRetained(config, next, new Date('2026-11-18T00:00:00.000Z')).retained;
    config = configSchema.parse(next);
    harness.commit('editor-data', { 'exports/projects/alpha.json': JSON.stringify(config) });
    harness.commit('converter', { 'liveDescriptions.json': input('After') });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun({ extra: ['--now', '2027-02-16T00:00:00.000Z'] }));
    expect(harness.served('alpha/v2/main/de.json')).not.toEqual(before);
    const index = () =>
      harness.servedJson<{ files: { path: string; updatesUntil?: string; status: string }[] }>(
        'alpha/index.json',
      );
    expect(index().files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'alpha/v2/main/de.json',
          status: 'current',
          updatesUntil: '2027-02-17T00:00:00.000Z',
        }),
      ]),
    );
    const retainedNotices = harness
      .servedJson<{ notices: { kind: string; message: string }[] }>('alpha/index.json')
      .notices.filter((notice) => notice.kind === 'retained-ends');
    expect(retainedNotices).toHaveLength(2);
    expect(retainedNotices.map((notice) => notice.message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('alpha/v2/main/de.json'),
        expect.stringContaining('alpha/v2/main/fr.json'),
      ]),
    );
    const reclaimed = structuredClone(config);
    if ('data' in reclaimed.files[0]!) reclaimed.files[0].data.languages.push('fr');
    reclaimed.retained = planRetained(
      config,
      reclaimed,
      new Date('2027-02-16T00:00:00.000Z'),
    ).retained;
    config = configSchema.parse(reclaimed);
    harness.commit('editor-data', { 'exports/projects/alpha.json': JSON.stringify(config) });
    expectOk(harness.siteRun({ extra: ['--now', '2027-02-16T01:00:00.000Z'] }));
    expect(index().files.find((file) => file.path.endsWith('/fr.json'))).not.toHaveProperty(
      'updatesUntil',
    );
    expect(index().files).toHaveLength(3);
    expectOk(harness.siteRun({ extra: ['--now', '2027-02-17T00:00:00.000Z'] }));
    expect(harness.served('alpha/v2/main/de.json')).toBeUndefined();
    expect(harness.served('alpha/v2/main/fr.json')).toBeDefined();
    expect(index().files).toHaveLength(2);
    expect(harness.servedJson<{ files: object }>('_build/manifest.json').files).not.toHaveProperty(
      'alpha/v2/main/de.json',
    );
  }, 180_000);

  it('a retained copy of a deployed legacy preset freezes on a vocabulary change; the active copy updates', async () => {
    harness = new Harness();
    const retained = [
      {
        path: 'alpha/v1/olddim.json',
        uid: 'alpha00009',
        formatVersion: 1,
        snapshot: legacyFile('olddim', 'alpha00009', 'dim'),
        until: '2099-01-01T00:00:00.000Z',
      },
    ];
    await harness.seed({
      input: plainSymbols(fixtureText()),
      projects: { alpha: project('alpha', [legacyFile('dim', 'alpha00001', 'dim')], retained) },
    });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun());
    const old = harness.served('alpha/v1/olddim.json');
    expect(old).toEqual(harness.served('alpha/v1/dim.json'));
    // New input plants classes; the legacy job has no vocabulary file, so live's dim.json takes them.
    harness.commit('converter', { 'liveDescriptions.json': fixtureText() });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun());
    const liveCommit = readJson(harness.show('export-pins', 'pins/latest.json')).liveCommit;
    const live = harness.show(liveCommit, 'descriptions/dim.json');
    expect(live).not.toEqual(old);
    expect(harness.served('alpha/v1/dim.json')).toEqual(live);
    expect(harness.served('alpha/v1/olddim.json')).toEqual(old);
    const manifest = harness.servedJson<{ files: Record<string, { outcome: string }> }>(
      '_build/manifest.json',
    );
    expect(manifest.files['alpha/v1/olddim.json']!.outcome).toBe('frozen');
    const notices =
      harness.servedJson<{ kind: string; path?: string; message: string }[]>('_build/notices.json');
    const frozen = notices.find(
      (notice) => notice.path === 'alpha/v1/olddim.json' && notice.kind === 'frozen',
    );
    expect(frozen?.message).toMatch(/Breaking change \(added class /);
    // The baseline stays: the next run still freezes it.
    expectOk(harness.siteRun());
    expect(harness.served('alpha/v1/olddim.json')).toEqual(old);
  }, 180_000);

  it('the legacy glyph markers keep a retained format-v2 URL updating after migration', async () => {
    harness = new Harness();
    const snapshot = style('old', 'alpha00009');
    snapshot.data.categories = ['armor-set-bonus'];
    snapshot.format.symbols.void = { mode: 'replace', before: '<void:', after: ':void>' };
    const path = 'alpha/v2/old.json';
    const config = project(
      'alpha',
      [],
      [
        {
          path,
          uid: snapshot.uid,
          formatVersion: 2,
          snapshot,
          until: '2099-01-01T00:00:00.000Z',
        },
      ],
    );
    await harness.seed({ input: fixtureText(), projects: { alpha: config } });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun());
    const old = harness.served(path);
    const published = () =>
      harness.servedJson<{ files: Record<string, { outcome: string; baseline: string[] }> }>(
        '_build/manifest.json',
      ).files[path]!;
    const expectedTokens = ['token ":void>"', 'token "<void:"'];
    expect(published().baseline.filter((marker) => marker.startsWith('token '))).toEqual(
      expectedTokens,
    );
    harness.commit('editor-data', {
      'exports/projects/alpha.json': JSON.stringify(configSchema.parse(config)),
    });
    harness.commit('converter', {
      'liveDescriptions.json': edited(fixtureText(), 'Updated', '17188252'),
    });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun());
    expect(harness.served(path)).not.toEqual(old);
    expect(harness.served(path)?.toString()).toContain('Updated');
    expect(published().outcome).toBe('built');
    expect(published().baseline.filter((marker) => marker.startsWith('token '))).toEqual(
      expectedTokens,
    );
  }, 180_000);

  it('uses each Reference response’s symbol vocabulary when carrying mixed languages', async () => {
    harness = new Harness();
    await harness.seed({ input: fixtureText(), projects: {} });
    expectOk(harness.legacyRun());
    const first = harness.siteRun();
    expectOk(first);
    const english = 'reference/v2/lines/en.json';
    const german = 'reference/v2/lines/de.json';
    const englishBytes = harness.served(english)!;
    const oldGerman = Buffer.from(
      harness.served(german)!.toString().replaceAll('"symbol":', '"icon":'),
    );
    expect(oldGerman.toString()).toContain('"icon":');
    const manifestPath = '_build/manifest.json';
    const manifest = harness.servedJson<{
      files: Record<string, { sha256: string; bytes: number; markers: string[]; outcome: string }>;
    }>(manifestPath);
    const record = manifest.files[german]!;
    record.sha256 = sha256(oldGerman);
    record.bytes = oldGerman.byteLength;
    record.markers = record.markers.map((marker) =>
      marker.replace('.parts[].symbol', '.parts[].icon'),
    );
    const deployment = join(harness.pages, 'deployments', first.deployed!);
    writeFileSync(join(deployment, german), oldGerman);
    writeFileSync(join(deployment, manifestPath), JSON.stringify(manifest));

    harness.commit('converter', harness.wrapEngine({ hang: ['lines'] }));
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun({ extra: ['--file-timeout', '3000'] }));
    const current = harness.servedJson<typeof manifest>(manifestPath);
    expect(current.files[german]!.outcome).toBe('carried');
    expect(current.files[english]!.outcome).toBe('carried');
    expect(current.files['reference/v2/text/en.json']!.outcome).toBe('built');
    expect(harness.served(german)).toEqual(oldGerman);
    expect(harness.served(english)).toEqual(englishBytes);
    const page = harness.served('reference/index.html')!.toString();
    expect(page).not.toContain('id="decode-options"');
    for (const path of ['reference/decode-v2.mjs', 'reference/clarity-tooltip.js']) {
      const module = await import(
        `data:text/javascript;base64,${harness.served(path)!.toString('base64')}`
      );
      const decode = module.decode ?? module.decodeV2;
      const source = { source: 'published-reference' };
      expect(decode(JSON.parse(oldGerman.toString()), source)).toHaveProperty('-1');
      expect(decode(JSON.parse(englishBytes.toString()), source)).toHaveProperty('-1');
      expect(decode(JSON.parse(englishBytes.toString()))).toHaveProperty('-1');
      expect(() => decode(JSON.parse(oldGerman.toString()))).toThrow(/Part key icon/);
    }
  }, 180_000);

  const retainedCategoryPath = 'alpha/v2/old.json';

  it('retains the bytes of a published parent-key vocabulary across the wire rename', async () => {
    harness = new Harness();
    const snapshot = style('old', 'alpha00009');
    snapshot.data.keys = ['name', 'parentHash', 'parentItem'];
    const active = { ...snapshot, id: 'main', uid: 'alpha00001' };
    const input = JSON.parse(fixtureText());
    input.perks['11551321'] = {
      ...input.perks['17188252'],
      hash: 11551321,
      itemHash: 456,
      itemName: 'Owner',
      editor: { en: { main: 'Plain text', secondary: 'Plain text' } },
    };
    await harness.seed({
      input: JSON.stringify(input),
      projects: {
        alpha: project(
          'alpha',
          [active],
          [
            {
              path: retainedCategoryPath,
              uid: snapshot.uid,
              formatVersion: 2,
              snapshot: {
                ...snapshot,
                data: {
                  ...snapshot.data,
                  frameAliases: false,
                  keys: ['name', 'itemHash', 'itemName'],
                },
              },
              until: '2099-01-01T00:00:00.000Z',
            },
          ],
        ),
      },
    });
    expectOk(harness.legacyRun());
    const first = harness.siteRun();
    expectOk(first);
    const before = harness.served(retainedCategoryPath)!;
    expect(readJson(before).perks['11551321']).toMatchObject({
      parentHash: 456,
      parentItem: 'Owner',
    });
    const oldBytes = Buffer.from(
      before
        .toString()
        .replaceAll('"parentHash":', '"itemHash":')
        .replaceAll('"parentItem":', '"itemName":'),
    );
    const manifestPath = '_build/manifest.json';
    const previous = readJson(harness.served(manifestPath));
    const record = previous.files[retainedCategoryPath];
    record.sha256 = sha256(oldBytes);
    record.bytes = oldBytes.byteLength;
    delete record.markers;
    delete record.baseline;
    const deployed = join(harness.pages, 'deployments', first.deployed!);
    writeFileSync(join(deployed, retainedCategoryPath), oldBytes);
    writeFileSync(join(deployed, manifestPath), JSON.stringify(previous));

    expectOk(harness.siteRun());
    expect(harness.served(retainedCategoryPath)).toEqual(oldBytes);
    expect(readJson(harness.served(manifestPath)).files[retainedCategoryPath].outcome).toBe(
      'frozen',
    );
    expect(readJson(harness.served('alpha/v2/main.json')).perks['11551321']).toMatchObject({
      parentHash: 456,
      parentItem: 'Owner',
    });
  }, 180_000);

  it('a kept v2 URL updates through additions and last uses, and freezes on a retyped key', async () => {
    harness = new Harness();
    const snapshot = style('old', 'alpha00009');
    snapshot.data.keys = ['name', 'parentHash', 'parentItem'];
    const input = (text: string, extra: Record<string, unknown> = {}) => {
      const data = JSON.parse(fixtureText());
      data.perks['11551321'] = {
        ...data.perks['17188252'],
        hash: 11551321,
        itemHash: 456,
        ...extra,
        editor: { en: { main: text, secondary: text } },
      };
      return JSON.stringify(data);
    };
    const path = retainedCategoryPath;
    const until = '2099-01-01T00:00:00.000Z';
    await harness.seed({
      input: input('Plain text'),
      projects: {
        alpha: project(
          'alpha',
          [],
          [{ path, uid: snapshot.uid, formatVersion: 2, snapshot, until }],
        ),
      },
    });
    const publish = () => {
      expectOk(harness.legacyRun());
      expectOk(harness.siteRun());
      return {
        outcome: readJson(harness.served('_build/manifest.json')).files[path].outcome,
        text: harness.served(path)!.toString(),
      };
    };
    const first = publish();
    expect(first.text).not.toContain('"symbol"');

    // A symbol, a style, and an optional key appear for the first time.
    harness.commit('converter', {
      'liveDescriptions.json': input('<arc/> <bold Strong />', { itemName: 'Owner' }),
    });
    const added = publish();
    expect(added.outcome).toBe('built');
    for (const part of ['"symbol":"arc"', '"style":["bold"]', '"parentItem":"Owner"'])
      expect(added.text).toContain(part);

    // Their last use disappears.
    harness.commit('converter', { 'liveDescriptions.json': input('Plain again') });
    const unused = publish();
    expect(unused.outcome).toBe('built');
    expect(unused.text).toContain('Plain again');
    expect(unused.text).not.toContain('"symbol"');

    const engine = harness.wrapEngine({}, 'harness-retyped');
    engine['.exports/engine.mjs'] = `
import * as real from './real-engine.mjs';
export * from './real-engine.mjs';
export function validateV2() {}
export function compile(input, file, options) {
  const plan = real.compile(input, file, options);
  if (file.id !== 'old') return plan;
  return { ...plan, outputs: plan.outputs.map(output => {
    const parsed = JSON.parse(new TextDecoder().decode(output.bytes));
    for (const row of Object.values(parsed.perks))
      if (row.parentHash) row.parentHash = String(row.parentHash);
    return { ...output, bytes: new TextEncoder().encode(JSON.stringify(parsed)) };
  }) };
}
`;
    harness.commit('converter', engine);
    expect(publish()).toEqual({ outcome: 'frozen', text: unused.text });
  }, 180_000);

  const armorModHash = 644105;
  async function seedRetainedCategories(harness: Harness) {
    const snapshot = style('old', 'alpha00009');
    snapshot.data.categories = ['weapon-trait', 'armor-mod'];
    snapshot.data.keys = ['name', 'category'];
    const input = JSON.parse(fixtureText());
    const row = (hash: number) => ({
      ...input.perks['17188252'],
      hash,
      name: 'Fixture perk',
      editor: { en: { main: 'Plain text', secondary: 'Plain text' } },
    });
    input.perks['11551321'] = row(11551321);
    await harness.seed({
      input: JSON.stringify(input),
      projects: {
        alpha: project(
          'alpha',
          [],
          [
            {
              path: retainedCategoryPath,
              uid: snapshot.uid,
              formatVersion: 2,
              snapshot,
              until: '2099-01-01T00:00:00.000Z',
            },
          ],
        ),
      },
    });
    return () => {
      input.perks[armorModHash] = row(armorModHash);
      harness.commit('converter', { 'liveDescriptions.json': JSON.stringify(input) });
    };
  }

  it('retained rows can gain a category while a retained historical spelling still freezes', async () => {
    harness = new Harness();
    const path = retainedCategoryPath;
    const addArmorMod = await seedRetainedCategories(harness);
    const manifestPath = '_build/manifest.json';
    const manifest = () =>
      harness.servedJson<{
        files: Record<
          string,
          { sha256: string; bytes: number; markers: string[]; baseline: string[]; outcome: string }
        >;
      }>(manifestPath);
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun());
    const rows = () => readJson(harness.served(path)).perks;
    expect(rows()['11551321'].category).toBe('weapon-trait');
    expect(rows()[armorModHash]).toBeUndefined();

    addArmorMod();
    expectOk(harness.legacyRun());
    const forward = harness.siteRun();
    expectOk(forward);
    expect(manifest().files[path]!.outcome).toBe('built');
    expect(rows()[armorModHash].category).toBe('armor-mod');

    const deployed = join(harness.pages, 'deployments', forward.deployed!);
    const historical = Buffer.from(
      harness.served(path)!.toString().replace('"armor-mod"', '"armor-mod-general"'),
    );
    const prior = manifest();
    const record = prior.files[path]!;
    record.sha256 = sha256(historical);
    record.bytes = historical.byteLength;
    record.markers = record.baseline = record.markers.filter(
      (marker) => !marker.startsWith('value '),
    );
    writeFileSync(join(deployed, path), historical);
    writeFileSync(join(deployed, manifestPath), JSON.stringify(prior));
    expectOk(harness.siteRun());
    expect(manifest().files[path]!.outcome).toBe('frozen');
    expect(harness.served(path)).toEqual(historical);
  }, 180_000);

  it('freezes when a category first published after retention changes spelling', async () => {
    harness = new Harness();
    const path = retainedCategoryPath;
    const addArmorMod = await seedRetainedCategories(harness);
    const historicalEngine = harness.wrapEngine({}, 'harness-historical-category');
    historicalEngine['.exports/engine.mjs'] = `
import * as real from './real-engine.mjs';
export * from './real-engine.mjs';
export function compile(input, file, options) {
  const plan = real.compile(input, file, options);
  if (file.id !== 'old') return plan;
  return { ...plan, outputs: plan.outputs.map(output => {
    const parsed = JSON.parse(new TextDecoder().decode(output.bytes));
    for (const row of Object.values(parsed.perks))
      if (row.category === 'armor-mod') row.category = 'armor-mod-general';
    return { ...output, bytes: new TextEncoder().encode(JSON.stringify(parsed)) };
  }) };
}
`;
    const publish = () => {
      expectOk(harness.legacyRun());
      expectOk(harness.siteRun());
      return harness.servedJson<{
        files: Record<string, { markers: string[]; baseline: string[]; outcome: string }>;
      }>('_build/manifest.json').files[path]!;
    };
    const armorCategory = () => readJson(harness.served(path)).perks[armorModHash]?.category;
    const historicalMarker = 'value $.perks.*.category=armor-mod-general';

    harness.commit('converter', historicalEngine);
    const initial = publish();
    expect(initial.outcome).toBe('built');
    expect(armorCategory()).toBeUndefined();

    addArmorMod();
    const added = publish();
    expect(added.outcome).toBe('built');
    expect(armorCategory()).toBe('armor-mod-general');
    expect(added.baseline).toEqual(initial.baseline);
    expect(added.baseline).not.toContain(historicalMarker);
    expect(added.markers).toContain(historicalMarker);
    const historicalBytes = harness.served(path);

    harness.commit('converter', {
      '.exports/PIN': 'harness-forward\n',
      '.exports/engine.mjs': readFileSync(join(harness.exports, 'engine.mjs')),
    });
    const promoted = publish();
    expect(promoted.outcome).toBe('frozen');
    expect(promoted.baseline).toEqual(initial.baseline);
    expect(promoted.markers).toEqual(added.markers);
    expect(harness.served(path)).toEqual(historicalBytes);
  }, 180_000);
});
