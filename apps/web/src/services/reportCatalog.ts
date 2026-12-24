import * as z from 'zod/mini';
import { showcaseTooltipHash } from '@clarity/core/markup/showcase';

export const reportCatalogUrl =
  'https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database/editor-data-bundle/report-items.json';

const catalogItemSchema = z.object({
  owner: z.int().check(z.nonnegative()),
  langs: z.array(z.string()),
  variant: z.string(),
  name: z.string(),
  icon: z.string(),
  category: z.string(),
  type: z.string(),
});
export type ReportCatalogItem = z.infer<typeof catalogItemSchema>;
export const reportCatalogSchema = z.object({
  v: z.literal(1),
  sourceCommit: z.string().check(z.regex(/^[a-f0-9]{40}$/)),
  generatorCommit: z.optional(z.string().check(z.regex(/^[a-f0-9]{40}$/))),
  /** The languages apps show in English now, per tooltip; only with the translation age rule. */
  english: z.optional(z.record(z.string(), z.array(z.string()))),
  items: z.pipe(
    z.record(z.string(), catalogItemSchema),
    z.transform((items) => {
      // Older public snapshots can contain the editor's reserved tooltip or a rendition of it.
      for (const [hash, item] of Object.entries(items)) {
        if (
          Number(hash) === showcaseTooltipHash ||
          item.owner === showcaseTooltipHash ||
          item.variant === `override:${showcaseTooltipHash}`
        )
          delete items[hash];
      }
      return items;
    }),
  ),
});
export type ReportCatalog = z.infer<typeof reportCatalogSchema>;
