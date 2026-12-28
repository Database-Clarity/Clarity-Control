// G-PREVIEW (spec section 9), in Node: the preview loads a snapshot exactly as the worker does
// (status -> files -> sha256 -> engine imported from its verified source text) and its builds
// equal build-site's (the same engine text, `compile(JSON.parse(input), file, { catalog,
// identical })`) byte for byte, for every style and 20 seeded random configs. A sample equals the
// whole build's entry. A mismatched snapshot or live file is refused.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { parseMarkup, showcaseText } from '@clarity/core';
import { deployedLegacyPresets, legacyPresets, newStyleFile, styles } from '@clarity/export';
import type { ExportFile } from '@clarity/export/config';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  entriesOf,
  loadSnapshot,
  Preview,
  SnapshotMismatch,
  type Engine,
  type PreviewIo,
} from './previewCore';
import type { BuildStatus } from './site';
import { randomFiles } from './testConfigs';
import { lastEdit, outputRows, rowKeys } from './output';

const root = new URL('../../../../../', import.meta.url);
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const site = 'https://site.test';
const liveRaw = 'https://raw.test/live';

let engineText: string;
let files: Record<string, Uint8Array>;
let status: BuildStatus;
let served: Map<string, Uint8Array>;
let nodeEngine: Engine;
let input: unknown;
let catalog: { items: Record<string, { categoryId: string }>; categories: { id: string }[] };
let identical: number[];

