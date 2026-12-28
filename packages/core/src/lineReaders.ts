import { languages, type Lang } from './languages.js';
import { markupImports } from './markup/prepare.js';
import { resolveGlobalsInPlace, type GlobalsInPlaceDefinitions } from './globals/inPlace.js';
import { exportsOf, lineKey, type LineIdentity } from './removedLines.js';

type Part = 'main' | 'secondary';
type Cell = Record<Part, string>;

/** One consistent state of the published files: what is out now, or what a publish makes of it. */
export interface LineView {
  hashes: Iterable<number>;
  /** The tooltip an alias shows, or the number itself. */
  canonical: (hash: number) => number;
  /** The text a tooltip has in a language; none when it is missing or published in English. */
  cell: (hash: number, lang: Lang) => Cell | undefined;
  definitions: GlobalsInPlaceDefinitions;
}
/** A line with its last text per language, so that a line that is already gone is still found. */
export type Line = LineIdentity & { text?: Partial<Record<Lang, string>> };
export interface LineReaders {
  tooltips: number[];
  /** `kind/name`: a title and an export can have the same name. */
  shared: string[];
}

/** Which of `lines` a tooltip reads in one language, itself or through what it imports. */
function reader(view: Omit<LineView, 'hashes'>, lines: readonly Line[], lang: Lang) {
  const kinds = {
    exports: { ...view.definitions.exports },
    variables: { ...view.definitions.variables },
    titles: { ...view.definitions.titles },
  };
  const names = new Map<string, string>();
  const exported = new Map<string, string>();
  for (const line of lines) {
    if (line.kind === 'tooltip') {
      exported.set(`${line.hash}/${line.name}`, lineKey(line));
      continue;
    }
    names.set(`${line.kind}/${line.name}`, lineKey(line));
    const body = line.text?.[lang] ?? kinds[line.kind][line.name]?.[lang]?.body;
    kinds[line.kind][line.name] = { [lang]: { body: body || 'x' } };
  }
  const direct = (source: string) => {
    const found = new Set<string>();
    let text = source;
    if (names.size || source.includes('import '))
      try {
        text = resolveGlobalsInPlace(source, lang, {
          definitions: kinds,
          onRead: (kind, name) => {
            const key = names.get(`${kind}/${name}`);
            if (key) found.add(key);
          },
        });
      } catch {
        // A text that cannot be published is refused by the export; its reads so far count.
      }
    return { found, text };
  };
  const resolved = new Map<string, ReturnType<typeof direct>>();
  const cellOf = (hash: number, part: Part) => {
    const key = `${hash}/${part}`;
    let value = resolved.get(key);
    if (!value) {
      const cell = view.cell(hash, lang);
      value = direct(cell?.[part] ?? '');
      resolved.set(key, value);
    }
    return value;
  };
  /** `part` stays the one of the outermost reader, as in the readers of the files. */
  const follow = (
    { found, text }: ReturnType<typeof direct>,
    hash: number | undefined,
    part: Part,
    reads: Set<string>,
    visited: Set<string>,
  ) => {
    for (const key of found) reads.add(key);
    if (!text.includes('import ')) return;
    const other: Part = part === 'main' ? 'secondary' : 'main';
    for (const line of markupImports(text)) {
      const match = /^import ([A-z0-9 ]+?) from (\d+) *$/.exec(line);
      const target = match ? view.canonical(Number(match[2])) : hash;
      if (target === undefined || (!match && !line.startsWith('import self'))) continue;
      const name = match ? match[1]!.trim() : other;
      if (match) {
        const key = exported.get(`${target}/${name}`);
        if (key) reads.add(key);
      }
      const node = `${target}/${name}/${part}`;
      if (visited.has(node)) continue;
      visited.add(node);
      if (name === 'main' || name === 'secondary') {
        follow(cellOf(target, name), target, part, reads, visited);
        continue;
      }
      const body = exportsOf(view.cell(target, lang)?.[other])[name];
      if (body !== undefined) follow(direct(body), target, part, reads, visited);
    }
  };
  return {
    tooltip: (hash: number) => {
      const reads = new Set<string>();
      const cell = view.cell(hash, lang);
      if (!cell) return reads;
      follow(cellOf(hash, 'main'), hash, 'main', reads, new Set());
      if (cell.secondary !== cell.main)
        follow(cellOf(hash, 'secondary'), hash, 'secondary', reads, new Set());
      return reads;
    },
    shared: (body: string) => {
      const reads = new Set<string>();
      follow(direct(body), undefined, 'main', reads, new Set());
      return reads;
    },
  };
}

/** The lines that one tooltip, or only `body`, reads in one language: many questions, one view. */
export function linesReadBy(view: Omit<LineView, 'hashes'>, lines: readonly Line[]) {
  const byLanguage = new Map<Lang, ReturnType<typeof reader>>();
  return (hash: number, lang: Lang, body?: string): Set<string> => {
    if (!lines.length) return new Set();
    let found = byLanguage.get(lang);
    if (!found) byLanguage.set(lang, (found = reader(view, lines, lang)));
    return body === undefined ? found.tooltip(view.canonical(hash)) : found.shared(body);
  };
}

