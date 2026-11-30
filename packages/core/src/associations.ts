import { z } from 'zod';
import { resolveAlias, type Aliases } from './aliases.js';
import { hashSchema } from './legacy.js';

const associationKindSchema = z.enum(['key-context', 'related']);
export type AssociationKind = z.infer<typeof associationKindSchema>;

const associationEntrySchema = z
  .object({ hash: hashSchema, kind: associationKindSchema.default('related') })
  .strict();
export type Association = z.output<typeof associationEntrySchema>;

export const associationSchema = z.union([
  associationEntrySchema,
  hashSchema.transform((hash): Association => ({ hash, kind: 'related' })),
]);

/** Live input supports historical numeric rows and rows with explicit kinds. */
export type AssociationInput = number | Association;

export const associationHash = (entry: AssociationInput): number =>
  typeof entry === 'number' ? entry : entry.hash;

/** Preserve the first canonical target and retain numeric wire values for all-Related lists. */
export function projectAssociations(
  associated: readonly Association[],
  aliases: Aliases = {},
): AssociationInput[] {
  const seen = new Set<number>();
  const projected: Association[] = [];
  for (const entry of associated) {
    const hash = resolveAlias(entry.hash, aliases);
    if (seen.has(hash)) continue;
    seen.add(hash);
    projected.push({ hash, kind: entry.kind });
  }
  return projected.some(({ kind }) => kind === 'key-context')
    ? projected
    : projected.map(associationHash);
}
