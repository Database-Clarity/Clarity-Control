import {
  hasConflictMarkers,
  isTranslatable,
  languages,
  type Lang,
  type Tooltip,
} from '@clarity/core';
import { asIfSavedNow } from '../../services/translationAge';
import { stampRevisions } from '../../services/save/enrichers/metadata';
import { expectedSubmission, mergeTexts } from '../../services/save/recovery';
import type { EditorData } from '../../stores/data';
import { parityStateOf, type ParityState } from './parity';
import { translatableEntry, translatableGlobals } from './queue';
import type { TranslationRevisions } from '../../../../../packages/core/src/translationRevision';

/** A draft's two sides. */
interface Edit {
  base: Tooltip;
  next: Tooltip;
  translationRevisions?: TranslationRevisions;
}

export type Update = ParityState & {
  /** The English the state was judged against (the draft's, when it edits both). */
  english: string;
  /** The translation that was judged, with \n line ends as in the editor. */
  translation: string;
};

/**
 * The tooltip as saving the open draft would leave it, for judging `lang`: the save's own stamping
 * (`stampRevisions`), merged onto a newer save as the Worker would, with the number map it derives.
 * The saved tooltip stands while the draft leaves this language alone (an unsaved English edit is
 * not behind anything yet) and while the draft cannot be saved over it (a conflict).
 */
export function pendingTooltip(
  saved: Tooltip,
  draft: Edit | undefined,
  lang: Lang,
  now = new Date().toISOString(),
): Tooltip {
  const typed = draft?.next.text[lang]?.text;
  const revision = lang === 'en' ? undefined : draft?.translationRevisions?.[lang];
  if (
    !draft?.next.text.en ||
    (!revision && typed === draft.base.text[lang]?.text) ||
    hasConflictMarkers(typed ?? '')
  )
    return saved;
  const stamped = stampRevisions(
    draft.base,
    draft.next,
    '',
    now,
    false,
    draft.translationRevisions,
  );
  const revised = revision
    ? languages.filter((other) => other !== 'en' && draft.translationRevisions?.[other])
    : [];
  if (draft.base === saved) return expectedSubmission(saved, stamped, revised);
  const merged = mergeTexts(draft.base, saved, stamped);
  return merged.ok ? expectedSubmission(saved, merged.merged, revised) : saved;
}

/**
 * What the editor's banner says needs updating, or null: the Translations tab's rule on the pending
 * tooltip, for the entries the tab can list, so the two never disagree about a saved translation.
 */
export function needsUpdate(
  saved: Tooltip,
  draft: Edit | undefined,
  lang: Lang,
  data: EditorData,
): Update | null {
  if (lang === 'en' || !isTranslatable(saved, data.aliases)) return null;
  const pending = pendingTooltip(saved, draft, lang);
  // `saved` can be the Upcoming tooltip of a batch, which replaces Current when it goes live.
  const state = parityStateOf(asIfSavedNow(data.bundle.tooltips[saved.hash], pending), lang, data);
  return translatableEntry(saved, data) ? updateOf(state, pending, lang) : null;
}

const updateOf = (state: ParityState, judged: Tooltip, lang: Lang): Update | null =>
  state.state === 'outdated'
    ? {
        ...state,
        english: judged.text.en!.text,
        translation: (judged.text[lang]?.text ?? '').replace(/\r\n?/g, '\n'),
      }
    : null;

/** A mark as still correct counts only for the English and the translation it was made for. */
export const confirmedGlobal = (
  draft: Edit | undefined,
  lang: Lang,
  saved: Pick<Tooltip, 'text'> | undefined,
) => {
  const revision = lang === 'en' ? undefined : draft?.translationRevisions?.[lang];
  const english = saved?.text.en;
  return revision &&
    english &&
    Date.parse(revision.sourceUpdatedAt) === Date.parse(english.updatedAt) &&
    saved.text[lang]?.text === draft!.base.text[lang]?.text
    ? revision
    : undefined;
};

/**
 * Whether a newer English, or somebody's newer translation, has overtaken the mark: the server would
 * refuse it. Older data does not count: another tab can hold it while the mark is still right.
 */
export function overtakenMark(
  draft: Edit | undefined,
  lang: Lang,
  saved: Pick<Tooltip, 'text'> | undefined,
): boolean {
  const revision = lang === 'en' ? undefined : draft?.translationRevisions?.[lang];
  const english = saved?.text.en;
  if (!revision || !english) return false;
  const behind = Date.parse(english.updatedAt) - Date.parse(revision.sourceUpdatedAt);
  const now = saved.text[lang];
  const marked = draft!.base.text[lang];
  return (
    behind > 0 ||
    (behind === 0 &&
      now?.text !== marked?.text &&
      Date.parse(now?.updatedAt ?? '') > Date.parse(marked?.updatedAt ?? ''))
  );
}

/** `needsUpdate` for a global: its draft is judged with the dates that the save will give it. */
export function globalNeedsUpdate(
  id: string,
  draft: Edit | undefined,
  lang: Lang,
  data: EditorData,
): Update | null {
  const saved = translatableGlobals(data).get(id);
  const english = saved?.text.en;
  if (lang === 'en' || !english) return null;
  let judged = saved;
  const typed = draft?.next.text[lang];
  if (draft && typed && typed.text !== draft.base.text[lang]?.text) {
    if (hasConflictMarkers(typed.text)) return null;
    const written = draft.next.text.en;
    // English written in the same draft: the translation belongs to it.
    const both = written && written.text !== draft.base.text.en?.text;
    const source = (both ? written : (draft.base.text.en ?? english)).updatedAt;
    judged = {
      ...saved,
      text: {
        ...saved.text,
        en: both ? written : english,
        [lang]: { ...typed, sourceUpdatedAt: source },
      },
    };
  } else if (confirmedGlobal(draft, lang, saved) && saved.text[lang])
    judged = {
      ...saved,
      text: {
        ...saved.text,
        [lang]: { ...saved.text[lang], sourceUpdatedAt: english.updatedAt },
      },
    };
  return updateOf(parityStateOf(judged, lang, data), judged, lang);
}
