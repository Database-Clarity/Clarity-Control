import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { type Tooltip } from '@clarity/core';
import { stampUploads } from '../../apps/worker/src/stamp';
import {
  buildLegacy,
  bungieIdentical,
  compile,
  exportLanguages,
  legacyPresets,
  newStyleFile,
  styleShapes,
  type Catalog,
  type ExportFile,
  type InventoryItems,
  type LegacyInput,
  type PerkKeys,
  type Style,
} from '@clarity/export';
import { LocalRepository } from '../publisher/git';
import { liveGlobalsInput, planInPlaceRelease } from '../publisher/globalsInPlace';
import { Publisher, type Options } from '../publisher/publisher';

export function publishPreview(repo: string, source: string, liveHead: string, options: Options) {
  const git = new LocalRepository(repo);
  const publisher = new Publisher(git, options);
  const tree = git.tree(source);
  const input = liveGlobalsInput(publisher, liveHead);
  const plan = planInPlaceRelease(publisher, tree, input, [], true, true);
  const live: LegacyInput = {
    ...input,
    perks: { ...input.perks, ...plan.refills } as LegacyInput['perks'],
  };
  const aliases = publisher.aliasesAt(tree);
  return (documents: Tooltip[], changed?: ReadonlySet<number>): LegacyInput => {
    const result = publisher.checkAndExport(tree, documents, aliases, {
      ...plan,
      live,
      baseline: input,
    });
    if ('error' in result) throw new Error(result.error);
    if (changed)
      stampUploads(result.exported, changed, live.perks, result.now, 'Enhanced pair census');
    const perks = publisher.mergePublicationPerks(
      tree,
      live.perks,
      result.exported,
      documents.map(({ hash }) => hash),
    ) as LegacyInput['perks'];
    return { ...live, perks };
  };
}

export function consumerMatrix(
  catalog: Catalog,
  inventory: InventoryItems,
  configured: ExportFile[],
) {
  const categories = catalog.categories.map(({ id }) => id);
  const styles = (Object.keys(styleShapes) as Style[]).flatMap((style) =>
    ([false, true] as const).flatMap((elementTags) =>
      (['combined', 'perLanguage'] as const).map((languageFiles) => {
        const file = newStyleFile(`${style}-${languageFiles}-${elementTags}`, style, {
          categories,
          sandboxPerks: categories,
          frameAliases: true,
          languages: [...exportLanguages],
          languageFiles,
          keys: ['name', 'itemHash', 'itemName', 'category', 'references', 'edited', 'editedBy'],
          bungieIdentical: true,
        });
        file.format.elementTags = elementTags;
        return file;
      }),
    ),
  );
  return (input: LegacyInput) => {
    const identical = bungieIdentical(input, inventory);
    const outputs = new Map<string, Uint8Array>();
    for (const preset of legacyPresets)
      outputs.set(preset, buildLegacy(input, preset, { identical }));
    outputs.set(
      'clarityV2-arrow-fallback',
      buildLegacy(input, 'clarityV2', { identical, arrowFallback: true }),
    );
    for (const file of [...styles, ...configured]) {
      const result = compile(input, file, { catalog, identical });
      if (!result.outputs) outputs.set(file.id, result.bytes);
      else
        for (const { bytes, languages } of result.outputs)
          outputs.set(`${file.id}/${languages.join(',')}`, bytes);
    }
    return outputs;
  };
}

export function compare(before: Map<string, Uint8Array>, after: Map<string, Uint8Array>) {
  const differences: Record<string, { before: string; after: string; hashes: string[] }> = {};
  const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  const rows = (bytes: Uint8Array): Record<string, unknown> => {
    const result = JSON.parse(Buffer.from(bytes).toString('utf8'));
    if (result.format !== 2) return result;
    return Object.fromEntries(
      Object.entries(result.perks).map(([hash, value]) => {
        const { description, ...metadata } = value as PerkKeys & { description: number };
        return [hash, { ...metadata, descriptions: result.descriptions[description] }];
      }),
    );
  };
  for (const [name, original] of before) {
    const next = after.get(name);
    if (!next) throw new Error(`Missing output ${name}`);
    if (Buffer.compare(original, next) === 0) continue;
    const a = rows(original);
    const b = rows(next);
    differences[name] = {
      before: digest(original),
      after: digest(next),
      hashes: [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
        (hash) => !isDeepStrictEqual(a[hash], b[hash]),
      ),
    };
  }
  return { outputs: before.size, differences };
}
