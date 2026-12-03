/**
 * The owner's style guide for drafting (spec 7a): the public data file ai/style-guide.md in
 * editor-data, read over the same raw path as config/inactive.json, once per session (N22). A
 * missing file (404) means Draft stays off with a plain message: there is no bundled copy, which
 * would drift from the owner's guide (root 2026-12-03). S5 moves the read to its route.
 */
export const styleGuideUrl =
  'https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database/editor-data/ai/style-guide.md';

export type StyleGuide =
  { status: 'ready'; text: string } | { status: 'missing' } | { status: 'failed' };

type Fetcher = (url: string) => Promise<Response>;
const network: Fetcher = (url) =>
  fetch(`${url}?at=${Date.now()}`, { credentials: 'omit', cache: 'no-cache' });
let fetcher: Fetcher = network;
let session: Promise<StyleGuide> | undefined;

/** Tests: a stand-in for the network, and a fresh session. */
export function setStyleGuideFetcher(next?: Fetcher) {
  fetcher = next ?? network;
  session = undefined;
}

export function loadStyleGuide(): Promise<StyleGuide> {
  session ??= fetcher(styleGuideUrl).then(
    async (response): Promise<StyleGuide> => {
      if (response.status === 404) return { status: 'missing' };
      if (!response.ok) return { status: 'failed' };
      const text = await response.text();
      return text.trim() ? { status: 'ready', text } : { status: 'missing' };
    },
    (): StyleGuide => ({ status: 'failed' }),
  );
  const current = session;
  // A failed read is tried again next time; a found or missing file stands for the session.
  void current.then((guide) => {
    if (guide.status === 'failed' && session === current) session = undefined;
  });
  return current;
}
