/** The stored format of batch drafts (see batchDrafts.ts), without the store. */
import { batchIdSchema } from '@clarity/core/schedule';
import { z } from 'zod';
import { draftSchema } from '../draftStorage';

const keyPattern = /^batch:([^:]+):(0|[1-9]\d*)$/;

export const batchDraftKey = (batchId: string, hash: number) => `batch:${batchId}:${hash}`;

/** The batch and hash of a batch draft key; null for anything else (a Current key included). */
export function parseBatchDraftKey(key: string): { batchId: string; hash: number } | null {
  const match = keyPattern.exec(key);
  if (!match || !batchIdSchema.safeParse(match[1]).success) return null;
  const hash = Number(match[2]);
  return Number.isSafeInteger(hash) ? { batchId: match[1], hash } : null;
}

export const batchDraftsSchema = z.record(z.string(), draftSchema).refine(
  (drafts) =>
    Object.entries(drafts).every(([key, { base, next }]) => {
      const parsed = parseBatchDraftKey(key);
      return parsed !== null && parsed.hash === base.hash && base.hash === next.hash;
    }),
  'Batch draft keys must be batch:<batchId>:<hash> and match their tooltips',
);

export const batchBucketKey = (userId: string) => `batch-drafts:user:${userId}`;
