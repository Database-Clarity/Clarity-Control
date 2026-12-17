import { z } from 'zod';
import { globalStoreSchema } from '../globals/model.js';

export const globalLayoutSchema = z
  .object({ version: z.literal(1), aggregates: globalStoreSchema.shape.aggregates })
  .strict()
  .refine(
    (layout) =>
      (layout.aggregates.length === 2 || layout.aggregates.length === 3) &&
      new Set(layout.aggregates.map((aggregate) => aggregate.document.hash)).size ===
        layout.aggregates.length &&
      layout.aggregates.every((aggregate) => [1, 2, 3].includes(aggregate.document.hash)) &&
      [2, 3].every((hash) =>
        layout.aggregates.some((aggregate) => aggregate.document.hash === hash),
      ),
    'Both compatibility libraries are required',
  );
export const globalPublishedSchema = z
  .object({
    version: z.literal(1),
    destination: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    store: globalStoreSchema,
  })
  .strict()
  .refine(
    (published) =>
      (published.store.aggregates.length === 2 || published.store.aggregates.length === 3) &&
      [2, 3].every((hash) =>
        published.store.aggregates.some((aggregate) => aggregate.document.hash === hash),
      ),
    'Both published compatibility libraries are required',
  );
export const globalsReleasePaths = {
  layout: 'globals/layout.json',
  sync: 'globals/sync.json',
  entry: (id: string) => `globals/entries/${id}.json`,
  published: (destination: string) => `globals/live/${destination}.json`,
};

export const emptyGitTree = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
