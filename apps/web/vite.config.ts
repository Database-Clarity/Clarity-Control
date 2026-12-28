import publisherConfig from '../../config/publisher.json';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { defineConfig, transformWithEsbuild } from 'vite';
import { reviewGuidancePlugin } from './reviewGuidanceMiddleware';
import { stableImports } from './stableImports';
import { manifestFactsSchema } from './src/features/compendium/manifestFactsSchema';

const exportsZod = '?exports-zod';
const exportsCode = /\/apps\/web\/src\/features\/exports\/|\/packages\/export\//;
// Chunks whose code first runs on the first keystroke after landing: the tooltip page and the
// shared editor chunk (CodeMirror's view).
const eagerCompile = /\/apps\/web\/src\/features\/tooltip\/TooltipPage\.tsx$|\/@codemirror\/view\//;
const compileHint = '//# allFunctionsCalledOnLoad';
const hinted = (moduleIds: readonly string[]) =>
  moduleIds.some((id) => eagerCompile.test(id.replaceAll('\\', '/')));

/**
 * Scheduled changes build switch (spec I6). config/scheduled.json belongs to the Worker phase; until
 * it exists the switch is OFF. A present file must say `"enabled": true` or `false`: a malformed one
 * fails the build rather than shipping a guess.
 */
export function scheduledSwitch(path: string): boolean {
  if (!existsSync(path)) return false;
  const config: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const enabled = (config as { enabled?: unknown } | null)?.enabled;
  if (typeof config !== 'object' || config === null || typeof enabled !== 'boolean')
    throw new Error(`${path} must be an object with a boolean "enabled"`);
  return enabled;
}
const scheduledConfig = fileURLToPath(new URL('../../config/scheduled.json', import.meta.url));

const startGuard = fileURLToPath(new URL('./startGuard.js', import.meta.url));

