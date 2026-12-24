interface Window {
  /** Settles once the first page's code has arrived (vite.config.ts); absent on the dev server. */
  startupCode?: Promise<unknown>;
}
