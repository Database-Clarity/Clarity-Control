import {
  definesLine,
  globalsInPlaceFenceSchema,
  lineSource,
  newLineUses,
  removedLinesPath,
  removedLinesSchema,
  resolveAlias,
  tooltipSchema,
  withReplacedEnglish,
  type Aliases,
  type GlobalRecord,
  type RemovedLine,
  type Tooltip,
} from '@clarity/core';
import type { GitHub } from './github.js';
import { HttpError } from './http.js';

/** The translation age rule for a save; absent where `translationAge` is off. */
export interface AgeRule {
  lines: readonly RemovedLine[];
  /** A saved tooltip, read only for a removed line that may have been written again. */
  saved(hash: number): Promise<Tooltip | null> | Tooltip | null;
}

/** From the stored switch and the removed lines, both read with the rest of the save. */
export function ageRule<T extends AgeRule['saved']>(
  fence: unknown,
  removed: unknown,
  destination: string,
  saved: T,
): (AgeRule & { saved: T }) | undefined {
  const { data } = globalsInPlaceFenceSchema.safeParse(fence);
  if (!data?.translationAge || data.destination !== destination) return undefined;
  if (removed === undefined || removed === null) return { lines: [], saved };
  const record = removedLinesSchema.safeParse(removed);
  if (!record.success || record.data.destination !== destination)
    throw new HttpError(502, `Invalid repository file: ${removedLinesPath}`);
  return { lines: record.data.lines, saved };
}

/** Reads a tooltip as saved at `head`: one request, and only when a use has to be checked. */
export const savedTooltip = (github: GitHub, head: string) => async (hash: number) => {
  const file = await github.file(`tooltips/${hash}.json`, head);
  return file && tooltipSchema.parse(file.value);
};

const newUses = (
  { lines }: AgeRule,
  before: Tooltip | null | undefined,
  after: Tooltip,
  aliases: Aliases,
) =>
  newLineUses({ hash: after.hash, before: before?.text, after: after.text }, lines, (hash) =>
    resolveAlias(hash, aliases),
  );

/** No language gains a use of a line that English has removed, unless English has it again. */
function refuseUses(
  after: Tooltip,
  uses: ReturnType<typeof newUses>,
  source: (hash: number) => Tooltip | null | undefined,
  globals: readonly GlobalRecord[] = [],
) {
  for (const { line, lang } of uses) {
    // The saved document of the shared texts does not have this save's own globals yet.
    const planned = globals.filter(({ kind, name }) => kind === line.kind && name === line.name);
    if (
      planned.length
        ? planned.some(({ tombstone, definitions }) => !tombstone && definitions.en)
        : definesLine(source(lineSource(line)), line)
    )
      continue;
    throw new HttpError(
      422,
      `Tooltip ${after.custom?.name || after.hash}${lang === 'en' ? '' : ` (${lang})`} uses ${line.name}, which was removed in English. Remove it from the text.`,
      { hash: after.hash },
    );
  }
}

/** The tooltips that define the removed lines which these changes newly use. */
export const usedSources = (
  rule: AgeRule,
  changes: readonly { base: Tooltip | null; next: Tooltip }[],
  aliases: Aliases,
): number[] => [
  ...new Set(
    changes.flatMap(({ base, next }) =>
      newUses(rule, base, next, aliases).map(({ line }) => lineSource(line)),
    ),
  ),
];

/**
 * The rule with the tooltips that `changes` need read at `head` in one go: a large save would run
 * out of requests one by one.
 */
export async function withSources(
  github: GitHub,
  head: string,
  rule: AgeRule | undefined,
  changes: readonly { base: Tooltip | null; next: Tooltip }[],
  aliases: Aliases,
): Promise<AgeRule | undefined> {
  if (!rule?.lines.length) return rule;
  const needed = usedSources(rule, changes, aliases).filter((hash) => !changed(changes, hash));
  if (needed.length < 2) return rule;
  const files = await github.files(
    needed.map((hash) => `tooltips/${hash}.json`),
    head,
  );
  const read = new Map(
    needed.map((hash, index) => {
      const file = files[index];
      return [hash, file ? tooltipSchema.parse(file.value) : null];
    }),
  );
  return { ...rule, saved: (hash) => (read.has(hash) ? read.get(hash)! : rule.saved(hash)) };
}

const changed = (changes: readonly { next: Tooltip }[], hash: number) =>
  changes.find(({ next }) => next.hash === hash)?.next;

/**
 * What a save of one tooltip does under the rule: English keeps the record of when it was
 * replaced, and a new use of a removed line is refused.
 */
export async function withAgeRule(
  rule: AgeRule | undefined,
  before: Tooltip | null,
  after: Tooltip,
  now: number,
  aliases: Aliases,
): Promise<Tooltip> {
  await refuseNewUses(rule, before, after, aliases);
  return withReplacedEnglish(before, after, rule && now);
}

/**
 * Refuses a new use of a line that English has removed. `saved` and `globals` are the whole save as
 * it will be stored: what the request says can be older than what others saved since.
 */
export async function refuseNewUses(
  rule: AgeRule | undefined,
  before: Tooltip | null,
  after: Tooltip,
  aliases: Aliases,
  { saved = [], globals }: { saved?: readonly Tooltip[]; globals?: readonly GlobalRecord[] } = {},
): Promise<void> {
  const uses = rule ? newUses(rule, before, after, aliases) : [];
  const sources = new Map<number, Tooltip | null>();
  for (const { line } of uses) {
    const hash = lineSource(line);
    if (!sources.has(hash))
      sources.set(
        hash,
        saved.find((tooltip) => tooltip.hash === hash) ?? (await rule!.saved(hash)),
      );
  }
  refuseUses(after, uses, (hash) => sources.get(hash), globals);
}

/**
 * What a tab started from, with the stored record of its English: a tab with older code drops it,
 * and that is no change.
 */
export const withStoredRecord = (stored: Tooltip, sent: Tooltip): Tooltip =>
  sent.text.en?.updatedAt === stored.text.en?.updatedAt
    ? withReplacedEnglish(stored, sent, undefined)
    : sent;

/** The same refusal for a batch save. Its record of English starts when the batch goes live. */
export function refuseBatchUses(
  rule: { lines: readonly RemovedLine[]; saved(hash: number): Tooltip | null } | undefined,
  changes: readonly { hash: number; before: Tooltip | null | undefined; next: Tooltip }[],
  aliases: Aliases,
) {
  if (!rule?.lines.length) return;
  for (const { before, next } of changes)
    refuseUses(
      next,
      newUses(rule, before, next, aliases),
      (hash) => changed(changes, hash) ?? rule.saved(hash),
    );
}
