import {
  exportWithInactiveMoves,
  withoutEnglish,
  exportLegacy,
  globalPublishedSchema,
  activeAliases,
  composeGlobalRelease,
  effectiveSharedNotes,
  globalAggregateHash,
  globalReferenceSpans,
  globalsInPlaceDefinition,
  globalsInPlaceDefinitions,
  globalsInPlaceFenceSchema,
  globalsInPlaceLibraryText,
  globalsInPlacePath,
  globalsInPlaceSaveIssue,
  translationAgeEnabled,
  inPlaceLabelVariable,
  inPlaceLinkVariables,
  inPlaceReferenceIssue,
  plainInPlaceDestination,
  globalsReleasePaths,
  isLegacyAliasStub,
  isTextlessDescription,
  languages,
  type MissingGlobalTranslation,
  legacyEnhancedArrowGlobalId,
  legacyGlobalsInPlaceDefinitions,
  lowerConsumerMarkup,
  withImportedGlobalsFallback,
  withGlobalTranslationAge,
  globalTranslationExpired,
  publishableHashInput,
  protectCommentedGlobalImports,
  pushedSchema,
  reconcileGlobalStore,
  rewriteGlobalRenames as rewrite,
  rewriteTooltipGlobals as rewriteTooltip,
  resolveAlias,
  resolveGlobalsInPlace,
  stableStringify,
  UnpublishedGlobal,
  type Aliases,
  type GlobalRecord,
  type GlobalRename as Rename,
  type GlobalsInPlaceFence,
  type GlobalsInPlaceDefinitions,
  type GlobalsInPlaceOptions,
  type GlobalsPending,
  type GlobalStore,
  type PublishPayload,
  type InactiveMoves,
  type LegacyEntry,
  type LegacyCatalog,
  type Lang,
  type TranslationFallbackMode,
  type TranslationFallbacks,
  tooltipSchema,
  type Tooltip,
} from '../../packages/core/src/index.js';
import { provesInPlace, type LegacyInput } from '../../packages/export/src/index.js';
import { variableReferences } from '../../packages/core/src/markup/braces.js';
import { removeMarkupComments } from '../../packages/core/src/markup/comments.js';
import { markupImports } from '../../packages/core/src/markup/prepare.js';
import { showcaseTooltipHash } from '../../packages/core/src/markup/showcase.js';
import { extractBlocks, extractVariables } from '../../packages/core/src/markup/syntax.js';
import { createHash } from 'node:crypto';
import { ZodError } from 'zod';
import { type Tree } from './git.js';
import { GlobalsPublisher } from './globals.js';
import { unloweredEntry } from './consumerOutput.js';
import { pinProjectsDormantAssociations } from '../../packages/core/src/associationPublication.js';
import { ConsumerOutputRejected, type Publisher, type Receipt } from './publisher.js';
import { committedFallbacks, frozenOwnFallback } from './fallback.js';

export type AgePublication = { evaluationAt: number; state: TranslationFallbacks };

function languageLabel(lang: Lang) {
  const code = lang === 'zh-chs' ? 'zh-Hans' : lang === 'zh-cht' ? 'zh-Hant' : lang;
  return new Intl.DisplayNames('en', { type: 'language' }).of(code) ?? lang;
}

export function readerGlobals(
  options: GlobalsInPlaceOptions,
  store: GlobalStore,
  state: TranslationFallbacks,
  authored: number | TranslationFallbacks['tooltips'][string] | undefined,
  selected: ReadonlySet<string> = new Set(),
  selectedAt = 0,
) {
  return withGlobalTranslationAge(options, store.entries, (id, lang) => {
    const authoredAt =
      typeof authored === 'number'
        ? authored
        : ((lang === 'en' ? undefined : authored?.laneEvaluatedAt?.[lang]) ??
          authored?.evaluatedAt);
    const committed =
      (lang === 'en' ? undefined : state.globalLanes?.[id]?.[lang]) ?? state.globals[id];
    return Math.max(authoredAt ?? 0, selected.has(id) ? selectedAt : (committed ?? 0)) || undefined;
  });
}

export function globalsFence(pub: Publisher, tree: Tree): GlobalsInPlaceFence | undefined {
  if (!tree[globalsInPlacePath]) return undefined;
  const fence = globalsInPlaceFenceSchema.parse(pub.read(tree, globalsInPlacePath));
  if (fence.destination !== pub.options.liveBranch)
    throw new Error('The shared text migration belongs to another LIVE branch.');
  return fence;
}

export function activeGlobalsFence(pub: Publisher, tree: Tree) {
  const fence = globalsFence(pub, tree);
  if (!fence)
    throw new Error('Publication requires an active config/globals-in-place.json migration.');
  if (fence.state === 'active') return fence;
}

export function requireGlobalsMode(pub: Publisher, tree: Tree) {
  const fence = activeGlobalsFence(pub, tree);
  if (!fence) throw new Error('Publication is paused for the shared text migration.');
  return fence;
}

export function assertInPlaceRoots(hashes: readonly number[]) {
  if (hashes.some((hash) => globalsInPlaceLibraryText(hash) !== undefined))
    throw new Error('Publish shared definitions in Review → Globals.');
}

export function liveGlobalsInput(pub: Publisher, live: string): LegacyInput {
  const input = pub.read<LegacyInput>(pub.git.tree(live), 'liveDescriptions.json');
  if (!input?.perks || !input.databaseSettings) throw new Error('Invalid LIVE descriptions');
  return input;
}

function independentSecondary(cell: { main: string; secondary: string }) {
  return cell.secondary !== cell.main && cell.secondary.trim() !== 'import self';
}

export function historicalSecondaryUses(
  input: LegacyInput,
  definitions: GlobalsInPlaceDefinitions,
) {
  return Object.values(input.perks).flatMap((row) => {
    if (!('editor' in row) || globalsInPlaceLibraryText(row.hash) !== undefined) return [];
    return languages.flatMap((lang) => {
      const cell = row.editor[lang];
      if (!cell || !cell.secondary || !independentSecondary(cell)) return [];
      return (['variables', 'titles', 'exports'] as const).flatMap((kind) =>
        globalReferenceSpans(cell.secondary, kind).flatMap(({ name }) =>
          !(kind === 'variables' && name === 'e') && Object.hasOwn(definitions[kind] ?? {}, name)
            ? [{ hash: row.hash, lang, kind, name }]
            : [],
        ),
      );
    });
  });
}

export function assertInPlaceLibraries(input: LegacyInput) {
  for (const hash of [1, 2, 3]) {
    const row = input.perks[hash];
    if (
      !row ||
      row.hash !== hash ||
      !('editor' in row) ||
      (hash === 2 &&
        (row.editor.en?.main !== globalsInPlaceLibraryText(2) ||
          Object.values(row.editor).some(
            (cell) => cell?.main !== globalsInPlaceLibraryText(2) || cell.secondary !== '',
          ))) ||
      (hash !== 2 && Object.keys(row.editor).length !== 0)
    )
      throw new Error(`Invalid in-place LIVE library ${hash}`);
  }
}

export function migrateInPlace(input: LegacyInput): LegacyInput {
  const definitions = legacyGlobalsInPlaceDefinitions(
    input.perks as Parameters<typeof legacyGlobalsInPlaceDefinitions>[0],
  );
  const migrated = structuredClone(input);
  const variables = migrated.perks[2];
  if (!variables || !('editor' in variables)) throw new Error('Missing LIVE library 2');
  migrated.perks[1] ??= {
    hash: 1,
    name: '',
    type: variables.type,
    editor: {},
    uploadedBy: '',
    lastUpload: 0,
    updateTracker: { descriptions: {} },
    inLiveDatabase: false,
    uploadToLive: false,
  };
  for (const row of Object.values(migrated.perks)) {
    if (!('editor' in row)) continue;
    const sentinel = globalsInPlaceLibraryText(row.hash);
    if (sentinel === '') {
      row.editor = {};
      continue;
    }
    for (const lang of languages) {
      const cell = row.editor[lang];
      if (!cell) continue;
      if (sentinel !== undefined) row.editor[lang] = { main: sentinel, secondary: '' };
      else
        for (const part of ['main', 'secondary'] as const)
          try {
            cell[part] = resolveGlobalsInPlace(cell[part], lang, {
              definitions,
            });
          } catch (error) {
            throw new Error(`Tooltip ${row.name || row.hash} (${lang}): ${String(error)}`);
          }
    }
    if (sentinel && !row.editor.en) row.editor.en = { main: sentinel, secondary: '' };
  }
  assertInPlaceLibraries(migrated);
  const [refusal] = provesInPlace(input, migrated);
  if (refusal) throw new Error(refusal.message);
  return migrated;
}

