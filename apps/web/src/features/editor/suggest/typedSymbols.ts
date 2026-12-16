import { elementTagNames, lowerElementTags, type ElementTagName } from '@clarity/core';
import { EditorView } from '@codemirror/view';
import type { EditorState } from '@codemirror/state';
import { useDataStore, type EditorData } from '../../../stores/data';
import { loadManifestFacts } from '../../compendium/manifestFacts';

const elements: ReadonlySet<string> = new Set(elementTagNames);
// Hand-kept keyword fallback, only when the catalogue provides no element.
// Apply after grouping duplicate names so any data-derived element wins.
const keywordElements: Readonly<Record<string, ElementTagName>> = {
  radiant: 'solar',
  restoration: 'solar',
  blind: 'arc',
  'bolt charge': 'arc',
  devour: 'void',
  invisibility: 'void',
  suppression: 'void',
  weaken: 'void',
  sever: 'strand',
  threadling: 'strand',
  shatter: 'stasis',
  slow: 'stasis',
};
// Spellings the word-form rules cannot derive, by catalogue name.
const extraForms: Readonly<Record<string, string>> = {
  freeze: 'Frozen',
  suppression: 'Suppressed',
  overshield: 'Void Overshield',
  invisibility: 'Void Invisibility',
};
const categories = new Set([
  'verbs',
  'subclass-aspect',
  'subclass-fragment',
  'subclass-super',
  'subclass-grenade',
  'subclass-melee',
  'subclass-class',
]);
interface Name {
  name: string;
  canonical: string;
  icon: ElementTagName | null;
  /** The Keywords entries this spelling stands for. */
  keywords: number[];
}
interface Index {
  endings: Map<string, Name[]>;
  /** The same names by their first word, for a name that starts right after an icon. */
  starts: Map<string, Name[]>;
  longest: number;
}
/** Regular word forms only; full phrases remain intact, and no keyword names are hard-coded. */
function wordForms(name: string): string[] {
  const split = name.lastIndexOf(' ') + 1;
  const prefix = name.slice(0, split);
  let word = name.slice(split);
  if (word.endsWith('ied')) word = word.slice(0, -3) + 'y';
  else if (word.endsWith('ed')) word = word.slice(0, -2);
  // "-ling" is part of the noun (Threadling), not an inflection.
  else if (word.endsWith('ing') && !word.endsWith('ling')) word = word.slice(0, -3);
  else if (word.endsWith('ies')) word = word.slice(0, -3) + 'y';
  else if (word.endsWith('s') && !word.endsWith('ss')) word = word.slice(0, -1);
  const stem = word.endsWith('e') && !word.endsWith('ee') ? word.slice(0, -1) : word;
  return [
    ...new Set([
      name,
      prefix + word,
      prefix +
        (word.endsWith('y')
          ? word.slice(0, -1) + 'ies'
          : word + (/(s|x|z|ch|sh)$/.test(word) ? 'es' : 's')),
      prefix +
        (word.endsWith('y') ? word.slice(0, -1) + 'ied' : word + (word.endsWith('e') ? 'd' : 'ed')),
      prefix + stem + 'ing',
    ]),
  ];
}
function indexNames(data: EditorData | null): Index {
  const endings = new Map<string, Name[]>();
  const starts = new Map<string, Name[]>();
  let longest = 0;
  if (!data) return { endings, starts, longest };
  const facts = loadManifestFacts().items;
  const named = new Map<
    string,
    { canonical: string; icons: Set<ElementTagName>; keywords: number[]; hasElement: boolean }
  >();
  for (const item of Object.values(data.items)) {
    if (!categories.has(item.categoryId)) continue;
    const category = facts[item.hash]?.inventory?.plug?.plugCategoryIdentifier;
    const rawElement = category?.split('.')[1];
    const element = rawElement === 'prism' ? 'prismatic' : rawElement;
    // Lowered, an authored element tag (`<solar Name />`) reads as its icon, in its own place.
    const tooltip = lowerElementTags(data.bundle.tooltips[item.hash]?.text.en?.text ?? '');
    const descriptionElements = [
      ...item.inGameDescription.matchAll(/\[(Arc|Solar|Void|Stasis|Strand|Prismatic)\]/g),
    ].map((match) => match[1]!.toLowerCase());
    const candidate =
      element && elements.has(element)
        ? element
        : (tooltip.match(/<(kinetic|arc|solar|void|stasis|strand|prismatic)\/>/)?.[1] ??
          (new Set(descriptionElements).size === 1 ? descriptionElements[0] : null) ??
          null);
    const icon = candidate && elements.has(candidate) ? (candidate as ElementTagName) : null;
    const original = item.name.toLowerCase();
    const known = named.get(original) ?? {
      canonical: item.name,
      icons: new Set<ElementTagName>(),
      keywords: [],
      hasElement: false,
    };
    if (item.categoryId === 'verbs') known.keywords.push(item.hash);
    if (icon) known.icons.add(icon);
    // Multiple description elements are ambiguous data, not missing data.
    known.hasElement ||= Boolean(icon) || descriptionElements.length > 0;
    named.set(original, known);
  }
  const spellings = new Map<string, Name>();
  for (const [original, known] of named) {
    if (known.icons.size > 1) known.icons.delete('prismatic');
    const icon =
      known.icons.size === 1
        ? [...known.icons][0]!
        : !known.hasElement && known.keywords.length && Object.hasOwn(keywordElements, original)
          ? (keywordElements[original] ?? null)
          : null;
    const { canonical, keywords } = known;
    spellings.set(original, { name: original, canonical, icon, keywords });
  }
  // Exact catalogue names take precedence over generated forms. An ambiguous form has no element.
  for (const [original, known] of named) {
    const entry = spellings.get(original)!;
    if (!known.keywords.length || !entry.icon) continue;
    const extra = Object.hasOwn(extraForms, original) ? extraForms[original] : undefined;
    for (const name of [...wordForms(original), ...(extra ? [extra.toLowerCase()] : [])]) {
      if (named.has(name)) continue;
      const existing = spellings.get(name);
      // A generated form keeps its inflection ("slowed"), cased like the catalogue name ("Slowed").
      const canonical =
        extra?.toLowerCase() === name
          ? extra
          : [...name]
              .map((char, i) =>
                known.canonical[i]?.toLowerCase() === char ? known.canonical[i] : char,
              )
              .join('');
      spellings.set(name, {
        name,
        canonical,
        icon: existing ? null : entry.icon,
        keywords: [...(existing?.keywords ?? []), ...known.keywords],
      });
    }
  }
  for (const entry of spellings.values()) {
    const { name } = entry;
    const key = name.split(' ').at(-1)!;
    const entries = endings.get(key) ?? [];
    entries.push(entry);
    endings.set(
      key,
      entries.sort((a, b) => b.name.length - a.name.length),
    );
    const first = name.split(' ')[0]!;
    const leading = starts.get(first) ?? [];
    leading.push(entry);
    starts.set(
      first,
      leading.sort((a, b) => b.name.length - a.name.length),
    );
    longest = Math.max(longest, name.length);
  }
  return { endings, starts, longest };
}
let catalogue = useDataStore.getState().data;
let index = indexNames(catalogue);
// Catalogue loads, not keystrokes, build the index. No document or catalogue scan while typing.
useDataStore.subscribe(({ data }) => {
  if (data === catalogue) return;
  catalogue = data;
  index = indexNames(data);
});
export const longestSymbolName = () => index.longest;

