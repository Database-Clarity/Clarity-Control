import { markupImports } from '../markup/prepare.js';
import type { Lang } from '../languages.js';
import type { MarkupGlobals } from '../markup/types.js';
import { usesEnglishFallback } from '../englishFallback.js';
import { importedNumberText, numberInputOf } from '../numbers/input.js';
import type { Tooltip } from '../schemas.js';

/**
 * Collect the pinned global and imported text that a report rendition reads. Numbers are the
 * preview's: tokens show the file's own English, and an old translation has English numbers.
 */
export async function reportMarkupInputs(
  file: Tooltip | undefined,
  type: string,
  lang: Lang,
  readFile: (hash: number) => Promise<Tooltip | undefined>,
  ownerOf: (hash: number) => number,
): Promise<MarkupGlobals> {
  const text = file?.text[lang]?.text ?? '';
  const english = file?.text.en;
  const read = async (hash: number) => {
    const imported = await readFile(hash);
    return imported ? importedNumberText(imported, lang, imported.text[lang]?.text ?? '') : '';
  };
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
  // A linked number that cannot be written shows the English text, so its imports are needed too.
  const shown = english && text.includes('#{=') ? `${text}\n${english.text}` : text;
  let pending = [...new Set(dependencies(shown))].filter((hash) => !(hash in imports));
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
    ...(file &&
      english &&
      lang !== 'en' && {
        numberInput: {
          ...numberInputOf(english, lang),
          fallback: usesEnglishFallback(file, lang),
        },
      }),
  };
}
