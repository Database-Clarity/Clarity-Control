import { merge3 } from '../../../../packages/core/src/merge3.js';
import {
  globalBodyIssue,
  globalDocument,
  globalNameIssue,
  globalRenameLimit,
  type GlobalChange,
} from '../../../../packages/core/src/globals/document.js';
import {
  globalAggregateHash,
  globalAggregateKind,
  legacyEnhancedArrowGlobalId,
  type GlobalDefinition,
  type GlobalRecord,
} from '../../../../packages/core/src/globals/model.js';
import { globalTextIssue } from '../../../../packages/core/src/globals/inPlace.js';
import { globalKeepsTranslation, globalNeedsEnglish } from '../../../../packages/core/src/languageLines.js';
import { newLineUses } from '../../../../packages/core/src/lineReaders.js';
import { isMarkupOnly } from '../../../../packages/core/src/markup/braces.js';
import type { RemovedLine } from '../../../../packages/core/src/removedLines.js';
import { replacedEnglish } from '../../../../packages/core/src/translationAge.js';
import { resolveAlias, type Aliases } from '../../../../packages/core/src/aliases.js';
import { languages, type Lang } from '../../../../packages/core/src/languages.js';
import type { Tooltip } from '../../../../packages/core/src/schemas.js';
import { HttpError } from '../http.js';
import { canEditLanguage, type Access } from '../permissions.js';
import { entrySchema, globalFileBytes, limits } from './model.js';

export interface GlobalSaveConflict extends GlobalChange {
  hash: number;
  /** The saved global now; null when it was removed. */
  head: Tooltip | null;
  entry: GlobalRecord | null;
  fields: string[];
}
export interface GlobalPlan {
  before: GlobalRecord | null;
  entry: GlobalRecord;
  /** The languages whose definition this save changes, adds, or removes. */
  langs: Lang[];
  changed: boolean;
  /**
   * Needs every saved, live, and scheduled text (a new or changed name, or a removal). Only the
   * Action can read those, so such a save lands through the staged route.
   */
  structural: boolean;
}

const textOf = (document: Tooltip | null, lang: Lang) => document?.text[lang]?.text;
const sameContent = (a: Tooltip, b: Tooltip) =>
  a.custom?.name === b.custom?.name &&
  !a.archive === !b.archive &&
  languages.every((lang) => textOf(a, lang) === textOf(b, lang));

function refuse(issue: string | undefined) {
  if (issue) throw new HttpError(422, issue);
}

/** What the person did to the global they had open, against their role. */
function authorize(access: Access, { base, next, translationRevisions }: GlobalChange) {
  const allowed = (roles: Access['role'][]) => {
    if (!roles.includes(access.role)) throw new HttpError(403, 'Permission denied');
  };
  if (!base) allowed(['trial', 'editor', 'maintainer']);
  if (next.archive || (base?.text.en && !next.text.en)) allowed(['maintainer']);
  if (base && base.custom?.name !== next.custom?.name) allowed(['editor', 'maintainer']);
  for (const lang of languages)
    if (textOf(base, lang) !== textOf(next, lang) && !canEditLanguage(access, lang))
      throw new HttpError(403, 'Permission denied');
  for (const lang of confirmedLanguages(translationRevisions))
    if (!canEditLanguage(access, lang))
      throw new HttpError(403, 'You may confirm only languages you can edit');
}

const confirmedLanguages = (revisions: GlobalChange['translationRevisions']) =>
  languages.filter((lang) => lang !== 'en' && revisions?.[lang]);

/**
 * "Still correct": the translation keeps its text and counts as checked against the English its
 * reader had open, which has to be the saved one. Nothing here is taken from the request but that
 * claim. Undefined: a later save already covers this English (or this one landed before).
 */
