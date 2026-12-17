import {
  compendiumLinkRefSchema,
  languages,
  publishOpIdSchema,
  stableStringify,
  tooltipSchema,
  type Tooltip,
} from '@clarity/core';
import { z } from 'zod';
import {
  translationRevisionsSchema,
  type TranslationRevisions,
} from '../../../../packages/core/src/translationRevision';
import { isPendingLink, pendingCell } from './pendingCopy';

export const draftSchema = z.object({
  base: tooltipSchema,
  next: tooltipSchema,
  changedAt: z.iso.datetime().optional(),
  translationRevisions: translationRevisionsSchema.optional(),
  compendiumReviewAt: z.iso.datetime().optional(),
  /**
   * Only in storage: the links of a draft made while its Compendium copy was still loading, which
   * `base` and `next` then leave out. An older build ignores this and sees a link neither side
   * changed, so a save from there still keeps the stored one (the Worker's three-way merge).
   */
  pendingLinks: z
    .object({
      base: compendiumLinkRefSchema.optional(),
      next: compendiumLinkRefSchema.optional(),
    })
    .optional(),
});

/**
 * A later version keeps drafts of globals in the same bucket, under `g_<id>`. This one, its undo
 * target, never reads, shows, or saves them; every write of the bucket leaves them as they are.
 */
const globalDrafts = (stored: unknown, keep: boolean) =>
  Object.fromEntries(Object.entries(stored ?? {}).filter(([key]) => key.startsWith('g_') === keep));

export const draftsSchema = z.preprocess(
  (stored) => (z.core.util.isPlainObject(stored) ? globalDrafts(stored, false) : stored),
  z
    .record(z.string(), draftSchema)
    .refine(
      (drafts) =>
        Object.entries(drafts).every(
          ([key, { base, next }]) => key === String(base.hash) && base.hash === next.hash,
        ),
      'Draft keys and tooltip hashes must match',
    ),
);
export type Drafts = z.infer<typeof draftsSchema>;

type Sides = Pick<Drafts[string], 'base' | 'next'>;
/** Whether the draft holds a Compendium copy that is still loading (pendingCopy.ts). */
export const pendingDraft = ({ base, next }: Sides) =>
  isPendingLink(base.compendium) || isPendingLink(next.compendium);

/** The drafts as stored: a copy that is still loading is named, never written as if it were one. */
function toStored(drafts: Drafts): Drafts {
  if (!Object.values(drafts).some(pendingDraft)) return drafts;
  const ref = ({ compendium: link }: Tooltip) => {
    if (!isPendingLink(link)) return;
    const { snapshot, ...rest } = link;
    return { ...rest, copy: snapshot.pendingCopy };
  };
  const bare = (tooltip: Tooltip) =>
    isPendingLink(tooltip.compendium) ? { ...tooltip, compendium: undefined } : tooltip;
  return Object.fromEntries(
    Object.entries(drafts).map(([key, draft]) => [
      key,
      pendingDraft(draft)
        ? {
            ...draft,
            base: bare(draft.base),
            next: bare(draft.next),
            pendingLinks: { base: ref(draft.base), next: ref(draft.next) },
          }
        : draft,
    ]),
  );
}

function fromStored(drafts: Drafts): Drafts {
  return Object.fromEntries(
    Object.entries(drafts).map(([key, { pendingLinks, ...draft }]) => {
      for (const side of ['base', 'next'] as const) {
        const ref = pendingLinks?.[side];
        if (!ref) continue;
        const { copy, ...link } = ref;
        draft[side] = { ...draft[side], compendium: { ...link, snapshot: pendingCell(copy) } };
      }
      return [key, draft];
    }),
  );
}

/** Keep the review marker only while its snapshot is still the pending Compendium change. */
export function retainedCompendiumReview(
  draft: Drafts[string] | undefined,
  base: Tooltip,
  next: Tooltip,
  allowRestamp = false,
): { compendiumReviewAt: string } | undefined {
  const reviewed = draft?.next.compendium;
  const pending = next.compendium;
  if (!draft?.compendiumReviewAt || reviewed?.snapshotAt !== draft.compendiumReviewAt || !pending)
    return;
  if (allowRestamp) {
    // English save preparation can stamp the same reviewed cell again before reporting a conflict.
    const content = (link: Tooltip['compendium']) =>
      stableStringify({ ...link, snapshotAt: undefined });
    if (content(reviewed) !== content(pending) || content(base.compendium) === content(pending))
      return;
  } else {
    if (reviewed !== pending && stableStringify(reviewed) !== stableStringify(pending)) return;
    if (
      base.compendium?.snapshotAt === pending.snapshotAt &&
      stableStringify(base.compendium) === stableStringify(pending)
    )
      return;
  }
  return { compendiumReviewAt: pending.snapshotAt };
}

