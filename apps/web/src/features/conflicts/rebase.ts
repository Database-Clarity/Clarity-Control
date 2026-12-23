import {
  isMarkupOnly,
  langSchema,
  languages,
  mergeTextWithMarkers,
  merge3,
  moveTranslationSources,
  resolveConflictMarkers,
  stableStringify,
  tooltipSchema,
  writeConflictMarkers,
  type Lang,
  type LangText,
  type Tooltip,
} from '@clarity/core';
import type { SaveConflict } from '../../services/api';
import {
  pendingDraft,
  retainedCompendiumReview,
  retainedRevisions,
  sameDraftContent,
  type Drafts,
} from '../../services/draftStorage';
import type { TranslationRevisions } from '../../../../../packages/core/src/translationRevision';
import { resolveConflicts, resolutionKey, type Resolutions } from './reducer';

/** "2026-11-03 18:02" in the viewer's local time: the stamp on the closing marker. */
export function stampOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** What follows ">>>>>>> theirs": who wrote their version, and when. */
export function theirsLabel(entry: LangText | undefined): string {
  return entry ? `(${entry.updatedBy.replace(/[\r\n]+/g, ' ')}, ${stampOf(entry.updatedAt)})` : '';
}

export const isTextField = (field: string) => field.startsWith('text.');
export const fieldLanguage = (field: string): Lang => langSchema.parse(field.slice(5));

export interface Rebased {
  /** The server's version: the draft's new base. */
  base: Tooltip;
  /** My tooltip on top of it: theirs' other changes merged in, text conflicts as marker blocks. */
  next: Tooltip;
  /** Languages that now carry marker blocks, and how many blocks in all. */
  markerLanguages: Lang[];
  markers: number;
  /** Languages whose text both sides changed but that merged line by line without a conflict. */
  mergedLanguages: Lang[];
  /** Fields that are not text and still need a choice (mine is in the draft until then). */
  rows: string[];
}

/**
 * Rebases my tooltip on the server's: everything only they changed comes along, a text both
 * sides changed is merged line by line with a marker block where the same lines differ, and any
 * other conflicting field keeps my value until a row asks which one to keep. Not for `$exists`.
 */
export function rebaseConflict(
  conflict: SaveConflict & { returning?: string[] },
  label: (theirs: LangText | undefined) => string = theirsLabel,
): Rebased | null {
  const { base, head, next, fields } = conflict;
  if (!base || !head || fields.includes('$exists')) return null;
  const mine: Resolutions = {};
  for (const field of fields) mine[resolutionKey(conflict.hash, field)] = { choice: 'mine' };
  const resolved = resolveConflicts([{ hash: conflict.hash, base, next }], [conflict], mine)
    .changes[0];
  if (!resolved) return null;
  const merged: Tooltip = structuredClone(resolved.next);
  const markerLanguages: Lang[] = [];
  const mergedLanguages: Lang[] = [];
  let markers = 0;
  for (const field of fields.filter(isTextField)) {
    const lang = fieldLanguage(field);
    if (
      lang !== 'en' &&
      conflict.translationRevisions?.[lang] &&
      next.text[lang]?.text === base.text[lang]?.text
    ) {
      if (head.text[lang]) merged.text[lang] = head.text[lang];
      else delete merged.text[lang];
      continue;
    }
    const mine = next.text[lang]?.text ?? '';
    const theirs = head.text[lang]?.text ?? '';
    const stamp = label(head.text[lang]);
    let result = mergeTextWithMarkers(base.text[lang]?.text ?? '', mine, theirs, stamp);
    // The merge would bring a removed line back: ask about the whole text instead. Mine keeps
    // their other changes.
    if (conflict.returning?.includes(field)) {
      const lines = (text: string) => text.split(/\r?\n/);
      const kept = lines(resolveConflictMarkers(result.text, 'mine'));
      const eol = `${mine}${theirs}`.includes('\r\n') ? '\r\n' : '\n';
      result = { text: writeConflictMarkers(kept, lines(theirs), stamp, eol), conflicts: 1 };
    }
    const entry = next.text[lang] ?? head.text[lang];
    if (!entry) continue;
    merged.text[lang] = { ...entry, text: result.text };
    if (result.conflicts > 0) {
      markerLanguages.push(lang);
      markers += result.conflicts;
    } else mergedLanguages.push(lang);
  }
  const { en } = merged.text;
  const theirs = head.text.en;
  if (
    en &&
    theirs &&
    markerLanguages.includes('en') &&
    !isMarkupOnly(theirs.text, next.text.en?.text ?? '')
  ) {
    // Until it is answered, my English counts as older than theirs, so a translation of mine is
    // outdated beside theirs. If mine is kept, the save gives it and its translations a new age.
    const updatedAt = new Date(Date.parse(theirs.updatedAt) - 1).toISOString();
    merged.text = { ...moveTranslationSources(merged, updatedAt).text, en: { ...en, updatedAt } };
  }
  return {
    base: head,
    next: tooltipSchema.parse(merged),
    markerLanguages,
    markers,
    mergedLanguages,
    rows: fields.filter((field) => !isTextField(field)),
  };
}