function proofLibraries(live: LegacyInput, options: GlobalsInPlaceOptions, english?: Set<Lang>) {
  const rows = {} as LegacyInput['perks'];
  for (const [hash, kind] of [
    [1, 'exports'],
    [2, 'variables'],
    [3, 'titles'],
  ] as const) {
    const row = live.perks[hash];
    if (!row || !('editor' in row)) throw new Error(`Missing LIVE library ${hash}`);
    const editor: typeof row.editor = {};
    for (const lang of languages) {
      const lines = Object.entries(options.definitions[kind] ?? {}).flatMap(([name, entry]) => {
        if (kind === 'variables' && name === 'e') return [];
        const selected = globalsInPlaceDefinition(
          entry,
          english?.has(lang) ? 'en' : lang,
          options.translationExpired?.(kind, name, lang),
        );
        if (!selected) return [];
        const body = protectCommentedGlobalImports(selected.body);
        if (kind === 'variables') return [`var ${name} = ${body.trim() || 'empty'}`];
        return [`${kind === 'exports' ? 'export' : 'title'} ${name} (\n${body}\n)`];
      });
      if (hash === 2) lines.unshift(globalsInPlaceLibraryText(2)!);
      editor[lang] = { main: lowerConsumerMarkup(lines.join('\n')), secondary: '' };
    }
    rows[hash] = { ...row, editor };
  }
  return rows;
}

export function publicationReaders(...inputs: LegacyInput[]) {
  const parents = new Map<string, Set<string>>();
  const link = (from: string, to: string) => {
    if (!parents.has(to)) parents.set(to, new Set());
    parents.get(to)!.add(from);
  };
  const linkImports = (hash: string, text: string) => {
    if (!text.includes('import ')) return;
    for (const match of text.matchAll(/^import [A-z0-9 ]+? from (\d+) *\r?$/gm))
      link(hash, String(Number(match[1])));
  };
  for (const { perks } of inputs)
    for (const [hash, row] of Object.entries(perks)) {
      if ('aliasOf' in row) link(hash, String(row.aliasOf));
      else
        for (const { main, secondary } of Object.values(row.editor))
          for (const cell of [main, secondary]) linkImports(hash, cell);
    }
  return (roots: readonly number[], authored: readonly Tooltip[] = []) => {
    for (const document of authored)
      for (const { text } of Object.values(document.text))
        linkImports(String(document.hash), text);
    const affected = new Set(roots.map(String));
    for (const root of affected) for (const parent of parents.get(root) ?? []) affected.add(parent);
    return affected;
  };
}

function affectedRows(before: LegacyInput, after: LegacyInput, roots: readonly number[]) {
  return publicationReaders(before, after)(roots);
}

/** One prospective LIVE merge per representation, with identical non-global inputs. */
export function provePublication(
  pub: Publisher,
  tree: Tree,
  live: LegacyInput,
  documents: readonly Tooltip[],
  aliases: Aliases,
  moves: InactiveMoves,
  now: number,
  exported: Receipt['exported'],
  options: GlobalsInPlaceOptions,
  testNativeBaseEnhanced = false,
  translationFallback?: TranslationFallbackMode,
) {
  assertInPlaceLibraries(live);
  const hashes = documents.map(({ hash }) => hash);
  const publishedOnly = {
    definitions: options.definitions,
    translationExpired: options.translationExpired,
  };
  for (const entry of Object.values(exported)) {
    if (isLegacyAliasStub(entry)) continue;
    for (const [lang, cell] of Object.entries(entry.editor))
      for (const value of new Set([cell.main, cell.secondary]))
        if (
          resolveGlobalsInPlace(
            value,
            cell.englishFallback ? 'en' : (lang as Lang),
            publishedOnly,
          ) !== value
        )
          throw new Error(
            `Tooltip ${entry.name || entry.hash} (${lang}) still reads shared text after export.`,
          );
  }
  const raw = exportGlobalsProof(
    documents,
    now,
    pub.options.facts,
    aliases,
    moves,
    options,
    testNativeBaseEnhanced,
    translationFallback,
  );
  // `moves` adds the selected cleared removals to the stored ones.
  const allMoves = { ...pub.movesAt(tree), ...moves };
  const references = pinProjectsDormantAssociations(pub.read(tree, '.publisher/PIN'))
    ? documents
    : undefined;
  const merge = (entries: Receipt['exported']) => {
    try {
      return pub.mergePublicationPerks(
        tree,
        live.perks,
        entries,
        hashes,
        allMoves,
        live.perks,
        references,
      ) as LegacyInput['perks'];
    } catch (error) {
      throw new ConsumerOutputRejected(String(error));
    }
  };
  proveInPlaceInputs(
    live,
    { ...live, perks: merge(raw) },
    { ...live, perks: merge(exported) },
    options,
    hashes,
    translationFallback !== undefined,
  );
}

export function exportGlobalsProof(
  documents: readonly Tooltip[],
  now: number,
  facts: LegacyCatalog | undefined,
  aliases: Aliases,
  moves: InactiveMoves,
  globalsInPlace: GlobalsInPlaceOptions,
  testNativeBaseEnhanced = false,
  translationFallback?: TranslationFallbackMode,
) {
  return exportWithInactiveMoves(documents, now, facts, aliases, moves, {
    globalsInPlace,
    preserveGlobalReferencesForProof: true,
    testNativeBaseEnhanced,
    translationFallback,
  });
}

export function proveInPlaceInputs(
  live: LegacyInput,
  raw: LegacyInput,
  after: LegacyInput,
  options: GlobalsInPlaceOptions,
  hashes: readonly number[],
  describeWithdrawals = false,
) {
  const before = { ...raw, perks: { ...raw.perks, ...proofLibraries(live, options) } };
  assertInPlaceLibraries(after);
  const affected = affectedRows(before, after, hashes);
  const english = new Set<Lang>();
  const fallbacks = new Map<string, Set<Lang>>();
  const fallbackBefore = { ...after, perks: { ...after.perks } };
  // The English baseline needs the raw English cells of numeric import targets,
  // including targets that do not otherwise fall back.
  for (const hash of affected) {
    const localized = before.perks[hash];
    const filled = after.perks[hash];
    if (!localized || !filled || !('editor' in localized) || !('editor' in filled)) continue;
    const localizedEditor = { ...localized.editor };
    const fallbackEditor = { ...filled.editor, en: localized.editor.en };
    const flagged = new Set<Lang>();
    for (const lang of languages) {
      if (!filled.editor[lang]?.englishFallback) continue;
      english.add(lang);
      flagged.add(lang);
      localizedEditor[lang] = filled.editor[lang];
      fallbackEditor[lang] = localized.editor[lang];
    }
    if (flagged.size) {
      fallbacks.set(hash, flagged);
      before.perks[hash] = { ...localized, editor: localizedEditor };
    }
    fallbackBefore.perks[hash] = { ...filled, editor: fallbackEditor };
  }
  const prove = (baseline: LegacyInput, includes?: (hash: string, lang: Lang) => boolean) => {
    const failures = provesInPlace(
      baseline,
      after,
      affected,
      includes,
      describeWithdrawals ? live : undefined,
    );
    const [failure] = failures;
    if (!failure) return;
    if (!failure.withdrawal) throw new Error(failure.message);
    const { name, from } = failure.withdrawal;
    const uses = new Map<Lang, Set<string>>();
    for (const { hash, withdrawal } of failures) {
      if (withdrawal?.name !== name || withdrawal.from !== from) continue;
      const { language } = withdrawal;
      const readers = uses.get(language) ?? new Set<string>();
      readers.add(`#${hash}`);
      uses.set(language, readers);
    }
    const source = from === 'global' ? `global export ${name}` : `export ${name} from tooltip #${from}`;
    const readers = [...uses].map(
      ([lang, hashes]) => `${languageLabel(lang)} (${[...hashes].join(', ')})`,
    );
    throw new Error(
      `Cannot remove ${source} while it is still used in ${readers.join(' and ')}. Remove those uses and publish the updated tooltips first.`,
    );
  };
  if (!english.size) return prove(before);
  const aliasSource = (hash: string) => {
    const visited = new Set<string>();
    let row = after.perks[hash];
    while (row && 'aliasOf' in row && !visited.has(hash)) {
      visited.add(hash);
      hash = String(row.aliasOf);
      row = after.perks[hash];
    }
    return hash;
  };
  const fallsBack = (hash: string, lang: Lang) =>
    fallbacks.get(aliasSource(hash))?.has(lang) ?? false;
  prove(before, (hash, lang) => !fallsBack(hash, lang));
  Object.assign(fallbackBefore.perks, proofLibraries(live, options, english));
  prove(fallbackBefore, fallsBack);
}

