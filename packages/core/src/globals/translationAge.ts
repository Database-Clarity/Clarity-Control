import type { Lang } from '../languages.js';
import type { Tooltip } from '../schemas.js';
import { exportLegacy, isLegacyAliasStub, type LegacyExportOptions } from '../exportLegacy.js';
import { markupImports } from '../markup/prepare.js';
import { linesReadBy } from '../lineReaders.js';
import { exportsOf, type RemovedLine } from '../removedLines.js';
import { translationTooOld } from '../translationAge.js';
import {
  MissingGlobalTranslation,
  type GlobalsInPlaceDefinitions,
  type GlobalsInPlaceOptions,
} from './inPlace.js';

type Kinds = keyof GlobalsInPlaceDefinitions;

/**
 * Shared texts at `at`: a translation that is too old is left out, and no other one is judged by
 * the older rule. With `only`, just the named ones are judged.
 */
function definitionsAt(
  definitions: GlobalsInPlaceDefinitions,
  expired: NonNullable<TranslationAgeInput['expired']>,
  only?: (kind: Kinds, name: string) => boolean,
): GlobalsInPlaceDefinitions {
  return Object.fromEntries(
    Object.entries(definitions).map(([kind, entries]) => [
      kind,
      Object.assign(
        Object.create(null),
        Object.fromEntries(
          Object.entries(entries ?? {}).map(([name, entry]) => {
            const judged = !only || only(kind as Kinds, name);
            return [
              name,
              Object.fromEntries(
                Object.entries(entry).flatMap(([lang, value]) =>
                  lang !== 'en' && judged && expired(kind as Kinds, name, lang as Lang)
                    ? []
                    : [[lang, lang === 'en' ? value : { body: value.body }]],
                ),
              ),
            ];
          }),
        ),
      ),
    ]),
  );
}

export interface TranslationAgeInput {
  at: number;
  /**
   * The source of a tooltip number after this publish, with its removed lines applied
   * (withRemovedLines). `published` tells what an unselected one has out now, per language:
   * true for its translation, false for English. A selected one has no `published`.
   */
  source: (
    hash: number,
  ) => { document: Tooltip; published?: (lang: Lang) => boolean } | undefined;
  /** Whether a shared translation is too old at `at`. Default: from its own dates. */
  expired?: (kind: Kinds, name: string, lang: Lang) => boolean;
  /** Removed lines past their 90 days. A tooltip that is in English does not get one back. */
  past?: readonly RemovedLine[];
  /** The shared texts this publish replaces. */
  replaces?: (kind: Kinds, name: string) => boolean;
  exportOptions?: Pick<LegacyExportOptions, 'preserveMarkupForPreview' | 'testNativeBaseEnhanced'>;
}

/**
 * A tooltip published now is in English in a language where its own text, a shared text, or an
 * imported line (also a nested one) is too old or missing. A tooltip that is not selected keeps
 * its published translation until something it reads is gone: age alone never changes it.
 */
