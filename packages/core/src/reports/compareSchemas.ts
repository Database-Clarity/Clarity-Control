import { z } from 'zod';
import { reportSubmissionSchema as legacySubmission } from './schemas';

export const reportNoteSourceSchema = z
  .object({
    viewed_hash: z.number().int().min(0).max(0xffffffff),
    variant: z.string().regex(/^(base|enhanced|override:\d+)$/),
  })
  .strict();
export type ReportNoteSource = z.infer<typeof reportNoteSourceSchema>;

/** Compare notes can use a separate revision for each rendition. */
export const reportSubmissionSchema = z
  .strictObject({
    ...legacySubmission.shape,
    notes: legacySubmission.shape.notes.element
      .extend({ source: reportNoteSourceSchema.optional() })
      .array()
      .max(5),
  })
  .refine((r) => r.notes.length > 0 || r.note.trim().length > 0, {
    path: ['note'],
    message: 'Mark text with a note or write an overall note',
  })
  .refine(
    (r) =>
      r.notes.every((n) =>
        n.anchor ? n.text.trim().length > 0 : n.text.trim().length > 0 || r.note.trim().length > 0,
      ),
    'Each mark needs a note',
  )
  .refine(
    (r) =>
      r.notes.every((n) => (n.source ? n.anchor !== null : !n.anchor || n.anchor.rev === r.rev)),
    'Selectors must use the report revision',
  );

export type ReportSubmission = z.infer<typeof reportSubmissionSchema>;
