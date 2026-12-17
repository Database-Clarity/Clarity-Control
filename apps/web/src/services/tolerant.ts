import { z } from 'zod';

type Issue = z.core.$ZodIssue;

/** Paths of the keys a strict schema does not know, when they are all that is wrong. */
function unknownKeys(
  issues: readonly Issue[],
  at: PropertyKey[] = [],
): PropertyKey[][] | undefined {
  const found: PropertyKey[][] = [];
  for (const issue of issues) {
    const path = [...at, ...issue.path];
    if (issue.code === 'unrecognized_keys') found.push(...issue.keys.map((key) => [...path, key]));
    else if (issue.code === 'invalid_union') {
      const option = issue.errors.map((errors) => unknownKeys(errors, path)).find(Boolean);
      if (!option) return;
      found.push(...option);
    } else return;
  }
  return found;
}

/**
 * Reads `value` with a schema the writers share, ignoring fields this build does not know. They
 * are dropped from the result, as a non-strict schema would; anything else wrong still fails.
 */
export function readTolerant<T>(schema: z.ZodType<T>, value: unknown) {
  const read = schema.safeParse(value);
  const unknown = read.success ? undefined : unknownKeys(read.error.issues);
  if (!unknown) return read;
  const known = structuredClone(value);
  for (const path of unknown) {
    const parent = path
      .slice(0, -1)
      .reduce<unknown>((node, key) => (node as Record<PropertyKey, unknown>)[key], known);
    delete (parent as Record<PropertyKey, unknown>)[path.at(-1)!];
  }
  return schema.safeParse(known);
}

/** `readTolerant` as a schema. */
export const tolerant = <T>(schema: z.ZodType<T>): z.ZodType<T> =>
  z.unknown().transform((input, ctx) => {
    const read = readTolerant(schema, input);
    if (read.success) return read.data;
    for (const { path, message } of read.error.issues)
      ctx.addIssue({ code: 'custom', path, message });
    return z.NEVER;
  });
