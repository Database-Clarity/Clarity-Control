import type { Aliases } from '../../../../packages/core/src/aliases.js';
import type { GlobalChange } from '../../../../packages/core/src/globals/document.js';
import type { RemovedLine } from '../../../../packages/core/src/removedLines.js';
import { blobContent, blobSha } from '../github.js';
import { HttpError } from '../http.js';
import type { Access } from '../permissions.js';
import { entrySchema, limits, paths, syncSchema, type SyncState } from './model.js';
import { planGlobalChange, type GlobalPlan, type GlobalSaveConflict } from './plan.js';

export const globalEntryPaths = (globals: readonly GlobalChange[]) =>
  globals.length ? [...globals.map(({ id }) => paths.entry(id)), paths.sync] : [];

/** The browser answers this by sending the same save through the staged route. */
const needsAction = () =>
  new HttpError(409, 'This save lands through the publisher', { stage: true });

type StoredFile = { sha: string; value: unknown } | null | undefined;

/**
 * Text edits of globals inside a direct save: the entry files and one pending cause per entry, so
 * the Action refreshes the compatibility documents ("Sync pending") from this same commit.
 */
export async function planDirectGlobals(
  globals: readonly GlobalChange[],
  files: readonly StoredFile[],
  access: Access,
  login: string,
  head: string,
  aliases: Aliases,
  age?: { lines: readonly RemovedLine[] },
): Promise<
  { conflicts: GlobalSaveConflict[] } | { plans: GlobalPlan[]; files: Record<string, unknown> }
> {
  const plans: GlobalPlan[] = [];
  const conflicts: GlobalSaveConflict[] = [];
  const at = new Date().toISOString();
  for (const [index, change] of globals.entries()) {
    try {
      const stored = files[index] ? entrySchema.parse(files[index].value) : null;
      const plan = planGlobalChange(
        change,
        stored,
        access,
        login,
        at,
        crypto.randomUUID(),
        aliases,
        age,
      );
      if ('conflict' in plan) conflicts.push(plan.conflict);
      else plans.push(plan);
    } catch (error) {
      throw error instanceof HttpError && [403, 422].includes(error.status)
        ? new HttpError(error.status, error.message, { global: change.id })
        : error;
    }
  }
  if (conflicts.length) return { conflicts };
  const changed = plans.filter((plan) => plan.changed);
  if (!changed.length) return { plans, files: {} };
  const sync = syncSchema.parse(files[globals.length]?.value);
  if (
    changed.some((plan) => plan.structural) ||
    sync.causeIds.length + changed.length > limits.causes
  )
    throw needsAction();
  const writes: Record<string, unknown> = {};
  const causes: [string, string][] = [];
  for (const [index, { id }] of globals.entries()) {
    const plan = plans[index]!;
    if (!plan.changed) continue;
    const causeId = crypto.randomUUID();
    writes[paths.entry(id)] = plan.entry;
    writes[`globals/causes/${causeId}.json`] = {
      version: 1,
      id: causeId,
      operation: 'edit',
      globalId: id,
      lang: plan.langs.length === 1 ? plan.langs[0] : null,
      expectedHead: head,
      at,
      by: login,
      before: {
        path: paths.entry(id),
        blob: files[index]!.sha,
        revision: plan.before!.revision,
      },
      after: {
        path: paths.entry(id),
        blob: await blobSha(blobContent(plan.entry)),
        revision: plan.entry.revision,
      },
      intentId: null,
    };
    causes.push([causeId, id]);
  }
  writes[paths.sync] = {
    version: 1,
    status: 'sync-pending',
    causeIds: [...sync.causeIds, ...causes.map(([cause]) => cause)],
    causeEntries: { ...sync.causeEntries, ...Object.fromEntries(causes) },
    lastFailure: sync.lastFailure,
  } satisfies SyncState;
  return { plans, files: writes };
}
