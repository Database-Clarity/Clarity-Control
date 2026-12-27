import { z } from 'zod';
import { reconcileGlobalStore } from '../globalsRelease/compose.js';
import { languages, type Lang } from '../languages.js';
import { reservedNamePattern, variableReferences } from '../markup/braces.js';
import { extractBlocks, extractVariables } from '../markup/syntax.js';
import { tooltipSchema, type Tooltip } from '../schemas.js';
import { translationRevisionsSchema } from '../translationRevision.js';
import {
  globalAggregateHash,
  globalAggregateKind,
  globalIdSchema,
  validGlobalName,
  type GlobalRecord,
} from './model.js';
import { inventoryGlobals, projectGlobals } from './projection.js';
import { rewriteGlobalRenames, type GlobalRename } from './references.js';

export const globalDocumentCategory = 'globals';

/**
 * A global in the shape drafts, diffs, conflicts, and saves already use: the hash names its kind
 * (1, 2, or 3), the custom name is its name, and a removed global is an archived document. Its
 * identity is the stable ID beside it, never the hash.
 */
export function globalDocument(record: GlobalRecord): Tooltip {
  const named = { name: record.name, categoryId: globalDocumentCategory };
  const text: Tooltip['text'] = {};
  for (const [lang, definition] of Object.entries(record.definitions))
    text[lang as Lang] = {
      text: definition.body,
      updatedAt: definition.updatedAt,
      updatedBy: definition.updatedBy,
      ...(definition.sourceUpdatedAt && { sourceUpdatedAt: definition.sourceUpdatedAt }),
    };
  const document: Tooltip = {
    hash: globalAggregateHash(record.kind),
    custom: named,
    associated: [],
    text,
  };
  return record.tombstone ? removedGlobalDocument(document, record.tombstone.at) : document;
}

export function removedGlobalDocument(document: Tooltip, removedAt: string): Tooltip {
  return {
    ...document,
    archive: { removedAt, lastSeen: { ...document.custom!, manifestVersion: '' } },
  };
}

/**
 * One global in a save: the document the edit started from (null: a new global, under an ID the
 * browser chose) and the edited one. Only names, texts, and removal are read from it.
 * `translationRevisions` marks translations as still correct, with the field a tooltip's save has.
 */
export const globalChangeSchema = z
  .object({
    id: globalIdSchema,
    base: tooltipSchema.nullable(),
    next: tooltipSchema,
    translationRevisions: translationRevisionsSchema.optional(),
  })
  .strict()
  .refine(
    ({ base, next }) =>
      [1, 2, 3].includes(next.hash) &&
      !!next.custom?.name &&
      (!base || (base.hash === next.hash && !!base.custom?.name && !base.archive)),
    { message: 'Invalid global change' },
  );
export type GlobalChange = z.infer<typeof globalChangeSchema>;

/** The longest name and text one definition may have. */
export const globalNameLimit = 128;
export const globalBodyLimit = 8_192;
/** How often one global can be renamed: its former names stay with it. */
export const globalRenameLimit = 32;
/**
 * How many new globals can wait for their first publication. Every one of them is planned again
 * for the review at each run of the publisher, so without a limit they could stop it for everyone.
 */
export const unpublishedGlobalLimit = 200;

/** Why a global cannot have this name; undefined when it can. */
export function globalNameIssue(kind: GlobalRecord['kind'], name: string): string | undefined {
  if (kind === 'variables' && name === 'e') return 'The legacy enhanced arrow name is reserved';
  if (
    name.length > globalNameLimit ||
    !validGlobalName(kind, name) ||
    (kind === 'variables' && reservedNamePattern.test(name))
  )
    return `${name}: this name cannot be used for a global`;
}

/** Why a name is not free yet, though no saved global has it: the published one still does. */
export const heldNameMessage = (name: string, removed: boolean) =>
  `${name} was ${removed ? 'removed' : 'renamed'}, but the ${removed ? 'removal' : 'rename'} is not published yet. Publish it in Review, or use another name.`;

