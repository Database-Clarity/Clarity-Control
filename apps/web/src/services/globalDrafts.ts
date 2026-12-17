import {
  globalAggregateKind,
  globalDocument,
  globalLibraries,
  rewriteGlobalRenames,
  rewriteTooltipGlobals,
  type GlobalChange,
  type GlobalRecord,
  type GlobalRename,
  type Lang,
  type Tooltip,
} from '@clarity/core';
import type { Bundle } from './bundle';
import { isGlobalKey } from './draftKeys';
import type { Drafts } from './draftStorage';

/** What the editor calls one global of this kind. */
export const globalKindLabel = (kind: GlobalRecord['kind']) =>
  kind === 'variables' ? 'Variable' : kind === 'exports' ? 'Export' : 'Title';

type Tooltips = Readonly<Record<string, Tooltip>>;

/** Every saved global as this tab knows it, its own saves included, removed ones too. */
export const savedGlobals = (
  bundle: Pick<Bundle, 'globals' | 'savedGlobals'>,
): readonly GlobalRecord[] => bundle.savedGlobals ?? bundle.globals?.entries ?? [];

/** The documents 1, 2, and 3 with `changes` applied; only the ones a catalogue has or needs. */
export function changedLibraries(
  tooltips: Tooltips,
  changes: readonly Pick<GlobalChange, 'base' | 'next'>[],
): Record<string, Tooltip> {
  return Object.fromEntries(
    Object.entries(globalLibraries(tooltips, changes)).filter(
      ([hash, document]) => tooltips[hash] || Object.keys(document.text).length,
    ),
  );
}

/** Every tooltip whose text names a renamed global, rewritten as the Action rewrites it. */
export function renamedTooltips(
  tooltips: Tooltips,
  renames: readonly GlobalRename[],
): Record<string, Tooltip> {
  if (!renames.length) return {};
  // The exact rewrite parses the text: only texts that hold an old name at all need it.
  const names = renames.map(({ from }) => from);
  return Object.fromEntries(
    Object.entries(tooltips).flatMap(([hash, tooltip]) => {
      if (
        Number(hash) <= 3 ||
        !Object.values(tooltip.text).some(({ text }) => names.some((name) => text.includes(name)))
      )
        return [];
      const next = rewriteTooltipGlobals(tooltip, renames);
      return next === tooltip ? [] : [[hash, next]];
    }),
  );
}

/** The renames that saving `records` makes to the globals of `bundle`. */
export function globalRenames(
  bundle: Pick<Bundle, 'globals' | 'savedGlobals'>,
  records: readonly GlobalRecord[],
): GlobalRename[] {
  const saved = new Map(savedGlobals(bundle).map((entry) => [entry.id, entry]));
  return records.flatMap((entry) => {
    const before = saved.get(entry.id);
    return before && !entry.tombstone && before.name !== entry.name
      ? [{ kind: entry.kind, from: before.name, to: entry.name }]
      : [];
  });
}

/**
 * `bundle` with these saved globals in it: their records, the documents 1, 2, and 3, and the new
 * names wherever a rename applies. The next built bundle holds the same. `globals` stays as it was
 * fetched: Review tells what is published from it.
 */
export function withSavedGlobals(bundle: Bundle, records: readonly GlobalRecord[]): Bundle {
  if (!records.length) return bundle;
  const renames = globalRenames(bundle, records);
  const saved = new Map(savedGlobals(bundle).map((entry) => [entry.id, entry]));
  const libraries = changedLibraries(
    bundle.tooltips,
    records.map((entry) => {
      const before = saved.get(entry.id);
      return {
        base: before && !before.tombstone ? globalDocument(before) : null,
        next: globalDocument(entry),
      };
    }),
  );
  const stored = new Set(records.map(({ id }) => id));
  for (const entry of records) saved.set(entry.id, entry);
  const entries = [...saved.values()].map((entry) =>
    stored.has(entry.id) ? entry : renamedRecord(entry, renames),
  );
  return {
    ...bundle,
    savedGlobals: entries,
    tooltips: { ...bundle.tooltips, ...renamedTooltips(bundle.tooltips, renames), ...libraries },
  };
}

