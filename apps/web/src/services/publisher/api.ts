import { z } from 'zod';
import type { PublishOp } from './opStore';
import {
  globalIdSchema,
  globalsInPlacePublishContract,
  hashSchema,
  publishImpactSchema,
  publishContentDigest,
  publishSelectionPartSize,
  wholeSelectionMaxRows,
  type PublishImpactApproval,
  translationLanguageSchema,
  translationPublishContract,
  translationPublishReasons,
  type TranslationPublishBody,
  type TranslationPublishReason,
} from '@clarity/core';
import { apiRequest } from '../api';
import { lateSaveSchema, type LateSave } from '../save/lateSaves';
import { translationKey } from '../translationPublish';

/** What the Worker reports for one operation (GET /publish/status, fixed shape). */
export type RemoteStatus = 'pending' | 'done' | 'unchanged' | 'stale' | 'rejected' | 'failed';
export interface PublishAnswer {
  status: RemoteStatus;
  refusal?: string;
  regroupable?: false;
  /** A finished request with globals, when its receipt says which went live and why others did not. */
  globals?: { live: string[]; refused: { id: string; error: string }[] };
  /** A translator's refused request: the rows that refused it, with the shared reason text. */
  rows?: RefusedRow[];
  /** A whole request: the rows the publisher held back, with why (the rest went live). */
  held?: { hash: number; reason: string }[];
  /** Still pending after the Worker's last automatic retry: the publish job is not starting. */
  stalled?: true;
}
export interface RefusedRow {
  key: string;
  error: string;
}
export const terminalStatuses = ['done', 'unchanged', 'stale', 'rejected', 'failed'] as const;

/** One operation's request: immutable, so a re-send is byte-identical. */
export interface PublishBody {
  opId: string;
  hashes: number[];
  expected: Record<string, string>;
  globals?: { id: string; expected: string }[];
  selection?: 'whole';
  impact?: 'inspect' | PublishImpactApproval;
}
export const publishBody = ({
  opId,
  hashes,
  expected,
  globals,
  ...op
}: PublishBody & { whole?: true }): PublishBody => ({
  opId,
  hashes,
  expected,
  ...(globals ? { globals: globals.map(({ id, expected }) => ({ id, expected })) } : {}),
  ...(op.whole || op.selection === 'whole' ? { selection: 'whole' as const } : {}),
  ...(op.impact ? { impact: op.impact } : {}),
});

/** A translator's request: the rows of their languages, with exactly the signed facts. */
export const translationBody = ({
  opId,
  translations,
}: {
  opId: string;
  translations: NonNullable<PublishOp['translations']>;
}): TranslationPublishBody => ({
  opId,
  scope: 'translations',
  rows: translations.map(({ row }) => row),
});

/** A non-2xx answer. `status` 0 = the request never got an answer (offline, timeout, CORS). */
export class PublishHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The message is the Worker's own JSON `error`, not an edge page or a client-side reason. */
    readonly fromWorker = false,
    readonly code?: string,
    /** The rows of a translator's request that the Worker refused before accepting it. */
    readonly rows?: RefusedRow[],
  ) {
    super(message);
  }
}

const terminal = z.enum(terminalStatuses);
const acceptedSchema = z.object({ opId: z.string(), status: z.literal('pending') });
const completeSchema = z.object({ opId: z.string(), result: z.unknown() });
const statusSchema = z.object({
  operations: z.array(
    z.object({ opId: z.string(), status: z.string(), stalled: z.literal(true).optional() }),
  ),
});

const requestTimeoutMs = 30_000;

const reasons = Object.keys(translationPublishReasons) as [
  TranslationPublishReason,
  ...TranslationPublishReason[],
];
const refusedRow = z
  .union([
    z.object({ kind: z.literal('tooltip'), hash: hashSchema, lang: translationLanguageSchema }),
    z.object({ kind: z.literal('global'), id: globalIdSchema, lang: translationLanguageSchema }),
  ])
  .and(z.object({ reason: z.enum(reasons) }));
/** The refused rows an answer names; undefined when it names none. */
function refusedRows(value: unknown): RefusedRow[] | undefined {
  const { data } = z.object({ rows: z.array(z.unknown()) }).safeParse(value);
  const rows = data?.rows.flatMap((row) => {
    const parsed = refusedRow.safeParse(row).data;
    return parsed
      ? [{ key: translationKey(parsed), error: translationPublishReasons[parsed.reason] }]
      : [];
  });
  return rows?.length ? rows : undefined;
}

