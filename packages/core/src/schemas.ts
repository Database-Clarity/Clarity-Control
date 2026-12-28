import { z } from 'zod';
import { hashSchema, legacyMetadataSchema } from './legacy.js';
import { langSchema } from './languages.js';
import { compendiumLinkSchema } from './compendium/types.js';
import { associationSchema } from './associations.js';

export const timestampSchema = z.string().datetime({ offset: true });
const numberId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const numberMapSchema = z
  .object({
    ids: z.array(numberId),
    next: numberId,
    retired: z.record(
      z.string().regex(/^[1-9]\d*$/),
      z.union([
        z.string(),
        z.null(),
        z
          .object({
            value: z.string(),
            fallback: z.array(langSchema),
            variables: z.record(z.string(), z.string()).optional(),
          })
          .strict(),
      ]),
    ),
  })
  .strict()
  .superRefine((map, ctx) => {
    const all = [...map.ids, ...Object.keys(map.retired).map(Number)];
    if (
      new Set(all).size !== all.length ||
      all.some((id) => !Number.isSafeInteger(id) || id >= map.next)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Number ids must be unique, disjoint, and below next.',
      });
  });
export type NumberMap = z.infer<typeof numberMapSchema>;
export const langTextSchema = z
  .object({
    text: z.string(),
    updatedAt: timestampSchema,
    updatedBy: z.string(),
    sourceUpdatedAt: timestampSchema.optional(),
    numbers: numberMapSchema.optional(),
    /** English only, server-owned: when each earlier revision was replaced (translationAge.ts). */
    replaced: z.record(timestampSchema, timestampSchema).optional(),
  })
  .strict();
export const tooltipSchema = z
  .object({
    hash: hashSchema,
    custom: z.object({ name: z.string(), categoryId: z.string() }).strict().optional(),
    text: z.partialRecord(langSchema, langTextSchema),
    associated: z
      .array(associationSchema)
      .refine(
        (values) => new Set(values.map(({ hash }) => hash)).size === values.length,
        'Associations must be unique',
      ),
    compendium: compendiumLinkSchema.optional(),
    bungieSnapshot: z
      .object({
        /** Absent in snapshots from before names were stored. */
        name: z.string().optional(),
        description: z.string(),
        snapshotAt: timestampSchema,
      })
      .strict()
      .optional(),
    archive: z
      .object({
        removedAt: timestampSchema,
        lastSeen: z
          .object({
            name: z.string(),
            categoryId: z.string(),
            icon: z.string().optional(),
            manifestVersion: z.string(),
          })
          .strict(),
        successor: hashSchema.optional(),
        note: z.string().optional(),
      })
      .strict()
      .optional(),
    legacy: legacyMetadataSchema.optional(),
  })
  .strict()
  .superRefine((tooltip, ctx) => {
    for (const [lang, entry] of Object.entries(tooltip.text)) {
      if (
        entry.numbers !== undefined &&
        (lang !== 'en' || (tooltip.hash >= 1 && tooltip.hash <= 3))
      )
        ctx.addIssue({
          code: 'custom',
          path: ['text', lang, 'numbers'],
          message: 'Number maps belong only to tooltip English.',
        });
      if (entry.replaced !== undefined && lang !== 'en')
        ctx.addIssue({
          code: 'custom',
          path: ['text', lang, 'replaced'],
          message: 'Only English records its replaced revisions.',
        });
    }
  });
const worklistRolesSchema = z
  .array(z.enum(['editor', 'trial', 'translator']))
  .refine((roles) => new Set(roles).size === roles.length, 'Duplicate role');
export const permissionsSchema = z
  .object({
    users: z.record(
      z.string().regex(/^[1-9]\d*$/),
      z
        .object({
          login: z.string().min(1),
          role: z.enum(['maintainer', 'editor', 'trial', 'translator']),
          languages: z.array(langSchema).optional(),
          /**
           * Translation manager (PRODUCT "Translation managers"): the languages this translator
           * manages (adds/removes translators, rolls back uploads). Only translators, and only
           * languages they translate, never English; maintainers assign it.
           */
          manages: z.array(langSchema).min(1).optional(),
        })
        .strict()
        .refine(
          (access) =>
            !access.manages ||
            (access.role === 'translator' &&
              access.manages.every((lang) => lang !== 'en' && access.languages?.includes(lang))),
          'Only translators manage languages, and only non-English languages they translate',
        ),
    ),
    /**
     * Export partners (spec section 4): numeric GitHub id -> the export projects that account may
     * edit. Optional and additive, so files without it parse as before. A user listed only here
     * has the `partner` role: read-only, published data only, and nothing in `users` grants it.
     */
    partners: z
      .record(
        z.string().regex(/^[1-9]\d*$/),
        z
          .object({
            login: z.string().min(1).max(39),
            projects: z
              .array(z.string().regex(/^[a-z][a-z0-9-]{1,31}$/))
              .min(1)
              .max(40)
              .refine((list) => new Set(list).size === list.length, 'Duplicate project'),
          })
          .strict(),
      )
      .optional(),
    /**
     * Built-in worklist visibility (PRODUCT "Custom worklists", "Team page design"): the roles
     * besides maintainers that see each shared built-in worklist. Maintainers always see every
     * one, so they are never listed. Optional and additive: a file without it, or without a key,
     * uses `defaultWorklistRoles`. "Trial editor changes" is fixed (maintainers and editors).
     */
    worklists: z
      .object({
        drafts: worklistRolesSchema.optional(),
        parity: worklistRolesSchema
          .refine(
            (roles) => !roles.includes('translator'),
            'Translators cannot see Compendium parity',
          )
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type BuiltInWorklist = 'drafts' | 'parity' | 'trial-changes';
export type WorklistRole = z.infer<typeof worklistRolesSchema>[number];
/** Who sees a shared built-in worklist when the permissions file does not say (maintainers too). */
export const defaultWorklistRoles: readonly WorklistRole[] = ['editor'];
/**
 * The built-in worklists `role` sees under `config`: maintainers every one, editors and maintainers
 * "Trial editor changes", and the stored (or default) roles each shared list.
 */
export function visibleWorklists(
  config: Pick<Permissions, 'worklists'>,
  role: Permissions['users'][string]['role'] | 'partner' | null | undefined,
): BuiltInWorklist[] {
  if (role === 'maintainer') return ['drafts', 'parity', 'trial-changes'];
  if (!role || role === 'partner') return [];
  const shown = (['drafts', 'parity'] as const).filter((id) =>
    (config.worklists?.[id] ?? defaultWorklistRoles).includes(role),
  );
  return role === 'editor' ? [...shown, 'trial-changes'] : shown;
}
export const pushedSchema = z.record(
  z
    .string()
    .regex(/^(0|[1-9]\d*)$/)
    .refine((value) => Number(value) <= 0xffffffff),
  z.string().regex(/^[0-9a-f]{64}$/),
);
export type LangText = z.infer<typeof langTextSchema>;
export type Tooltip = z.infer<typeof tooltipSchema>;
export type TooltipInput = z.input<typeof tooltipSchema>;
/** Metadata-only records stay in editor-data, never in consumer inputs or push queues. */
export function hasTooltipText(tooltip: Tooltip): boolean {
  return Object.values(tooltip.text).some((entry) => entry?.text.trim());
}
/** Reserved declaration libraries remain consumer inputs even when intentionally cleared. */
export function isTextlessDescription(tooltip: Tooltip): boolean {
  return tooltip.hash > 3 && !hasTooltipText(tooltip);
}
export type Permissions = z.infer<typeof permissionsSchema>;
export type Pushed = z.infer<typeof pushedSchema>;
