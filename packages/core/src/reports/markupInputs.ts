import { markupImports } from '../markup/prepare.js';
import type { Lang } from '../languages.js';
import type { MarkupGlobals } from '../markup/types.js';
import { usesEnglishFallback } from '../englishFallback.js';
import { importedNumberText, numberInputOf } from '../numbers/input.js';
import type { Tooltip } from '../schemas.js';

/**
 * The languages that apps show in English now, per tooltip, as the publisher reads them from the
 * published file. The item lists hold it only where the translation age rule is on.
 */
export type ShownInEnglish = Readonly<Record<string, readonly string[]>>;

/** With that list, age is judged already: only a number that English no longer has still counts. */
const judged = -Infinity;

/** The language a report rendition of `file` shows for `lang`: English where apps show English. */
export function reportLanguage(
  file: Tooltip | undefined,
  hash: number,
  lang: Lang,
  shownInEnglish: ShownInEnglish | undefined,
): Lang {
  return shownInEnglish &&
    file?.text[lang]?.text.trim() &&
    file.text.en?.text.trim() &&
    (shownInEnglish[hash]?.includes(lang) || usesEnglishFallback(file, lang, judged))
    ? 'en'
    : lang;
}

/**
 * Collect the pinned global and imported text that a report rendition reads. Numbers are the
 * preview's: tokens show the file's own English. `lang` comes from reportLanguage where
 * `shownInEnglish` is known; without it, the older rule says which linked numbers show English.
 */
export async function reportMarkupInputs(
  file: Tooltip | undefined,
  type: string,
  lang: Lang,
  readFile: (hash: number) => Promise<Tooltip | undefined>,
  ownerOf: (hash: number) => number,
  shownInEnglish?: ShownInEnglish,
): Promise<MarkupGlobals> {
  const at = shownInEnglish && judged;
  const text = file?.text[lang]?.text ?? '';
  const english = file?.text.en;
  const read = async (hash: number) => {
    const imported = await readFile(hash);
    return imported ? importedNumberText(imported, lang, imported.text[lang]?.text ?? '', at) : '';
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
          fallback: usesEnglishFallback(file, lang, at),
        },
      }),
  };
}
