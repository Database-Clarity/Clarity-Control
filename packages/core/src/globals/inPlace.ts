import type { Tooltip } from '../schemas.js';
import {
  exportLegacy,
  isLegacyAliasStub,
  translationMaxAge,
  type LegacyEntry,
} from '../exportLegacy.js';
import type { Lang } from '../languages.js';
import { lowerConsumerMarkup, variableReferences } from '../markup/braces.js';
import { markupCommentContext, removeMarkupComments } from '../markup/comments.js';
import { markupInlineRanges, parseLines } from '../markup/lines.js';
import { markupConditions, markupImports, prepareMarkup } from '../markup/prepare.js';
import { extractBlocks, extractVariables, namedExportBlocks } from '../markup/syntax.js';
import { globalReferenceSpans } from './references.js';
import type { MarkupGlobals } from '../markup/types.js';
import { globalEnglishRevision, type GlobalRecord } from './model.js';
import { translationAge, type TranslationFallbackMode } from '../translationAge.js';
import { withdrawalLane, type TranslationFallbacks } from '../translationFallbacks.js';
import { importsShowcase } from '../showcasePublication.js';
import { showcaseTooltipHash } from '../markup/showcase.js';

type Kind = GlobalRecord['kind'];
type Definition = { body: string; updatedAt?: string; sourceUpdatedAt?: string };
type LocalizedDefinition = Readonly<Partial<Record<Lang, Definition>>>;
export type GlobalsInPlaceDefinitions = Readonly<
  Partial<Record<Kind, Readonly<Record<string, LocalizedDefinition>>>>
>;
export interface GlobalsInPlaceOptions {
  definitions: GlobalsInPlaceDefinitions;
  unavailable?: Partial<Record<Kind, ReadonlySet<string>>>;
  importFallback?: (source: string, language: Lang) => MissingGlobalTranslation | undefined;
  translationExpired?: (kind: Kind, name: string, language: Lang) => boolean | undefined;
  projectExports?: (
    hash: number, language: Lang, text: string, part?: 'main' | 'secondary', hidden?: boolean,
  ) => string;
  withdrawnExport?: (hash: number, name: string, language: Lang) => 'retained' | 'retired' | undefined;
  withdrawnGlobal?: (kind: Kind, name: string) => boolean;
  forcedFallback?: (hash: number, language: Lang) => MissingGlobalTranslation | undefined;
  inspectImported?: (authored: string, language: Lang) => MissingGlobalTranslation | undefined;
}

export function withWithdrawnExports(
  options: GlobalsInPlaceOptions,
  withdrawals: TranslationFallbacks['exportWithdrawals'],
  canonical: (hash: number) => number,
  evaluationAt?: number,
): GlobalsInPlaceOptions {
  if (!withdrawals || !Object.keys(withdrawals).length) return options;
  return {
    ...options,
    projectExports(hash, lang, text, part = 'main', hidden = false) {
      if (lang === 'en') return text;
      const entries = withdrawals[hash];
      if (!entries) return text;
      const seen = new Set<string>();
      let out = '', at = 0;
      const blockFor = (name: string) => {
        const block = entries[name].retained[lang]?.[part];
        return hidden ? block?.replace(/^export (?:hidden )?/, 'export hidden ') : block;
      };
      for (const { from, to, name } of namedExportBlocks(text)) {
        if (!Object.hasOwn(entries, name)) continue;
        out += text.slice(at, from);
        if (!seen.has(name)) out += blockFor(name) ?? '';
        seen.add(name);
        at = to;
      }
      out += text.slice(at);
      for (const name of Object.keys(entries)) {
        const block = blockFor(name);
        if (block !== undefined && !seen.has(name)) out += `\n${block}`;
      }
      return out;
    },
    withdrawnExport(hash, name, lang) {
      if (lang === 'en') return;
      const entries = withdrawals[canonical(hash)];
      if (!entries || !Object.hasOwn(entries, name)) return;
      const { withdrawnAt, retained } = entries[name];
      const pending = evaluationAt === undefined ? undefined : { withdrawnAt, evaluationAt };
      return retained[lang] && withdrawalLane({ language: lang, pending }).availableToSelection
        ? 'retained'
        : 'retired';
    },
  };
}

