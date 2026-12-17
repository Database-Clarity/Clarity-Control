import {
  extractBlocks,
  extractVariables,
  globalAggregateKind,
  globalBodyIssue,
  globalNameIssue,
  globalReferenceSpans,
  languages,
  rewriteTooltipGlobals,
  validateGlobalAdditions,
  validateTextWithReads,
  type GlobalKind,
  type Lang,
  type MarkupGlobals,
  type Tooltip,
  type TooltipValidationIssue,
} from '@clarity/core';
import type { EditorData } from '../../stores/data';
import type { Change } from '../api';
import { changedLibraries, renamedTooltips, savedGlobals } from '../globalDrafts';

export type SaveIssue = TooltipValidationIssue & {
  /** The stable ID when the issue is about a global of this save. */
  global?: string;
};
export interface GlobalRow {
  id: string;
  kind: GlobalKind;
  /** The saved name; undefined for a new global. */
  previous?: string;
  name: string;
  /** Masked like a tooltip's: conflict blocks read as "mine". */
  base: Tooltip | null;
  next: Tooltip;
}

/**
 * A save with globals, as its tooltips meet it: every rename already applied to the saved texts
 * and to the tooltips of this save, and the documents 1, 2, and 3 before and after the save.
 */
export function splitGlobals(
  changes: readonly Change[],
  data: EditorData,
  masked: (tooltip: Tooltip) => Tooltip,
) {
  const rows = changes.flatMap(({ global: id, base, next }): GlobalRow[] =>
    id
      ? [
          {
            id,
            kind: globalAggregateKind(next.hash),
            previous: base?.custom?.name,
            name: next.custom!.name,
            base: base && masked(base),
            next: masked(next),
          },
        ]
      : [],
  );
  if (!rows.length) return;
  const { tooltips } = data.bundle;
  const renamed = rows.filter(
    ({ previous, name, next }) => previous !== undefined && previous !== name && !next.archive,
  );
  const renames = renamed.map(({ kind, previous, name }) => ({ kind, from: previous!, to: name }));
  // A rename alone changes no output, so it belongs to both sides of the comparison.
  const before = renames.length
    ? {
        ...tooltips,
        ...renamedTooltips(tooltips, renames),
        ...changedLibraries(
          tooltips,
          renamed.map(({ base, next }) => ({ base, next: { ...base!, custom: next.custom } })),
        ),
      }
    : tooltips;
  const after = changedLibraries(tooltips, rows);
  return {
    rows,
    data: before === tooltips ? data : { ...data, bundle: { ...data.bundle, tooltips: before } },
    after,
    changes: changes.flatMap((change) =>
      change.global
        ? []
        : [
            {
              ...change,
              base: change.base && rewriteTooltipGlobals(change.base, renames),
              next: rewriteTooltipGlobals(change.next, renames),
            },
          ],
    ),
    changed: changedGlobals(before, after, new Set(rows.filter(withdraws).map(keyOf))),
  };
}

const keyOf = ({ kind, name }: { kind: GlobalKind; name: string }) => `${kind}:${name}`;
/** Nothing may use it afterwards: the global goes, or the English every language falls back to. */
const withdraws = ({ base, next }: GlobalRow) =>
  !!next.archive || (!!base?.text.en && !next.text.en);

const libraries = [
  { hash: 2, kind: 'variables', label: (name: string) => `the global variable "${name}"` },
  { hash: 3, kind: 'titles', label: (name: string) => `the global title "${name}"` },
  { hash: 1, kind: 'exports', label: (name: string) => `the global export "${name}"` },
] as const;
const declared = (kind: GlobalKind, text: string) =>
  kind === 'variables'
    ? extractVariables(text)
    : extractBlocks(text, kind === 'titles' ? 'title' : 'export');

export interface ChangedGlobal {
  kind: GlobalKind;
  name: string;
  label: string;
}
/** Per language, the globals whose text this save changes. Withdrawn ones have their own check. */
function changedGlobals(
  before: Readonly<Record<string, Tooltip>>,
  after: Readonly<Record<string, Tooltip>>,
  withdrawn: ReadonlySet<string>,
): Map<Lang, ChangedGlobal[]> {
  const changed = new Map<Lang, ChangedGlobal[]>();
  for (const lang of languages)
    for (const { hash, kind, label } of libraries) {
      const old = declared(kind, before[hash]?.text[lang]?.text ?? '');
      const next = declared(kind, after[hash]?.text[lang]?.text ?? '');
      for (const name of new Set([...Object.keys(old), ...Object.keys(next)]))
        if (old[name] !== next[name] && !withdrawn.has(`${kind}:${name}`))
          changed.set(lang, [...(changed.get(lang) ?? []), { kind, name, label: label(name) }]);
    }
  return changed;
}