function renamedRecord(entry: GlobalRecord, renames: readonly GlobalRename[]): GlobalRecord {
  if (!renames.length || entry.tombstone) return entry;
  let changed = false;
  const definitions = { ...entry.definitions };
  for (const [lang, definition] of Object.entries(definitions)) {
    const body = rewriteGlobalRenames(definition.body, renames);
    if (body === definition.body) continue;
    definitions[lang as Lang] = { ...definition, body };
    changed = true;
  }
  return changed ? { ...entry, definitions } : entry;
}

const globalDrafts = new WeakMap<Drafts, [string, Drafts[string]][]>();
/** The drafts that are globals, with their stable IDs. */
export function draftedGlobals(drafts: Drafts): readonly (readonly [string, Drafts[string]])[] {
  let found = globalDrafts.get(drafts);
  if (!found)
    globalDrafts.set(
      drafts,
      (found = Object.entries(drafts).filter(([key]) => isGlobalKey(key))),
    );
  return found;
}

const withoutGlobals = new WeakMap<Drafts, Drafts>();
/** The drafts of tooltips alone. */
export function tooltipDrafts(drafts: Drafts): Drafts {
  if (!draftedGlobals(drafts).length) return drafts;
  let tooltips = withoutGlobals.get(drafts);
  if (!tooltips)
    withoutGlobals.set(
      drafts,
      (tooltips = Object.fromEntries(Object.entries(drafts).filter(([key]) => !isGlobalKey(key)))),
    );
  return tooltips;
}

/** The globals a person can open: the saved ones under their drafted names, and new drafts. */
export function listedGlobals(bundle: Bundle, drafts: Drafts) {
  const drafted = new Map(draftedGlobals(drafts));
  const saved = savedGlobals(bundle)
    .filter((entry) => !entry.tombstone && !drafted.has(entry.id))
    .map(({ id, kind, name, definitions }) => ({
      id,
      kind,
      name,
      definitions: Object.fromEntries(
        Object.entries(definitions).map(([lang, { body }]) => [lang, body]),
      ) as Partial<Record<Lang, string>>,
    }));
  return [
    ...saved,
    ...[...drafted].map(([id, { next }]) => ({
      id,
      kind: globalAggregateKind(next.hash),
      name: next.custom?.name ?? '',
      definitions: Object.fromEntries(
        Object.entries(next.text).map(([lang, { text }]) => [lang, text]),
      ) as Partial<Record<Lang, string>>,
    })),
  ];
}

const projected = new WeakMap<Drafts, { tooltips: Tooltips; drafts: Drafts }>();
let latest:
  { tooltips: Tooltips; documents: Tooltip[]; libraries: Record<string, Tooltip> } | undefined;

/**
 * The drafts as previews read them: a global's draft shows through the documents 1, 2, and 3, so
 * everything that uses it shows the edit at once. A renamed global answers to both names until
 * the save rewrites the old one.
 */
export function libraryDrafts(tooltips: Tooltips, drafts: Drafts): Drafts {
  const known = projected.get(drafts);
  if (known?.tooltips === tooltips) return known.drafts;
  const globals = draftedGlobals(drafts);
  let result = drafts;
  if (globals.length) {
    const documents = globals.map(([, { next }]) => next);
    if (
      latest?.tooltips !== tooltips ||
      latest.documents.length !== documents.length ||
      documents.some((document, index) => document !== latest!.documents[index])
    ) {
      let libraries: Record<string, Tooltip> = {};
      try {
        libraries = changedLibraries(
          tooltips,
          globals.flatMap(([, { base, next }]) => {
            const saved = base.custom;
            if (!saved || next.archive || saved.name === next.custom?.name)
              return [{ base: saved ? base : null, next }];
            return [
              { base, next: { ...next, custom: saved } },
              { base: null, next },
            ];
          }),
        );
      } catch {
        // Documents that cannot be read as globals: previews keep the saved ones.
      }
      latest = { tooltips, documents, libraries };
    }
    result = { ...tooltipDrafts(drafts) };
    for (const [hash, next] of Object.entries(latest.libraries))
      result[hash] = { base: tooltips[hash] ?? { ...next, text: {} }, next };
  }
  projected.set(drafts, { tooltips, drafts: result });
  return result;
}