export class MissingGlobalTranslation extends Error {
  constructor(
    readonly kind: Kind,
    readonly globalName: string,
    readonly language: Lang,
    readonly reason: 'missing' | 'stale',
    readonly sourceHash?: number,
  ) {
    super(`Add or update the translation for shared ${globalName}.`);
    this.name = 'MissingGlobalTranslation';
  }
}

export class UnpublishedGlobal extends Error {
  constructor(
    readonly kind: Kind,
    readonly globalName: string,
  ) {
    super(`Publish the shared change for ${globalName} first.`);
  }
}

/** Both readers can consume a tag even when a comment boundary crosses it. */
function* tagVariables(source: string) {
  if (!source.includes('#') || !source.includes('<')) return;
  const uncommented = removeMarkupComments(source);
  const local = extractVariables(uncommented);
  for (const text of new Set([uncommented, source.replace(/\r/g, '')])) {
    const comments = text === uncommented ? [] : markupCommentContext(text).comments;
    const open = /^<(?:link|title)\b/;
    const candidates = Array.from(
      text.matchAll(/<(?:link|title)\b[^\n]*?(?:\/>|$)/gm),
      (match) => ({
        start: match.index,
        tag: match[0],
      }),
    );
    for (const line of text.matchAll(/[^\n]+/g)) {
      if (!line[0].includes('#')) continue;
      for (const { from, to } of markupInlineRanges(line[0])) {
        const tag = line[0].slice(from, to);
        if (open.test(tag)) candidates.push({ start: line.index + from, tag });
      }
    }
    for (const { start, tag } of candidates) {
      const end = start + tag.length;
      if (comments.some(({ from, to }) => from <= start && to >= end)) continue;
      const literal =
        !comments.some(({ from, to }) => from < end && start < to) &&
        /^[^[\]\n]*\[[^[\]<>\n]*\] *\/>$/.test(tag);
      const destination = literal ? tag.indexOf('[') : tag.length;
      const wholeLink =
        literal && /^<link .* \[#(?:[A-Za-z0-9]+|\{[A-Za-z0-9]+\})\] *\/>$/.test(tag);
      for (const { name, from } of variableReferences(tag))
        if (!Object.hasOwn(local, name))
          yield {
            name,
            destination: from > destination,
            wholeLink: wholeLink && from > destination,
          };
    }
  }
}

const localInPlaceVariables = (source: string) => extractVariables(removeMarkupComments(source));

/** Make a shadowing local explicit before the proof's legacy libraries can override it. */
export function bindInPlaceLocalVariables(
  source: string,
  { definitions, unavailable }: GlobalsInPlaceOptions,
) {
  if (!source.includes('var ') || !source.includes('#')) return source;
  const local = localInPlaceVariables(source);
  if (!Object.keys(local).length) return source;
  const { comments } = markupCommentContext(source);
  let result = source;
  for (const { name, from, to } of variableReferences(source).reverse()) {
    if (
      !Object.hasOwn(local, name) ||
      (!Object.hasOwn(definitions.variables ?? {}, name) && !unavailable?.variables?.has(name)) ||
      comments.some((span) => span.from <= from && from < span.to)
    )
      continue;
    result = result.slice(0, from) + local[name] + result.slice(to);
  }
  return result;
}

export function inPlaceLabelVariable(
  source: string,
  shared: ReadonlySet<string>,
  target?: string,
): string | undefined {
  for (const { name, destination, wholeLink } of tagVariables(source))
    if (target === undefined ? !destination || (!wholeLink && shared.has(name)) : name === target)
      return name;
}

export function inPlaceLinkVariables(source: string): Set<string> {
  return new Set(
    [...tagVariables(source)].filter(({ wholeLink }) => wholeLink).map(({ name }) => name),
  );
}

export function plainInPlaceDestination(body: string, names: ReadonlySet<string>): boolean {
  return (
    !!body &&
    body.trim() === body &&
    !/[[\]<>\r\n]/.test(body) &&
    !variableReferences(body).some(({ name }) => names.has(name))
  );
}

/** Shared authored-content guard, independent of the selected translation or render preset. */
export function globalsInPlaceSaveIssue(
  source: string,
  titleNames?: ReadonlySet<string>,
): string | undefined {
  if (!source.includes('import ') && (!titleNames?.size || !source.includes('export ')))
    return undefined;
  const text = removeMarkupComments(source.replace(/\r/g, ''));
  if (importsShowcase(source)) return 'The Feature showcase cannot be imported.';
  if (
    /^import [A-z0-9 ]+? from 0*[123] *$/m.test(text) ||
    /^import (main|secondary) from global *$/m.test(text)
  )
    return 'Use a shared export by name or reference the shared variable or note directly.';
  if (
    titleNames?.size &&
    Object.values(extractBlocks(text, 'export')).some((body) =>
      globalReferenceSpans(body, 'titles').some(({ name }) => titleNames.has(name)),
    )
  )
    return 'Move the shared note outside the named export.';
}

/** Build resolver inputs from the saved catalogue, excluding withdrawn entries. */
export function globalsInPlaceDefinitions(
  entries: readonly GlobalRecord[],
): GlobalsInPlaceDefinitions {
  const result: Record<Kind, Record<string, LocalizedDefinition>> = {
    exports: Object.create(null),
    variables: Object.create(null),
    titles: Object.create(null),
  };
  for (const entry of entries)
    if (!entry.tombstone) result[entry.kind][entry.name] = entry.definitions;
  return result;
}

/** The migration uses each LIVE library's two stored parts, in reader precedence order. */
export function legacyGlobalsInPlaceDefinitions(
  perks: Readonly<
    Record<string, { editor?: Partial<Record<Lang, { main: string; secondary: string }>> }>
  >,
): GlobalsInPlaceDefinitions {
  const result: Record<Kind, Record<string, Partial<Record<Lang, Definition>>>> = {
    exports: Object.create(null),
    variables: Object.create(null),
    titles: Object.create(null),
  };
  for (const [hash, kind] of [
    [1, 'exports'],
    [2, 'variables'],
    [3, 'titles'],
  ] as const) {
    const editor = perks[hash]?.editor;
    if (!editor && hash !== 1) throw new Error(`Missing LIVE library ${hash}`);
    for (const [language, cell] of Object.entries(editor ?? {}))
      for (const source of [cell.main, cell.secondary]) {
        const text = source.replace(/\r/g, '');
        const bodies =
          kind === 'variables'
            ? extractVariables(text)
            : extractBlocks(text, kind === 'exports' ? 'export' : 'title');
        for (const [name, body] of Object.entries(bodies)) {
          const definitions = (result[kind][name] ??= {});
          definitions[language as Lang] = { body };
        }
      }
  }
  return result;
}

export function globalsInPlaceDefinition(
  entry: LocalizedDefinition,
  language: Lang,
  expired?: boolean,
): Definition | undefined {
  const english = entry.en;
  let selected = entry[language];
  if (
    language !== 'en' &&
    (expired ??
      (selected?.sourceUpdatedAt &&
        english?.updatedAt &&
        Date.parse(english.updatedAt) - Date.parse(selected.sourceUpdatedAt) > translationMaxAge))
  )
    selected = undefined;
  return selected;
}

export function globalTranslationExpired(
  entry: GlobalRecord,
  language: Lang,
  evaluationAt: number,
  withdrawnRevision?: string,
) {
  return (
    language !== 'en' &&
    translationAge(
      globalEnglishRevision(entry.definitions.en) ?? withdrawnRevision,
      entry.definitions[language]?.sourceRevision,
      entry.englishSuccessors,
      evaluationAt,
    )?.expired === true
  );
}

export function withGlobalTranslationAge(
  options: GlobalsInPlaceOptions,
  entries: readonly GlobalRecord[],
  evaluationAt: (id: string, language: Lang) => number | undefined,
  withdrawnRevision?: (id: string) => string | undefined,
): GlobalsInPlaceOptions {
  const records = new Map(
    entries
      .filter((entry) => !entry.tombstone)
      .map((entry) => [`${entry.kind}:${entry.name}`, entry]),
  );
  return {
    ...options,
    translationExpired(kind, name, language) {
      const entry = records.get(`${kind}:${name}`);
      const instant = entry && evaluationAt(entry.id, language);
      return entry !== undefined && instant !== undefined
        ? globalTranslationExpired(entry, language, instant, withdrawnRevision?.(entry.id))
        : undefined;
    },
  };
}

/** A selected reader evaluates the pending deadline without altering published definitions. */
export function withPendingGlobalDeadlines(
  options: GlobalsInPlaceOptions,
  entries: readonly GlobalRecord[],
  withdrawals: TranslationFallbacks['globalWithdrawals'],
  evaluationAt: number,
): GlobalsInPlaceOptions {
  if (!withdrawals) return options;
  const pending = new Map(
    entries.flatMap(({ id, kind, name, definitions }) => {
      const withdrawal = withdrawals[id];
      if (!withdrawal || definitions.en) return [];
      const expired = withdrawal.languages.filter((language) => !withdrawalLane({
        language, pending: { withdrawnAt: withdrawal.withdrawnAt, evaluationAt },
      }).availableToSelection);
      return expired.length ? [[`${kind}:${name}`, expired] as const] : [];
    }),
  );
  if (!pending.size) return options;
  const expired = (kind: Kind, name: string, lang: Lang) =>
    lang !== 'en' && !!pending.get(`${kind}:${name}`)?.includes(lang);
  const publishedImport = { ...options, translationExpired: expired };
  return {
    ...options,
    translationExpired: (kind, name, lang) =>
      expired(kind, name, lang) || options.translationExpired?.(kind, name, lang),
    inspectImported(text, lang) {
      try {
        resolveGlobalsInPlace(text, lang, publishedImport);
      } catch (error) {
        // The published cell already passed validation. Look only for this withdrawal.
        if (error instanceof MissingGlobalTranslation && expired(error.kind, error.globalName, lang))
          return error;
      }
    },
  };
}

/** Observe which shared note names the real markup resolver reads from a cell. */
export function effectiveSharedNotes(
  source: string,
  globals: MarkupGlobals,
  names: ReadonlySet<string>,
): string[] {
  if (!names.size) return [];
  const reads = new Set<string>();
  const titles = new Proxy(Object.create(null), {
    get(_target, key) {
      if (typeof key === 'string' && names.has(key)) reads.add(key);
      return undefined;
    },
  });
  const variants = new Set<string>();
  const observe = (type?: string) => {
    const { text } = prepareMarkup(source, { ...globals, type }, [], (condition) => {
      variants.add(condition);
    });
    parseLines(text, titles);
  };
  observe(globals.type);
  if (globals.type === undefined)
    for (const [keyword, type] of markupConditions) if (variants.has(keyword)) observe(type);
  return [...reads];
}

function inPlaceVariableUses(text: string) {
  const refs = variableReferences(text);
  if (!refs.length) return refs;
  const comments =
    text.includes('//') || text.includes('/*') ? markupCommentContext(text).comments : [];
  return refs.filter(
    ({ name, from }) =>
      name !== 'e' && !comments.some((span) => span.from <= from && from < span.to),
  );
}

/** A shared read must have a source range the rename and withdrawal logic can track. */
export function inPlaceReferenceIssue(
  source: string,
  variables: ReadonlySet<string>,
  titles: ReadonlySet<string>,
): string | undefined {
  if (variables.size && source.includes('#')) {
    const locals = localInPlaceVariables(source);
    const tracked = new Set(globalReferenceSpans(source, 'variables').map(({ from }) => from));
    for (const { name, from } of inPlaceVariableUses(source))
      if (variables.has(name) && !Object.hasOwn(locals, name) && !tracked.has(from))
        return `Move #${name} out of the label, URL, or ambiguous markup so it can be tracked.`;
  }
  if (titles.size && source.includes('<') && source.includes('[')) {
    const globals = { variables: globalsInPlaceLibraryText(2)!, titles: '' };
    const local = extractBlocks(source.replace(/\r/g, ''), 'title');
    const reads = new Set(
      effectiveSharedNotes(lowerConsumerMarkup(source), globals, titles).filter(
        (name) => !Object.hasOwn(local, name),
      ),
    );
    if (!reads.size) return;
    // Neutralize each tracked occurrence and ask the reader whether a second, untracked
    // occurrence of the same note is still effective.
    let unchecked = source;
    for (const { name, from, to } of globalReferenceSpans(source, 'titles').reverse())
      if (reads.has(name)) unchecked = unchecked.slice(0, from) + '!' + unchecked.slice(to);
    const [name] = effectiveSharedNotes(lowerConsumerMarkup(unchecked), globals, reads);
    if (name) return `Use the standard title markup for ${name} so the note can be tracked.`;
  }
}

/** The legacy reader expands import lines before it removes block comments. */
export function protectCommentedGlobalImports(source: string): string {
  if (!source.includes('/*') || !source.includes('import ')) return source;
  const { comments } = markupCommentContext(source);
  return source.replace(
    /^import [A-z0-9 ]+? from (?:global|0*[123]) *$/gm,
    (line, offset: number) =>
      comments.some(({ from, to }) => from <= offset && offset < to) ? ` ${line}` : line,
  );
}

/** Resolve one selected language/part after number resolution, before lowering consumer markup. */
export function resolveGlobalsInPlace(
  source: string,
  language: Lang,
  { definitions, unavailable, translationExpired, withdrawnGlobal }: GlobalsInPlaceOptions,
): string {
  source = bindInPlaceLocalVariables(source, { definitions, unavailable });
  const requirePublished = (kind: Kind, name: string) => {
    if (unavailable?.[kind]?.has(name) && !Object.hasOwn(definitions[kind] ?? {}, name))
      throw new UnpublishedGlobal(kind, name);
  };
  const lookup = (kind: Kind, name: string, needed = true): string | undefined => {
    const entries = definitions[kind];
    if (!entries || !Object.hasOwn(entries, name)) return;
    const entry = entries[name];
    const selected = globalsInPlaceDefinition(
      entry,
      language,
      translationExpired?.(kind, name, language),
    );
    if (!selected && needed && language === 'en' && withdrawnGlobal?.(kind, name))
      throw new Error(`The English definition of ${name} was removed. Remove this use first.`);
    if (!selected && needed)
      throw new MissingGlobalTranslation(
        kind,
        name,
        language,
        entry[language] ? 'stale' : 'missing',
      );
    return selected?.body;
  };

  const active = new Set<string>();
  const expand = (text: string, authored: boolean): string =>
    protectCommentedGlobalImports(text).replace(
      /^import ([A-z0-9 ]+?) from global *$/gm,
      (_line, rawName: string) => {
        const name = rawName.trim();
        if (active.has(name)) throw new Error(`Remove the cycle in shared export ${name}.`);
        if (authored) requirePublished('exports', name);
        const body = lookup('exports', name);
        if (body === undefined) throw new Error(`Choose an existing shared export for ${name}.`);
        active.add(name);
        const expanded = expand(body, false);
        active.delete(name);
        return expanded;
      },
    );
  const fill = (text: string): string => {
    let result = '';
    let at = 0;
    for (const { name, from, to } of inPlaceVariableUses(text)) {
      const body = lookup('variables', name)?.trim();
      if (body === undefined) continue;
      result += text.slice(at, from) + (body === 'empty' ? '' : body);
      at = to;
    }
    return at ? result + text.slice(at) : text;
  };

  // The pending catalogue governs this authored cell, including its direct imports.
  // Once published text is inserted, resolve it only against the published catalogue.
  if (unavailable?.variables?.size)
    for (const { name } of inPlaceVariableUses(source)) requirePublished('variables', name);
  const expanded = source.includes('import ') ? expand(source, true) : source;
  const text = fill(expanded);
  const names = new Set(Object.keys(definitions.titles ?? {}));
  if ((!names.size && !unavailable?.titles?.size) || !source) return text;
  const variables = Object.keys(definitions.variables ?? {}).flatMap((name) => {
    const body = lookup('variables', name, false);
    return name !== 'e' && body !== undefined ? [`var ${name} = ${body.trim() || 'empty'}`] : [];
  });
  const noteBlock = (name: string, body: string) => `title ${name} (\n${body}\n)`;
  const titles = [...names].flatMap((name) => {
    const body = lookup('titles', name, false);
    return body === undefined ? [] : [noteBlock(name, body)];
  });
  const globals = {
    variables: lowerConsumerMarkup([globalsInPlaceLibraryText(2), ...variables].join('\n')),
    titles: lowerConsumerMarkup(titles.join('\n')),
    lang: language,
  };
  const local = extractBlocks(text.replace(/\r/g, ''), 'title');
  if (unavailable?.titles?.size)
    for (const name of effectiveSharedNotes(
      lowerConsumerMarkup(source),
      { ...globals, variables: globalsInPlaceLibraryText(2)! },
      unavailable.titles,
    ))
      if (!Object.hasOwn(local, name)) requirePublished('titles', name);
  const reads = effectiveSharedNotes(lowerConsumerMarkup(expanded), globals, names);
  const blocks = reads.flatMap((name) => {
    if (Object.hasOwn(local, name)) return [];
    const body = lookup('titles', name)!;
    // Previously each note was prepared independently, outside the cell's arrow and comment rules.
    const filled = removeMarkupComments(fill(body))
      .replace(/<enhanced\/>|#\{e\}|#e(?![A-Za-z0-9])/g, '🡅')
      .trim();
    return [noteBlock(name, filled)];
  });
  // A preceding note is outside the cell's later comments and open blocks.
  return blocks.length ? `${blocks.join('\n')}\n${text}` : text;
}

/** Keep the reserved library rows present for readers of the published format. */
export function globalsInPlaceLibraryText(hash: number): string | undefined {
  if (hash === 1 || hash === 3) return '';
  if (hash === 2) return 'var e = 🡅';
}

export function withImportedGlobalsFallback(
  options: GlobalsInPlaceOptions,
  source: (
    hash: number,
  ) =>
    | {
        document: Tooltip;
        draft?: boolean;
        options?: GlobalsInPlaceOptions;
        translationFallback?: TranslationFallbackMode;
      }
    | { editor: LegacyEntry['editor']; authored?: () => Tooltip | undefined }
    | undefined,
  exportOptions?: {
    preserveMarkupForPreview?: boolean;
    translationFallback?: TranslationFallbackMode;
    testNativeBaseEnhanced?: boolean;
  },
): GlobalsInPlaceOptions & {
  importedCell?: (hash: number, lang: Lang) => LegacyEntry['editor'][Lang];
} {
  const cache = new Map<
    string | number,
    {
      editor?: LegacyEntry['editor'];
      authored?: () => Tooltip | undefined;
      causes: Map<Lang, MissingGlobalTranslation>;
    }
  >();
  const active = new Set<string | number>();
  const armed = exportOptions?.translationFallback !== undefined;
  const inspect = (hash: number, lang?: Lang) => {
    const key = lang === undefined ? hash : `${hash}:${lang}`;
    const cached = cache.get(key);
    if (cached) return cached;
    // Let the consumer's import validation reject cycles. A partial cell must not be cached.
    if (active.has(key)) return;
    active.add(key);
    try {
      const input = hash === showcaseTooltipHash ? undefined : source(hash);
      const causes = new Map<Lang, MissingGlobalTranslation>();
      let editor = input && 'editor' in input ? input.editor : undefined;
      if (input && 'document' in input && input.document.hash !== showcaseTooltipHash) {
        const { document } = input;
        const sourceOptions =
          input.options ??
          (input.draft
            ? options
            : {
                definitions: options.definitions,
                translationExpired: options.translationExpired,
                projectExports: options.projectExports,
                withdrawnGlobal: options.withdrawnGlobal,
                forcedFallback: options.forcedFallback,
              });
        const tooltip =
          lang === undefined
            ? document
            : {
                ...document,
                text: {
                  ...(document.text.en && { en: document.text.en }),
                  ...(document.text[lang] && { [lang]: document.text[lang] }),
                },
              };
        const row = exportLegacy([tooltip], 0, undefined, {}, {
          ...exportOptions,
          translationFallback: input.translationFallback ?? exportOptions?.translationFallback,
          globalsInPlace: armed ? { ...sourceOptions, importFallback } : sourceOptions,
          onGlobalsFallback: (_hash, cause) => causes.set(cause.language, cause),
        })[document.hash];
        if (row && !isLegacyAliasStub(row)) editor = row.editor;
      }
      const inspected = { editor, causes, authored: input && 'editor' in input ? input.authored : undefined };
      cache.set(key, inspected);
      return inspected;
    } finally {
      active.delete(key);
    }
  };
  if (!armed) {
    // Before translation age, a numeric import inherited fallback through both cells.
    const inherited = (
      text: string,
      lang: Lang,
      visited: Set<number>,
    ): MissingGlobalTranslation | undefined => {
      for (const line of markupImports(text)) {
        const target = / from (\d+) *$/.exec(line)?.[1];
        if (!target || visited.has(Number(target))) continue;
        const hash = Number(target);
        visited.add(hash);
        const { editor, causes } = inspect(hash)!;
        const local = editor?.[lang];
        const cause =
          causes.get(lang) ??
          (local && !local.englishFallback
            ? inherited(`${local.main}\n${local.secondary}`, lang, visited)
            : undefined);
        if (cause) return cause;
      }
    };
    return {
      ...options,
      importFallback: (text, lang) =>
        text.includes('import ') ? inherited(text, lang, new Set()) : undefined,
    };
  }
  const inherited = (
    text: string,
    lang: Lang,
    visited: Set<string>,
    part: 'main' | 'secondary' = 'main',
  ): MissingGlobalTranslation | undefined => {
    for (const line of markupImports(text)) {
      const match = /^import ([A-z0-9 ]+?) from (\d+) *$/.exec(line);
      if (!match) continue;
      const [, importName, target] = match;
      const name = importName.trim();
      const importPart =
        name === 'main' || name === 'secondary' ? name : part === 'main' ? 'secondary' : 'main';
      const key = `${target}:${name}:${importPart}`;
      if (visited.has(key)) continue;
      visited.add(key);
      const hash = Number(target);
      const withdrawal = options.withdrawnExport?.(hash, name, lang);
      if (withdrawal === 'retired')
        return new MissingGlobalTranslation('exports', `${name} from ${hash}`, lang, 'stale', hash);
      const targetCell = inspect(hash, lang);
      if (!targetCell) continue;
      const { editor, causes, authored } = targetCell;
      const local = editor?.[lang];
      const cause = causes.get(lang);
      const read = (text: string) =>
        name === 'main' || name === 'secondary'
          ? text
          : extractBlocks(text, 'export')[name];
      const imported = local && (!local.englishFallback || withdrawal === 'retained')
        ? read(local[importPart])
        : undefined;
      if (cause && !(withdrawal === 'retained' && imported?.trim())) return cause;
      if (
        !imported?.trim() &&
        ((editor?.en && read(editor.en[importPart])?.trim()) ||
          (withdrawal === 'retained' && local?.englishFallback))
      )
        return new MissingGlobalTranslation(
          'exports',
          `${name} from ${hash}`,
          lang,
          local?.englishFallback ? 'stale' : 'missing',
          hash,
        );
      if (imported) {
        if (options.inspectImported && authored && local && !local.englishFallback) {
          // An independent older secondary has its own publication history.
          const text = importPart === 'secondary' && local.secondary !== local.main
            ? local.secondary
            : authored()?.text[lang]?.text;
          const original = text && read(text);
          const found = original && options.inspectImported(original, lang);
          if (found) return found;
        }
        const inheritedCause = inherited(imported, lang, visited, part);
        if (inheritedCause) return inheritedCause;
      }
    }
  };
  const importFallback: NonNullable<GlobalsInPlaceOptions['importFallback']> = (text, lang) =>
    text.includes('import ')
      ? (inherited(text, lang, new Set()) ?? inherited(text, lang, new Set(), 'secondary'))
      : undefined;
  return {
    ...options,
    importFallback,
    importedCell: (hash, lang) => inspect(hash, lang)?.editor?.[lang],
  };
}
