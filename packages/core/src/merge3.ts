import { stableStringify } from './contentHash.js';
import { languages, type Lang } from './languages.js';
import { tooltipSchema, type LangText, type Tooltip, type TooltipInput } from './schemas.js';
import { isMarkupOnly } from './markup/braces.js';
import { canCarryNumbers } from './numbers/carry.js';
import { numberValues } from './numbers/map.js';

export interface MergeConflict {
  field: string;
  base: unknown;
  head: unknown;
  next: unknown;
}
export type MergeResult = { ok: true; merged: Tooltip } | { ok: false; conflicts: MergeConflict[] };

const equal = (a: unknown, b: unknown) =>
  a === undefined || b === undefined ? a === b : stableStringify(a) === stableStringify(b);

export function merge3(
  baseInput: TooltipInput,
  headInput: TooltipInput,
  nextInput: TooltipInput,
): MergeResult {
  const base = tooltipSchema.parse(baseInput);
  const head = tooltipSchema.parse(headInput);
  const next = tooltipSchema.parse(nextInput);
  if (base.hash !== head.hash || base.hash !== next.hash) {
    throw new Error('Cannot merge different tooltip hashes');
  }
  const conflicts: MergeConflict[] = [];
  function atomic<T>(field: string, original: T, theirs: T, mine: T): T {
    if (equal(theirs, mine) || equal(original, theirs)) return mine;
    if (equal(original, mine)) return theirs;
    conflicts.push({ field, base: original, head: theirs, next: mine });
    return original;
  }
  /** Both sides changed the content identically but stamped it differently (a retried save): keep head's. */
  function stamped<T extends object>(
    field: string,
    original: T | undefined,
    theirs: T | undefined,
    mine: T | undefined,
    content: (value: T) => unknown,
  ): T | undefined {
    const sameChange =
      theirs !== undefined &&
      mine !== undefined &&
      equal(content(theirs), content(mine)) &&
      (original === undefined ||
        !equal(content(original), content(mine)) ||
        // An English save of an unchanged item renews only the snapshot's time.
        (field === 'bungieSnapshot' && !equal(original, theirs)));
    if (sameChange) return theirs;
    return atomic(field, original, theirs, mine);
  }
  const merged: Record<string, unknown> = { hash: base.hash };
  const keys = new Set([...Object.keys(base), ...Object.keys(head), ...Object.keys(next)]);
  for (const key of keys) {
    if (key === 'text' || key === 'associated' || key === 'hash') continue;
    const field = key as keyof Tooltip;
    const value =
      key === 'bungieSnapshot'
        ? stamped(
            key,
            base.bungieSnapshot,
            head.bungieSnapshot,
            next.bungieSnapshot,
            ({ name, description }) => ({ name, description }),
          )
        : atomic(key, base[field], head[field], next[field]);
    if (value !== undefined) merged[key] = value;
  }
  const text: Tooltip['text'] = {};
  /**
   * My new translation names the English I saved with it. When the same words were saved before, the
   * merge keeps that revision, so the translation must name it too.
   */
  const onMergedEnglish = (entry: LangText, language: Lang): LangText => {
    const [english, mine] = [text.en, next.text.en];
    return english &&
      english.text === mine?.text &&
      english.updatedAt !== mine.updatedAt &&
      entry === next.text[language] &&
      entry.sourceUpdatedAt === mine.updatedAt &&
      entry.text !== head.text[language]?.text &&
      entry.updatedAt !== base.text[language]?.updatedAt
      ? { ...entry, sourceUpdatedAt: english.updatedAt }
      : entry;
  };
  for (const language of languages) {
    const original = base.text[language],
      theirs = head.text[language],
      mine = next.text[language];
    const oldEnglish = base.text.en;
    // A real number carry changes only revision metadata, never translated words or authors. It is
    // told by the translation alone: once a conflict is answered, `base` holds the head's English.
    const carried = (entry: LangText) =>
      Boolean(
        original?.sourceUpdatedAt &&
        original.text === entry.text &&
        original.updatedBy === entry.updatedBy &&
        entry.updatedAt === entry.sourceUpdatedAt &&
        Date.parse(entry.updatedAt) > Date.parse(original.sourceUpdatedAt),
      );
    // A markup-only edit is no new translation: it keeps the revision the carry gave this one.
    const keepsCarry = (theirs: LangText, mine: LangText, original: LangText | undefined) => {
      if (mine.updatedAt !== original?.updatedAt || !head.text.en) return false;
      try {
        return isMarkupOnly(theirs.text, mine.text, numberValues(head.text.en, language));
      } catch {
        return false; // A draft's English may no longer fit its number map.
      }
    };
    let edited: LangText | undefined;
    if (language !== 'en' && original && theirs && mine) {
      if (carried(theirs) && mine.text !== original.text) edited = mine;
      else if (carried(mine) && theirs.text !== original.text) edited = theirs;
    }
    if (edited) {
      text[language] =
        theirs && edited === mine && keepsCarry(theirs, edited, original)
          ? { ...theirs, text: edited.text }
          : oldEnglish && text.en && canCarryNumbers(oldEnglish, text.en, edited)
            ? { ...edited, sourceUpdatedAt: text.en.updatedAt }
            : onMergedEnglish(edited, language);
      continue;
    }
    const value = stamped(
      `text.${language}`,
      base.text[language],
      head.text[language],
      next.text[language],
      // Retries keep the complete saved entry, including its authoritative number map.
      (entry) => entry.text,
    );
    if (value !== undefined)
      text[language] = language === 'en' ? value : onMergedEnglish(value, language);
  }
  const original = new Map(base.associated.map(({ hash, kind }) => [hash, kind]));
  const theirs = new Map(head.associated.map(({ hash, kind }) => [hash, kind]));
  const mine = new Map(next.associated.map(({ hash, kind }) => [hash, kind]));
  const sameOrder = (a: readonly number[], b: readonly number[]) =>
    a.length === b.length && a.every((hash, index) => hash === b[index]);
  const baseOrder = [...original.keys()];
  const headOrder = [...theirs.keys()];
  const nextOrder = [...mine.keys()];
  const order = sameOrder(headOrder, baseOrder)
    ? nextOrder
    : sameOrder(nextOrder, baseOrder)
      ? headOrder
      : [...nextOrder, ...headOrder.filter((hash) => !mine.has(hash))];
  const associated: Tooltip['associated'] = [];
  let associationClash = false;
  for (const hash of new Set([...order, ...baseOrder])) {
    const baseKind = original.get(hash);
    const headKind = theirs.get(hash);
    const nextKind = mine.get(hash);
    const kind = headKind === baseKind ? nextKind : headKind;
    if (headKind !== baseKind && nextKind !== baseKind && headKind !== nextKind)
      associationClash = true;
    if (kind !== undefined) associated.push({ hash, kind });
  }
  if (associationClash)
    conflicts.push({
      field: 'associated',
      base: base.associated,
      head: head.associated,
      next: next.associated,
    });
  if (conflicts.length) return { ok: false, conflicts };
  return { ok: true, merged: tooltipSchema.parse({ ...merged, text, associated }) };
}