async function send(path: string, init?: RequestInit): Promise<{ status: number; value: unknown }> {
  let response: Response;
  try {
    // A hung request must end (status 0 = unresolved, so the same opId is retried with backoff).
    const timeout = AbortSignal.timeout(requestTimeoutMs);
    response = await apiRequest(path, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    });
  } catch (reason) {
    throw new PublishHttpError(0, reason instanceof Error ? reason.message : 'Network error');
  }
  const text = await response.text().catch(() => '');
  let value: unknown = null;
  try {
    value = text ? JSON.parse(text) : null;
  } catch {
    value = null;
  }
  if (!response.ok) {
    const error = z.object({ error: z.string(), details: z.unknown().optional() }).safeParse(value);
    const details = z.object({ code: z.string() }).safeParse(error.data?.details);
    throw new PublishHttpError(
      response.status,
      error.success ? error.data.error : text.slice(0, 200),
      error.success,
      details.data?.code,
      refusedRows(error.data?.details),
    );
  }
  return { status: response.status, value };
}

/** Undefined when the receipt names no outcome: nothing is then known about its globals. */
function globalResult(
  result: unknown,
  selected: NonNullable<PublishBody['globals']>,
): PublishAnswer['globals'] {
  const parsed = z
    .object({
      globals: z.array(z.string()).optional(),
      globalRefusals: z.array(z.object({ id: z.string(), error: z.string() })).optional(),
    })
    .safeParse(result).data;
  const ids = new Set(selected.map(({ id }) => id));
  const outcomes = [
    ...(parsed?.globals ?? []),
    ...(parsed?.globalRefusals ?? []).map(({ id }) => id),
  ];
  return parsed &&
    (parsed.globals || parsed.globalRefusals) &&
    new Set(outcomes).size === outcomes.length &&
    outcomes.every((id) => ids.has(id))
    ? { live: parsed.globals ?? [], refused: parsed.globalRefusals ?? [] }
    : undefined;
}

/**
 * Submits (or re-submits, byte-identical) one operation. 202 = queued; 200 = already finished, with the
 * terminal status recovered from the Worker's log. Anything else is a PublishHttpError.
 */
export async function postPublish(
  body: PublishBody,
  switched = false,
  signal?: AbortSignal,
  onProgress?: (completed: number, total: number) => void,
): Promise<PublishAnswer> {
  const currentContract = switched || !!body.globals;
  const staged = body.impact && usesStagedPublish(body) ? body.impact : undefined;
  const verifyId = currentContract || !!staged;
  const path = currentContract ? `/publish?contract=${globalsInPlacePublishContract}` : '/publish';
  const transport = async (url: string, value: unknown) =>
    send(url, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    });
  const { status, value } = staged
    ? await stagePublishParts(
        body,
        staged,
        currentContract ? `${path}&upload=selection` : '/publish?upload=selection',
        transport,
        onProgress,
      )
    : await transport(path, publishBody(body));
  if (status === 202) {
    const accepted = acceptedSchema.safeParse(value);
    if (!accepted.success || (verifyId && accepted.data.opId !== body.opId))
      throw new PublishHttpError(502, 'Unexpected publish response');
    return { status: 'pending' };
  }
  const complete = completeSchema.safeParse(value);
  if (!complete.success || (verifyId && complete.data.opId !== body.opId))
    throw new PublishHttpError(502, 'Unexpected publish response');
  const result = z
    .object({ status: terminal, code: z.unknown().optional(), error: z.unknown().optional() })
    .safeParse(complete.data.result);
  // A completed log whose status we do not understand is still a finished operation.
  const resolved = result.success ? result.data.status : 'failed';
  if (body.selection === 'whole') {
    const held = heldRows(complete.data.result);
    // A held list that cannot be read must never read as "everything went live".
    if (held === undefined)
      return {
        status: 'failed',
        refusal: 'The publish finished, but which tooltips it held could not be read.',
      };
    const error = typeof result.data?.error === 'string' ? result.data.error : undefined;
    return {
      status: resolved,
      ...(held.length ? { held } : {}),
      ...(!held.length && resolved === 'rejected' && error
        ? { refusal: error.replace(/^ConsumerOutputRejected: /, ''), regroupable: false as const }
        : {}),
      ...(body.globals && (resolved === 'done' || resolved === 'unchanged')
        ? { globals: globalResult(complete.data.result, body.globals) }
        : {}),
    };
  }
  const error = result.data?.error;
  if (
    resolved === 'rejected' &&
    result.data?.code === 'selected-rows-changed' &&
    typeof error === 'string'
  )
    return { status: resolved, refusal: error, regroupable: false };
  // The Publisher records this terminal refusal before making any live change.
  const prefix = 'ConsumerOutputRejected: ';
  return resolved === 'rejected' && typeof error === 'string' && error.startsWith(prefix)
    ? { status: resolved, refusal: error.slice(prefix.length) }
    : {
        status: resolved,
        ...(body.globals && (resolved === 'done' || resolved === 'unchanged')
          ? { globals: globalResult(complete.data.result, body.globals) }
          : {}),
      };
}

