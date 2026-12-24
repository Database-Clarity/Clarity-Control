import { validateJsonBytes, type ValidationKind } from './jsonValidation';

/** Fetches a file and checks it here, so neither waits for the page's own work. */
self.onmessage = async ({
  data: { id, kind, url, cache },
}: MessageEvent<{ id: number; kind: ValidationKind; url: string; cache?: RequestCache }>) => {
  try {
    const response = await fetch(url, { cache });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const bytes = validateJsonBytes(kind, await response.arrayBuffer());
    self.postMessage({ id, bytes }, { transfer: [bytes] });
  } catch (error) {
    // A failed connection stays a TypeError: errorMessage (httpError.ts) knows it by that.
    const message = error instanceof Error ? error.message : String(error);
    self.postMessage({ id, error: error instanceof TypeError ? error : new Error(message) });
  }
};
