import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  aliasGroupsPath,
  aliasGroupsSchema,
  composeAliases,
  enhancedPublishPairs,
  inactiveMovesPath,
  inactiveMovesSchema,
  inactivePublishableHash,
  pushedSchema,
  sandboxConflictsSchema,
  sandboxPointersPath,
  sandboxPointersSchema,
  tooltipSchema,
  type Tooltip,
} from '@clarity/core';
import { configSchema } from '@clarity/export/config';
import { pendingTooltips } from '../../apps/web/src/features/review/model';
import type { EditorData } from '../../apps/web/src/stores/data';
import { readInputs, readTooltipFiles } from '../enhanced-arrow/exportAll';
import { compare, consumerMatrix, publishPreview } from './consumer';
import { approvedPlan, exclusive, json, read } from './plan';

// proof <snapshot> <catalog> <disposable bare repo> <generator SHA> <test-live SHA>
//       <plan.json> <approved SHA-256> <out.json>
const [, dataDir, catalogDir, repo, generatorSha, liveHead, planFile, planSha, out] =
  process.argv.slice(2);
if (
  ![dataDir, catalogDir, repo, planFile, planSha, out].every(Boolean) ||
  ![generatorSha, liveHead].every((sha) => /^[a-f0-9]{40}$/.test(sha ?? ''))
)
  throw new Error(
    'Supply the snapshot, pinned catalog and live commit, approved plan, and proof path',
  );

const plan = approvedPlan(planFile!, planSha!);
const readJson = (path: string) => JSON.parse(read(path)) as unknown;
const optional = <T>(path: string, detect: (raw: unknown) => T) =>
  existsSync(join(dataDir!, path)) ? detect(readJson(join(dataDir!, path))) : undefined;
const { items: sourceItems, aliases, facts } = readInputs(catalogDir!);
const items = sourceItems as EditorData['items'];
const categories = readJson(join(catalogDir!, 'categories.json')) as EditorData['categories'];
const groups = optional(aliasGroupsPath, aliasGroupsSchema.parse);
const pointers = optional(sandboxPointersPath, sandboxPointersSchema.parse);
const moves = optional(inactiveMovesPath, inactiveMovesSchema.parse) ?? {};
const pushed = pushedSchema.parse(readJson(join(dataDir!, 'live/pushed.json')));
const conflicts = sandboxConflictsSchema.parse(
  readJson(join(catalogDir!, 'sandboxConflicts.json')),
);
const composed = composeAliases(aliases, groups, items, conflicts, pointers);
if (composed.issues.length) throw new Error(`Alias drift: ${JSON.stringify(composed.issues)}`);

const parseTooltip = (bytes: string) => tooltipSchema.parse(JSON.parse(bytes));
const saved = Object.fromEntries(
  Object.values(readTooltipFiles(dataDir!)).map((bytes) => {
    const tooltip = parseTooltip(bytes);
    return [tooltip.hash, tooltip];
  }),
);
const before = { ...saved };
const after = { ...saved };
for (const change of plan.changes) {
  const bytes = read(join(dataDir!, change.path));
  if (bytes !== change.before && bytes !== change.after)
    throw new Error(`Snapshot has an unexpected version of ${change.path}`);
  const original = parseTooltip(change.before);
  before[original.hash] = original;
  after[original.hash] = parseTooltip(change.after);
}
const data = (tooltips: Record<string, Tooltip>): EditorData => ({
  items,
  categories,
  aliases: composed.aliases,
  bundle: {
    sourceCommit: plan.head,
    tooltips,
    aliasGroups: groups,
    sandboxPointers: pointers,
    inactiveMoves: moves,
    pushed,
  } as EditorData['bundle'],
});

const projects = join(dataDir!, 'exports/projects');
const configured = readdirSync(projects)
  .filter((name) => name.endsWith('.json'))
  .flatMap((name) => {
    const project = configSchema.parse(readJson(join(projects, name)));
    return [...project.files, ...(project.retained ?? []).map(({ snapshot }) => snapshot)];
  });
const inventory = Object.fromEntries(
  Object.entries(items).map(([hash, item]) => [
    hash,
    { displayProperties: { description: item.inGameDescription } },
  ]),
);
const build = consumerMatrix({ items, categories }, inventory, configured);
const asOf = new Date(process.env.PAIR_PROOF_TIME ?? '2026-11-28T19:25:42Z');
const preview = publishPreview(repo!, plan.head, liveHead!, {
  repo: 'Database-Clarity/Live-Clarity-Database',
  dataBranch: 'editor-data',
  liveBranch: 'converter-v2-test',
  publicKey: '',
  keyFingerprint: '',
  publisherSha: '',
  generatorSha: generatorSha!,
  aliases,
  sandboxConflicts: conflicts,
  facts,
  aliasFacts: { generatorSha: generatorSha!, items },
  now: () => asOf.valueOf(),
  runUrl: '',
});
const changed = async (docs: Tooltip[]) =>
  new Set(
    (
      await Promise.all(
        docs.map(async (tooltip) =>
          pushed[tooltip.hash] !== (await inactivePublishableHash(tooltip, composed.aliases, moves))
            ? [tooltip.hash]
            : [],
        ),
      )
    ).flat(),
  );
const beforeRows = await pendingTooltips(data(before));
const afterRows = await pendingTooltips(data(after));
const status = (rows: typeof beforeRows, hash: number) => {
  const entry = rows.find((row) => row.tooltip.hash === hash);
  return !entry ? 'clean' : entry.isNew ? 'new' : entry.markerOnly ? 'marker only' : 'pending';
};
const selections = enhancedPublishPairs.map(({ base, enhanced }) => [base, enhanced]);
const proof = [];
for (const hashes of [...selections, selections.flat()]) {
  const original = hashes.map((hash) => before[hash]!);
  const merged = hashes.map((hash) => after[hash]!);
  const comparison = compare(
    build(preview(original, await changed(original))),
    build(preview(merged, await changed(merged))),
  );
  proof.push({ hashes, ...comparison });
}
const review = selections.flat().map((hash) => ({
  hash,
  before: status(beforeRows, hash),
  after: status(afterRows, hash),
}));
exclusive(out!, json({ head: plan.head, planSha, generatorSha, liveHead, asOf, review, proof }));
if (proof.some(({ differences }) => Object.keys(differences).length))
  throw new Error(`Consumer output changed. See ${out}`);
console.log(
  proof.map(({ hashes, outputs }) => `${hashes.join('+')} ${outputs}/${outputs}`).join('\n'),
);