/**
 * Reload after another tab changed the drafts: a three-way merge of the draft per tooltip.
 * `ancestor` is what this tab last read or wrote; `mine` what it holds now (resolved parts
 * included); `theirs` what the other tab stored. A tooltip only one side touched is taken as it
 * is; one both touched is merged field by field, text line by line with marker blocks, and any
 * other field both changed keeps mine. Nothing either side wrote is dropped silently.
 */
export function reconcileDrafts(ancestor: Drafts, mine: Drafts, theirs: Drafts): Drafts {
  const same = (a?: Drafts[string], b?: Drafts[string]) =>
    a === undefined || b === undefined ? a === b : sameDraftContent(a, b);
  const out: Drafts = {};
  for (const key of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    const a = ancestor[key];
    const m = mine[key];
    const t = theirs[key];
    if (same(m, t)) {
      if (m) out[key] = t && (t.changedAt ?? '') > (m.changedAt ?? '') ? t : m;
    } else if (same(a, t)) {
      if (m) out[key] = m;
    } else if (same(a, m)) {
      if (t) out[key] = t;
    } else if (m && t) out[key] = reconcileOne(a, m, t);
    else {
      const remaining = m ?? t;
      if (remaining) out[key] = reconcileRemovedReview(a, remaining);
    }
  }
  return out;
}

function reconcileRemovedReview(ancestor: Drafts[string] | undefined, remaining: Drafts[string]) {
  if (
    !ancestor ||
    !retainedCompendiumReview(ancestor, ancestor.base, ancestor.next) ||
    ancestor.translationRevisions ||
    stableStringify({ ...ancestor.base, compendium: ancestor.next.compendium }) !==
      stableStringify(ancestor.next) ||
    !retainedCompendiumReview(ancestor, remaining.base, remaining.next)
  )
    return remaining;

  // Undo deletes a review-only draft. Apply that removal to the surviving copy's snapshot.
  const next = { ...remaining.next };
  if (remaining.base.compendium) next.compendium = remaining.base.compendium;
  else delete next.compendium;
  const draft = { ...remaining, next };
  delete draft.compendiumReviewAt;
  return draft;
}

/** `next`, an edit of `base`, as the same edit of `head`. Nothing when they clash. */
function carryOver(base: Tooltip, head: Tooltip, next: Tooltip): Tooltip | undefined {
  const merge = merge3(base, head, next);
  if (merge.ok) return merge.merged;
  // The same text on both sides, but maybe not the same lines.
  const fields = merge.conflicts.map(({ field }) => field);
  const lines = rebaseConflict({ hash: next.hash, base, head, next, fields });
  if (lines && !lines.markers && !lines.rows.length) return lines.next;
}

/**
 * What two versions of a draft are compared with. Both changed the last common draft. Without
 * one, each started from the saved text it had, and those can differ: then one side's edits are
 * first carried over to the other's saved text, so that a part nobody edited never counts as an
 * edit. If neither can be, everything that differs on both sides is asked about.
 */
