import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { useAuthStore } from '../../stores/auth';

/**
 * Stored draft updates this account undid completely (tooltip hash -> the draft's `createdAt`), in
 * this browser only, like Lost text's dismissals. A newer draft for the same tooltip is listed.
 */
const rejectedKey = () =>
  `clarity-rejected-drafts:v1:${useAuthStore.getState().user?.id ?? 'anonymous'}`;
const changed = 'clarity-rejected-drafts';
const rejectedSchema = z.record(z.string(), z.string());

function parse(raw: string | null): Record<string, string> {
  try {
    return rejectedSchema.parse(JSON.parse(raw ?? '{}'));
  } catch {
    return {};
  }
}

function readRaw(): string | null {
  try {
    return localStorage.getItem(rejectedKey());
  } catch {
    return null;
  }
}

function subscribe(notify: () => void) {
  const account = useAuthStore.subscribe(notify);
  window.addEventListener('storage', notify);
  window.addEventListener(changed, notify);
  return () => {
    account();
    window.removeEventListener('storage', notify);
    window.removeEventListener(changed, notify);
  };
}

let last: { raw: string | null; value: Record<string, string> } = { raw: null, value: {} };
/** The current account's rejections; the same object until they change. */
export function rejectedDrafts(): Record<string, string> {
  const raw = readRaw();
  if (raw !== last.raw) last = { raw, value: parse(raw) };
  return last.value;
}

export const useRejectedDrafts = () => useSyncExternalStore(subscribe, rejectedDrafts);

function store(rejected: Record<string, string>) {
  try {
    localStorage.setItem(rejectedKey(), JSON.stringify(rejected));
  } catch {
    return; // Storage is full or blocked: the list stays as it is.
  }
  window.dispatchEvent(new Event(changed));
}

export const rejectDraftUpdate = (hash: number, createdAt: string) =>
  store({ ...rejectedDrafts(), [hash]: createdAt });

/** Ctrl+Z reopened the draft: it is listed again. A rejection of another draft stays. */
export function restoreDraftUpdate(hash: number, createdAt: string) {
  const { [hash]: rejected, ...others } = rejectedDrafts();
  if (rejected === createdAt) store(others);
}
