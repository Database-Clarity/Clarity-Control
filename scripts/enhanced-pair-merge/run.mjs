import { build } from 'esbuild';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const command = process.argv[2];
const entry = command === 'proof' ? 'proof' : 'transaction';
const scratch = await mkdtemp(
  fileURLToPath(new URL('../../node_modules/.enhanced-pairs-', import.meta.url)),
);
const outfile = join(scratch, 'pair-merge.mjs');
try {
  await build({
    entryPoints: [fileURLToPath(new URL(`./${entry}.ts`, import.meta.url))],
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
  await rm(outfile, { force: true });
  await rmdir(scratch);
}
