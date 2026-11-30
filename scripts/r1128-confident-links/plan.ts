import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  associationHash,
  associationSchema,
  compendiumDataSchema,
  exportLegacy,
  isTextlessDescription,
  languages,
  resolveAlias,
  resolveCompendiumLink,
  sameCell,
  tooltipSchema,
  type AssociationInput,
} from '../../packages/core/src/index.js';
import { pendingTooltips } from '../../apps/web/src/features/review/model.js';
import { laneEntries } from '../../apps/web/src/features/review/lanes.js';
import { useAuthStore } from '../../apps/web/src/stores/auth.js';
import { withSandboxPicks, type EditorData } from '../../apps/web/src/stores/data.js';
import { bytes, digest, plan, type Inputs } from '../cutover/confident-links.js';
import { readTooltipFiles } from '../enhanced-arrow/exportAll.js';
import { proveConsumerBytes } from '../r1128-enhanced-arrow/consumer-proof.js';
import { markupImports } from '../../packages/core/src/markup/prepare.js';

const [mirror, data, inputs, pinsPath, output] = process.argv.slice(2);
if (!mirror || !data || !inputs || !pinsPath || !output)
  throw new Error(
    'Usage: plan.ts <bare data mirror> <editor-data archive> <inputs> <pins.json> <new output dir>',
  );
const read = (path: string) => readFileSync(path, 'utf8');
const git = (...args: string[]) =>
  execFileSync('git', [`--git-dir=${mirror}`, ...args], { maxBuffer: 32 * 1024 * 1024 });
const pins = JSON.parse(read(pinsPath)) as Pick<
  Inputs,
  'editorHead' | 'engineCommit' | 'catalogCommit' | 'compendiumCommit' | 'snapshotAt'
> & { testHead: string; inputSha256: Record<string, string> };
if (![pins.testHead, pins.editorHead].every((head) => /^[a-f0-9]{40}$/.test(head)))
  throw new Error('Expected full data and test-target SHAs');
const held = git('show', `${pins.testHead}:liveDescriptions.json`);
const dataPaths = new Set<string>();
for (const row of git('ls-tree', '-rz', pins.editorHead).toString().split('\0').filter(Boolean)) {
  const tab = row.indexOf('\t');
  const [, type, blob] = row.slice(0, tab).split(' ');
  const path = row.slice(tab + 1);
  if (type !== 'blob') throw new Error(`${path}: unexpected non-blob data entry`);
  const raw = readFileSync(join(data, path));
  const actual = createHash('sha1').update(`blob ${raw.length}\0`).update(raw).digest('hex');
  if (actual !== blob) throw new Error(`${path}: archive differs from the pinned data tree`);
  dataPaths.add(path);
}
for (const entry of readdirSync(data, { recursive: true, withFileTypes: true })) {
  if (entry.isDirectory()) continue;
  const path = relative(data, join(entry.parentPath, entry.name)).replaceAll('\\', '/');
  if (!entry.isFile() || !dataPaths.has(path)) throw new Error(`${path}: unpinned archive path`);
}
const optional = (path: string) => (dataPaths.has(path) ? read(join(data, path)) : null);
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
  inactiveJson: optional('config/inactive.json'),
  aliasGroupsJson: optional('config/alias-groups.json'),
  sandboxPointersJson: optional('config/sandbox-pointers.json'),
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
  ...Object.values(live.perks as Record<string, { hash: number; associated?: AssociationInput[] }>),
]) {
  for (const reference of tooltip.associated ?? []) {
    const hash = resolveAlias(associationHash(reference), before.aliases);
    const readers = owners.get(hash) ?? new Set<number>();
    readers.add(tooltip.hash);
    owners.set(hash, readers);
  }
}
const afterBundle = { ...bundle, tooltips: { ...bundle.tooltips } };
const source = compendiumDataSchema.parse(JSON.parse(pinned.compendiumJson));
const changes: typeof manifest.changes = [];
const addedHashes = new Set<number>();
let publishedRowsCompared = 0;
const publicationImages: { path: string; before: string; after: string }[] = [];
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
  const published = optional(`live/${change.path}`);
  const liveEntry = live.perks[tooltip.hash];
  if (published && liveEntry && !('aliasOf' in liveEntry) && !before.aliases[tooltip.hash]) {
    const previous = tooltipSchema.parse(JSON.parse(published));
    publicationImages.push({
      path: `live/${change.path}`,
      before: published,
      after: bytes({ ...previous, compendium: link }),
    });
    publishedRowsCompared++;
  }
  if (!old) {
    added++;
    addedHashes.add(tooltip.hash);
  }
  changes.push(change);
  afterBundle.tooltips[tooltip.hash] = tooltip;
}
// An absent import target becoming textless would change the production export
// check. Inspect every source, including the saved/published globals and queues.
for (const path of dataPaths) {
  if (
    !/^(?:tooltips\/|live\/tooltips\/|globals\/(?:entries\/|live\/)|schedule\/)/.test(path) ||
    !path.endsWith('.json')
  )
    continue;
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      for (const line of markupImports(value.replaceAll('\r', ''))) {
        const target = / from (\d+) *$/.exec(line)?.[1];
        if (target && addedHashes.has(resolveAlias(Number(target), before.aliases)))
          throw new Error(`${path}: import targets new textless record ${target}`);
      }
    } else if (value && typeof value === 'object') {
      if (
        path.startsWith('schedule/') &&
        'associated' in value &&
        Array.isArray(value.associated)
      ) {
        for (const reference of value.associated) {
          const target = associationSchema.safeParse(reference);
          if (target.success && addedHashes.has(resolveAlias(target.data.hash, before.aliases)))
            throw new Error(
              `${path}: scheduled association targets new textless record ${target.data.hash}`,
            );
        }
      }
      for (const child of Object.values(value)) visit(child);
    }
  };
  visit(JSON.parse(read(join(data, path))));
}
const after = { ...before, bundle: afterBundle };
const reviewRows = (rows: Awaited<ReturnType<typeof pendingTooltips>>) =>
  rows.map((row) => ({ ...row, tooltip: { ...row.tooltip, compendium: undefined } }));