export function sharedVariableLabelIssue(source: string, names: ReadonlySet<string>) {
  const name = inPlaceLabelVariable(source, names);
  if (name)
    return `Shared variables can't be used inside a title or link label: #${name}. Move it outside the tag.`;
}

function variableNames({ definitions, unavailable }: GlobalsInPlaceOptions) {
  return new Set([...Object.keys(definitions.variables ?? {}), ...(unavailable?.variables ?? [])]);
}

export function assertLinkVariableValues(
  source: string,
  context: string,
  variables: GlobalsInPlaceOptions['definitions']['variables'],
  names: ReadonlySet<string>,
) {
  for (const name of inPlaceLinkVariables(source))
    if (variables && Object.hasOwn(variables, name))
      for (const [lang, { body }] of Object.entries(variables[name]))
        if (!plainInPlaceDestination(body, names))
          throw new Error(
            `${context} uses #${name} as a link destination. Give ${name} a plain, single-line destination in ${lang} without brackets, tags, or shared variables.`,
          );
}

export function assertInPlaceDocuments(
  documents: readonly Tooltip[],
  options: GlobalsInPlaceOptions,
) {
  assertInPlaceRoots(documents.map(({ hash }) => hash));
  const titleNames = new Set([
    ...Object.keys(options.definitions.titles ?? {}),
    ...(options.unavailable?.titles ?? []),
  ]);
  const names = variableNames(options);
  const publishedNames = new Set(Object.keys(options.definitions.variables ?? {}));
  for (const tooltip of documents)
    for (const [lang, cell] of Object.entries(tooltip.text)) {
      const context = `Tooltip ${tooltip.custom?.name || tooltip.hash} (${lang})`;
      const issue =
        sharedVariableLabelIssue(cell.text, names) ??
        inPlaceReferenceIssue(cell.text, names, titleNames) ??
        globalsInPlaceSaveIssue(cell.text, titleNames);
      if (issue) throw new Error(`${context}: ${issue}`);
      assertLinkVariableValues(cell.text, context, options.definitions.variables, publishedNames);
    }
}

type Selection = NonNullable<PublishPayload['globals']>;
const refusalMessage = (error: unknown) =>
  error instanceof ZodError
    ? (error.issues[0]?.message ?? 'Invalid shared definition.')
    : error instanceof Error
      ? error.message
      : String(error);
const sha256 = (input: string) => createHash('sha256').update(input).digest('hex');
const definitionDigest = (entry: GlobalRecord) => sha256(stableStringify(entry));

export function inPlaceStores(pub: Publisher, tree: Tree) {
  const published = globalPublishedSchema.parse(
    pub.read(tree, globalsReleasePaths.published(pub.options.liveBranch)),
  );
  if (published.destination !== pub.options.liveBranch)
    throw new Error('Published global destination mismatch.');
  return { published, saved: new GlobalsPublisher(pub).store(tree) };
}

export function publishedGlobals(pub: Publisher, tree: Tree) {
  const { published, saved } = inPlaceStores(pub, tree);
  return releaseOptions(published.store, saved);
}

export function releaseOptions(published: GlobalStore, saved: GlobalStore): GlobalsInPlaceOptions {
  const definitions = globalsInPlaceDefinitions(published.entries);
  const unavailable = {
    exports: new Set<string>(),
    variables: new Set<string>(),
    titles: new Set<string>(),
  };
  for (const entry of saved.entries)
    if (!entry.tombstone && !Object.hasOwn(definitions[entry.kind] ?? {}, entry.name))
      unavailable[entry.kind].add(entry.name);
  return { definitions, unavailable };
}

export function authoredInPlaceOptions(
  pub: Publisher,
  tree: Tree,
  live: LegacyInput,
  plan: Pick<ReturnType<typeof planInPlaceRelease>, 'options' | 'rewritten'> & {
    age?: AgePublication;
  },
  documents: readonly Tooltip[],
  aliases: Aliases,
) {
  const drafts = new Map(documents.map((doc) => [doc.hash, doc]));
  return withImportedGlobalsFallback(
    plan.options,
    (hash) => {
      const canonical = resolveAlias(hash, aliases);
      const draft = drafts.get(canonical);
      if (draft) return { document: draft, draft: true };
      let row = live.perks[hash];
      if (!row) return;
      const published = 'aliasOf' in row ? row.aliasOf : hash;
      if (plan.age) {
        row = live.perks[published];
        return row && 'editor' in row ? { editor: row.editor } : undefined;
      }
      const document =
        plan.rewritten.get(published) ?? pub.read<Tooltip>(tree, `live/tooltips/${published}.json`);
      if (document) return { document };
    },
    plan.age && {
      translationFallback: { evaluationAt: plan.age.evaluationAt },
      testNativeBaseEnhanced: true,
    },
  );
}

export function assertScheduledGlobalNames(
  documents: readonly Tooltip[],
  plan: ReturnType<typeof planInPlaceRelease>,
) {
  for (const entry of plan.published.store.entries) {
    const retired = new Set(
      entry.nameHistory
        .map(({ name }) => name)
        .filter((name) => !Object.hasOwn(plan.options.definitions[entry.kind] ?? {}, name)),
    );
    if (!retired.size) continue;
    for (const tooltip of documents)
      for (const cell of Object.values(tooltip.text)) {
        const reference = globalReferenceSpans(cell.text, entry.kind).find(({ name }) =>
          retired.has(name),
        );
        if (reference)
          throw new Error(
            `Tooltip ${tooltip.hash} uses the former shared name ${reference.name}. Return the batch to draft and schedule it again with ${entry.name}.`,
          );
      }
  }
}

function renamesOf(published: GlobalStore, selected: readonly GlobalRecord[]): Rename[] {
  return selected.flatMap((entry) => {
    const previous = published.entries.find(({ id }) => id === entry.id);
    return previous && !previous.tombstone && previous.name !== entry.name && !entry.tombstone
      ? [{ kind: entry.kind, from: previous.name, to: entry.name }]
      : [];
  });
}

function rewriteEntries(entries: readonly GlobalRecord[], renames: readonly Rename[]) {
  return entries.map((entry) => {
    if (entry.tombstone) return entry;
    const copy = structuredClone(entry);
    const renamed = renames.find(({ kind, from }) => kind === copy.kind && from === copy.name);
    if (renamed) copy.name = renamed.to;
    for (const definition of Object.values(copy.definitions))
      definition.body = rewrite(definition.body, renames);
    return copy;
  });
}

function sourceIdentity(entry: GlobalRecord | undefined, ageArmed = false) {
  if (!entry || entry.tombstone) return null;
  return {
    name: entry.name,
    definitions: Object.fromEntries(
      Object.entries(entry.definitions).map(([lang, definition]) => [
        lang,
        [
          definition.body,
          globalsInPlaceDefinition(entry.definitions, lang as Lang, ageArmed ? false : undefined) !==
            undefined,
        ],
      ]),
    ),
  };
}

function pendingEntries(published: GlobalStore, saved: GlobalStore, ageArmed: boolean) {
  const renames = renamesOf(published, saved.entries);
  const normalized = rewriteEntries(published.entries, renames);
  return saved.entries.filter((entry) => {
    const old = published.entries.find(({ id }) => id === entry.id);
    if (old && old.name !== entry.name && !old.tombstone && !entry.tombstone) return true;
    return (
      stableStringify(sourceIdentity(normalized.find(({ id }) => id === entry.id), ageArmed)) !==
      stableStringify(sourceIdentity(entry, ageArmed))
    );
  });
}

function publishedDocuments(
  pub: Publisher,
  tree: Tree,
  live: LegacyInput,
  mode: 'required' | 'optional' | 'review' = 'required',
): Tooltip[] {
  const docs = new GlobalsPublisher(pub).documents(tree, 'live/tooltips', mode === 'review');
  return Object.entries(live.perks).flatMap(([hash, perk]) => {
    if (globalsInPlaceLibraryText(Number(hash)) !== undefined || !('editor' in perk)) return [];
    const doc = docs[hash];
    if (!doc) {
      if (mode === 'required') throw new Error(`Missing the published source for tooltip ${hash}.`);
      return [];
    }
    return isTextlessDescription(doc) ? [] : [doc];
  });
}

function withdrawsEnglish(entry: GlobalRecord, previous: GlobalRecord | undefined) {
  return !!entry.tombstone || (!!previous?.definitions.en && !entry.definitions.en);
}

