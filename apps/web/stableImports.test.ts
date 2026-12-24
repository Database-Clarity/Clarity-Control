import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { build } from 'vite';
import { stableImports } from './stableImports';

let root = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'stable-imports-'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** Page -> main -> page -> leaf, each in a file of its own; `leaf` is the only text that changes. */
async function files(leaf: string, plugins = [stableImports()]) {
  const src = join(root, 'src');
  await mkdir(src, { recursive: true });
  await writeFile(
    join(root, 'index.html'),
    '<head></head><script type="module" src="/src/main.js"></script>',
  );
  await writeFile(join(src, 'main.js'), "import('./page.js').then(({ page }) => page());");
  await writeFile(
    join(src, 'page.js'),
    "import './page.css'; export const page = () => import('./leaf.js').then(({ leaf }) => document.body.append(leaf));",
  );
  await writeFile(join(src, 'page.css'), 'body { color: red; }');
  await writeFile(join(src, 'leaf.js'), `export const leaf = '${leaf}';`);
  await build({
    root,
    base: './',
    configFile: false,
    logLevel: 'error',
    plugins,
    build: { target: 'es2022' },
  });
  const names = (await readdir(join(root, 'dist/assets'))).filter((name) => name.endsWith('.js'));
  const html = await readFile(join(root, 'dist/index.html'), 'utf8');
  return { names, html };
}
const added = (before: string[], after: string[]) => after.filter((name) => !before.includes(name));

it('renames only the file that changed', async () => {
  const before = await files('one');
  const after = await files('two');
  expect(added(before.names, after.names)).toEqual([expect.stringMatching(/^leaf-/)]);
  // Without it, every file on the way to the changed one gets a new name.
  const plain = await files('one', []);
  expect(added(plain.names, (await files('two', [])).names).length).toBeGreaterThan(2);
});

it('leads each lasting name to its file, before the first module of the page', async () => {
  const { names, html } = await files('one');
  const map = JSON.parse(/<script type="importmap">(.+?)<\/script>/.exec(html)![1]!) as {
    imports: Record<string, string>;
  };
  expect(html.indexOf('importmap')).toBeLessThan(html.indexOf('type="module"'));
  expect(Object.values(map.imports).sort()).toEqual(names.map((name) => `./assets/${name}`).sort());
  const text = await Promise.all(
    names.map((name) => readFile(join(root, 'dist/assets', name), 'utf8')),
  );
  const imported = text.join('\n').match(/[\w.-]+\.js\b/g)!;
  expect(imported.length).toBeGreaterThan(1);
  for (const name of imported) expect(map.imports).toHaveProperty([`./assets/${name}`]);
  expect(text.join('\n')).toContain('import.meta.resolve(');
});
