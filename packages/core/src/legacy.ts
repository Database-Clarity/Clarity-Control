import { z } from 'zod';
import { langSchema } from './languages.js';
import { legacyStatsSchema } from './legacyStats.js';
import { isEnhancedOriginCategory } from './markup/baseEnhanced.js';

export const hashSchema = z.number().int().min(0).max(0xffffffff);
export const trackerEntrySchema = z.object({
  lastUpdate: z.number().int().nonnegative(),
  updatedBy: z.string().optional(),
}).strict();
export const legacyMetadataSchema = z.object({
  uploadedBy: z.string().optional(),
  lastUpload: z.number().int().nonnegative().optional(),
  inLiveDatabase: z.boolean().optional(),
  uploadToLive: z.boolean().optional(),
  updateTracker: z.object({
    descriptions: z.partialRecord(langSchema, trackerEntrySchema),
  }).strict().optional(),
}).strict();
export const legacyPerkSchema = legacyMetadataSchema.extend({
  hash: hashSchema,
  name: z.string(),
  type: z.string(),
  isEnhancedOrigin: z.literal(true).optional(),
  itemHash: hashSchema.optional(),
  itemName: z.string().optional(),
  editor: z.partialRecord(langSchema, z.object({
    main: z.string(), secondary: z.string(),
    // Export provenance: English fallback retains English number formatting.
    englishFallback: z.literal(true).optional(),
  }).strict()),
  updateTracker: z.object({
    descriptions: z.partialRecord(langSchema, trackerEntrySchema),
    stats: trackerEntrySchema.optional(),
  }).strict().optional(),
  stats: legacyStatsSchema.optional(),
  importStatsFrom: hashSchema.optional(),
  duration: z.array(z.number().finite()).optional(),
  activationCondition: z.string().optional(),
}).strict();
export const legacyDatabaseSchema = z.object({
  perks: z.record(z.string().regex(/^(0|[1-9]\d*)$/), legacyPerkSchema),
  databaseSettings: z.object({
    folders: z.record(z.string(), z.array(z.object({
      name: z.string(), has: z.array(hashSchema), hash: hashSchema.optional(),
    }).strict())),
    enhancedPerks: z.record(z.string(), z.object({
      name: z.string(), linkedWith: hashSchema,
    }).strict()),
    // Accept retired settings as inert input; malformed labels cannot block migration.
    weaponTypeLabels: z.unknown().optional(),
  }).strict(),
}).strict().superRefine(({ perks }, context) => {
  for (const [hash, perk] of Object.entries(perks)) {
    if (Number(hash) !== perk.hash) {
      context.addIssue({ code: 'custom', path: ['perks', hash, 'hash'], message: 'Hash must match record key' });
    }
  }
});
export type LegacyPerk = z.infer<typeof legacyPerkSchema>;
export type LegacyDatabase = z.infer<typeof legacyDatabaseSchema>;
export type LegacyMetadata = z.infer<typeof legacyMetadataSchema>;
export type LegacyFacts = Pick<
  LegacyPerk,
  'name' | 'type' | 'isEnhancedOrigin' | 'itemHash' | 'itemName'
>;
export type LegacyCatalog = Record<string, LegacyFacts>;

export function withEnhancedOriginFact(facts: LegacyFacts, categoryId: string | undefined) {
  // Historical generator pins used the enhanced markup type directly. Their frozen exports
  // must reproduce the old bytes.
  return facts.type === 'Weapon Trait Origin' &&
    !facts.isEnhancedOrigin &&
    isEnhancedOriginCategory(categoryId)
    ? { ...facts, isEnhancedOrigin: true as const }
    : facts;
}

export function withEnhancedOriginFacts(
  facts: LegacyCatalog,
  items?: Readonly<Record<string, { categoryId: string }>>,
): LegacyCatalog {
  if (!items) return facts;
  let result = facts;
  for (const [hash, row] of Object.entries(facts)) {
    const next = withEnhancedOriginFact(row, items[hash]?.categoryId);
    if (next !== row) {
      if (result === facts) result = { ...facts };
      result[hash] = next;
    }
  }
  return result;
}