export function commonStart(
  ancestor: Drafts[string] | undefined,
  mine: Drafts[string],
  theirs: Drafts[string],
): { base: Tooltip; origin: Tooltip; mine: Tooltip; theirs: Tooltip } {
  const same = (a: Tooltip, b: Tooltip) => stableStringify(a) === stableStringify(b);
  const sides = { mine: mine.next, theirs: theirs.next };
  // Keep the newer base: the other tab's when it moved, otherwise mine.
  if (ancestor)
    return {
      base: same(theirs.base, ancestor.base) ? mine.base : theirs.base,
      origin: ancestor.next,
      ...sides,
    };
  if (!same(mine.base, theirs.base)) {
    const here = carryOver(mine.base, theirs.base, mine.next);
    if (here) return { ...sides, base: theirs.base, origin: theirs.base, mine: here };
    const there = carryOver(theirs.base, mine.base, theirs.next);
    if (there) return { ...sides, base: mine.base, origin: mine.base, theirs: there };
  }
  return { base: theirs.base, origin: mine.base, ...sides };
}

function reconcileOne(
  ancestor: Drafts[string] | undefined,
  mine: Drafts[string],
  theirs: Drafts[string],
): Drafts[string] {
  // A link whose copy is still loading cannot be compared with the other side's. Merge the rest,
  // and take the link whole from one side: mine when I changed it, otherwise theirs, unless theirs
  // is unchanged too and only mine can have its copy.
  if ([ancestor, mine, theirs].some((draft) => draft && pendingDraft(draft))) {
    const bare = (draft: Drafts[string]): Drafts[string] => ({
      ...draft,
      base: { ...draft.base, compendium: undefined },
      next: { ...draft.next, compendium: undefined },
    });
    const merged = reconcileOne(ancestor && bare(ancestor), bare(mine), bare(theirs));
    const link = ({ compendium }: Tooltip) => stableStringify(compendium ?? null);
    const edited = (draft: Drafts[string]) => link(draft.base) !== link(draft.next);
    const { base, next } =
      edited(mine) || (!edited(theirs) && pendingDraft(theirs)) ? mine : theirs;
    return {
      ...merged,
      base: { ...merged.base, compendium: base.compendium },
      next: { ...merged.next, compendium: next.compendium },
    };
  }
  const start = commonStart(ancestor, mine, theirs);
  const { base, origin } = start;
  const changedAt =
    (theirs.changedAt ?? '') > (mine.changedAt ?? '') ? theirs.changedAt : mine.changedAt;
  const draft = changedAt ? { base, changedAt } : { base };
  const merge = merge3(origin, start.theirs, start.mine);
  const revisions: TranslationRevisions = {};
  const next = merge.ok
    ? merge.merged
    : (rebaseConflict(
        {
          hash: mine.next.hash,
          base: origin,
          head: start.theirs,
          next: start.mine,
          fields: merge.conflicts.map(({ field }) => field),
        },
        () => '(other tab)',
      )?.next ?? start.mine);
  if (ancestor?.translationRevisions || mine.translationRevisions || theirs.translationRevisions) {
    for (const lang of languages) {
      if (lang === 'en') continue;
      const a = ancestor?.translationRevisions?.[lang];
      const m = mine.translationRevisions?.[lang];
      const t = theirs.translationRevisions?.[lang];
      const mineChanged = stableStringify(m ?? null) !== stableStringify(a ?? null);
      const theirsChanged = stableStringify(t ?? null) !== stableStringify(a ?? null);
      const useMine = mineChanged && (!theirsChanged || changedAt === mine.changedAt);
      const winner = useMine ? m : t;
      const original = useMine ? mine.base : theirs.base;
      if (winner && original.text[lang]?.text === next.text[lang]?.text) revisions[lang] = winner;
    }
  }
  const translationRevisions = retainedRevisions(revisions, base, next);
  const review =
    retainedCompendiumReview(mine, base, next) ?? retainedCompendiumReview(theirs, base, next);
  return { ...draft, next, ...(translationRevisions && { translationRevisions }), ...review };
}
