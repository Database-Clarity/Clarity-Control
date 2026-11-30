import type { EditorData } from '../../stores/data';

/**
 * Hashes still pending per trial editor login, from the latest "Trial editor changes" computation
 * (trialChanges.ts). Kept apart so the queue's completion test loads none of Review's code.
 */
let latest: { data: EditorData; pending: Map<string, ReadonlySet<number>> } | null = null;

export function rememberTrialChanges(data: EditorData, pending: Map<string, ReadonlySet<number>>) {
  latest = { data, pending };
}

/** Whether `hash` is no longer one of `login`'s pending changes (false until computed). */
export function trialChangeDone(data: EditorData, login: string, hash: number): boolean {
  if (latest?.data !== data) return false;
  return !latest.pending.get(login)?.has(hash);
}