export const usesStagedPublish = (body: PublishBody) =>
  body.hashes.length + (body.globals?.length ?? 0) > wholeSelectionMaxRows;

async function stagePublishParts(
  body: PublishBody,
  impact: NonNullable<PublishBody['impact']>,
  path: string,
  transport: (path: string, value: unknown) => ReturnType<typeof send>,
  onProgress?: (completed: number, total: number) => void,
) {
  const { opId, hashes, expected, globals = [] } = body;
  const rows = [
    ...hashes.map((hash) => ({ hash, expected: expected[hash] })),
    ...globals.map(({ id, expected }) => ({ id, expected })),
  ];
  const digests: string[] = [];
  onProgress?.(0, rows.length);
  for (let offset = 0; offset < rows.length; offset += publishSelectionPartSize) {
    const part = digests.length;
    const chunk = rows.slice(offset, offset + publishSelectionPartSize);
    const response = await transport(path, { opId, part, rows: chunk });
    const accepted = z
      .object({ opId: z.literal(opId), part: z.literal(part) })
      .safeParse(response.value);
    if (response.status !== 202 || !accepted.success)
      throw new PublishHttpError(502, 'Unexpected publish upload response');
    digests.push(await publishContentDigest(chunk));
    onProgress?.(offset + chunk.length, rows.length);
  }
  const staged = {
    parts: digests.length,
    root: await publishContentDigest(digests),
    tooltips: hashes.length,
    globals: globals.length,
  };
  return transport(path, { opId, staged, impact });
}

