import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { Plugin } from 'vite';

const hash = (text: string) => createHash('sha256').update(text).digest('base64url').slice(0, 8);
const resolveUrl = 'new URL(dep, importerUrl).href';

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
        const modules = chunk.moduleIds.map((id) => relative(root, id).replaceAll('\\', '/'));
        const own = hash([chunk.facadeModuleId ? 'entry' : '', ...modules.sort()].join('\n'));
        stable.set(chunk.fileName.split('/').pop()!, `${chunk.name}.${own}.js`);
      }
      if (new Set(stable.values()).size < stable.size)
        this.error('Two files share a lasting name.');
      const rename = (text: string, names: ReadonlyMap<string, string>) =>
        text.replace(/[\w.-]+\.js\b/g, (name) => names.get(name) ?? name);

      const final = new Map<string, string>();
      const imports: Record<string, string> = {};
      for (const { fileName } of Object.values(bundle)) {
        const file = fileName.split('/').pop()!;
        const lasting = stable.get(file);
        if (!lasting) continue;
        const path = join(dir!, fileName);
        const before = readFileSync(path, 'utf8');
        const code = rename(before, stable);
        // An unchanged file keeps its name: a worker may load the same one.
        const name = code === before ? file : file.replace(/[\w-]{8}\.js$/, `${hash(code)}.js`);
        writeFileSync(path, code);
        renameSync(path, join(dirname(path), name));
        final.set(file, name);
        imports[`./${dirname(fileName)}/${lasting}`] = `./${dirname(fileName)}/${name}`;
      }
      const page = join(dir!, 'index.html');
      const map = `<script type="importmap">${JSON.stringify({ imports })}</script>\n    `;
      // Browsers read the map only before the first module.
      writeFileSync(
        page,
        rename(readFileSync(page, 'utf8'), final).replace('<script', `${map}<script`),
      );
    },
  };
}
