import { z } from 'zod';
import {
  currentSaveStagePaths as savePaths,
  currentSaveStageRecord,
  globalsInPlaceFenceSchema,
  globalsInPlacePath,
  publishOpIdSchema,
} from '@clarity/core';
import { GitHub, RefRace, type TreeNode } from './github.js';
import type { Env } from './types.js';

/**
 * Server-side retry of publish requests and queued large saves whose job did not start or died
 * (owner decision 2026-12-17). An open browser keeps its own kicks; this covers closed tabs.
 */
export const autoRetry = {
  /** A request is retried once it has waited this long... */
  waitMs: 5 * 60_000,
  /** ...at most once per this gap... */
  gapMs: 10 * 60_000,
  /** ...this many times; then publishes report `stalled` and saves are marked failed. */
  attempts: 3,
  /** Newest waiting requests read per tick: 4 paths each, plus the fence (snapshot limit 41). */
  maxCandidates: 10,
  /** A run queued this long never started: it does not hold a retry back. */
  stuckQueueMs: 10 * 60_000,
};

/** The folders the minute tick lists in its single read. */
export const retryListings = [
  { path: 'publish/requests', depth: 1 },
  { path: 'current-saves', depth: 2 },
  { path: 'publish/kicks', depth: 1 },
];

/**
 * Attempt `n` (1..3) of request `id`. The pinned publisher already accepts this kick name
 * (`publish/kicks/<opId>-<digits>.json`); a browser kick ends in a long random nonce instead.
 */
export const retryKickPath = (id: string, attempt: number) => `publish/kicks/${id}-${attempt}.json`;

export const stalledSaveError =
  // The reopen notice adds "Your last large save did not land." and "The drafts were kept".
  'The save job did not start after 3 automatic tries.';

const kickSchema = z.object({ at: z.string().datetime() }).passthrough();
const runsSchema = z.object({
  workflow_runs: z.array(z.object({ status: z.string().nullable(), created_at: z.string() })),
});
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** Creation time a ULID request id carries. */
const idTime = (id: string) =>
  [...id.slice(0, 10)].reduce((n, c) => n * 32 + alphabet.indexOf(c), 0);

/** When the last automatic kick of a request was written (undefined: none or unreadable). */
export const kickTime = (value: unknown) => {
  const at = kickSchema.safeParse(value).data?.at;
  return at === undefined ? undefined : Date.parse(at);
};

/** What one tick did: requests read, kicks written, saves closed as failed. */
export interface RetryResult {
  waiting: number;
  kicked: number;
  failed: number;
  /** Another writer moved the data branch first: nothing was written. */
  raced?: true;
}

interface Candidate {
  kind: 'publish' | 'save';
  id: string;
  since: number;
}

function candidates(
  requests: TreeNode[] | null | undefined,
  saves: TreeNode[] | null | undefined,
  kicks: TreeNode[] | null | undefined,
  batches: ReadonlySet<string>,
  now: number,
): Candidate[] {
  const found: Candidate[] = [];
  const kicked = new Set(kicks?.map(({ name }) => `publish/kicks/${name}`));
  for (const { name } of requests ?? []) {
    const id = name.endsWith('.json') ? name.slice(0, -5) : '';
    // Scheduled batch requests wait for their time; the batch kick above covers them. A publish
    // past its last try stays listed until a run drains it, and must not take another's place.
    if (
      publishOpIdSchema.safeParse(id).success &&
      !batches.has(id) &&
      !kicked.has(retryKickPath(id, autoRetry.attempts))
    )
      found.push({ kind: 'publish', id, since: idTime(id) });
  }
  for (const { name, entries } of saves ?? []) {
    // Uploaded parts are still there: the save is uploading or queued (a finished one has none).
    if (
      publishOpIdSchema.safeParse(name).success &&
      entries?.some((entry) => entry.name === 'request.json') &&
      entries.some((entry) => /^\d+\.json$/.test(entry.name))
    )
      found.push({ kind: 'save', id: name, since: idTime(name) });
  }
  return found
    .filter(({ since }) => now - since >= autoRetry.waitMs)
    .sort((a, b) => b.since - a.since || a.id.localeCompare(b.id))
    .slice(0, autoRetry.maxCandidates);
}

/**
 * Whether a pipeline run is starting or running, so a retry would only queue behind it. A run
 * queued past `stuckQueueMs` never started and does not count. Unreadable: treated as running.
 */
