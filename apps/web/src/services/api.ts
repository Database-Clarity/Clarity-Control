import { currentSaveRefusal } from '../../../../packages/core/src/currentSaveStage';
import {
  globalIdSchema,
  globalRecordSchema,
  type GlobalRecord,
} from '../../../../packages/core/src/globals/model';
import { hashSchema } from '../../../../packages/core/src/legacy';
import { syncedSettingsSchema } from '../../../../packages/core/src/settings';
import { tooltipSchema, type Tooltip } from '../../../../packages/core/src/schemas';
import {
  translationRevisionsSchema,
  type TranslationRevisions,
} from '../../../../packages/core/src/translationRevision';
import { z } from 'zod';
import type { DraftKey } from './draftKeys';
import { assertNoGlobalAggregates } from './globalsFlag';

export interface Change {
  hash: number;
  base: Tooltip | null;
  next: Tooltip;
  translationRevisions?: TranslationRevisions;
  /** The stable ID when this row is a global: `base` and `next` are then its documents. */
  global?: string;
}
export const conflictSchema = z.object({
  hash: hashSchema,
  base: tooltipSchema.nullable(),
  head: tooltipSchema.nullable(),
  next: tooltipSchema,
  fields: z.array(z.string()),
  translationRevisions: translationRevisionsSchema.optional(),
  headCommit: z.string().optional(),
});
const globalConflictSchema = conflictSchema
  .omit({ translationRevisions: true, headCommit: true })
  .extend({ id: globalIdSchema, entry: globalRecordSchema.nullable() });
export type SaveConflict = z.infer<typeof conflictSchema> & {
  global?: string;
  /** The stored record of a conflicting global; null when there is none. */
  entry?: GlobalRecord | null;
};
/** A refused save's conflicts of both kinds, in one list. */
export const conflictsSchema = z
  .object({
    conflicts: z.array(conflictSchema),
    globalConflicts: z.array(globalConflictSchema).optional(),
  })
  .transform(({ conflicts, globalConflicts = [] }): SaveConflict[] => [
    ...conflicts,
    ...globalConflicts.map(({ id, ...conflict }) => ({ ...conflict, global: id })),
  ]);
export type SaveResult =
  | {
      kind: 'saved';
      commit: string;
      tooltips: Tooltip[];
      globals?: GlobalRecord[];
      savedAt?: number;
    }
  | { kind: 'conflicts'; conflicts: SaveConflict[]; serverAt?: number }
  /** Only the publisher can land these globals: send the same save through the staged route. */
  | { kind: 'stage' }
  | { kind: 'retry'; error: string };

// Sign-in, sessions, `/me`, and authorized requests live in a zod/mini module the public report
// page loads instead of this one, without the editor's save and settings schemas.
import { apiRequest, failure } from './apiAuth';
export {
  apiUrl,
  apiRequest,
  loginUrl,
  getMe,
  setSession,
  clearSession,
  subscribeSession,
  rememberSignIn,
  consumePendingSignIn,
  signInAgainMessage,
  UnauthorizedError,
  translationContract,
  type User,
  type Me,
} from './apiAuth';

/**
 * The server's clock when it answered (the Worker exposes `Date` to the editor's origins), so
 * saved-overlay retirement does not depend on the browser clock. Undefined when the header is
 * missing, unreadable, or out of range: callers then fall back to the browser clock.
 */
export function serverTime(response: Response): number | undefined {
  const time = Date.parse(response.headers.get('Date') ?? '');
  return Number.isFinite(time) && time > 0 ? time : undefined;
}

const refusalSchema = z.object({ error: z.string(), details: currentSaveRefusal });

/** The save was refused for one row; the others can be saved without it. */
export class SaveRefusal extends Error {
  constructor(
    readonly key: DraftKey,
    message: string,
  ) {
    super(message);
  }
}
/** Throws the refusal when the reply names the refused row. */
export async function throwRefusal(response: Response): Promise<void> {
  if (response.status !== 403 && response.status !== 422) return;
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  const refused = refusalSchema.safeParse(body);
  if (refused.success) {
    const { details, error } = refused.data;
    throw new SaveRefusal('hash' in details ? details.hash : details.global, error);
  }
}

/**
 * The body of a save: tooltips by hash, globals by stable ID. `noTranslationImpact` is sent only
 * when ticked, so every other save's request is unchanged.
 */
