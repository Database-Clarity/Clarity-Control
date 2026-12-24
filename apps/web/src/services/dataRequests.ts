import { generatorSource } from './generatorSource';
import type { ValidationKind } from './jsonValidation';
import { fetchInWorker, startWorker } from './jsonValidationClient';

/** The tooltips' data file. No schemas here: bootstrap.ts asks for the data before it runs any. */
export const bundleUrl =
  'https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database/editor-data-bundle/bundle.json';

const early = new Map<string, Promise<ArrayBuffer>>();

/**
 * Asks for the two large files of the first data load once the app's code is `here`, while that
 * code still starts. The code comes first, so the page's frame does not appear later on a slow line.
 */
export function requestData(here: Promise<unknown>): void {
  startWorker();
  const ask = (kind: ValidationKind, url: string, cache?: RequestCache) => {
    const answer = here.then(() => fetchInWorker(kind, url, cache));
    // The load that takes the answer reports its failure.
    answer.catch(() => undefined);
    early.set(url, answer);
  };
  ask('bundle', bundleUrl, 'no-cache');
  ask('items', `${generatorSource}/items.json`);
}

/** The early answer for `url`, once: every later load asks again. */
export function takeEarly(url: string): Promise<ArrayBuffer> | undefined {
  const answer = early.get(url);
  early.delete(url);
  return answer;
}