export function assertHistoricalSecondaries(
  pub: Publisher,
  tree: Tree,
  live: LegacyInput,
  selected: readonly GlobalRecord[],
  language?: Lang,
  withdrawals?: ReadonlySet<string>,
  onWithdrawal?: (id: string, issue: string) => void,
) {
  if (
    !Object.values(live.perks).some(
      (row) =>
        'editor' in row &&
        Object.values(row.editor).some((cell) => cell.secondary && independentSecondary(cell)),
    )
  )
    return;
  const fence = globalsFence(pub, tree);
  if (!fence) return;
  const legacy = liveGlobalsInput(pub, fence.legacyLive);
  const definitions = legacyGlobalsInPlaceDefinitions(
    legacy.perks as Parameters<typeof legacyGlobalsInPlaceDefinitions>[0],
  );
  for (const { hash, lang, kind, name } of historicalSecondaryUses(legacy, definitions)) {
    if (language && lang !== language) continue;
    const row = live.perks[hash];
    const active = row && 'editor' in row ? row.editor[lang] : undefined;
    if (!active?.secondary || !independentSecondary(active)) continue;
    const entry = selected.find(
      (item) =>
        item.kind === kind &&
        (item.name === name || item.nameHistory.some((former) => former.name === name)),
    );
    if (!entry) continue;
    if (withdrawals?.has(entry.id)) {
      const issue = `Tooltip #${hash} still uses ${entry.name} in its older ${languageLabel(lang)} text. Remove that use and publish the updated tooltip first.`;
      if (onWithdrawal) onWithdrawal(entry.id, issue);
      else throw new Error(issue);
    } else {
      throw new Error(`Publish ${row.name || hash} first: its older text still uses ${entry.name}.`);
    }
  }
}

export function refillLanguage(
  current: LegacyEntry['editor'][Lang],
  approved: LegacyEntry['editor'][Lang],
) {
  if (!current || !approved || current.secondary === current.main) return approved;
  return { ...approved, secondary: current.secondary };
}

export function withdrawalIssue(
  selected: GlobalRecord,
  previous: GlobalRecord | undefined,
  saved: GlobalStore,
  published: GlobalStore,
  documents: readonly Tooltip[],
  live: LegacyInput,
  describeWithdrawals = false,
) {
  if (!previous || previous.tombstone) return;
  const names = new Set([selected.name, previous.name]);
  const empty = new Set<string>();
  const legacyArrow =
    selected.kind === 'variables' &&
    selected.name === 'e' &&
    selected.id === legacyEnhancedArrowGlobalId;
  const readsArrow = (text: string) =>
    variableReferences(removeMarkupComments(text)).some(({ name }) => name === 'e');
  if (legacyArrow) {
    for (const row of Object.values(live.perks)) {
      if (globalsInPlaceLibraryText(row.hash) !== undefined || !('editor' in row)) continue;
      const use = Object.entries(row.editor).find(
        ([, cell]) => readsArrow(cell.main) || readsArrow(cell.secondary),
      );
      if (use)
        return describeWithdrawals
          ? `Published tooltip #${row.hash} still uses e in ${languageLabel(use[0] as Lang)}. Remove that use first.`
          : `Published tooltip ${row.name || row.hash} still uses e.`;
    }
  }
  const reads = (text: string) =>
    (legacyArrow && readsArrow(text)) ||
    globalReferenceSpans(text, selected.kind).some(({ name }) => names.has(name)) ||
    !!inPlaceReferenceIssue(
      text,
      selected.kind === 'variables' ? names : empty,
      selected.kind === 'titles' ? names : empty,
    ) ||
    (selected.kind === 'titles' &&
      text.includes('<title') &&
      text.includes('#') &&
      effectiveSharedNotes(lowerConsumerMarkup(text), { variables: '', titles: '' }, names).length >
        0);
  const reader = documents.find((doc) => Object.values(doc.text).some((cell) => reads(cell.text)));
  if (reader) {
    if (!describeWithdrawals)
      return `Tooltip ${reader.custom?.name || reader.hash} still uses ${selected.name}.`;
    const uses = languages.flatMap((lang) => {
      const hashes = new Set(
        documents.flatMap(({ hash, text }) => {
          const cell = text[lang];
          return cell && reads(cell.text) ? [`#${hash}`] : [];
        }),
      );
      return hashes.size ? [`${languageLabel(lang)} (${[...hashes].join(', ')})`] : [];
    });
    return `Cannot remove ${selected.name} while it is still used in ${uses.join(' and ')}. Remove those uses first.`;
  }
  const dependency = [...saved.entries, ...published.entries].find(
    (entry) =>
      entry.id !== selected.id &&
      !entry.tombstone &&
      Object.values(entry.definitions).some((cell) => reads(cell.body)),
  );
  if (dependency) {
    if (!describeWithdrawals) return `${dependency.name} still uses ${selected.name}.`;
    const langs = languages.filter((lang) => {
      const definition = dependency.definitions[lang];
      return definition && reads(definition.body);
    });
    return `${dependency.name} still uses ${selected.name} in ${langs.map(languageLabel).join(' and ')}. Remove those uses first.`;
  }
}

