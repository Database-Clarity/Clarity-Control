import { markupImports } from '../markup/prepare.js';
import type { Lang } from '../languages.js';
import type { MarkupGlobals } from '../markup/types.js';

/** Collect the pinned global and imported text that a report rendition reads. */
export async function reportMarkupInputs(
  text: string,
  type: string,
  lang: Lang,
  read: (hash: number) => Promise<string>,
  ownerOf: (hash: number) => number,
): Promise<MarkupGlobals> {
  const source = (key: string) => (key === 'global' ? 1 : ownerOf(Number(key)));
  const dependencies = (body: string) =>
    markupImports(body).flatMap((line) => {
      const match = /from (\d+|global)/.exec(line);
      return match ? [source(match[1])] : [];
    });
  const globalHashes = [1, 2, 3];
  const globals = await Promise.all(globalHashes.map(read));
  const imports: Record<number, string> = {};
  globalHashes.forEach((hash, index) => (imports[hash] = globals[index]));
  let pending = [...new Set(dependencies(text))].filter((hash) => !(hash in imports));
  for (let pass = 0; pass < 5 && pending.length; pass++) {
    const files = await Promise.all(pending.map(read));
    const next: number[] = [];
    pending.forEach((hash, index) => {
      imports[hash] = files[index];
      next.push(...dependencies(files[index]));
    });
    pending = [...new Set(next)].filter((hash) => !(hash in imports));
  }
  return {
    variables: imports[2],
    titles: imports[3],
    imports: new Proxy(imports, {
      get: (target, key) =>
        typeof key === 'string' ? (target[Number(key)] ?? target[source(key)]) : undefined,
    }),
    type,
    lang,
  };
}
