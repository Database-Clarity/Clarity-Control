import type { Marks } from '@clarity/core/marks';

/** The Worker's answer to GET /marks: one page with every row. */
export const marksPage = (
  { types, entries, compendium = {} }: Marks,
  next: number | null = null,
) => ({
  types,
  decisions: Object.entries(compendium).map(([hash, { kind, by, at }]) => [
    Number(hash),
    kind,
    by,
    at,
  ]),
  marks: Object.entries(entries).flatMap(([hash, marks]) =>
    marks.map(({ type, by, at, note }) => [Number(hash), type, by, at, note ?? null]),
  ),
  next,
});
