import type { Lang } from './languages.js';
import type { Tooltip } from './schemas.js';

export const translationMaxAge = 90 * 24 * 60 * 60 * 1_000;

export function translationAge(
  englishRevision: string | undefined,
  sourceRevision: string | undefined,
  successors: Readonly<Record<string, string>> | undefined,
  evaluationAt: number,
) {
  if (!englishRevision || !sourceRevision || sourceRevision === englishRevision || !successors)
    return undefined;
  if (!Object.hasOwn(successors, sourceRevision)) return undefined;
  const firstChangeAt = Date.parse(successors[sourceRevision]);
  if (!Number.isFinite(firstChangeAt)) return undefined;
  const deadline = firstChangeAt + translationMaxAge;
  return {
    firstChangeAt,
    deadline,
    elapsedMs: Math.max(0, evaluationAt - firstChangeAt),
    expired: evaluationAt > deadline,
  };
}

export type TranslationFallbackCause = 'age' | 'numbers' | 'dependency';
export type TranslationFallbackMode =
  | 'validation'
  | {
      evaluationAt: number;
      own?: (tooltip: Tooltip, language: Lang) => boolean;
    };
