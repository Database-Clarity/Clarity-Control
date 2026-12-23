// Automatic retries of a failed build (main.yml started by the editor's Worker).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  edited,
  expectOk,
  fixtureText,
  legacyFile,
  project,
  readJson,
  style,
} from './buildHelpers.js';
import { buildDist, git, Harness } from './harness.js';

let harness: Harness;
beforeAll(() => buildDist(), 120_000);
afterEach(() => harness?.cleanup());

/** Every file of the `live` deployment, byte for byte. */
const liveFiles = () => {
  const pin = readJson(harness.show('export-pins', 'pins/latest.json'));
  expect(pin.files).toHaveLength(7);
  return Object.fromEntries(
    [
      ...pin.files.map((file: { name: string }) => `descriptions/${file.name}`),
      'versions.json',
    ].map((path) => [path, harness.show('live', path)!.toString('base64')]),
  );
};
const seed = () =>
  harness.seed({
    input: fixtureText(),
    projects: { alpha: project('alpha', [legacyFile('dim', 'alpha00002', 'dim')]) },
  });

describe('a Bungie outage', () => {
  it('keeps every file, fails the run, and the retry builds exactly what the publish would have', async () => {
    harness = new Harness();
    await seed();
    expectOk(harness.legacyRun());
    const before = liveFiles();
    const c2 = harness.commit('converter', {
      'liveDescriptions.json': edited(fixtureText(), 'v2'),
    });
    const output = join(harness.root, 'output.txt');
    writeFileSync(output, '');
    const outage = harness.legacyRun({ manifest: 'fail', env: { GITHUB_OUTPUT: output } });
    expectOk(outage);
    expect(outage.result?.outcome).toBe('manifest failed: nothing deployed');
    // The workflow's next step reads this and ends the run as failed.
    expect(readFileSync(output, 'utf8')).toBe('bungie=failed\n');
    expect(liveFiles()).toEqual(before);

    // Still down, then back.
    expectOk(harness.legacyRun({ manifest: 'fail', retry: true }));
    expect(liveFiles()).toEqual(before);
    const live = harness.head('live');
    expectOk(harness.legacyRun({ retry: true }));
    const retried = liveFiles();
    const pin = readJson(harness.show('export-pins', 'pins/latest.json'));
    expect(pin).toMatchObject({ converterSha: c2, liveCommit: harness.head('live') });
    expectOk(harness.siteRun());
    expect(harness.servedJson('_build/status.json')).toMatchObject({ pinId: pin.pinId });
    expect(harness.served('alpha/v1/dim.json')!.toString('base64')).toBe(
      retried['descriptions/dim.json'],
    );
    // The same bytes an ordinary build of that publish gives.
    git(harness.lcd, ['update-ref', 'refs/heads/live', live]);
    git(harness.lcd, ['update-ref', 'refs/heads/export-pins', 'refs/heads/export-pins~2']);
    expectOk(harness.legacyRun());
    expect(liveFiles()).toEqual(retried);
  }, 180_000);

  it('a retry overtaken by a newer publish deploys nothing', async () => {
    harness = new Harness();
    await seed();
    expectOk(harness.legacyRun());
    harness.commit('converter', { 'liveDescriptions.json': edited(fixtureText(), 'v2') });
    expectOk(harness.legacyRun({ manifest: 'fail' }));
    // The retry checked out that commit; a newer publish is built first.
    const converter = harness.checkout('converter');
    const c3 = harness.commit('converter', {
      'liveDescriptions.json': edited(fixtureText(), 'v3'),
    });
    expectOk(harness.legacyRun());
    const newest = harness.head('live');
    const late = harness.legacyRun({
      retry: true,
      checkouts: { ...harness.legacyCheckouts(), converter },
    });
    expectOk(late);
    expect(late.result?.outcome).toBe('stale: nothing deployed');
    expect(harness.head('live')).toBe(newest);
    expect(readJson(harness.show('export-pins', 'pins/latest.json')).converterSha).toBe(c3);
  }, 180_000);
});

describe('a retry with nothing to build', () => {
  it('leaves live, versions.json, and the pin alone, even after an engine-only install', async () => {
    harness = new Harness();
    await seed();
    expectOk(harness.legacyRun());
    const heads = ['live', 'export-pins'].map((branch) => harness.head(branch));
    const files = liveFiles();
    const again = harness.legacyRun({ retry: true, manifest: 'changed' });
    expectOk(again);
    expect(again.result?.outcome).toBe('already built: nothing deployed');
    harness.commit('converter', harness.wrapEngine({}, 'installed-later'));
    expect(harness.legacyRun({ retry: true }).result?.outcome).toBe(
      'already built: nothing deployed',
    );
    expect(['live', 'export-pins'].map((branch) => harness.head(branch))).toEqual(heads);
    expect(liveFiles()).toEqual(files);
  }, 180_000);
});

describe('v2 files that failed', () => {
  type Notice = { path?: string; failed?: { since: string; run?: string; retry: boolean } };
  const failed = () =>
    Object.fromEntries(
      harness
        .servedJson<Notice[]>('_build/notices.json')
        .filter((notice) => notice.failed)
        .map((notice) => [notice.path, notice.failed]),
    );
  it('say since when, which run, and whether a retry can help, until they build', async () => {
    harness = new Harness();
    await harness.seed({
      input: fixtureText(),
      projects: {
        alpha: project('alpha', [style('good', 'alpha00001'), style('slow', 'alpha00002')]),
      },
    });
    expectOk(harness.legacyRun());
    expectOk(harness.siteRun());
    // A site without failures carries no new field.
    expect(failed()).toEqual({});
    const good = harness.served('alpha/v2/good.json');
    const slow = harness.served('alpha/v2/slow.json');

    harness.commit('converter', harness.wrapEngine({ hang: ['slow'] }, 'hangs'));
    expectOk(harness.legacyRun());
    const extra = ['--file-timeout', '4000'];
    const first = '2026-12-20T10:00:00.000Z';
    expectOk(harness.siteRun({ extra: [...extra, '--now', first], env: { GITHUB_RUN_ID: '71' } }));
    expect(failed()).toEqual({ 'alpha/v2/slow.json': { since: first, run: '71', retry: true } });
    expect(harness.served('alpha/v2/slow.json')).toEqual(slow);
    // A retry that fails too keeps the time it began.
    expectOk(
      harness.siteRun({
        extra: [...extra, '--now', '2026-12-20T11:00:00.000Z'],
        env: { GITHUB_RUN_ID: '72' },
      }),
    );
    expect(failed()).toEqual({ 'alpha/v2/slow.json': { since: first, run: '72', retry: true } });
    expect(harness.served('alpha/v2/good.json')).toEqual(good);

    // A broken config cannot be helped by a retry.
    harness.commit('converter', harness.wrapEngine({}, 'works'));
    expectOk(harness.legacyRun());
    harness.commit('editor-data', { 'exports/projects/alpha.json': '{' });
    expectOk(harness.siteRun());
    expect(failed()).toMatchObject({
      'alpha/v2/good.json': { retry: false },
      'alpha/v2/slow.json': { retry: false },
    });
  }, 240_000);
});