/** A text edit supersedes any pending stamp for that language. */
export function retainedRevisions(
  revisions: TranslationRevisions | undefined,
  previous: Tooltip,
  next: Tooltip,
): TranslationRevisions | undefined {
  if (!revisions) return undefined;
  const retained: TranslationRevisions = {};
  for (const lang of languages) {
    if (lang === 'en') continue;
    const proof = revisions[lang];
    if (proof && next.text[lang] && previous.text[lang]?.text === next.text[lang].text)
      retained[lang] = proof;
  }
  return Object.keys(retained).length ? retained : undefined;
}

/** The local change time is display metadata, independent of the draft's content. */
export function sameDraftContent(a: Drafts[string], b: Drafts[string]): boolean {
  return (
    stableStringify(a.base) === stableStringify(b.base) &&
    stableStringify(a.next) === stableStringify(b.next) &&
    stableStringify(a.translationRevisions ?? {}) === stableStringify(b.translationRevisions ?? {})
  );
}

const saveReceiptSchema = z.object({
  id: z.string(),
  at: z.number(),
  submitted: draftsSchema,
  tooltips: z.array(tooltipSchema),
  savedAt: z.number().optional(),
  stageId: publishOpIdSchema.optional(),
  commit: z.string().optional(),
  confirmed: z.boolean(),
});
export type SaveReceipt = z.infer<typeof saveReceiptSchema>;

const receiptPrefix = (owner: string) => `save-receipt:user:${owner}:`;
const receiptTtl = 24 * 60 * 60 * 1000;

export async function readSaveReceipts(owner: string): Promise<SaveReceipt[]> {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('drafts', 'readwrite');
      const prefix = receiptPrefix(owner);
      const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
      const request = transaction.objectStore('drafts').openCursor(range);
      const result: SaveReceipt[] = [];
      const cutoff = Date.now() - receiptTtl;
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const parsed = saveReceiptSchema.safeParse(cursor.value);
        if (parsed.success && parsed.data.at > cutoff) result.push(parsed.data);
        else cursor.delete();
        cursor.continue();
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Save receipt read aborted'));
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/** A receipt is independent of current drafts and of another tab's save. */
export async function writeSaveReceipt(
  owner: string,
  id: string,
  receipt?: SaveReceipt,
): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('drafts', 'readwrite');
      const store = transaction.objectStore('drafts');
      const key = `${receiptPrefix(owner)}${id}`;
      if (receipt) store.put(receipt, key);
      else store.delete(key);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Save receipt write aborted'));
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/**
 * A bucket as the app's draft stores use it. The bucket itself holds the stored form, which
 * features/migrate moves as it is.
 */
export const withPendingLinks = (bucket: DraftStorage): DraftStorage => ({
  ...bucket,
  read: async () => fromStored(await bucket.read()),
  write: (drafts) => bucket.write(toStored(drafts)),
});

export interface DraftStorage {
  read(): Promise<Drafts>;
  write(drafts: Drafts): Promise<void>;
  /**
   * Storage for one account's drafts. The storage itself is the unowned bucket: drafts made
   * signed-out, plus every draft saved before drafts were tied to accounts. Optional so that
   * single-bucket test doubles keep working.
   */
  forUser?(userId: string): DraftStorage;
  /**
   * Calls back when ANOTHER tab left this bucket different from what this tab last read or wrote.
   * Optional so single-tab doubles keep working. Returns the stop function.
   */
  subscribe?(listener: () => void): () => void;
}

const unownedKey = 'tooltips';
export const userDraftKey = (userId: string) => `${unownedKey}:user:${userId}`;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('clarity-editor-v2', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('drafts');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(new Error('Draft storage upgrade blocked. Close other editor tabs.'));
  });
}

/** Whether two tabs stored the same drafts; a missing value, or one that is not JSON, never is. */
function sameStored(a: unknown, b: unknown): boolean {
  try {
    return stableStringify(a) === stableStringify(b);
  } catch {
    return false;
  }
}

const channelName = 'clarity-drafts-written';

