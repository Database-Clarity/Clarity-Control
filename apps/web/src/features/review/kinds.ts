import {
  languages,
  showcaseGlobals,
  showcaseTooltipHash,
  type Lang,
  type Tooltip,
} from '@clarity/core';
import { create } from 'zustand';
import { isPendingLink } from '../../services/pendingCopy';
import type { EditorData } from '../../stores/data';
import { diffGlobals } from '../history/RenderedWordDiff';
import { publishedCell, publishedGlobals } from './globalsPending';
import { isLane, laneComparison, type LaneEntry } from './lanes';
import { classifyRendered } from '../history/useRenderedDiff';
import { publishedOf, rowKey, type RowKey } from './globalRows';
import type { PendingTooltip } from './model';
import { exportedText, loadingTexts, usePublished, type Published } from './published';
import type { RowKinds } from './queueModel';
import { together } from './together';

const usesOthers = (tooltip: Tooltip) =>
  Object.values(tooltip.text).some((cell) => /^import |#|<title/m.test(cell?.text ?? ''));

type PublishedState = ReturnType<typeof usePublished.getState>;

/**
 * The plain word each waiting change shows (spec §5), known without opening the row. The same
 * words name the kind filter's options and the confirm dialog's counts.
 */
export const kindWords = [
  'Text changed',
  'No visible change',
  'Still correct',
  'Definition changed',
  'New',
  'Links changed',
  'Associations changed',
  'Renamed',
  'Removed',
  'Restored',
  'On hold',
  'Leftover',
] as const;
export type Kind = (typeof kindWords)[number];
/**
 * A row's word: its kind (undefined until checked) and, apart from it, whether its associated
 * tooltips changed, known as soon as the published version is in hand.
 */
export interface RowWord {
  kind: Kind | undefined;
  associations: boolean;
}

/** What the row shows: "Text changed · Associations" when the associations changed too. */
export function wordText(word: RowWord | undefined): string | undefined {
  if (!word?.associations || word.kind === 'Associations changed') return word?.kind;
  return word.kind ? `${word.kind} · Associations` : 'Associations';
}

/** The kind filter: a row matches its kind, and Associations changed whenever they changed. */
export const wordMatches = (word: RowWord | undefined, kind: string) =>
  word?.kind === kind || (kind === 'Associations changed' && !!word?.associations);

/** A whole tooltip row (not a removal) whose saved associations differ from the published ones. */
function rowAssociations(entry: PendingTooltip, published: Published | undefined): boolean {
  if (entry.lane || entry.part || entry.markerOnly || entry.inactiveChange === 'remove')
    return false;
  return (
    published?.status === 'ready' &&
    !!published.tooltip &&
    associationsChanged(published.tooltip, entry.tooltip)
  );
}

/** The row's word from its classification (if any) and its published version. */
export function rowWord(
  entry: PendingTooltip,
  published: Published | undefined,
  classification: Classification | undefined,
): RowWord | undefined {
  const associations = rowAssociations(entry, published);
  return classification || associations ? { kind: classification?.kind, associations } : undefined;
}

export interface Classification {
  kind: Kind;
  /** Text changed: the languages whose rendered text differs. */
  languages?: Lang[];
  /** Text changed on a text with Base and Enhanced forms: which of them change. */
  scope?: 'both' | 'base' | 'enhanced';
  /** Base and Enhanced render differently (show both columns). */
  variants?: boolean;
  /** No visible change: how many source lines changed. */
  markupLines?: number;
  /** Text changed through the stored number values only. */
  numbers?: boolean;
}

/** What a row is without its published text, or undefined when that text decides. */
export function localKind(entry: PendingTooltip): Classification | undefined {
  if (entry.inactiveChange === 'remove') return { kind: 'Removed' };
  if (entry.inactiveChange === 'restore') return { kind: 'Restored' };
  if (entry.unpublishable) return { kind: 'On hold' };
  if (entry.lane) return entry.lane.saved ? undefined : { kind: 'Removed' };
  if (entry.markerOnly) return { kind: 'Leftover' };
  if (entry.part?.change === 'removed') return { kind: 'Removed' };
  if (entry.part?.change === 'renamed') return { kind: 'Renamed' };
  if (
    entry.part?.pending?.change === 'changed' &&
    languages.every((lang) => entry.part!.source.before[lang] === entry.part!.source.after[lang])
  )
    return { kind: 'Definition changed' };
  if (entry.isNew) return { kind: 'New' };
  return undefined;
}

/** What a row's text renders with: a tooltip's published globals, a global's saved ones. */
export function reviewGlobals(
  data: EditorData | null,
  lang: Lang,
  hash: number,
  side: 'live' | 'next' = 'next',
  selected?: ReadonlySet<number>,
) {
  if (hash === showcaseTooltipHash) return showcaseGlobals;
  const globals = diffGlobals(data, {}, lang, hash, 'live');
  return hash < 0 ? globals : publishedGlobals(globals, data, lang, side, selected);
}

/** Languages whose saved source or exported text differs. */
export const textLanguages = (before: Tooltip | null, current: Tooltip) =>
  languages.filter(
    (lang) =>
      before?.text[lang]?.text !== current.text[lang]?.text ||
      exportedText(before, lang) !== exportedText(current, lang),
  );

/** Source lines between the first and last changed line (the larger side). */
export function changedLines(before: string, after: string): number {
  if (before === after) return 0;
  const a = before.split('\n'),
    b = after.split('\n');
  let start = 0,
    endA = a.length,
    endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  return Math.max(endA - start, endB - start, 1);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Custom identity (category, name) or the Compendium link differ. */
export function linksChanged(before: Tooltip, current: Tooltip): boolean {
  return !same(before.custom, current.custom) || !same(before.compendium, current.compendium);
}

/** The associated tooltips differ (added, removed, kind, or order). */
export const associationsChanged = (before: Tooltip, current: Tooltip) =>
  !same(before.associated, current.associated);

type Output = { base: boolean; enhanced: boolean; variantsDiffer: boolean };

/**
 * The word for a published row from its rendered outputs in the order of the compared languages.
 * A failed check leaves the row without a word.
 * `Text changed` wins over everything else on the row.
 */
export function publishedKind(
  before: Tooltip | null,
  current: Tooltip,
  outputs: readonly (Output | undefined)[],
  comparedLanguages = textLanguages(before, current),
): Classification | undefined {
  if (!before) return { kind: 'New' };
  if (outputs.some((output) => !output)) return undefined;
  const visible = comparedLanguages.filter(
    (_, index) => outputs[index]!.base || outputs[index]!.enhanced,
  );
  if (visible.length) {
    const shown = outputs.filter((output) => output!.base || output!.enhanced) as Output[];
    const variants = outputs.some((output) => output!.variantsDiffer);
    const base = shown.some((output) => output.base),
      enhanced = shown.some((output) => output.enhanced);
    return {
      kind: 'Text changed',
      languages: visible,
      variants,
      ...(variants ? { scope: base && enhanced ? 'both' : base ? 'base' : 'enhanced' } : {}),
    };
  }
  // The stored number values feed the numbers players read; the publish digest covers them too.
  if (!same(before.text.en?.numbers, current.text.en?.numbers))
    return { kind: 'Text changed', languages: ['en'], variants: false, numbers: true };
  if (linksChanged(before, current)) return { kind: 'Links changed' };
  if (associationsChanged(before, current)) return { kind: 'Associations changed' };
  return {
    kind: 'No visible change',
    markupLines: comparedLanguages.reduce(
      (sum, lang) =>
        sum + changedLines(before.text[lang]?.text ?? '', current.text[lang]?.text ?? ''),
      0,
    ),
  };
}

export async function classifyTooltip(
  data: EditorData,
  before: Tooltip,
  saved: Tooltip,
  selected?: ReadonlySet<number>,
): Promise<Classification | undefined> {
  // A selected shared translation can change a cell even when its authored source is identical.
  // With the translation age rule, time alone can change one as well.
  const comparedLanguages = selected || data.bundle.translationAge
    ? languages.filter((lang) => before.text[lang] || saved.text[lang])
    : textLanguages(before, saved);
  const outputs = await Promise.all(
    comparedLanguages.map((lang) => {
      const previous = publishedCell(data, before, lang, 'live');
      const current = publishedCell(data, saved, lang, 'next', selected);
      return classifyRendered(
        previous.text,
        current.text,
        reviewGlobals(data, current.language, saved.hash, 'next', selected),
        data.bundle.globalsPending && saved.hash >= 0
          ? reviewGlobals(data, previous.language, saved.hash, 'live')
          : undefined,
      );
    }),
  );
  return publishedKind(before, saved, outputs, comparedLanguages);
}

/** A translator's row: its one language, as it publishes. */
export async function classifyLane(
  data: EditorData,
  entry: LaneEntry,
  published: Tooltip,
): Promise<Classification | undefined> {
  const { lang, hash, id } = entry.lane;
  const { before, after, source } = laneComparison(data, entry, published);
  if (source.before === undefined) return { kind: 'New' };
  if (source.before === source.after) return { kind: 'Still correct' };
  const output = await classifyRendered(
    before.text,
    after.text,
    reviewGlobals(data, after.language, hash ?? -1, 'live'),
    id === undefined ? reviewGlobals(data, before.language, hash!, 'live') : undefined,
  );
  const side = (text: string): Tooltip => ({
    hash: entry.tooltip.hash,
    text: { [lang]: { text, updatedAt: '', updatedBy: '' } },
    associated: [],
  });
  return publishedKind(side(source.before), side(source.after ?? ''), [output], [lang]);
}

// ---- background classification ----
interface Classified {
  saved: Tooltip;
  savedJson: string;
  published: Tooltip | null;
  /** Everything a check reads: imports, globals, and their published definitions. */
  bundle: EditorData['bundle'];
  aliases: EditorData['aliases'];
  /** Without a word until the row's Compendium copy is there. */
  awaitsCopy: boolean;
  value: Classification | undefined;
}
interface KindsState {
  byHash: Readonly<Record<RowKey, Classified>>;
}
export const useKinds = create<KindsState>(() => ({ byHash: {} }));

/** The row's word: local, or the background result for exactly this saved and published text. */
export function kindOf(
  entry: PendingTooltip,
  published: Published | undefined,
  byHash: KindsState['byHash'],
): Classification | undefined {
  const local = localKind(entry);
  if (local) return local;
  if (published?.status !== 'ready') return undefined;
  if (!published.tooltip) return { kind: 'New' };
  const done = byHash[rowKey(entry)];
  // A reload (Refresh) brings equal saved text in new objects: the word stays while it is checked
  // again against the new imports, never blanking.
  return done && done.published === published.tooltip && sameSaved(done, entry.tooltip)
    ? done.value
    : undefined;
}

/** The classified saved text is this one (same object, or the same content after a reload). */
function sameSaved(done: Classified, saved: Tooltip) {
  return done.saved === saved || done.savedJson === JSON.stringify(saved);
}

interface Check {
  entry: PendingTooltip;
  data: EditorData;
  saved: Tooltip;
  before: Tooltip;
  bundle: EditorData['bundle'];
  aliases: EditorData['aliases'];
  /** The Compendium copy was still loading: the link holds a stand-in, which looks like a change. */
  copyPending: boolean;
}
/** The latest check asked for per row; an older check's answer never replaces a newer one. */
const running = new Map<RowKey, Check>();

const checked = together<RowKey, { check: Check; value: Classification | undefined }>(
  (arrived) => {
    const words: Record<RowKey, Classified> = {};
    for (const [key, { check, value }] of arrived) {
      // A newer check for this row (new saved text, published text, or imports) owns the result.
      if (running.get(key) !== check) continue;
      running.delete(key);
      const { saved, before, bundle, aliases } = check;
      // Changed text is certain without the copy, every other word is not.
      const awaitsCopy = check.copyPending && value?.kind !== 'Text changed';
      words[key] = {
        saved,
        savedJson: JSON.stringify(saved),
        published: before,
        bundle,
        aliases,
        awaitsCopy,
        value: awaitsCopy ? undefined : value,
      };
    }
    if (Object.keys(words).length)
      useKinds.setState((state) => ({ byHash: { ...state.byHash, ...words } }));
  },
  (waiting) => waiting === running.size && !loadingTexts(),
);

/** Checks not started yet. Each starts on the main thread, so many start in several short tasks. */
const unstarted: [RowKey, Check][] = [];
let starting = false;
function startChecks() {
  const until = performance.now() + 8;
  for (let next = unstarted.shift(); next; next = unstarted.shift()) {
    const [key, check] = next;
    if (running.get(key) === check) void runCheck(key, check);
    if (performance.now() >= until) break;
  }
  starting = unstarted.length > 0;
  if (starting) setTimeout(startChecks, 0);
}

async function runCheck(key: RowKey, check: Check) {
  const { entry, data, saved, before } = check;
  let value: Classification | undefined;
  try {
    value = await (isLane(entry)
      ? classifyLane(data, entry, before)
      : classifyTooltip(data, before, saved));
  } catch {
    // A check that throws ends like one that failed: the row has no word.
  }
  // Both sides rendered with the saved imports: for a globals entry that uses others, equal
  // output is not proven.
  if (
    (entry.part || entry.lane?.id !== undefined) &&
    value?.kind === 'No visible change' &&
    (usesOthers(before) || usesOthers(saved))
  )
    value = { kind: 'Definition changed' };
  if (running.get(key) === check) checked.add(key, { check, value });
}

/**
 * Classify every row whose published text is in hand and that has no result for it yet. The
 * rendered checks run in the diff worker; the page never waits for them.
 */
export function classifyRows(
  rows: readonly { entry: PendingTooltip; published: Published | undefined }[],
  data: EditorData,
) {
  const byHash = useKinds.getState().byHash;
  const { aliases, bundle } = data;
  for (const { entry, published } of rows) {
    if (localKind(entry) || published?.status !== 'ready' || !published.tooltip) continue;
    const saved = entry.tooltip,
      before = published.tooltip;
    const key = rowKey(entry);
    const copyPending = !isLane(entry) && isPendingLink(saved.compendium);
    const done = byHash[key];
    if (
      done &&
      (!done.awaitsCopy || copyPending) &&
      done.saved === saved &&
      done.published === before &&
      done.bundle === bundle &&
      done.aliases === aliases
    ) {
      // A return to the checked snapshot supersedes a check still running for another snapshot.
      running.delete(key);
      continue;
    }
    // New objects (a reload) or new imports: check again; the old word shows meanwhile.
    const pending = running.get(key);
    if (
      pending?.saved === saved &&
      pending.before === before &&
      pending.bundle === bundle &&
      pending.aliases === aliases &&
      pending.copyPending === copyPending
    )
      continue;
    const check = { entry, data, saved, before, bundle, aliases, copyPending };
    running.set(key, check);
    unstarted.push([key, check]);
  }
  if (!starting) startChecks();
}

let rowMemo:
  | {
      entries: readonly PendingTooltip[];
      published: PublishedState['byHash'];
      kinds: KindsState['byHash'];
      value: Map<RowKey, RowWord | undefined>;
    }
  | undefined;

/** Every row's word by its key; one shared result per state, so the list and page agree. */
export function rowKinds(
  entries: readonly PendingTooltip[],
  published: PublishedState['byHash'],
  kinds: KindsState['byHash'],
): RowKinds {
  if (rowMemo?.entries === entries && rowMemo.published === published && rowMemo.kinds === kinds)
    return rowMemo.value;
  const value = new Map<RowKey, RowWord | undefined>();
  for (const entry of entries) {
    const version = publishedOf(entry, published);
    value.set(rowKey(entry), rowWord(entry, version, kindOf(entry, version, kinds)));
  }
  rowMemo = { entries, published, kinds, value };
  return value;
}

const noEntries: PendingTooltip[] = [];
export function useRowKinds(entries: readonly PendingTooltip[] | null): RowKinds {
  const published = usePublished((state) => state.byHash);
  const kinds = useKinds((state) => state.byHash);
  return rowKinds(entries ?? noEntries, published, kinds);
}

/**
 * "19 new tooltips and 6 with no visible change": the confirm dialog's line. Rows still being
 * checked have no word of their own: "2 tooltips", or "1 new tooltip and 2 more".
 */
export function kindCounts(kinds: readonly (Kind | undefined)[]): string {
  const counts = new Map<Kind | undefined, number>();
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const order: (Kind | undefined)[] = [
    'New',
    ...kindWords.filter((word) => word !== 'New'),
    undefined,
  ];
  const parts = order
    .filter((kind) => counts.has(kind))
    .map((kind, index) => {
      const n = counts.get(kind)!;
      const noun = index === 0 ? (n === 1 ? ' tooltip' : ' tooltips') : '';
      if (!kind) return index === 0 ? `${n}${noun}` : `${n} more`;
      const phrase: Record<Kind, string> = {
        'Text changed': `with changed text`,
        'No visible change': `with no visible change`,
        'Still correct': `marked as still correct`,
        'Definition changed': `with a changed definition`,
        New: `new`,
        'Links changed': `with changed links`,
        'Associations changed': `with changed associations`,
        Renamed: `renamed`,
        Removed: `removed`,
        Restored: `restored`,
        'On hold': `on hold`,
        Leftover: `leftover`,
      };
      const words = phrase[kind];
      // Adjectives go before the noun ("19 new tooltips"), phrases after ("6 with …").
      return /^(new|renamed|removed|restored|leftover)$/.test(words)
        ? `${n} ${words}${noun}`
        : `${n}${noun} ${words}`;
    });
  if (parts.length < 3) return parts.join(' and ');
  return `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;
}