/** Why a global cannot hold this text; undefined when it can. */
export function globalBodyIssue(
  kind: GlobalRecord['kind'],
  name: string,
  body: string,
): string | undefined {
  if (body.length > globalBodyLimit)
    return `${name}: this text is longer than ${globalBodyLimit} characters`;
  if (kind !== 'variables' && !body.trim()) return `${name}: write a text first`;
  const block = kind === 'exports' ? 'export' : 'title';
  const text =
    kind === 'variables' ? `var ${name} = ${body || 'empty'}` : `${block} ${name} (\n${body}\n)`;
  const parsed = kind === 'variables' ? extractVariables(text) : extractBlocks(text, block);
  if (
    /\r/.test(body) ||
    (kind === 'variables' && /\n/.test(body)) ||
    parsed[name] !== body ||
    // Comment delimiters would change the declaration after resolver preparation.
    /\/\*|\*\/|(^|\s)\/\//.test(body)
  )
    return `${name}: this text cannot be stored in a global`;
  // Filled in again wherever it stands, such a text grows without end.
  if (kind === 'variables' && variableReferences(body).some((used) => used.name === name))
    return `${name}: a variable cannot use itself`;
}

/**
 * The compatibility documents (tooltips 1, 2, and 3) with these changes of globals applied, for
 * previews and checks in the browser. The Action writes the real ones from the stored entries.
 * Names find the declarations, so documents that lag behind the entries still work. A name or text
 * that cannot be stored keeps its saved declaration. A rename also rewrites the old name in every
 * other global, as the Action does; tooltips are the caller's (`rewriteTooltipGlobals`).
 */
export function globalLibraries(
  tooltips: Readonly<Record<string, Tooltip>>,
  changes: readonly Pick<GlobalChange, 'base' | 'next'>[],
): Record<string, Tooltip> {
  let sequence = 0;
  const newId = () => `g_local${String(++sequence).padStart(6, '0')}`;
  const { entries, aggregates } = inventoryGlobals(
    [1, 2, 3].map((hash) => tooltips[hash] ?? { hash, associated: [], text: {} }),
    {
      repository: 'local',
      revision: 'saved',
      locate: (hash, lang) => ({ path: `tooltips/${hash}.json`, selector: ['text', lang, 'text'] }),
    },
    newId,
  );
  const renames: GlobalRename[] = [];
  for (const { base, next } of changes) {
    const kind = globalAggregateKind(next.hash);
    const name = next.custom!.name;
    let entry = entries.find(
      (item) => item.kind === kind && !item.tombstone && item.name === base?.custom?.name,
    );
    if (next.archive) {
      if (entry) entry.tombstone = { by: 'draft', at: next.archive.removedAt };
      continue;
    }
    const taken = entries.some(
      (item) => item !== entry && item.kind === kind && !item.tombstone && item.name === name,
    );
    const named = !taken && !(entry?.name === name ? undefined : globalNameIssue(kind, name));
    if (!entry) {
      if (!named) continue;
      entry = { version: 1, id: newId(), kind, name, revision: 'draft', definitions: {}, nameHistory: [] };
      entries.push(entry);
    }
    if (named && entry.name !== name) {
      renames.push({ kind, from: entry.name, to: name });
      entry.name = name;
    }
    for (const lang of languages) {
      const cell = next.text[lang];
      if (cell?.text === entry.definitions[lang]?.body) continue;
      if (!cell) delete entry.definitions[lang];
      else if (!globalBodyIssue(kind, entry.name, cell.text))
        entry.definitions[lang] = {
          body: cell.text,
          revision: 'draft',
          updatedAt: cell.updatedAt,
          updatedBy: cell.updatedBy,
        };
    }
  }
  if (renames.length)
    for (const entry of entries)
      for (const definition of Object.values(entry.definitions))
        definition.body = rewriteGlobalRenames(definition.body, renames);
  return projectGlobals(
    reconcileGlobalStore(aggregates, entries, { preserveNewLanguageSourceStamp: true }),
  );
}
