// G-BUILD (spec section 9): failure isolation, carry budgets, project bounds, and snapshots.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildDist, Harness } from './harness.js';
import {
  builtPaths,
  edited,
  expectOk,
  fixtureText,
  legacyFile,
  plainSymbols,
  project,
  readJson,
  style,
} from './buildHelpers.js';

let harness: Harness;
beforeAll(() => buildDist(), 120_000);
afterEach(() => harness?.cleanup());

describe('build-site per-file outcomes', () => {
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
      harness.wrapEngine({ slowMs: Object.fromEntries(files.map((file) => [file.id, 2500])) }),
    );
    // The carry point counts from the start of the run, setup included: with 2.5 s builds and a
    // 4.5 s carry point, the first wave always starts (setup under 4.5 s) and the third never does.
    const carry = ['--carry-after', '4500'];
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
    // The carry point counts from the start of the run, setup included: 3.5 s leaves room for a
    // slow setup, and the 6 s timeout keeps both slots busy past it.
    harness.commit('converter', harness.wrapEngine({ hang: ['f0', 'f1'] }));
    expectOk(harness.legacyRun());
    const limits = ['--file-timeout', '6000', '--carry-after', '3500'];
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
