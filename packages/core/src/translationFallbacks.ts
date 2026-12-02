import { z } from 'zod';
import { langSchema } from './languages.js';
import { globalIdSchema } from './globals/model.js';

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
  })
  .strict();
export type TranslationFallbacks = z.infer<typeof translationFallbacksSchema>;
export const translationFallbacksPath = 'live/translation-fallbacks.json';
export const translationReadinessDeadlinePath = 'translation-readiness-deadline.json';
export const translationReadinessDeadlineSchema = z.object({
  destination: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  nextEvaluationAt: instant,
}).strict();
