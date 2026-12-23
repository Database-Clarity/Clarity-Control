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
  removedLineSchema,
  hashSchema,
  languages,
  compendiumCopiesSchema,
  compendiumLinkRefSchema,
  type GlobalRecord,
  type Tooltip,
} from '@clarity/core';
import { z } from 'zod';
import { pendingCell } from './pendingCopy';
import { readTolerant, tolerant } from './tolerant';
import { translationPublishSchema } from './translationPublish';

const tooltipKey = z.string().regex(/^\d+$/);
/** The file, with its tooltips still unread: they are read one by one below. */
const fileSchema = z.object({
  /** The data shape it was written with (core dataVersion.ts); absent before version 1. */
  dataVersion: z.number().int().optional().catch(undefined),
  sourceCommit: z.string().min(1),
  generatedAt: z.string().datetime({ offset: true }),
  tooltips: z.record(tooltipKey, z.unknown()),
  /** Each linked tooltip's link, naming its copy. Absent while the copies are in the tooltips. */
  compendiumLinks: z.record(tooltipKey, z.unknown()).optional(),
  permissions: permissionsSchema,
  pushed: pushedSchema,
  setBonusesReleased: z.literal(true).optional().catch(undefined),
  /** Accepted groups and archived tooltip removals belong to the same sourceCommit. */
  aliasGroups: aliasGroupsSchema.optional(),
  /** Maintainer moves fail closed: a malformed file must not silently restore exports. */
  inactiveMoves: inactiveMovesSchema.optional(),
  /** Published tooltips whose saved text gained or lost its English; absent while there are none. */
  englishChanged: z.array(hashSchema).optional().catch(undefined),
  /**
   * Published perks the publisher's item list no longer has. Absent while there are none, and
   * while too many vanished at once.
   */
  removedPerks: z.array(hashSchema).optional().catch(undefined),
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
  globalsReviewImports: z.record(tooltipKey, tooltipSchema).optional(),
  /** Published bodies of unchanged entries whose saved references follow a pending rename. */
  globalsReviewDefinitions: z
    .record(globalIdSchema, z.partialRecord(z.enum(languages), z.string()))
    .optional(),
  /**
   * Present where the translation age rule is on. What the texts do not tell: the lines English
   * removed, who still reads them (tooltips and shared texts, per line and language), the languages that apps show in English now, and how long the published translation of
   * a global still counts once its English has changed. Absent or malformed: the site shows the
   * older rule and the server decides.
   */
  translationAge: z
    .object({
      removedLines: z.array(removedLineSchema),
      readers: z.record(
        z.string(),
        z.partialRecord(z.enum(languages), z.array(z.union([z.number(), globalIdSchema]))),
      ),
      english: z.record(tooltipKey, z.array(z.enum(languages))),
      usableUntil: z.record(globalIdSchema, z.partialRecord(z.enum(languages), z.iso.datetime())),
    })
    .optional()
    .catch(undefined),
  /**
   * What translators can publish by themselves, per language. Absent, malformed, or of another
   * contract: their Review has nothing to publish and the ordinary list is unchanged.
   */
  translationPublish: translationPublishSchema.optional().catch(undefined),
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
export type Bundle = Omit<z.infer<typeof fileSchema>, 'tooltips' | 'compendiumLinks'> & {
  /** A link whose copy is in the copies file holds a stand-in until it loads (pendingCopy.ts). */
  tooltips: Record<string, Tooltip>;
  /** Tooltips this build cannot read. They exist, but cannot be shown, edited, or saved here. */
  unreadable?: number[];
  /** Never fetched: `globals` with this tab's own saves in it (services/globalDrafts.ts). */
  savedGlobals?: readonly GlobalRecord[];
};

/**
 * Reads bundle.json so that a newer file does not break a tab on an older build: fields it does
 * not know are ignored, and a tooltip it cannot read leaves the rest usable (`unreadable`).
 */
export const bundleSchema: z.ZodType<Bundle> = tolerant(fileSchema).transform((file) => {
  const { tooltips: raw, compendiumLinks: links = {}, ...rest } = file;
  const tooltips: Record<string, Tooltip> = {};
  const unreadable: number[] = [];
  for (const [key, value] of Object.entries(raw)) {
    const tooltip = readTooltip(value, links[key]);
    if (tooltip && String(tooltip.hash) === key) tooltips[key] = tooltip;
    else unreadable.push(Number(key));
  }
  return { ...rest, tooltips, ...(unreadable.length ? { unreadable } : {}) };
});

/** The copies file beside it (compendiumCopies.ts). */
export const copiesSchema = tolerant(compendiumCopiesSchema);

function readTooltip(value: unknown, linkValue: unknown): Tooltip | undefined {
  if (linkValue === undefined) return readTolerant(tooltipSchema, value).data;
  const link = readTolerant(compendiumLinkRefSchema, linkValue).data;
  if (!link || typeof value !== 'object') return;
  const { copy, ...rest } = link;
  // The schema never accepts the stand-in, so the link is checked with an empty cell first.
  const linked = { ...value, compendium: { ...rest, snapshot: { plain: '', runs: [] } } };
  const tooltip = readTolerant(tooltipSchema, linked).data;
  if (tooltip?.compendium) tooltip.compendium.snapshot = pendingCell(copy);
  return tooltip;
}
