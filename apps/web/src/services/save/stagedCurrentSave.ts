import { z } from 'zod';
import {
  currentSaveOutcome,
  currentSavePackedPartBytes,
  currentSavePartBytes,
  currentSaveStagePaths,
  globalRecordSchema,
  tooltipSchema,
  type GlobalRecord,
  type Tooltip,
} from '@clarity/core';
import {
  conflictsSchema,
  saveBody,
  SaveRefusal,
  type Change,
  type SaveConflict,
  type SaveResult,
} from '../api';
import { apiRequest, failure } from '../apiAuth';
import { changeKey } from '../draftKeys';
import { assertCopiesLoaded } from '../pendingCopy';
import { useLateSaves } from './lateSaves';
import { postSave } from './notedSave';

const rawSource = 'https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database';
const route = '/save/stage';
const outcomeOf = (requestId: string) => `${route}?requestId=${encodeURIComponent(requestId)}`;

export async function readCurrentSaveOutcome(requestId: string) {
  const response = await apiRequest(outcomeOf(requestId));
  if (!response.ok) return failure(response);
  return currentSaveOutcome.parse(await response.json());
}

async function readSaved(path: string) {
  const response = await fetch(`${rawSource}/${path}`, { credentials: 'omit' });
  if (!response.ok) throw new Error(`Saved data is still loading (HTTP ${response.status})`);
  return response.json();
}

async function readEach<K, T>(keys: readonly K[], read: (key: K) => Promise<T>) {
  const values: T[] = [];
  for (let start = 0; start < keys.length; start += 16)
    values.push(...(await Promise.all(keys.slice(start, start + 16).map(read))));
  return values;
}

/** The rows of a staged save as its commit stored them. */
export async function readStagedSaved(
  commit: string,
  hashes: readonly number[],
  ids: readonly string[],
): Promise<{ tooltips: Tooltip[]; globals?: GlobalRecord[] }> {
  const tooltips = await readEach(hashes, async (hash) => {
    const tooltip = tooltipSchema.parse(await readSaved(`${commit}/tooltips/${hash}.json`));
    if (tooltip.hash !== hash) throw new Error('Saved tooltip identity changed');
    return tooltip;
  });
  if (!ids.length) return { tooltips };
  const globals = await readEach(ids, async (id) => {
    const entry = globalRecordSchema.parse(await readSaved(`${commit}/globals/entries/${id}.json`));
    if (entry.id !== id) throw new Error('Saved global identity changed');
    return entry;
  });
  return { tooltips, globals };
}

/** The conflicts the publisher recorded for a staged save. */
export async function readStagedConflicts(
  head: string,
  requestId: string,
): Promise<SaveConflict[]> {
  return conflictsSchema.parse(
    await readSaved(`${head}/${currentSaveStagePaths.conflicts(requestId)}`),
  );
}

/** The account started many staged saves this hour: the next one may start at `retryAt`. */
export class SaveWait extends Error {
  constructor(readonly retryAt: number) {
    super('Many large saves in the last hour.');
  }
}

const errorSchema = z.object({
  error: z.string(),
  details: z.object({ retryAt: z.number().optional() }).optional(),
});

const post = (value: unknown) =>
  apiRequest(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  });

async function accepted(response: Response) {
  if (!response.ok) {
    if (response.status === 401) return failure(response);
    const error = errorSchema.safeParse(
      await response
        .clone()
        .json()
        .catch(() => null),
    );
    if (error.data?.details?.retryAt) throw new SaveWait(error.data.details.retryAt);
    if (error.success) throw new Error(error.data.error);
    return failure(response);
  }
  return response.json();
}

/** False once the server refused a packed upload: it, or the installed publisher, is older. */
let packs = typeof CompressionStream !== 'undefined';

const gzip = (json: string) =>
  new Response(new Response(json).body!.pipeThrough(new CompressionStream('gzip'))).arrayBuffer();

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 2000));

/**
 * Sends the request that queues a save, up to three times. Cloudflare can stop the Worker in the
 * middle of it (error 1102), before or after the save was queued. The answer then breaks off, or is
 * a page of Cloudflare, which a browser may report as no answer at all. The same request with the
 * same id goes out again only when nothing `isQueued`, and the Worker queues an id once. Gives back
 * the answer, or undefined when an earlier try queued the save after all.
 */
async function sendUntilAnswered(
  send: () => Promise<Response>,
  isQueued: () => Promise<boolean>,
): Promise<Response | undefined> {
  for (let left = 2; ; left--) {
    const response = await send().catch((error: unknown) => {
      if (!left || !(error instanceof TypeError)) throw error;
    });
    if (response) {
      const own = response.headers.get('Content-Type')?.startsWith('application/json');
      if (own || response.status < 500 || !left)
        return left < 2 && response.status === 409 && (await isQueued()) ? undefined : response;
    }
    await pause();
    if (await isQueued()) return undefined;
  }
}

