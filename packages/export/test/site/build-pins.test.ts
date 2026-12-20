// G-BUILD (spec section 9) and the pin gates of spec section 3, on the dry-run harness.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { markerSet, outputTokens } from '../../src/index.js';
import { planRetained } from '../../../../apps/worker/src/exports.js';
import { configSchema } from '../../src/config.js';
import { buildDist, Harness } from './harness.js';
import {
  edited,
  expectOk,
  failClarityBraytech,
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

describe('pins and the legacy job', () => {
  it('bootstrap waits for the first pin, then builds an empty site plus every configured file', async () => {
    harness = new Harness();
    await harness.seed({
      input: fixtureText(),
      projects: {
        reference: project('reference', [style('main', 'reserved001')]),
        alpha: project('alpha', [
          style('main', 'alpha00001', { formatVersion: 1 }),
          legacyFile('dim', 'alpha00002', 'dim'),
        ]),
      },
    });
    const waiting = harness.siteRun();
    expectOk(waiting);
    expect(waiting.result).toMatchObject({ deploy: false, reason: 'no-pin' });
    expect(waiting.deployed).toBeUndefined();

    const legacy = harness.legacyRun({
      editManifest({ inventoryItem }) {
        inventoryItem!['17188252'] = { itemTypeDisplayName: 'Weapon Perk' };
      },
    });
    expectOk(legacy);
    const live = harness.head('live');
    const pin = JSON.parse(harness.show('export-pins', `pins/${live}.json`)!.toString());
    expect(JSON.parse(harness.show('export-pins', 'pins/latest.json')!.toString())).toEqual(pin);
    expect(harness.show('export-pins', `pending/${pin.pinId}.json`)).toBeDefined();
    expect(pin.files.map((file: { outcome: string }) => file.outcome)).toEqual(
      Array(7).fill('built'),
    );
    expect(JSON.parse(harness.show(live, 'versions.json')!.toString())).toEqual({
      descriptions: 2.0626,
    });
    expect(harness.show(live, '.github/workflows/contributors.yml')).toBeDefined();

    const site = harness.siteRun();
    expectOk(site);
    expect(site.result).toMatchObject({ deploy: true, bootstrap: true, pinId: pin.pinId });
    expect(harness.served('alpha/v1/dim.json')).toEqual(
      harness.show(live, 'descriptions/dim.json'),
    );
    expect(readJson(harness.served('alpha/v2/main.json'))).toMatchObject({ format: 2 });
    expect(harness.served('alpha/v1/main.json')).toBeUndefined();
    expect(configSchema.safeParse(project('reference', [])).success).toBe(false);
    expect(harness.served('reference/v2/main.json')).toBeUndefined();
    for (const shape of ['lines', 'text']) {
      const file = harness.servedJson<{
        format: number;
        shape: string;
        perks: Record<string, unknown>;
      }>(`reference/v2/${shape}/en.json`);
      expect(file).toMatchObject({ format: 2, shape });
      expect(file.perks).toHaveProperty('-1');
      expect(Object.keys(file.perks).length).toBeGreaterThan(1);
    }
    const referencePage = harness.served('reference/index.html')!.toString();
    expect(referencePage).toContain('id="kit"');
    const typeLookup = referencePage.match(/id="reference-manifest-types">([^<]*)/);
    expect(JSON.parse(typeLookup?.[1] ?? '{}')).toEqual({ 17188252: 'Weapon Perk' });
    const manifest = harness.servedJson<{ files: Record<string, { sha256: string }> }>(
      '_build/manifest.json',
    );
    for (const path of Object.keys(manifest.files).filter((path) => path.endsWith('.html'))) {
      const markup = harness.served(path)!.toString();
      const icons = [...markup.matchAll(/<link rel="icon"[^>]+>/g)];
      const target = 'reference/kit/brand/clarity-icon.svg';
      expect(icons.map(([link]) => link)).toEqual([
        '<link rel="icon" type="image/svg+xml" href="kit/brand/clarity-icon.svg">',
      ]);
      expect(manifest.files[target]!.sha256).toBe(sha256(harness.served(target)!));
    }
    expect(harness.served('reference/partner-kit.zip')).toBeDefined();
    const index = harness.servedJson<{ files: { path: string; sha256: string }[] }>(
      'alpha/index.json',
    );
    expect(index.files.map((file) => file.path)).toEqual([
      'alpha/v2/main.json',
      'alpha/v1/dim.json',
    ]);
    const status = harness.servedJson<{
      buildId: string;
      files: Record<string, string>;
      legacy: Record<string, { sha256: string }>;
    }>('_build/status.json');
    for (const [name, hash] of Object.entries(status.files))
      expect(sha256(harness.served(`_build/${status.buildId}/${name}`)!)).toBe(hash);
    expect(status.legacy['dim.json']!.sha256).toBe(
      sha256(harness.show(live, 'descriptions/dim.json')!),
    );
    expect(harness.served('_headers')!.toString()).toContain(`/_build/${status.buildId}/*`);
  }, 120_000);

  it('a config save interleaved with a publish builds from the pin, never the converter head', async () => {
    harness = new Harness();
    await harness.seed({
      input: fixtureText(),
      projects: {
        alpha: project('alpha', [
          legacyFile('dim', 'alpha00002', 'dim'),
          legacyFile('cv', 'alpha00003', 'clarityV2'),
        ]),
      },
    });
    expectOk(harness.legacyRun());
    const pin1 = readJson(harness.show('export-pins', 'pins/latest.json'));
    expectOk(harness.siteRun());
    // A publish lands on converter with a new engine; the legacy job has not run yet; a config
    // save builds now.
    const c2 = harness.commit('converter', {
      'liveDescriptions.json': edited(fixtureText(), 'v2'),
      ...harness.wrapEngine({}, 'engine-2'),
    });
    harness.commit('editor-data', {
      'exports/projects/beta.json': JSON.stringify(
        project('beta', [legacyFile('crayon', 'beta000001', 'crayon')]),
      ),
    });
    const during = harness.siteRun();
    expectOk(during);
    expect(during.result).toMatchObject({ pinId: pin1.pinId });
    // The pinned engine, not the converter head's.
    expect(pin1.engine).toBe('harness');
    expect(harness.servedJson('_build/status.json')).toMatchObject({
      converterSha: pin1.converterSha,
      liveCommit: pin1.liveCommit,
      engine: pin1.engine,
    });
    const pinnedEngine = harness.show(pin1.converterSha, '.exports/engine.mjs');
    const duringId = harness.servedJson<{ buildId: string }>('_build/status.json').buildId;
    expect(harness.served(`_build/${duringId}/engine.mjs`)?.equals(pinnedEngine!)).toBe(true);
    expect(harness.served('beta/v1/crayon.json')).toEqual(
      harness.show(pin1.liveCommit, 'descriptions/crayon.json'),
    );
    // clarityV2 is built from the pinned input with the pinned manifest list.
    const engine = await import('../../src/index.js');
    const input1 = JSON.parse(harness.show(pin1.converterSha, 'liveDescriptions.json')!.toString());
    expect(harness.served('alpha/v1/cv.json')).toEqual(
      Buffer.from(engine.buildLegacy(input1, 'clarityV2', { identical: pin1.hashes })),
    );
    const buildId = harness.servedJson<{ buildId: string }>('_build/status.json').buildId;
    expect(readJson(harness.served(`_build/${buildId}/identical.json`))).toEqual(pin1.hashes);
    // The legacy job lands; the next config-only run catches up.
    expectOk(harness.legacyRun());
    const pin2 = readJson(harness.show('export-pins', 'pins/latest.json'));
    expect(pin2.converterSha).toBe(c2);
    expectOk(harness.siteRun());
    expect(pin2.engine).toBe('engine-2');
    expect(harness.servedJson('_build/status.json')).toMatchObject({
      pinId: pin2.pinId,
      converterSha: c2,
      engine: 'engine-2',
    });
    for (const [path, name] of [
      ['alpha/v1/dim.json', 'dim.json'],
      ['beta/v1/crayon.json', 'crayon.json'],
    ])
      expect(harness.served(path!)).toEqual(harness.show(pin2.liveCommit, `descriptions/${name}`));
    // A pin whose engine is not `.exports/PIN` at its converter SHA stops the build.
    const canonical = readFileSync(join(harness.pages, 'canonical'), 'utf8');
    const wrong = JSON.stringify({ ...pin2, engine: 'harness' });
    harness.commit('export-pins', {
      'pins/latest.json': wrong,
      [`pins/${pin2.liveCommit}.json`]: wrong,
    });
    const mismatch = harness.siteRun();
    expect(mismatch.status).not.toBe(0);
    expect(mismatch.stderr).toMatch(/is not the pinned one/);
    expect(readFileSync(join(harness.pages, 'canonical'), 'utf8')).toBe(canonical);
  }, 180_000);

  it('a crash between the live push and promotion: config-only runs use the landed record, the next legacy run promotes it', async () => {
    harness = new Harness();
    await harness.seed({
      input: fixtureText(),
      projects: { alpha: project('alpha', [legacyFile('dim', 'alpha00002', 'dim')]) },
    });
    expectOk(harness.legacyRun());
    const pin1 = readJson(harness.show('export-pins', 'pins/latest.json'));
    harness.commit('converter', { 'liveDescriptions.json': edited(fixtureText(), 'v2') });
    expectOk(harness.legacyRun());
    const live2 = harness.head('live');
    const pin2 = readJson(harness.show('export-pins', `pins/${live2}.json`));
    // Undo phase 3 as if the job died right after the live push.
    harness.commit(
      'export-pins',
      { [`pins/${live2}.json`]: null, 'pins/latest.json': JSON.stringify(pin1, null, 2) },
      'simulate crash',
    );
    const site = harness.siteRun();
    expectOk(site);
    expect(site.result).toMatchObject({ pinId: pin2.pinId, pinSource: 'pending' });
    expect(harness.served('alpha/v1/dim.json')).toEqual(
      harness.show(live2, 'descriptions/dim.json'),
    );
    // The retry (a new legacy run) promotes first, then deploys its own pin.
    harness.commit('converter', { 'liveDescriptions.json': edited(fixtureText(), 'v3') });
    const retry = harness.legacyRun();
    expectOk(retry);
    expect(String(retry.result?.notices)).toContain(`Promoted pin ${pin2.pinId}`);
    expect(readJson(harness.show('export-pins', `pins/${live2}.json`))).toEqual(pin2);
    const live3 = harness.head('live');
    expect(readJson(harness.show('export-pins', 'pins/latest.json')).liveCommit).toBe(live3);
    expectOk(harness.siteRun());
    expect(harness.served('alpha/v1/dim.json')).toEqual(
      harness.show(live3, 'descriptions/dim.json'),
    );
    // A pending record whose deploy never landed is ignored.
    const zero = '0'.repeat(40);
    harness.commit('export-pins', {
      [`pending/${zero}-9-1.json`]: JSON.stringify({
        ...pin2,
        pinId: `${zero}-9-1`,
        converterSha: zero,
      }),
    });
    const after = harness.siteRun();
    expectOk(after);
    expect(after.result).toMatchObject({
      pinSource: 'promoted',
      pinId: readJson(harness.show('export-pins', 'pins/latest.json')).pinId,
    });
  }, 180_000);

  it('a rerun of the same converter SHA with a changed manifest is a new pin, and a failed manifest fetch writes none', async () => {
    harness = new Harness();
    const c1 = await harness.seed({
      input: fixtureText(),
      projects: { alpha: project('alpha', [legacyFile('crayon', 'alpha00002', 'crayon')]) },
    });
    expectOk(harness.legacyRun({ runId: '500', attempt: '1' }));
    const first = readJson(harness.show('export-pins', 'pins/latest.json'));
    const versionsBefore = readJson(harness.show('live', 'versions.json'));
    const failed = harness.legacyRun({ runId: '501', manifest: 'fail' });
    expectOk(failed);
    expect(failed.result?.outcome).toBe('manifest failed: nothing deployed');
    expect(readJson(harness.show('live', 'versions.json'))).toEqual(versionsBefore);
    expect(readJson(harness.show('export-pins', 'pins/latest.json'))).toEqual(first);
    // A config save after the failed fetch still builds from the last pin.
    harness.commit('editor-data', {
      'exports/projects/beta.json': JSON.stringify(
        project('beta', [legacyFile('dim', 'beta000001', 'dim')]),
      ),
    });
    const site = harness.siteRun();
    expectOk(site);
    expect(site.result).toMatchObject({ pinId: first.pinId });
    expectOk(harness.legacyRun({ runId: '500', attempt: '2', manifest: 'changed' }));
    const second = readJson(harness.show('export-pins', 'pins/latest.json'));
    expect(second.converterSha).toBe(c1);
    expect(first.pinId).toBe(`${c1}-500-1`);
    expect(second.pinId).toBe(`${c1}-500-2`);
    expect(second.manifestVersion).toBe('v-changed');
    expect(readJson(harness.show('export-pins', `pins/${first.liveCommit}.json`))).toEqual(first);
  }, 180_000);

  it('does not seed new legacy URLs with frozen pre-gate bytes', async () => {
    harness = new Harness();
    const prior = { id: 'prior', uid: 'alpha00001', formatVersion: 1, preset: 'crayon' } as const;
    const input = JSON.parse(fixtureText());
    const hash = '3005';
    const text = 'Reduces the cooldown of your grenade.';
    input.perks[hash].editor.en = { main: text, secondary: text };
    await harness.seed({
      input: JSON.stringify(input),
      projects: { alpha: project('alpha', [prior]) },
    });
    const oldEngine = harness.wrapEngine({}, 'pre-gate-engine');
    oldEngine['.exports/engine.mjs'] = `export * from './real-engine.mjs';
export const retainedLegacyIncludesBungieIdentical = undefined;
`;
    harness.commit('converter', oldEngine);
    expectOk(harness.legacyRun({ runId: '606' }));
    expectOk(harness.siteRun());
    const oldBytes = harness.served('alpha/v1/prior.json')!;
    expect(readJson(oldBytes)).toHaveProperty(hash);
    const vocabulary = markerSet(readJson(oldBytes), outputTokens(prior));

    harness.commit('converter', {
      '.exports/engine.mjs': readFileSync(join(harness.exports, 'engine.mjs')),
      '.exports/PIN': readFileSync(join(harness.exports, 'PIN')),
    });
    const upcoming = configSchema.parse(
      project('beta', [legacyFile('retiring', 'beta000001', 'crayon')]),
    );
    const removed = configSchema.parse(project('beta', []));
    const retained = planRetained(upcoming, removed, new Date('2026-12-01T00:00:00Z'));
    expect(retained.problems).toEqual([]);
    harness.commit('editor-data', {
      'exports/projects/beta.json': JSON.stringify({ ...removed, retained: retained.retained }),
      'exports/projects/gamma.json': JSON.stringify(
        project('gamma', [legacyFile('new', 'gamma00001', 'crayon')]),
      ),
    });
    const editManifest = (manifest: Record<string, Record<string, unknown>>) => {
      manifest.inventoryItem[hash] = { displayProperties: { description: text } };
    };
    expectOk(
      harness.legacyRun({
        runId: '606',
        attempt: '2',
        editManifest,
        vocab: { crayon: vocabulary },
      }),
    );
    const pin = readJson(harness.show('export-pins', 'pins/latest.json'));
    expect(pin.hashes).toContain(Number(hash));
    expect(pin.files.find((file: { name: string }) => file.name === 'crayon.json')).toMatchObject({
      outcome: 'frozen',
    });
    expectOk(harness.siteRun({ extra: ['--now', '2026-12-02T00:00:00Z'] }));
    const manifest = harness.servedJson<{
      files: Record<string, { omitsBungieIdentical?: boolean }>;
    }>('_build/manifest.json');
    expect(harness.served('alpha/v1/prior.json')).toEqual(oldBytes);
    expect(manifest.files['alpha/v1/prior.json']?.omitsBungieIdentical).toBeUndefined();
    for (const path of ['beta/v1/retiring.json', 'gamma/v1/new.json']) {
      expect(harness.served(path), path).toBeUndefined();
      expect(manifest.files[path], path).toBeUndefined();
    }
  }, 180_000);

  it('a set bonus with Bungie sandbox perk text is left out like other Bungie-identical text', async () => {
    harness = new Harness();
    const active = style('main', 'alpha00001');
    active.data.categories = ['armor-set-bonus'];
    active.data.bungieIdentical = true;
    const split = {
      ...style('split', 'alpha00005'),
      data: { ...active.data, languages: ['en', 'de'], languageFiles: 'perLanguage' },
    };
    const until = '2099-01-01T00:00:00.000Z';
    const cataloguedSetBonus = '17188252';
    const cataloguedText = 'Catalogued set bonus text.';
    const input = JSON.parse(fixtureText());
    input.perks[cataloguedSetBonus].editor.en = { main: cataloguedText, secondary: cataloguedText };
    // Keep the output vocabulary present even after the matching row is removed.
    const differentText = 'Different set bonus text.';
    input.perks['109046536'] = {
      ...input.perks[cataloguedSetBonus],
      hash: 109046536,
      editor: { en: { main: differentText, secondary: differentText } },
    };
    const historical = configSchema.parse(
      project(
        'beta',
        [],
        [
          {
            path: 'beta/v2/old.json',
            uid: 'alpha00003',
            formatVersion: 2,
            snapshot: { ...active, id: 'old', uid: 'alpha00003' },
            until,
          },
          {
            path: 'beta/v1/oldcrayon.json',
            uid: 'alpha00004',
            formatVersion: 1,
            snapshot: legacyFile('oldcrayon', 'alpha00004', 'crayon'),
            until,
          },
        ],
      ),
    );
    const current = configSchema.parse(
      project('alpha', [active, legacyFile('crayon', 'alpha00002', 'crayon'), split]),
    );
    await harness.seed({ input: JSON.stringify(input), projects: { beta: historical } });
    // Real set bonuses are no inventory items: their Bungie text is in the sandbox perk table.
    const setBonus = '17188254';
    const noItem = (manifest: Record<string, Record<string, unknown>>) => {
      delete manifest.inventoryItem[setBonus];
    };
    const files = () => ({
      dim: readJson(harness.show('live', 'descriptions/dim.json')),
      crayon: readJson(harness.show('live', 'descriptions/crayon.json')),
    });
    // The historical site used its saved flags before the active-output gate existed.
    const historicalEngine = harness.wrapEngine({}, 'historical-engine');
    historicalEngine['.exports/engine.mjs'] = `export * from './real-engine.mjs';
import { compile as currentCompile } from './real-engine.mjs';
export const retainedLegacyIncludesBungieIdentical = undefined;
export const compile = (input, file, options) => currentCompile(input, file, { ...options, retained: true });
`;
    harness.commit('converter', historicalEngine);
    expectOk(
      harness.legacyRun({
        runId: '600',
        editManifest: (manifest) => {
          noItem(manifest);
          manifest.sandboxPerk = {
            [cataloguedSetBonus]: { displayProperties: { description: cataloguedText } },
          };
        },
      }),
    );
    expect(files().dim).toHaveProperty(setBonus);
    expectOk(harness.siteRun());

    harness.commit('converter', {
      '.exports/engine.mjs': readFileSync(join(harness.exports, 'engine.mjs')),
      '.exports/PIN': readFileSync(join(harness.exports, 'PIN')),
    });
    harness.commit('editor-data', { 'exports/projects/alpha.json': JSON.stringify(current) });
    expectOk(
      harness.legacyRun({
        runId: '600',
        attempt: '2',
        manifest: 'changed',
        editManifest: (manifest) => {
          noItem(manifest);
          manifest.sandboxPerk = {
            [setBonus]: { displayProperties: { description: 'Same as Bungie.' } },
            [cataloguedSetBonus]: { displayProperties: { description: cataloguedText } },
          };
        },
      }),
    );
    const { dim, crayon } = files();
    expect(dim).not.toHaveProperty(setBonus);
    expect(dim).not.toHaveProperty(cataloguedSetBonus);
    expect(dim).not.toHaveProperty('17188253');
    expect(crayon).not.toHaveProperty(setBonus);
    const site = harness.siteRun();
    expectOk(site);
    expect(harness.served('alpha/v1/crayon.json')).toEqual(
      harness.show('live', 'descriptions/crayon.json'),
    );
    expect(harness.servedJson('beta/v1/oldcrayon.json')).toHaveProperty(cataloguedSetBonus);
    expect(harness.servedJson('alpha/v2/main.json').perks).not.toHaveProperty(cataloguedSetBonus);
    expect(harness.servedJson('beta/v2/old.json').perks).toHaveProperty(cataloguedSetBonus);
    expect(harness.servedJson(`_build/${site.result!.buildId}/input.json`)).toHaveProperty(
      `perks.${setBonus}`,
    );

    const renamed = {
      ...current,
      files: current.files.map((file) => {
        if (file.id !== 'split' || !('data' in file)) return { ...file, id: `${file.id}-next` };
        return {
          ...file,
          data: { ...file.data, languages: file.data.languages.filter((lang) => lang === 'en') },
        };
      }),
    };
    const unserved = configSchema.parse({
      ...historical,
      files: [{ ...active, id: 'unserved', uid: 'alpha00006' }],
    });
    const now = new Date('2026-12-01T00:00:00Z');
    const planned = planRetained(current, renamed, now);
    const neverServed = planRetained(unserved, historical, now);
    expect(planned.problems).toEqual([]);
    expect(neverServed.problems).toEqual([]);
    harness.commit('editor-data', {
      'exports/projects/alpha.json': JSON.stringify({ ...renamed, retained: planned.retained }),
      'exports/projects/beta.json': JSON.stringify({
        ...historical,
        retained: neverServed.retained,
      }),
    });
    expectOk(harness.siteRun({ extra: ['--now', '2026-12-02T00:00:00Z'] }));
    const manifest = harness.servedJson<{ files: Record<string, { outcome: string }> }>(
      '_build/manifest.json',
    );
    const selected = (path: string) => {
      expect(manifest.files[path]?.outcome, path).toBe('built');
      const file = harness.servedJson<Record<string, unknown> & { perks?: object }>(path);
      return Object.hasOwn(file.perks ?? file, cataloguedSetBonus);
    };
    expect({
      renamedLegacy: selected('alpha/v1/crayon.json'),
      renamedV2: selected('alpha/v2/main.json'),
      oldLegacy: selected('beta/v1/oldcrayon.json'),
      oldV2: selected('beta/v2/old.json'),
      unserved: selected('beta/v2/unserved.json'),
      removedLanguage: selected('alpha/v2/split/de.json'),
    }).toEqual({
      renamedLegacy: false,
      renamedV2: false,
      oldLegacy: true,
      oldV2: true,
      unserved: false,
      removedLanguage: false,
    });
  }, 180_000);

  it('reverse-order legacy runs never restore older files or versions.json', async () => {
    harness = new Harness();
    await harness.seed({ input: fixtureText() });
    expectOk(harness.legacyRun());
    harness.commit('converter', { 'liveDescriptions.json': edited(fixtureText(), 'A') });
    const runA = harness.legacyCheckouts(); // run A starts (older input)
    harness.commit('converter', { 'liveDescriptions.json': edited(fixtureText(), 'B') });
    const runB = harness.legacyCheckouts();
    expectOk(harness.legacyRun({ checkouts: runB })); // B finishes first
    const liveB = harness.head('live');
    const versionsB = readJson(harness.show(liveB, 'versions.json'));
    const lateA = harness.legacyRun({ checkouts: runA }); // A's live checkout predates B's push
    expect(lateA.status).not.toBe(0);
    expect(harness.head('live')).toBe(liveB);
    // A run holding the old converter checkout but a fresh live checkout: the stale guard.
    const staleA = harness.legacyRun({
      checkouts: { ...harness.legacyCheckouts(), converter: runA.converter },
    });
    expectOk(staleA);
    expect(staleA.result?.outcome).toBe('stale: nothing deployed');
    expect(harness.head('live')).toBe(liveB);
    expect(readJson(harness.show('live', 'versions.json'))).toEqual(versionsB);
    expect(readJson(harness.show('export-pins', 'pins/latest.json')).liveCommit).toBe(liveB);
  }, 180_000);

  it('one failed and one frozen legacy file while a third updates; site copies stay byte-equal to the old URLs', async () => {
    harness = new Harness();
    await harness.seed({
      input: plainSymbols(fixtureText()),
      projects: {
        alpha: project('alpha', [
          legacyFile('clarity', 'alpha00001', 'clarity'),
          legacyFile('dim', 'alpha00002', 'dim'),
          legacyFile('foundry', 'alpha00003', 'foundry'),
        ]),
      },
    });
    expectOk(harness.legacyRun());
    const live1 = harness.head('live');
    // Vocabulary baseline captured by the one-off job (spec section 5).
    const vocabPath = join(harness.root, 'legacy-vocab.json');
    const manifestPath = join(harness.root, 'manifest-ok.json');
    expectOk(
      harness.node('legacy-job.mjs', [
        'vocab',
        '--converter',
        harness.checkout('converter'),
        '--out',
        vocabPath,
        '--manifest-file',
        manifestPath,
      ]),
    );
    const vocab = JSON.parse(readFileSync(vocabPath, 'utf8')).presets;
    // New input: planted classes (perk 1001's symbols), a clarity/braytech failure, and a text edit.
    harness.commit('converter', {
      'liveDescriptions.json': failClarityBraytech(edited(fixtureText(), 'v2')),
    });
    expectOk(harness.legacyRun({ vocab: { dim: vocab.dim } }));
    const live2 = harness.head('live');
    const pin = readJson(harness.show('export-pins', 'pins/latest.json'));
    const outcome = Object.fromEntries(
      pin.files.map((file: { name: string; outcome: string }) => [file.name, file.outcome]),
    );
    expect(outcome).toMatchObject({
      'clarity.json': 'carried',
      'braytech.json': 'carried',
      'dim.json': 'frozen',
      'foundry.json': 'built',
    });
    for (const name of ['clarity.json', 'braytech.json', 'dim.json'])
      expect(harness.show(live2, `descriptions/${name}`)).toEqual(
        harness.show(live1, `descriptions/${name}`),
      );
    expect(harness.show(live2, 'descriptions/foundry.json')).not.toEqual(
      harness.show(live1, 'descriptions/foundry.json'),
    );
    // Config-only run: copies equal the old URLs (never rebuilt, repaired, or unfrozen).
    harness.commit('editor-data', {
      'exports/projects/beta.json': JSON.stringify(
        project('beta', [legacyFile('dim', 'beta000001', 'dim')]),
      ),
    });
    expectOk(harness.siteRun());
    for (const [path, name] of [
      ['alpha/v1/clarity.json', 'clarity.json'],
      ['alpha/v1/dim.json', 'dim.json'],
      ['alpha/v1/foundry.json', 'foundry.json'],
      ['beta/v1/dim.json', 'dim.json'],
    ])
      expect(harness.served(path!)).toEqual(harness.show(live2, `descriptions/${name}`));
    const status = harness.servedJson<{ legacy: Record<string, { outcome: string }> }>(
      '_build/status.json',
    );
    expect(status.legacy['dim.json']!.outcome).toBe('frozen');
    const index = harness.servedJson<{
      files: { path: string; status: string }[];
      notices: { kind: string }[];
    }>('alpha/index.json');
    expect(index.files.find((file) => file.path === 'alpha/v1/dim.json')?.status).toBe('frozen');
    expect(index.notices.map((notice) => notice.kind)).toEqual(
      expect.arrayContaining(['frozen', 'carried-forward']),
    );
  }, 180_000);
});

it('a published perk Bungie removed keeps its row in the configured files until it leaves the input', async () => {
  harness = new Harness();
  const input = JSON.parse(fixtureText());
  const catalog = {
    categories: ['weapon-trait'],
    sandboxPerks: ['weapon-trait'],
    languages: ['en', 'de'],
    keys: ['name', 'category'],
    bungieIdentical: false,
  };
  const file = (id: string, uid: string, languageFiles: string) => {
    const { data, ...rest } = style(id, uid);
    return { ...rest, data: { ...data, ...catalog, languageFiles } };
  };
  await harness.seed({
    input: fixtureText(),
    projects: {
      alpha: project('alpha', [
        file('main', 'alpha00001', 'combined'),
        file('split', 'alpha00002', 'perLanguage'),
      ]),
    },
  });
  const items = JSON.parse(
    harness.show(harness.generatorSha, 'templates/v2/items.json', harness.generator)!.toString(),
  );
  const owner = String(input.perks['2004'].aliasOf);
  const lost = ['1010', '1003', '2003', owner];
  for (const hash of lost)
    items[hash] = { hash: Number(hash), name: hash, icon: '', categoryId: 'weapon-trait' };
  const pinItems = (message: string) => {
    const generatorSha = harness.commit(
      'v2',
      { 'templates/v2/items.json': JSON.stringify(items) },
      message,
      harness.generator,
    );
    harness.commit('converter', { '.exports/config.json': JSON.stringify({ generatorSha }) });
  };
  pinItems('Items');
  expectOk(harness.legacyRun());
  expectOk(harness.siteRun());
  const files = ['main', 'split/en', 'split/de'].map((name) => `alpha/v2/${name}.json`);
  const before = files.map((path) => harness.served(path)!.toString());
  const rows = [...lost, '2004'];
  for (const file of before)
    expect(Object.keys(JSON.parse(file).perks)).toEqual(expect.arrayContaining(rows));

  // Game updates, each without one more of them, then a publish with the last item list.
  for (const hash of lost) {
    delete items[hash];
    pinItems('Game update');
  }
  expectOk(harness.legacyRun());
  expectOk(harness.siteRun());
  expect(files.map((path) => harness.served(path)!.toString())).toEqual(before);

  // Its published removal takes it out of every file.
  for (const [hash, row] of Object.entries<{ aliasOf?: number }>(input.perks))
    if (rows.includes(hash) || rows.includes(String(row.aliasOf))) delete input.perks[hash];
  harness.commit('converter', { 'liveDescriptions.json': JSON.stringify(input) });
  expectOk(harness.legacyRun());
  expectOk(harness.siteRun());
  for (const path of files) {
    const { perks } = harness.servedJson<{ perks: object }>(path);
    for (const hash of rows) expect(perks).not.toHaveProperty(hash);
  }
}, 120_000);
