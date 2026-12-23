import type { Lang } from '../languages.js';
import type { Tooltip } from '../schemas.js';
import { exportLegacy, isLegacyAliasStub, type LegacyExportOptions } from '../exportLegacy.js';
import { markupImports } from '../markup/prepare.js';
import { exportsOf } from '../removedLines.js';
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
  at: number,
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
                  lang !== 'en' && judged && translationTooOld(entry.en, value.sourceUpdatedAt, at)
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
  { at, source, replaces, exportOptions }: TranslationAgeInput,
): GlobalsInPlaceOptions & {
  /** Whether a tooltip is in its own language after this publish. */
  translated: (hash: number, lang: Lang) => boolean;
} {
  const cells = new Map<string, { text?: string } | 'open'>();
  /** What a publish leaves of a tooltip in one language; `judge` for a selected reader. */
  const cell = (hash: number, lang: Lang, judge: boolean): string | undefined | 'open' => {
    const key = `${hash}/${lang}/${judge}`;
    const cached = cells.get(key);
    if (cached) return cached === 'open' ? 'open' : cached.text;
    cells.set(key, 'open');
    const input = source(hash);
    const translation = input?.document.text[lang];
    let text: string | undefined;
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
            translationAge: () => rule(judge || !keeps(input, lang)),
          },
        },
      )[input.document.hash];
      const entry = row && !isLegacyAliasStub(row) ? row.editor[lang] : undefined;
      if (entry && !entry.englishFallback) text = entry.main;
    }
    cells.set(key, { text });
    return text;
  };
  const keeps = (input: ReturnType<typeof source>, lang: Lang) => !!input?.published?.(lang);
  const imports = (judge: boolean) => (text: string, lang: Lang) => {
    if (!text.includes('import ')) return undefined;
    for (const line of markupImports(text)) {
      const match = /^import ([A-z0-9 ]+?) from (\d+) *$/.exec(line);
      if (!match) continue;
      const name = match[1]!.trim();
      const imported = cell(Number(match[2]), lang, judge);
      if (imported === 'open') continue;
      if (
        imported === undefined ||
        (name !== 'main' && name !== 'secondary' && !Object.hasOwn(exportsOf(imported), name))
      )
        return new MissingGlobalTranslation('exports', name, lang, 'missing');
    }
  };
  const judged: GlobalsInPlaceOptions = {
    ...options,
    definitions: definitionsAt(options.definitions, at),
    importFallback: imports(true),
  };
  const kept: GlobalsInPlaceOptions = {
    ...options,
    definitions: definitionsAt(options.definitions, at, replaces ?? (() => false)),
    importFallback: imports(false),
  };
  const rule = (judge: boolean) =>
    judge ? { at, options: judged } : { at: -Infinity, options: kept };
  return {
    ...options,
    // The proof reads every reader with one library: all translations a reader may still use.
    definitions: definitionsAt(options.definitions, at, () => false),
    translationAge: (hash, lang) => rule(!keeps(source(hash), lang)),
    translated: (hash, lang) => typeof cell(hash, lang, false) === 'string',
  };
}