/**
 * Uploads a large save, queues it, and waits until the publisher has landed it. `queueing(true)`
 * comes before the request that queues it, and `queueing(false)` when that one surely did not.
 */
export async function stageCurrentSave(
  requestId: string,
  changes: Change[],
  message: string,
  noTranslationImpact: boolean,
  proceed: () => boolean,
  progress: (uploaded: number | null) => void,
  queueing: (queueing: boolean) => void,
  onSafe: (safe: boolean) => void,
): Promise<SaveResult> {
  const body = saveBody(changes, message, noTranslationImpact);
  const globals = body.globals?.length ? { globals: true as const } : {};
  const hashes = body.changes.map(({ hash }) => hash);
  const ids = body.globals?.map(({ id }) => id) ?? [];
  const checkSession = () => {
    if (!proceed()) throw new Error('Your login or drafts changed. The remaining drafts are kept.');
  };
  const json = JSON.stringify(body);
  // Sent in encoded parts, which apiRequest cannot check.
  assertCopiesLoaded(json);
  const packed = packs;
  const bytes = packed ? new Uint8Array(await gzip(json)) : new TextEncoder().encode(json);
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  const size = packed ? currentSavePackedPartBytes : currentSavePartBytes;
  const parts = Math.ceil(bytes.length / size);
  const upload = (part: number) => ({
    requestId,
    part,
    content: btoa(
      Array.from(bytes.subarray(part * size, (part + 1) * size), (byte) =>
        String.fromCharCode(byte),
      ).join(''),
    ),
    ...globals,
    ...(packed && { packed }),
  });
  /**
   * An older Worker or publisher refuses the first packed part, and nothing is stored. The caller
   * then stages the save again, and it goes in plain parts.
   */
  const older = ({ status }: Response, part: number) => {
    if (!packed || part || ![400, 413, 422].includes(status)) return false;
    packs = false;
    return true;
  };
  // The last part of a packed upload queues the save.
  for (let part = 0; part < parts - Number(packed); part++) {
    checkSession();
    const response = await post(upload(part));
    if (older(response, part)) return { kind: 'stage' };
    const answer = z.object({ accepted: z.number() }).parse(await accepted(response));
    if (answer.accepted !== part)
      throw new Error('The save parts arrived out of order. Retry from your drafts.');
    progress(Math.floor((changes.length * (part + 1)) / parts));
  }
  // The last request: every part is there, and the publisher lands the save without this page.
  const queue = JSON.stringify(
    packed ? { ...upload(parts - 1), digest } : { requestId, parts, digest, ...globals },
  );
  const response = await sendUntilAnswered(
    async () => {
      checkSession();
      queueing(true);
      return postSave(route, queue, changes.map(changeKey), onSafe, requestId);
    },
    async () => {
      checkSession();
      const known = await apiRequest(outcomeOf(requestId));
      return known.ok || (known.status !== 404 && failure(known));
    },
  );
  if (response) {
    if (response.status === 401 || response.status === 429) queueing(false);
    if (older(response, parts - 1)) return { kind: 'stage' };
    z.object({ queued: z.literal(true) }).parse(await accepted(response));
  }
  progress(null);
  return landing(requestId, hashes, ids, checkSession);
}

/**
 * What became of a save this page queued but heard no answer for: undefined when it never
 * arrived, or was refused without naming a row, so sending it again is right.
 */
export async function earlierSave(
  requestId: string,
  changes: Change[],
  proceed: () => boolean,
): Promise<SaveResult | undefined> {
  const response = await apiRequest(outcomeOf(requestId));
  if (response.status === 404) return undefined;
  if (!response.ok) return failure(response);
  const result = await landing(
    requestId,
    changes.flatMap(({ global, hash }) => (global ? [] : [hash])),
    changes.flatMap(({ global }) => (global ? [global] : [])),
    () => {
      if (!proceed())
        throw new Error('Your login or drafts changed. The remaining drafts are kept.');
    },
  );
  return result.kind === 'retry' ? undefined : result;
}

async function landing(
  requestId: string,
  hashes: readonly number[],
  ids: readonly string[],
  checkSession: () => void,
): Promise<SaveResult> {
  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    checkSession();
    const result = await readCurrentSaveOutcome(requestId);
    checkSession();
    if (result.status === 'saved')
      return {
        kind: 'saved',
        ...result,
        ...(await readStagedSaved(result.commit, hashes, ids)),
      };
    // The open page tells the person: the next visit does not repeat it.
    if (result.status === 'failed' || result.status === 'conflicts')
      useLateSaves.getState().seen([requestId]);
    if (result.status === 'failed') {
      const { details, error } = result;
      if (details) throw new SaveRefusal('hash' in details ? details.hash : details.global, error);
      return { kind: 'retry', error };
    }
    if (result.status === 'conflicts')
      return { kind: 'conflicts', conflicts: await readStagedConflicts(result.head, requestId) };
    await pause();
  }
  throw new Error(
    'These edits are still landing. Your drafts will clear when the save is confirmed.',
  );
}