function confirmTranslation(
  { base, translationRevisions }: GlobalChange,
  stored: GlobalRecord,
  merged: Tooltip,
  lang: Exclude<Lang, 'en'>,
  stamp: { revision: string; updatedAt: string; updatedBy: string },
): GlobalDefinition | undefined {
  const proof = translationRevisions![lang]!;
  const { [lang]: definition, en: english } = stored.definitions;
  const marked = `${stored.name} (${lang})`;
  if (proof.restore || !base)
    throw new HttpError(422, `${marked}: invalid translation revision`);
  if (!english || Date.parse(proof.sourceUpdatedAt) !== Date.parse(english.updatedAt))
    throw new HttpError(
      422,
      `${marked}: English changed after you opened it. Compare the translation with the new English, then mark it again`,
    );
  if (
    !definition ||
    definition.body !== textOf(base, lang) ||
    definition.body !== textOf(merged, lang)
  )
    throw new HttpError(
      422,
      `${marked}: the translation changed after you opened it. Check it again before you mark it as still correct`,
    );
  if (
    !definition.sourceUpdatedAt ||
    Date.parse(definition.sourceUpdatedAt) >= Date.parse(english.updatedAt)
  )
    return undefined;
  return {
    ...definition,
    ...stamp,
    sourceRevision: english.revision,
    sourceUpdatedAt: english.updatedAt,
  };
}

/**
 * Merges one global change into the saved entry, for a direct save (Worker) and a staged one
 * (Action) alike. Every stamp is the server's; languages merge independently, as a tooltip's do.
 */
