import {
  definesLine,
  exportLegacy,
  exportsOf,
  lineKey,
  linePast,
  showcaseTooltipHash,
  globalsInPlaceDefinition,
  globalsInPlaceLibraryText,
  languages,
  isLegacyAliasStub,
  resolveAlias,
  resolveGlobalsInPlace,
  returnedNames,
  rewriteGlobalRenames,
  rewriteTooltipGlobals,
  translationTooOld,
  UnpublishedGlobal,
  withImportedGlobalsFallback,
  withKeptDefinitions,
  withRemovedLines,
  withTranslationAge,
  type GlobalsInPlaceOptions,
  type GlobalsPending,
  type GlobalRename,
  type Lang,
  type MarkupGlobals,
  type RemovedLine,
  type Tooltip,
} from '@clarity/core';
import type { Bundle } from '../../services/bundle';
import { usesEnglishFallback } from '../../services/translationAge';
import { categoryDisplay } from '../../services/categoryLabels';
import type { EditorData } from '../../stores/data';
import { globalTypes, type GlobalKind } from '../globals/model';
import type { PendingTooltip } from './model';
import { exportedText } from './published';

export type PendingGlobal = GlobalsPending[number];

const keys = new Map<string, number>();
/**
 * Ticks and running publishes are kept by tooltip hash. A global has none: a negative number stands
 * in for it within this tab, and requests name it by its id.
 */
export function globalKey(id: string): number {
  let key = keys.get(id);
  if (key === undefined) keys.set(id, (key = -keys.size - 1));
  return key;
}

export const globalNoun = { variables: 'variable', titles: 'title', exports: 'export' } as const;
/** What a row shows where a tooltip shows its hash. */
export const rowIdentity = ({ tooltip, part, lane }: PendingTooltip): string =>
  lane ? lane.identity : part?.pending ? globalNoun[part.kind] : String(tooltip.hash);

/** Globals are listed with the items that have no category of their own. */
export const globalCategory = ({ categories }: EditorData) => ({
  category: 'Globals',
  categoryId: '~globals',
  categoryOrder: (categories.find(({ id }) => id === 'none') ?? categoryDisplay('none')).order,
});

/** One ordinary row per global whose saved definition is not the published one. */
export function globalEntries(
  data: EditorData,
  {
    settled,
    ahead,
    only,
  }: {
    settled: ReadonlySet<string>;
    ahead: ReadonlySet<string>;
    /** Globals where only translations wait. */
    only: ReadonlySet<string>;
  },
): PendingTooltip[] {
  return (data.bundle.globalsPending ?? []).flatMap((pending) => {
    if (settled.has(pending.id)) return [];
    const hash = globalKey(pending.id);
    const side = (which: 'before' | 'after') => {
      const source: Partial<Record<Lang, string>> = {};
      const tooltip: Tooltip = { hash, text: {}, associated: [] };
      for (const lang of languages) {
        const text = pending.languages[lang]?.[which];
        if (typeof text !== 'string') continue;
        source[lang] = text;
        tooltip.text[lang] = { text, updatedAt: '', updatedBy: '' };
      }
      return { source, tooltip };
    };
    const before = side('before');
    const after = side('after');
    const unpublishable =
      pending.refusal ??
      (ahead.has(pending.id)
        ? 'It was saved after this list was built. Refresh to review it.'
        : undefined);
    const entry: PendingTooltip = {
      tooltip: after.tooltip,
      name: pending.name,
      ...globalCategory(data),
      markerOnly: false,
      ...(only.has(pending.id) && unpublishable === undefined ? { translationOnly: true } : {}),
      isNew: pending.change === 'new',
      ...(ahead.has(pending.id) ? {} : { savedVersion: pending.digest }),
      ...(unpublishable === undefined ? {} : { unpublishable }),
    };
    entry.part = {
      kind: pending.kind,
      name: pending.name,
      published: {
        status: 'ready',
        tooltip: pending.change === 'new' ? null : before.tooltip,
      },
      source: { before: before.source, after: after.source },
      pending,
      ...(pending.change === 'removed' || pending.change === 'renamed'
        ? { change: pending.change }
        : {}),
    };
    return [entry];
  });
}

