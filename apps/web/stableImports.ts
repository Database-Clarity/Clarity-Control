import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import type { Plugin } from 'vite';

const hash = (text: string) => createHash('sha256').update(text).digest('base64url').slice(0, 8);
const resolveUrl = 'new URL(dep, importerUrl).href';
/** The last line of a file that has a source map. It holds the file's own name, so it is no import. */
const mapLine = /\n\/\/# sourceMappingURL=.*\s*$/;

/**
 * A deploy should cost a visitor only the files that changed. The names of the built files hold a
 * hash of their content, and files name the files they import, so one changed line used to rename
 * most of the app. Here files import each other by names that stay the same from build to build,
 * and the import map in index.html leads to the hashed files.
 */
export function stableImports(): Plugin {
  let root = '';
  return {
    name: 'stable-imports',
    apply: 'build',
    enforce: 'post',
    configResolved: (config) => {
      root = config.root;
    },
    // An import map holds for imports, not for the links Vite adds to load them early.
    transform(code, id) {
      if (id !== '\0vite/preload-helper.js') return;
      if (!code.includes(resolveUrl)) this.error('Vite resolves its preload links in a new way.');
      return code.replace(resolveUrl, `import.meta.resolve(${resolveUrl})`);
    },
    // On the finished files: Vite writes names into them up to the end.
    writeBundle({ dir }, bundle) {
      const stable = new Map<string, string>();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        // The path of a CommonJS module starts with a zero character. Without it, the path is
        // relative too, so that the name does not depend on the folder of the build.
        const path = (id: string) => relative(root, id.replace('\0', '')).replaceAll('\\', '/');
        // A file can hold no modules, and only lead to the file that has them: then the module it
        // stands for tells it apart.
        const own = hash(
          [path(chunk.facadeModuleId ?? root), ...chunk.moduleIds.map(path).sort()].join('\n'),
        );
        stable.set(basename(chunk.fileName), `${chunk.name}.${own}.js`);
      }
      if (new Set(stable.values()).size < stable.size)
        this.error('Two files share a lasting name.');
      const rename = (text: string, names: ReadonlyMap<string, string>) =>
        text.replace(/[\w.-]+\.js\b/g, (name) => names.get(name) ?? name);

      const files = Object.values(bundle);
      const final = new Map<string, string>();
      const imports: [lasting: string, file: string][] = [];
      for (const { fileName } of files) {
        const file = basename(fileName);
        const lasting = stable.get(file);
        if (!lasting) continue;
        const path = join(dir!, fileName);
        const text = readFileSync(path, 'utf8');
        const [line = ''] = mapLine.exec(text) ?? [];
        const before = text.slice(0, text.length - line.length);
        const code = rename(before, stable);
        // An unchanged file keeps its name: a worker may load the same one.
        const name = code === before ? file : file.replace(/[\w-]{8}\.js$/, `${hash(code)}.js`);
        writeFileSync(path, code + line.replace(file, name));
        renameSync(path, join(dirname(path), name));
        // Its places stay right: a lasting name is as long as the name it replaces.
        if (existsSync(`${path}.map`))
          renameSync(`${path}.map`, join(dirname(path), `${name}.map`));
        final.set(file, name);
        imports.push([`${dirname(fileName)}/${lasting}`, `${dirname(fileName)}/${name}`]);
      }
      for (const { fileName } of files) {
        if (fileName.endsWith('.js') && !stable.has(basename(fileName))) {
          const worker = readFileSync(join(dir!, fileName), 'utf8').replace(mapLine, '');
          if (rename(worker, final) !== worker)
            this.error(`${fileName} names a file of the page that got a new name.`);
        }
        if (!fileName.endsWith('.html')) continue;
        const up = '../'.repeat(fileName.split('/').length - 1) || './';
        const map = Object.fromEntries(imports.map((pair) => pair.map((file) => up + file)));
        const page = rename(readFileSync(join(dir!, fileName), 'utf8'), final);
        // Browsers read the map only before the first module.
        const script = `<script type="importmap">${JSON.stringify({ imports: map })}</script>`;
        writeFileSync(
          join(dir!, fileName),
          page.replace('<script', () => `${script}\n    <script`),
        );
      }
    },
  };
}
