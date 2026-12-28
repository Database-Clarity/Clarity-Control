/**
 * The parts of a model's result beside the text itself (spec-2 section 3): a reason for each
 * change, doubts about the source, a comment, and suggested associations. The same shape may stand
 * in a stored draft file. Only the text can fail a run: here a wrong shape is dropped, and what is
 * too long is cut.
 */
export interface Reason {
  /** Words copied from the changed line; they say which change the reason belongs to. */
  at: string;
  why: string;
}

export interface SuggestedAssociation {
  id: string;
  kind: 'builds-on' | 'references';
  why: string;
}

/** What the model said about its draft, beside the reasons that stand at their changes. */
export interface ModelNotes {
  comment: string;
  doubts: readonly string[];
  /** Reasons that fit no change. */
  otherReasons: readonly Reason[];
  associations: readonly SuggestedAssociation[];
}

const limits = {
  why: 140,
  reasons: 100,
  associations: 12,
  doubt: 240,
  doubts: 6,
  comment: 1200,
} as const;

const cut = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
const lineOf = (value: unknown, limit: number) =>
  typeof value === 'string' ? cut(oneLine(value), limit) : '';
const objects = (value: unknown) =>
  (Array.isArray(value) ? (value as unknown[]) : []).filter(
    (item): item is Record<string, unknown> => !!item && typeof item === 'object',
  );

export const readReasons = (value: unknown): Reason[] =>
  objects(value)
    .map(({ at, why }) => ({
      at: typeof at === 'string' ? oneLine(at) : '',
      why: lineOf(why, limits.why),
    }))
    .filter(({ why }) => why)
    .slice(0, limits.reasons);

export const readAssociations = (value: unknown): SuggestedAssociation[] =>
  objects(value)
    .flatMap(({ id, kind, why }): SuggestedAssociation[] =>
      typeof id === 'string' && id && (kind === 'builds-on' || kind === 'references')
        ? [{ id, kind, why: lineOf(why, limits.why) }]
        : [],
    )
    .slice(0, limits.associations);

export const readDoubts = (value: unknown): string[] =>
  (Array.isArray(value) ? (value as unknown[]) : [])
    .map((doubt) => lineOf(doubt, limits.doubt))
    .filter(Boolean)
    .slice(0, limits.doubts);

export const readComment = (value: unknown): string =>
  typeof value === 'string' ? cut(value.trim(), limits.comment) : '';

/**
 * Gives each reason to the first change, in text order, whose new text holds its words, else to
 * the first whose old text does. `whys` has one entry per change, '' for a change without a
 * reason; `other` are the reasons that fit no change.
 */
export function matchReasons(
  changes: readonly { old: string; next: string }[],
  reasons: readonly Reason[],
): { whys: string[]; other: Reason[] } {
  const found = changes.map(() => new Set<string>());
  const next = changes.map((change) => oneLine(change.next));
  const old = changes.map((change) => oneLine(change.old));
  const other: Reason[] = [];
  for (const reason of reasons) {
    const holds = (text: string) => text.includes(reason.at);
    let index = -1;
    if (reason.at) {
      index = next.findIndex(holds);
      if (index < 0) index = old.findIndex(holds);
    }
    if (index < 0) other.push(reason);
    else found[index]!.add(reason.why);
  }
  // Joined sentences lose the full stop before a semicolon.
  const join = (whys: Set<string>) =>
    [...whys]
      .map((why, index) => (index < whys.size - 1 ? why.replace(/\.$/, '') : why))
      .join('; ');
  return { whys: found.map(join), other };
}
