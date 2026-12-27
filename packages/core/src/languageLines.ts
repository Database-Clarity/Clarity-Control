import { languages, type Lang } from './languages.js';
import { exportsOf } from './removedLines.js';

type Texts = Partial<Record<Lang, { text: string } | undefined>>;

export interface LanguageLineIssue {
  lang: Lang;
  name: string;
  change: 'added' | 'dropped';
}

const named = (texts: Texts | undefined, lang: Lang) => exportsOf(texts?.[lang]?.text);
const has = (names: Record<string, string>, name: string) => Object.hasOwn(names, name);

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
      ...Object.keys(now)
        .filter((name) => !has(old, name) && !has(english, name))
        .map((name) => ({ lang, name, change: 'added' as const })),
      ...Object.keys(old)
        .filter((name) => !has(now, name) && has(english, name))
        .map((name) => ({ lang, name, change: 'dropped' as const })),
    ];
  });
}

/** What is wrong and what to do about it, in the same words in the editor and from the server. */
export const languageLineMessage = ({ name, change }: LanguageLineIssue): string =>
  change === 'added'
    ? `English has no exported line ${name}, and only English can add or rename one. Use the name that English has, or remove the export.`
    : `English still has the exported line ${name}. Keep "export ${name}" in the translation, and translate only its text.`;

export const globalNeedsEnglish = (name: string) =>
  `${name}: a global is created in English. Write the English text first`;
export const globalKeepsTranslation = (name: string, lang: Lang) =>
  `${name}: only English can remove a global. Keep a text for ${lang}`;
