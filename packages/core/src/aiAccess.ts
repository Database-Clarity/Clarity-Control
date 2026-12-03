import { z } from 'zod';

/**
 * AI drafting grants (AI spec section 3): `ai/access.json` in the data branch, outside `config/`
 * (a globals sync identity). Maintainers always have own-key access and are never listed; a
 * maintainer ticks anyone else on the team. Only the AI routes and `/me` read this file, so no
 * other reader breaks when it changes. A missing, empty, or invalid file means "no grants".
 */
export const aiAccessPath = 'ai/access.json';

/** `own-key` now; `team-key` is reserved for the later shared-key phase (D10). */
export const aiGrantKinds = ['own-key'] as const;
export type AiGrant = (typeof aiGrantKinds)[number];

export const aiGrantsSchema = z.record(z.string().regex(/^[1-9]\d*$/), z.enum(aiGrantKinds));
export type AiGrants = z.infer<typeof aiGrantsSchema>;

export const aiAccessSchema = z
  .object({ schemaVersion: z.literal(1), users: aiGrantsSchema })
  .strict();
export type AiAccess = z.infer<typeof aiAccessSchema>;

/** The grants in a stored file value; anything unreadable is no grants, never an error. */
export function aiGrantsOf(value: unknown): AiGrants {
  const parsed = aiAccessSchema.safeParse(value);
  return parsed.success ? parsed.data.users : {};
}

/** Only ids still on the team keep a grant (a removed person never keeps one). */
export function teamGrants(grants: AiGrants, users: Record<string, unknown>): AiGrants {
  return Object.fromEntries(Object.entries(grants).filter(([id]) => Object.hasOwn(users, id)));
}

/**
 * The `anthropic-version` header the relay sends; the browser builds request bodies for exactly
 * this version (spec N16), so both sides read it from here.
 */
export const anthropicVersion = '2023-06-01';
