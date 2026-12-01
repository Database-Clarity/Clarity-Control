// G-BUILD (spec section 9) and the pin gates of spec section 3, on the dry-run harness: the same
// scripts the workflows run, against local bare repositories and a simulated Pages project.
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { markerSet, newStyleFile, outputTokens } from '../../src/index.js';
import { planRetained } from '../../../../apps/worker/src/exports.js';
import { configSchema } from '../../src/config.js';
import { buildDist, fixturesDir, Harness } from './harness.js';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const fixtureText = () => readFileSync(join(fixturesDir, 'legacy-input.json'), 'utf8');
/** The fixture input with one tooltip's English text changed (a new publish). */
const edited = (text: string, tag: string, hash = '1001') => {
  const input = JSON.parse(text);
  const perk = input.perks[hash];
  for (const part of ['main', 'secondary'] as const)
    perk.editor.en[part] = `${perk.editor.en[part]} ${tag}`;
  return JSON.stringify(input);
};

/** Perks that make clarity and braytech fail (an import only the main text exports), as in engine.test.ts. */
const failClarityBraytech = (text: string) => {
  const input = JSON.parse(text);
  const perk = (hash: number, main: string, secondary = main) => ({
    hash,
    name: `Perk ${hash}`,
    type: 'Weapon Perk',
    uploadedBy: 'test',
    lastUpload: 1,
    updateTracker: { descriptions: {} },
    editor: { en: { main, secondary } },
    inLiveDatabase: true,
    uploadToLive: true,
  });
  input.perks['60000'] = perk(60000, 'import X from 60001\nUses X');
  input.perks['60001'] = perk(60001, 'export X (\nfrom main\n)\nBody', 'Body');
  return JSON.stringify(input);
};
/** The fixture with perk 1001 (every symbol and class) reduced to plain text: a smaller vocabulary. */
const plainSymbols = (text: string) => {
  const input = JSON.parse(text);
  for (const part of ['main', 'secondary'] as const)
    input.perks['1001'].editor.en[part] = 'Plain text only';
  return JSON.stringify(input);
};
const readJson = (bytes: Uint8Array | undefined) =>
  JSON.parse(Buffer.from(bytes!).toString('utf8'));
const builtPaths = (manifest: { files: Record<string, { outcome: string }> }) =>
  Object.entries(manifest.files)
    .filter(([path, file]) => /\/v1\/f\d\.json$/.test(path) && file.outcome === 'built')
    .map(([path]) => path);

const style = (id: string, uid: string, extra: Record<string, unknown> = {}) => ({
  ...newStyleFile(id, 'structured', {
    categories: ['weapon-trait'],
    sandboxPerks: [],
    languages: ['en'],
    keys: ['name'],
    languageFiles: 'combined',
    bungieIdentical: false,
  }),
  uid,
  ...extra,
});
const project = (id: string, files: unknown[], retained?: unknown[]) => ({
  schema: 1,
  id,
  name: id.toUpperCase(),
  files,
  ...(retained ? { retained } : {}),
});
const legacyFile = (id: string, uid: string, preset: string) => ({
  id,
  uid,
  formatVersion: 1,
  preset,
});

let harness: Harness;
beforeAll(() => buildDist(), 120_000);
afterEach(() => harness?.cleanup());