/** `postPublish` for a translator's request. */
export async function postTranslations(body: TranslationPublishBody): Promise<PublishAnswer> {
  const { status, value } = await send(`/publish?contract=${translationPublishContract}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const answer = (status === 202 ? acceptedSchema : completeSchema).safeParse(value);
  if (!answer.success || answer.data.opId !== body.opId)
    throw new PublishHttpError(502, 'Unexpected publish response');
  if (!('result' in answer.data)) return { status: 'pending' };
  const { result } = answer.data;
  const resolved = z.object({ status: terminal }).safeParse(result).data?.status ?? 'failed';
  return {
    status: resolved,
    ...(resolved === 'done' || resolved === 'unchanged' ? {} : { rows: refusedRows(result) }),
  };
}

/** What a finished whole request left out, by its status (editors and maintainers only). */
export async function getPublishOutcome(
  opId: string,
): Promise<{ held: { hash: number; reason: string }[]; globals: { id: string; error: string }[] }> {
  const { value } = await send(`/publish/status?opId=${encodeURIComponent(opId)}`);
  const entry = z
    .object({ operations: z.array(z.unknown()) })
    .safeParse(value)
    .data?.operations.map(
      (operation) =>
        z
          .object({
            opId: z.string(),
            held: z.array(z.object({ hash: hashSchema, reason: z.string().max(1000) })).optional(),
            globalRefusals: z
              .array(z.object({ id: z.string(), error: z.string().max(2000) }))
              .optional(),
          })
          .safeParse(operation).data,
    )
    .find((operation) => operation?.opId === opId);
  if (!entry) throw new PublishHttpError(502, 'Unexpected status response');
  return {
    held: entry.held?.map(({ hash, reason }) => ({ hash, reason })) ?? [],
    globals: entry.globalRefusals?.map(({ id, error }) => ({ id, error })) ?? [],
  };
}

/**
 * `unknown` = the Worker has neither a request nor a log for this opId (a lost 202, or a typo);
 * `stalled` = still pending after the Worker's automatic retries.
 */
export async function getPublishStatus(
  opId: string,
): Promise<RemoteStatus | 'unknown' | 'stalled'> {
  const { value } = await send(`/publish/status?opId=${encodeURIComponent(opId)}`);
  const parsed = statusSchema.safeParse(value);
  const entry = parsed.success ? parsed.data.operations.find((o) => o.opId === opId) : undefined;
  if (!entry) throw new PublishHttpError(502, 'Unexpected status response');
  if (entry.status === 'pending' && entry.stalled) return 'stalled';
  if (entry.status === 'pending' || entry.status === 'unknown') return entry.status;
  const known = terminal.safeParse(entry.status);
  return known.success ? known.data : 'failed';
}

export async function getPublishImpact(
  opId: string,
  signal: AbortSignal,
  page = 0,
  onProgress?: (completed: number, total: number, compared?: number) => void,
) {
  const { value } = await send(
    `/publish/status?opId=${encodeURIComponent(opId)}${page ? `&impactPage=${page}` : ''}`,
    { signal },
  );
  const response = z
    .object({
      operations: z.array(
        z.object({
          opId: z.string(),
          status: z.string(),
          impact: publishImpactSchema.optional(),
          progress: z
            .object({
              pages: z.number().int(),
              total: z.number().int(),
              compared: z.number().int().optional(),
            })
            .optional(),
        }),
      ),
    })
    .parse(value);
  const result = response.operations.find((operation) => operation.opId === opId);
  if (result?.status === 'pending') {
    if (result.progress)
      onProgress?.(result.progress.pages, result.progress.total, result.progress.compared);
    return null;
  }
  if (result?.status === 'unknown') return 'unknown' as const;
  if (result?.status === 'done' && result.impact?.approval.opId === opId) return result.impact;
  throw new Error('The publisher could not produce a complete output preview.');
}

/** `getPublishStatus` for a translator's own operation, with the reason of each refused row. */
export async function getTranslationStatus(
  opId: string,
): Promise<PublishAnswer | { status: 'unknown' }> {
  const { value } = await send(
    `/publish/status?opId=${encodeURIComponent(opId)}&contract=${translationPublishContract}`,
  );
  const operations = z.object({ operations: z.array(z.unknown()) }).safeParse(value).data;
  const entry = operations?.operations
    .map((operation) => statusSchema.shape.operations.element.safeParse(operation).data)
    .findIndex((operation) => operation?.opId === opId);
  if (entry === undefined || entry < 0)
    throw new PublishHttpError(502, 'Unexpected status response');
  const operation = operations!.operations[entry];
  const { status, stalled } = statusSchema.shape.operations.element.parse(operation);
  if (status === 'pending') return { status, ...(stalled ? { stalled } : {}) };
  if (status === 'unknown') return { status };
  const known = terminal.safeParse(status).data ?? 'failed';
  return {
    status: known,
    ...(known === 'done' || known === 'unchanged' ? {} : { rows: refusedRows(operation) }),
  };
}

/** The rows a whole request's result held back; undefined when a held list is there but unreadable. */
function heldRows(result: unknown): { hash: number; reason: string }[] | undefined {
  if ((result as { held?: unknown } | null)?.held === undefined) return [];
  const parsed = z
    .object({
      held: z.array(z.object({ hash: hashSchema, reason: z.string().max(1000) })),
    })
    .safeParse(result).data;
  return parsed?.held.map(({ hash, reason }) => ({ hash, reason }));
}

/** This account's whole publishes on any device, and which of them it acknowledged. */
export interface AccountPublishes {
  entries: {
    opId: string;
    createdAt: string;
    rows: number;
    globals: number;
    status: 'pending' | 'done' | 'unchanged' | 'stale' | 'rejected';
    held: number;
  }[];
  /** null: the acknowledgments could not be read (every notice then shows). */
  acknowledged: string[] | null;
  /** Its saves that did not land. An older Worker leaves it out. */
  saves?: LateSave[];
}
const accountSchema = z.object({
  entries: z
    .array(
      z.object({
        opId: z.string(),
        createdAt: z.string(),
        rows: z.number(),
        globals: z.number(),
        status: z.enum(['pending', 'done', 'unchanged', 'stale', 'rejected']),
        held: z.number(),
      }),
    )
    .max(50),
  acknowledged: z.array(z.string()).nullable(),
  saves: z.array(lateSaveSchema).optional().catch(undefined),
});
export async function getAccountPublishes(): Promise<AccountPublishes> {
  const { value } = await send('/publish/mine');
  const parsed = accountSchema.safeParse(value);
  if (!parsed.success) throw new PublishHttpError(502, 'Unexpected publish index response');
  return parsed.data;
}

/** This account has seen a publish's outcome, on every device. */
export async function acknowledgePublish(opId: string): Promise<void> {
  await send('/publish/ack', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ opId }),
  });
}

export async function kickPublish(opId: string, signal?: AbortSignal): Promise<void> {
  await send('/publish/kick', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ opId }),
  });
}
