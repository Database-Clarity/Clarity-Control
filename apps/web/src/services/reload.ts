declare global {
  interface Window {
    /** startGuard.js, which every built page runs first. */
    clarityStart?: { failed(): void; worked(): void; reload(): Promise<void> };
  }
}

const waits = new Set<() => Promise<unknown>>();

/** `write` gets the time to finish before `reloadPage` leaves the page: open drafts are stored. */
export function beforeReload(write: () => Promise<unknown>): void {
  waits.add(write);
}

export async function reloadPage(): Promise<void> {
  const written = Promise.allSettled([...waits].map((write) => write()));
  // A write that never ends must not keep the person here. The browser then asks before it leaves.
  await Promise.race([written, new Promise((done) => setTimeout(done, 10_000))]);
  if (window.clarityStart) await window.clarityStart.reload();
  else location.reload();
}