type Definition = Partial<Record<Lang, { body: string }>>;
type Definitions = Record<GlobalKind, Record<string, Definition>>;
const none = (): Definitions => ({
  variables: Object.create(null),
  titles: Object.create(null),
  exports: Object.create(null),
});
/** New and renamed globals: their names are not published yet. */
const unpublishedName = ({ change }: PendingGlobal) => change === 'new' || change === 'renamed';

const publishedStores = new WeakMap<
  Bundle,
  {
    live: Definitions;
    next: Definitions;
    saved: Map<string, Definition>;
  }
>();
/**
 * The globals as published (`live`), and with the names a tooltip can only use by publishing them
 * along (`next`). A language counts as it publishes: without a current translation it has none.
 */
function publishedDefinitions(bundle: Bundle) {
  const known = publishedStores.get(bundle);
  if (known) return known;
  const live = none();
  const added = none();
  const savedDefinitions = new Map<string, Definition>();
  const pending = new Map((bundle.globalsPending ?? []).map((entry) => [entry.id, entry]));
  const entries = bundle.globals?.entries ?? [];
  const saved = new Map(entries.map((entry) => [entry.id, entry]));
  for (const id of new Set([...saved.keys(), ...pending.keys()])) {
    const entry = saved.get(id);
    const change = pending.get(id);
    const publishedBodies = bundle.globalsReviewDefinitions?.[id];
    if (!change && entry?.tombstone) continue;
    const { kind, name } = change ?? entry!;
    const before: Definitions['titles'][string] = {};
    const after: Definitions['titles'][string] = {};
    for (const lang of languages) {
      const cell = change?.languages[lang];
      // With the translation age rule `expired` says which translations are too old (ageRule).
      const current = bundle.translationAge
        ? entry?.definitions[lang]
        : entry && globalsInPlaceDefinition(entry.definitions, lang);
      const old = cell
        ? cell.beforeAvailable === false
          ? null
          : cell.before
        : publishedBodies
          ? (publishedBodies[lang] ?? null)
          : change?.change === 'removed'
            ? // It lists every language that is out.
              null
            : (current?.body ?? null);
      if (old !== null) before[lang] = { body: old };
      if (current) after[lang] = { body: current.body };
    }
    if (entry && !entry.tombstone) savedDefinitions.set(id, after);
    if (change && unpublishedName(change)) added[kind][name] = after;
    if (change?.change === 'new') continue;
    const published = change?.previousName ?? (change?.change === 'renamed' ? undefined : name);
    if (published !== undefined) live[kind][published] = before;
  }
  const next: Definitions = {
    variables: { ...live.variables, ...added.variables },
    titles: { ...live.titles, ...added.titles },
    exports: { ...live.exports, ...added.exports },
  };
  const store = { live, next, saved: savedDefinitions };
  publishedStores.set(bundle, store);
  return store;
}