async function runActive(env: Env, now: number): Promise<boolean> {
  let runs: z.infer<typeof runsSchema> | undefined;
  let reason: unknown;
  try {
    const response = await new GitHub(env, { actions: 'read' }).request(
      `/actions/workflows/pipeline.yml/runs?branch=${encodeURIComponent(env.DATA_BRANCH)}&per_page=10&exclude_pull_requests=true`,
    );
    reason = response.status;
    if (response.ok) runs = runsSchema.safeParse(await response.json()).data;
  } catch (error) {
    reason = error instanceof Error ? error.message : error;
  }
  if (!runs) {
    console.warn('Auto-retry skipped: pipeline runs unreadable', { reason });
    return true;
  }
  return runs.workflow_runs.some(({ status, created_at }) => {
    if (status === 'in_progress') return true;
    const age = now - Date.parse(created_at);
    // An unreadable creation time counts as just queued.
    return status !== 'completed' && !(age >= autoRetry.stuckQueueMs);
  });
}

/**
 * The per-minute retry (part of scheduleTick, sharing its read). With no request waiting
 * `waitMs` it costs nothing beyond the listings. Otherwise one more read gets each request's
 * automatic kicks (and a save's record); if any is due and no run is active, ONE bot commit
 * writes every due kick and every failed save record. The commit's parent is the head that read
 * saw (ref CAS, never forced): of two overlapping ticks, or a tick and a publisher run that lands
 * the same save, exactly one wins; the loser changes nothing and the next tick reads again.
 */
export async function retryWaiting(
  github: GitHub,
  listings: (TreeNode[] | null)[],
  batches: ReadonlySet<string>,
  now: number,
): Promise<RetryResult | undefined> {
  const waiting = candidates(listings[0], listings[1], listings[2], batches, now);
  if (!waiting.length) return undefined;
  const paths = waiting.flatMap(({ kind, id }) => [
    kind === 'save' ? savePaths.record(id) : `publish/requests/${id}.json`,
    ...[1, 2, 3].map((attempt) => retryKickPath(id, attempt)),
  ]);
  const requests = waiting.flatMap(({ kind, id }) =>
    kind === 'publish' ? [`publish/requests/${id}.json`] : [],
  );
  // The publisher holds queued saves unless the shared-text fence is active for this LIVE branch
  // (scripts/publisher/globalsInPlace.ts): a held save is neither kicked nor closed.
  const read = await github.publishSnapshot([...paths, globalsInPlacePath], requests);
  const fence = globalsInPlaceFenceSchema.safeParse(read.files.at(-1)?.value).data;
  const holdsSaves = fence?.state !== 'active' || fence.destination !== github.env.LIVE_BRANCH;
  const at = new Date(now).toISOString();
  const files: Record<string, unknown> = {};
  const deletions: string[] = [];
  let kicked = 0;
  let failed = 0;
  waiting.forEach(({ kind, id }, i) => {
    const [request, ...kicks] = read.files.slice(i * 4, i * 4 + 4);
    if (!request) return; // finished meanwhile
    let since = idTime(id);
    const record = kind === 'save' ? currentSaveStageRecord.safeParse(request.value).data : null;
    if (record) {
      if (record.status !== 'queued' || holdsSaves) return;
      since = Date.parse(record.updatedAt);
    } else if (kind === 'save') return;
    if (now - since < autoRetry.waitMs) return;
    // The highest kick written counts (a gap never resets the count).
    const attempts = kicks[2] ? 3 : kicks[1] ? 2 : kicks[0] ? 1 : 0;
    const last = attempts ? kickTime(kicks[attempts - 1]?.value) : undefined;
    // An unreadable last kick counts as just written: never a burst of retries.
    if (attempts && (last === undefined || now - last < autoRetry.gapMs)) return;
    if (attempts < autoRetry.attempts) {
      files[retryKickPath(id, attempts + 1)] = { id, attempt: attempts + 1, at };
      kicked++;
    } else if (record) {
      // The failed record a save the publisher refuses gets; the drafts stay in the browser.
      files[savePaths.record(id)] = {
        requester: record.requester,
        updatedAt: at,
        status: 'failed',
        error: stalledSaveError,
      };
      // Parts only (an ignored path): deleting the kick would start a pointless run; the
      // publisher drops it with the record once the record expires.
      for (let part = 0; part < record.parts; part++) deletions.push(savePaths.part(id, part));
      failed++;
    }
  });
  if (!kicked && !failed) return { waiting: waiting.length, kicked, failed };
  if (await runActive(github.env, now)) return { waiting: waiting.length, kicked: 0, failed: 0 };
  try {
    await github.commitAsBot(
      github.env.DATA_BRANCH,
      read.head,
      files,
      `Retry waiting publishes and saves (${kicked} kicked, ${failed} closed as failed)`,
      at,
      { baseTree: read.tree, deletions },
    );
  } catch (error) {
    if (error instanceof RefRace)
      return { waiting: waiting.length, kicked: 0, failed: 0, raced: true as const };
    throw error;
  }
  return { waiting: waiting.length, kicked, failed };
}
