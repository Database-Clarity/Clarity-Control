import { type Drafts } from '../../services/draftStorage';
import { readProgress } from '../compendium/reviewProgress';
import { isBatchBucket, isWork, unownedBucket, type Snapshot } from './snapshot';

export interface BucketPlan {
  /** Drafts the target bucket does not have: added as they are. */
  added: string[];
  /** Already there with identical content: nothing to do. */
  identical: string[];
  /** The target has a DIFFERENT draft for the same tooltip: the target's is kept untouched. */
  conflicts: string[];
}

/** Pure per-tooltip merge: existing drafts are never replaced. */
export function planBucket(existing: Drafts, incoming: Drafts): BucketPlan {
  const plan: BucketPlan = { added: [], identical: [], conflicts: [] };
  for (const [hash, draft] of Object.entries(incoming)) {
    const current = existing[hash];
    if (!current) plan.added.push(hash);
    else if (JSON.stringify(current) === JSON.stringify(draft)) plan.identical.push(hash);
    else plan.conflicts.push(hash);
  }
  return plan;
}

export interface MergeOutcome {
  /** Buckets whose stored content changes, with their full new content. */
  writes: Record<string, Drafts>;
  /** Per bucket, the hashes now safely held on this side with the sent content. */
  stored: Record<string, string[]>;
  added: number;
  identical: number;
  /** Conflicts parked in the signed-out bucket, where the adopt / keep-separate flow handles them. */
  keptSeparate: number;
  /** Conflicts with nowhere safe to go: offered as a file, and left untouched at the source. */
  unplaced: Snapshot['buckets'];
}

/**
 * Merges a whole snapshot into the current buckets. A conflicting account draft goes to the
 * signed-out bucket when that slot is free (or already identical); anything else is `unplaced`.
 * Pure: reads `current`, never mutates it, and never produces a write that replaces a draft.
 */
export function mergeSnapshot(current: Record<string, Drafts>, snapshot: Snapshot): MergeOutcome {
  const writes: Record<string, Drafts> = {};
  const stored: Record<string, string[]> = {};
  const unplaced: Snapshot['buckets'] = {};
  let added = 0;
  let identical = 0;
  let keptSeparate = 0;
  const base = (bucket: string): Drafts => writes[bucket] ?? current[bucket] ?? {};
  const keep = (bucket: string, hash: string) => (stored[bucket] ??= []).push(hash);
  const sorted = Object.entries(snapshot.buckets).sort(([a], [b]) =>
    a === unownedBucket ? -1 : b === unownedBucket ? 1 : a.localeCompare(b),
  );
  for (const [bucket, incoming] of sorted) {
    const plan = planBucket(current[bucket] ?? {}, incoming);
    if (plan.added.length) {
      writes[bucket] = {
        ...base(bucket),
        ...Object.fromEntries(plan.added.map((h) => [h, incoming[h]!])),
      };
      added += plan.added.length;
      plan.added.forEach((hash) => keep(bucket, hash));
    }
    identical += plan.identical.length;
    plan.identical.forEach((hash) => keep(bucket, hash));
    for (const hash of plan.conflicts) {
      const draft = incoming[hash]!;
      // Only an account's tooltip drafts have a signed-out place to wait in.
      const parks = bucket !== unownedBucket && !isBatchBucket(bucket);
      const parked = parks ? base(unownedBucket)[hash] : undefined;
      if (parks && !parked) {
        writes[unownedBucket] = { ...base(unownedBucket), [hash]: draft };
        keptSeparate++;
        keep(bucket, hash);
      } else if (parks && JSON.stringify(parked) === JSON.stringify(draft)) {
        keep(bucket, hash);
      } else {
        (unplaced[bucket] ??= {})[hash] = draft;
      }
    }
  }
  return { writes, stored, added, identical, keptSeparate, unplaced };
}

/**
 * Compendium decisions of both sides, this browser's first. `text` is null when nothing is added;
 * `differs` when a sent decision is not held here, or either side cannot be read.
 */
function addDecisions(existing: string, incoming: string) {
  try {
    const mine = readProgress({ getItem: () => existing }, '');
    const theirs = readProgress({ getItem: () => incoming }, '');
    const decisions = { ...theirs.decisions, ...mine.decisions };
    const added = Object.keys(decisions).length > Object.keys(mine.decisions).length;
    return {
      text: added ? JSON.stringify({ ...mine, decisions }) : null,
      differs: Object.entries(theirs.decisions).some(
        ([hash, sent]) => JSON.stringify(decisions[hash]) !== JSON.stringify(sent),
      ),
    };
  } catch {
    return { text: null, differs: true };
  }
}

/** The last part is a draft's key: a tooltip's hash, or a global's stable ID. */
const conflictKey = /^clarity-conflicts:v2:(.+):(\d+|g_[A-Za-z0-9_-]{8,80})$/;
const oldConflicts = 'clarity-conflicts:v1:';

/** The earlier format kept an account's conflicts under one key: one key each, as the app does. */
function splitConflicts(prefs: Snapshot['prefs']): Snapshot['prefs'] {
  const split = { ...prefs };
  for (const [key, value] of Object.entries(prefs)) {
    if (!key.startsWith(oldConflicts)) continue;
    delete split[key];
    try {
      for (const session of Object.values(JSON.parse(value) as Record<string, { hash: number }>))
        split[`clarity-conflicts:v2:${key.slice(oldConflicts.length)}:${session.hash}`] ??=
          JSON.stringify(session);
    } catch {
      // The app discards a damaged record too; the sending side keeps it.
    }
  }
  return split;
}

/**
 * Preferences are added only where this browser has no value yet; an existing value wins, except
 * that Compendium decisions this browser lacks are added to its own. The choices of an open
 * conflict follow their draft to the bucket it `landed` in, and stay behind without it: on
 * another draft they would decide the wrong text.
 * `kept` counts unsaved work that stays on the sending side because this browser's differs.
 */
export function mergePrefs(
  existing: (key: string) => string | null,
  prefs: Snapshot['prefs'],
  landed: (bucket: string, hash: string) => string | undefined = () => undefined,
): { writes: Record<string, string>; skipped: number; kept: number } {
  const writes: Record<string, string> = {};
  let skipped = 0;
  let kept = 0;
  for (const [sentKey, value] of Object.entries(splitConflicts(prefs))) {
    const conflict = conflictKey.exec(sentKey);
    let key = sentKey;
    if (conflict) {
      const [, account, hash] = conflict;
      const bucket = account === 'signed-out' ? unownedBucket : `${unownedBucket}:user:${account}`;
      const here = landed(bucket, hash!);
      if (!here) continue;
      if (here !== bucket) key = `clarity-conflicts:v2:signed-out:${hash}`;
    }
    const current = writes[key] ?? existing(key);
    if (current === null) {
      writes[key] = value;
      continue;
    }
    const { text, differs } = key.startsWith('clarity-compendium-review:v1:')
      ? addDecisions(current, value)
      : { text: null, differs: isWork(key) && current !== value };
    if (text) writes[key] = text;
    else skipped++;
    if (differs) kept++;
  }
  return { writes, skipped, kept };
}
