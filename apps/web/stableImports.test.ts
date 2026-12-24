import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { build, type Plugin } from 'vite';
import { stableImports } from './stableImports';

let temp = '';
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'stable-imports-'));
});
afterEach(() => rm(temp, { recursive: true, force: true }));

/** Page -> main -> page -> leaf, each in a file of its own; `page` also holds a CommonJS module. */
async function files({
  page = 'one',
  leaf = 'one',
  folder = 'a',
  plugins = [stableImports()],
  sourcemap = false,
}) {
  const root = join(temp, folder);
  const sources = {
    'index.html': '<head></head><script type="module" src="/src/main.js"></script>',
    'src/main.js': "import('./page.js').then(({ page }) => page());",
    'src/page.js': `import './page.css'; import old from 'old';
      export const page = () =>
        import('./leaf.js').then(({ leaf }) => document.body.append('${page}', old.name, leaf));`,
    'src/page.css': 'body { color: red; }',
    'src/leaf.js': `export const leaf = '${leaf}';`,
    'node_modules/old/package.json': '{ "name": "old", "main": "index.js" }',
    'node_modules/old/index.js': "exports.name = 'old';",
  };
  for (const [name, text] of Object.entries(sources)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
  await build({
    root,
    base: './',
    configFile: false,
    logLevel: 'silent',
    plugins,
    build: { target: 'es2022', sourcemap },
  });
  const assets = join(root, 'dist/assets');
  const names = (await readdir(assets)).filter((name) => name.endsWith('.js'));
  const text = await Promise.all(names.map((name) => readFile(join(assets, name), 'utf8')));
  return { assets, names, text, html: await readFile(join(root, 'dist/index.html'), 'utf8') };
}
const added = (before: string[], after: string[]) => after.filter((name) => !before.includes(name));

it('renames only the file that changed, in any folder', async () => {
  const before = await files({});
  const { names, text, html } = await files({ folder: 'b' });
  expect({ ...before, names, text, html }).toEqual(before);
  const leaf = await files({ leaf: 'two', folder: 'c' });
  expect(added(before.names, leaf.names)).toEqual([expect.stringMatching(/^leaf-/)]);
  const page = await files({ page: 'two', folder: 'd' });
  expect(added(before.names, page.names)).toEqual([expect.stringMatching(/^page-/)]);
  // Without it, every file on the way to the changed one gets a new name.
  const plain = await files({ plugins: [] });
  const plainLeaf = await files({ leaf: 'two', plugins: [] });
  expect(added(plain.names, plainLeaf.names).length).toBeGreaterThan(2);
  // A file that names no other keeps the name Vite gave it: a worker may load the same one.
  const own = (names: string[]) => names.find((name) => name.startsWith('leaf-'));
  expect(own(before.names)).toBe(own(plain.names));
});

it('leads each lasting name to its file, before the first module of the page', async () => {
  const { names, text, html } = await files({});
  const map = JSON.parse(/<script type="importmap">(.+?)<\/script>/.exec(html)![1]!) as {
    imports: Record<string, string>;
  };
  expect(html.indexOf('importmap')).toBeLessThan(html.indexOf('type="module"'));
  expect(Object.values(map.imports).sort()).toEqual(names.map((name) => `./assets/${name}`).sort());
  const imported = text.join('\n').match(/[\w.-]+\.js\b/g)!;
  expect(imported.length).toBeGreaterThan(1);
  for (const name of imported) expect(map.imports).toHaveProperty([`./assets/${name}`]);
  expect(text.join('\n')).toContain('import.meta.resolve(');
});

it('tells apart two files of one name that hold no modules', async () => {
  // One file holds all three modules; the other two only lead there.
  const twins: Plugin = {
    name: 'twins',
    config: () => ({
      build: {
        rollupOptions: {
          output: { manualChunks: (id) => (id.includes('twin.js') ? 'twin' : undefined) },
        },
      },
    }),
    resolveId: (id) => (id.endsWith('/twin.js') ? id : undefined),
    load: (id) => (id.endsWith('/twin.js') ? `export const from = '${id}';` : undefined),
    buildStart() {
      for (const id of ['/one/twin.js', '/two/twin.js', '/three/twin.js'])
        this.emitFile({ type: 'chunk', id, name: 'twin', preserveSignature: 'strict' });
    },
    generateBundle(_, bundle) {
      const empty = Object.values(bundle).filter(
        (file) => file.type === 'chunk' && file.name === 'twin' && !file.moduleIds.length,
      );
      expect(empty).toHaveLength(2);
    },
  };
  const { names } = await files({ plugins: [twins, stableImports()] });
  expect(names.filter((name) => name.startsWith('twin-'))).toHaveLength(3);
});

it('gives each file with a source map its own map', async () => {
  // As the real workers do: it names a file of the page that names no other.
  const worker: Plugin = {
    name: 'worker',
    generateBundle(_, bundle) {
      const leaf = Object.keys(bundle).find((name) => /leaf-.*\.js$/.test(name))!;
      const source = `import './${leaf.slice('assets/'.length)}';\n//# sourceMappingURL=worker-12345678.js.map\n`;
      this.emitFile({ type: 'asset', fileName: 'assets/worker-12345678.js', source });
    },
  };
  const { assets, names, text } = await files({
    plugins: [worker, stableImports()],
    sourcemap: true,
  });
  const sources: Record<string, string> = { page: 'page.js', leaf: 'leaf.js' };
  for (const [index, name] of names.entries()) {
    expect(text[index]!.trimEnd().endsWith(`\n//# sourceMappingURL=${name}.map`)).toBe(true);
    const source = sources[name.split('-')[0]!];
    if (!source) continue;
    const map = JSON.parse(await readFile(join(assets, `${name}.map`), 'utf8'));
    expect(map.sources).toContainEqual(expect.stringMatching(new RegExp(`src/${source}$`)));
  }
});

it('stops the build when a worker names a file that got a new name', async () => {
  const worker: Plugin = {
    name: 'worker',
    generateBundle(_, bundle) {
      const page = Object.keys(bundle).find((name) => /page-.*\.js$/.test(name))!;
      const source = `import('./${page.slice('assets/'.length)}');`;
      this.emitFile({ type: 'asset', fileName: 'assets/worker-12345678.js', source });
    },
  };
  await expect(files({ plugins: [worker, stableImports()] })).rejects.toThrow(
    /worker-12345678\.js names a file of the page/,
  );
});