function selectedRelease(
  pub: Publisher,
  tree: Tree,
  live: LegacyInput,
  selection: Selection,
  maintainer: boolean,
  testNativeBaseEnhanced = false,
  age?: AgePublication,
) {
  const { published, saved } = inPlaceStores(pub, tree);
  const atRoot = (options: GlobalsInPlaceOptions, store: GlobalStore) =>
    age ? readerGlobals(options, store, age.state, age.evaluationAt) : options;
  if (!selection.length)
    return {
      options: atRoot(releaseOptions(published.store, saved), published.store),
      published,
      refills: {},
      rewritten: new Map<number, Tooltip>(),
      age,
    };
  const previous = new Map(published.store.entries.map((entry) => [entry.id, entry]));
  const selected = selection.map(({ id, expected }) => {
    const entry = saved.entries.find((candidate) => candidate.id === id);
    if (!entry || definitionDigest(entry) !== expected)
      throw new Error(`Shared definition ${entry?.name || id} changed. Review it again.`);
    if (withdrawsEnglish(entry, previous.get(id)) && !maintainer)
      throw new Error(`Only a maintainer can publish the removal of ${entry.name}.`);
    return entry;
  });
  const withdrawals = selected.filter((entry) => withdrawsEnglish(entry, previous.get(entry.id)));
  const historical = new Map<string, string[]>();
  assertHistoricalSecondaries(
    pub,
    tree,
    live,
    selected,
    undefined,
    age ? new Set(withdrawals.map(({ id }) => id)) : undefined,
    age && ((id, issue) => {
      const uses = historical.get(id) ?? [];
      if (!uses.includes(issue)) uses.push(issue);
      historical.set(id, uses);
    }),
  );
  const liveDocs = publishedDocuments(pub, tree, live);
  const globals = new GlobalsPublisher(pub);
  const removalDocs = withdrawals.length
    ? [
        ...liveDocs,
        ...Object.values(globals.documents(tree, 'tooltips')),
        ...globals.upcoming(tree).flatMap(Object.values),
      ]
    : [];
  for (const entry of withdrawals) {
    const issue = withdrawalIssue(
      entry,
      previous.get(entry.id),
      saved,
      published.store,
      removalDocs,
      live,
      !!age,
    );
    const uses = historical.get(entry.id);
    if (uses) throw new Error([issue, ...uses].filter(Boolean).join(' '));
    if (issue) throw new Error(issue);
  }

  const renames = renamesOf(published.store, selected);
  const changedVariables = new Set<string>();
  const changedTitles = new Set<string>();
  for (const entry of selected) {
    const old = previous.get(entry.id);
    if (old && !old.tombstone && !entry.tombstone && old.name === entry.name) continue;
    const names =
      entry.kind === 'variables'
        ? changedVariables
        : entry.kind === 'titles'
          ? changedTitles
          : undefined;
    names?.add(entry.name);
    if (old && !old.tombstone) names?.add(old.name);
  }
  if (changedVariables.size || changedTitles.size) {
    const check = (source: string, context: string) => {
      const issue = inPlaceReferenceIssue(source, changedVariables, changedTitles);
      if (issue) throw new Error(`${context}: ${issue}`);
    };
    for (const doc of liveDocs)
      for (const [lang, { text }] of Object.entries(doc.text))
        check(text, `Tooltip ${doc.custom?.name || doc.hash} (${lang})`);
    for (const entry of published.store.entries)
      if (!entry.tombstone)
        for (const [lang, { body }] of Object.entries(entry.definitions))
          check(body, `${entry.name} (${lang})`);
  }
  for (const entry of selected) {
    const to = entry.name;
    const old = previous.get(entry.id);
    if (entry.tombstone || (old && !old.tombstone && old.name === to)) continue;
    const variable = entry.kind === 'variables';
    const rename = old && !old.tombstone;
    if (!variable && (entry.kind !== 'titles' || !rename)) continue;
    const name = new Set([to]);
    const conflicts = (source: string) => {
      if (variable && inPlaceLabelVariable(source, name, to) !== undefined) return true;
      if (!rename) return false;
      const text = removeMarkupComments(source);
      if (!text.includes(to)) return false;
      if (!variable)
        return (
          Object.hasOwn(extractBlocks(text, 'title'), to) ||
          globalReferenceSpans(source, 'titles').some(({ name }) => name === to)
        );
      return (
        Object.hasOwn(extractVariables(text), to) ||
        variableReferences(text).some(({ name }) => name === to)
      );
    };
    const reason = rename
      ? `already uses or declares ${to}. Choose a different name.`
      : `already uses #${to} inside a title or link. Choose a different name.`;
    for (const tooltip of liveDocs)
      for (const cell of Object.values(tooltip.text))
        if (conflicts(cell.text))
          throw new Error(`Tooltip ${tooltip.custom?.name || tooltip.hash} ${reason}`);
    // A neutral note rename does not rewrite LIVE. A former name can therefore still be a
    // generated local title in LIVE, even after every authored reference has been rewritten.
    const formerTitle =
      old?.kind === 'titles' &&
      old.nameHistory.some(({ name }) => name === to) &&
      !published.store.entries.some(
        (other) => other.kind === 'titles' && other.name === to && !other.tombstone,
      );
    const priorRename: Rename[] = [{ kind: 'titles', from: old?.name ?? '', to }];
    let priorOptions: GlobalsInPlaceOptions | undefined;
    const priorDocument = (hash: number) => {
      const row = live.perks[hash];
      const doc = liveDocs.find(
        (doc) => doc.hash === (row && 'aliasOf' in row ? row.aliasOf : hash),
      );
      if (doc) return rewriteTooltip(doc, priorRename);
    };
    for (const row of Object.values(live.perks)) {
      if (!('editor' in row)) continue;
      for (const lang of languages) {
        const cell = row.editor[lang];
        if (!cell || (!conflicts(cell.main) && !conflicts(cell.secondary))) continue;
        const doc = formerTitle && priorDocument(row.hash);
        if (doc && (!independentSecondary(cell) || !conflicts(cell.secondary))) {
          priorOptions ??= withImportedGlobalsFallback(
            {
              definitions: globalsInPlaceDefinitions(
                rewriteEntries(published.store.entries, priorRename),
              ),
            },
            (hash) => {
              const document = priorDocument(hash);
              if (document) return { document };
            },
          );
          try {
            const filled = exportLegacy(
              [doc],
              0,
              undefined,
              {},
              {
                globalsInPlace: priorOptions,
                testNativeBaseEnhanced,
              },
            )[doc.hash];
            if (!isLegacyAliasStub(filled) && filled.editor[lang]?.main === cell.main) continue;
          } catch {
            // A source that cannot be reproduced cannot establish where the LIVE title came from.
          }
        }
        if (formerTitle)
          throw new Error(
            `Tooltip ${row.name || row.hash} (${lang}) uses or declares ${to} in LIVE text that could not be reproduced from the published note. Republish the tooltip before renaming.`,
          );
        throw new Error(`Tooltip ${row.name || row.hash} ${reason}`);
      }
    }
    for (const publishedEntry of published.store.entries)
      if (
        !publishedEntry.tombstone &&
        Object.values(publishedEntry.definitions).some(({ body }) => conflicts(body))
      )
        throw new Error(`Shared definition ${publishedEntry.name} ${reason}`);
  }
  const beforeEntries = rewriteEntries(published.store.entries, renames);
  const before = reconcileGlobalStore(
    [
      ...published.store.aggregates,
      ...saved.aggregates.filter(
        (item) =>
          !published.store.aggregates.some((old) => old.document.hash === item.document.hash) &&
          selected.some((entry) => globalAggregateHash(entry.kind) === item.document.hash),
      ),
    ],
    beforeEntries,
  );
  const next = composeGlobalRelease(
    before,
    saved,
    selected.map(({ id }) => id),
  );
  const options = atRoot(releaseOptions(next, saved), next);
  const names = variableNames(options);
  const titleNames = new Set([
    ...Object.keys(options.definitions.titles ?? {}),
    ...(options.unavailable?.titles ?? []),
  ]);
  const publishedNames = new Set(Object.keys(options.definitions.variables ?? {}));
  for (const { kind, from } of renames) {
    if (kind === 'variables') names.add(from);
    if (kind === 'titles') titleNames.add(from);
  }
  const rewritten = new Map<number, Tooltip>();
  const updatedDocs = liveDocs.map((prior) => {
    const doc = renames.length ? rewriteTooltip(prior, renames) : prior;
    if (doc !== prior) rewritten.set(doc.hash, doc);
    return doc;
  });
  if (selected.some(({ kind }) => kind === 'variables')) {
    for (const tooltip of updatedDocs)
      for (const [lang, cell] of Object.entries(tooltip.text))
        assertLinkVariableValues(
          cell.text,
          `Tooltip ${tooltip.custom?.name || tooltip.hash} (${lang})`,
          options.definitions.variables,
          publishedNames,
        );
  }
  // A named export or note can also supply a link to published tooltips.
  for (const entry of next.entries)
    if (!entry.tombstone)
      for (const [lang, { body }] of Object.entries(entry.definitions))
        assertLinkVariableValues(
          body,
          `Shared definition ${entry.name} (${lang})`,
          options.definitions.variables,
          publishedNames,
        );
  for (const entry of selected) {
    if (entry.tombstone) continue;
    for (const [lang, { body }] of Object.entries(entry.definitions)) {
      const issue =
        sharedVariableLabelIssue(body, names) ?? inPlaceReferenceIssue(body, names, titleNames);
      if (issue) throw new Error(`${entry.name} (${lang}): ${issue}`);
      for (const kind of ['exports', 'variables', 'titles'] as const) {
        const unavailable = options.unavailable?.[kind];
        if (!unavailable?.size) continue;
        const reference = globalReferenceSpans(body, kind).find(({ name }) =>
          unavailable.has(name),
        );
        if (reference) throw new Error(`Publish the shared change for ${reference.name} first.`);
      }
    }
  }
  const publishedDocs = new Map(updatedDocs.map((doc) => [doc.hash, doc]));
  const source = (hash: number) => {
    const row = live.perks[hash];
    const document = publishedDocs.get(row && 'aliasOf' in row ? row.aliasOf : hash);
    if (document) return { document };
  };
  const oldOptions = withImportedGlobalsFallback(
    { definitions: globalsInPlaceDefinitions(before.entries) },
    source,
  );
  const publishedOptions = withImportedGlobalsFallback(
    { definitions: options.definitions },
    source,
  );
  const refills = refillPublishedDocuments(
    live,
    live,
    updatedDocs,
    oldOptions,
    publishedOptions,
    undefined,
    testNativeBaseEnhanced,
    age && {
      old: (doc) => {
        const context = readerGlobals(
          { definitions: globalsInPlaceDefinitions(before.entries) },
          before,
          age.state,
          age.state.tooltips[doc.hash],
        );
        return withImportedGlobalsFallback(
          context,
          (hash) => {
            const row = live.perks[hash];
            const target = row && 'aliasOf' in row ? live.perks[row.aliasOf] : row;
            return target && 'editor' in target ? { editor: target.editor } : undefined;
          },
          { translationFallback: { evaluationAt: age.evaluationAt } },
        );
      },
      next: (doc) => {
        const ids = new Set(selected.map(({ id }) => id));
        const contextFor = (hash: number) =>
          readerGlobals(
            { definitions: options.definitions },
            next,
            age.state,
            age.state.tooltips[hash],
            ids,
            age.evaluationAt,
          );
        return withImportedGlobalsFallback(
          contextFor(doc.hash),
          (hash) => {
            const result = source(hash);
            if (result)
              return {
                ...result,
                options: contextFor(result.document.hash),
                translationFallback: frozenOwnFallback(
                  age.state,
                  result.document.hash,
                  age.evaluationAt,
                ),
              };
          },
          { translationFallback: { evaluationAt: age.evaluationAt }, testNativeBaseEnhanced },
        );
      },
      policy: (doc) => frozenOwnFallback(age.state, doc.hash, age.evaluationAt),
    },
  );
  return { options, published: { ...published, store: next }, refills, rewritten, age };
}

