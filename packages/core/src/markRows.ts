import { z } from 'zod';
import { hashSchema } from './legacy.js';
import {
  compendiumDecisionKindSchema,
  entryMarkSchema,
  markActionSchema,
  markTypeSchema,
  type CompendiumDecision,
  type Marks,
  type MarkType,
} from './marks.js';

/**
 * Entry marks as the Worker stores and sends them: one row each. `marks.ts` keeps the shape of the
 * former config/marks.json file, which the bundled publisher still knows.
 */
const { by, at } = entryMarkSchema.shape;
export const markRowSchema = z.tuple([
  hashSchema,
  entryMarkSchema.shape.type,
  by,
  at,
  entryMarkSchema.shape.note.nullable(),
]);
export const decisionRowSchema = z.tuple([hashSchema, compendiumDecisionKindSchema, by, at]);
export type MarkRow = z.infer<typeof markRowSchema>;
export type DecisionRow = z.infer<typeof decisionRowSchema>;

/** GET /marks: the first page carries the types and decisions; `next` asks for more marks. */
export const marksPageSchema = z.object({
  types: z.array(markTypeSchema).optional(),
  decisions: z.array(decisionRowSchema).optional(),
  marks: z.array(markRowSchema),
  next: z.number().int().positive().nullable(),
});
/** GET /marks/decisions, for signed-out visitors: never who decided, or when. */
export const publicDecisionsSchema = z.object({
  decisions: z.array(z.tuple([hashSchema, compendiumDecisionKindSchema])),
});

/** The marks as a page holds them: signed-out visitors do not get who decided, or when. */
export type MarksView = Omit<Marks, 'compendium'> & {
  compendium?: Record<string, Pick<CompendiumDecision, 'kind'> & Partial<CompendiumDecision>>;
};

/** PUT /marks. `onlyIfMissing` refuses to replace a mark somebody else made meanwhile. */
export const changeMarksSchema = z
  .object({ change: markActionSchema, onlyIfMissing: z.boolean().optional() })
  .strict();
/** Who and when the Worker recorded for a change. */
export const markStampSchema = z.object({ by, at });

/**
 * The rows as one document. A later row replaces an earlier one of the same entry and type, and a
 * mark whose type is gone is left out: both can happen when marks change between two pages.
 */
export function marksFromRows(
  types: MarkType[],
  marks: readonly MarkRow[],
  decisions: readonly DecisionRow[],
): Marks {
  const known = new Set(types.map((type) => type.id));
  const entries: Marks['entries'] = {};
  for (const [hash, type, by, at, note] of marks) {
    if (!known.has(type)) continue;
    const list = (entries[hash] ??= []);
    const index = list.findIndex((mark) => mark.type === type);
    if (index >= 0) list.splice(index, 1);
    list.push({ type, ...(note ? { note } : {}), by, at });
  }
  return {
    types,
    entries,
    ...(decisions.length
      ? {
          compendium: Object.fromEntries(
            decisions.map(([hash, kind, by, at]) => [hash, { kind, by, at }]),
          ),
        }
      : {}),
  };
}
