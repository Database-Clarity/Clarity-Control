import { compendiumDataSchema, isTrackedCompendiumTab, type CompendiumData } from '@clarity/core';
import { z } from 'zod';
import { fetchJson } from './http';
import { apiRequest } from './api';
import { requestError } from './httpError';
import { bundleUrl } from './bundle';
import { whenCopiesReady } from '../stores/data';
import {
  bindSourceWorker,
  createWorkerBridge,
  retireSourceWorker,
  sourceWorkerFor,
} from '../features/compendium/workerBridge';

export const compendiumDataUrl =
  'https://raw.githubusercontent.com/Database-Clarity/Compendium-data/main/compendium.json';
export const compendiumDatasetScope = `${bundleUrl}|${compendiumDataUrl}`;
export const compendiumGuidanceScope =
  (import.meta.env.DEV && import.meta.env.VITE_COMPENDIUM_GUIDANCE_SCOPE) || compendiumDatasetScope;
let cached: { value: CompendiumData; at: number } | undefined;
let pending: { request: Promise<CompendiumData>; hurry(): void } | undefined;
let pendingBridge: ReturnType<typeof createWorkerBridge> | undefined;
export function pendingCompendiumWorker() {
  return pendingBridge && !pendingBridge.disposed ? pendingBridge : undefined;
}
let started = 0;
let applied = 0;
/** `hurry`: no pause for the pane or for typing holds the answer from then on. */
function fetchSource(): { answer: Promise<CompendiumData>; hurry(): void } {
  if (typeof Worker === 'undefined')
    return {
      answer: fetchJson(compendiumDataUrl, compendiumDataSchema, { cache: 'no-cache' }),
      hurry() {},
    };
  const bridge = createWorkerBridge(
    new Worker(new URL('../features/compendium/proposals.worker.ts', import.meta.url), {
      type: 'module',
    }),
  );
  pendingBridge = bridge;
  const load = { load: { url: compendiumDataUrl } };
  const answer = bridge.request<CompendiumData>(load, load).then(
    (value) => {
      if (pendingBridge === bridge) pendingBridge = undefined;
      bindSourceWorker(value, bridge);
      return value;
    },
    (error: unknown) => {
      if (pendingBridge === bridge) pendingBridge = undefined;
      bridge.dispose();
      throw error;
    },
  );
  return { answer, hurry: () => bridge.hurry(load) };
}
/** A request that starts now. The site goes on with the data it has until `adopt`. */
function fetchTracked() {
  const id = ++started;
  const at = Date.now();
  const { answer, hurry } = fetchSource();
  const source = answer.then(async (value) => {
    // Everything that compares the sheet with saved copies starts from this data.
    await whenCopiesReady();
    const tracked: CompendiumData = {
      ...value,
      tabs: value.tabs.filter((tab) => isTrackedCompendiumTab(tab.name)),
    };
    const bridge = sourceWorkerFor(value);
    if (bridge) bindSourceWorker(tracked, bridge);
    return tracked;
  });
  return { id, at, source, hurry };
}
function adopt(id: number, tracked: CompendiumData, at = Date.now()): CompendiumData {
  // A slower, older request must not overwrite newer data.
  if (id > applied) {
    if (cached) retireSourceWorker(cached.value);
    applied = id;
    cached = { value: tracked, at };
  } else retireSourceWorker(tracked);
  return tracked;
}
/** `forSave`: a save waits for it, so no pause may hold it. */
export function loadCompendium(force = false, { forSave = false } = {}): Promise<CompendiumData> {
  if (!force && cached && Date.now() - cached.at < 60_000) return Promise.resolve(cached.value);
  // Only a non-forced call may join a request in flight: a forced reload must be a fetch
  // that starts now, or it could return data from before the refresh it follows.
  if (!force && pending) {
    if (forSave) pending.hurry();
    return pending.request;
  }
  const { id, source, hurry } = fetchTracked();
  if (forSave) hurry();
  const request: Promise<CompendiumData> = source
    .then((tracked) => adopt(id, tracked))
    .finally(() => {
      if (pending?.request === request) pending = undefined;
    });
  pending = { request, hurry };
  return request;
}

/** Fetched while a save review is open, for its Save button only. */
let ahead: ReturnType<typeof fetchTracked> | undefined;
/** Starts it, and returns how to give it up when the review closes. */
export function fetchCompendiumAhead(): () => void {
  // The page's first load is still under way, or failed: Save asks for itself.
  if (!cached) return () => {};
  const mine = fetchTracked();
  ahead = mine;
  // Save asks again after a failure, and shows that one.
  mine.source.catch(() => {});
  return () => {
    if (ahead !== mine) return;
    ahead = undefined;
    void mine.source.then(retireSourceWorker, () => {});
  };
}
/** The newest Compendium for a save: the one fetched ahead, unless that was a minute ago or the
 * page has asked for a newer one since. */
export function loadCompendiumForSave(): Promise<CompendiumData> {
  const mine = ahead;
  if (!mine || mine.id < started || Date.now() - mine.at >= 60_000)
    return loadCompendium(true, { forSave: true });
  ahead = undefined;
  mine.hurry();
  return mine.source.then(
    (tracked) => adopt(mine.id, tracked, mine.at),
    () => loadCompendium(true, { forSave: true }),
  );
}

const refreshRequestSchema = z.object({
  requestedAt: z.string().datetime({ offset: true }),
  runId: z.number().nullable(),
});
const refreshStatusSchema = z.object({
  run: z
    .object({
      id: z.number(),
      status: z.string(),
      conclusion: z.string().nullable(),
      created_at: z.string().datetime({ offset: true }),
      html_url: z.string().url(),
    })
    .nullable(),
  successfulCheckAt: z.string().datetime({ offset: true }).nullable().optional(),
  /** The last finished import, when it failed. */
  failure: z
    .object({
      /** The importer's own safety check refused the sheet. */
      refused: z.boolean(),
      reason: z.string(),
      /** The tabs a refused sheet lost, with their row counts, when the importer's message says so. */
      tabs: z.string().optional(),
      failedAt: z.string().datetime({ offset: true }),
      runUrl: z.string().url(),
    })
    .optional(),
});
export type ImportFailure = NonNullable<z.infer<typeof refreshStatusSchema>['failure']>;
export async function requestCompendiumRefresh() {
  const response = await apiRequest('/compendium/refresh', { method: 'POST' });
  if (!response.ok)
    throw requestError('Compendium refresh', response.status, await response.text());
  return refreshRequestSchema.parse(await response.json());
}
export async function compendiumRefreshStatus(includeHistory = false) {
  const response = await apiRequest(
    `/compendium/refresh/status${includeHistory ? '?includeHistory=1' : ''}`,
  );
  if (!response.ok)
    throw requestError('Compendium refresh status', response.status, await response.text());
  return refreshStatusSchema.parse(await response.json());
}
export function isRequestedRun(
  request: z.infer<typeof refreshRequestSchema>,
  run: NonNullable<z.infer<typeof refreshStatusSchema>['run']>,
) {
  return request.runId !== null
    ? run.id === request.runId
    : Date.parse(run.created_at) >= Date.parse(request.requestedAt) - 2000;
}
