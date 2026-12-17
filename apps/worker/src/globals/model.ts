import { z } from 'zod';
import { globalBodyLimit, globalNameLimit, globalRenameLimit } from '../../../../packages/core/src/globals/document.js';
import { langSchema } from '../../../../packages/core/src/languages.js';
import {
  globalIdSchema,
  globalRecordSchema,
  globalRevisionSchema,
} from '../../../../packages/core/src/globals/model.js';

export const limits = {
  fileBytes: 65_536,
  causes: 32,
  page: 3,
};
export const oid = z.string().regex(/^[a-f0-9]{40}$/);
/** Exact canonical bytes used by GitHub.commit, including indentation and final newline. */
export function globalFileBytes(value: unknown): number {
  return new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`).byteLength;
}
const token = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);

const sourceIdentity = z
  .object({ path: z.string().max(256), blob: oid, revision: globalRevisionSchema })
  .strict();
export const pendingCauseSchema = z
  .object({
    version: z.literal(1),
    id: token,
    operation: z.enum(['create', 'edit', 'rename', 'remove']),
    globalId: globalIdSchema,
    lang: langSchema.nullable(),
    /** Written by the Worker before globals joined /save; never read. */
    beforeSources: z.unknown().optional(),
    expectedHead: oid,
    at: z.iso.datetime(),
    by: z.string().min(1).max(128),
    before: sourceIdentity.nullable(),
    after: sourceIdentity,
    intentId: token.nullable(),
  })
  .strict();

export const syncSchema = z
  .object({
    version: z.literal(1),
    // 'sync-failed' is only read: publishers before globals joined /save wrote it.
    status: z.enum(['sync-pending', 'sync-failed', 'current']),
    causeIds: z.array(token).max(limits.causes),
    causeEntries: z.record(token, globalIdSchema),
    // Producer diagnostics are private. Normalize them before returning or persisting state.
    lastFailure: z
      .string()
      .max(512)
      .nullable()
      .transform((v) => (v === null ? null : 'Sync failed.')),
  })
  .strict()
  .refine(
    (v) =>
      new Set(v.causeIds).size === v.causeIds.length &&
      Object.keys(v.causeEntries).length === v.causeIds.length &&
      v.causeIds.every((id) => Object.hasOwn(v.causeEntries, id)) &&
      (v.status === 'current'
        ? v.causeIds.length === 0 && v.lastFailure === null
        : v.causeIds.length > 0) &&
      (v.status !== 'sync-failed' || v.lastFailure !== null),
    'Invalid Sync pending state',
  );
export type SyncState = z.infer<typeof syncSchema>;

export const entrySchema = globalRecordSchema.superRefine((entry, ctx) => {
  if (
    entry.name.length > globalNameLimit ||
    entry.nameHistory.length > globalRenameLimit ||
    Object.values(entry.definitions).some((d) => d.body.length > globalBodyLimit)
  )
    ctx.addIssue({ code: 'custom', message: 'Global entry exceeds admission limits' });
});
export const pageSchema = z
  .object({
    version: z.literal(1),
    ids: z.array(globalIdSchema).max(limits.page),
    nextCursor: token.nullable(),
  })
  .strict();
export const catalogSchema = z
  .object({ version: z.literal(1), lastPage: z.number().int().min(0).max(99999) })
  .strict();
export const paths = {
  sync: 'globals/sync.json',
  entry: (id: string) => `globals/entries/${id}.json`,
  page: (cursor: string) => `globals/pages/${cursor}.json`,
};

/** The stored sync header as readers may see it, in the editor-data bundle. */
export const publicGlobalSync = (sync: SyncState) => ({
  status: sync.status,
  causeIds: sync.causeIds,
  // Never reflect producer error details, tooltip text, or upstream credentials.
  lastFailure: sync.causeIds.length && sync.lastFailure !== null ? 'Sync failed.' : null,
  causeEntries: sync.causeEntries,
});
