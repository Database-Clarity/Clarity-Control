import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
const snapshot = vi.hoisted(() => ({ sha256: '', sourceCommit: 'a'.repeat(40) }));
vi.mock('../src/reportCatalogSnapshot.json', () => ({ default: snapshot }));
import { parseReportCatalog, reportCatalogEntry, reportDigest } from '../src/reports';
const items = {
  '123': { owner: 42, langs: ['en'], variant: 'enhanced' },
  '1234': { owner: 50, langs: ['de'], variant: 'override:50' },
};
const raw =
  JSON.stringify({
    v: 1,
    sourceCommit: snapshot.sourceCommit,
    generatorCommit: 'b'.repeat(40),
    items,
  }) + '\n';
beforeAll(async () => {
  snapshot.sha256 = await reportDigest(raw);
});
describe('exact-snapshot report catalog', () => {
  it('slices only the selected complete key from the validated snapshot', async () => {
    const catalog = await parseReportCatalog(raw);
    expect(catalog).toEqual({ text: raw, sourceCommit: snapshot.sourceCommit });
    expect(reportCatalogEntry(catalog, 123)).toEqual(items[123]);
    expect(reportCatalogEntry(catalog, 1234)).toEqual(items[1234]);
    expect(reportCatalogEntry(catalog, 12)).toBeNull();
  });
  it('uses the original parser for every differing upstream revision', async () => {
    const catalog = await parseReportCatalog(
      JSON.stringify({
        sourceCommit: 'c'.repeat(40),
        items: { '123': { owner: 99, langs: ['en'], variant: 'base' } },
      }),
    );
    expect(catalog).not.toHaveProperty('text');
    expect(reportCatalogEntry(catalog, 123)).toEqual({ owner: 99, langs: ['en'], variant: 'base' });
  });
  it.each([
    ['the rule is off', undefined],
    ['nothing is in English', {}],
    ['a tooltip is in English', { '123': ['de'] }],
  ])(
    'the build snapshots the list, and the Worker reads the same from it, when %s',
    async (_, english) => {
      const list = { ...(JSON.parse(raw) as object), english };
      // The publisher writes the languages before the items.
      const { items: entries, ...head } = list as typeof list & { items: unknown };
      const text = JSON.stringify({ ...head, items: entries }) + '\n';
      const root = mkdtempSync(join(tmpdir(), 'report-snapshot-'));
      try {
        for (const folder of ['scripts/reports', 'apps/worker/src'])
          mkdirSync(join(root, folder), { recursive: true });
        const script = join(root, 'scripts/reports/catalogSnapshot.mjs');
        copyFileSync('scripts/reports/catalogSnapshot.mjs', script);
        const stub = 'globalThis.fetch = async () => new Response(process.env.REPORT_LIST);';
        execFileSync(process.execPath, ['--import', `data:text/javascript,${stub}`, script], {
          env: { ...process.env, REPORT_LIST: text },
          windowsHide: true,
        });
        const path = join(root, 'apps/worker/src/reportCatalogSnapshot.json');
        const written = JSON.parse(readFileSync(path, 'utf8')) as typeof snapshot;
        expect(Object.keys(written)).toEqual(
          english ? ['sha256', 'sourceCommit', 'english'] : ['sha256', 'sourceCommit'],
        );
        const before = { ...snapshot };
        Object.assign(snapshot, { sha256: '' });
        const slow = await parseReportCatalog(text);
        Object.assign(snapshot, written);
        const fast = await parseReportCatalog(text);
        Object.assign(snapshot, before);
        delete (snapshot as { english?: unknown }).english;
        expect(fast).toHaveProperty('text');
        expect(slow).not.toHaveProperty('text');
        for (const catalog of [fast, slow]) {
          expect(catalog.english).toEqual(english);
          expect(reportCatalogEntry(catalog, 123)).toEqual(items[123]);
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
  it('rejects corrupt roots and invalid commits instead of treating them as snapshots', async () => {
    for (const text of [
      'null',
      '[]',
      '1',
      '"catalog"',
      JSON.stringify({ sourceCommit: snapshot.sourceCommit, items: null }),
      JSON.stringify({ sourceCommit: snapshot.sourceCommit, items: 'items' }),
      raw + 'x',
      JSON.stringify({ sourceCommit: 'invalid', items }),
      JSON.stringify({ sourceCommit: snapshot.sourceCommit, english: null, items }),
      JSON.stringify({ sourceCommit: snapshot.sourceCommit, english: { 123: 'de' }, items }),
      JSON.stringify({ sourceCommit: snapshot.sourceCommit, items: [] }),
    ])
      await expect(parseReportCatalog(text)).rejects.toThrow();
  });
});
