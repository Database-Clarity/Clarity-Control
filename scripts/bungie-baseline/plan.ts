// Pure planning for the Bungie baseline: no I/O, so the command and the tests share every check.
import { createHash } from 'node:crypto';
import { blobContent } from '../../apps/worker/src/github.js';
import { tooltipSchema, type Tooltip } from '../../packages/core/src/index.js';

export type Files = Record<string, string>;
export type Items = Record<string, { name: string; inGameDescription: string }>;

/** One order on every file system, so planning again gives the same bytes. */
export const sorted = (files: Files) =>
  Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

const target =
  /^(https:\/\/github\.com\/|git@github\.com:)Database-Clarity\/Live-Clarity-Database(\.git)?$/;
/** Every URL the clone fetches from and pushes to is the real repository, or the rehearsal's. */
export function assertTarget(urls: string[], rehearsal?: string): void {
  if (rehearsal === '' || /github\.com/i.test(rehearsal ?? ''))
    throw new Error(`A rehearsal never uses GitHub; name a copy, not "${rehearsal}"`);
  const wrong = urls.find((url) => (rehearsal ? url !== rehearsal : !target.test(url)));
  if (!urls.length || wrong !== undefined)
    throw new Error(`origin is not ${rehearsal ?? 'Live-Clarity-Database'}: ${wrong}`);
}

export interface Change {
  path: string;
  hash: number;
  /** `added`: a whole new snapshot. `named`: only the name, in a snapshot that had none. */
  kind: 'added' | 'named';
  after: string;
}

export interface Baseline {
  changes: Change[];
  /** Snapshots whose description differs from today's: they keep it, so their row stays open. */
  openDrift: number[];
  skipped: { complete: number; withoutEnglish: number; notInGame: number[] };
}

export const sha256 = (bytes: string) => createHash('sha256').update(bytes).digest('hex');

/** The new file adds lines inside bungieSnapshot and changes no other byte; anything else throws. */
export function assertOnlySnapshotAdded(before: string, after: string): void {
  const withoutSnapshot = (bytes: string) =>
    JSON.stringify({ ...JSON.parse(bytes), bungieSnapshot: undefined });
  const a = before.split('\n');
  const b = after.split('\n');
  const start = a.findIndex((line, index) => line !== b[index]);
  const kept = [...b.slice(0, start), ...b.slice(start + b.length - a.length)];
  if (
    b.length <= a.length ||
    kept.join('\n') !== before ||
    withoutSnapshot(before) !== withoutSnapshot(after)
  )
    throw new Error('The change is not limited to bungieSnapshot');
}

export function planBaseline(files: Files, items: Items, snapshotAt: string): Baseline {
  const plan: Baseline = {
    changes: [],
    openDrift: [],
    skipped: { complete: 0, withoutEnglish: 0, notInGame: [] },
  };
  for (const [path, before] of sorted(files)) {
    // The stored key order, which schema parsing would change.
    const stored = JSON.parse(before) as Tooltip;
    const { hash, text } = tooltipSchema.parse(stored);
    if (path !== `tooltips/${hash}.json` || blobContent(stored) !== before)
      throw new Error(`Unexpected file layout: ${path}`);
    const item = items[hash];
    const snapshot = stored.bungieSnapshot;
    if (!text.en?.text.trim()) {
      plan.skipped.withoutEnglish++;
      continue;
    }
    if (!item) {
      plan.skipped.notInGame.push(hash);
      continue;
    }
    const { name, inGameDescription: description } = item;
    if (snapshot && snapshot.description !== description) plan.openDrift.push(hash);
    if (snapshot?.name !== undefined) {
      plan.skipped.complete++;
      continue;
    }
    const entries = Object.entries(stored);
    const next = snapshot
      ? { ...stored, bungieSnapshot: { name, ...snapshot } }
      : Object.fromEntries([
          // Before the last key, so no existing line gains or loses its comma.
          ...entries.slice(0, -1),
          ['bungieSnapshot', { name, description, snapshotAt }],
          ...entries.slice(-1),
        ]);
    const after = blobContent(next);
    tooltipSchema.parse(JSON.parse(after));
    assertOnlySnapshotAdded(before, after);
    plan.changes.push({ path, hash, kind: snapshot ? 'named' : 'added', after });
  }
  return plan;
}
