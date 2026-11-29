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

/** Export either candidate on the held test-target input, as selected publication would. */
export function proveConsumerBytes(
  data: string,
  inputs: string,
  changes: readonly Image[],
  now: number,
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
  const candidate = (documents: Tooltip[]): LegacyInput => {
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
    const exported = exportWithInactiveMoves(documents, now, source.facts, aliases, picked, {
      globalsInPlace,
    });
    return { ...live, perks: { ...live.perks, ...exported } } as LegacyInput;
  };
  const before = candidate(docs('before'));
  const after = candidate(docs('after'));
  return compareConsumerInputs(
    inputs,
    Buffer.from(JSON.stringify(before)),
    Buffer.from(JSON.stringify(after)),
  );
}

/** Render both supplied intermediate byte streams, including all legacy and v2 cases. */
export function compareConsumerInputs(
  inputs: string,
  beforeBytes: Uint8Array,
  afterBytes: Uint8Array,
) {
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
