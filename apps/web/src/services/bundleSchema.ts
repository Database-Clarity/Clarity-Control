import {
  permissionsSchema,
  pushedSchema,
  sandboxPointersSchema,
  inactiveMovesSchema,
  tooltipSchema,
  aliasGroupsSchema,
  globalIdSchema,
  globalRecordSchema,
  globalsPendingSchema,
  hashSchema,
  languages,
  legacyPerkSchema,
  translationFallbacksSchema,
} from '@clarity/core';
import { z } from 'zod';
import { translationPublishSchema } from './translationPublish';

export const bundleSchema = z.object({
  sourceCommit: z.string().min(1),
  generatedAt: z.string().datetime({ offset: true }),
  tooltips: z
    .record(z.string(), tooltipSchema)
    .refine(
      (tooltips) => Object.entries(tooltips).every(([key, value]) => key === String(value.hash)),
      'Tooltip keys must match their hashes',
    ),
  permissions: permissionsSchema,
  pushed: pushedSchema,
  /** Accepted groups and archived tooltip removals belong to the same sourceCommit. */
  aliasGroups: aliasGroupsSchema.optional(),
  /** Maintainer moves fail closed: a malformed file must not silently restore exports. */
  inactiveMoves: inactiveMovesSchema.optional(),
  /** Published tooltips whose saved text gained or lost its English; absent while there are none. */
  englishChanged: z.array(hashSchema).optional().catch(undefined),
  /** Maintainer picks for shared sandbox perks (config/sandbox-pointers.json); absent while none. */
  sandboxPointers: sandboxPointersSchema
    .optional()
    // A malformed file must not make the bundle unloadable; the Worker fails closed on it anyway.
    .catch(undefined),
  /**
   * The globals catalogue at sourceCommit (publisher bundleGlobals): every entry in catalogue
   * order and the public sync header. Null or absent (malformed, or an older publisher) means
   * unavailable; it never makes the tooltips unloadable.
   */
  globals: z
    .object({
      entries: z.array(globalRecordSchema),
      sync: z.object({
        status: z.enum(['sync-pending', 'sync-failed', 'current']),
        causeIds: z.array(z.string().max(128)).max(32),
        lastFailure: z.string().max(512).nullable(),
        causeEntries: z.record(z.string().max(128), globalIdSchema),
      }),
    })
    .nullable()
    .optional()
    .catch(null),
  /**
   * Globals whose saved definition is not the published one, each published by itself. Present,
   * even when empty: tooltips publish with their globals filled in, and globals have no files of
   * their own. Fails closed: a malformed field must not bring those files back.
   */
  globalsPending: globalsPendingSchema.optional(),
  /** Published authored sources targeted by numeric imports in Review. */
  globalsReviewImports: z.record(z.string().regex(/^\d+$/), tooltipSchema).optional(),
  /** LIVE editor cells of the numeric import targets, with committed fallback flags. */
  globalsReviewImportCells: z.record(z.string().regex(/^\d+$/), legacyPerkSchema.shape.editor).optional(),
  /** Published translated definitions retain their authored revisions for Review. */
  globalsReviewTranslations: z.array(globalRecordSchema).optional(),
  /** Published bodies of unchanged entries whose saved references follow a pending rename. */
  globalsReviewDefinitions: z
    .record(globalIdSchema, z.partialRecord(z.enum(languages), z.string()))
    .optional(),
  /**
   * What translators can publish by themselves, per language. Absent, malformed, or of another
   * contract: their Review has nothing to publish and the ordinary list is unchanged.
   */
  translationPublish: translationPublishSchema.optional().catch(undefined),
  /** Committed fallback decisions, and the publication capability that produces them. */
  translationFallbacks: translationFallbacksSchema.optional(),
  /** Publish requests waiting in the Worker's queue (written by the publisher pipeline; absent until it runs). */
  publishQueue: z
    .array(
      z.union([
        z.object({
          opId: z.string(),
          requester: z.object({ id: z.number(), login: z.string() }),
          hashes: z.array(z.number()),
          createdAt: z.string(),
        }),
        z.object({ opId: z.string(), invalid: z.literal(true) }),
      ]),
    )
    .optional()
    // Informational only: a malformed queue must never make the whole bundle unloadable.
    .catch(undefined),
});
export type Bundle = z.infer<typeof bundleSchema>;
