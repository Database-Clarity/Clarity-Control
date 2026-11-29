import { markActionSchema, type Marks, type MarkAction } from '@clarity/core/marks';
import { z } from 'zod';

export type MarkEdit = Exclude<MarkAction, { action: 'compendium-set' | 'compendium-clear' }>;
export const queuedMarkEditSchema = z.object({
  id: z.string(),
  change: markActionSchema
    .refine((change) => change.action !== 'compendium-set' && change.action !== 'compendium-clear')
    .transform((change) => change as MarkEdit),
  stamp: z.object({ by: z.number(), at: z.string() }),
  expected: z.string().optional(),
  onlyIfMissing: z.boolean().optional(),
  undoOf: z.string().optional(),
  needsReview: z.boolean().optional(),
});
export type QueuedMarkEdit = z.infer<typeof queuedMarkEditSchema>;
export type MarkEditOptions = {
  onlyIfMissing?: boolean;
  expected?: { target: string | undefined };
  undoOf?: string;
};

export function queueMarkEdit(
  change: MarkEdit,
  by: number,
  marks: Marks,
  options?: MarkEditOptions,
): QueuedMarkEdit {
  return {
    id: crypto.randomUUID(),
    change: queuedMarkEditSchema.shape.change.parse(change),
    stamp: { by, at: new Date().toISOString() },
    expected: options?.expected ? options.expected.target : markTarget(marks, change),
    onlyIfMissing: options?.onlyIfMissing,
    undoOf: options?.undoOf,
  };
}

/** The local projection tolerates edits queued behind a type being removed. The Worker validates writes. */
export function applyMarkEdit(
  marks: Marks,
  { change, stamp, onlyIfMissing }: QueuedMarkEdit,
): Marks {
  switch (change.action) {
    case 'mark':
    case 'unmark': {
      if (!marks.types.some((type) => type.id === change.type)) return marks;
      if (onlyIfMissing && marks.entries[change.hash]?.some((entry) => entry.type === change.type))
        return marks;
      const entries = { ...marks.entries };
      const kept = (entries[change.hash] ?? []).filter((entry) => entry.type !== change.type);
      if (change.action === 'mark')
        kept.push({ type: change.type, ...stamp, ...(change.note && { note: change.note }) });
      if (kept.length) entries[change.hash] = kept;
      else delete entries[change.hash];
      return { ...marks, entries };
    }
    case 'create-type': {
      if (marks.types.some((type) => type.id === change.id)) return marks;
      const { id, label, colour, scope } = change;
      return {
        ...marks,
        types: [...marks.types, { id, label, colour, ...stamp, ...(scope && { scope }) }],
      };
    }
    case 'edit-type': {
      const { id, label, colour, scope } = change;
      return {
        ...marks,
        types: marks.types.map((type) =>
          type.id === id ? { ...type, label, colour, ...(scope && { scope }) } : type,
        ),
      };
    }
    case 'remove-type': {
      const entries = { ...marks.entries };
      for (const [hash, list] of Object.entries(entries)) {
        const kept = list.filter((entry) => entry.type !== change.id);
        if (kept.length) entries[hash] = kept;
        else delete entries[hash];
      }
      return { ...marks, types: marks.types.filter((type) => type.id !== change.id), entries };
    }
  }
}

/** Compare snapshots without client/server timestamp differences for earlier queued edits. */
export function markTarget(marks: Marks, change: MarkEdit): string | undefined {
  if (change.action === 'mark' || change.action === 'unmark') {
    const entry = marks.entries[change.hash]?.find((mark) => mark.type === change.type);
    return entry && JSON.stringify([entry.by, entry.note ?? '']);
  }
  const type = marks.types.find((item) => item.id === change.id);
  if (!type) return undefined;
  if (change.action === 'remove-type') {
    // The confirmation includes the type and the entries the deletion would affect.
    return JSON.stringify([
      [type.label, type.colour, type.scope ?? {}],
      Object.entries(marks.entries).flatMap(([hash, entries]) =>
        entries
          .filter((entry) => entry.type === type.id)
          .map((entry) => [hash, entry.by, entry.note ?? '']),
      ),
    ]);
  }
  return JSON.stringify([type.label, type.colour, type.scope ?? {}]);
}

export function markEditApplied(marks: Marks, { change, stamp }: QueuedMarkEdit): boolean {
  switch (change.action) {
    case 'mark': {
      const entry = marks.entries[change.hash]?.find((item) => item.type === change.type);
      return entry?.by === stamp.by && (entry.note ?? '') === (change.note ?? '');
    }
    case 'unmark':
      return !marks.entries[change.hash]?.some((entry) => entry.type === change.type);
    case 'remove-type':
      return !marks.types.some((type) => type.id === change.id);
    case 'create-type':
    case 'edit-type': {
      const type = marks.types.find((item) => item.id === change.id);
      return (
        !!type &&
        (change.action === 'edit-type' || type.by === stamp.by) &&
        type.label === change.label &&
        type.colour === change.colour &&
        (change.scope === undefined ||
          JSON.stringify(type.scope ?? {}) === JSON.stringify(change.scope))
      );
    }
  }
}
