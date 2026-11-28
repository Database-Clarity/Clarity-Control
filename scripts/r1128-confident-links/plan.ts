import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  compendiumDataSchema,
  exportLegacy,
  isTextlessDescription,
  resolveAlias,
  resolveCompendiumLink,
  sameCell,
  tooltipSchema,
} from '../../packages/core/src/index.js';
import { pendingTooltips } from '../../apps/web/src/features/review/model.js';
import { useAuthStore } from '../../apps/web/src/stores/auth.js';
import { withSandboxPicks, type EditorData } from '../../apps/web/src/stores/data.js';
import { bytes, digest, plan, type Inputs } from '../cutover/confident-links.js';
import { readTooltipFiles } from '../enhanced-arrow/exportAll.js';
import { proveConsumerBytes } from '../r1128-enhanced-arrow/consumer-proof.js';

const [mirror, data, inputs, pinsPath, output] = process.argv.slice(2);
if (!mirror || !data || !inputs || !pinsPath || !output)
  throw new Error(
    'Usage: plan.ts <bare data mirror> <editor-data archive> <inputs> <pins.json> <new output dir>',
  );
const read = (path: string) => readFileSync(path, 'utf8');
const optional = (path: string) => (existsSync(path) ? read(path) : null);
const pins = JSON.parse(read(pinsPath)) as Pick<
  Inputs,
  'editorHead' | 'engineCommit' | 'catalogCommit' | 'compendiumCommit' | 'snapshotAt'
> & { testHead: string; inputSha256: Record<string, string> };
if (!/^[a-f0-9]{40}$/.test(pins.testHead)) throw new Error('Expected a full test-target SHA');
for (const name of [
  'items.json',
  'categories.json',
  'aliases.json',
  'sandboxConflicts.json',
  'effective-aliases.json',
  'compendium.json',
  'bundle.json',
  'liveDescriptions.json',
]) {
  const input = read(join(inputs, name));
  if (digest(input) !== pins.inputSha256[name]) throw new Error(`${name}: input digest mismatch`);
  if (
    name === 'liveDescriptions.json' &&
    input !==
      execFileSync('git', [`--git-dir=${mirror}`, 'show', `${pins.testHead}:${name}`], {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
      })
  )
    throw new Error('liveDescriptions.json: expected exactly the pinned test-target blob');
}
const pinned: Inputs = {
  editorHead: pins.editorHead,
  engineCommit: pins.engineCommit,
  catalogCommit: pins.catalogCommit,
  compendiumCommit: pins.compendiumCommit,
  snapshotAt: pins.snapshotAt,
  itemsJson: read(join(inputs, 'items.json')),
  categoriesJson: read(join(inputs, 'categories.json')),
  aliasesJson: read(join(inputs, 'aliases.json')),
  compendiumJson: read(join(inputs, 'compendium.json')),
  sandboxConflictsJson: read(join(inputs, 'sandboxConflicts.json')),
  inactiveJson: optional(join(data, 'config/inactive.json')),
  aliasGroupsJson: optional(join(data, 'config/alias-groups.json')),
  sandboxPointersJson: optional(join(data, 'config/sandbox-pointers.json')),
  files: readTooltipFiles(data),
};
const bundle = JSON.parse(read(join(inputs, 'bundle.json')));
if (bundle.sourceCommit !== pins.editorHead) throw new Error('Stale Review changes bundle');
const before = withSandboxPicks(
  {
    bundle,
    items: JSON.parse(pinned.itemsJson),
    categories: JSON.parse(pinned.categoriesJson),
    aliases: JSON.parse(pinned.aliasesJson),
  } as EditorData,
  bundle.sandboxPointers,
  JSON.parse(pinned.sandboxConflictsJson!),
);
if (bytes(before.aliases) !== bytes(JSON.parse(read(join(inputs, 'effective-aliases.json')))))
  throw new Error('Pinned effective aliases do not match the Review snapshot');
