// Shared dry-run harness helpers for build-pins, build-retention, and build-outcomes tests.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newStyleFile } from '../../src/index.js';
import { fixturesDir } from './harness.js';

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const fixtureText = () => readFileSync(join(fixturesDir, 'legacy-input.json'), 'utf8');

/** The fixture input with one tooltip's English text changed (a new publish). */
export const edited = (text: string, tag: string, hash = '1001') => {
  const input = JSON.parse(text);
  const perk = input.perks[hash];
  for (const part of ['main', 'secondary'] as const)
    perk.editor.en[part] = `${perk.editor.en[part]} ${tag}`;
  return JSON.stringify(input);
};

/** Perks that make clarity and braytech fail (an import only the main text exports), as in engine.test.ts. */
export const failClarityBraytech = (text: string) => {
  const input = JSON.parse(text);
  const perk = (hash: number, main: string, secondary = main) => ({
    hash,
    name: `Perk ${hash}`,
    type: 'Weapon Perk',
    uploadedBy: 'test',
    lastUpload: 1,
    updateTracker: { descriptions: {} },
    editor: { en: { main, secondary } },
    inLiveDatabase: true,
    uploadToLive: true,
  });
  input.perks['60000'] = perk(60000, 'import X from 60001\nUses X');
  input.perks['60001'] = perk(60001, 'export X (\nfrom main\n)\nBody', 'Body');
  return JSON.stringify(input);
};

/** The fixture with perk 1001 (every symbol and class) reduced to plain text: a smaller vocabulary. */
export const plainSymbols = (text: string) => {
  const input = JSON.parse(text);
  for (const part of ['main', 'secondary'] as const)
    input.perks['1001'].editor.en[part] = 'Plain text only';
  return JSON.stringify(input);
};

export const readJson = (bytes: Uint8Array | undefined) =>
  JSON.parse(Buffer.from(bytes!).toString('utf8'));

export const builtPaths = (manifest: { files: Record<string, { outcome: string }> }) =>
  Object.entries(manifest.files)
    .filter(([path, file]) => /\/v1\/f\d\.json$/.test(path) && file.outcome === 'built')
    .map(([path]) => path);

export const style = (id: string, uid: string, extra: Record<string, unknown> = {}) => ({
  ...newStyleFile(id, 'structured', {
    categories: ['weapon-trait'],
    sandboxPerks: [],
    languages: ['en'],
    keys: ['name'],
    languageFiles: 'combined',
    bungieIdentical: false,
  }),
  uid,
  ...extra,
});

export const project = (id: string, files: unknown[], retained?: unknown[]) => ({
  schema: 1,
  id,
  name: id.toUpperCase(),
  files,
  ...(retained ? { retained } : {}),
});

export const legacyFile = (id: string, uid: string, preset: string) => ({
  id,
  uid,
  formatVersion: 1,
  preset,
});

export const expectOk = (run: { status: number; stderr: string; stdout: string }) => {
  if (run.status !== 0) throw new Error(`exit ${run.status}\n${run.stderr}\n${run.stdout}`);
};
