import { generatorSource } from './generatorSource';

/** The tooltips' data file. No schemas in this file: main.tsx asks for the data before it runs any. */
export const bundleUrl =
  'https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database/editor-data-bundle/bundle.json';

const early = new Map<string, Promise<Response>>();

/**
 * Asks for the files of the first data load while the app's code still starts. Only asks: reading
 * and checking them waits for `takeEarly`, so the page's frame does not show later.
 */
export function requestData(): void {
  const ask = (url: string, init?: RequestInit) => {
    const answer = fetch(url, init);
    // The load that takes the answer reports its failure.
    answer.catch(() => undefined);
    early.set(url, answer);
  };
  ask(bundleUrl, { cache: 'no-cache' });
  for (const file of ['items', 'aliases', 'categories']) ask(`${generatorSource}/${file}.json`);
}

/** The early answer for `url`, once: every later load asks again. */
export function takeEarly(url: string): Promise<Response> | undefined {
  const answer = early.get(url);
  early.delete(url);
  return answer;
}