function openChannel(): BroadcastChannel | undefined {
  try {
    return typeof BroadcastChannel === 'function' ? new BroadcastChannel(channelName) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Names this tab on the channel. A BroadcastChannel delivers a message to every OTHER channel
 * object, including ones in the same tab, so a tab's own writes would otherwise read as another
 * tab's: messages carry the sender and a listener ignores its own.
 */
const tabId = Math.random().toString(36).slice(2) + Date.now().toString(36);

export function createIndexedDbStorage(key = unownedKey, origin = tabId): DraftStorage {
  const users = new Map<string, DraftStorage>();
  return withPendingLinks(
    createIndexedDbBucket(key, draftsSchema, origin, key === unownedKey ? users : undefined),
  );
}

/**
 * One IndexedDB bucket (one key of the `drafts` object store) validated by `schema`, with its own
 * compare-and-set baseline and its own channel messages (they carry `key`, so a listener of another
 * bucket ignores them). `users` given: this bucket is the unowned one and `forUser` opens the
 * per-account Current buckets. Batch drafts (services/scheduled) open their buckets through here
 * with their own key and schema; the Current buckets keep the keys and bytes they always had.
 */
export function createIndexedDbBucket(
  key: string,
  schema: z.ZodType<Drafts>,
  origin = tabId,
  users?: Map<string, DraftStorage>,
): DraftStorage {
  let expected: string | undefined;
  /** Whether the stored value is still the one this tab last read or wrote. */
  const isExpected = (stored: unknown) => {
    try {
      return JSON.stringify(stored ?? {}) === expected;
    } catch {
      return false;
    }
  };
  /** Runs `decide` when the transaction completes, so in order with this tab's writes. */
  async function load<T>(decide: (stored: unknown) => T): Promise<T> {
    const db = await openDatabase();
    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = db.transaction('drafts', 'readonly');
        const request = transaction.objectStore('drafts').get(key);
        transaction.oncomplete = () => {
          try {
            resolve(decide(request.result));
          } catch (error) {
            reject(error);
          }
        };
        transaction.onabort = () => reject(transaction.error ?? new Error('Draft read aborted'));
        transaction.onerror = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  }
  let announcer: BroadcastChannel | undefined;
  /** Tells the other tabs this bucket changed. Best effort: the write itself already succeeded. */
  const announce = () => {
    try {
      announcer ??= openChannel();
      announcer?.postMessage({ key, origin });
    } catch {
      // Without a channel the other tab still learns at its next write (the compare-and-set).
    }
  };
  return {
    ...(users
      ? {
          forUser(userId: string) {
            let storage = users.get(userId);
            if (!storage) {
              storage = createIndexedDbStorage(userDraftKey(userId), origin);
              users.set(userId, storage);
            }
            return storage;
          },
        }
      : {}),
    subscribe(listener) {
      const channel = openChannel();
      if (!channel) return () => undefined;
      channel.onmessage = (event: MessageEvent) => {
        const message = event.data as { key?: unknown; origin?: unknown } | null;
        if (message?.key !== key || message.origin === origin) return;
        // The message only says that something was written, and can be late: what is stored decides.
        load((stored) => isExpected(stored) || listener()).catch(listener);
      };
      return () => channel.close();
    },
    read: () =>
      load((stored) => {
        const parsed = schema.safeParse(stored ?? {});
        if (!parsed.success) throw new Error(`Stored drafts are invalid: ${parsed.error.message}`);
        expected = JSON.stringify(stored ?? {});
        return parsed.data;
      }),
    async write(drafts) {
      const db = await openDatabase();
      try {
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction('drafts', 'readwrite');
          const store = transaction.objectStore('drafts');
          const request = store.get(key);
          let conflict = false;
          let value: object = drafts;
          let shared = false;
          request.onsuccess = () => {
            value = { ...globalDrafts(request.result, true), ...drafts };
            if (isExpected(request.result)) {
              store.put(value, key);
              return;
            }
            // Another tab may have stored these very drafts: both fill in a copy that arrived.
            shared = expected !== undefined && sameStored(request.result, value);
            if (shared) {
              value = request.result as object;
              return;
            }
            conflict = true;
            transaction.abort();
          };
          transaction.oncomplete = () => {
            expected = JSON.stringify(value);
            if (!shared) announce();
            resolve();
          };
          transaction.onabort = () =>
            reject(
              conflict
                ? new Error(
                    'Another tab changed local drafts. Keep this tab open; recover the other tab before reloading.',
                  )
                : (transaction.error ?? new Error('Draft write aborted')),
            );
          transaction.onerror = () => reject(transaction.error);
        });
      } finally {
        db.close();
      }
    },
  };
}

export const draftStorage = createIndexedDbStorage();