export function saveBody(
  changes: readonly Change[],
  message: string,
  noTranslationImpact: boolean,
) {
  const globals = changes.flatMap(({ global: id, base, next }) => (id ? [{ id, base, next }] : []));
  const tooltips = changes.filter((change) => !change.global);
  assertNoGlobalAggregates(tooltips.map(({ hash }) => hash));
  return {
    changes: tooltips,
    ...(globals.length ? { globals } : {}),
    message,
    ...(noTranslationImpact ? { noTranslationImpact } : {}),
  };
}

export async function save(
  changes: Change[],
  message: string,
  noTranslationImpact = false,
): Promise<SaveResult> {
  const body = JSON.stringify(saveBody(changes, message, noTranslationImpact));
  const response = await apiRequest('/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  return readSaveResult(response);
}

export async function readSaveResult(response: Response): Promise<SaveResult> {
  if (response.status === 409) {
    const data = z
      .union([
        conflictsSchema,
        z.object({
          error: z.string(),
          details: z.object({ stage: z.boolean().optional() }).optional(),
        }),
      ])
      .parse(await response.json());
    const serverAt = serverTime(response);
    if (Array.isArray(data))
      return {
        kind: 'conflicts',
        conflicts: data,
        ...(serverAt === undefined ? {} : { serverAt }),
      };
    return data.details?.stage ? { kind: 'stage' } : { kind: 'retry', error: data.error };
  }
  if (!response.ok) {
    await throwRefusal(response);
    return failure(response);
  }
  const data = z
    .object({
      commit: z.string(),
      tooltips: z.array(tooltipSchema),
      globals: z.array(globalRecordSchema).optional(),
      // Older Workers omit this field; malformed times use the same browser-clock fallback.
      savedAt: z.number().int().positive().max(8.64e15).optional().catch(undefined),
    })
    .parse(await response.json());
  // The explicit post-commit time is the more precise one; Date covers bodies without it.
  const savedAt = data.savedAt ?? serverTime(response);
  return { kind: 'saved', ...data, ...(savedAt === undefined ? {} : { savedAt }) };
}

/**
 * The account's settings as the site uses them. The server still sends and accepts `symbolReveal`, a
 * setting the site no longer has: older open tabs and stored copies hold it. It is dropped here.
 */
export const settingsSchema = syncedSettingsSchema.omit({ symbolReveal: true }).strip();
export type SyncedSettings = z.infer<typeof settingsSchema>;

const remoteSettingsSchema = z.object({
  settings: settingsSchema.nullable(),
  revision: z.string().nullable(),
});
export type RemoteSettings = z.infer<typeof remoteSettingsSchema>;
export type SettingsPutResult =
  | { kind: 'synced'; remote: RemoteSettings }
  | { kind: 'conflict'; remote: RemoteSettings }
  /** `error` is for people; `detail` keeps the technical cause (shown as a tooltip). */
  | { kind: 'failed'; error: string; detail: string };

/** Plain-language reason for a failed settings sync. */
export function syncFailureText(status: number | null): string {
  if (status === null) return 'the connection failed (you may be offline)';
  if (status === 401) return 'sign in again to sync';
  if (status === 403) return 'this account cannot sync settings';
  if (status === 409) return 'the server was busy';
  if (status === 400 || status === 413) return 'the server did not accept these settings';
  return 'the server is unavailable';
}

/** Synced settings for the signed-in user; `settings` is null before the first sync. */
export async function getSettings(): Promise<RemoteSettings> {
  const response = await apiRequest('/settings');
  if (!response.ok) return failure(response);
  return remoteSettingsSchema.parse(await response.json());
}

/** Never throws: sync failures keep the local copy and surface as `failed`. */
export async function putSettings(
  settings: SyncedSettings,
  revision: string | null,
  keepalive = false,
): Promise<SettingsPutResult> {
  try {
    const response = await apiRequest('/settings', {
      method: 'PUT',
      keepalive,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings, revision }),
    });
    const value: unknown = await response.json().catch(() => null);
    const remote = remoteSettingsSchema.safeParse(value);
    if (response.ok && remote.success) return { kind: 'synced', remote: remote.data };
    if (response.status === 409 && remote.success) return { kind: 'conflict', remote: remote.data };
    const error = z.object({ error: z.string() }).safeParse(value);
    return {
      kind: 'failed',
      error: syncFailureText(response.status),
      detail: `HTTP ${response.status}${error.success ? `: ${error.data.error}` : ''}`,
    };
  } catch (error) {
    return {
      kind: 'failed',
      error: syncFailureText(null),
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