const manifest = plan(pinned);
const live = JSON.parse(read(join(inputs, 'liveDescriptions.json')));
const owners = new Map<number, Set<number>>();
for (const tooltip of [
  ...Object.values(before.bundle.tooltips),
  ...Object.values(live.perks as Record<string, { hash: number; associated?: number[] }>),
]) {
  for (const reference of tooltip.associated ?? []) {
    const hash = resolveAlias(reference, before.aliases);
    const readers = owners.get(hash) ?? new Set<number>();
    readers.add(tooltip.hash);
    owners.set(hash, readers);
  }
}
const afterBundle = { ...bundle, tooltips: { ...bundle.tooltips } };
const source = compendiumDataSchema.parse(JSON.parse(pinned.compendiumJson));
const changes: typeof manifest.changes = [];
const publishedChanges: { path: string; before: string; after: string }[] = [];
const deferred = [];
const now = Date.parse(pins.snapshotAt);
let added = 0;
for (const change of manifest.changes) {
  if (change.after === null) throw new Error(`${change.path}: forward link plan deletes a file`);
  const tooltip = tooltipSchema.parse(JSON.parse(change.after));
  const old = change.before === null ? undefined : tooltipSchema.parse(JSON.parse(change.before));
  if (bytes(old ?? null) !== bytes(bundle.tooltips[tooltip.hash] ?? null))
    throw new Error(`${change.path}: before-image differs from pinned bundle`);
  const link = tooltip.compendium;
  if (!link) throw new Error(`${change.path}: forward link plan has no link`);
  const match = resolveCompendiumLink(link, source);
  if (match.status !== 'ok' || !('row' in match) || !sameCell(link.snapshot, match.row.cell))
    throw new Error(`${change.path}: snapshot does not match pinned source`);
  const associatedBy = [...(owners.get(tooltip.hash) ?? [])].sort((a, b) => a - b);
  if (!old && isTextlessDescription(tooltip) && associatedBy.length) {
    deferred.push({
      hash: tooltip.hash,
      entry: before.items[tooltip.hash]?.name,
      associatedBy: associatedBy.map((hash) => ({ hash, entry: before.items[hash]?.name })),
      proposedLink: link,
    });
    continue;
  }
  const withoutLink = { ...JSON.parse(change.after), compendium: undefined };
  const expected =
    old === undefined
      ? { hash: tooltip.hash, text: {}, associated: [] }
      : JSON.parse(change.before!);
  if (bytes(withoutLink) !== bytes(expected))
    throw new Error(`${change.path}: non-link fields changed`);
  if (
    JSON.stringify(exportLegacy(old ? [old] : [], now, undefined, before.aliases)) !==
    JSON.stringify(exportLegacy([tooltip], now, undefined, before.aliases))
  )
    throw new Error(`${change.path}: selected export row changed`);
  // Use the last published source for the assembled-file proof. Injecting every saved
  // draft would republish unrelated changes and can fail on pre-existing associations.
  const published = optional(join(data, 'live', change.path));
  const liveEntry = live.perks[tooltip.hash];
  if (published && liveEntry && !('aliasOf' in liveEntry) && !before.aliases[tooltip.hash]) {
    publishedChanges.push({
      path: change.path,
      before: published,
      after: JSON.stringify({ ...JSON.parse(published), compendium: link }),
    });
  }
  if (!old) added++;
  changes.push(change);
  afterBundle.tooltips[tooltip.hash] = tooltip;
}
const after = { ...before, bundle: afterBundle };
const reviewRows = (rows: Awaited<ReturnType<typeof pendingTooltips>>) =>
  rows.map((row) => ({ ...row, tooltip: { ...row.tooltip, compendium: undefined } }));
const review = [];
for (const role of ['maintainer', 'translator'] as const) {
  useAuthStore.setState({ user: { id: 'local-proof', login: 'local-proof', role } });
  const [beforeRows, afterRows] = await Promise.all([
    pendingTooltips(before),
    pendingTooltips(after),
  ]);
  review.push({
    role,
    before: beforeRows.length,
    after: afterRows.length,
    identical: bytes(reviewRows(beforeRows)) === bytes(reviewRows(afterRows)),
  });
}
const stage = bytes({ changes });
const proof = {
  dataHead: pins.editorHead,
  planSha256: digest(stage),
  pins,
  changes: changes.length,
  added,
  updated: changes.length - added,
  snapshotsVerified: manifest.changes.length,
  publishedRowsCompared: publishedChanges.length,
  s3ManifestSha256: digest(bytes(manifest)),
  review,
  deferred,
};
mkdirSync(output);
let outputBytes;
try {
  outputBytes = proveConsumerBytes(data, inputs, publishedChanges, now);
} catch (error) {
  writeFileSync(join(output, 'proof.json'), bytes({ ...proof, consumerError: String(error) }));
  throw error;
}
writeFileSync(join(output, 'proof.json'), bytes({ ...proof, outputs: outputBytes }));
if (
  review.some((lane) => !lane.identical) ||
  Object.values(outputBytes).some((check) => !check.identical)
)
  throw new Error('Candidate changes consumer output or Review changes. See proof.json.');
writeFileSync(join(output, 'manifest.json'), bytes(manifest));
writeFileSync(join(output, 'stage.json'), stage);
console.log(
  JSON.stringify({
    changes: changes.length,
    deferred: deferred.map(({ hash }) => hash),
    review: proof.review,
    publishedRowsCompared: proof.publishedRowsCompared,
    outputs: Object.keys(outputBytes),
  }),
);
