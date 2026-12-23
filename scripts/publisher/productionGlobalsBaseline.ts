import { z } from 'zod';
import {
  globalPublishedSchema,
  globalsInPlaceFenceSchema,
  globalsInPlacePath,
  globalsReleasePaths,
  hasTooltipText,
  inventoryGlobals,
  publishableHashInput,
  removedLinesPath,
  stableStringify,
} from '../../packages/core/src/index.js';
import { createHash } from 'node:crypto';
import { legacySnapshot } from '../globals/census.js';
import { GlobalsPublisher } from './globals.js';
import { liveGlobalsInput } from './globalsInPlace.js';
import type { Tree } from './git.js';
import type { Publisher } from './publisher.js';

const testBranch = 'converter-v2-test';
const productionBranch = 'converter';
const oid = z.string().regex(/^[0-9a-f]{40}$/);
export const productionFenceInputs = z.object({ data: oid, live: oid, test: oid }).strict();
export type ProductionFenceInputs = z.infer<typeof productionFenceInputs>;

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';

/** Recover the production-published source from the original converter rows. */
export function productionGlobalsBaseline(
  pub: Publisher,
  original: Tree,
  heads: ProductionFenceInputs,
) {
  const { live, test } = heads;
  if (
    pub.options.liveBranch !== productionBranch ||
    pub.options.dataBranch !== 'editor-data' ||
    pub.head(testBranch) !== test
  )
    throw new Error('Production Globals requires the pinned DATA, production, and TEST branches.');
  const testFence = globalsInPlaceFenceSchema.parse(pub.read(original, globalsInPlacePath));
  const publishedPath = globalsReleasePaths.published(productionBranch);
  if (
    testFence.destination !== testBranch ||
    testFence.state !== 'active' ||
    !pub.git.ancestor(testFence.migratedLive, test) ||
    original[publishedPath]
  )
    throw new Error(
      'Production Globals requires the active TEST fence and no production baseline.',
    );

  const source = { repository: pub.options.repo, revision: live, path: 'liveDescriptions.json' };
  const { tooltips, aliases } = legacySnapshot(liveGlobalsInput(pub, live), source);
  const globals = new GlobalsPublisher(pub);
  const saved = globals.store(original);
  const testPublished = globalPublishedSchema.parse(
    pub.read(original, globalsReleasePaths.published(testBranch)),
  );
  if (testPublished.destination !== testBranch)
    throw new Error('TEST published global destination mismatch.');
  let temporaryId = 0;
  const store = inventoryGlobals(
    [1, 2, 3].flatMap((hash) => (tooltips[hash] ? [tooltips[hash]] : [])),
    {
      ...source,
      locate: (hash, lang) => ({
        path: source.path,
        selector: ['perks', String(hash), 'editor', lang, 'main'],
      }),
    },
    () => `g_production_${++temporaryId}`,
  );
  const identities = new Map<string, string>();
  for (const entry of store.entries) {
    const matches = new Set(
      [...saved.entries, ...testPublished.store.entries]
        .filter(
          (known) =>
            known.kind === entry.kind &&
            (known.name === entry.name ||
              known.nameHistory.some(({ name }) => name === entry.name)),
        )
        .map(({ id }) => id),
    );
    if (matches.size !== 1)
      throw new Error(
        `Production shared definition ${entry.kind}/${entry.name} needs a reviewed identity.`,
      );
    identities.set(entry.id, [...matches][0]);
    entry.id = [...matches][0];
  }
  for (const aggregate of store.aggregates)
    for (const layout of Object.values(aggregate.languages))
      for (const segment of layout.segments)
        if ('entryId' in segment) segment.entryId = identities.get(segment.entryId)!;
  const published = globalPublishedSchema.parse({
    version: 1,
    destination: productionBranch,
    store,
  });
  const tree = { ...original, [publishedPath]: pub.git.writeBlob(json(published)) };
  delete tree[globalsInPlacePath];
  // The removed lines of the TEST publications.
  delete tree[removedLinesPath];

  const markers: Record<string, string> = {};
  for (const document of Object.values(tooltips)) {
    const { hash } = document;
    if (hash >= 1 && hash <= 3) continue;
    const path = `live/tooltips/${hash}.json`;
    if (stableStringify(pub.read(original, path) ?? null) !== stableStringify(document))
      tree[path] = pub.git.writeBlob(json(document));
    if (hasTooltipText(document))
      markers[hash] = createHash('sha256')
        .update(publishableHashInput(document, aliases))
        .digest('hex');
  }
  tree['live/pushed.json'] = pub.git.writeBlob(json(markers));
  return tree;
}