const io = (): PreviewIo => ({
  async fetch(url) {
    const bytes = served.get(url);
    return bytes ? new Response(bytes as BodyInit) : new Response('missing', { status: 404 });
  },
  importEngine: (source) =>
    import(
      `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
    ) as Promise<Engine>,
  sha256: async (bytes) => sha(bytes),
  gzipSize: async () => null,
});

it('keeps the original symbol key in verified historical export previews', () => {
  const old = {
    format: 2,
    shape: 'lines',
    languages: ['en'],
    descriptions: [{ en: [{ parts: [{ icon: 'arc' }] }] }],
    perks: { 100: { description: 0, references: [101] }, 101: { description: 0 } },
  };
  expect(() => entriesOf(nodeEngine, Buffer.from(JSON.stringify(old)))).toThrow(/Part key icon/);
  expect(entriesOf(nodeEngine, Buffer.from(JSON.stringify(old)), true)[100]).toEqual({
    hash: 100,
    references: [101],
    descriptions: old.descriptions[0],
  });
  const held = { ...old, perks: { ...old.perks, 100: { ...old.perks[100], related: [] } } };
  expect(() => entriesOf(nodeEngine, Buffer.from(JSON.stringify(held)), true)).toThrow(
    /different format v2 contract/,
  );
});

it('keeps verified historical parent names and previews with an older engine’s choices', async () => {
  const old = {
    format: 2,
    shape: 'text',
    languages: ['en'],
    descriptions: [{ en: 'Preview' }],
    perks: { 100: { description: 0, itemHash: 401, itemName: 'Owner' } },
  };
  const bytes = Buffer.from(JSON.stringify(old));
  expect(() => entriesOf(nodeEngine, bytes)).toThrow(/parent keys/);
  expect(entriesOf(nodeEngine, bytes, true)[100]).toMatchObject({
    itemHash: 401,
    itemName: 'Owner',
  });
  const snapshot = await loadSnapshot(io(), site, status);
  const engine: Engine = {
    ...snapshot.engine,
    itemKeys: ['name', 'itemHash', 'itemName'],
    compile: (input, file, options) => {
      expect(file).toMatchObject({
        data: {
          frameAliases: true,
          keys: ['itemHash', 'itemName'],
        },
      });
      return snapshot.engine.compile(input, file, options);
    },
  };
  const file = newStyleFile('older', 'plain');
  file.data.keys = ['parentHash', 'parentItem'];
  const preview = new Preview(io(), { ...snapshot, engine }, { site, liveRaw });
  await expect(preview.build(file)).resolves.toMatchObject({ legacy: false });
});

beforeAll(async () => {
  // The engine bundle exactly as packages/export/build.mjs makes dist/engine.mjs.
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('packages/export/src/index.ts', root))],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    legalComments: 'inline',
    logLevel: 'silent',
  });
  engineText = bundle.outputFiles[0]!.text;
  nodeEngine = (await io().importEngine(engineText)) as Engine;
  const inputBytes = readFileSync(new URL('packages/core/test/fixtures/live.json', root));
  catalog = JSON.parse(
    gunzipSync(
      readFileSync(new URL('packages/export/test/fixtures/catalog-c3fed8c.json.gz', root)),
    ).toString('utf8'),
  );
  identical = JSON.parse(
    readFileSync(new URL('packages/export/test/fixtures/legacy-identical.json', root), 'utf8'),
  ).live;
  input = JSON.parse(inputBytes.toString('utf8'));
  const encoder = new TextEncoder();
  files = {
    'engine.mjs': encoder.encode(engineText),
    'input.json': new Uint8Array(inputBytes),
    'identical.json': encoder.encode(JSON.stringify(identical)),
    'catalog.json': encoder.encode(JSON.stringify(catalog)),
  };
  const buildId = sha(Object.values(files).map(sha).join('\n')).slice(0, 16);
  const legacy: BuildStatus['legacy'] = {};
  served = new Map();
  for (const [name, bytes] of Object.entries(files))
    served.set(`${site}/_build/${buildId}/${name}`, bytes);
  for (const preset of deployedLegacyPresets) {
    const bytes = nodeEngine.compile(
      input as never,
      { id: 'x1', formatVersion: 1, preset },
      {
        catalog,
        identical,
      },
    ).bytes;
    legacy[`${preset}.json`] = { sha256: sha(bytes), outcome: 'built' };
    served.set(`${liveRaw}/${'c'.repeat(40)}/descriptions/${preset}.json`, bytes);
  }
  status = {
    buildId,
    builtAt: '2026-11-11T18:00:00.000Z',
    files: Object.fromEntries(
      Object.entries(files).map(([name, bytes]) => [name, sha(bytes)]),
    ) as BuildStatus['files'],
    engine: 'test',
    converterSha: 'd'.repeat(40),
    pinId: 'pin',
    liveCommit: 'c'.repeat(40),
    legacy,
  };
}, 120_000);

/** build-site's per-file build (pool.ts): the same engine, the parsed snapshot files. */
const siteBuild = (file: ExportFile) =>
  sha(nodeEngine.compile(input as never, file, { catalog, identical }).bytes);

describe('G-PREVIEW', () => {
  it('derives options from the verified engine and adapts glyph rules for an older pin', async () => {
    const snapshot = await loadSnapshot(io(), site, status);
    const file = newStyleFile('sample', 'markdown');
    const stored = { mode: 'replace', text: 'AB', legacySplit: 1 } as const;
    file.format.symbols.arc = stored;
    expect(new Preview(io(), snapshot, { site, liveRaw }).options()).toEqual(
      snapshot.engine.categoryAvailability?.(snapshot.catalog, snapshot.input.perks),
    );
    const old = new Preview(
      io(),
      {
        ...snapshot,
        engine: {
          ...snapshot.engine,
          isGlyphSymbol: undefined,
          categoryAvailability: undefined,
          compile(input, received, options) {
            expect(received).toMatchObject({
              format: { symbols: { arc: { mode: 'replace', before: 'A', after: 'B' } } },
            });
            return nodeEngine.compile(input, received, options);
          },
        },
      },
      { site, liveRaw },
    );
    expect(old.options()).toBeNull();
    expect(await old.sample(file, '-1', null)).toMatchObject({ kind: 'entry' });
    expect(file.format.symbols.arc).toEqual(stored);
    file.format.pvpBrackets = { open: '(' };
    expect(await old.sample(file, '-1', null)).toEqual({
      kind: 'error',
      message: 'PvP brackets require a newer data build',
    });
  });

  it('samples a published sandbox pointer by its own hash with the item category disabled', async () => {
    const snapshot = await loadSnapshot(io(), site, status);
    const hash = '3703856239';
    const owner = 11612903;
    const category = snapshot.catalog.items[owner]!.categoryId;
    snapshot.input.perks[hash] = { hash: Number(hash), aliasKind: 'sandbox', aliasOf: owner };
    const preview = new Preview(io(), snapshot, { site, liveRaw });
    expect(preview.sandboxNames()).toHaveProperty(hash, 'Adrenaline Junkie');
    const file = newStyleFile('sample', 'structured');
    file.data.categories = [];
    file.data.sandboxPerks = [category];
    const sample = await preview.sample(file, hash, null, null, 123);
    expect(sample).toMatchObject({
      kind: 'entry',
      entry: { hash: Number(hash), descriptions: { en: expect.any(Array) } },
    });
    expect(sample).not.toHaveProperty('editorSandboxPointer');
    file.data.categories = [category];
    file.data.sandboxPerks = [];
    expect(await preview.sample(file, hash, null)).toEqual({
      kind: 'absent',
      reason: `Sandbox perks of ${category} are not chosen`,
    });
    file.data.sandboxPerks = [category];
    file.data.bungieIdentical = true;
    snapshot.identical.push(hash);
    expect(await preview.sample(file, hash, null)).toEqual({
      kind: 'absent',
      reason: 'Text equals Bungie’s own description',
    });
  });

  it('uses the editor sandbox pointer only in an exact configurable sample', async () => {
    const snapshot = await loadSnapshot(io(), site, status);
    const hash = '3703856239';
    const owner = 11612903;
    const category = snapshot.catalog.items[owner]!.categoryId;
    const preview = new Preview(io(), snapshot, { site, liveRaw });
    const file = newStyleFile('sample', 'structured');
    file.data.sandboxPerks = [category];

    expect(snapshot.input.perks[hash]).toBeUndefined();
    const exact = await preview.sample(file, hash, null, 'en', owner);
    const withPublishedPointer = new Preview(
      io(),
      {
        ...snapshot,
        input: {
          ...snapshot.input,
          perks: {
            ...snapshot.input.perks,
            [hash]: { hash: Number(hash), aliasKind: 'sandbox', aliasOf: owner },
          },
        },
      },
      { site, liveRaw },
    );
    expect(exact).toMatchObject({
      kind: 'entry',
      editorSandboxPointer: true,
      entry: { hash: Number(hash), descriptions: { en: expect.any(Array) } },
    });
    expect(exact).toEqual({
      ...(await withPublishedPointer.sample(file, hash, null, 'en')),
      editorSandboxPointer: true,
    });
    expect(sha(await preview.bytes(file))).toBe(siteBuild(file));
    expect(preview.published('en').texts).not.toHaveProperty(hash);
    expect(await preview.sample(file, hash, null, 'en', 4294967295)).toEqual({
      kind: 'absent',
      reason: 'No published tooltip for the editor sandbox pointer',
    });

    file.data.categories = [category];
    file.data.sandboxPerks = [];
    expect(await preview.sample(file, hash, null, 'en', owner)).toEqual({
      kind: 'absent',
      reason: `Sandbox perks of ${category} are not chosen`,
    });
  });

  it('loads the previous pinned decoder and waits for a v2 build before compiling v2 previews', async () => {
    const oldIo = {
      ...io(),
      importEngine: async () => ({
        ...nodeEngine,
        decodeV2: undefined,
        supportedFormatVersions: [1],
      }),
    };
    const snapshot = await loadSnapshot(oldIo, site, status);
    const preview = new Preview(oldIo, snapshot, { site, liveRaw });
    const file = newStyleFile('showcase', 'structured');
    expect(await preview.sample(file, '-1', null)).toMatchObject({
      kind: 'error',
      message: 'Format v2 needs a newer data build',
    });
    await expect(preview.build(file)).rejects.toBeInstanceOf(SnapshotMismatch);
  });

  it('the showcase is always previewed and matches whole-file output, with an old-pin state', async () => {
    const snapshot = await loadSnapshot(io(), site, status);
    const preview = new Preview(io(), snapshot, { site, liveRaw });
    for (const style of styles) {
      const file = newStyleFile('showcase', style);
      // Not in the file: still built for the preview, as the file would carry it.
      const off = await preview.sample(file, '-1', null);
      file.data.includeShowcase = true;
      const plan = nodeEngine.compile(snapshot.input, file, { catalog, identical });
      const expected = { kind: 'entry', entry: plan.expanded!['-1'], source: showcaseText };
      expect(off).toEqual(expected);
      expect(await preview.sample(file, '-1', null)).toEqual(expected);
    }
    const updated = { name: 'Feature showcase', text: 'Updated published example.' };
    const current = new Preview(
      io(),
      { ...snapshot, input: { ...snapshot.input, showcase: updated } },
      { site, liveRaw },
    );
    const updatedFile = newStyleFile('showcase', 'structured');
    const example = await current.sample(updatedFile, '-1', null);
    expect(example).toMatchObject({ kind: 'entry', source: updated.text });
    expect(JSON.stringify(example)).toContain(updated.text);

    // Its links too, although the preview resolves only the perks they name.
    const linkedFile = newStyleFile('showcase', 'structured');
    linkedFile.data.categories = catalog.categories.map((category) => category.id);
    linkedFile.data.keys = ['name', 'references'];
    linkedFile.data.includeShowcase = true;
    const inFile = nodeEngine.compile(snapshot.input, linkedFile, { catalog, identical }).expanded!;
    const [first, second] = Object.keys(inFile)
      .map(Number)
      .filter((hash) => hash > 0);
    const linkedInput = {
      ...snapshot.input,
      showcase: {
        ...updated,
        associated: [
          { hash: first!, kind: 'key-context' as const },
          { hash: second!, kind: 'related' as const },
        ],
      },
    };
    const linked = new Preview(io(), { ...snapshot, input: linkedInput }, { site, liveRaw });
    const whole = nodeEngine.compile(linkedInput, linkedFile, { catalog, identical }).expanded!;
    expect(whole['-1']).toMatchObject({ buildsOn: [first], references: [second] });
    expect(await linked.sample(linkedFile, '-1', null)).toMatchObject({ entry: whole['-1'] });

    const old = new Preview(
      io(),
      { ...snapshot, engine: { ...snapshot.engine, compile: () => ({ expanded: {} }) as never } },
      { site, liveRaw },
    );
    const file = newStyleFile('showcase', 'structured');
    file.data.includeShowcase = true;
    expect(await old.sample(file, '-1', null)).toEqual({
      kind: 'absent',
      reason: 'The pinned engine does not include the feature showcase yet',
    });
  });

  it('worker builds equal build-site builds byte for byte: every style and 20 random configs', async () => {
    const preview = new Preview(io(), await loadSnapshot(io(), site, status), {
      site,
      liveRaw,
    });
    const categories = catalog.categories.map((category) => category.id);
    const cases: ExportFile[] = [
      ...styles.flatMap((style) =>
        (['lines', 'text'] as const).map((shape) =>
          newStyleFile(
            `${style}-${shape}`,
            style,
            { ...newStyleFile('x1', style).data, categories, sandboxPerks: categories },
            shape,
          ),
        ),
      ),
      // clarityV2 has no deployed file: the preview builds it (re-check N3).
      { id: 'v2', formatVersion: 1, preset: 'clarityV2' },
      ...randomFiles(20, categories),
    ];
    for (const file of cases) expect(sha(await preview.bytes(file)), file.id).toBe(siteBuild(file));
  }, 300_000);

  it('a sample equals the whole build’s entry, absent rows say why', async () => {
    const preview = new Preview(io(), await loadSnapshot(io(), site, status), { site, liveRaw });
    const categories = catalog.categories.map((category) => category.id);
    for (const file of randomFiles(4, categories)) {
      const plan = nodeEngine.compile(input as never, file, { catalog, identical });
      const hashes = Object.keys((input as { perks: object }).perks);
      const picked = hashes.filter((_, index) => index % 97 === 0);
      for (const hash of picked) {
        const sample = await preview.sample(file, hash, null);
        const entry = plan.expanded?.[hash];
        if (entry) expect(sample, `${file.id} ${hash}`).toMatchObject({ kind: 'entry', entry });
        else expect(sample.kind, `${file.id} ${hash}`).toBe('absent');
      }
    }
  }, 300_000);

  it('a file split per language samples the shown language’s URL and flags English stand-ins', async () => {
    const snapshot = await loadSnapshot(io(), site, status);
    const categories = catalog.categories.map((category) => category.id);
    const file = newStyleFile('split', 'structured', {
      ...newStyleFile('x1', 'structured').data,
      categories,
      languages: ['en', 'de'],
      languageFiles: 'perLanguage',
    });
    // The fixture is English only: give one perk of the file its own German text.
    type Perks = Record<string, { editor?: Record<string, { main: string; secondary: string }> }>;
    const english = nodeEngine.compile(snapshot.input, file, { catalog, identical });
    const [own, standIn] = Object.keys(english.outputs![1]!.expanded).filter(
      (hash) => hash !== '-1' && (snapshot.input.perks as Perks)[hash]?.editor,
    );
    const perks = structuredClone(snapshot.input.perks) as Perks;
    perks[own!]!.editor!.de = { main: 'Eigener deutscher Text.', secondary: '' };
    const translated = { ...snapshot.input, perks } as typeof snapshot.input;
    const preview = new Preview(io(), { ...snapshot, input: translated }, { site, liveRaw });
    const plan = nodeEngine.compile(translated, file, { catalog, identical });
    const output = (language: string) =>
      plan.outputs!.find((candidate) => (candidate.languages as string[]).includes(language))!;
    for (const [hash, language, flagged] of [
      [own!, 'de', false],
      [standIn!, 'de', true],
      [own!, 'en', false],
    ] as const) {
      const sample = await preview.sample(file, hash, null, language);
      expect(sample, `${hash} ${language}`).toMatchObject({
        kind: 'entry',
        entry: output(language).expanded[hash],
      });
      expect(sample.kind === 'entry' && !!sample.standIn, `${hash} ${language}`).toBe(flagged);
    }
  }, 300_000);

  it('the last edit marks a line that becomes a copy of another (Bold dropped)', async () => {
    const snapshot = await loadSnapshot(io(), site, status);
    const categories = catalog.categories.map((category) => category.id);
    const keep = newStyleFile('marks', 'structured', {
      ...newStyleFile('x1', 'structured').data,
      categories,
    });
    const drop = { ...keep, format: structuredClone(keep.format) };
    drop.format.symbols.bold = { mode: 'drop' };
    const english = nodeEngine.compile(snapshot.input, keep, { catalog, identical });
    const hash = Object.keys(english.expanded!).find((key) => key !== '-1')!;
    type Perks = Record<string, { editor?: Record<string, { main: string; secondary: string }> }>;
    const perks = structuredClone(snapshot.input.perks) as Perks;
    perks[hash]!.editor!.en = { main: 'Plain\n<bold Plain />', secondary: '' };
    const input = { ...snapshot.input, perks } as typeof snapshot.input;
    const preview = new Preview(io(), { ...snapshot, input }, { site, liveRaw });
    const entryOf = async (file: ExportFile) => {
      const sample = await preview.sample(file, hash, null, 'en');
      if (sample.kind !== 'entry') throw new Error(`${hash}: ${sample.kind}`);
      return outputRows(sample.entry);
    };
    const before = new Set(rowKeys(await entryOf(keep)));
    const edit = lastEdit(await entryOf(drop), before);
    expect(edit.message).toBe('1 line changed by your last edit');
    expect([...edit.changed].map((row) => row.line)).toEqual([{ language: 'en', index: 1 }]);
  }, 300_000);

  it('unchanged deployed legacy presets show the pinned live bytes', async () => {
    const preview = new Preview(io(), await loadSnapshot(io(), site, status), { site, liveRaw });
    for (const preset of deployedLegacyPresets) {
      const file: ExportFile = { id: 'f1', formatVersion: 1, preset };
      const ref = { kind: 'legacy', name: `${preset}.json` } as const;
      const live = JSON.parse(
        new TextDecoder().decode(
          served.get(`${liveRaw}/${'c'.repeat(40)}/descriptions/${preset}.json`)!,
        ),
      );
      const hash = Object.keys(live)[5]!;
      expect(await preview.sample(file, hash, ref)).toEqual({ kind: 'entry', entry: live[hash] });
      const numbers = await preview.numbers(file, ref);
      expect(numbers.entries).toBe(Object.keys(live).length);
      expect(numbers.changed).toBe(0);
    }
    expect(legacyPresets).toContain('clarityV2');
  }, 120_000);

  it('published data carries each row’s type: enhanced parts render as the engine renders them', async () => {
    const preview = new Preview(io(), await loadSnapshot(io(), site, status), { site, liveRaw });
    const published = preview.published('en');
    // Enhanced Box Breathing imports its base perk's text; the type picks the enhanced part.
    expect(published.types['23371658']).toBe('Weapon Trait Enhanced');
    const render = (hash: string, type?: string) =>
      JSON.stringify(
        parseMarkup(published.texts[hash]!, {
          variables: published.variables,
          titles: published.titles,
          imports: published.texts,
          type,
        }).lines,
      );
    expect(render('23371658', published.types['23371658'])).toContain('1.4');
    expect(render('23371658', published.types['23371658'])).not.toBe(render('23371658'));
    // Alias stubs: their own type replaces the canonical's (expandAliases), else they inherit it.
    const perks = (input as { perks: Record<string, unknown> }).perks;
    const aliased = {
      ...(input as object),
      perks: {
        ...perks,
        '900000001': { hash: 900000001, aliasOf: 2551157718, type: 'Weapon Trait Enhanced' },
        '900000002': { hash: 900000002, aliasOf: 2551157718 },
      },
    };
    const snapshot = await loadSnapshot(io(), site, status);
    const withAliases = new Preview(
      io(),
      { ...snapshot, input: aliased as never },
      {
        site,
        liveRaw,
      },
    ).published('en');
    expect(withAliases.types['900000001']).toBe('Weapon Trait Enhanced');
    expect(withAliases.types['900000002']).toBe('Weapon Trait');
    expect(withAliases.texts['900000001']).toBe(withAliases.texts['2551157718']);
  }, 120_000);

  it('refuses a snapshot file or live file that does not match', async () => {
    const tampered = new Map(served);
    const inputUrl = `${site}/_build/${status.buildId}/input.json`;
    tampered.set(inputUrl, new TextEncoder().encode('{"perks":{}}'));
    const original = served;
    served = tampered;
    await expect(loadSnapshot(io(), site, status)).rejects.toBeInstanceOf(SnapshotMismatch);
    served = original;
    const preview = new Preview(io(), await loadSnapshot(io(), site, status), { site, liveRaw });
    const result = await preview.liveSample(
      { kind: 'site', path: 'p1/v2/f1.json', sha256: '0'.repeat(64) },
      '1',
    );
    expect(result.kind).toBe('error');
    served.set(`${site}/p1/v2/f1.json`, new TextEncoder().encode('{}'));
    const wrong = await preview.liveSample(
      { kind: 'site', path: 'p1/v2/f1.json', sha256: '0'.repeat(64) },
      '1',
    );
    expect(wrong).toMatchObject({ kind: 'error' });
  }, 120_000);
});
