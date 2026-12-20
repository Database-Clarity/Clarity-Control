import { z } from 'zod';
import { hashSchema } from './legacy.js';
import { tooltipSchema } from './schemas.js';

const commit = z.string().regex(/^[0-9a-f]{40}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const members = z
  .array(hashSchema)
  .min(2)
  .max(256)
  .refine((v) => new Set(v).size === v.length);
const selection = {
  canonical: hashSchema,
  members,
  /** Compare with server-recomputed membership/facts digest, never trust client eligibility. */
  factsDigest: digest,
  /** Single-group only. Server still refuses loss of a locale absent from canonical text. */
  acknowledgeConflicts: z.literal(true).optional(),
  note: z.string().max(500).optional(),
};

/** Client intent only: actor, time, archives, basis, and eligibility are server-derived.
 * Split accepts a subset of a proposal, subject to exactly the same rules as accept.
 * Multiple accept/split operations require server-proven identical wording and no text conflicts.
 * Canonical always selects an existing member's complete tooltip; no text is synthesized.
 */
export const aliasGroupOperationSchema = z
  .discriminatedUnion('op', [
    z.object({ op: z.literal('accept'), ...selection }).strict(),
    z.object({ op: z.literal('split'), ...selection }).strict(),
    z
      .object({
        op: z.literal('reject'),
        members,
        factsDigest: digest,
        reason: z.string().max(500).optional(),
      })
      .strict(),
    z.object({ op: z.literal('ungroup'), canonical: hashSchema }).strict(),
    z
      .object({
        op: z.literal('setCanonical'),
        canonical: hashSchema,
        to: hashSchema,
        acknowledgeConflicts: z.literal(true).optional(),
      })
      .strict(),
    /** One non-canonical member leaves; it starts as a copy of the group's current tooltip. */
    z.object({ op: z.literal('removeMember'), canonical: hashSchema, member: hashSchema }).strict(),
    /** A perk joins the entry that has its name today, whose text wins in every language. */
    z
      .object({
        op: z.literal('join'),
        canonical: hashSchema,
        member: hashSchema,
        /** The enhanced versions the confirm named. The server refuses any other set. */
        enhanced: z
          .object({ canonical: hashSchema, members: z.array(hashSchema).min(1).max(64) })
          .strict()
          .optional(),
        /** The confirm showed the text that gives way, and the languages the entry lacks. */
        acknowledgeConflicts: z.literal(true).optional(),
      })
      .strict(),
  ])
  .superRefine((op, ctx) => {
    if ((op.op === 'accept' || op.op === 'split') && !op.members.includes(op.canonical))
      ctx.addIssue({ code: 'custom', message: 'Canonical must be a selected member' });
    if (op.op === 'setCanonical' && op.canonical === op.to)
      ctx.addIssue({ code: 'custom', message: 'Canonical must change' });
    if (op.op === 'removeMember' && op.canonical === op.member)
      ctx.addIssue({ code: 'custom', message: 'The main entry cannot leave its own group' });
    if (op.op === 'join' && op.canonical === op.member)
      ctx.addIssue({ code: 'custom', message: 'A perk cannot join itself' });
  });
export type AliasGroupOperation = z.infer<typeof aliasGroupOperationSchema>;

/** CAS applies to the entire atomic batch. A stale head or facts digest is never rebased. */
export const aliasGroupsRequestSchema = z
  .object({
    expectedHead: commit,
    ops: z.array(aliasGroupOperationSchema).min(1).max(100),
  })
  .strict();
export type AliasGroupsRequest = z.infer<typeof aliasGroupsRequestSchema>;

/** What a join would do at `head`, for its confirm. Saving it names the same enhanced versions. */
export const aliasJoinPreviewSchema = z
  .object({
    head: commit,
    /** The perk and the entry first, then each enhanced version with the one it joins. */
    pairs: z
      .array(
        z
          .object({
            member: hashSchema,
            canonical: hashSchema,
            before: tooltipSchema.nullable(),
            after: tooltipSchema.nullable(),
          })
          .strict(),
      )
      .min(1),
    /** Languages with a saved text that the entry lacks. */
    missing: z.array(z.string()),
    /** Enhanced versions that stay as they are, and why. */
    notes: z.array(z.string()),
  })
  .strict();
export type AliasJoinPreview = z.infer<typeof aliasJoinPreviewSchema>;
