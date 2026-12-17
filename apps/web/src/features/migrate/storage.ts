import { z } from 'zod';
import { createIndexedDbBucket, type DraftStorage, type Drafts } from '../../services/draftStorage';
import { mergePrefs, mergeSnapshot, type MergeOutcome } from './merge';
import {
  bucketPattern,
  bucketSchema,
  isGlobalDraft,
  isMovablePref,
  readDrafts,
  snapshotVersion,
  unownedBucket,
  type Snapshot,
} from './snapshot';

/** The browser storage the migration touches, injectable so every flow runs without a browser. */
export interface MigrateIO {
  listBuckets(): Promise<string[]>;
  open(bucket: string): DraftStorage;
  /** The same bucket as it is stored, unreadable drafts included. */
  openRaw(bucket: string): DraftStorage;
  prefs: Pick<Storage, 'getItem' | 'setItem' | 'length' | 'key'>;
}

function listDraftKeys(): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('clarity-editor-v2', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('drafts');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const keys = db.transaction('drafts', 'readonly').objectStore('drafts').getAllKeys();
      keys.onerror = () => {
        db.close();
        reject(keys.error);
      };
      keys.onsuccess = () => {
        db.close();
        resolve(keys.result.filter((key): key is string => typeof key === 'string'));
      };
    };
  });
}

const storedSchema = z.record(z.string(), z.unknown()) as unknown as z.ZodType<Drafts>;

export const browserIO = (): MigrateIO => ({
  listBuckets: listDraftKeys,
  open: (bucket) => createIndexedDbBucket(bucket, bucketSchema(bucket)),
  openRaw: (bucket) => createIndexedDbBucket(bucket, storedSchema),
  prefs: localStorage,
});

export interface Collected {
  snapshot: Snapshot;
  /** Drafts (or, without a key, whole buckets) that could not be read: left alone and reported. */
  unreadable: { bucket: string; key?: string }[];
}

export async function collectSnapshot(io: MigrateIO): Promise<Collected> {
  const buckets: Snapshot['buckets'] = {};
  const unreadable: Collected['unreadable'] = [];
  for (const bucket of (await io.listBuckets()).filter((key) => bucketPattern.test(key))) {
    try {
      const read = readDrafts(bucket, await io.openRaw(bucket).read());
      if (Object.keys(read.drafts).length) buckets[bucket] = read.drafts;
      unreadable.push(...read.unreadable.map((key) => ({ bucket, key })));
    } catch {
      unreadable.push({ bucket });
    }
  }
  const prefs: Snapshot['prefs'] = {};
  for (let index = 0; index < io.prefs.length; index++) {
    const key = io.prefs.key(index);
    const value = key === null ? null : io.prefs.getItem(key);
    if (key !== null && value !== null && isMovablePref(key)) prefs[key] = value;
  }
  return { snapshot: { version: snapshotVersion, buckets, prefs }, unreadable };
}

async function readTargets(snapshot: Snapshot, open: (bucket: string) => DraftStorage) {
  const current: Record<string, Drafts> = {};
  for (const bucket of new Set([...Object.keys(snapshot.buckets), unownedBucket]))
    current[bucket] = await open(bucket).read();
  return current;
}

async function plan(snapshot: Snapshot, io: MigrateIO, open: (bucket: string) => DraftStorage) {
  const current = await readTargets(snapshot, open);
  const outcome = mergeSnapshot(current, snapshot);
  const landed = (bucket: string, hash: string) => {
    const sent = snapshot.buckets[bucket]?.[hash];
    return [bucket, unownedBucket].find(
      (place) =>
        sent !== undefined &&
        JSON.stringify((outcome.writes[place] ?? current[place])?.[hash]) === JSON.stringify(sent),
    );
  };
  return { outcome, prefs: mergePrefs((key) => io.prefs.getItem(key), snapshot.prefs, landed) };
}

/** What a merge WOULD do, without writing anything (the confirmation screen). */
export const previewMerge = (snapshot: Snapshot, io: MigrateIO) =>
  plan(snapshot, io, (bucket) => io.open(bucket));

export interface ApplyResult {
  outcome: MergeOutcome;
  globalDraftsAdded: number;
  prefsAdded: number;
  prefsSkipped: number;
  /** Items left on the sending side: this browser's differ, or it had no room for them. */
  kept: number;
}

/**
 * Merges the snapshot into this browser. Every bucket is read first and written only through its
 * compare-and-set, so a draft another tab saved meanwhile is never overwritten (the write fails
 * and the caller reports it). Importing the same snapshot twice changes nothing the second time.
 */
export async function applySnapshot(snapshot: Snapshot, io: MigrateIO): Promise<ApplyResult> {
  const storages = new Map<string, DraftStorage>();
  const open = (bucket: string) => {
    let storage = storages.get(bucket);
    if (!storage) storages.set(bucket, (storage = io.open(bucket)));
    return storage;
  };
  const { outcome, prefs } = await plan(snapshot, io, open);
  for (const [bucket, drafts] of Object.entries(outcome.writes)) await open(bucket).write(drafts);
  let { kept } = prefs;
  let prefsAdded = 0;
  let globalDraftsAdded = 0;
  for (const [key, value] of Object.entries(prefs.writes)) {
    try {
      io.prefs.setItem(key, value);
      if (isGlobalDraft(key)) globalDraftsAdded++;
      else prefsAdded++;
    } catch {
      // A full or blocked localStorage costs only that item, which stays on the sending side.
      kept++;
    }
  }
  return { outcome, globalDraftsAdded, prefsAdded, prefsSkipped: prefs.skipped, kept };
}

/**
 * Removes from THIS browser the drafts the other side confirmed it holds, but only where the
 * draft still equals what was sent (one edited since stays). Called only after an explicit click.
 */
export async function clearMoved(
  sent: Snapshot,
  stored: Record<string, string[]>,
  io: MigrateIO,
): Promise<number> {
  let removed = 0;
  for (const [bucket, hashes] of Object.entries(stored)) {
    const sentDrafts = sent.buckets[bucket];
    if (!sentDrafts || !bucketPattern.test(bucket)) continue;
    // As stored, so that a draft nobody could read is written back untouched.
    const storage = io.openRaw(bucket);
    const raw = await storage.read();
    const current = readDrafts(bucket, raw).drafts;
    const next = { ...raw };
    for (const hash of new Set(hashes)) {
      // Own keys only: a hash such as `constructor` must never match an inherited property.
      const draft = Object.hasOwn(sentDrafts, hash) ? sentDrafts[hash] : undefined;
      if (
        draft &&
        Object.hasOwn(current, hash) &&
        JSON.stringify(current[hash]) === JSON.stringify(draft)
      ) {
        delete next[hash];
        removed++;
      }
    }
    if (Object.keys(next).length !== Object.keys(raw).length) await storage.write(next);
  }
  return removed;
}
