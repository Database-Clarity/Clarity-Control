import { markActionSchema, newMarkScope, type MarkAction } from '@clarity/core/marks';
import type { MarksView as Marks } from '@clarity/core/markRows';

export type DecisionChange = Extract<MarkAction, { hashes: number[] }>;
export type MarkEdit = Exclude<MarkAction, DecisionChange>;
type Stamp = { by: number; at: string };
export type QueuedMarkEdit = {
  change: MarkEdit;
  stamp: Stamp;
  expected: string | undefined;
  onlyIfMissing: boolean;
};

export function queueMarkEdit(
  change: MarkEdit,
  by: number,
  marks: Marks,
  onlyIfMissing: boolean,
): QueuedMarkEdit {
  return {
    change: markActionSchema.parse(change) as MarkEdit,
    stamp: { by, at: new Date().toISOString() },
    expected: markTarget(marks, change),
    onlyIfMissing,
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
        types: [...marks.types, { id, label, colour, ...stamp, scope: newMarkScope(scope) }],
      };
    }
    case 'edit-type': {
      const { id, label, colour, scope } = change;
      return {
        ...marks,
        types: marks.types.map((type) => {
          if (type.id !== id) return type;
          const next = { ...type, label, colour };
          if (scope?.roles || scope?.languages) next.scope = scope;
          else if (scope) delete next.scope;
          return next;
        }),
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

/** A saved decision change on the loaded marks, as the Worker wrote it. */
export function applyDecisionChange(marks: Marks, change: DecisionChange, stamp: Stamp): Marks {
  const compendium = { ...marks.compendium };
  for (const hash of change.hashes)
    if (change.action === 'compendium-clear') delete compendium[hash];
    else if (compendium[hash]?.kind !== change.kind)
      compendium[hash] = { kind: change.kind, ...stamp };
  return { ...marks, compendium };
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
      const scope = change.action === 'create-type' ? newMarkScope(change.scope) : change.scope;
      return (
        !!type &&
        (change.action === 'edit-type' || type.by === stamp.by) &&
        type.label === change.label &&
        type.colour === change.colour &&
        (scope === undefined ||
          JSON.stringify([type.scope?.roles, type.scope?.languages]) ===
            JSON.stringify([scope.roles, scope.languages]))
      );
    }
  }
}