/** The editor already configures a static language attribute. */
export function englishSymbols(state: EditorState): boolean {
  return !state
    .facet(EditorView.contentAttributes)
    .some((value) => typeof value !== 'function' && value.lang && value.lang !== 'en');
}

/** Whole subclass names ending at the caret, longest first. */
export function subclassSymbol(before: string, lastWord: string) {
  for (const entry of index.endings.get(lastWord.toLowerCase()) ?? []) {
    const start = before.length - entry.name.length;
    if (start < 0 || before.slice(start).toLowerCase() !== entry.name) continue;
    if (start > 0 && /[\p{L}\p{N}_<#$/{|]/u.test(before[start - 1]!)) continue;
    if (/\bnon-$/i.test(before.slice(0, start))) continue;
    return { icon: entry.icon, word: before.slice(start), canonical: entry.canonical };
  }
  return null;
}

/** The Keywords entries whose name, or a regular form of it, is exactly `text`. */
export function keywordsNamed(text: string): readonly number[] {
  const name = text.trim().toLowerCase();
  const entries = index.endings.get(name.split(' ').at(-1)!);
  return entries?.find((entry) => entry.name === name)?.keywords ?? [];
}

/**
 * The longest whole subclass name (Firesprite, Ionic Trace, Void Breaches) at the start of
 * `after`, with its element (null when the catalogue knows none). Null when no name starts there.
 */
export function subclassNameAt(after: string): { word: string; icon: string | null } | null {
  const first = /^[\p{L}\p{N}'’-]+/u.exec(after)?.[0];
  if (!first) return null;
  for (const entry of index.starts.get(first.toLowerCase()) ?? []) {
    const word = after.slice(0, entry.name.length);
    if (word.toLowerCase() !== entry.name) continue;
    if (/[\p{L}\p{N}_]/u.test(after.charAt(entry.name.length))) continue;
    return { word, icon: entry.icon };
  }
  return null;
}
