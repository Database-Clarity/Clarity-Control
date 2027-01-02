import { z } from 'zod';
import { draftsSchema, type Drafts } from '../../services/draftStorage';
import { batchDraftsSchema } from '../../services/scheduled/batchDraftSchema';

/** The payload one origin hands another: drafts per storage bucket plus device preferences. */
export const snapshotVersion = 1;
/** postMessage payload cap, in characters of JSON. Larger snapshots go through a file instead. */
export const maxMessageChars = 6 * 1024 * 1024;
/** Cap for an imported file (the escape hatch for what the message cannot carry). */
export const maxFileChars = 48 * 1024 * 1024;
export const maxPrefValueChars = 1024 * 1024;
/** The longest real keys name their dataset URLs (Compendium review and guidance): about 330. */
export const maxPrefKeyChars = 600;

/**
 * `tooltips` is the signed-out bucket; `tooltips:user:<id>` is one account's, and
 * `batch-drafts:user:<id>` holds its drafts for scheduled batches.
 */
export const bucketPattern = /^(tooltips|(tooltips|batch-drafts):user:[A-Za-z0-9_-]{1,64})$/;
export const unownedBucket = 'tooltips';
export const isBatchBucket = (bucket: string) => bucket.startsWith('batch-drafts:');
export const bucketSchema = (bucket: string) =>
  isBatchBucket(bucket) ? batchDraftsSchema : draftsSchema;

/** A bucket's usable drafts, and the keys of those that are not. */
export function readDrafts(bucket: string, value: unknown) {
  const entries: [string, unknown][] =
    typeof value === 'object' && value ? Object.entries(value) : [['', value]];
  const drafts: Drafts = {};
  const unreadable: string[] = [];
  for (const [key, draft] of entries) {
    const read = bucketPattern.test(bucket)
      ? bucketSchema(bucket).safeParse({ [key]: draft }).data?.[key]
      : undefined;
    if (read) drafts[key] = read;
    else unreadable.push(key);
  }
  return { drafts, unreadable };
}

/**
 * Device preference keys that may move. Anything else is refused on receipt, so a snapshot can
 * never write a session token, a sign-in marker, or any other key the app trusts.
 */
const settingPrefixes = [
  'clarity-settings:',
  'description-editor-split',
  'clarity-compendium-tab:',
  'clarity-compendium-advance-ms',
  'clarity-diff-raw:v1',
  'clarity-suggest-recent:v1',
  // Says that the drafts of an earlier save are here (services/save/lateSaves.ts).
  'clarity-save-browser',
];
/** Work that exists only in the browser: what does not move is reported, never passed over. */
const workPrefixes = [
  'clarity-conflicts:v1:',
  'clarity-conflicts:v2:',
  'clarity:global-draft:',
  'clarity-lost-text:v1:',
  'clarity-rejected-drafts:v1:',
  'clarity-draft-notes:v1:',
  'clarity-keyword-dismissals:v1',
  'clarity-compendium-review:v1:',
  'review-scope-restored:',
  'clarity-review-guidance:v1:',
];
export const isWork = (key: string) => workPrefixes.some((prefix) => key.startsWith(prefix));
export const isMovablePref = (key: string) =>
  isWork(key) || settingPrefixes.some((prefix) => key.startsWith(prefix));
/** Unsaved global definitions are drafts too, though they are stored among the preferences. */
export const isGlobalDraft = (key: string) => key.startsWith('clarity:global-draft:');

/** Only the envelope must be right for a snapshot to be read; its entries are checked one by one. */
const envelopeSchema = z.object({
  version: z.literal(snapshotVersion),
  buckets: z.record(z.string(), z.unknown()),
  prefs: z.record(z.string(), z.unknown()),
});
export interface Snapshot {
  version: typeof snapshotVersion;
  buckets: Record<string, Drafts>;
  prefs: Record<string, string>;
}
/** Entries left out because they cannot be used; the rest of the snapshot still moves. */
export interface Skipped {
  drafts: number;
  settings: number;
}

export type ParseResult =
  { ok: true; snapshot: Snapshot; skipped: Skipped } | { ok: false; message: string };

/**
 * Size-checks the raw text BEFORE parsing it, then validates every entry by itself: an unusable
 * draft or setting is left out and counted, and unknown or unsafe preference keys are dropped.
 */
export function parseSnapshot(text: unknown, maxChars: number): ParseResult {
  if (typeof text !== 'string') return { ok: false, message: 'The data is not text.' };
  if (text.length > maxChars)
    return {
      ok: false,
      message: `The data is too large (${(text.length / 1048576).toFixed(1)} MB, limit ${Math.floor(maxChars / 1048576)} MB). Use Export file instead.`,
    };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, message: 'The data is not valid JSON.' };
  }
  const parsed = envelopeSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: 'The data is not a valid draft snapshot.' };
  const snapshot: Snapshot = { version: snapshotVersion, buckets: {}, prefs: {} };
  const skipped: Skipped = { drafts: 0, settings: 0 };
  for (const [bucket, value] of Object.entries(parsed.data.buckets)) {
    const { drafts, unreadable } = readDrafts(bucket, value);
    skipped.drafts += unreadable.length;
    if (Object.keys(drafts).length) snapshot.buckets[bucket] = drafts;
  }
  for (const [key, value] of Object.entries(parsed.data.prefs)) {
    if (!isMovablePref(key)) continue;
    if (
      typeof value === 'string' &&
      key.length <= maxPrefKeyChars &&
      value.length <= maxPrefValueChars
    )
      snapshot.prefs[key] = value;
    else skipped[isGlobalDraft(key) ? 'drafts' : 'settings']++;
  }
  return { ok: true, snapshot, skipped };
}

/** Serializes a snapshot; an over-cap one is refused with a message instead of being sent. */
export function serializeSnapshot(
  snapshot: Snapshot,
  maxChars: number,
): ParseResult & { text?: string } {
  const text = JSON.stringify(snapshot);
  const checked = parseSnapshot(text, maxChars);
  return checked.ok ? { ...checked, text } : checked;
}

export const draftCount = ({ buckets, prefs }: Snapshot) =>
  Object.values(buckets).reduce((sum, drafts) => sum + Object.keys(drafts).length, 0) +
  Object.keys(prefs).filter(isGlobalDraft).length;
/** Everything else that moves: settings, review progress, and the choices of open conflicts. */
export const itemCount = ({ prefs }: Snapshot) =>
  Object.keys(prefs).filter((key) => !isGlobalDraft(key)).length;
export const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

export type { Drafts };
