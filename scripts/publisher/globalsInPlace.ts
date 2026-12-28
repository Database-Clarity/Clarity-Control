import {
  exportWithInactiveMoves,
  withoutEnglish,
  exportLegacy,
  exportsOf,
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
  inPlaceLabelVariable,
  inPlaceLinkVariables,
  inPlaceReferenceIssue,
  plainInPlaceDestination,
  globalsReleasePaths,
  isLegacyAliasStub,
  isTextlessDescription,
  languages,
  legacyEnhancedArrowGlobalId,
  legacyGlobalsInPlaceDefinitions,
  lowerConsumerMarkup,
  withImportedGlobalsFallback,
  withKeptDefinitions,
  withRemovedLines,
  publishableHashInput,
  protectCommentedGlobalImports,
  pushedSchema,
  reconcileGlobalStore,
  returnedNames,
  rewriteGlobalRenames as rewrite,
  rewriteTooltipGlobals as rewriteTooltip,
  resolveAlias,
  resolveGlobalsInPlace,
  stableStringify,
  translationTooOld,
  translationUsableUntil,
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
  type RemovedLine,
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
import {
  ageOptions,
  planLines,
  publishedReaders,
  removedLinesAt,
  type AgeScope,
  type LinePlan,
  type Replaces,
} from './removedLines.js';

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
        const selected = globalsInPlaceDefinition(entry, english?.has(lang) ? 'en' : lang);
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
  for (const { perks } of inputs)
    for (const [hash, row] of Object.entries(perks)) {
      if ('aliasOf' in row) link(hash, String(row.aliasOf));
      else
        for (const { main, secondary } of Object.values(row.editor))
          for (const cell of [main, secondary]) {
            if (!cell.includes('import ')) continue;
            for (const match of cell.matchAll(/^import [A-z0-9 ]+? from (\d+) *\r?$/gm))
              link(hash, String(Number(match[1])));
          }
    }
  return (roots: readonly number[]) => {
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
) {
  assertInPlaceLibraries(live);
  const hashes = documents.map(({ hash }) => hash);
  const publishedOnly = { definitions: options.definitions };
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
) {
  return exportWithInactiveMoves(documents, now, facts, aliases, moves, {
    globalsInPlace,
    preserveGlobalReferencesForProof: true,
    testNativeBaseEnhanced,
  });
}

export function proveInPlaceInputs(
  live: LegacyInput,
  raw: LegacyInput,
  after: LegacyInput,
  options: GlobalsInPlaceOptions,
  hashes: readonly number[],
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
    const [failure] = provesInPlace(baseline, after, affected, includes);
    if (failure) throw new Error(failure.message);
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

export function releaseOptions(
  published: GlobalStore,
  saved: GlobalStore,
  /** Lines that only the translation age rule can show: without it nobody may use them. */
  held: readonly RemovedLine[] = [],
): GlobalsInPlaceOptions {
  const definitions = globalsInPlaceDefinitions(published.entries);
  const unavailable = {
    exports: new Set<string>(),
    variables: new Set<string>(),
    titles: new Set<string>(),
  };
  const names = new Map(published.entries.map(({ id, name }) => [id, name]));
  for (const entry of saved.entries)
    // A text that got a new name and then was removed was never out under that name.
    if (
      (!entry.tombstone || (names.get(entry.id) ?? entry.name) !== entry.name) &&
      !Object.hasOwn(definitions[entry.kind] ?? {}, entry.name)
    )
      unavailable[entry.kind].add(entry.name);
  for (const line of held)
    if (line.kind !== 'tooltip' && !Object.hasOwn(definitions[line.kind] ?? {}, line.name))
      unavailable[line.kind].add(line.name);
  return { definitions, unavailable };
}

export function authoredInPlaceOptions(
  pub: Publisher,
  tree: Tree,
  live: LegacyInput,
  plan: Pick<ReturnType<typeof planInPlaceRelease>, 'options' | 'rewritten' | 'age'>,
  documents: readonly Tooltip[],
  aliases: Aliases,
  testNativeBaseEnhanced = false,
): GlobalsInPlaceOptions {
  const { age } = plan;
  if (age)
    return ageOptions(
      plan.options,
      live,
      (hash) => plan.rewritten.get(hash) ?? pub.read<Tooltip>(tree, `live/tooltips/${hash}.json`),
      age.lines,
      { ...age.scope, documents, aliases },
      age.replaces,
      testNativeBaseEnhanced,
      age.out,
    );
  const drafts = new Map(documents.map((doc) => [doc.hash, doc]));
  return withImportedGlobalsFallback(plan.options, (hash) => {
    const canonical = resolveAlias(hash, aliases);
    const draft = drafts.get(canonical);
    if (draft) return { document: draft, draft: true };
    const row = live.perks[hash];
    if (!row) return;
    const published = 'aliasOf' in row ? row.aliasOf : hash;
    const document =
      plan.rewritten.get(published) ?? pub.read<Tooltip>(tree, `live/tooltips/${published}.json`);
    if (document) return { document };
  });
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

/** `kept`: a removed text that got a new name before counts too, because its readers can keep it. */
function renamesOf(
  published: GlobalStore,
  selected: readonly GlobalRecord[],
  kept = false,
): Rename[] {
  return selected.flatMap((entry) => {
    const previous = published.entries.find(({ id }) => id === entry.id);
    return previous && !previous.tombstone && previous.name !== entry.name && (kept || !entry.tombstone)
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

function sourceIdentity(entry: GlobalRecord | undefined) {
  if (!entry || entry.tombstone) return null;
  return {
    name: entry.name,
    definitions: Object.fromEntries(
      Object.entries(entry.definitions).map(([lang, definition]) => [
        lang,
        [definition.body, globalsInPlaceDefinition(entry.definitions, lang as Lang) !== undefined],
      ]),
    ),
  };
}

/**
 * The languages marked as still correct since the last publish: the same text, checked against a
 * newer English. What is out has to learn that, or it would turn English at the old date.
 */
function confirmedLanguages(published: GlobalRecord | undefined, saved: GlobalRecord): Lang[] {
  if (!published || published.tombstone || saved.tombstone) return [];
  return languages.filter((lang) => {
    const before = published.definitions[lang];
    const after = saved.definitions[lang];
    return (
      lang !== 'en' &&
      !!before?.sourceUpdatedAt &&
      !!after?.sourceUpdatedAt &&
      before.body === after.body &&
      Date.parse(before.sourceUpdatedAt) < Date.parse(after.sourceUpdatedAt)
    );
  });
}

function pendingEntries(published: GlobalStore, saved: GlobalStore) {
  const renames = renamesOf(published, saved.entries);
  const normalized = rewriteEntries(published.entries, renames);
  return saved.entries.filter((entry) => {
    const old = published.entries.find(({ id }) => id === entry.id);
    if (old && old.name !== entry.name && !old.tombstone && !entry.tombstone) return true;
    if (confirmedLanguages(normalized.find(({ id }) => id === entry.id), entry).length) return true;
    return (
      stableStringify(sourceIdentity(normalized.find(({ id }) => id === entry.id))) !==
      stableStringify(sourceIdentity(entry))
    );
  });
}

export function publishedDocuments(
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

/** The global names that LIVE rows still read in an older, independent secondary text. */
export function historicalSecondaries(pub: Publisher, tree: Tree, live: LegacyInput) {
  if (
    !Object.values(live.perks).some(
      (row) =>
        'editor' in row &&
        Object.values(row.editor).some((cell) => cell.secondary && independentSecondary(cell)),
    )
  )
    return [];
  const fence = globalsFence(pub, tree);
  if (!fence) return [];
  const legacy = liveGlobalsInput(pub, fence.legacyLive);
  const definitions = legacyGlobalsInPlaceDefinitions(
    legacy.perks as Parameters<typeof legacyGlobalsInPlaceDefinitions>[0],
  );
  return historicalSecondaryUses(legacy, definitions).flatMap(({ hash, lang, kind, name }) => {
    const row = live.perks[hash];
    const active = row && 'editor' in row ? row.editor[lang] : undefined;
    if (!active?.secondary || !independentSecondary(active)) return [];
    return [{ hash, lang, kind, name, row: row.name || hash }];
  });
}

export function assertHistoricalSecondaries(
  pub: Publisher,
  tree: Tree,
  live: LegacyInput,
  selected: readonly GlobalRecord[],
  language?: Lang,
  uses = historicalSecondaries(pub, tree, live),
) {
  for (const { lang, kind, name, row } of uses) {
    if (language && lang !== language) continue;
    const entry = selected.find(
      (item) =>
        item.kind === kind &&
        (item.name === name || item.nameHistory.some((former) => former.name === name)),
    );
    if (entry) throw new Error(`Publish ${row} first: its older text still uses ${entry.name}.`);
  }
}

export function refillLanguage(
  current: LegacyEntry['editor'][Lang],
  approved: LegacyEntry['editor'][Lang],
) {
  if (!current || !approved || current.secondary === current.main) return approved;
  return { ...approved, secondary: current.secondary };
}

/** A cell of a refill. With the age rule, English replaces older secondary text as well. */
function refillCell(
  editor: LegacyEntry['editor'],
  lang: Lang,
  approved: LegacyEntry['editor'][Lang],
  age: boolean,
) {
  const current = editor[lang];
  if (!age || !current || !approved || !!current.englishFallback === !!approved.englishFallback)
    return refillLanguage(current, approved);
  const { en } = editor;
  return approved.englishFallback && en && en.secondary !== en.main
    ? { ...approved, secondary: en.secondary }
    : approved;
}

export function withdrawalIssue(
  selected: GlobalRecord,
  previous: GlobalRecord | undefined,
  saved: GlobalStore,
  published: GlobalStore,
  documents: readonly Tooltip[],
  live: LegacyInput,
  /** With the age rule only English holds a removal back here (removedLines.ts has the rest). */
  language?: Lang,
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
      if (
        Object.values(row.editor).some(
          (cell) => readsArrow(cell.main) || readsArrow(cell.secondary),
        )
      )
        return `Published tooltip ${row.name || row.hash} still uses e.`;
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
  const cells = <T>(values: Partial<Record<Lang, T>>) =>
    language ? (values[language] ? [values[language]] : []) : Object.values(values);
  const reader = documents.find((doc) => cells(doc.text).some((cell) => reads(cell.text)));
  if (reader) return `Tooltip ${reader.custom?.name || reader.hash} still uses ${selected.name}.`;
  const dependency = [...saved.entries, ...published.entries].find(
    (entry) =>
      entry.id !== selected.id &&
      !entry.tombstone &&
      cells(entry.definitions).some((cell) => reads(cell.body)),
  );
  if (dependency) return `${dependency.name} still uses ${selected.name}.`;
}

/** The tooltips, LIVE rows, and global records that read a name or a tooltip. */
type Readers = { docs: number[]; rows: number[]; entries: GlobalRecord[] };

/** Every string in a value, joined: a name found in it is in one of them. */
function strings(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  return Object.entries(value)
    .map(([key, item]) => `${key}\n${strings(item)}`)
    .join('\n');
}

/** What the review plans of one run share, read once instead of once per pending global. */
class ReviewRun {
  private documents?: Tooltip[];
  private importers?: Map<number, Readers>;
  private failures?: Set<number>;
  private secondaryUses?: ReturnType<typeof historicalSecondaries>;
  private texts?: {
    docs: [number, string][];
    rows: [number, string][];
    entries: [GlobalRecord, string][];
  };
  private readonly mentioning = new Map<string, Readers>();
  constructor(
    private readonly pub: Publisher,
    private readonly tree: Tree,
    private readonly live: LegacyInput,
    readonly stores: ReturnType<typeof inPlaceStores>,
    private readonly testNativeBaseEnhanced: boolean,
  ) {}

  get docs() {
    return (this.documents ??= publishedDocuments(this.pub, this.tree, this.live));
  }

  get secondaries() {
    return (this.secondaryUses ??= historicalSecondaries(this.pub, this.tree, this.live));
  }

  private canonical(hash: number) {
    const row = this.live.perks[hash];
    return row && 'aliasOf' in row ? row.aliasOf : hash;
  }

  /** The text of each tooltip (numbers included), LIVE row, and global record. */
  private get text() {
    const { published, saved } = this.stores;
    return (this.texts ??= {
      docs: this.docs.map((doc) => [doc.hash, strings(doc.text)]),
      rows: Object.values(this.live.perks).flatMap((row) =>
        'editor' in row ? [[row.hash, strings(row.editor)] as [number, string]] : [],
      ),
      entries: [...published.store.entries, ...saved.entries].map((entry) => [
        entry,
        strings(entry.definitions),
      ]),
    });
  }

  /** The tooltips, LIVE rows, and global records whose text contains this name. */
  mentions(name: string) {
    let found = this.mentioning.get(name);
    if (!found) {
      const has = <T>(list: [T, string][]) =>
        list.flatMap(([item, text]) => (text.includes(name) ? [item] : []));
      found = {
        docs: has(this.text.docs),
        rows: has(this.text.rows),
        entries: has(this.text.entries),
      };
      this.mentioning.set(name, found);
    }
    return found;
  }

  /** The tooltips and global records that can import this tooltip: any `from <hash>` in their text. */
  importersOf(hash: number) {
    if (!this.importers) {
      const index = new Map<number, Readers>();
      const add = (text: string, add: (found: Readers) => void) => {
        for (const match of text.matchAll(/from\s+(\d+)/g)) {
          const source = this.canonical(Number(match[1]));
          let found = index.get(source);
          if (!found) index.set(source, (found = { docs: [], rows: [], entries: [] }));
          add(found);
        }
      };
      for (const [doc, text] of this.text.docs) add(text, (found) => found.docs.push(doc));
      for (const [entry, text] of this.text.entries)
        add(text, (found) => found.entries.push(entry));
      this.importers = index;
    }
    return this.importers.get(this.canonical(hash));
  }

  /** Tooltips that fail already with the published globals alone: every plan meets them. */
  get failing() {
    if (this.failures) return this.failures;
    const definitions = globalsInPlaceDefinitions(this.stores.published.store.entries);
    const byHash = new Map(this.docs.map((doc) => [doc.hash, doc]));
    const options = withImportedGlobalsFallback({ definitions }, (hash) => {
      const document = byHash.get(this.canonical(hash));
      if (document) return { document };
    });
    const names = new Set(Object.keys(definitions.variables ?? {}));
    const failing = new Set<number>();
    for (const doc of this.docs)
      try {
        exportLegacy(
          [doc],
          0,
          undefined,
          {},
          {
            globalsInPlace: options,
            testNativeBaseEnhanced: this.testNativeBaseEnhanced,
          },
        );
        for (const { text } of Object.values(doc.text))
          assertLinkVariableValues(text, '', definitions.variables, names);
      } catch {
        failing.add(doc.hash);
      }
    return (this.failures = failing);
  }
}

/**
 * The tooltips a review plan of these globals must read, found together with the names that can
 * carry the change: a tooltip or LIVE row whose text (numbers included) contains one of the names,
 * a tooltip that imports one in scope, and those that fail already; a global whose text contains
 * one of the names or imports a tooltip in scope adds its names. Each other tooltip mentions none
 * of these names and imports none of them, so its export and its checks are the same with or
 * without the selection. Review rows only: a publish plans every tooltip.
 */
function reviewScope(review: ReviewRun, published: GlobalStore, selected: readonly GlobalRecord[]) {
  const names = new Set<string>();
  const scope = new Set<number>();
  const namesToRead: string[] = [];
  const hashesToRead: number[] = [];
  const addEntry = (entry: GlobalRecord) => {
    for (const name of [entry.name, ...entry.nameHistory.map(({ name }) => name)])
      if (!names.has(name)) {
        names.add(name);
        namesToRead.push(name);
      }
  };
  const addHash = (hash: number) => {
    if (scope.has(hash)) return;
    scope.add(hash);
    hashesToRead.push(hash);
  };
  for (const entry of selected) {
    addEntry(entry);
    const before = published.entries.find(({ id }) => id === entry.id);
    if (before) addEntry(before);
  }
  for (const hash of review.failing) addHash(hash);
  while (namesToRead.length || hashesToRead.length) {
    const name = namesToRead.pop();
    const found =
      name === undefined ? review.importersOf(hashesToRead.pop()!) : review.mentions(name);
    if (!found) continue;
    for (const entry of found.entries) addEntry(entry);
    for (const hash of found.docs) addHash(hash);
    for (const hash of found.rows) addHash(hash);
  }
  return scope;
}

function selectedRelease(
  pub: Publisher,
  tree: Tree,
  live: LegacyInput,
  selection: Selection,
  maintainer: boolean,
  testNativeBaseEnhanced = false,
  review?: ReviewRun,
  scope?: AgeScope,
): {
  options: GlobalsInPlaceOptions;
  published: ReturnType<typeof inPlaceStores>['published'];
  refills: Receipt['exported'];
  rewritten: Map<number, Tooltip>;
  age?: Pick<LinePlan, 'lines'> & {
    scope: AgeScope;
    /** The lines between the two steps of a publish. */
    between: RemovedLine[];
    issues: LinePlan['tooltipIssues'];
    /** What was out before this publish, where `live` is a state in the middle of it. */
    out?: LegacyInput;
    /** The shared texts that it replaces. */
    replaces?: Replaces;
  };
} {
  const { published, saved } = review?.stores ?? inPlaceStores(pub, tree);
  const held = scope ? [] : removedLinesAt(pub, tree);
  if (!selection.length) {
    const options = releaseOptions(published.store, saved, held);
    const rewritten = new Map<number, Tooltip>();
    if (!scope) return { options, published, refills: {}, rewritten };
    const { age, refill } = releaseLines(pub, tree, live, scope, {
      before: options,
      after: options,
      selected: [],
      previous: new Map(published.store.entries.map((entry) => [entry.id, entry])),
      current: published.store.entries,
      documents: () => publishedDocuments(pub, tree, live),
      testNativeBaseEnhanced,
    });
    const refills = refill.length
      ? refillPublishedDocuments(
          live,
          live,
          refill.map((hash) => pub.read<Tooltip>(tree, `live/tooltips/${hash}.json`)!),
          ...age.options(options, options),
          scope.language,
          testNativeBaseEnhanced,
        )
      : {};
    return { options, published, refills, rewritten, age };
  }
  const previous = new Map(published.store.entries.map((entry) => [entry.id, entry]));
  const selected = selection.map(({ id, expected }) => {
    const entry = saved.entries.find((candidate) => candidate.id === id);
    if (!entry || definitionDigest(entry) !== expected)
      throw new Error(`Shared definition ${entry?.name || id} changed. Review it again.`);
    if (withdrawsEnglish(entry, previous.get(id)) && !maintainer)
      throw new Error(`Only a maintainer can publish the removal of ${entry.name}.`);
    return entry;
  });
  assertHistoricalSecondaries(
    pub,
    tree,
    live,
    scope ? selected.filter((entry) => !withdrawsEnglish(entry, previous.get(entry.id))) : selected,
    undefined,
    review?.secondaries,
  );
  const allDocs = review?.docs ?? publishedDocuments(pub, tree, live);
  // A review plan reads only the tooltips the selection can reach (see reviewScope).
  const reach = review && reviewScope(review, published.store, selected);
  const liveDocs = reach ? allDocs.filter(({ hash }) => reach.has(hash)) : allDocs;
  const globals = new GlobalsPublisher(pub);
  const withdrawals = selected.filter((entry) => withdrawsEnglish(entry, previous.get(entry.id)));
  const chosen = new Set([
    ...(scope?.documents.map(({ hash }) => hash) ?? []),
    ...(scope?.removed ?? []),
  ]);
  const removalDocs = withdrawals.length
    ? [
        ...allDocs.filter(({ hash }) => !chosen.has(hash)),
        ...Object.values(globals.documents(tree, 'tooltips')),
        ...globals.upcoming(tree).flatMap(Object.values),
      ]
    : [];
  for (const entry of withdrawals) {
    const issue = withdrawalIssue(
      entry,
      previous.get(entry.id),
      saved,
      // What this publish replaces no longer counts.
      scope
        ? {
            ...published.store,
            entries: published.store.entries.map(
              (old) => selected.find(({ id }) => id === old.id) ?? old,
            ),
          }
        : published.store,
      removalDocs,
      live,
      scope && 'en',
    );
    if (issue) throw new Error(issue);
  }

  const removed = scope ? removedLinesAt(pub, tree) : [];
  const returned = returnedNames(removed, selected);
  const renames = [...renamesOf(published.store, selected, !!scope), ...returned];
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
      const doc = allDocs.find(
        (doc) => doc.hash === (row && 'aliasOf' in row ? row.aliasOf : hash),
      );
      if (doc) return rewriteTooltip(doc, priorRename);
    };
    for (const row of Object.values(live.perks)) {
      if (!('editor' in row) || (reach && !reach.has(row.hash))) continue;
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
            const main = isLegacyAliasStub(filled) ? undefined : filled.editor[lang]?.main;
            if (main !== undefined && lowerConsumerMarkup(main) === lowerConsumerMarkup(cell.main))
              continue;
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
  const options = releaseOptions(next, saved, held);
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
  const updatedDocs = allDocs.map((prior) => {
    const doc = renames.length ? rewriteTooltip(prior, renames) : prior;
    if (doc !== prior) rewritten.set(doc.hash, doc);
    return doc;
  });
  if (selected.some(({ kind }) => kind === 'variables')) {
    for (const tooltip of updatedDocs)
      for (const [lang, cell] of reach && !reach.has(tooltip.hash)
        ? []
        : Object.entries(tooltip.text))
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
  // A kept line follows a new name as every published text does.
  const lines =
    scope &&
    releaseLines(pub, tree, live, scope, {
      before: { definitions: globalsInPlaceDefinitions(before.entries) },
      after: options,
      selected,
      previous: renames.length
        ? new Map(beforeEntries.map((entry) => [entry.id, entry]))
        : previous,
      current: next.entries,
      documents: () => updatedDocs,
      source: (hash) => rewritten.get(hash),
      lines: removed.map((line) => ({
        ...line,
        name: returned.find(({ kind, from }) => kind === line.kind && from === line.name)?.to ?? line.name,
        kept: Object.fromEntries(
          Object.entries(line.kept).map(([lang, body]) => [lang, rewrite(body, renames)]),
        ),
      })),
      secondaries: review?.secondaries,
      testNativeBaseEnhanced,
    });
  if (lines?.issue) throw new Error(lines.issue);
  if (lines)
    for (const { kind, to } of renames) {
      const line = removed.find((line) => line.kind === kind && line.name === to);
      const reader = line && keptReader(line, removed, lines.age, liveDocs, previous, selected);
      if (reader) {
        const [by, lang] = reader;
        const name = typeof by === 'number' ? `Tooltip ${live.perks[by]?.name || by}` : by;
        throw new Error(
          `${name} (${lang}) still uses ${to}, which was removed in English. Choose a different name, or publish that translation without it.`,
        );
      }
    }
  const source = (hash: number) => {
    const row = live.perks[hash];
    const document = publishedDocs.get(row && 'aliasOf' in row ? row.aliasOf : hash);
    if (document) return { document };
  };
  const [oldOptions, publishedOptions] = lines
    ? lines.age.options(
        { definitions: globalsInPlaceDefinitions(before.entries) },
        { definitions: options.definitions },
        (hash) => publishedDocs.get(hash),
      )
    : [
        withImportedGlobalsFallback(
          { definitions: globalsInPlaceDefinitions(before.entries) },
          source,
        ),
        withImportedGlobalsFallback({ definitions: options.definitions }, source),
      ];
  const refills = refillPublishedDocuments(
    live,
    live,
    reach ? updatedDocs.filter(({ hash }) => reach.has(hash)) : updatedDocs,
    oldOptions,
    publishedOptions,
    undefined,
    testNativeBaseEnhanced,
  );
  return {
    options,
    published: { ...published, store: next },
    refills,
    rewritten,
    ...(lines && { age: lines.age }),
  };
}

/**
 * A published text that keeps a removed shared text through this publish, and its language. Another
 * text cannot get that name: the record of the removal would be lost. The texts of this publish can
 * have the new name already, so only one that had it before counts.
 */
function keptReader(
  { kind, name, kept }: RemovedLine,
  removed: readonly RemovedLine[],
  { lines, scope }: { lines: readonly RemovedLine[]; scope: AgeScope },
  documents: readonly Tooltip[],
  previous: ReadonlyMap<string, GlobalRecord>,
  selected: readonly GlobalRecord[],
): [reader: number | string, lang: Lang] | undefined {
  if (kind === 'tooltip') return;
  const keeps = (...texts: (string | undefined)[]) =>
    texts.every((text = '') => globalReferenceSpans(text, kind).some((use) => use.name === name));
  for (const lang of Object.keys(kept) as Lang[]) {
    for (const before of documents) {
      if (scope.removed?.includes(before.hash)) continue;
      const after = scope.documents.find(({ hash }) => hash === before.hash) ?? before;
      const text = (document: Tooltip, own: readonly RemovedLine[]) =>
        withRemovedLines(document, own).text[lang]?.text;
      if (keeps(text(before, removed), text(after, lines))) return [before.hash, lang];
    }
    const body = (id: string, entry: GlobalRecord | undefined, own: readonly RemovedLine[]) =>
      (entry?.tombstone ? undefined : entry?.definitions[lang]?.body) ??
      own.find((line) => line.kind !== 'tooltip' && line.id === id)?.kept[lang];
    for (const [id, before] of previous) {
      const after = selected.find((entry) => entry.id === id) ?? before;
      if (keeps(body(id, before, removed), body(id, after, lines))) return [before.name, lang];
    }
  }
}

/** The removed lines of one release, and the rule for the tooltips it does not select. */
export function releaseLines(
  pub: Publisher,
  tree: Tree,
  live: LegacyInput,
  scope: AgeScope,
  input: Pick<
    Parameters<typeof planLines>[0],
    'before' | 'after' | 'selected' | 'previous' | 'current' | 'documents' | 'testNativeBaseEnhanced'
  > & {
    secondaries?: ReturnType<typeof historicalSecondaries>;
    lines?: LinePlan['lines'];
    /** A published source that this publish rewrites for a new name. */
    source?: (hash: number) => Tooltip | undefined;
  },
) {
  const stored = input.lines ?? removedLinesAt(pub, tree);
  const read = (hash: number) => pub.read<Tooltip>(tree, `live/tooltips/${hash}.json`);
  const plan = planLines({
    ...input,
    live,
    scope,
    lines: stored,
    source: (hash) => (live.perks[hash] ? (input.source?.(hash) ?? read(hash)) : undefined),
    historical: () => input.secondaries ?? historicalSecondaries(pub, tree, live),
  });
  // A tooltip that imports another part of a reader changes with it, at any depth. A selected one
  // counts as well: this is what the release does before the selected texts replace theirs.
  const refill = !plan.refill.length
    ? []
    : [
        ...new Set([
          ...[...publicationReaders(live)(plan.refill)].map(Number),
          ...hiddenImporters(live, input.documents()),
        ]),
      ].filter((hash) => {
        const row = live.perks[hash];
        return row && 'editor' in row;
      });
  // Until the selected texts replace what is out, English still has what this publish removes, and
  // the exports that come back hold as they were. A shared text is back already.
  const between = [
    ...plan.lines.map((line) => {
      const old = line.kind === 'tooltip' ? undefined : input.previous.get(line.id);
      const en = old?.tombstone ? undefined : old?.definitions.en;
      return en ? { ...line, kept: { ...line.kept, en: en.body } } : line;
    }),
    ...plan.restored.filter(({ kind }) => kind === 'tooltip'),
  ];
  const replaces: Replaces = (kind, name) =>
    input.selected.some((entry) => entry.kind === kind && entry.name === name);
  return {
    issue: plan.sharedIssue,
    refill,
    age: {
      scope,
      out: live,
      replaces,
      lines: plan.lines,
      between,
      issues: plan.tooltipIssues,
      options: (
        before: GlobalsInPlaceOptions,
        after: GlobalsInPlaceOptions,
        source: (hash: number) => Tooltip | undefined = read,
      ): [GlobalsInPlaceOptions, GlobalsInPlaceOptions] => {
        const unselected = { ...scope, documents: [], removed: [], aliases: {} };
        const rule = (options: GlobalsInPlaceOptions, lines: LinePlan['lines'], replace: boolean) =>
          ageOptions(
            options,
            live,
            source,
            lines,
            unselected,
            replace ? replaces : undefined,
            input.testNativeBaseEnhanced,
          );
        return [rule(before, stored, false), rule(after, between, true)];
      },
    },
  };
}

export function refillPublishedDocuments(
  live: LegacyInput,
  withAuthoredRows: LegacyInput,
  documents: readonly Tooltip[],
  oldOptions: GlobalsInPlaceOptions,
  publishedOptions: GlobalsInPlaceOptions,
  language?: Lang,
  testNativeBaseEnhanced = false,
) {
  const age = !!publishedOptions.translationAge;
  const affected: Tooltip[] = [];
  const changedLanguages = new Map<number, Lang[]>();
  const refills: Receipt['exported'] = {};
  const expectedBefore = { ...live, perks: { ...live.perks } };
  for (const published of documents) {
    const doc = publishedOptions.released?.(published) ?? published;
    const old = exportLegacy(
      [oldOptions.released?.(published) ?? published],
      0,
      undefined,
      {},
      {
        globalsInPlace: oldOptions,
        testNativeBaseEnhanced,
      },
    )[doc.hash];
    const filled = exportLegacy(
      [doc],
      0,
      undefined,
      {},
      {
        globalsInPlace: publishedOptions,
        testNativeBaseEnhanced,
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
      editor[lang] = refillCell(perk.editor, lang, filled.editor[lang], age);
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
        editor[lang] = refillCell(existing.editor, lang, source.editor[lang], age);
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

/** English output can hide an import in the published translation. */
const hiddenImporters = (live: LegacyInput, documents: readonly Tooltip[]) =>
  documents.flatMap(({ hash, text }) => {
    const row = live.perks[hash];
    return row &&
      'editor' in row &&
      languages.some(
        (lang) => row.editor[lang]?.englishFallback && text[lang]?.text.includes('import '),
      )
      ? [hash]
      : [];
  });

/** A selected author's fallback can change the language read by its published importers. */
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
  const roots = documents.flatMap(({ hash }) => {
    const previous = plan.live.perks[hash];
    const next = exported[hash];
    return previous &&
      'editor' in previous &&
      next &&
      !isLegacyAliasStub(next) &&
      // With the age rule new dates alone can bring a reader back to its own language.
      (plan.age ||
        languages.some(
          (lang) =>
            previous.editor[lang]?.englishFallback !== next.editor[lang]?.englishFallback,
        ))
      ? [hash]
      : [];
  });
  // A number that moves to a selected tooltip changes what its readers import.
  if (plan.age)
    for (const { hash } of documents)
      for (const [alias, row] of Object.entries(plan.live.perks))
        if ('aliasOf' in row && row.aliasOf !== hash && resolveAlias(Number(alias), aliases) === hash)
          roots.push(Number(alias));
  // What the release alone did to a tooltip (releaseLines) can end with the selected text beside it.
  const refilled = plan.age ? Object.keys(plan.refills) : [];
  if (!roots.length && !refilled.length) return;
  const withAuthoredRows = {
    ...plan.live,
    perks: { ...plan.live.perks, ...exported } as LegacyInput['perks'],
  };
  const importers = affectedRows(plan.live, withAuthoredRows, roots);
  for (const hash of refilled) importers.add(hash);
  for (const hash of hiddenImporters(plan.live, publishedDocuments(pub, tree, plan.live, 'optional')))
    importers.add(String(hash));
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
  const before = authoredInPlaceOptions(
    pub,
    tree,
    plan.live,
    {
      ...plan,
      options,
      ...(plan.age && {
        age: {
          ...plan.age,
          lines: plan.age.between,
          scope: { ...plan.age.scope, removed: [] },
          // The state in the middle of this publish.
          out: undefined,
          replaces: undefined,
        },
      }),
    },
    [],
    {},
    plan.testNativeBaseEnhanced,
  );
  const after = authoredInPlaceOptions(
    pub,
    tree,
    plan.live,
    { ...plan, options },
    documents,
    aliases,
    plan.testNativeBaseEnhanced,
  );
  const refills = refillPublishedDocuments(
    plan.live,
    withAuthoredRows,
    snapshots,
    before,
    after,
    plan.age?.scope.language,
    plan.testNativeBaseEnhanced,
  );
  Object.assign(plan.refills, refills);
  plan.live = { ...plan.live, perks: { ...plan.live.perks, ...refills } as LegacyInput['perks'] };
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
  review?: ReviewRun,
  scope?: AgeScope,
) {
  const plan = (items: Selection) =>
    selectedRelease(pub, tree, live, items, maintainer, testNativeBaseEnhanced, review, scope);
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
  plan: ReturnType<typeof planInPlaceRelease>,
) {
  const dependency = error instanceof Error ? error.cause : undefined;
  if (!(dependency instanceof UnpublishedGlobal)) return String(error);
  const { kind, globalName } = dependency;
  if (removedLinesAt(pub, tree).some((line) => line.kind === kind && line.name === globalName))
    return String(error).replace(
      dependency.message,
      `${globalName} was removed in English. Remove it from the text.`,
    );
  const { published, saved } = inPlaceStores(pub, tree);
  const named = saved.entries.filter((entry) => entry.kind === kind && entry.name === globalName);
  const entry = named.find(({ tombstone }) => !tombstone);
  if (!entry && named.length)
    return String(error).replace(
      dependency.message,
      `${globalName} was removed in English. Remove it from the text.`,
    );
  const previous = entry && published.store.entries.find(({ id }) => id === entry.id);
  if (!entry || !previous || previous.tombstone || previous.name === entry.name)
    return String(error);
  const refused = plan.refusals.find(({ id }) => id === entry.id);
  if (refused) return `The rename to ${globalName} cannot be published. ${refused.error}`;
  try {
    selectedRelease(pub, tree, live, [{ id: entry.id, expected: definitionDigest(entry) }], true);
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
    for (const context of [aliases, {}]) {
      if (pushed[hash] !== sha256(publishableHashInput(old, context))) continue;
      pushed[hash] = sha256(publishableHashInput(doc, context));
      break;
    }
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
) {
  const live = pub.head(pub.options.liveBranch);
  if (!pub.git.ancestor(fence.migratedLive, live))
    throw new Error('LIVE has no in-place migration');
  const input = liveGlobalsInput(pub, live);
  assertInPlaceLibraries(input);
  const { published, saved } = inPlaceStores(pub, tree);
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
  // An export that English is about to lose can end without a reader, so Review needs its source.
  if (fence.translationAge)
    for (const [hash, { text }] of Object.entries(current)) {
      const path = `live/tooltips/${hash}.json`;
      if (!tree[path] || tree[path] === tree[`tooltips/${hash}.json`]) continue;
      const kept = exportsOf(text.en?.text);
      const out = exportsOf(pub.read<Tooltip>(tree, path)?.text.en?.text);
      if (Object.keys(out).some((name) => !Object.hasOwn(kept, name))) targets.add(Number(hash));
    }
  const reviewImports: Record<string, Tooltip> = {};
  for (const hash of targets) {
    if (hash === showcaseTooltipHash || globalsInPlaceLibraryText(hash) !== undefined) continue;
    const row = input.perks[hash];
    if (!row) continue;
    const canonical = 'aliasOf' in row ? row.aliasOf : hash;
    if (canonical === showcaseTooltipHash) continue;
    try {
      const document = pub.read<Tooltip>(tree, `live/tooltips/${canonical}.json`);
      if (document?.hash !== canonical || !tooltipSchema.safeParse(document).success) continue;
      reviewImports[hash] = document;
      // Its published text can import what no saved text and no published page names.
      if (fence.translationAge) {
        for (const { text } of Object.values(document.text)) collect(text);
        // Review asks for what a moved number shows under its own number as well.
        targets.add(canonical);
      }
    } catch {
      // The review can omit an unreadable import. Release planning still refuses it.
    }
  }
  const pending = pendingEntries(published.store, saved);
  const scope: AgeScope | undefined = fence.translationAge && {
    at: pub.options.now(),
    documents: [],
    // Without a tooltip in the selection every pointer stays as LIVE has it.
    aliases: {},
  };
  /** Whether a shared translation shows in a tooltip published now. */
  const usable = (entry: GlobalRecord, lang: Lang) => {
    const cell = entry.definitions[lang];
    return scope
      ? !!cell &&
          (lang === 'en' ||
            !translationTooOld(entry.definitions.en, cell.sourceUpdatedAt, scope.at))
      : !!globalsInPlaceDefinition(entry.definitions, lang);
  };
  let testNativeBaseEnhanced: boolean | undefined;
  let review: ReviewRun | undefined;
  const globalsPending: GlobalsPending = pending.map((entry) => {
    const previous = published.store.entries.find(({ id }) => id === entry.id);
    const renamed =
      previous && !previous.tombstone && !entry.tombstone && previous.name !== entry.name;
    const digest = definitionDigest(entry);
    let affected: number[] = [];
    let refusal: string | undefined;
    let renameOnly = false;
    try {
      testNativeBaseEnhanced ??= !!pub.publishHoldsAt(tree, live);
      review ??= new ReviewRun(pub, tree, input, { published, saved }, testNativeBaseEnhanced);
      const plan = planInPlaceRelease(
        pub,
        tree,
        input,
        [{ id: entry.id, expected: digest }],
        true,
        false,
        false,
        testNativeBaseEnhanced,
        review,
        scope,
      );
      affected = [...new Set([...Object.keys(plan.refills).map(Number), ...plan.rewritten.keys()])];
      renameOnly =
        !!renamed &&
        Object.keys(plan.refills).length === 0 &&
        stableStringify(sourceIdentity({ ...previous, name: entry.name })) ===
          stableStringify(sourceIdentity(entry));
    } catch (error) {
      refusal = refusalMessage(error);
    }
    const confirmed = confirmedLanguages(previous, entry);
    const cell = (value: GlobalRecord | undefined, lang: Lang) =>
      value?.tombstone ? null : (value?.definitions[lang]?.body ?? null);
    return {
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      // A removal of a renamed global still frees its published name.
      ...(previous && !previous.tombstone && previous.name !== entry.name
        ? { previousName: previous.name }
        : {}),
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
          const beforeAvailable =
            !!previous &&
            !previous.tombstone &&
            // What is out keeps a translation of any age.
            (scope ? before !== null : usable(previous, lang));
          const afterAvailable = !entry.tombstone && usable(entry, lang);
          return before !== after ||
            confirmed.includes(lang) ||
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
          const definition = scope
            ? entry.definitions[lang]
            : globalsInPlaceDefinition(entry.definitions, lang);
          return definition ? [[lang, definition.body]] : [];
        }),
      );
      // A saved dependent entry can already refer to the new name without being pending itself.
      if (Object.values(before).some((body) => rewrite(body, renames) !== body))
        reviewDefinitions[entry.id] = before;
    }
  }
  const list = <T>(items: readonly T[], key: (item: T) => string | number, langs: (item: T) => Lang[]) =>
    Object.fromEntries(
      items.flatMap((item) => {
        const found = langs(item);
        return found.length ? [[key(item), found]] : [];
      }),
    );
  const removedLines = scope ? removedLinesAt(pub, tree) : [];
  const readers = removedLines.length
    ? publishedReaders({
        live: input,
        published: new Map(
          publishedDocuments(pub, tree, input, 'review').map((document) => [document.hash, document]),
        ),
        lines: removedLines,
        historical: historicalSecondaries(pub, tree, input),
        definitions: withKeptDefinitions(
          globalsInPlaceDefinitions(published.store.entries),
          removedLines,
        ),
      })
    : new Map<string, never>();
  /** Review asks for a shared text by its id. */
  const idsOf = (names: readonly string[]) =>
    published.store.entries.flatMap(({ id, kind, name, tombstone }) =>
      !tombstone && names.includes(`${kind}/${name}`) ? [id] : [],
    );
  return {
    globalsPending,
    pushed,
    reviewImports,
    reviewDefinitions,
    ...(scope && {
      translationAge: {
        removedLines,
        readers: Object.fromEntries(
          [...readers].map(([key, found]) => [
            key,
            Object.fromEntries(
              Object.entries(found).map(([lang, { tooltips, shared }]) => [
                lang,
                [...tooltips, ...idsOf(shared)],
              ]),
            ),
          ]),
        ),
        english: list(
          Object.values(input.perks),
          ({ hash }) => hash,
          (row) =>
            'editor' in row ? languages.filter((lang) => row.editor[lang]?.englishFallback) : [],
        ),
        usableUntil: Object.fromEntries(
          published.store.entries.flatMap(({ id, tombstone, definitions }) => {
            const dates = Object.fromEntries(
              languages.flatMap((lang) => {
                const until =
                  lang === 'en'
                    ? undefined
                    : translationUsableUntil(definitions.en, definitions[lang]?.sourceUpdatedAt);
                return until === undefined ? [] : [[lang, new Date(until).toISOString()]];
              }),
            );
            return tombstone || !Object.keys(dates).length ? [] : [[id, dates]];
          }),
        ),
      },
    }),
  };
}
