import { evidenceCell, type CompendiumCell } from '@clarity/core';
import { z } from 'zod';

const decisionSchema = z.object({
  kind: z.enum(['open', 'skipped', 'no-equivalent']),
  fingerprint: z.string(),
});
export const progressSchema = z.object({
  version: z.literal(1),
  selected: z.number().optional(),
  query: z.string(),
  category: z.string(),
  filter: z.enum(['open', 'all', 'drafted', 'saved', 'skipped', 'no-equivalent']),
  decisions: z.record(z.string(), decisionSchema),
});
export type ReviewProgress = z.infer<typeof progressSchema>;
export const emptyProgress = (): ReviewProgress => ({
  version: 1,
  query: '',
  category: '',
  filter: 'open',
  decisions: {},
});
export function reviewStorageKey(dataScope: string, userId?: string | number): string {
  return `clarity-compendium-review:v1:${encodeURIComponent(dataScope)}:${
    userId === undefined ? 'anonymous' : `user-${encodeURIComponent(String(userId))}`
  }`;
}
export function readProgress(storage: Pick<Storage, 'getItem'>, key: string): ReviewProgress {
  const raw = storage.getItem(key);
  if (!raw) return emptyProgress();
  const result = progressSchema.safeParse(JSON.parse(raw));
  if (!result.success) throw new Error('Stored review progress is invalid; using an empty queue.');
  return result.data;
}
/** Decisions a stored record holds, or -1 when it is unreadable. */
function decisionCount(raw: string | null): number {
  try {
    return raw ? Object.keys(readProgress({ getItem: () => raw }, '').decisions).length : -1;
  } catch {
    return -1;
  }
}
/**
 * The key of this person's progress. It names the API address; when that address has changed,
 * their fullest record from an earlier one is copied here. If the copy does not fit, the earlier
 * record itself stays in use, so nothing is hidden or lost, and a later load copies it.
 */
export function progressKey(dataset: string, api: string, userId?: string | number): string {
  const key = reviewStorageKey(`${dataset}|${api}`, userId);
  let inUse = key;
  try {
    if (!api.startsWith('https://') || localStorage.getItem(key) !== null) return key;
    // The encoded scope holds no colon: the last one starts the account part.
    const account = key.slice(key.lastIndexOf(':'));
    const scope = reviewStorageKey(`${dataset}|https://`).slice(0, -':anonymous'.length);
    let most = -1;
    for (let index = 0; index < localStorage.length; index++) {
      const earlier = localStorage.key(index)!;
      if (!earlier.startsWith(scope) || !earlier.endsWith(account)) continue;
      const decisions = decisionCount(localStorage.getItem(earlier));
      if (decisions > most) [inUse, most] = [earlier, decisions];
    }
    if (inUse !== key) localStorage.setItem(key, localStorage.getItem(inUse)!);
    return key;
  } catch {
    return inUse;
  }
}
// Change detection only, not an identity or security hash. Fetch timestamps are excluded.
export function sourceFingerprint(value: unknown): string {
  return rawFingerprint(value, true);
}
// Only for validating a previously stored proof before migrating it.
export function rawFingerprint(value: unknown, normalize = false): string {
  // Schema parsing can reorder run properties without changing their content.
  const text = JSON.stringify(value, (_key, entry: unknown) => {
    if (normalize && entry && typeof entry === 'object' && 'plain' in entry && 'runs' in entry)
      entry = evidenceCell(entry as CompendiumCell);
    return entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : entry;
  });
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return `${text.length}:${hash >>> 0}`;
}
export function localDecision(progress: ReviewProgress, hash: number, fingerprint: string) {
  const decision = progress.decisions[hash];
  return decision?.fingerprint === fingerprint ? decision.kind : 'open';
}