export function refillPublishedDocuments(
  live: LegacyInput,
  withAuthoredRows: LegacyInput,
  documents: readonly Tooltip[],
  oldOptions: GlobalsInPlaceOptions,
  publishedOptions: GlobalsInPlaceOptions,
  language?: Lang,
  testNativeBaseEnhanced = false,
  contexts?: {
    old: (doc: Tooltip) => GlobalsInPlaceOptions;
    next: (doc: Tooltip) => GlobalsInPlaceOptions;
    policy: (doc: Tooltip) => TranslationFallbackMode;
    onGlobalsFallback?: (hash: number, cause: MissingGlobalTranslation) => void;
  },
) {
  const affected: Tooltip[] = [];
  const changedLanguages = new Map<number, Lang[]>();
  const refills: Receipt['exported'] = {};
  const expectedBefore = { ...live, perks: { ...live.perks } };
  for (const doc of documents) {
    const policy = contexts?.policy(doc);
    const previous = contexts?.old(doc) ?? oldOptions;
    const next = contexts?.next(doc) ?? publishedOptions;
    const old = exportLegacy(
      [doc],
      0,
      undefined,
      {},
      {
        globalsInPlace: previous,
        translationFallback: policy,
        testNativeBaseEnhanced,
      },
    )[doc.hash];
    const filled = exportLegacy(
      [doc],
      0,
      undefined,
      {},
      {
        globalsInPlace: next,
        translationFallback: policy,
        testNativeBaseEnhanced,
        onGlobalsFallback: contexts?.onGlobalsFallback,
      },
    )[doc.hash];
    if (
      isLegacyAliasStub(old) ||
      isLegacyAliasStub(filled) ||
      stableStringify(old.editor) === stableStringify(filled.editor)
    )
      continue;
    const perk = live.perks[doc.hash] as unknown as LegacyEntry;
    const changed = (language ? [language] : languages).filter(
      (lang) =>
        stableStringify(old.editor[lang] ?? null) !== stableStringify(filled.editor[lang] ?? null),
    );
    if (!changed.length) continue;
    affected.push(doc);
    changedLanguages.set(doc.hash, changed);
    const editor = { ...perk.editor };
    const beforeEditor = { ...perk.editor };
    for (const lang of changed) {
      editor[lang] = refillLanguage(perk.editor[lang], filled.editor[lang]);
      beforeEditor[lang] = refillLanguage(perk.editor[lang], old.editor[lang]);
    }
    expectedBefore.perks[doc.hash] = {
      ...live.perks[doc.hash],
      editor: beforeEditor,
    } as LegacyInput['perks'][string];
    refills[doc.hash] = { ...perk, editor };
  }
  if (affected.length) {
    const unlowered = unloweredEntry(refills);
    if (unlowered !== undefined)
      throw new Error(`The export of tooltip ${unlowered} still holds unlowered markup.`);
    const hashes = affected.map(({ hash }) => hash);
    const [drift] = provesInPlace(live, expectedBefore, affectedRows(live, expectedBefore, hashes));
    if (drift) throw new Error(drift.message);
    if (contexts) {
      const after = {
        ...withAuthoredRows,
        perks: { ...withAuthoredRows.perks, ...refills } as LegacyInput['perks'],
      };
      for (const doc of affected) {
        const context = contexts.next(doc);
        assertInPlaceDocuments([doc], context);
        const rawSource = exportGlobalsProof(
          [doc],
          0,
          undefined,
          {},
          {},
          context,
          testNativeBaseEnhanced,
          contexts.policy(doc),
        )[doc.hash];
        const existing = after.perks[doc.hash];
        if (!('editor' in existing) || isLegacyAliasStub(rawSource))
          throw new Error(`Missing shared text proof input for ${doc.hash}.`);
        const editor = { ...existing.editor };
        for (const lang of changedLanguages.get(doc.hash)!)
          editor[lang] = refillLanguage(existing.editor[lang], rawSource.editor[lang]);
        const raw = { ...after, perks: { ...after.perks, [doc.hash]: { ...existing, editor } } };
        proveInPlaceInputs(live, raw, after, context, [doc.hash], true);
      }
      return refills;
    }
    assertInPlaceDocuments(affected, publishedOptions);
    const raw = exportGlobalsProof(
      affected,
      0,
      undefined,
      {},
      {},
      publishedOptions,
      testNativeBaseEnhanced,
    );
    const rawPerks = { ...withAuthoredRows.perks };
    for (const { hash } of affected) {
      const existing = rawPerks[hash],
        source = raw[hash];
      if (!('editor' in existing) || isLegacyAliasStub(source))
        throw new Error(`Missing shared text proof input for ${hash}.`);
      const changed = changedLanguages.get(hash)!;
      const editor = { ...existing.editor };
      for (const lang of changed)
        editor[lang] = refillLanguage(existing.editor[lang], source.editor[lang]);
      rawPerks[hash] = { ...existing, editor };
    }
    proveInPlaceInputs(
      withAuthoredRows,
      { ...withAuthoredRows, perks: rawPerks },
      {
        ...withAuthoredRows,
        perks: { ...withAuthoredRows.perks, ...refills } as LegacyInput['perks'],
      },
      publishedOptions,
      hashes,
    );
  }
  return refills;
}

/** A source can gain or lose an importable translation without withdrawing its whole cell. */
export function importAvailabilityChanged(
  before: LegacyEntry['editor'][Lang],
  after: LegacyEntry['editor'][Lang],
  armed: boolean,
) {
  if (before?.englishFallback !== after?.englishFallback) return true;
  if (!armed) return false;
  if (!before || !after) return Boolean(before) !== Boolean(after);
  if (before.englishFallback) return false;
  return (['main', 'secondary'] as const).some((part) => {
    if (before[part] === after[part]) return false;
    if (Boolean(before[part].trim()) !== Boolean(after[part].trim())) return true;
    const names = (text: string) => Object.entries(extractBlocks(text, 'export'))
      .filter(([, body]) => body.trim())
      .map(([name]) => name)
      .sort();
    return stableStringify(names(before[part])) !== stableStringify(names(after[part]));
  });
}