function reviewDefinitions(
  bundle: Bundle,
  side: 'live' | 'next',
  selected?: ReadonlySet<number>,
): GlobalsInPlaceOptions & { renames: readonly GlobalRename[] } {
  const published = publishedDefinitions(bundle);
  if (side === 'live' || !selected) return { definitions: published[side], renames: [] };
  const choices =
    bundle.globalsPending?.filter((entry) => !entry.refusal && selected.has(globalKey(entry.id))) ??
    [];
  const chosen = new Set(choices.map(({ id }) => id));
  const renames = [
    ...choices.flatMap(({ kind, name, change, previousName }) =>
      previousName && (change === 'renamed' || bundle.translationAge)
        ? [{ kind, from: previousName, to: name }]
        : [],
    ),
    ...returnedNames(
      bundle.translationAge?.removedLines ?? [],
      (bundle.globals?.entries ?? []).filter(({ id }) => chosen.has(id)),
    ),
  ];
  const next = none();
  for (const { kind } of globalTypes) {
    for (const [name, cells] of Object.entries(published.live[kind])) {
      next[kind][name] = renames.length
        ? Object.fromEntries(
            Object.entries(cells).map(([lang, { body }]) => [
              lang,
              { body: rewriteGlobalRenames(body, renames) },
            ]),
          )
        : cells;
    }
  }
  for (const { kind, from } of renames) delete next[kind][from];
  for (const { kind, name, previousName, change } of choices)
    if (change === 'removed') delete next[kind][previousName ?? name];

  for (const { id, kind, name, change, languages: cells } of choices) {
    if (change === 'removed') continue;
    const definition = { ...(published.saved.get(id) ?? next[kind][name]) };
    for (const lang of languages) {
      const cell = cells[lang];
      if (!cell) continue;
      if (cell.after === null || cell.afterAvailable === false) delete definition[lang];
      else definition[lang] = { body: cell.after };
    }
    next[kind][name] = definition;
  }
  const unavailable = {
    variables: new Set<string>(),
    titles: new Set<string>(),
    exports: new Set<string>(),
  };
  for (const entry of bundle.globalsPending ?? [])
    if (
      (unpublishedName(entry) || (entry.previousName && !chosen.has(entry.id))) &&
      !Object.hasOwn(next[entry.kind], entry.name)
    )
      unavailable[entry.kind].add(entry.name);
  return { definitions: next, unavailable, renames };
}

/**
 * New (and renamed) globals that the chosen rows use and that are not chosen: nothing published
 * holds those names yet, so they publish together. Another pending change is never needed.
 */
export function neededGlobals(
  chosen: readonly PendingTooltip[],
  pending: readonly PendingTooltip[],
  data: EditorData,
): { global: PendingTooltip; by: PendingTooltip }[] {
  const fresh = new Map(
    pending
      .filter(({ part }) => part?.pending && unpublishedName(part.pending))
      .map((entry) => [`${entry.part!.kind}:${entry.name}`, entry]),
  );
  if (!fresh.size) return [];
  const included = new Set(chosen);
  const selected = new Set(chosen.map(({ tooltip }) => tooltip.hash));
  let options = reviewDefinitions(data.bundle, 'next', selected);
  const needed: { global: PendingTooltip; by: PendingTooltip }[] = [];
  for (const by of included) {
    if (by.inactiveChange === 'remove') continue;
    for (let found = true; found;) {
      found = false;
      // The publisher's own reading of the text, and its reason when a name is not published.
      const reason = refusalOf(by, options);
      const global = reason && fresh.get(`${reason.kind}:${reason.globalName}`);
      if (global && !included.has(global)) {
        included.add(global);
        selected.add(global.tooltip.hash);
        options = reviewDefinitions(data.bundle, 'next', selected);
        needed.push({ global, by });
        found = true;
      }
    }
  }
  return needed;
}

function refusalOf({ tooltip, part }: PendingTooltip, options: GlobalsInPlaceOptions) {
  if (tooltip.hash === showcaseTooltipHash) return;
  try {
    if (!part?.pending) exportLegacy([tooltip], 0, undefined, {}, { globalsInPlace: options });
    else
      for (const lang of languages) {
        const text = tooltip.text[lang]?.text;
        if (text) resolveGlobalsInPlace(text, lang, options);
      }
  } catch (reason) {
    const cause = reason instanceof Error && part?.pending === undefined ? reason.cause : reason;
    if (cause instanceof UnpublishedGlobal) return cause;
  }
}

/**
 * A tooltip's text as it publishes in a language: its globals filled in as published, and English
 * as a whole where one of them has no current translation.
 */
