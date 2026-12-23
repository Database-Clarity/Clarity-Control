/** 90 calendar days, counted from the first English change after the translation was made. */
export const translationMaxAge = 90 * 24 * 60 * 60 * 1000;

/**
 * When each replaced English revision was replaced: its `updatedAt` to that moment. Written only
 * by the server and the publisher, and only where `translationAge` is on.
 */
export type ReplacedEnglish = Record<string, string>;
interface English {
  updatedAt?: string;
  replaced?: ReplacedEnglish;
}

/** When the English first changed after a translation of revision `source`; undefined for never. */
export function firstEnglishChange(
  english: English | undefined,
  source: string | undefined,
): number | undefined {
  if (!english?.updatedAt || !source) return undefined;
  const made = Date.parse(source);
  const current = Date.parse(english.updatedAt);
  if (made === current) return undefined;
  const revisions: number[] = [];
  for (const [revision, at] of Object.entries(english.replaced ?? {})) {
    if (Date.parse(revision) === made) return Date.parse(at);
    revisions.push(Date.parse(revision));
  }
  if (made > current) return undefined;
  // A revision the record does not hold: the first later one it does hold is the change.
  return Math.min(current, ...revisions.filter((revision) => revision > made));
}

/** Strictly past the 90 days at `at`; exact equality still keeps the translation. */
export function translationTooOld(
  english: English | undefined,
  source: string | undefined,
  at: number,
): boolean {
  const first = firstEnglishChange(english, source);
  return first !== undefined && at > first + translationMaxAge;
}

/**
 * The record for English that replaces `before` at `at`. A revision that stays (a markup-only or
 * "no change in meaning" edit) adds nothing. Of the entries past 90 days only the newest stays:
 * every translation of an older revision is past them as well.
 */
export function replacedEnglish(
  before: English | undefined,
  after: English | undefined,
  at: number,
): ReplacedEnglish | undefined {
  if (!before?.updatedAt || !after) return before?.replaced;
  if (before.updatedAt === after.updatedAt) return before.replaced;
  const when = new Date(at).toISOString();
  const current = Date.parse(after.updatedAt ?? '');
  const entries = Object.entries({
    ...before.replaced,
    [before.updatedAt]: when,
    // A batch can bring English written earlier. boundTranslationSources then marks the
    // translations of the English it replaces as made just before it.
    ...(current < Date.parse(before.updatedAt) && {
      [new Date(current - 1).toISOString()]: when,
    }),
  })
    .filter(([revision]) => revision !== after.updatedAt)
    .sort(([, a], [, b]) => Date.parse(a) - Date.parse(b));
  const old = entries.filter(([, date]) => at > Date.parse(date) + translationMaxAge).length;
  const kept = entries.slice(Math.max(0, old - 1));
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/**
 * `after` with the server's own record in place of whatever was submitted. Without `at` (the rule
 * is off) the stored record stays as it is.
 */
export function withReplacedEnglish<T extends { text: { en?: English } }>(
  before: { text: { en?: English } } | null | undefined,
  after: T,
  at: number | undefined,
): T {
  const { en } = after.text;
  const stored = before?.text.en;
  if (!en || (at === undefined && !en.replaced && !stored?.replaced)) return after;
  const entry = { ...en };
  delete entry.replaced;
  const replaced = at === undefined ? stored?.replaced : replacedEnglish(stored, en, at);
  return { ...after, text: { ...after.text, en: { ...entry, ...(replaced && { replaced }) } } };
}
