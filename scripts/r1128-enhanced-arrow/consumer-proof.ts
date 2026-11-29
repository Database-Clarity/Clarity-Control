import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  activeAliases,
  aliasesSchema,
  exportWithInactiveMoves,
  globalLayoutSchema,
  globalPublishedSchema,
  globalRecordSchema,
  inactiveMovesSchema,
  resolveAlias,
  selectedInactiveMoves,
  tooltipSchema,
  withImportedGlobalsFallback,
  type Tooltip,
} from '../../packages/core/src/index.js';
import {
  buildLegacy,
  compile,
  exportLanguages,
  legacyPresets,
  newStyleFile,
  type LegacyInput,
} from '../../packages/export/src/index.js';
import { releaseOptions } from '../publisher/globalsInPlace.js';
import { sha256 } from '../mult-write/rewrite.js';
import { readInputs } from '../enhanced-arrow/exportAll.js';

type Image = { path: string; before: string | null; after: string };
const json = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));

/** Apply only changes in publication output to the immutable converter input. */
export function applyPublicationDelta(
  heldBytes: Buffer,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Buffer {
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (hash) => JSON.stringify(before[hash]) !== JSON.stringify(after[hash]),
  );
  if (changed.length === 0) return heldBytes;
  const held = JSON.parse(heldBytes.toString()) as LegacyInput;
  for (const hash of changed) {
    if (Object.hasOwn(after, hash)) held.perks[hash] = after[hash] as LegacyInput['perks'][string];
    else delete held.perks[hash];
  }
  return Buffer.from(JSON.stringify(held));
}

/** Export either candidate on the held test-target input, as selected publication would. */
export function proveConsumerBytes(
  data: string,
  inputs: string,
  changes: readonly Image[],
  now: number,
  heldBytes?: Buffer,
) {
  const live = json(join(inputs, 'liveDescriptions.json')) as LegacyInput;
  if (!live.perks || !live.databaseSettings) throw new Error('Missing test-target input');
  const source = readInputs(inputs);
  const aliases = aliasesSchema.parse(json(join(inputs, 'effective-aliases.json')));
  const moves = inactiveMovesSchema.parse(json(join(data, 'config/inactive.json')));
  const globalsDirectory = join(data, 'globals/entries');
  const saved = {
    version: 1 as const,
    entries: readdirSync(globalsDirectory).map((path) =>
      globalRecordSchema.parse(json(join(globalsDirectory, path))),
    ),
    aggregates: globalLayoutSchema.parse(json(join(data, 'globals/layout.json'))).aggregates,
  };
  const published = globalPublishedSchema.parse(
    json(join(data, 'globals/live/converter-v2-test.json')),
  );
  if (published.destination !== 'converter-v2-test') throw new Error('Wrong test destination');
  const options = releaseOptions(published.store, saved);
  const docs = (image: 'before' | 'after') =>
    changes.flatMap((change) => {
      const raw = change[image];
      return raw === null ? [] : [tooltipSchema.parse(JSON.parse(raw))];
    });
  const exportSelected = (documents: Tooltip[]) => {
    const picked = selectedInactiveMoves(
      moves,
      documents.map(({ hash }) => hash),
      aliases,
    );
    const active = activeAliases(aliases, picked);
    const drafts = new Map(documents.map((doc) => [doc.hash, doc]));
    const globalsInPlace = withImportedGlobalsFallback(options, (hash) => {
      const document = drafts.get(resolveAlias(hash, active));
      if (document) return { document, draft: true };
      const perk = live.perks[hash];
      if (!perk) return;
      const canonical = 'aliasOf' in perk ? perk.aliasOf : hash;
      const path = join(data, `live/tooltips/${canonical}.json`);
      try {
        return { document: tooltipSchema.parse(json(path)) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    });
    return exportWithInactiveMoves(documents, now, source.facts, aliases, picked, {
      globalsInPlace,
    });
  };
  const before = exportSelected(docs('before'));
  const after = exportSelected(docs('after'));
  if (heldBytes) {
    return compareConsumerInputs(
      inputs,
      heldBytes,
      applyPublicationDelta(heldBytes, before, after),
    );
  }
  return compareConsumerInputs(
    inputs,
    Buffer.from(JSON.stringify({ ...live, perks: { ...live.perks, ...before } })),
    Buffer.from(JSON.stringify({ ...live, perks: { ...live.perks, ...after } })),
  );
}

/** Render both supplied intermediate byte streams, including all legacy and v2 cases. */
function compareConsumerInputs(inputs: string, beforeBytes: Uint8Array, afterBytes: Uint8Array) {
  const parse = (raw: Uint8Array) => JSON.parse(Buffer.from(raw).toString('utf8')) as LegacyInput;
  const before = parse(beforeBytes);
  const after = parse(afterBytes);
  const source = readInputs(inputs);
  const outputs: Record<string, { before: string; after: string; identical: boolean }> = {};
  const compare = (name: string, old: Uint8Array, next: Uint8Array) => {
    const a = Buffer.from(old);
    const b = Buffer.from(next);
    outputs[name] = {
      before: sha256(a),
      after: sha256(b),
      identical: a.equals(b),
    };
  };
  compare('liveDescriptions.json', beforeBytes, afterBytes);
  const identical = json('packages/export/test/fixtures/legacy-identical.json') as {
    editorData: number[];
  };
  for (const preset of legacyPresets) {
    const options = { identical: identical.editorData };
    compare(preset, buildLegacy(before, preset, options), buildLegacy(after, preset, options));
  }
  const catalog = {
    items: source.items as Record<string, { categoryId: string }>,
    categories: json(join(inputs, 'categories.json')) as { id: string }[],
  };
  for (const style of ['structured', 'markdown'] as const)
    for (const lang of exportLanguages) {
      const file = newStyleFile('parity', style, {
        categories: catalog.categories.map(({ id }) => id),
        sandboxPerks: [],
        frameAliases: true,
        languages: [lang],
        keys: ['name'],
        languageFiles: 'combined',
        bungieIdentical: false,
      });
      compare(
        `${style}/${lang}`,
        compile(before, file, { catalog }).bytes,
        compile(after, file, { catalog }).bytes,
      );
    }
  return outputs;
}