export function publishedCell(
  data: EditorData | null,
  tooltip: Tooltip | null,
  lang: Lang,
  side: 'live' | 'next',
  selected?: ReadonlySet<number>,
  /** Whether this text is published now; otherwise it is what is out already. */
  judged = side === 'next',
): { text: string; language: Lang } {
  // Where the age rule is on, only the publisher's reading below says what is in English.
  const byAge = !!data?.bundle.translationAge;
  const text = byAge ? (tooltip?.text[lang]?.text ?? '') : exportedText(tooltip, lang);
  const language = !byAge && tooltip && usesEnglishFallback(tooltip, lang) ? 'en' : lang;
  if (!data?.bundle.globalsPending || !tooltip || tooltip.hash < 0 || tooltip.hash === showcaseTooltipHash)
    return { text, language };
  const { options, rule } = reviewImportOptions(data, side, selected);
  // What is out now cannot tell from its text that it is in English already.
  if (rule && !judged && data.bundle.translationAge!.english[tooltip.hash]?.includes(lang))
    return { ...publishedCell(data, tooltip, 'en', side, selected, judged), language: 'en' };
  const read = (document: Tooltip) => {
    const exported = exportLegacy(
      [document],
      0,
      undefined,
      {},
      {
        globalsInPlace: rule ? { ...options, translationAge: (hash, language) => rule(judged, hash, language) } : options,
        preserveMarkupForPreview: true,
      },
    )[document.hash];
    return exported && !isLegacyAliasStub(exported) ? exported.editor[lang] : undefined;
  };
  try {
    let cell = read(tooltip);
    // A block that ended with its line in English no longer needs anything.
    const released = cell?.englishFallback ? options.released?.(tooltip) : undefined;
    if (released && released !== tooltip) cell = read(released);
    if (cell) return { text: cell.main, language: cell.englishFallback ? 'en' : lang };
  } catch {
    // Leave invalid source visible in Review so the author can fix it.
  }
  return { text, language };
}

export const publishedText = (...args: Parameters<typeof publishedCell>) =>
  publishedCell(...args).text;

type ImportOptions = {
  options: GlobalsInPlaceOptions;
  source: (hash: number) => { document: Tooltip; draft?: boolean } | undefined;
  /** Only with the translation age rule. */
  rule?: ReturnType<typeof withTranslationAge>['rule'];
};
/** The last answer per side: with the age rule it reads every global, and Review asks per cell. */
const ageOptions = new WeakMap<
  EditorData,
  Partial<Record<'live' | 'next', { selected?: ReadonlySet<number>; value: ImportOptions }>>
>();

function reviewImportOptions(
  data: EditorData,
  side: 'live' | 'next',
  selected?: ReadonlySet<number>,
): ImportOptions {
  const known = ageOptions.get(data)?.[side];
  if (known && known.selected === selected) return known.value;
  const { renames, ...definitions } = reviewDefinitions(data.bundle, side, selected);
  const source = (hash: number) => {
    const canonical = resolveAlias(hash, data.aliases);
    if (hash === showcaseTooltipHash || canonical === showcaseTooltipHash) return;
    const published = data.bundle.globalsReviewImports?.[hash];
    const chosen = (target: number | undefined) =>
      side === 'next' && target !== undefined && selected?.has(target)
        ? data.bundle.tooltips[target]
        : undefined;
    // With the age rule a number moves only together with its new target.
    const draft =
      chosen(canonical) ?? (data.bundle.translationAge ? chosen(published?.hash) : undefined);
    if (draft) return { document: draft, draft: true };
    if (published && published.hash !== showcaseTooltipHash)
      return { document: renames.length ? rewriteTooltipGlobals(published, renames) : published };
  };
  if (!data.bundle.translationAge)
    return {
      options: withImportedGlobalsFallback(definitions, source, { preserveMarkupForPreview: true }),
      source,
    };
  const value = withAge(data, definitions, source, side, selected, renames);
  ageOptions.set(data, { ...ageOptions.get(data), [side]: { selected, value } });
  return value;
}

