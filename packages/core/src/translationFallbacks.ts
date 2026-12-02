import { z } from 'zod';
import { langSchema, type Lang } from './languages.js';
import { globalIdSchema, globalRecordSchema, globalRevisionSchema } from './globals/model.js';
import { translationMaxAge } from './translationAge.js';

const hashKey = z
  .string()
  .regex(/^(0|[1-9]\d*)$/)
  .refine((value) => Number(value) <= 0xffffffff);
const language = langSchema.exclude(['en']);
const languages = z
  .array(language)
  .max(language.options.length)
  .refine((items) => new Set(items).size === items.length);

export const reviewedFallbackLanguagesSchema = languages;
export const fallbackReviewSchema = z
  .object({
    tooltips: z.record(hashKey, languages),
    globals: z.record(globalIdSchema, languages),
  })
  .strict();
export type FallbackReview = z.infer<typeof fallbackReviewSchema>;

const instant = z.number().int().nonnegative();
export const globalWithdrawalSchema = z.object({
  withdrawnAt: instant,
  languages,
  englishRevision: globalRevisionSchema.optional(),
  tombstone: globalRecordSchema.shape.tombstone,
}).strict();
export type GlobalWithdrawal = z.infer<typeof globalWithdrawalSchema>;
export const exportWithdrawalSchema = z.object({
  withdrawnAt: instant,
  retained: z.partialRecord(language, z.object({
    main: z.string().optional(),
    secondary: z.string().optional(),
  }).strict()),
}).strict();
export type ExportWithdrawal = z.infer<typeof exportWithdrawalSchema>;
export const translationFallbacksSchema = z
  .object({
    tooltips: z.record(
      hashKey,
      z
        .object({
          evaluatedAt: instant,
          laneEvaluatedAt: z.partialRecord(language, instant).optional(),
          languages: z.partialRecord(language, z.enum(['age', 'numbers', 'dependency'])),
        })
        .strict(),
    ),
    globals: z.record(globalIdSchema, instant),
    globalLanes: z.record(globalIdSchema, z.partialRecord(language, instant)).optional(),
    globalWithdrawals: z.record(globalIdSchema, globalWithdrawalSchema).optional(),
    exportWithdrawals: z.record(hashKey, z.record(z.string(), exportWithdrawalSchema)).optional(),
  })
  .strict();
export type TranslationFallbacks = z.infer<typeof translationFallbacksSchema>;

/** Relatedness belongs to one source and language, using the published selection's edges. */
export function withdrawalLane({
  language,
  scope,
  sourceSelected,
  publishedReaderSelected,
  lastAliasUseRemoved,
  hasUse,
  pending,
}: {
  language: Lang;
  scope?: Lang;
  sourceSelected?: boolean;
  publishedReaderSelected?: boolean;
  lastAliasUseRemoved?: boolean;
  hasUse?: boolean;
  pending?: { withdrawnAt: number; evaluationAt: number };
}) {
  const related = (!scope || scope === language) &&
    (!!sourceSelected || !!publishedReaderSelected || !!lastAliasUseRemoved);
  const expired = !!pending && pending.evaluationAt > pending.withdrawnAt + translationMaxAge;
  return {
    related,
    refuses: related && !pending && !!hasUse,
    keep: !related || (!!hasUse && !expired),
    availableToSelection: !expired,
  };
}

export const translationFallbacksPath = 'live/translation-fallbacks.json';
export const translationReadinessDeadlinePath = 'translation-readiness-deadline.json';
export const translationReadinessDeadlineSchema = z.object({
  destination: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  nextEvaluationAt: instant,
}).strict();
