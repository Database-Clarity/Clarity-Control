import { languages, type Lang } from './languages.js';
import { extractBlocks } from './markup/syntax.js';
import { exportsOf } from './removedLines.js';

type Texts = Partial<Record<Lang, { text: string } | undefined>>;

export interface LanguageLineIssue {
  lang: Lang;
  name: string;
  change: 'added' | 'dropped';
}

/**
 * The exported lines of a text, read both ways: an import reads the text as stored, where a lone
 * carriage return starts a line, and every other reader takes the carriage returns out first.
 */
function named(texts: Texts | undefined, lang: Lang) {
  const text = texts?.[lang]?.text;
  const plain = new Set(Object.keys(exportsOf(text?.replace(/\r/g, ''))));
  const stored = text?.includes('\r') ? new Set(Object.keys(extractBlocks(text, 'export'))) : plain;
  return {
    /** In either reading. */
    any: new Set([...plain, ...stored]),
    /** In both. */
    all: new Set([...plain].filter((name) => stored.has(name))),
  };
}

/**
 * Exported lines are made, renamed, and removed in English only. What an edit of a translation does
 * against the English it is saved with: a line it gains that English does not have, or one it drops
 * that English still has. A line that was already missing or left over is not an issue, and clearing
 * the whole translation is not either.
 */
export function languageLineIssues(before: Texts | undefined, after: Texts): LanguageLineIssue[] {
  const english = named(after, 'en');
  return languages.flatMap((lang) => {
    const text = after[lang]?.text;
    if (lang === 'en' || !text?.trim() || text === before?.[lang]?.text) return [];
    const old = named(before, lang);
    const now = named(after, lang);
    return [
      ...[...now.any]
        .filter((name) => !old.any.has(name) && !english.any.has(name))
        .map((name) => ({ lang, name, change: 'added' as const })),
      ...[...old.all]
        .filter((name) => !now.all.has(name) && english.any.has(name))
        .map((name) => ({ lang, name, change: 'dropped' as const })),
    ];
  });
}

/**
 * The same for a text put together from Current and a batch. A batch that changes English had its
 * translation checked beside that English when it was stored. One of them beside the other's English
 * was not, and neither was a translation in a batch that leaves English alone: that one was checked
 * against the English of Current then, which can have changed since.
 */
export const combinedLineIssues = (
  current: Texts | undefined,
  batch: { base: { text: Texts } | null; proposed: { text: Texts } },
  after: Texts,
): LanguageLineIssue[] => {
  const { base, proposed } = batch;
  const fromBatch = (lang: Lang) => after[lang]?.text === proposed.text[lang]?.text;
  const ownPair = fromBatch('en') && base?.text.en?.text !== proposed.text.en?.text;
  return languageLineIssues(current, after).filter(({ lang }) => !(ownPair && fromBatch(lang)));
};

/** What is wrong and what to do about it, in the same words in the editor and from the server. */
export const languageLineMessage = ({ name, change }: LanguageLineIssue): string =>
  change === 'added'
    ? `English has no exported line ${name}, and only English can add or rename one. Use the name that English has, or remove the export.`
    : `English still has the exported line ${name}. Keep "export ${name}" in the translation, and translate only its text.`;

export const globalNeedsEnglish = (name: string) =>
  `${name}: a global is created in English. Write the English text first`;
export const globalKeepsTranslation = (name: string, lang: Lang) =>
  `${name}: only English can remove a global. Keep a text for ${lang}`;
