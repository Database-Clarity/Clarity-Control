/**
 * The owner's style guide for drafting (spec 7a): the public data file ai/style-guide.md in
 * editor-data, read over the same raw path as config/inactive.json, once per session (N22). A
 * missing file (404) means Draft stays off with a plain message: there is no bundled copy, which
 * would drift from the owner's guide (root 2026-12-03). S5 moves the read to its route.
 */
export const styleGuideUrl =
  'https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database/editor-data/ai/style-guide.md';

/** The guide and the Git blob SHA-1 a proposal record stores beside it (spec 13 Q2). */
export type StyleGuide =
  { status: 'ready'; text: string; sha: string } | { status: 'missing' } | { status: 'failed' };

/** The version the guide names in its first line ("…, v4.17"), else the start of its blob id. */
export const guideVersion = ({ text, sha }: { text: string; sha: string }): string =>
  /\bv\d+(\.\d+)*/.exec(text.trimStart().split('\n', 1)[0]!)?.[0] ?? sha.slice(0, 7);

type Fetcher = (url: string) => Promise<Response>;
const network: Fetcher = (url) =>
  fetch(`${url}?at=${Date.now()}`, { credentials: 'omit', cache: 'no-cache' });
let fetcher: Fetcher = network;
let session: Promise<StyleGuide> | undefined;

/** Git's blob id of the exact bytes served: sha1("blob <length>\0" + content). */
export async function blobSha(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const header = new TextEncoder().encode(`blob ${bytes.byteLength}\0`);
  const whole = new Uint8Array(header.length + bytes.byteLength);
  whole.set(header);
  whole.set(new Uint8Array(bytes), header.length);
  const digest = await crypto.subtle.digest('SHA-1', whole);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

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
      const bytes = await response.arrayBuffer();
      const text = new TextDecoder().decode(bytes);
      return text.trim()
        ? { status: 'ready', text, sha: await blobSha(bytes) }
        : { status: 'missing' };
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