/**
 * Which tooltips and shared texts read which line, per language. Only text that is published in
 * that language counts: an English copy or a missing translation reads nothing in it.
 */
export function lineReaders(
  view: LineView,
  lines: readonly Line[],
  langs: readonly Lang[],
): Map<string, Partial<Record<Lang, LineReaders>>> {
  const result = new Map(
    lines.map((line) => [lineKey(line), {} as Partial<Record<Lang, LineReaders>>]),
  );
  if (!lines.length) return result;
  for (const lang of langs) {
    const find = reader(view, lines, lang);
    const add = (key: string) => (result.get(key)![lang] ??= { tooltips: [], shared: [] });
    for (const hash of view.hashes) {
      for (const key of find.tooltip(hash)) add(key).tooltips.push(hash);
    }
    for (const [kind, entries] of Object.entries(view.definitions))
      for (const [name, entry] of Object.entries(entries ?? {})) {
        const body = entry[lang]?.body;
        const self = lines.find((line) => line.kind === kind && line.name === name);
        // A line that is gone in English is only read through its own readers.
        if (!body || (self && !entry.en)) continue;
        for (const key of find.shared(body)) add(key).shared.push(`${kind}/${name}`);
      }
  }
  return result;
}

type Texts = Partial<Record<Lang, { text: string }>>;

/** Without `_`: it ends the name of a variable. */
const wordsOf = (text: string) => text.match(/[A-Za-z0-9]+/g) ?? [];
/**
 * What can put a word together out of parts: a comment within a line, the words of an import there
 * (the reader takes out the first place that has them), a hidden marker, a variable right beside a
 * word or another one, and a variable or a pair in an import.
 */
const joinsWords =
  /[^\n](?:\/\*|import )|[\uE000\uE001]|[A-Za-z0-9_]#|#\{[A-Za-z0-9]+\}[A-Za-z0-9_#]|^import [^\n]*[#{]/m;
/**
 * A tag with its target written out: that is no part of another name. A target with a comma is not
 * plain, because after a stray `<` some languages write its numbers without it.
 */
const plainTag = /<(?:title|link|pve|pvp) [^[\]<>\n]*\[[^[\]<>#{},\n]+\] \/>/g;
/** `<title`, or the start of it that a variable, a pair, or a symbol may complete. */
const mayBeTitle = /<(?:title|\w*(?:[<{}]|\/?#|\/?\s*(?:$|\/\/)))/m;
/**
 * Whether a text may read a title whose words are not in it: one with any bracket outside a plain
 * tag. A tag is on one line, but a variable can bring the text of another line into it. This takes
 * time that only grows with the length of the text.
 */
const mayBuildTitle = (text: string) =>
  (text.includes('var ') ? [text] : text.split('\n')).some(
    (part) => mayBeTitle.test(part) && part.replace(plainTag, '').includes('['),
  );

/** The lines by the first word of their name, so that a text looks up only what it can use. */
const byWord = new WeakMap<readonly Line[], Map<string, number[]>>();
function linesNamedIn<T extends Line>(texts: readonly string[], lines: readonly T[]): T[] {
  if (texts.some((text) => joinsWords.test(text))) return [...lines];
  let index = byWord.get(lines);
  if (!index) {
    byWord.set(lines, (index = new Map()));
    for (const [at, { name }] of lines.entries()) {
      const word = wordsOf(name)[0] ?? '';
      const same = index.get(word);
      if (same) same.push(at);
      else index.set(word, [at]);
    }
  }
  const words = new Set(['', ...texts.flatMap(wordsOf)]);
  const found = [...words].flatMap((word) => index.get(word) ?? []).sort((a, b) => a - b);
  if (!texts.some(mayBuildTitle)) return found.map((at) => lines[at]!);
  const named = new Set(found);
  return lines.filter(({ kind }, at) => kind === 'titles' || named.has(at));
}

/**
 * The lines that one text reads after an edit and did not read before, per language. A tooltip has
 * its `hash`; a shared text has none.
 */
export function newLineUses<T extends Line>(
  { hash, before, after }: { hash?: number; before: Texts | undefined; after: Texts },
  lines: readonly T[],
  canonical: (hash: number) => number,
): { line: T; lang: Lang }[] {
  if (!lines.length) return [];
  return languages.flatMap((lang) => {
    const text = after[lang]?.text;
    if (!text || text === before?.[lang]?.text) return [];
    const source = text.replace(/\r/g, '');
    if (!linesNamedIn([source], lines).length) return [];
    const earlier = (before?.[lang]?.text ?? '').replace(/\r/g, '');
    const named = linesNamedIn([source, earlier], lines).filter(
      (line) => line.kind !== 'tooltip' || line.hash !== hash,
    );
    const { shared } = reader(
      { canonical, cell: () => undefined, definitions: { exports: {}, variables: {}, titles: {} } },
      named,
      lang,
    );
    const now = shared(source);
    if (!now.size) return [];
    const old = shared(earlier);
    return named.flatMap((line) =>
      now.has(lineKey(line)) && !old.has(lineKey(line)) ? [{ line, lang }] : [],
    );
  });
}
