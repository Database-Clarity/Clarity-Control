import { z } from 'zod';
import { publishOpIdSchema } from './publishRequest.js';
import { globalIdSchema } from './globals/model.js';
import { timestampSchema } from './schemas.js';

export const currentSaveStagingCapability = 'currentSaveStagingV1';
/** The installed publisher lands globals with the tooltips of a save (and accepts their causes). */
export const globalsSaveCapability = 'globalsSaveV1';
/** Answered with 503: a save without its globals still lands. */
export const globalsUnavailableMessage =
  'Globals cannot be saved until the installed publisher is updated';
/** A part of a plain upload: every installed publisher takes this size. */
export const currentSavePartBytes = 32 * 1024;
export const currentSaveMaxParts = 512;
/**
 * A packed upload is the gzip of the same JSON in larger parts, and its last part queues the save.
 * It needs this publisher version; with an older one the page uploads plain parts.
 */
export const currentSavePackedVersion = 5;
export const currentSavePackedPartBytes = 64 * 1024;
export const currentSavePackedMaxParts = 256;
/** What a packed upload may unpack to: nearly three times a save of every tooltip there is. */
export const currentSaveUnpackedBytes = 48 * 1024 * 1024;
/** One change of an upload, as JSON: 20 times the largest one there is. */
export const currentSaveRowLength = 2 * 1024 * 1024;
export const currentSaveStartsPerHour = 120;
export const currentSaveStartWindow = 60 * 60_000;
export const currentSaveStageLifetime = 24 * 60 * 60_000;
export const currentSaveSha = z.string().regex(/^[0-9a-f]{40}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const ordinal = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const partCount = ordinal.min(1).max(currentSaveMaxParts);
/** The save holds globals: the installed publisher must know them. */
const globals = z.literal(true).optional();
const requester = z
  .object({
    id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    login: z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}$/i),
  })
  .strict();
const upload = (maxBytes: number) =>
  z
    .object({
      requestId: publishOpIdSchema,
      part: ordinal,
      content: z
        .string()
        .min(4)
        .max(Math.ceil(maxBytes / 3) * 4)
        .regex(/^[A-Za-z0-9+/]+={0,2}$/)
        .refine(
          (content) =>
            content.length % 4 === 0 &&
            (content.length / 4) * 3 -
              (content.endsWith('==') ? 2 : Number(content.endsWith('='))) <=
              maxBytes,
        ),
      globals,
    })
    .strict();
export const currentSaveStageInput = z.union([
  // `digest` comes with the last part.
  upload(currentSavePackedPartBytes).extend({
    packed: z.literal(true),
    digest: digest.optional(),
  }),
  upload(currentSavePartBytes),
  z.object({ requestId: publishOpIdSchema, parts: ordinal.min(1), digest, globals }).strict(),
]);
export const currentSaveIntent = z
  .object({
    version: z.literal(1),
    requestId: publishOpIdSchema,
    requester,
    repo: z.string(),
    branch: z.string(),
    sourceCommit: currentSaveSha,
    parts: partCount,
    digest,
  })
  .strict();
const envelope = z
  .object({
    payload: z.string().max(4096),
    sig: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
  })
  .strict();
const record = z.object({ requester, updatedAt: timestampSchema }).strict();
/** The row a save was refused for, so the rest can be saved without it. */
export const currentSaveRefusal = z.union([
  z.object({ hash: z.number().int().nonnegative() }).strict(),
  z.object({ global: globalIdSchema }).strict(),
]);
const failure = { error: z.string().max(2000), details: currentSaveRefusal.optional() };
const outcome = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('saved'),
    commit: currentSaveSha,
    savedAt: z.number().int().positive(),
  }),
  z.object({ status: z.literal('conflicts'), head: currentSaveSha }),
  z.object({ status: z.literal('failed'), ...failure }),
  z.object({ status: z.literal('queued') }),
]);
export const currentSaveOutcome = outcome;
export const currentSaveStageRecord = z.discriminatedUnion('status', [
  record.extend({ status: z.literal('uploading'), parts: partCount }),
  record.extend({ status: z.literal('queued'), envelope, parts: partCount }),
  record.extend({
    status: z.literal('saved'),
    commit: currentSaveSha,
    savedAt: z.number().int().positive(),
  }),
  record.extend({ status: z.literal('conflicts') }),
  record.extend({ status: z.literal('failed'), ...failure }),
]);

export type CurrentSaveStageRecord = z.infer<typeof currentSaveStageRecord>;
export const currentSaveUploadUsage = z
  .object({
    active: z.object({ requestId: publishOpIdSchema, parts: partCount }).strict().nullable(),
    starts: z.array(ordinal).max(currentSaveStartsPerHour),
  })
  .strict();
export const currentSavePath = 'current-saves/';
export const currentSaveStagePaths = {
  prefix: (id: string) => `${currentSavePath}${id}/`,
  record: (id: string) => `${currentSavePath}${id}/request.json`,
  part: (id: string, part: number) => `${currentSavePath}${id}/${part}.json`,
  conflicts: (id: string) => `${currentSavePath}${id}/conflicts.json`,
  kick: (id: string) => `publish/kicks/current-save-${id}.json`,
  usage: (requesterId: number) => `${currentSavePath}requesters/${requesterId}.json`,
};
