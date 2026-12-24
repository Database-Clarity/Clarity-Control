import { generatorSource } from './generatorSource';

/** The tooltips' data file. No schemas here: main.tsx asks for the data before it runs any. */
export const bundleUrl =
  'https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database/editor-data-bundle/bundle.json';

const files: readonly [url: string, init?: RequestInit][] = [
  [bundleUrl, { cache: 'no-cache' }],
  ...['categories', 'items', 'aliases'].map((name): [string] => [
    `${generatorSource}/${name}.json`,
  ]),
];
const early = new Map<string, Promise<Response>>();

/** Asks for the files the first data load reads, while the app's own code still starts. */
export function requestData(): void {
  for (const [url, init] of files) {
    const response = fetch(url, init);
    // The load that takes it reports a failure.
    response.catch(() => undefined);
    early.set(url, response);
  }
}

/** The early answer for `url`, once: every later load asks again. */
export function takeEarly(url: string): Promise<Response> | undefined {
  const response = early.get(url);
  early.delete(url);
  return response;
}