export function planGlobalChange(
  change: GlobalChange,
  stored: GlobalRecord | null,
  access: Access,
  login: string,
  at: string,
  revision: string,
  aliases?: Aliases,
  /** The translation age rule, where it is on. */
  age?: { lines: readonly RemovedLine[] },
): GlobalPlan | { conflict: GlobalSaveConflict } {
  const { id, base, next } = change;
  if (stored && (stored.id !== id || globalAggregateHash(stored.kind) !== next.hash))
    throw new HttpError(409, 'This global has another identity on the server');
  authorize(access, change);
  const head = stored && globalDocument(stored);
  const conflict = (fields: string[]) => ({
    conflict: {
      ...change,
      hash: next.hash,
      head: head?.archive ? null : head,
      entry: stored,
      fields,
    },
  });
  // A lost reply: this exact creation or removal already landed.
  if (stored && head && (base ? next.archive && head.archive : sameContent(head, next)))
    return { before: stored, entry: stored, langs: [], changed: false, structural: false };
  if (base ? !head || head.archive : head) return conflict(['$exists']);
  const kind = globalAggregateKind(next.hash);
  const name = next.custom!.name;
  if (kind === 'variables' && stored?.name === 'e') {
    if (!next.archive || id !== legacyEnhancedArrowGlobalId)
      throw new HttpError(422, 'The enhanced arrow is protected');
  }
  if (next.archive) {
    // Somebody edited what is about to be removed: ask first.
    if (!stored || !sameContent(base!, head!)) return conflict(['$exists']);
    return {
      before: stored,
      entry: { ...stored, revision, tombstone: { by: login, at } },
      langs: [],
      changed: true,
      structural: true,
    };
  }

  const result = base && head ? merge3(base, head, next) : { ok: true as const, merged: next };
  if (!result.ok) return conflict(result.conflicts.map(({ field }) => field));
  const { merged } = result;
  // A global comes, goes, and gets its name in English only; another language translates its text.
  for (const lang of languages) {
    if (lang === 'en') continue;
    const had = textOf(head, lang) !== undefined;
    const has = textOf(merged, lang) !== undefined;
    if (had && !has) refuse(globalKeepsTranslation(name, lang));
    if (!had && has && textOf(merged, 'en') === undefined) refuse(globalNeedsEnglish(name));
  }
  const entry: GlobalRecord = stored
    ? structuredClone(stored)
    : { version: 1, id, kind, name, revision, definitions: {}, nameHistory: [] };
  const renamed = stored !== null && merged.custom!.name !== stored.name;
  if (!stored || renamed) refuse(globalNameIssue(kind, merged.custom!.name));
  if (!stored && !Object.keys(merged.text).length) refuse(`${name}: write a text first`);
  if (renamed) {
    if (stored.nameHistory.length >= globalRenameLimit)
      refuse(
        `${stored.name} was already renamed ${globalRenameLimit} times. Keep this name, or create a new global`,
      );
    entry.nameHistory.push({ name: stored.name, revision: stored.revision, at, by: login });
    entry.name = merged.custom!.name;
  }
  const langs: Lang[] = [];
  // English is first in `languages`: a translation in the same save belongs to the new English.
  for (const lang of languages) {
    const body = textOf(merged, lang);
    if (body === textOf(head, lang)) {
      if (renamed && body !== undefined) refuse(globalBodyIssue(kind, entry.name, body));
      continue;
    }
    langs.push(lang);
    if (body === undefined) {
      const removed = entry.definitions[lang];
      delete entry.definitions[lang];
      if (age && lang === 'en' && removed) {
        const replaced = replacedEnglish(removed, { updatedAt: at }, Date.parse(at));
        entry.removedEnglish = { updatedAt: at, ...(replaced && { replaced }) };
      }
      continue;
    }
    refuse(globalBodyIssue(kind, entry.name, body));
    const issue = globalTextIssue(body, aliases);
    refuse(issue && `${entry.name} (${lang}): ${issue}`);
    const english = entry.definitions.en;
    const seen = base?.text.en?.updatedAt;
    // Another save changed the English this translator had open: the translation is behind it.
    const behind = !!english && !!seen && !langs.includes('en') && Date.parse(seen) < Date.parse(english.updatedAt);
    const provenance = entry.definitions[lang]?.provenance;
    const old = entry.definitions[lang];
    // Other markup on the same words is no English change: no translation starts to age by it.
    const kept = age && lang === 'en' && old && isMarkupOnly(old.body, body) ? old : undefined;
    const updatedAt = kept?.updatedAt ?? at;
    const earlier = lang === 'en' ? (old ?? entry.removedEnglish) : undefined;
    const replaced = age
      ? replacedEnglish(earlier, { updatedAt }, Date.parse(at))
      : earlier?.replaced;
    if (lang === 'en') delete entry.removedEnglish;
    entry.definitions[lang] = {
      body,
      revision,
      updatedAt,
      updatedBy: kept?.updatedBy ?? login,
      ...(replaced && { replaced }),
      ...(lang !== 'en' &&
        english &&
        (behind
          ? { sourceUpdatedAt: seen }
          : { sourceRevision: english.revision, sourceUpdatedAt: english.updatedAt })),
      // Real migration ancestry is kept; a new definition never gets any.
      ...(provenance && { provenance }),
    };
  }
  for (const lang of confirmedLanguages(change.translationRevisions)) {
    const confirmed =
      stored &&
      confirmTranslation(change, stored, merged, lang as Exclude<Lang, 'en'>, {
        revision,
        updatedAt: at,
        updatedBy: login,
      });
    if (!confirmed) continue;
    entry.definitions[lang] = confirmed;
    langs.push(lang);
  }
  const changed = !stored || renamed || langs.length > 0;
  if (changed) entry.revision = revision;
  const checked = entrySchema.safeParse(entry);
  if (!checked.success)
    throw new HttpError(422, `${entry.name}: ${checked.error.issues[0]?.message ?? 'invalid'}`);
  if (globalFileBytes(checked.data) > limits.fileBytes)
    throw new HttpError(422, `${entry.name}: the texts of all languages together are too long`);
  return {
    before: stored,
    entry: checked.data,
    langs,
    changed,
    structural:
      !stored ||
      renamed ||
      (langs.includes('en') && !entry.definitions.en) ||
      // Only the Action can tell whether that language still uses it.
      (!!age && langs.some((lang) => !entry.definitions[lang])) ||
      // Only the Action can tell whether English has the line again.
      !!newLines({ before: stored, entry: checked.data }, age?.lines ?? [], aliases ?? {}).length,
  };
}

/** The removed lines that a planned save newly uses in a shared text. */
export const newLines = (
  { before, entry }: Pick<GlobalPlan, 'before' | 'entry'>,
  lines: readonly RemovedLine[],
  aliases: Aliases,
) => {
  const texts = (record: GlobalRecord | null) =>
    Object.fromEntries(
      Object.entries(record?.definitions ?? {}).map(([lang, { body }]) => [lang, { text: body }]),
    );
  return lines.length && !entry.tombstone
    ? newLineUses({ before: texts(before), after: texts(entry) }, lines, (hash) =>
        resolveAlias(hash, aliases),
      )
    : [];
};

/** `Clarity-Globals: <id>=en,de`, beside the tooltip trailers of the same commit. */
export const globalsTrailer = (plans: readonly GlobalPlan[]) =>
  plans.length
    ? `\nClarity-Globals: ${plans
        .map(
          ({ before, entry, langs }) =>
            `${entry.id}=${[
              ...(before ? [] : ['created']),
              ...(entry.tombstone ? ['removed'] : []),
              ...(before && before.name !== entry.name ? ['renamed'] : []),
              ...langs,
            ].join(',')}`,
        )
        .join(';')}`
    : '';
