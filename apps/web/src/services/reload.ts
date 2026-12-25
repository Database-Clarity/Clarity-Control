declare global {
  interface Window {
    /** startGuard.js, which every built page runs first. */
    clarityStart?: { failed(): void; worked(): void; reload(): Promise<void> };
  }
}

const waits = new Set<() => Promise<unknown>>();

/** `write` finishes before `reloadPage` leaves the page: open drafts go to storage first. */
export function beforeReload(write: () => Promise<unknown>): void {
  waits.add(write);
}

export async function reloadPage(): Promise<void> {
  await Promise.allSettled([...waits].map((write) => write()));
  if (window.clarityStart) await window.clarityStart.reload();
  else location.reload();
}