export default defineConfig({
  plugins: [
    {
      // Keep the public entry's ESM graph independent: otherwise shared editor imports
      // retain unused schema constructors and the data router on public cold loads.
      name: 'isolate-public-report',
      apply: 'build',
      enforce: 'pre',
      transform(code, id) {
        if (
          !id.endsWith('?report-public') ||
          !/\/(packages\/core|apps\/web\/src\/services)\//.test(id.replaceAll('\\', '/'))
        )
          return;
        // Schema declarations have no observable effects until parsed. The editor
        // uses more of them; public bundles can drop constructors they never read.
        return code.replace(/(\b(?:const|let)\s+\w+\s*=\s*)(z\s*\.)/g, '$1/* @__PURE__ */ $2');
      },
      async resolveId(source, importer, options) {
        const suffix = '?report-public';
        // First paint parses with zod/mini; Send, receipts, and My reports load the shared
        // classic schemas later. Separate copies keep classic's share of zod's core in those
        // lazy chunks instead of the entry (a shared module would be placed in the entry).
        const mini = '?report-mini';
        if (importer?.endsWith(mini) || (source === 'zod/mini' && importer?.endsWith(suffix))) {
          const base = (importer ?? '').replace(/\?report-(public|mini)$/, '');
          const resolved = await this.resolve(source, base, { ...options, skipSelf: true });
          if (!resolved || resolved.external || resolved.id.includes('?')) return resolved;
          return { ...resolved, id: resolved.id + mini };
        }
        if (!source.endsWith(suffix) && !importer?.endsWith(suffix)) return null;
        const from = importer?.replace(suffix, '');
        const renderer: Record<string, string> = {
          react: 'preact/compat',
          'react-dom': 'preact/compat',
          'react-dom/client': 'preact/compat/client',
          'react/jsx-runtime': 'preact/jsx-runtime',
          'react/jsx-dev-runtime': 'preact/jsx-dev-runtime',
        };
        if (renderer[source])
          return this.resolve(renderer[source], from, { ...options, skipSelf: true });
        const resolved = await this.resolve(source.replace(suffix, ''), from, {
          ...options,
          skipSelf: true,
        });
        if (!resolved || resolved.external || resolved.id.includes('?')) return resolved;
        const id = resolved.id.replaceAll('\\', '/');
        // The shared sign-in modules on the public page's first paint read only sign-in,
        // sessions, `/me`, and authorized requests: give them services/apiAuth.ts, without the
        // editor's save and settings schemas. A name it lacks fails the build.
        if (
          id.endsWith('/apps/web/src/services/api.ts') &&
          /\/apps\/web\/src\/(stores\/auth\.ts|features\/auth\/AuthStatus\.tsx)$/.test(
            from?.replaceAll('\\', '/') ?? '',
          )
        )
          return { ...resolved, id: resolved.id.replace(/api\.ts$/, 'apiAuth.ts') + suffix };
        if (
          /\.[cm]?[jt]sx?$/.test(id) &&
          (/\/(apps\/web|packages\/core)\//.test(id) ||
            /\/node_modules\/(zod|react-router|react-router-dom|zustand)\//.test(id))
        )
          return { ...resolved, id: resolved.id + suffix };
        return resolved;
      },
    },
    {
      name: 'start-guard',
      transformIndexHtml: {
        order: 'pre',
        // Before the page's own files, or their first errors would be missed, and after the charset.
        async handler(html) {
          const { code } = await transformWithEsbuild(
            readFileSync(startGuard, 'utf8'),
            startGuard,
            {
              minify: true,
              sourcemap: false,
            },
          );
          return html.replace('<title>', () => `<script>${code.trim()}</script>\n    <title>`);
        },
      },
    },
    {
      name: 'preload-startup-stages',
      transformIndexHtml: {
        order: 'post',
        handler(html, context) {
          const bundle = context.bundle;
          if (!bundle) return html;
          // Fetch the shared bootstrap graph together, while main.tsx still
          // evaluates its stages separately. Otherwise each yield also adds a
          // network round trip before the workspace can start loading data.
          // These modules are required on every route; page chunks stay lazy.
          // The moved build shows one screen and never starts the editor (main.tsx).
          const moved = process.env.VITE_MOVED_MODE === '1';
          const files = new Set<string>();
          const styles = new Set<string>();
          const visit = (file: string) => {
            if (files.has(file)) return;
            const chunk = bundle[file];
            if (chunk?.type !== 'chunk') return;
            files.add(file);
            chunk.viteMetadata?.importedCss.forEach((css) => styles.add(css));
            chunk.imports.forEach(visit);
          };
          for (const chunk of Object.values(bundle)) {
            if (
              chunk.type === 'chunk' &&
              chunk.facadeModuleId?.replaceAll('\\', '/').endsWith('/apps/web/src/main.tsx')
            ) {
              const stages = chunk.dynamicImports.filter(
                (file) => !moved || bundle[file]?.name === 'movedEntry',
              );
              stages.forEach(visit);
            }
          }
          const urls = [...files, ...styles].filter((file) => !html.includes(`href="./${file}"`));
          return [
            {
              tag: 'script',
              // Fetches the styles too, but leaves applying them, in order, to Vite.
              children: `if (!/^#\\/report(?:[/?]|$)/.test(location.hash)) { for (const href of ${JSON.stringify(urls)}) { const link = document.createElement('link'); if (href.endsWith('.css')) { link.rel = 'preload'; link.as = 'style'; } else link.rel = 'modulepreload'; link.crossOrigin = ''; link.href = './' + href; document.head.append(link); } }`,
              injectTo: 'head' as const,
            },
          ];
        },
      },
    },
    {
      // The export config schema uses zod parts the editor does not (discriminated unions,
      // tuples). Rollup tree-shakes per export, so sharing one zod would move those parts into
      // the editor's startup chunk. The Exports routes get their own zod copy instead: schemas
      // never cross between the two (exports code only exchanges plain data with the editor).
      name: 'isolate-exports-zod',
      apply: 'build',
      enforce: 'pre',
      async resolveId(source, importer, options) {
        if (!importer) return null;
        const from = importer.replaceAll('\\', '/');
        const tagged = from.endsWith(exportsZod);
        const zodImport = source === 'zod' || source.startsWith('zod/');
        if (!tagged && !(zodImport && exportsCode.test(from))) return null;
        const base = tagged ? importer.slice(0, -exportsZod.length) : importer;
        const resolved = await this.resolve(source, base, { ...options, skipSelf: true });
        if (!resolved || resolved.external || resolved.id.includes('?')) return resolved;
        return { ...resolved, id: resolved.id + exportsZod };
      },
    },
    {
      name: 'validate-manifest-facts',
      buildStart() {
        const path = fileURLToPath(
          new URL('./src/features/compendium/manifest-facts.json', import.meta.url),
        );
        this.addWatchFile(path);
        manifestFactsSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
      },
    },
    {
      // V8 explicit compile hint: compile every function of the chunks on the first-keystroke
      // path while the script streams in (off the main thread), instead of lazily inside the
      // first keystroke after landing (EDITOR-POLISH-2). Added after minification, which strips
      // comments; the hint has to be the file's first line.
      name: 'eager-compile-hint',
      apply: 'build',
      enforce: 'post',
      // The line is added after hashing, so it has to change the hash itself: assets are cached
      // immutable under their names (public/_headers), and returning users would keep the old file.
      augmentChunkHash(chunk) {
        if (hinted(chunk.moduleIds)) return compileHint;
      },
      // After Vite's own generateBundle work, which puts the preload map above the imports.
      generateBundle: {
        order: 'post',
        handler(_options, bundle) {
          for (const chunk of Object.values(bundle)) {
            if (chunk.type !== 'chunk') continue;
            if (!hinted(chunk.moduleIds)) continue;
            chunk.code = `${compileHint}\n${chunk.code}`;
            // One more generated line: shift the source map down by one line.
            if (chunk.map) chunk.map.mappings = `;${chunk.map.mappings}`;
            const map = bundle[`${chunk.fileName}.map`];
            if (map?.type === 'asset' && typeof map.source === 'string') {
              const json = JSON.parse(map.source) as { mappings: string };
              json.mappings = `;${json.mappings}`;
              map.source = JSON.stringify(json);
            }
          }
        },
      },
    },
    react(),
    reviewGuidancePlugin(fileURLToPath(new URL('./review-guidance.json', import.meta.url))),
    stableImports(),
  ],
  define: {
    'import.meta.env.VITE_PUBLISHER_ENABLED': JSON.stringify(publisherConfig.enabled ? '1' : '0'),
    'import.meta.env.VITE_SCHEDULED_ENABLED': JSON.stringify(
      scheduledSwitch(scheduledConfig) ? '1' : '0',
    ),
    // Per-entry globals stay off until the owner-gated activation. A build-time constant, so an
    // off build drops the globals routes and chunks entirely instead of re-splitting shared chunks.
    'import.meta.env.VITE_GLOBALS_ENABLED': JSON.stringify(
      process.env.VITE_GLOBALS_ENABLED === '1' ? '1' : '0',
    ),
  },
  base: './',
  // JSON.parse is substantially cheaper than compiling a multi-megabyte object literal.
  json: { stringify: true },
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.endsWith('/manifest-facts.json')) return 'manifest-facts';
        },
      },
    },
  },
  worker: {
    format: 'es',
    rollupOptions: {
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        // As in the page's own build: a data file that both use is then one file, loaded once.
        generatedCode: { constBindings: true },
      },
    },
  },
});
