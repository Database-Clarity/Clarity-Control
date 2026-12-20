// Bundles cli.ts (it uses the app's own modules) and runs it: node scripts/bungie-baseline/run.mjs
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scratch = await mkdtemp(
  fileURLToPath(new URL('../../node_modules/.bungie-baseline-', import.meta.url)),
);
const outfile = join(scratch, 'cli.mjs');
try {
  await build({
    entryPoints: [fileURLToPath(new URL('./cli.ts', import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'esm',
    define: { 'import.meta.env': '{}' },
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
    outfile,
  });
  await import(pathToFileURL(outfile).href);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
