import { z } from 'zod';
import { hashSchema } from './legacy.js';
import { stableStringify } from './contentHash.js';
import type { BatchPublishPayload } from './schedule/index.js';
import { globalPublishSelectionSchema } from './globals/inPlaceReview.js';
import { fallbackReviewSchema, reviewedFallbackLanguagesSchema } from './translationFallbacks.js';

export const publishOpIdSchema = z.string().regex(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const publishImpactCapability = 'generatedPublishImpactV1';
export const stagedPublishCapability = 'stagedPublishV1';
export const publishImpactPageSize = 80;
export const publishImpactPagePath = (opId: string, page: number) =>
  `publish/impact/${publishMonth(opId)}/${opId}-${page}.json`;
export const publishImpactProgressPath = (opId: string) =>
  `publish/impact-progress/${publishMonth(opId)}/${opId}.json`;
export const publishImpactPages = (total: number) =>
  Math.max(1, Math.ceil(total / publishImpactPageSize));
export const publishImpactPageDigestsSchema = z.array(digest).min(1);
const publishImpactApprovalSchema = z
  .object({
    opId: publishOpIdSchema,
    scope: digest,
  })
  .strict();
export type PublishImpactApproval = z.infer<typeof publishImpactApprovalSchema>;
const publishImpactRequestSchema = z.union([z.literal('inspect'), publishImpactApprovalSchema]);
const impactCount = z.number().int().nonnegative();
const dispositionIdentity = {
  kind: z.enum(['tooltip', 'global']),
  id: z.string().min(1).max(160),
  name: z.string().max(160),
};
const impactDispositionSchema = z.discriminatedUnion('disposition', [
  z.object({ ...dispositionIdentity, disposition: z.literal('kept') }).strict(),
  z
    .object({
      ...dispositionIdentity,
      disposition: z.literal('held'),
      reason: z.string().min(1).max(2000),
    })
    .strict(),
]);
export type PublishImpactDisposition = z.infer<typeof impactDispositionSchema>;
const impactChangeSchema = z
  .object({
    hash: hashSchema,
    name: z.string().max(160),
    dependent: z.boolean(),
    descriptions: z.array(z.string().max(24)).max(8),
    metadata: z.array(z.string().max(24)).max(8),
  })
  .strict();
export type PublishImpactChange = z.infer<typeof impactChangeSchema>;
export const publishImpactSchema = z
  .object({
    approval: publishImpactApprovalSchema,
    total: impactCount,
    partial: z.object({ kept: impactCount, held: impactCount.positive() }).strict().optional(),
    page: impactCount.default(0),
    rows: z
      .array(z.union([impactChangeSchema, impactDispositionSchema]))
      .max(publishImpactPageSize),
  })
  .strict()
  .refine(
    ({ total, page, rows, partial }) =>
      page < publishImpactPages(total) &&
      rows.length === Math.min(publishImpactPageSize, total - page * publishImpactPageSize) &&
      (!partial || partial.kept + partial.held <= total) &&
      rows.every((row, i) => {
        const offset = page * publishImpactPageSize + i;
        if (partial && offset < partial.held)
          return 'disposition' in row && row.disposition === 'held';
        if (partial && offset < partial.held + partial.kept)
          return 'disposition' in row && row.disposition === 'kept';
        return !('disposition' in row);
      }),
  );
export type PublishImpact = z.infer<typeof publishImpactSchema>;
export async function publishContentDigest(value: unknown) {
  const bytes = new TextEncoder().encode(stableStringify(value));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}
export const publishImpactRowsDigest = (rows: PublishImpact['rows']) => publishContentDigest(rows);
export const isPublishImpactPage = (first: PublishImpact, page: number, value: PublishImpact) =>
  value.page === page &&
  value.total === first.total &&
  value.approval.opId === first.approval.opId &&
  value.approval.scope === first.approval.scope &&
  value.partial?.kept === first.partial?.kept &&
  value.partial?.held === first.partial?.held;
const hashKey = z
  .string()
  .regex(/^(0|[1-9]\d*)$/)
  .refine((s) => Number(s) <= 0xffffffff);
export const publishBodySchema = z
  .object({
    opId: publishOpIdSchema,
    hashes: z.array(hashSchema).refine((a) => new Set(a).size === a.length),
    expected: z.record(hashKey, digest),
    globals: z
      .array(globalPublishSelectionSchema)
      .min(1)
      .refine((items) => new Set(items.map(({ id }) => id)).size === items.length)
      .optional(),
    /**
     * One request for a person's whole confirmed selection (PIN capability `wholeSelectionV1`):
     * the Worker admits it without reading rows, and the publisher runs every row check, holds a
     * row that fails one with what depends on it, and publishes the rest as one publication.
     */
    selection: z.literal('whole').optional(),
    impact: publishImpactRequestSchema.optional(),
    fallbackReview: fallbackReviewSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (!v.hashes.length && !v.globals?.length)
      ctx.addIssue({ code: 'custom', message: 'Select a tooltip or a shared definition' });
    if (Object.keys(v.expected).length !== v.hashes.length || v.hashes.some((h) => !v.expected[h]))
      ctx.addIssue({ code: 'custom', message: 'Exactly one expected digest per hash is required' });
    if (v.impact && v.selection !== 'whole')
      ctx.addIssue({ code: 'custom', message: 'Generated impact requires one whole selection' });
    if (
      v.fallbackReview &&
      (Object.keys(v.fallbackReview.tooltips).some((hash) => !Object.hasOwn(v.expected, hash)) ||
        Object.keys(v.fallbackReview.globals).some(
          (id) => !v.globals?.some((global) => global.id === id),
        ))
    )
      ctx.addIssue({ code: 'custom', message: 'Fallback review must name selected rows' });
  });
const publishPayloadBase = z
  .object({
    ...publishBodySchema.shape,
    kind: z.literal('push'),
    repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
    dataBranch: z.string().min(1),
    liveBranch: z.string().min(1),
    requester: z
      .object({
        id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        login: z.string().min(1),
      })
      .strict(),
    createdAt: z.string().datetime(),
    intentDigest: digest,
  })
  .strict();
export const publishPayloadSchema = publishPayloadBase.superRefine((v, ctx) => {
  if (
    !publishBodySchema.safeParse({
      opId: v.opId,
      hashes: v.hashes,
      expected: v.expected,
      globals: v.globals,
      selection: v.selection,
      impact: v.impact,
      fallbackReview: v.fallbackReview,
    }).success
  )
    ctx.addIssue({ code: 'custom', message: 'Invalid publish intent' });
});
export type PublishPayload = z.infer<typeof publishPayloadSchema>;
export type PublishIntent = Omit<PublishPayload, 'createdAt' | 'intentDigest'>;
// Transport chunks do not partition the publish. Only the signed manifest is queueable.
export const publishSelectionPartSize = 500;
export const publishSelectionPartPath = (userId: number, opId: string, part: number) =>
  `publish/selection/${userId}/${opId}/${part}.json`;
export const publishSelectionRowsSchema = z
  .array(
    z.union([
      z
        .object({
          hash: hashSchema,
          expected: digest,
          fallback: reviewedFallbackLanguagesSchema.optional(),
        })
        .strict(),
      globalPublishSelectionSchema.extend({ fallback: reviewedFallbackLanguagesSchema.optional() }),
    ]),
  )
  .min(1)
  .max(publishSelectionPartSize);
export const publishSelectionManifestSchema = z
  .object({
    parts: impactCount.positive(),
    root: digest,
    tooltips: impactCount,
    globals: impactCount,
  })
  .strict()
  .refine(
    ({ parts, tooltips, globals }) =>
      Number.isSafeInteger(tooltips + globals) &&
      parts === Math.ceil((tooltips + globals) / publishSelectionPartSize),
  );
const stagedPublishBodySchema = z
  .object({
    opId: publishOpIdSchema,
    staged: publishSelectionManifestSchema,
    impact: publishImpactRequestSchema,
    translationAge: z.literal(true).optional(),
  })
  .strict();
export const stagedPublishTransportSchema = z.union([
  z
    .object({ opId: publishOpIdSchema, part: impactCount, rows: publishSelectionRowsSchema })
    .strict(),
  stagedPublishBodySchema,
]);
export const stagedPublishPayloadSchema = publishPayloadBase
  .omit({
    hashes: true,
    expected: true,
    globals: true,
    selection: true,
    fallbackReview: true,
  })
  .extend(stagedPublishBodySchema.shape);
export type StagedPublishPayload = z.infer<typeof stagedPublishPayloadSchema>;
/** Apply to a single fresh head, log before request. Used on ALL create errors, too. */
export function classifyPublishIntent(
  intentDigest: string,
  request?: { intentDigest: string },
  log?: { intentDigest: string; result: unknown },
) {
  const existing = log ?? request;
  if (existing && existing.intentDigest !== intentDigest) return { status: 'conflict' as const };
  if (log) return { status: 'complete' as const, result: log.result };
  if (request) return { status: 'pending' as const };
  return { status: 'create' as const };
}
export async function publishIntentDigest(value: PublishIntent): Promise<string> {
  const bytes = new TextEncoder().encode(
    stableStringify({
      opId: value.opId,
      kind: value.kind,
      repo: value.repo,
      dataBranch: value.dataBranch,
      liveBranch: value.liveBranch,
      requester: { id: value.requester.id },
      hashes: [...value.hashes].sort((a, b) => a - b),
      expected: value.expected,
      ...(value.globals === undefined
        ? {}
        : {
            globals: [...value.globals].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
          }),
      ...(value.selection === undefined ? {} : { selection: value.selection }),
      ...(value.impact === undefined ? {} : { impact: value.impact }),
      ...(value.fallbackReview === undefined ? {} : { fallbackReview: value.fallbackReview }),
    }),
  );
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}
export function publishMonth(opId: string): string {
  publishOpIdSchema.parse(opId);
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const time = [...opId.slice(0, 10)].reduce((n, c) => n * 32 + alphabet.indexOf(c), 0);
  return new Date(time).toISOString().slice(0, 7);
}
export function validatePublishBody(value: unknown, now: number, creating = true) {
  if (new TextEncoder().encode(JSON.stringify(value)).length > 300 * 1024)
    throw new Error('Publish body exceeds 300 KB');
  const parsed = publishBodySchema.parse(value);
  if (creating) validatePublishTime(parsed.opId, now);
  return parsed;
}

/** For bodies already schema-validated and byte-limited by the HTTP boundary. */
export function validatePublishTime(opId: string, now: number) {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const time = [...opId.slice(0, 10)].reduce((n, c) => n * 32 + alphabet.indexOf(c), 0);
  if (Math.abs(time - now) > 86_400_000) throw new Error('Publish opId outside creation window');
}

/**
 * The request union (spec scheduled-changes "Data model"): `push` (above, byte-identical) or
 * `batch` (the P1 schema, `@clarity/core/schedule` batchPublishPayloadSchema). The batch member
 * is loaded lazily: schedule/digest.ts and schedule/schemas.ts read this module's exports at load
 * time, so a static import here is a cycle that fails whenever this module loads first (the
 * barrel does). The type-only import above is erased and safe.
 */
export type PublishRequestPayload = PublishPayload | BatchPublishPayload;
const schedule = () => import('./schedule/index.js');

/** Parse one signed payload of either kind (strict; the `kind` literal discriminates). */
export async function parsePublishRequestPayload(value: unknown): Promise<PublishRequestPayload> {
  if ((value as { kind?: unknown } | null)?.kind === 'batch')
    return (await schedule()).batchPublishPayloadSchema.parse(value);
  return publishPayloadSchema.parse(value);
}

/** The intent digest of either kind: publishIntentDigest for `push`, batchIntentDigest for `batch`. */
export async function publishRequestIntentDigest(value: PublishRequestPayload): Promise<string> {
  if (value.kind === 'batch') return (await schedule()).batchIntentDigest(value);
  return publishIntentDigest(value);
}