const expectOk = (run: { status: number; stderr: string; stdout: string }) => {
  if (run.status !== 0) throw new Error(`exit ${run.status}\n${run.stderr}\n${run.stdout}`);
};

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
    expect(harness.served(`_build/${duringId}/engine.mjs`)).toEqual(pinnedEngine);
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

  it('one project fails or freezes while another updates; a carried file is checked by sha256', async () => {
    harness = new Harness();
    const retained = [
      {
        path: 'beta/v1/old.json',
        uid: 'beta000009',
        formatVersion: 1,
        snapshot: legacyFile('old', 'beta000009', 'clarityV2'),
        until: '2099-01-01T00:00:00.000Z',
      },
    ];
    await harness.seed({
      input: plainSymbols(fixtureText()),
      projects: {
        alpha: project('alpha', [legacyFile('cv', 'alpha00001', 'clarityV2')]),
        beta: project('beta', [legacyFile('v2b', 'beta000001', 'clarityV2')], retained),
        gamma: project('gamma', [legacyFile('v2c', 'gamma00001', 'clarityV2')]),
      },
    });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun());
    const before = {
      alpha: harness.served('alpha/v1/cv.json'),
      old: harness.served('beta/v1/old.json'),
      gamma: harness.served('gamma/v1/v2c.json'),
    };
    // New input: planted classes freeze the retained URL; alpha's build hangs (killed at the limit).
    harness.commit('converter', {
      'liveDescriptions.json': edited(fixtureText(), 'v2'),
      ...harness.wrapEngine({ hang: ['cv'] }),
    });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun({ extra: ['--file-timeout', '3000'] }));
    expect(harness.served('alpha/v1/cv.json')).toEqual(before.alpha);
    expect(harness.served('beta/v1/old.json')).toEqual(before.old);
    expect(harness.served('gamma/v1/v2c.json')).not.toEqual(before.gamma);
    const manifest = harness.servedJson<{ files: Record<string, { outcome: string }> }>(
      '_build/manifest.json',
    );
    expect(manifest.files['alpha/v1/cv.json']!.outcome).toBe('carried');
    expect(manifest.files['beta/v1/old.json']!.outcome).toBe('frozen');
    expect(manifest.files['gamma/v1/v2c.json']!.outcome).toBe('built');
    const notices =
      harness.servedJson<{ kind: string; path?: string; message: string }[]>('_build/notices.json');
    expect(notices.find((notice) => notice.path === 'alpha/v1/cv.json')?.message).toMatch(
      /Timed out/,
    );
    // A carried file whose served bytes no longer match the manifest stops the deploy.
    const canonical = readFileSync(join(harness.pages, 'canonical'), 'utf8');
    writeFileSync(
      join(harness.pages, 'deployments', canonical, 'alpha', 'v1', 'cv.json'),
      'tampered',
    );
    const tampered = harness.siteRun({ extra: ['--file-timeout', '3000'] });
    expect(tampered.status).not.toBe(0);
    expect(tampered.stderr).toMatch(/does not match the manifest sha256/);
    expect(tampered.deployed).toBeUndefined();
    expect(readFileSync(join(harness.pages, 'canonical'), 'utf8')).toBe(canonical);
  }, 180_000);

  it('a new file whose first build fails is absent (bootstrap, normal run, budget); oversized published files carry', async () => {
    harness = new Harness();
    await harness.seed({
      input: fixtureText(),
      projects: {
        alpha: project('alpha', [legacyFile('big', 'alpha00001', 'clarityV2')]),
        beta: project('beta', [style('small', 'beta000001')]),
      },
    });
    expectOk(harness.legacyRun());
    // Bootstrap with a limit only the clarityV2 file breaks: it is absent, beta deploys.
    const boot = harness.siteRun({ extra: ['--max-bytes', '4000'] });
    expectOk(boot);
    expect(boot.result).toMatchObject({ bootstrap: true });
    expect(harness.served('alpha/v1/big.json')).toBeUndefined();
    expect(harness.served('beta/v2/small.json')).toBeDefined();
    expect(harness.servedJson<{ files: unknown[] }>('alpha/index.json').files).toEqual([]);
    // A normal run without the limit publishes it; then it is oversized while beta updates: carried.
    expectOk(harness.siteRun());
    const big = harness.served('alpha/v1/big.json');
    expect(big).toBeDefined();
    const keys = {
      categories: ['weapon-trait'],
      sandboxPerks: [],
      languages: ['en'],
      keys: ['name', 'parentHash'],
      languageFiles: 'combined',
      bungieIdentical: false,
    };
    harness.commit('editor-data', {
      'exports/projects/beta.json': JSON.stringify(
        project('beta', [style('small', 'beta000001', { data: keys })]),
      ),
      'exports/projects/gamma.json': JSON.stringify(
        project('gamma', [legacyFile('big', 'gamma00001', 'clarityV2')]),
      ),
    });
    expectOk(harness.siteRun({ extra: ['--max-bytes', '4000'] }));
    expect(harness.served('alpha/v1/big.json')).toEqual(big);
    expect(harness.served('gamma/v1/big.json')).toBeUndefined(); // new and oversized: absent
    const notices = harness.servedJson<{ kind: string; path?: string }[]>('_build/notices.json');
    expect(
      notices.filter((notice) => notice.path === 'gamma/v1/big.json').map((notice) => notice.kind),
    ).toEqual(['not-published']);
    expect(
      notices.filter((notice) => notice.path === 'alpha/v1/big.json').map((notice) => notice.kind),
    ).toEqual(['build-failed']);
    // Budget exhausted (nothing may start): published files carry, new ones stay absent, legacy copies still copy.
    harness.commit('editor-data', {
      'exports/projects/delta.json': JSON.stringify(
        project('delta', [legacyFile('dim', 'delta00001', 'dim'), style('nn', 'delta00002')]),
      ),
    });
    const budget = harness.siteRun({ extra: ['--carry-after', '0'] });
    expectOk(budget);
    expect(budget.result).toMatchObject({ budgetHit: true });
    expect(harness.served('alpha/v1/big.json')).toEqual(big);
    expect(harness.served('delta/v2/nn.json')).toBeUndefined();
    const liveCommit = readJson(harness.show('export-pins', 'pins/latest.json')).liveCommit;
    expect(harness.served('delta/v1/dim.json')).toEqual(
      harness.show(liveCommit, 'descriptions/dim.json'),
    );
  }, 180_000);

  it('the budget carries the rest forward and the next run starts with the least recently built', async () => {
    harness = new Harness();
    const files = Array.from({ length: 6 }, (_, index) =>
      legacyFile(`f${index}`, `file00000${index}`, 'clarityV2'),
    );
    await harness.seed({
      input: fixtureText(),
      projects: {
        alpha: project('alpha', files.slice(0, 3)),
        beta: project('beta', files.slice(3)),
      },
    });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun());
    harness.commit(
      'converter',
      harness.wrapEngine({ slowMs: Object.fromEntries(files.map((file) => [file.id, 6000])) }),
    );
    // The carry point counts from the start of the run, setup included: with 6 s builds and a
    // 10 s carry point, the first wave always starts (setup under 10 s) and the third never does.
    const carry = ['--carry-after', '10000'];
    expectOk(harness.legacyRun());
    const first = harness.siteRun({ extra: carry });
    expectOk(first);
    expect(first.result).toMatchObject({ budgetHit: true });
    const builtFirst = builtPaths(harness.servedJson('_build/manifest.json'));
    expect(builtFirst.length).toBeGreaterThan(0);
    expect(builtFirst.length).toBeLessThan(6);
    expectOk(harness.siteRun({ extra: carry }));
    const builtSecond = builtPaths(harness.servedJson('_build/manifest.json'));
    expect(builtSecond.length).toBeGreaterThan(0);
    // The files the first run skipped go first (no starvation); only then any it rebuilt.
    const all = files.map((file, index) => `${index < 3 ? 'alpha' : 'beta'}/v1/${file.id}.json`);
    const skipped = all.filter((path) => !builtFirst.includes(path));
    expect(builtSecond.filter((path) => skipped.includes(path))).toHaveLength(
      Math.min(skipped.length, builtSecond.length),
    );
  }, 300_000);

  it('the project bound covers carried projects; published projects keep their slots', async () => {
    harness = new Harness();
    await harness.seed({
      input: fixtureText(),
      projects: {
        zzone: project('zzone', [style('s1', 'zzone00001')]),
        zztwo: project('zztwo', [style('s1', 'zztwo00001')]),
      },
    });
    expectOk(harness.legacyRun());
    const bound = ['--projects', '2'];
    expectOk(harness.siteRun({ extra: bound }));
    const projectsServed = () =>
      [
        ...new Set(
          Object.keys(
            harness.servedJson<{ files: Record<string, unknown> }>('_build/manifest.json').files,
          )
            .filter((path) => path.includes('/') && !path.startsWith('reference/'))
            .map((path) => path.split('/')[0]),
        ),
      ].sort();
    expect(projectsServed()).toEqual(['zzone', 'zztwo']);
    // Two new projects that sort first: over the bound, neither built nor served.
    harness.commit('editor-data', {
      'exports/projects/aaone.json': JSON.stringify(project('aaone', [style('s1', 'aaone00001')])),
      'exports/projects/aatwo.json': JSON.stringify(project('aatwo', [style('s1', 'aatwo00001')])),
    });
    expectOk(harness.siteRun({ extra: bound }));
    expect(projectsServed()).toEqual(['zzone', 'zztwo']);
    const overLimit = () =>
      harness
        .servedJson<{ kind: string; project?: string }[]>('_build/notices.json')
        .filter((notice) => notice.kind === 'over-limit')
        .map((notice) => notice.project)
        .sort();
    expect(overLimit()).toEqual(['aaone', 'aatwo']);
    // An invalid published config still holds its slot (its URLs are carried).
    harness.commit('editor-data', { 'exports/projects/zzone.json': '{"schema":1}' });
    expectOk(harness.siteRun({ extra: bound }));
    expect(projectsServed()).toEqual(['zzone', 'zztwo']);
    expect(overLimit()).toEqual(['aaone', 'aatwo']);
    // Removing it frees the slot for the first new project.
    harness.commit('editor-data', { 'exports/projects/zzone.json': null });
    expectOk(harness.siteRun({ extra: bound }));
    expect(projectsServed()).toEqual(['aaone', 'zztwo']);
    expect(overLimit()).toEqual(['aatwo']);
  }, 180_000);

  it('failed builds rotate behind files the budget skipped (attempt order, not build time)', async () => {
    harness = new Harness();
    const files = Array.from({ length: 6 }, (_, index) =>
      legacyFile(`f${index}`, `file00000${index}`, 'clarityV2'),
    );
    await harness.seed({
      input: fixtureText(),
      projects: {
        alpha: project('alpha', files.slice(0, 3)),
        beta: project('beta', files.slice(3)),
      },
    });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun());
    // f0 and f1 hang every run; they hold both pool slots past the carry point in the first run.
    // The carry point counts from the start of the run, setup included: 10 s leaves room for a
    // slow setup, and the 20 s timeout keeps both slots busy past it.
    harness.commit('converter', harness.wrapEngine({ hang: ['f0', 'f1'] }));
    expectOk(harness.legacyRun());
    const limits = ['--file-timeout', '20000', '--carry-after', '10000'];
    const paths = files.map((file, index) => `${index < 3 ? 'alpha' : 'beta'}/v1/${file.id}.json`);
    const attempted = () => {
      const manifest = harness.servedJson<{ builtAt: string; attempts: Record<string, string> }>(
        '_build/manifest.json',
      );
      return paths.filter((path) => manifest.attempts[path] === manifest.builtAt);
    };
    const first = harness.siteRun({ extra: limits });
    expectOk(first);
    expect(first.result).toMatchObject({ budgetHit: true });
    expect(attempted()).toEqual(paths.slice(0, 2));
    // The next run starts with the files the first one skipped, not the failures again.
    expectOk(harness.siteRun({ extra: limits }));
    expect(attempted()).toEqual(expect.arrayContaining(paths.slice(2, 4)));
  }, 300_000);

  it('a corrupt or missing manifest on a project with deployments deploys nothing; an invalid config keeps its URLs', async () => {
    harness = new Harness();
    await harness.seed({
      input: fixtureText(),
      projects: {
        alpha: project('alpha', [legacyFile('dim', 'alpha00001', 'dim')]),
        beta: project('beta', [legacyFile('crayon', 'beta000001', 'crayon')]),
      },
    });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun());
    const crayon = harness.served('beta/v1/crayon.json');
    // Invalid config: beta's URLs (and index.json) stay; alpha still deploys.
    harness.commit('editor-data', {
      'exports/projects/beta.json': '{"schema":1,"id":"beta","name":"B","files":[],"extra":true}',
    });
    expectOk(harness.siteRun());
    expect(harness.served('beta/v1/crayon.json')).toEqual(crayon);
    expect(harness.served('beta/index.json')).toBeDefined();
    const canonical = readFileSync(join(harness.pages, 'canonical'), 'utf8');
    const manifestPath = join(harness.pages, 'deployments', canonical, '_build', 'manifest.json');
    // Well-formed JSON that breaks the contract: each stops the deploy.
    const good = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const variants = [
      { manifestVersion: 1, buildId: 'invalid', files: [], snapshots: [] },
      { ...good, files: [] },
      { ...good, builtAt: undefined },
      { ...good, pinId: 'not-a-pin' },
      { ...good, snapshots: [{ ...good.snapshots[0], buildId: '0123456789abcdef' }] },
      { ...good, files: { ...good.files, 'beta/index.json': { sha256: 'x' } } },
      { ...good, attempts: [] },
    ];
    for (const variant of variants) {
      writeFileSync(manifestPath, JSON.stringify(variant));
      const run = harness.siteRun();
      expect(run.status).not.toBe(0);
      expect(run.stderr).toMatch(/manifest is malformed/);
      expect(readFileSync(join(harness.pages, 'canonical'), 'utf8')).toBe(canonical);
    }
    writeFileSync(manifestPath, '{"manifestVersion":1,');
    expect(harness.siteRun().status).not.toBe(0);
    expect(readFileSync(join(harness.pages, 'canonical'), 'utf8')).toBe(canonical);
    rmSync(manifestPath);
    expect(harness.siteRun().status).not.toBe(0);
    expect(readFileSync(join(harness.pages, 'canonical'), 'utf8')).toBe(canonical);
  }, 180_000);

  it('expired format-switch URLs are deleted; snapshots keep the last three', async () => {
    harness = new Harness();
    const retained = [
      {
        path: 'alpha/v1/old.json',
        uid: 'alpha00009',
        formatVersion: 1,
        snapshot: legacyFile('old', 'alpha00009', 'clarityV2'),
        until: '2030-01-01T00:00:00.000Z',
      },
    ];
    await harness.seed({
      input: fixtureText(),
      projects: { alpha: project('alpha', [legacyFile('dim', 'alpha00001', 'dim')], retained) },
    });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun({ extra: ['--now', '2029-12-01T00:00:00.000Z'] }));
    const old = harness.served('alpha/v1/old.json');
    expect(old).toBeDefined();
    const ids: string[] = [harness.servedJson<{ buildId: string }>('_build/status.json').buildId];
    for (const tag of ['b', 'c', 'd', 'e']) {
      harness.commit('converter', { 'liveDescriptions.json': edited(fixtureText(), tag) });
      expectOk(harness.legacyRun());
      expectOk(harness.siteRun({ extra: ['--now', '2030-02-01T00:00:00.000Z'] }));
      ids.push(harness.servedJson<{ buildId: string }>('_build/status.json').buildId);
    }
    expect(harness.served('alpha/v1/old.json')).toBeUndefined();
    const manifest = harness.servedJson<{
      files: Record<string, { outcome: string }>;
      snapshots: { buildId: string }[];
    }>('_build/manifest.json');
    expect(manifest.files['alpha/v1/old.json']).toBeUndefined();
    expect(
      harness
        .servedJson<{ files: { path: string }[] }>('alpha/index.json')
        .files.some((file) => file.path === 'alpha/v1/old.json'),
    ).toBe(false);
    expect(manifest.snapshots.map((snapshot) => snapshot.buildId)).toEqual(ids.slice(-4).reverse());
    expect(harness.served(`_build/${ids[0]}/engine.mjs`)).toBeUndefined();
    for (const id of ids.slice(-4)) expect(harness.served(`_build/${id}/input.json`)).toBeDefined();
  }, 240_000);
});
