import type { Lang, TranslationLanguage } from '@clarity/core';
import type { User } from '../../services/api';
import { publisherEnabled } from '../../services/publisher/flag';

export function canEditTooltipFields(user: User | null | undefined): boolean {
  return user?.role === 'maintainer' || user?.role === 'editor' || user?.role === 'trial';
}

/** Signed in without an editing role, as export partners are: drafts and worklists are not theirs. */
export function signedInWithoutRole(user: User | null | undefined): boolean {
  return !!user && !user.role;
}

export function canEditLanguage(
  user: Pick<User, 'role' | 'languages'> | null | undefined,
  lang: Lang,
): boolean {
  if (user?.role === 'maintainer') return true;
  if (lang === 'en') return user?.role === 'editor' || user?.role === 'trial';
  return (
    (user?.role === 'translator' || user?.role === 'editor' || user?.role === 'trial') &&
    user.languages?.includes(lang) === true
  );
}

/** Translation manager of `lang`: manages its translators and rolls back its uploads. */
export function managesLanguage(user: User | null | undefined, lang: Lang): boolean {
  return user?.role === 'translator' && lang !== 'en' && user.manages?.includes(lang) === true;
}

/** Upload rollback (owner 2026-11-16): managers in their languages, maintainers in any but English. */
export function canRollBackUpload(user: User | null | undefined, lang: Lang): boolean {
  return lang !== 'en' && (user?.role === 'maintainer' || managesLanguage(user, lang));
}

type Publisher = Pick<User, 'role'> & Partial<Pick<User, 'languages' | 'translationPublish'>>;
const none: readonly TranslationLanguage[] = [];

/**
 * Languages a translator publishes by themselves from Review (managers included); none unless the
 * Worker offers it and this build has the publisher. Never English, and never an editor's rows.
 */
export function publishLanguages(
  user: Publisher | null | undefined,
): readonly TranslationLanguage[] {
  if (!canPublishTranslations(user)) return none;
  const languages = user?.languages?.filter((lang) => lang !== 'en');
  return languages?.length ? languages : none;
}

/** Their Review is the translators' own, even while no language is assigned. */
export function canPublishTranslations(user: Publisher | null | undefined): boolean {
  return user?.role === 'translator' && !!user.translationPublish && publisherEnabled();
}

export function canPushLive(user: User | null | undefined): boolean {
  return user?.role === 'maintainer' || user?.role === 'editor';
}

/**
 * The shared built-in worklists `user` sees (Management → Worklists): what the Worker's `/me` says,
 * or, from an older Worker, the default (maintainers all; editors all three; nobody else).
 */
export function canSeeWorklist(
  user: User | null | undefined,
  id: 'drafts' | 'parity' | 'trial-changes',
): boolean {
  if (!user?.role) return false;
  if (user.role === 'maintainer') return true;
  return user.worklists ? user.worklists.includes(id) : user.role === 'editor';
}