useAuthStore.setState({ user: { id: 'local-proof', login: 'local-proof', role: 'maintainer' } });
const [oldReview, newReview] = await Promise.all([pendingTooltips(before), pendingTooltips(after)]);
if (bytes(reviewRows(oldReview)) !== bytes(reviewRows(newReview)))
  throw new Error('Candidate changes maintainer Review rows');
if (!before.bundle.translationPublish)
  throw new Error('Pinned bundle lacks translator Review lanes');
const review = [
  { role: 'maintainer', before: oldReview.length, after: newReview.length, identical: true },
  ...languages
    .filter((lang) => lang !== 'en')
    .map((lang) => {
      const oldLanes = laneEntries(before, [lang], new Set());
      const newLanes = laneEntries(after, [lang], new Set());
      return {
        role: 'translator',
        lang,
        before: oldLanes.length,
        after: newLanes.length,
        identical: bytes(reviewRows(oldLanes)) === bytes(reviewRows(newLanes)),
      };
    }),
];
if (review.some((lane) => !lane.identical))
  throw new Error('Candidate changes translator Review rows');
const stage = bytes({ changes });
const proof = {
  dataHead: pins.editorHead,
  planSha256: digest(stage),
  pins,
  changes: changes.length,
  added,
  updated: changes.length - added,
  snapshotsVerified: manifest.changes.length,
  publishedRowsCompared,
  s3ManifestSha256: digest(bytes(manifest)),
  review,
  deferred,
};
mkdirSync(output);
let outputBytes;
try {
  // Start with the actual converter bytes. Only differences in the independently
  // exported before/after source rows can change that baseline.
  outputBytes = proveConsumerBytes(data, inputs, publicationImages, now, held);
} catch (error) {
  writeFileSync(join(output, 'proof.json'), bytes({ ...proof, consumerError: String(error) }));
  throw error;
}
writeFileSync(join(output, 'proof.json'), bytes({ ...proof, outputs: outputBytes }));
if (Object.values(outputBytes).some((check) => !check.identical))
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