export function withTranslationAge(
  options: GlobalsInPlaceOptions,
  {
    at,
    source,
    replaces,
    past = [],
    exportOptions,
    expired = (kind, name, lang) => {
      const entry = options.definitions[kind]?.[name];
      return translationTooOld(entry?.en, entry?.[lang]?.sourceUpdatedAt, at);
    },
  }: TranslationAgeInput,
): GlobalsInPlaceOptions & {
  /** Whether a tooltip is in its own language after this publish. */
  translated: (hash: number, lang: Lang) => boolean;
  /**
   * Whether a named export of a tooltip has all that it needs itself. Nobody can read one that has
   * not, so a kept line like that goes first and holds nothing back.
   */
  complete: (hash: number, name: string, lang: Lang) => boolean;
  /** The rule of a tooltip that is published now, or of one that keeps what is out. */
  rule: (judge: boolean, hash: number, lang: Lang) => { at: number; options: GlobalsInPlaceOptions };
} {
  const readsPast = linesReadBy(
    {
      canonical: (hash) => source(hash)?.document.hash ?? hash,
      cell: (hash, lang) => {
        const main = source(hash)?.document.text[lang]?.text.replace(/\r/g, '');
        return main === undefined ? undefined : { main, secondary: main };
      },
      definitions: options.definitions,
    },
    past.map((line) => ({ ...line, text: line.kept })),
  );
  const cells = new Map<string, { text?: string } | 'open'>();
  // Tooltips can import each other. What is found while one of them is still open is not final.
  let depth = 0;
  let metOpen = false;
  /** What a publish leaves of a tooltip in one language; `judge` for a selected reader. */
  const cell = (hash: number, lang: Lang, judge: boolean): string | undefined | 'open' => {
    const key = `${hash}/${lang}/${judge}`;
    const cached = cells.get(key);
    if (cached === 'open') metOpen = true;
    if (cached) return cached === 'open' ? 'open' : cached.text;
    cells.set(key, 'open');
    const outer = metOpen;
    metOpen = false;
    depth++;
    const input = source(hash);
    const translation = input?.document.text[lang];
    let text: string | undefined;
    try {
      if (input && translation) {
        const { en } = input.document.text;
        const row = exportLegacy(
          [{ ...input.document, text: { ...(en && { en }), [lang]: translation } }],
          0,
          undefined,
          {},
          {
            ...exportOptions,
            globalsInPlace: {
              // The pending names govern authored text only.
              definitions: options.definitions,
              ...(!input.published && { unavailable: options.unavailable }),
              translationAge: () => own(judge, input, hash, lang),
            },
          },
        )[input.document.hash];
        const entry = row && !isLegacyAliasStub(row) ? row.editor[lang] : undefined;
        if (entry && !entry.englishFallback) text = entry.main;
      }
    } catch (error) {
      cells.delete(key);
      depth--;
      metOpen = outer;
      throw error;
    }
    depth--;
    if (metOpen && depth) cells.delete(key);
    else cells.set(key, { text });
    metOpen = depth > 0 && (metOpen || outer);
    return text;
  };
  const keeps = (input: ReturnType<typeof source>, lang: Lang) => !!input?.published?.(lang);
  const imports = (judge: boolean) => (text: string, lang: Lang) => {
    if (!text.includes('import ')) return undefined;
    for (const line of markupImports(text)) {
      const match = /^import ([A-z0-9 ]+?) from (\d+) *$/.exec(line);
      if (!match) continue;
      const name = match[1]!.trim();
      const found = cell(Number(match[2]), lang, judge);
      // Two tooltips that import each other: only what the text itself holds is known so far.
      const imported =
        found === 'open' ? source(Number(match[2]))?.document.text[lang]?.text : found;
      if (
        imported === undefined ||
        (name !== 'main' && name !== 'secondary' && !Object.hasOwn(exportsOf(imported), name))
      )
        return new MissingGlobalTranslation('exports', name, lang, 'missing');
    }
  };
  const judged: GlobalsInPlaceOptions = {
    ...options,
    definitions: definitionsAt(options.definitions, expired),
    importFallback: imports(true),
  };
  const kept: GlobalsInPlaceOptions = {
    ...options,
    definitions: definitionsAt(options.definitions, expired, replaces ?? (() => false)),
    importFallback: imports(false),
  };
  const ended: GlobalsInPlaceOptions = {
    ...judged,
    importFallback: (_text, lang) => new MissingGlobalTranslation('exports', '', lang, 'missing'),
  };
  const rule = (judge: boolean, hash: number, lang: Lang) =>
    judge
      ? { at, options: past.length && readsPast(hash, lang).size ? ended : judged }
      : { at: -Infinity, options: kept };
  /** As `rule`, for what an importer finds: only a tooltip that is not in its language now can lose. */
  const own = (judge: boolean, input: ReturnType<typeof source>, hash: number, lang: Lang) =>
    keeps(input, lang)
      ? { at: judge ? at : -Infinity, options: judge ? judged : kept }
      : rule(true, hash, lang);
  const complete = (hash: number, name: string, lang: Lang) => {
    const input = source(hash);
    const { en, [lang]: translation } = input?.document.text ?? {};
    const body = exportsOf(translation?.text)[name];
    if (!input || !en || !translation || !body || !/import |#|<title/.test(body)) return true;
    const out = keeps(input, lang);
    if (!out && past.length && readsPast(hash, lang, body).size) return false;
    try {
      const row = exportLegacy(
        [
          {
            ...input.document,
            // Its parts count here, not the age of the tooltip.
            text: {
              en: { ...en, text: 'x' },
              [lang]: { ...translation, text: body, sourceUpdatedAt: en.updatedAt },
            },
          },
        ],
        0,
        undefined,
        {},
        {
          ...exportOptions,
          globalsInPlace: {
            definitions: options.definitions,
            translationAge: () =>
              out ? { at: -Infinity, options: kept } : { at, options: judged },
          },
        },
      )[input.document.hash];
      return !row || isLegacyAliasStub(row) || !row.editor[lang]?.englishFallback;
    } catch {
      // The export of the tooltip says what is wrong with it.
      return true;
    }
  };
  return {
    ...options,
    // The proof reads every reader with one library: all translations a reader may still use.
    definitions: definitionsAt(options.definitions, expired, () => false),
    translationAge: (hash, lang) => own(false, source(hash), hash, lang),
    translated: (hash, lang) => typeof cell(hash, lang, false) === 'string',
    complete,
    rule,
  };
}
