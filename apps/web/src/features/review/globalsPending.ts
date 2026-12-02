import {
  exportLegacy,
  globalTranslationExpired,
  hasRetiredNumberFallback,
  publishContentDigest,
  showcaseTooltipHash,
  globalsInPlaceDefinition,
  globalsInPlaceLibraryText,
  languages,
  isLegacyAliasStub,
  namedExportBlocks,
  resolveAlias,
  resolveGlobalsInPlace,
  rewriteGlobalRenames,
  rewriteTooltipGlobals,
  UnpublishedGlobal,
  usesEnglishFallback,
  withGlobalTranslationAge,
  withImportedGlobalsFallback,
  withPendingGlobalDeadlines,
  withWithdrawnExports,
  translationAge,
  translationMaxAge,
  type FallbackReview,
  type ExportWithdrawal,
  type GlobalRecord,
  type GlobalsInPlaceOptions,
  type GlobalsPending,
  type GlobalRename,
  type Lang,
  type LegacyEntry,
  type MarkupGlobals,
  type TranslationFallbackCause,
  type TranslationFallbackMode,
  type Tooltip,
} from '@clarity/core';
import { freezePublishedExport } from '@clarity/export';
import type { Bundle } from '../../services/bundle';
import { languageLabel } from '../../languageLabels';
import { categoryDisplay } from '../../services/categoryLabels';
import { formatDate } from '../../services/format/date';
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
    pending = data.bundle.globalsPending ?? [],
    fallbackChanges,
  }: {
    settled: ReadonlySet<string>;
    ahead: ReadonlySet<string>;
    /** Globals where only translations wait. */
    only: ReadonlySet<string>;
    pending?: GlobalsPending;
    fallbackChanges?: ReadonlyMap<string, FallbackChange[]>;
  },
): PendingTooltip[] {
  return pending.flatMap((pending) => {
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
      ...(only.has(pending.id) && !pending.withdrawal && unpublishable === undefined && !fallbackChanges?.has(pending.id)
        ? { translationOnly: true }
        : {}),
      isNew: pending.change === 'new',
      ...(ahead.has(pending.id)
        ? {}
        : { savedVersion: fallbackVersion(pending.digest, fallbackChanges?.get(pending.id)) }),
      ...(fallbackChanges?.has(pending.id) && { fallbackChanges: fallbackChanges.get(pending.id) }),
      ...(pending.withdrawal && { pendingWithdrawals: [{
        name: pending.name,
        ...pending.withdrawal,
      }] }),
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
    translated: Map<string, GlobalRecord>;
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
  const translated = new Map(bundle.globalsReviewTranslations?.map((entry) => [entry.id, entry]));
  const pending = new Map((bundle.globalsPending ?? []).map((entry) => [entry.id, entry]));
  const entries = bundle.globals?.entries ?? [];
  const saved = new Map(entries.map((entry) => [entry.id, entry]));
  for (const id of new Set([...saved.keys(), ...pending.keys()])) {
    const entry = saved.get(id);
    const change = pending.get(id);
    const publishedBodies = bundle.globalsReviewDefinitions?.[id];
    if (!change && entry?.tombstone && !bundle.translationFallbacks?.globalWithdrawals?.[id]) continue;
    const { kind, name } = change ?? entry!;
    const before: Definitions['titles'][string] = {};
    const after: Definitions['titles'][string] = {};
    for (const lang of languages) {
      const cell = change?.languages[lang];
      const current = entry && globalsInPlaceDefinition(
        entry.definitions, lang, bundle.translationFallbacks ? false : undefined,
      );
      const publishedTranslation = translated.get(id);
      const old = publishedTranslation
        ? (publishedTranslation.definitions[lang]?.body ?? null)
        : cell
        ? cell.beforeAvailable === false
          ? null
          : cell.before
        : publishedBodies
          ? (publishedBodies[lang] ?? null)
          : (current?.body ?? null);
      if (old !== null) before[lang] = { body: old };
      if (current) after[lang] = { body: current.body };
    }
    if (entry && !entry.tombstone) savedDefinitions.set(id, after);
    if (change && unpublishedName(change)) added[kind][name] = after;
    if (change?.change === 'new') continue;
    const published = change?.change === 'renamed' ? change.previousName : name;
    if (published !== undefined) live[kind][published] = before;
  }
  const next: Definitions = {
    variables: { ...live.variables, ...added.variables },
    titles: { ...live.titles, ...added.titles },
    exports: { ...live.exports, ...added.exports },
  };
  const store = { live, next, saved: savedDefinitions, translated };
  publishedStores.set(bundle, store);
  return store;
}

function reviewDefinitions(
  bundle: Bundle,
  side: 'live' | 'next',
  selected?: ReadonlySet<number>,
  evaluationAt?: number,
): GlobalsInPlaceOptions & { renames: readonly GlobalRename[] } {
  const published = publishedDefinitions(bundle);
  const fallbacks = bundle.translationFallbacks;
  const saved = bundle.globals?.entries ?? [];
  const choices = side === 'next' && selected
    ? bundle.globalsPending?.filter((entry) => !entry.refusal && selected.has(globalKey(entry.id))) ?? []
    : [];
  // The global row projects its release by itself. A reader selected alongside the first
  // English withdrawal can still use the published translation and make it survive.
  const firstWithdrawals = new Map(choices.flatMap(({ id, name, languages }) => {
    const prior = published.translated.get(id);
    return fallbacks && prior?.definitions.en && languages.en?.after === null
      ? [[id, { ...prior, name }] as const]
      : [];
  }));
  const bind = (options: GlobalsInPlaceOptions) => {
    if (!fallbacks) return options;
    const entries = [
      ...[...published.translated.values()].filter((entry) => !selected?.has(globalKey(entry.id))),
      ...saved.filter((entry) => selected?.has(globalKey(entry.id)) && !firstWithdrawals.has(entry.id)),
      ...firstWithdrawals.values(),
    ];
    const aged = withGlobalTranslationAge(
        options, entries,
        (id, lang) => Math.max(
          evaluationAt ?? 0,
          (lang !== 'en' ? fallbacks.globalLanes?.[id]?.[lang] : undefined) ??
            fallbacks.globals[id] ?? 0,
        ),
        (id) => fallbacks.globalWithdrawals?.[id]?.englishRevision,
      );
    return side === 'next' && evaluationAt !== undefined
      ? withPendingGlobalDeadlines(aged, entries, fallbacks.globalWithdrawals, evaluationAt)
      : aged;
  };
  if (side === 'live' || !selected)
    return { ...bind({ definitions: published[side] }), renames: [] };
  const renames = choices.flatMap(({ kind, name, change, previousName }) =>
    change === 'renamed' && previousName ? [{ kind, from: previousName, to: name }] : [],
  );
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
  for (const { id, kind, name, change, withdrawal, retainsTranslation } of choices)
    if (change === 'removed' && !withdrawal && !retainsTranslation && !firstWithdrawals.has(id))
      delete next[kind][name];

  for (const { id, kind, name, change, languages: cells, withdrawal, retainsTranslation } of choices) {
    const first = firstWithdrawals.get(id);
    if (first) {
      next[kind][name] = Object.fromEntries(
        Object.entries(first.definitions).flatMap(([lang, { body }]) =>
          lang === 'en' ? [] : [[lang, { body: renames.length ? rewriteGlobalRenames(body, renames) : body }]],
        ),
      );
      continue;
    }
    if (change === 'removed' && !withdrawal && !retainsTranslation) continue;
    const definition = {
      ...(withdrawal || retainsTranslation ? next[kind][name] : (published.saved.get(id) ?? next[kind][name])),
    };
    for (const lang of languages) {
      const cell = cells[lang];
      if (!cell) continue;
      if (cell.after === null || (!fallbacks && cell.afterAvailable === false)) delete definition[lang];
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
    if (unpublishedName(entry) && !Object.hasOwn(next[entry.kind], entry.name))
      unavailable[entry.kind].add(entry.name);
  return { ...bind({ definitions: next, unavailable }), renames };
}

/**
 * New (and renamed) globals that the chosen rows use and that are not chosen: nothing published
 * holds those names yet, so they publish together. Another pending change is never needed.
 */
export function neededGlobals(
  chosen: readonly PendingTooltip[],
  pending: readonly PendingTooltip[],
  data: EditorData,
  evaluationAt = Date.now(),
): { global: PendingTooltip; by: PendingTooltip }[] {
  const fresh = new Map(
    pending
      .filter(({ part }) => part?.pending && unpublishedName(part.pending))
      .map((entry) => [`${entry.part!.kind}:${entry.name}`, entry]),
  );
  if (!fresh.size) return [];
  const included = new Set(chosen);
  const selected = new Set(chosen.map(({ tooltip }) => tooltip.hash));
  const context = () => data.bundle.translationFallbacks
    ? reviewImportOptions(data, 'next', selected, evaluationAt)
    : { options: reviewDefinitions(data.bundle, 'next', selected), translationFallback: undefined };
  let { options, translationFallback } = context();
  const needed: { global: PendingTooltip; by: PendingTooltip }[] = [];
  for (const by of included) {
    if (by.inactiveChange === 'remove') continue;
    for (let found = true; found;) {
      found = false;
      // The publisher's own reading of the text, and its reason when a name is not published.
      const reason = refusalOf(by, options, translationFallback);
      const global = reason && fresh.get(`${reason.kind}:${reason.globalName}`);
      if (global && !included.has(global)) {
        included.add(global);
        selected.add(global.tooltip.hash);
        ({ options, translationFallback } = context());
        needed.push({ global, by });
        found = true;
      }
    }
  }
  return needed;
}

function refusalOf(
  { tooltip, part }: PendingTooltip,
  options: GlobalsInPlaceOptions,
  translationFallback?: TranslationFallbackMode,
) {
  if (tooltip.hash === showcaseTooltipHash) return;
  try {
    if (!part?.pending) exportLegacy([tooltip], 0, undefined, {}, {
      globalsInPlace: options,
      translationFallback,
      testNativeBaseEnhanced: !!translationFallback,
    });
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
  evaluationAt = Date.now(),
): { text: string; language: Lang } {
  const fallbacks = data?.bundle.translationFallbacks;
  const committed = tooltip && fallbacks?.tooltips[tooltip.hash];
  const ownFallback = fallbacks && lang !== 'en' &&
    (side === 'live' ? !!committed?.languages[lang]
      : tooltip && usesEnglishFallback(tooltip, lang, { evaluationAt }));
  const text = fallbacks
    ? (tooltip?.text[ownFallback ? 'en' : lang]?.text ?? '')
    : exportedText(tooltip, lang);
  if (!data?.bundle.globalsPending || !tooltip || tooltip.hash < 0 || tooltip.hash === showcaseTooltipHash)
    return { text, language: ownFallback ? 'en' : lang };
  const { options, translationFallback } = reviewImportOptions(
    data,
    side,
    selected,
    side === 'live'
      ? (lang !== 'en' ? committed?.laneEvaluatedAt?.[lang] : undefined) ??
        committed?.evaluatedAt ?? 0
      : evaluationAt,
  );
  try {
    const exported = exportLegacy(
      [tooltip],
      0,
      undefined,
      {},
      {
        globalsInPlace: options,
        preserveMarkupForPreview: true,
        translationFallback,
      },
    )[tooltip.hash];
    const cell = exported && !isLegacyAliasStub(exported) ? exported.editor[lang] : undefined;
    if (cell) return { text: cell.main, language: cell.englishFallback ? 'en' : lang };
  } catch {
    // Leave invalid source visible in Review so the author can fix it.
  }
  return { text, language: ownFallback ? 'en' : lang };
}

export const publishedText = (...args: Parameters<typeof publishedCell>) =>
  publishedCell(...args).text;

export interface FallbackChange {
  lang: Exclude<Lang, 'en'>;
  english: boolean;
  cause: TranslationFallbackCause;
}

export interface PendingWithdrawal {
  name: string;
  withdrawnAt: number;
  languages: readonly Exclude<Lang, 'en'>[];
}

export function withdrawalNotice({ name, withdrawnAt, languages }: PendingWithdrawal, now = Date.now()) {
  const deadline = withdrawnAt + translationMaxAge;
  const listed = new Intl.ListFormat('en').format(languages.map(languageLabel));
  if (now > deadline) return `${name} is pending removal. Publishing will switch the remaining ${listed} uses to English.`;
  const date = formatDate(
    deadline, { dateFormat: 'auto', timeDisplay: 'date', timeZone: 'UTC' }, { locale: 'en' },
  );
  return `${name} is pending removal in ${listed} until the uses are removed or the deadline passes on ${date} UTC.`;
}

export function namedWithdrawals(data: EditorData, hash: number): PendingWithdrawal[] {
  return Object.entries(data.bundle.translationFallbacks?.exportWithdrawals?.[hash] ?? {})
    .flatMap(([name, { withdrawnAt, retained }]) => {
      const languages = translatedLanguages.filter((lang) => retained[lang] !== undefined);
      return languages.length ? [{ name, withdrawnAt, languages }] : [];
    });
}

export function fallbackNotice({ lang, english, cause }: FallbackChange): string {
  const label = languageLabel(lang);
  if (!english) return `Publishing will restore the ${label} translation.`;
  if (cause === 'age')
    return `${label} is over 90 days behind. Publishing will replace it with English.`;
  if (cause === 'numbers')
    return `${label} uses a removed number. Publishing will replace it with English.`;
  return `${label} has an import or shared definition without a usable translation. Publishing will replace it with English.`;
}

export function fallbackVersion(digest: string, changes: readonly FallbackChange[] | undefined) {
  return changes?.length
    ? `${digest}|${changes.map(({ lang, english }) => `${lang}:${Number(english)}`).join(',')}`
    : digest;
}

const translatedLanguages = languages.filter((lang) => lang !== 'en');
type Fallbacks = Partial<Record<Exclude<Lang, 'en'>, TranslationFallbackCause>>;

function changesFrom(committed: Fallbacks = {}, candidate: Fallbacks = {}): FallbackChange[] {
  return translatedLanguages.flatMap((lang) => {
    const before = committed[lang], after = candidate[lang];
    if (!!before === !!after) return [];
    return [{ lang, english: !!after, cause: (after ?? before)! }];
  });
}

function tooltipFallbacks(
  tooltip: Tooltip,
  evaluationAt: number,
  { options, translationFallback }: ReturnType<typeof reviewImportOptions>,
): Fallbacks | undefined {
  if (!translatedLanguages.some((lang) => tooltip.text[lang])) return {};
  try {
    const entry = exportLegacy([tooltip], 0, undefined, {}, {
      globalsInPlace: options,
      translationFallback,
      testNativeBaseEnhanced: true,
    })[tooltip.hash];
    if (!entry || isLegacyAliasStub(entry)) return {};
    return Object.fromEntries(
      translatedLanguages.flatMap((lang) => {
        if (!entry.editor[lang]?.englishFallback) return [];
        const cause = hasRetiredNumberFallback(tooltip, lang)
          ? 'numbers'
          : usesEnglishFallback(tooltip, lang, { evaluationAt })
            ? 'age'
            : 'dependency';
        return [[lang, cause]];
      }),
    );
  } catch {
    // Review keeps the row's authored changes visible. The publisher checks invalid output.
    return undefined;
  }
}

export function tooltipFallbackChanges(
  data: EditorData,
  tooltip: Tooltip,
  evaluationAt: number,
  acknowledged?: readonly Exclude<Lang, 'en'>[],
) {
  const live = data.bundle.translationFallbacks;
  if (!live || !translatedLanguages.some((lang) => tooltip.text[lang])) return [];
  const options = reviewImportOptions(data, 'next', new Set([tooltip.hash]), evaluationAt);
  const candidate = tooltipFallbacks(tooltip, evaluationAt, options);
  const committed = live.tooltips[tooltip.hash]?.languages;
  const before = acknowledged
    ? Object.fromEntries(
        acknowledged.map((lang) => [lang, candidate?.[lang] ?? committed?.[lang] ?? 'age']),
      )
    : Object.fromEntries(
        Object.entries(committed ?? {}).filter(([lang]) => tooltip.text[lang as Lang]),
      );
  return candidate ? changesFrom(before, candidate) : [];
}

const globalFallbacks = (
  entry: GlobalRecord | undefined,
  at: (lang: Exclude<Lang, 'en'>) => number,
): Fallbacks =>
  !entry || entry.tombstone
    ? {}
    : Object.fromEntries(
        translatedLanguages.filter((lang) => globalTranslationExpired(entry, lang, at(lang)))
          .map((lang) => [lang, 'age']),
      );

/** Reuse the saved definition for flags-only rows that were unexpired when the bundle was built. */
export async function reviewGlobalsAt(data: EditorData, evaluationAt: number) {
  const { bundle } = data;
  const pending = new Map((bundle.globalsPending ?? []).map((row) => [row.id, row]));
  const changes = new Map<string, FallbackChange[]>();
  const live = bundle.translationFallbacks;
  if (!live) return { pending: [...pending.values()], changes };
  const published = publishedDefinitions(bundle).translated;
  await Promise.all((bundle.globals?.entries ?? []).map(async (entry) => {
    const before = published.get(entry.id);
    const committed = globalFallbacks(
      before, (lang) => live.globalLanes?.[entry.id]?.[lang] ?? live.globals[entry.id] ?? 0,
    );
    const candidate = globalFallbacks(entry, () => evaluationAt);
    const changed = changesFrom(
      Object.fromEntries(
        Object.entries(committed).filter(([lang]) => entry.definitions[lang as Lang]),
      ),
      candidate,
    );
    if (!changed.length) return;
    changes.set(entry.id, changed);
    const existing = pending.get(entry.id);
    const refresh = 'Refreshing the list of affected published tooltips.';
    if (existing) {
      const built = globalFallbacks(entry, () => Date.parse(bundle.generatedAt));
      if (changesFrom(built, candidate).length)
        pending.set(entry.id, { ...existing, refusal: refresh });
      return;
    }
    if (!before || entry.tombstone) return;
    const definitions = entry.definitions;
    pending.set(entry.id, {
      id: entry.id,
      kind: entry.kind,
      name: entry.name,
      change: 'changed',
      digest: await publishContentDigest(entry),
      languages: Object.fromEntries(languages.flatMap((lang) => {
        const definition = definitions[lang];
        if (!definition) return [];
        return [[lang, {
          before: before.definitions[lang]?.body ?? null,
          after: definition.body,
          beforeAvailable: !Object.hasOwn(committed, lang),
          afterAvailable: !Object.hasOwn(candidate, lang),
        }]];
      })),
      affected: [],
      refusal: refresh,
    });
  }));
  return { pending: [...pending.values()], changes };
}

/** Frozen with the chosen rows, including their shared definitions and numeric imports. */
export function reviewedFallbacks(
  data: EditorData,
  picked: readonly PendingTooltip[],
  evaluationAt: number,
): FallbackReview | undefined {
  if (!data.bundle.translationFallbacks) return;
  const selected = new Set(picked.map(({ tooltip }) => tooltip.hash));
  const options = reviewImportOptions(data, 'next', selected, evaluationAt);
  const globals = new Map((data.bundle.globals?.entries ?? []).map((entry) => [entry.id, entry]));
  const result: FallbackReview = { tooltips: {}, globals: {} };
  for (const { part, tooltip, inactiveChange } of picked) {
    if (inactiveChange === 'remove') continue;
    if (part?.pending) {
      const { id } = part.pending;
      const causes = globalFallbacks(globals.get(id), () => evaluationAt);
      const fallback = translatedLanguages.filter((lang) => !!causes[lang]);
      if (fallback.length) result.globals[id] = fallback;
    } else {
      const candidate = tooltipFallbacks(tooltip, evaluationAt, options);
      const fallback = translatedLanguages.filter((lang) => !!candidate?.[lang]);
      if (fallback.length) result.tooltips[tooltip.hash] = fallback;
    }
  }
  return result;
}

export function nextReviewFallbackDeadline(data: EditorData, evaluationAt: number): number {
  const state = data.bundle.translationFallbacks;
  if (!state) return Infinity;
  let next = Infinity;
  for (const { withdrawnAt, languages } of Object.values(state.globalWithdrawals ?? {}))
    if (languages.length && evaluationAt <= withdrawnAt + translationMaxAge)
      next = Math.min(next, withdrawnAt + translationMaxAge + 1);
  for (const entries of Object.values(state.exportWithdrawals ?? {}))
    for (const { withdrawnAt, retained } of Object.values(entries))
      if (Object.keys(retained).length && evaluationAt <= withdrawnAt + translationMaxAge)
        next = Math.min(next, withdrawnAt + translationMaxAge + 1);
  const collect = (
    english: string | undefined,
    source: string | undefined,
    successors: Readonly<Record<string, string>> | undefined,
  ) => {
    const age = translationAge(english, source, successors, evaluationAt);
    if (age && !age.expired) next = Math.min(next, age.deadline + 1);
  };
  for (const tooltip of Object.values(data.bundle.tooltips)) {
    if (!tooltip.englishSuccessors) continue;
    for (const lang of translatedLanguages)
      collect(tooltip.text.en?.updatedAt, tooltip.text[lang]?.sourceUpdatedAt, tooltip.englishSuccessors);
  }
  for (const global of [
    ...(data.bundle.globals?.entries ?? []),
    ...(data.bundle.globalsReviewTranslations ?? []),
  ]) {
    if (!global.englishSuccessors) continue;
    for (const lang of translatedLanguages)
      collect(global.definitions.en?.revision, global.definitions[lang]?.sourceRevision, global.englishSuccessors);
  }
  return next;
}

function reviewImportOptions(
  data: EditorData,
  side: 'live' | 'next',
  selected?: ReadonlySet<number>,
  evaluationAt = Date.now(),
) {
  const { renames, ...definitions } = reviewDefinitions(data.bundle, side, selected, evaluationAt);
  const fallbacks = data.bundle.translationFallbacks;
  const translationFallback: TranslationFallbackMode | undefined = fallbacks
    ? {
        evaluationAt,
        ...(side === 'live' && {
          own: (tooltip: Tooltip, lang: Lang) =>
            lang !== 'en' && !!fallbacks.tooltips[tooltip.hash]?.languages[lang],
        }),
      }
    : undefined;
  const { globalsReviewImports, globalsReviewImportCells } = data.bundle;
  const alias = (hash: number) => resolveAlias(hash, data.aliases);
  const draftFor = (hash: number) => {
    const target = alias(hash);
    if (side === 'next' && hash !== showcaseTooltipHash && target !== showcaseTooltipHash &&
        selected?.has(target))
      return data.bundle.tooltips[target];
  };
  const committed = fallbacks?.exportWithdrawals;
  const deadlineAt = side === 'next' ? evaluationAt : undefined;
  const canonical = (hash: number) =>
    draftFor(hash)?.hash ?? globalsReviewImports?.[hash]?.hash ?? alias(hash);
  const withdrawals = side === 'next' && committed
    ? Object.fromEntries(Object.entries(committed).map(([hash, entries]) => {
        const draft = draftFor(Number(hash));
        if (!draft) return [hash, entries];
        const restored = new Set([...namedExportBlocks(draft.text.en?.text ?? '')].map(({ name }) => name));
        return [hash, Object.fromEntries(Object.entries(entries).filter(([name]) => !restored.has(name)))];
      }))
    : committed;
  const options = withWithdrawnExports(definitions, withdrawals, canonical, deadlineAt);
  const projected = new Map<number, GlobalsInPlaceOptions | undefined>();
  let liveSources: Record<string, { editor: LegacyEntry['editor']; document?: Tooltip }> | undefined;
  const publishedDatabase = () => {
    if (liveSources) return liveSources;
    liveSources = {};
    for (const [id, editor] of Object.entries(globalsReviewImportCells ?? {})) {
      const document = globalsReviewImports?.[id];
      liveSources[id] = { editor, document };
      liveSources[document?.hash ?? id] ??= liveSources[id];
    }
    return liveSources;
  };
  // An import of a first withdrawal reads the old localized declaration, even when its
  // source is selected and the draft no longer contains that declaration.
  const projectFirstRemoval = (draft: Tooltip) => {
    const { hash } = draft;
    const snapshot = globalsReviewImportCells?.[hash] ? undefined : publishedDatabase()[hash];
    const published = globalsReviewImportCells?.[hash] ?? snapshot?.editor;
    const document = globalsReviewImports?.[hash] ?? snapshot?.document;
    const previousEnglish = document?.text.en?.text ?? published?.en?.main;
    if (!published || !previousEnglish?.includes('export ')) return;
    const candidateNames = new Set([...namedExportBlocks(draft.text.en?.text ?? '')].map(({ name }) => name));
    const first = new Map<string, ExportWithdrawal>();
    for (const { name } of namedExportBlocks(previousEnglish)) {
      if (name === 'main' || name === 'secondary' || candidateNames.has(name) ||
          Object.hasOwn(committed?.[hash] ?? {}, name)) continue;
      const retained: ExportWithdrawal['retained'] = {};
      for (const lang of translatedLanguages) {
        try {
          const parts = freezePublishedExport(hash, name, lang, published[lang], publishedDatabase);
          if (parts) retained[lang] = parts;
        } catch {
          // A partial preview bundle may omit a nested published import.
        }
      }
      first.set(name, { withdrawnAt: evaluationAt, retained });
    }
    if (first.size)
      return withWithdrawnExports(definitions, {
        [hash]: { ...withdrawals?.[hash], ...Object.fromEntries(first) },
      }, canonical, deadlineAt);
  };
  const forDraft = (draft: Tooltip) => {
    if (!fallbacks) return;
    if (!projected.has(draft.hash)) projected.set(draft.hash, projectFirstRemoval(draft));
    return projected.get(draft.hash);
  };
  const source = (
    hash: number,
  ): { document: Tooltip; draft?: boolean; options?: GlobalsInPlaceOptions } |
     { editor: LegacyEntry['editor']; authored?: () => Tooltip | undefined } | undefined => {
    if (hash === showcaseTooltipHash || alias(hash) === showcaseTooltipHash) return;
    const draft = draftFor(hash);
    if (draft) return { document: draft, draft: true, options: forDraft(draft) };
    const published = globalsReviewImports?.[hash];
    const editor = fallbacks && globalsReviewImportCells?.[hash];
    if (editor) return { editor, ...(published && { authored: () => published }) };
    if (published && published.hash !== showcaseTooltipHash)
      return { document: renames.length ? rewriteTooltipGlobals(published, renames) : published };
  };
  return {
    options: withImportedGlobalsFallback(fallbacks && side === 'next' ? {
      ...options,
      withdrawnExport(hash, name, lang) {
        const draft = draftFor(hash);
        return (draft && forDraft(draft)?.withdrawnExport?.(hash, name, lang)) ??
          options.withdrawnExport?.(hash, name, lang);
      },
    } : options, source, {
      preserveMarkupForPreview: true,
      translationFallback,
    }),
    translationFallback,
    source,
  };
}

/** A filled cell and its numeric imports use the same definitions and source selection. */
export function publishedGlobals(
  globals: MarkupGlobals,
  data: EditorData | null,
  lang: Lang,
  side: 'live' | 'next' = 'next',
  selected?: ReadonlySet<number>,
  hash?: number,
  evaluationAt = Date.now(),
): MarkupGlobals {
  if (!data?.bundle.globalsPending) return globals;
  const committed = data.bundle.translationFallbacks?.tooltips[hash ?? 0];
  const { options, source, translationFallback } = reviewImportOptions(
    data,
    side,
    selected,
    side === 'live'
      ? (lang !== 'en' ? committed?.laneEvaluatedAt?.[lang] : undefined) ??
        committed?.evaluatedAt ?? 0
      : evaluationAt,
  );
  const imports = new Map<number, string | undefined>();
  const read = (hash: number) => {
    if (!imports.has(hash)) {
      const input = source(hash);
      let text: string | undefined;
      try {
        const row =
          !options.importedCell &&
          input && 'document' in input &&
          exportLegacy(
            [input.document],
            0,
            undefined,
            {},
            {
              globalsInPlace: input.draft ? options : { ...options, unavailable: undefined },
              preserveMarkupForPreview: true,
              translationFallback,
            },
          )[input.document.hash];
        text = options.importedCell
          ? options.importedCell(hash, lang)?.main
          : input && 'editor' in input
          ? input.editor[lang]?.main
          : row && !isLegacyAliasStub(row) ? row.editor[lang]?.main : undefined;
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