/** Recompute published readers only where a changed source can alter their language. */
export function refillImportedTooltips(
  pub: Publisher,
  tree: Tree,
  plan: ReturnType<typeof planInPlaceRelease> & {
    live: LegacyInput;
    testNativeBaseEnhanced?: boolean;
  },
  documents: readonly Tooltip[],
  aliases: Aliases,
  exported: Receipt['exported'],
) {
  const withAuthoredRows = {
    ...plan.live,
    perks: { ...plan.live.perks, ...exported } as LegacyInput['perks'],
  };
  const roots = documents.flatMap(({ hash }) => {
    const previous = plan.live.perks[hash];
    const next = exported[hash];
    return previous &&
      'editor' in previous &&
      next &&
      !isLegacyAliasStub(next) &&
      languages.some(
        (lang) => importAvailabilityChanged(previous.editor[lang], next.editor[lang], !!plan.age),
      )
      ? [hash]
      : [];
  });
  if (plan.age)
    for (const [hash, entry] of Object.entries(exported)) {
      if (!isLegacyAliasStub(entry)) continue;
      const previous = plan.live.perks[hash];
      if (!previous || !('aliasOf' in previous) || previous.aliasOf !== entry.aliasOf)
        roots.push(Number(hash));
    }
  if (!roots.length) return;
  const published = publishedDocuments(pub, tree, plan.live, 'optional');
  const readers = publicationReaders(plan.live, withAuthoredRows);
  const importers = readers(roots, plan.age ? published : []);
  // English output can hide a different import in the published translation.
  for (const document of plan.age ? [] : published) {
    const row = plan.live.perks[document.hash];
    if (
      'editor' in row &&
      languages.some(
        (lang) =>
          row.editor[lang]?.englishFallback && document.text[lang]?.text.includes('import '),
      )
    )
      importers.add(String(document.hash));
  }
  const selected = new Set(documents.map(({ hash }) => hash));
  const snapshots = [...importers].flatMap((key) => {
    const hash = Number(key);
    const row = plan.live.perks[hash];
    if (selected.has(hash) || !row || !('editor' in row)) return [];
    const snapshot =
      plan.rewritten.get(hash) ?? pub.read<Tooltip>(tree, `live/tooltips/${hash}.json`);
    if (!snapshot) throw new Error(`Missing the published source for tooltip ${hash}.`);
    return isTextlessDescription(snapshot) ? [] : [snapshot];
  });
  if (!snapshots.length) return;
  const options = { definitions: plan.options.definitions };
  const before = authoredInPlaceOptions(pub, tree, plan.live, { ...plan, options }, [], {});
  const after = authoredInPlaceOptions(
    pub,
    tree,
    plan.live,
    { ...plan, options },
    documents,
    aliases,
  );
  const refillSources = new Map<string, number>();
  const refills = refillPublishedDocuments(
    plan.live,
    withAuthoredRows,
    snapshots,
    before,
    after,
    undefined,
    plan.testNativeBaseEnhanced,
    plan.age &&
      (() => {
        const { state, evaluationAt } = plan.age;
        const ids = new Set(plan.globals);
        const affected = new Map(snapshots.map((doc) => [doc.hash, doc]));
        const resolve = (input: LegacyInput, hash: number) => {
          const row = input.perks[hash];
          return row && 'aliasOf' in row ? row.aliasOf : hash;
        };
        const cell = (hash: number) => {
          const row = plan.live.perks[hash];
          return row && 'editor' in row ? { editor: row.editor } : undefined;
        };
        const contextFor = (hash: number) =>
          readerGlobals(
            options,
            plan.published.store,
            state,
            state.tooltips[hash],
            ids,
            evaluationAt,
          );
        const exportOptions = {
          translationFallback: { evaluationAt },
          testNativeBaseEnhanced: plan.testNativeBaseEnhanced,
        };
        return {
          old: (doc: Tooltip) =>
            withImportedGlobalsFallback(
              contextFor(doc.hash),
              (hash) => cell(resolve(plan.live, hash)),
              exportOptions,
            ),
          next: (doc: Tooltip) =>
            withImportedGlobalsFallback(
              contextFor(doc.hash),
              (hash) => {
                const canonical = resolveAlias(hash, aliases);
                const authored = exported[canonical];
                if (selected.has(canonical) && authored && !isLegacyAliasStub(authored))
                  return { editor: authored.editor };
                const target = resolve(withAuthoredRows, hash);
                const document = affected.get(target);
                return document
                  ? {
                      document,
                      options: contextFor(target),
                      translationFallback: frozenOwnFallback(state, target, evaluationAt),
                    }
                  : cell(target);
              },
              exportOptions,
            ),
          policy: (doc: Tooltip) => frozenOwnFallback(state, doc.hash, evaluationAt),
          onGlobalsFallback: (hash, { language, sourceHash }) => {
            if (sourceHash !== undefined) refillSources.set(`${hash}:${language}`, sourceHash);
          },
        };
      })(),
  );
  const live = { ...plan.live, perks: { ...plan.live.perks, ...refills } as LegacyInput['perks'] };
  if (plan.age && Object.keys(refills).length) {
    // The selection was reviewed against the old LIVE imports. A refill can make a selected
    // reader's translated cell import English through an unselected intermediate tooltip.
    const refilledReaders = readers(Object.keys(refills).map(Number), documents);
    const globalsInPlace = authoredInPlaceOptions(
      pub,
      tree,
      { ...withAuthoredRows, perks: { ...withAuthoredRows.perks, ...refills } as LegacyInput['perks'] },
      plan,
      documents,
      aliases,
    );
    for (const doc of documents) {
      if (!refilledReaders.has(String(doc.hash))) continue;
      const reviewed = exported[doc.hash];
      if (!reviewed || isLegacyAliasStub(reviewed)) continue;
      const causes = new Map<Lang, number>();
      const final = exportLegacy([doc], 0, undefined, {}, {
        globalsInPlace,
        translationFallback: plan.age,
        testNativeBaseEnhanced: plan.testNativeBaseEnhanced,
        onGlobalsFallback: (_hash, { language, sourceHash }) => {
          if (sourceHash !== undefined) causes.set(language, sourceHash);
        },
      })[doc.hash];
      if (!final || isLegacyAliasStub(final)) continue;
      const changed = languages.filter(
        (lang) => final.editor[lang]?.englishFallback && !reviewed.editor[lang]?.englishFallback,
      );
      if (!changed.length) continue;
      const label = (hash: number) => {
        const row = exported[hash];
        return row?.name ? `${row.name} (#${hash})` : `tooltip #${hash}`;
      };
      const sources = new Map<number, Lang[]>();
      // The resolver reports the import that failed. Follow it through any newly refilled
      // cells until the change can be attributed to a selected source.
      for (const lang of changed) {
        const visited = new Set<number>();
        let hash = causes.get(lang);
        while (hash !== undefined && !visited.has(hash)) {
          visited.add(hash);
          const canonical = resolveAlias(hash, aliases);
          if (canonical !== doc.hash && (roots.includes(hash) || roots.includes(canonical))) {
            sources.set(canonical, [...(sources.get(canonical) ?? []), lang]);
            break;
          }
          hash = refillSources.get(`${canonical}:${lang}`);
        }
      }
      const reader = label(doc.hash);
      const attributed = [...sources.values()].flat().length === changed.length;
      const first = attributed
        ? [...sources].map(([hash, langs]) =>
            sources.size === 1 ? label(hash) : `${label(hash)} (${langs.map(languageLabel).join(', ')})`,
          ).join(' and ')
        : 'the changed import sources separately';
      throw new Error(
        `Automatic refill changes the translation for ${reader}. Publish ${first} first, then review ${reader} again.`,
      );
    }
  }
  Object.assign(plan.refills, refills);
  plan.live = live;
}

export function planInPlaceRelease(
  pub: Publisher,
  tree: Tree,
  live: LegacyInput,
  selection: Selection,
  maintainer: boolean,
  hasTooltipSelection = false,
  inspectRefusals = false,
  testNativeBaseEnhanced = false,
  age?: AgePublication,
) {
  const plan = (items: Selection) =>
    selectedRelease(pub, tree, live, items, maintainer, testNativeBaseEnhanced, age);
  const refusals: { id: string; error: string }[] = [];
  try {
    return { ...plan(selection), globals: selection.map(({ id }) => id), refusals };
  } catch (error) {
    if (selection.length < 2 && !hasTooltipSelection && !inspectRefusals) throw error;
    // A failed choice cannot stop independent definitions in the same signed part.
    const accepted: Selection = [];
    let result = plan(accepted);
    let pending = [...selection].sort((a, b) => a.id.localeCompare(b.id));
    while (pending.length) {
      const retry: Selection = [];
      refusals.length = 0;
      for (const item of pending) {
        try {
          result = plan([...accepted, item]);
          accepted.push(item);
        } catch (refusal) {
          retry.push(item);
          refusals.push({ id: item.id, error: refusalMessage(refusal) });
        }
      }
      if (retry.length === pending.length) break;
      pending = retry;
    }
    if (!accepted.length && !hasTooltipSelection && !inspectRefusals) throw error;
    return { ...result, globals: accepted.map(({ id }) => id), refusals };
  }
}

/** Replace the generic dependency advice when the named rename itself would be refused. */
export function inPlacePublishError(
  error: unknown,
  pub: Publisher,
  tree: Tree,
  live: LegacyInput,
  plan: ReturnType<typeof planInPlaceRelease> & { testNativeBaseEnhanced?: boolean },
) {
  const dependency = error instanceof Error ? error.cause : undefined;
  if (!(dependency instanceof UnpublishedGlobal)) return String(error);
  const { kind, globalName } = dependency;
  const { published, saved } = inPlaceStores(pub, tree);
  const entry = saved.entries.find(
    (entry) => !entry.tombstone && entry.kind === kind && entry.name === globalName,
  );
  const previous = entry && published.store.entries.find(({ id }) => id === entry.id);
  if (!entry || !previous || previous.tombstone || previous.name === entry.name)
    return String(error);
  const refused = plan.refusals.find(({ id }) => id === entry.id);
  if (refused) return `The rename to ${globalName} cannot be published. ${refused.error}`;
  try {
    selectedRelease(
      pub, tree, live, [{ id: entry.id, expected: definitionDigest(entry) }], true,
      plan.age && plan.testNativeBaseEnhanced, plan.age,
    );
  } catch (reason) {
    return `The rename to ${globalName} cannot be published. ${refusalMessage(reason)}`;
  }
  return String(error);
}

/** Rewrite an existing marker using the same alias inputs as its last authored publish. */
export function rewritePushed(
  pub: Publisher,
  tree: Tree,
  pushed: Record<string, string>,
  rewritten: ReadonlyMap<number, Tooltip>,
) {
  if (!rewritten.size) return;
  const aliases = activeAliases(pub.aliasesAt(tree), pub.movesAt(tree));
  for (const [hash, doc] of rewritten) {
    const old = pub.read<Tooltip>(tree, `live/tooltips/${hash}.json`)!;
    const match = [aliases, {}]
      .flatMap((context) => (['validation', undefined] as const).map((mode) => ({ context, mode })))
      .find(
        ({ context, mode }) => pushed[hash] === sha256(publishableHashInput(old, context, mode)),
      );
    if (match) pushed[hash] = sha256(publishableHashInput(doc, match.context, match.mode));
  }
}