/** The publisher's own rule (core withTranslationAge), with what the bundle says is out now. */
function withAge(
  data: EditorData,
  definitions: GlobalsInPlaceOptions,
  source: ImportOptions['source'],
  side: 'live' | 'next',
  selected: ReadonlySet<number> | undefined,
  renames: Parameters<typeof rewriteGlobalRenames>[1],
): ImportOptions {
  const { removedLines, english, usableUntil } = data.bundle.translationAge!;
  const at = Date.now();
  // A kept line follows a new name as every published text does.
  const lines = (
    side === 'live' ? removedLines : linesAfter(data, removedLines, selected, at)
  ).map((line) => ({
    ...line,
    kept: Object.fromEntries(
      Object.entries(line.kept).map(([lang, body]) => [lang, rewriteGlobalRenames(body, renames)]),
    ),
  }));
  const tooOld = new Set<string>();
  const pending = new Map((data.bundle.globalsPending ?? []).map((entry) => [entry.id, entry]));
  for (const { id, kind, name, definitions } of data.bundle.globals?.entries ?? []) {
    const change = pending.get(id);
    // A selected global is judged by its saved dates. Any other one, and one that English removes,
    // by the published dates.
    const chosen =
      side === 'next' && change && !removesEnglish(change) && selected?.has(globalKey(id));
    for (const lang of languages) {
      if (lang === 'en') continue;
      const until = usableUntil[id]?.[lang];
      if (
        chosen
          ? translationTooOld(definitions.en, definitions[lang]?.sourceUpdatedAt, at)
          : until && at > Date.parse(until)
      )
        tooOld.add(`${kind}/${chosen ? name : (change?.previousName ?? name)}/${lang}`);
    }
  }
  const read = (lines: readonly RemovedLine[]) => {
    const lined = (hash: number) => {
      const input = source(hash);
      return input && { ...input, document: withRemovedLines(input.document, lines) };
    };
    const { rule, complete, ...options } = withTranslationAge(
      {
        ...definitions,
        definitions: withKeptDefinitions(definitions.definitions, lines),
        released: (document) => withRemovedLines(document, lines),
      },
      {
        at,
        source: (hash) => {
          const input = lined(hash);
          return (
            input && {
              document: input.document,
              ...(!input.draft && {
                published: (lang: Lang) => !english[input.document.hash]?.includes(lang),
              }),
            }
          );
        },
        past: lines.filter((line) => linePast(line, at)),
        expired: (kind, name, lang) => tooOld.has(`${kind}/${name}/${lang}`),
        exportOptions: { preserveMarkupForPreview: true },
      },
    );
    return { options, source: lined, rule, complete };
  };
  let result = read(lines);
  if (side === 'live') return result;
  for (;;) {
    let ended = false;
    for (const [index, line] of lines.entries()) {
      if (line.kind !== 'tooltip') continue;
      const kept = Object.entries(line.kept).filter(([lang]) =>
        result.complete(line.hash, line.name, lang as Lang),
      );
      if (kept.length === Object.keys(line.kept).length) continue;
      lines[index] = { ...line, kept: Object.fromEntries(kept) };
      ended = true;
    }
    if (!ended) return result;
    result = read(lines);
  }
}

const removesEnglish = ({ change, languages: { en } }: PendingGlobal) =>
  change === 'removed' || (!!en?.before && en.after === null);

