/** 90 calendar days, counted from the first English change after the translation was made. */
export const translationMaxAge = 90 * 24 * 60 * 60 * 1000;

/**
 * When each replaced English revision was replaced: its `updatedAt` to that moment. Written only
 * by the server and the publisher, and only where `translationAge` is on.
 */
export type ReplacedEnglish = Record<string, string>;
interface English {
  updatedAt?: string;
  sourceUpdatedAt?: string;
  replaced?: ReplacedEnglish;
}
type Texts = { en?: English } & Record<string, { sourceUpdatedAt?: string } | undefined>;

/** Each English revision and when it was replaced; the current one never was. */
const revisionsOf = (english: English) => [
  ...Object.entries(english.replaced ?? {}).map(([revision, at]) => ({
    revision: Date.parse(revision),
    until: Date.parse(at),
  })),
  { revision: Date.parse(english.updatedAt ?? ''), until: Infinity },
];
type Revision = ReturnType<typeof revisionsOf>[number];

/** When a revision went live: as the one before it was replaced. A batch writes it much earlier. */
const liveFrom = ({ revision, until }: Revision, all: readonly Revision[]) =>
  Math.max(revision, ...all.map((other) => other.until).filter((at) => at < until));

/**
 * When the English first changed after a translation of revision `source`; undefined for never.
 * A source 1 ms before a revision is no revision: a batch or a merge marks a translation as
 * outdated beside that English on purpose (boundTranslationSources).
 */
export function firstEnglishChange(
  english: English | undefined,
  source: string | undefined,
): number | undefined {
  if (!english?.updatedAt || !source) return undefined;
  const made = Date.parse(source);
  const current = Date.parse(english.updatedAt);
  if (made === current) return undefined;
  const all = revisionsOf(english);
  const known = new Map(all.map(({ revision, until }) => [revision, until]));
  // Marked beside an English that was already replaced: that is the change. A mark from before
  // that has its own entry (withReplacedEnglish).
  const until = known.get(made) ?? (made + 1 === current ? undefined : known.get(made + 1));
  if (until !== undefined) return until;
  if (made > current) return undefined;
  // Marked beside the current English: it was outdated from the day that English went live.
  if (made + 1 === current) return liveFrom(all[all.length - 1]!, all);
  // A revision the record does not hold: the change is when the first later one went live. That is
  // not always the next one by date, because a batch writes its English long before.
  const later = all
    .filter(({ revision }) => revision > made && !known.has(revision + 1))
    .map((revision) => liveFrom(revision, all));
  return later.length ? Math.min(...later) : undefined;
}

/** The last moment at which a translation still counts; undefined while its English is the same. */
export function translationUsableUntil(
  english: English | undefined,
  source: string | undefined,
): number | undefined {
  const first = firstEnglishChange(english, source);
  return first === undefined ? undefined : first + translationMaxAge;
}

/** Strictly past the 90 days at `at`; exact equality still keeps the translation. */
export function translationTooOld(
  english: English | undefined,
  source: string | undefined,
  at: number,
): boolean {
  const until = translationUsableUntil(english, source);
  return until !== undefined && at > until;
}

/**
 * The record for English that replaces `before` at `at`. A revision that stays (a markup-only or
 * "no change in meaning" edit) adds nothing. Of the entries past 90 days only the newest date stays:
 * every translation of an older revision is past them as well.
 */
export function replacedEnglish(
  before: English | undefined,
  after: English | undefined,
  at: number,
): ReplacedEnglish | undefined {
  if (!before?.updatedAt || !after) return before?.replaced;
  if (before.updatedAt === after.updatedAt) return before.replaced;
  const entries = Object.entries({
    ...before.replaced,
    [before.updatedAt]: new Date(at).toISOString(),
  }).filter(([revision]) => revision !== after.updatedAt);
  const old = entries
    .map(([, date]) => Date.parse(date))
    .filter((date) => at > date + translationMaxAge);
  const kept = entries.filter(([, date]) => Date.parse(date) >= Math.max(...old));
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/** The English that is about to be replaced, with the start of a mark beside it in its record. */
function withMark(text: Texts): English | undefined {
  const { en } = text;
  if (!en?.updatedAt) return en;
  const mark = new Date(Date.parse(en.updatedAt) - 1).toISOString();
  if (en.replaced?.[mark] || !Object.values(text).some((entry) => entry?.sourceUpdatedAt === mark))
    return en;
  const all = revisionsOf(en);
  const from = new Date(liveFrom(all[all.length - 1]!, all)).toISOString();
  return { ...en, replaced: { ...en.replaced, [mark]: from } };
}

/**
 * `after` with the server's own record in place of whatever was submitted. Without `at` (the rule
 * is off) the stored record stays as it is.
 */
export function withReplacedEnglish<T extends { text: { en?: English } }>(
  before: { text: Texts } | null | undefined,
  after: T,
  at: number | undefined,
): T {
  const { en } = after.text;
  const stored = before?.text.en;
  if (!en || (at === undefined && !en.replaced && !stored?.replaced)) return after;
  const entry = { ...en };
  delete entry.replaced;
  const replaced =
    at === undefined
      ? stored?.replaced
      : replacedEnglish(before ? withMark(before.text) : undefined, en, at);
  return { ...after, text: { ...after.text, en: { ...entry, ...(replaced && { replaced }) } } };
}