export function neutralRenameHashes(
  pub: Publisher,
  tree: Tree,
  entries: readonly { hash: number; digest: string }[],
  rewritten: ReadonlyMap<number, Tooltip>,
) {
  if (!rewritten.size) return new Set<number>();
  const pushed = pushedSchema.parse(pub.read(tree, 'live/pushed.json'));
  rewritePushed(pub, tree, pushed, rewritten);
  const text = ({ text }: Tooltip) =>
    Object.fromEntries(Object.entries(text).map(([lang, cell]) => [lang, cell.text]));
  return new Set(
    entries
      .filter(({ hash, digest }) => {
        const published = rewritten.get(hash);
        if (!published || pushed[hash] !== digest) return false;
        const saved = pub.read<Tooltip>(tree, `tooltips/${hash}.json`);
        return saved && stableStringify(text(saved)) === stableStringify(text(published));
      })
      .map(({ hash }) => hash),
  );
}

export function bundleInPlaceReview(
  pub: Publisher,
  tree: Tree,
  fence: GlobalsInPlaceFence,
  current = new GlobalsPublisher(pub).documents(tree, 'tooltips'),
  evaluationAt = pub.options.now(),
) {
  const live = pub.head(pub.options.liveBranch);
  if (!pub.git.ancestor(fence.migratedLive, live))
    throw new Error('LIVE has no in-place migration');
  const input = liveGlobalsInput(pub, live);
  assertInPlaceLibraries(input);
  const { published, saved } = inPlaceStores(pub, tree);
  const translationFallbacks = translationAgeEnabled(
    fence,
    pub.read(tree, '.publisher/PIN'),
    pub.options.liveBranch,
  )
    ? committedFallbacks(pub, tree, input)
    : undefined;
  const targets = new Set<number>();
  const collect = (text: string) => {
    if (!text.includes('import ')) return;
    for (const line of markupImports(text.replace(/\r/g, ''))) {
      const hash = / from (\d+) *$/.exec(line)?.[1];
      if (hash) targets.add(Number(hash));
    }
  };
  for (const tooltip of Object.values(current))
    for (const { text } of Object.values(tooltip.text)) collect(text);
  for (const row of Object.values(input.perks))
    if ('editor' in row)
      for (const cell of Object.values(row.editor)) {
        collect(cell.main);
        if (cell.secondary !== cell.main) collect(cell.secondary);
      }
  for (const entry of [...published.store.entries, ...saved.entries])
    for (const { body } of Object.values(entry.definitions)) collect(body);
  const reviewImports: Record<string, Tooltip> = {};
  const reviewImportCells: Record<string, LegacyEntry['editor']> = {};
  for (const hash of targets) {
    if (hash === showcaseTooltipHash || globalsInPlaceLibraryText(hash) !== undefined) continue;
    const row = input.perks[hash];
    if (!row) continue;
    const canonical = 'aliasOf' in row ? row.aliasOf : hash;
    if (canonical === showcaseTooltipHash) continue;
    const target = input.perks[canonical];
    if (translationFallbacks && target && 'editor' in target)
      reviewImportCells[hash] = target.editor;
    try {
      const document = pub.read<Tooltip>(tree, `live/tooltips/${canonical}.json`);
      if (document?.hash === canonical && tooltipSchema.safeParse(document).success)
        reviewImports[hash] = document;
    } catch {
      // The review can omit an unreadable import. Release planning still refuses it.
    }
  }
  const pending = pendingEntries(published.store, saved, !!translationFallbacks);
  if (translationFallbacks) {
    const listed = new Set(pending.map(({ id }) => id));
    const previous = new Map(published.store.entries.map((entry) => [entry.id, entry]));
    for (const entry of saved.entries) {
      const old = previous.get(entry.id);
      if (listed.has(entry.id) || !old || entry.tombstone || old.tombstone) continue;
      if (languages.some((lang) => lang !== 'en' && entry.definitions[lang] &&
        globalTranslationExpired(entry, lang, evaluationAt) !== globalTranslationExpired(
          old,
          lang,
          translationFallbacks.globalLanes?.[entry.id]?.[lang] ??
            translationFallbacks.globals[entry.id] ?? 0,
        )
      )) pending.push(entry);
    }
  }
  let testNativeBaseEnhanced: boolean | undefined;
  const globalsPending: GlobalsPending = pending.map((entry) => {
    const previous = published.store.entries.find(({ id }) => id === entry.id);
    const renamed =
      previous && !previous.tombstone && !entry.tombstone && previous.name !== entry.name;
    const digest = definitionDigest(entry);
    let affected: number[] = [];
    let refusal: string | undefined;
    let renameOnly = false;
    try {
      testNativeBaseEnhanced ??= pub.testNativeBaseEnhancedAt(tree, live);
      const plan = planInPlaceRelease(
        pub,
        tree,
        input,
        [{ id: entry.id, expected: digest }],
        true,
        false,
        false,
        testNativeBaseEnhanced,
        translationFallbacks && { state: translationFallbacks, evaluationAt },
      );
      affected = [...new Set([...Object.keys(plan.refills).map(Number), ...plan.rewritten.keys()])];
      renameOnly =
        !!renamed &&
        Object.keys(plan.refills).length === 0 &&
        stableStringify(sourceIdentity({ ...previous, name: entry.name }, !!translationFallbacks)) ===
          stableStringify(sourceIdentity(entry, !!translationFallbacks));
    } catch (error) {
      refusal = refusalMessage(error);
    }
    const cell = (value: GlobalRecord | undefined, lang: Lang) =>
      value?.tombstone ? null : (value?.definitions[lang]?.body ?? null);
    return {
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      ...(renamed ? { previousName: previous.name } : {}),
      ...(renameOnly ? { renameOnly: true as const } : {}),
      change: entry.tombstone
        ? 'removed'
        : !previous || previous.tombstone
          ? 'new'
          : previous.name !== entry.name
            ? 'renamed'
            : 'changed',
      digest,
      affected,
      languages: Object.fromEntries(
        languages.flatMap((lang) => {
          const before = cell(previous, lang),
            after = cell(entry, lang);
          const beforeAt =
            lang === 'en'
              ? undefined
              : (translationFallbacks?.globalLanes?.[entry.id]?.[lang] ??
                translationFallbacks?.globals[entry.id]);
          const beforeAvailable =
            !!previous &&
            !previous.tombstone &&
            !!globalsInPlaceDefinition(
              previous.definitions,
              lang,
              beforeAt === undefined
                ? undefined
                : globalTranslationExpired(previous, lang, beforeAt),
            );
          const afterAvailable =
            !entry.tombstone &&
            !!globalsInPlaceDefinition(
              entry.definitions,
              lang,
              translationFallbacks && globalTranslationExpired(entry, lang, evaluationAt),
            );
          return before !== after ||
            beforeAvailable !== afterAvailable ||
            (previous?.name !== entry.name && (before !== null || after !== null))
            ? [
                [
                  lang,
                  {
                    before,
                    after,
                    ...((before !== null && !beforeAvailable) || (after !== null && !afterAvailable)
                      ? { beforeAvailable, afterAvailable }
                      : {}),
                  },
                ],
              ]
            : [];
        }),
      ),
      ...(refusal ? { refusal } : {}),
    };
  });
  const pushed = pushedSchema.parse(pub.read(tree, 'live/pushed.json'));
  const renames = renamesOf(published.store, pending);
  const rewritten = new Map<number, Tooltip>();
  const reviewDefinitions: Record<string, Partial<Record<Lang, string>>> = {};
  if (renames.length) {
    for (const document of publishedDocuments(pub, tree, input, 'review')) {
      const updated = rewriteTooltip(document, renames);
      // A review of a clear names the published marker itself: its text is never rename-only.
      const saved = current[document.hash];
      const clears = saved && withoutEnglish(saved) && !withoutEnglish(document);
      if (updated !== document && !clears) rewritten.set(document.hash, updated);
    }
    rewritePushed(pub, tree, pushed, rewritten);
    const pendingIds = new Set(pending.map(({ id }) => id));
    for (const entry of published.store.entries) {
      if (entry.tombstone || pendingIds.has(entry.id)) continue;
      const before = Object.fromEntries(
        languages.flatMap((lang) => {
          const definition = globalsInPlaceDefinition(entry.definitions, lang);
          return definition ? [[lang, definition.body]] : [];
        }),
      );
      // A saved dependent entry can already refer to the new name without being pending itself.
      if (Object.values(before).some((body) => rewrite(body, renames) !== body))
        reviewDefinitions[entry.id] = before;
    }
  }
  return {
    globalsPending,
    pushed,
    reviewImports,
    reviewDefinitions,
    ...(translationFallbacks
      ? {
          translationFallbacks,
          globalsReviewImportCells: reviewImportCells,
          globalsReviewTranslations: published.store.entries.filter((entry) =>
            Object.keys(entry.definitions).some((lang) => lang !== 'en'),
          ),
        }
      : {}),
  };
}