/** The removed lines once the selected rows are published: their own removals join. */
function linesAfter(
  { bundle }: EditorData,
  removed: readonly RemovedLine[],
  selected: ReadonlySet<number> | undefined,
  at: number,
): RemovedLine[] {
  const back = (bundle.globals?.entries ?? []).filter(
    ({ id, tombstone, definitions }) =>
      !tombstone && definitions.en && selected?.has(globalKey(id)),
  );
  /** English has the line again, so its removal is over. Another text can have taken its name. */
  const restored = (line: RemovedLine) => {
    if (line.kind === 'tooltip')
      return !!selected?.has(line.hash) && definesLine(bundle.tooltips[line.hash], line);
    return back.some(
      ({ id, kind, name }) => id === line.id || (kind === line.kind && name === line.name),
    );
  };
  const lines = removed.filter((line) => !restored(line));
  const tooOld = (id: string, lang: Lang) => {
    const until = bundle.translationAge!.usableUntil[id]?.[lang];
    return !!until && at > Date.parse(until);
  };
  if (!selected) return lines;
  // After 90 days a line ends with the publish of its source, or of a text that reads it now.
  const chosen = (id: string | number) => selected.has(typeof id === 'string' ? globalKey(id) : id);
  for (const [index, line] of lines.entries()) {
    if (!linePast(line, at)) continue;
    const readers = bundle.translationAge!.readers[lineKey(line)];
    const kept = Object.entries(line.kept).filter(
      ([lang]) =>
        !chosen(line.kind === 'tooltip' ? line.hash : line.id) &&
        !readers?.[lang as Lang]?.some(chosen),
    );
    lines[index] = { ...line, kept: Object.fromEntries(kept) };
  }
  const removedAt = new Date(at).toISOString();
  for (const entry of bundle.globalsPending ?? []) {
    const { id, kind, name, languages: cells } = entry;
    if (!removesEnglish(entry) || !selected.has(globalKey(id))) continue;
    const kept = Object.fromEntries(
      languages.flatMap((lang) =>
        lang !== 'en' && typeof cells[lang]?.before === 'string' && !tooOld(id, lang)
          ? [[lang, cells[lang].before]]
          : [],
      ),
    );
    lines.push({ kind, id, name, removedAt, kept });
  }
  for (const document of Object.values(bundle.globalsReviewImports ?? {})) {
    const draft = selected.has(document.hash) && bundle.tooltips[document.hash];
    if (!draft) continue;
    const now = exportsOf(draft.text.en?.text);
    for (const name of Object.keys(exportsOf(document.text.en?.text))) {
      const known = lines.some(
        (line) => line.kind === 'tooltip' && line.hash === document.hash && line.name === name,
      );
      if (known || Object.hasOwn(now, name)) continue;
      const kept: RemovedLine['kept'] = {};
      for (const lang of languages) {
        const body = lang !== 'en' && exportsOf(document.text[lang]?.text)[name];
        if (typeof body === 'string') kept[lang] = body;
      }
      lines.push({ kind: 'tooltip', hash: document.hash, name, removedAt, kept });
    }
  }
  return lines;
}

/** A filled cell and its numeric imports use the same definitions and source selection. */
export function publishedGlobals(
  globals: MarkupGlobals,
  data: EditorData | null,
  lang: Lang,
  side: 'live' | 'next' = 'next',
  selected?: ReadonlySet<number>,
): MarkupGlobals {
  if (!data?.bundle.globalsPending) return globals;
  const { options, source } = reviewImportOptions(data, side, selected);
  const imports = new Map<number, string | undefined>();
  const read = (hash: number) => {
    if (!imports.has(hash)) {
      const input = source(hash);
      let text: string | undefined;
      try {
        const row =
          input &&
          exportLegacy(
            [input.document],
            0,
            undefined,
            {},
            {
              globalsInPlace: input.draft ? options : { ...options, unavailable: undefined },
              preserveMarkupForPreview: true,
            },
          )[input.document.hash];
        text = row && !isLegacyAliasStub(row) ? row.editor[lang]?.main : undefined;
      } catch {
        // An unrenderable source remains unresolved in the preview.
      }
      imports.set(hash, text);
    }
    return imports.get(hash);
  };
  return {
    ...globals,
    lang,
    variables: globalsInPlaceLibraryText(2)!,
    titles: '',
    imports: new Proxy(
      {},
      {
        get: (_target, name) =>
          typeof name === 'string' && /^\d+$/.test(name) ? read(Number(name)) : undefined,
      },
    ),
  };
}
