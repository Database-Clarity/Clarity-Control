import { generatorSource } from './generatorSource';

/** The tooltips' data file. No schemas here: bootstrap.ts asks for the data before it runs any. */
export const bundleUrl =
  'https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database/editor-data-bundle/bundle.json';

const files: readonly [url: string, init?: RequestInit][] = [
  [bundleUrl, { cache: 'no-cache' }],
  [`${generatorSource}/items.json`],
  [`${generatorSource}/categories.json`],
  [`${generatorSource}/aliases.json`],
];
const early = new Map<string, Promise<Response>>();

/**
 * Asks for the files of the first data load once the app's code is `here`, while that code still
 * starts. The code comes first, so the page's frame does not appear later on a slow connection.
 */
export function requestData(here: Promise<unknown>): void {
  for (const [url, init] of files) {
    const answer = here
      .then(() => fetch(url, init))
      // Read to the end: the browser pauses the download of a large body nobody reads.
      .then(async (response) => new Response(await response.arrayBuffer(), response));
    // The load that takes the answer reports its failure.
    answer.catch(() => undefined);
    early.set(url, answer);
  }
}

/** The early answer for `url`, once: every later load asks again. */
export function takeEarly(url: string): Promise<Response> | undefined {
  const answer = early.get(url);
  early.delete(url);
  return answer;
}
