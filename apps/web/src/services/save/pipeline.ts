import { languageLabel } from '../../languageLabels';
import {
  type CompendiumData,
  hasTooltipText,
  isTextlessDescription,
  languages,
  clearsEnglish,
  stableStringify,
} from '@clarity/core';
import { canEditLanguage, canEditTooltipFields } from '../../features/auth/permissions';
import type { EditorData } from '../../stores/data';
import type { Change, Me } from '../api';
import { requestSaveValidation } from './validationWorker';
export { conflictMarkerIssues, noTooltipYet, validateChanges } from './validation';
import { enrichTooltip } from './enrichers';
import { liveFallback } from './fallback';
import { unreadableMessage } from '../bundle';

/** The Worker's own rules for a global (apps/worker/src/globals/plan.ts), said before the save. */
function globalPermissionError(
  { base, next, translationRevisions }: Change,
  user: Me,
): string | null {
  const name = next.custom?.name ?? 'This global';
  if (!base && !canEditTooltipFields(user)) return 'Translators cannot create globals.';
  if ((next.archive || (base?.text.en && !next.text.en)) && user.role !== 'maintainer')
    return `${name}: only maintainers can remove a global or its English text.`;
  if (
    base &&
    base.custom?.name !== next.custom?.name &&
    user.role !== 'editor' &&
    user.role !== 'maintainer'
  )
    return `${name}: only editors and maintainers can rename a global.`;
  const denied = languages.find(
    (lang) =>
      (base?.text[lang]?.text !== next.text[lang]?.text ||
        (lang !== 'en' && translationRevisions?.[lang])) &&
      !canEditLanguage(user, lang),
  );
  return denied
    ? `${name}: you cannot edit ${languageLabel(denied)}. Your draft was preserved.`
    : null;
}

export function permissionError(all: Change[], user: Me | null): string | null {
  if (!user?.role) return 'Sign in with an editing role before saving.';
  for (const change of all) {
    const denied = change.global ? globalPermissionError(change, user) : null;
    if (denied) return denied;
  }
  const changes = all.filter((change) => !change.global);
  if (
    user.role === 'trial' &&
    changes.some(({ base, next }) => isTextlessDescription(next) && (!base || hasTooltipText(base)))
  )
    return 'Only editors and maintainers can create link-only tooltips.';
  if (user.role === 'trial' && changes.some(({ base, next }) => clearsEnglish(base, next)))
    return 'Only editors and maintainers can clear the English text.';
  if (user.role === 'maintainer') return null;
  for (const change of changes) {
    const { text: beforeText, ...beforeFields } = change.base ?? { text: undefined };
    const { text: nextText, ...nextFields } = change.next;
    if (!canEditTooltipFields(user)) {
      if (!change.base) return 'Translators cannot create tooltips.';
      if (stableStringify(beforeFields) !== stableStringify(nextFields)) {
        return `Tooltip ${change.hash}: translators can change only their assigned languages. Other fields changed.`;
      }
    }
    for (const lang of languages) {
      if (
        !canEditLanguage(user, lang) &&
        (JSON.stringify(beforeText?.[lang]) !== JSON.stringify(nextText[lang]) ||
          (lang !== 'en' && change.translationRevisions?.[lang]))
      ) {
        return `Tooltip ${change.hash}: you cannot edit ${languageLabel(lang)}. Your draft was preserved.`;
      }
    }
  }
  return null;
}

/**
 * Validates, then stamps, the save. One revision time serves both: validation checks the live
 * English fallback (fallback.ts) predicted with exactly the stamps the enrichers then write.
 * `noTranslationImpact` ("No translation impact", editors and maintainers) keeps the English
 * revision of English wording changes; the Worker enforces the role and records it.
 */
export async function prepareChanges(
  changes: Change[],
  user: Me,
  data: EditorData,
  compendium?: CompendiumData,
  options: { noTranslationImpact?: boolean; clearing?: boolean; inBatch?: number[] } = {},
): Promise<Change[]> {
  const denied = permissionError(changes, user);
  if (denied) throw new Error(denied);
  const unreadable = changes.find(
    ({ hash, global }) => !global && data.bundle.unreadable?.includes(hash),
  );
  if (unreadable)
    throw new Error(`Tooltip ${unreadable.hash}: ${unreadableMessage} Your draft is kept`);
  const noTranslationImpact = options.noTranslationImpact === true;
  if (noTranslationImpact && user.role !== 'maintainer' && user.role !== 'editor')
    throw new Error(
      'Only editors and maintainers can mark a save as having no translation impact.',
    );
  const now = new Date().toISOString();
  const issues = await requestSaveValidation(
    changes,
    data,
    liveFallback(changes, now, noTranslationImpact, data.bundle.tooltips),
    options.clearing === true && (user.role === 'maintainer' || user.role === 'editor'),
    options.inBatch,
  );
  if (issues.some((issue) => issue.severity === 'error')) {
    const dependents = [
      ...new Set(
        issues
          .filter(
            (issue) =>
              issue.severity === 'error' && !changes.some((change) => change.hash === issue.hash),
          )
          .map((issue) => issue.hash),
      ),
    ];
    throw new Error(
      `Validation errors must be fixed before saving.${dependents.length ? ` This save would break dependent tooltip${dependents.length === 1 ? '' : 's'}: ${dependents.join(', ')}.` : ''}`,
    );
  }
  return Promise.all(
    changes.map(async (change) => {
      // The server stamps a global itself.
      if (change.global) return change;
      return {
        ...change,
        next: await enrichTooltip({
          before: change.base ?? undefined,
          next: change.next,
          user,
          item: data.items[change.hash],
          ...(compendium ? { compendium } : {}),
          now,
          ...(change.translationRevisions && { translationRevisions: change.translationRevisions }),
          ...(noTranslationImpact ? { noTranslationImpact } : {}),
        }),
      };
    }),
  );
}
