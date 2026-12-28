import {
  definesLine,
  globalsInPlaceFenceSchema,
  globalsInPlacePath,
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
  /** Saved tooltips, read only for removed lines that may have been written again. */
  saved(hashes: number[]): Promise<(Tooltip | null)[]> | (Tooltip | null)[];
}

/**
 * From the stored switch and the removed lines, both read with the rest of the save. A file that
 * is broken, or that switches the rule on for another LIVE branch, stops the save. No removed lines
 * at all is normal, because the publisher writes that file only once the first line is removed.
 */
export function ageRule<T extends AgeRule['saved']>(
  fence: unknown,
  removed: unknown,
  destination: string,
  saved: T,
): (AgeRule & { saved: T }) | undefined {
  if (fence === undefined) return undefined;
  const { data } = globalsInPlaceFenceSchema.safeParse(fence);
  if (!data || (data.translationAge && data.destination !== destination))
    throw new HttpError(502, `Invalid repository file: ${globalsInPlacePath}`);
  if (!data.translationAge) return undefined;
  if (removed === undefined) return { lines: [], saved };
  const record = removedLinesSchema.safeParse(removed);
  if (!record.success || record.data.destination !== destination)
    throw new HttpError(502, `Invalid repository file: ${removedLinesPath}`);
  return { lines: record.data.lines, saved };
}

/** Reads tooltips as saved at `head`, all in one go: one by one, a large save would run out of requests. */
export const savedTooltips = (github: GitHub, head: string) => async (hashes: number[]) =>
  (
    await github.files(
      hashes.map((hash) => `tooltips/${hash}.json`),
      head,
    )
  ).map((file) => file && tooltipSchema.parse(file.value));

interface LineChange {
  before: Tooltip | null | undefined;
  after: Tooltip;
}

/** Each change with its new uses of removed lines, and the tooltips that would define those lines. */
function newUses({ lines }: Pick<AgeRule, 'lines'>, changes: readonly LineChange[], aliases: Aliases) {
  const found = changes.map(({ before, after }) => ({
    after,
    uses: newLineUses({ hash: after.hash, before: before?.text, after: after.text }, lines, (hash) =>
      resolveAlias(hash, aliases),
    ),
  }));
  const sources = new Set(found.flatMap(({ uses }) => uses.map(({ line }) => lineSource(line))));
  return { found, sources: [...sources] };
}

/** No language gains a use of a line that English has removed, unless English has it again. */
function refusal(
  { after, uses }: ReturnType<typeof newUses>['found'][number],
  sources: ReadonlyMap<number, Tooltip | null>,
  globals: readonly GlobalRecord[] = [],
): HttpError | undefined {
  for (const { line, lang } of uses) {
    // The saved document of the shared texts does not have this save's own globals yet.
    const planned = globals.filter(({ kind, name }) => kind === line.kind && name === line.name);
    if (
      planned.length
        ? planned.some(({ tombstone, definitions }) => !tombstone && definitions.en)
        : definesLine(sources.get(lineSource(line)), line)
    )
      continue;
    return new HttpError(
      422,
      `Tooltip ${after.custom?.name || after.hash}${lang === 'en' ? '' : ` (${lang})`} uses ${line.name}, which was removed in English. Remove it from the text.`,
      { hash: after.hash },
    );
  }
}

/**
 * Per change, why it is refused: a new use of a line that English has removed. `tooltips` and
 * `globals` are the whole save as it will be stored: what the request says can be older than what
 * others saved since.
 */
export async function newUseRefusals(
  rule: AgeRule | undefined,
  changes: readonly LineChange[],
  aliases: Aliases,
  { tooltips = [], globals }: { tooltips?: readonly Tooltip[]; globals?: readonly GlobalRecord[] } = {},
): Promise<(HttpError | undefined)[]> {
  if (!rule?.lines.length) return [];
  const { found, sources } = newUses(rule, changes, aliases);
  const known = new Map<number, Tooltip | null>(tooltips.map((tooltip) => [tooltip.hash, tooltip]));
  const missing = sources.filter((hash) => !known.has(hash));
  if (missing.length)
    for (const [index, tooltip] of (await rule.saved(missing)).entries())
      known.set(missing[index]!, tooltip);
  return found.map((change) => refusal(change, known, globals));
}

/** Refuses a save with such a change. */
export async function refuseNewUses(...args: Parameters<typeof newUseRefusals>): Promise<void> {
  const refused = (await newUseRefusals(...args)).find(Boolean);
  if (refused) throw refused;
}

/**
 * What a tab sent, with the stored record of its English: a tab with older code drops it, and that
 * is no change.
 */
export const withStoredRecord = (stored: Tooltip, sent: Tooltip): Tooltip =>
  sent.text.en?.updatedAt === stored.text.en?.updatedAt
    ? withReplacedEnglish(stored, sent, undefined)
    : sent;

/** The same refusal for a batch save. Its record of English starts when the batch goes live. */
export function refuseBatchUses(
  rule: { lines: readonly RemovedLine[]; saved(hashes: number[]): (Tooltip | null)[] } | undefined,
  changes: readonly LineChange[],
  aliases: Aliases,
) {
  if (!rule?.lines.length) return;
  const { found, sources } = newUses(rule, changes, aliases);
  const saved = rule.saved(sources);
  const known = new Map(sources.map((hash, index) => [hash, saved[index]!]));
  for (const { after } of changes) known.set(after.hash, after);
  for (const change of found) {
    const refused = refusal(change, known);
    if (refused) throw refused;
  }
}