const refers = (text: string, kind: GlobalKind, name: string) =>
  text.includes(name) && globalReferenceSpans(text, kind).some((span) => span.name === name);
export const refersTo = (text: string, globals: readonly ChangedGlobal[]) =>
  globals.find(({ kind, name }) => refers(text, kind, name));

const listed = 8;

/** What each global of the save gets wrong by itself, and what would still use a removed one. */
export function globalIssues(
  { rows, after }: NonNullable<ReturnType<typeof splitGlobals>>,
  /** Every tooltip as this save leaves it. */
  tooltips: Readonly<Record<string, Tooltip>>,
  data: EditorData,
  globalsFor: (hash: number, lang: Lang, saved?: boolean) => MarkupGlobals,
): SaveIssue[] {
  const entries = savedGlobals(data.bundle).filter((entry) => !entry.tombstone);
  const issues: SaveIssue[] = [];
  for (const row of rows) {
    const { id, kind, name, previous, base, next } = row;
    const report = (
      message: string,
      lang: Lang = 'en',
      severity: SaveIssue['severity'] = 'error',
    ) => issues.push({ severity, message, from: 0, to: 0, hash: next.hash, lang, global: id });
    if (withdraws(row)) {
      const users = [
        ...Object.values(tooltips)
          .filter(
            ({ hash, text }) =>
              hash > 3 && Object.values(text).some((cell) => refers(cell.text, kind, name)),
          )
          .map(
            ({ hash, custom }) =>
              `"${data.items[hash]?.name ?? custom?.name ?? `Tooltip ${hash}`}" (${hash})`,
          ),
        ...libraries.flatMap((library) => [
          ...new Set(
            Object.values(after[library.hash]?.text ?? {}).flatMap((cell) =>
              Object.entries(declared(library.kind, cell.text))
                .filter(([other, body]) => other !== name && refers(body, kind, name))
                .map(([other]) => library.label(other)),
            ),
          ),
        ]),
      ];
      if (users.length)
        report(
          `${name} is still used by ${users.slice(0, listed).join(', ')}${users.length > listed ? `, and ${users.length - listed} more` : ''}. Change them in this save, or keep the global.`,
        );
      if (next.archive) continue;
    }
    if (name !== previous) {
      const issue = globalNameIssue(kind, name);
      if (issue) report(`${issue}.`);
      // A name freed by the same save stays taken: old texts could mean either global.
      const taken =
        entries.some((entry) => entry.id !== id && entry.kind === kind && entry.name === name) ||
        rows.some((other) => other.id !== id && !other.next.archive && keyOf(other) === keyOf(row));
      if (taken) report(`Another global is already named ${name}.`);
      else
        for (const issue of validateGlobalAdditions(
          { base: null, next: declaration(row) },
          tooltips,
        ))
          issues.push({ ...issue, global: id });
    }
    if (!Object.keys(next.text).length) report(`${name}: write a text first.`);
    for (const lang of languages) {
      const body = next.text[lang]?.text;
      if (body === undefined || (body === base?.text[lang]?.text && name === previous)) continue;
      const issue = globalBodyIssue(kind, name, body);
      if (issue) {
        report(`${issue}.`, lang);
        continue;
      }
      if (body === base?.text[lang]?.text) continue;
      // Only a warning: a global may rely on what its tooltips define. Those are checked too.
      for (const { message, severity } of validateTextWithReads(
        body,
        lang,
        globalsFor(next.hash, lang),
        false,
        next.hash,
        data.aliases,
      ).issues)
        if (message.startsWith('Unknown ') || (severity === 'error' && kind !== 'variables'))
          report(message, lang, 'warning');
    }
  }
  return issues;
}

/** The global alone, as its document declares it. */
function declaration({ kind, name, next }: GlobalRow): Tooltip {
  return {
    ...next,
    text: Object.fromEntries(
      Object.entries(next.text).map(([lang, cell]) => [
        lang,
        {
          ...cell,
          text:
            kind === 'variables'
              ? `var ${name} = ${cell.text || 'empty'}`
              : `${kind === 'titles' ? 'title' : 'export'} ${name} (\n${cell.text}\n)`,
        },
      ]),
    ),
  };
}
