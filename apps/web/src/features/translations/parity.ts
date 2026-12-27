import {
  exportsOf,
  globalReferenceSpans,
  newLineUses,
  resolveAlias,
  translationMaxAge,
  type GlobalKind,
  type Lang,
  type RemovedLine,
  type Tooltip,
} from '@clarity/core';
import { savedGlobals } from '../../services/globalDrafts';
import { translationAgeOn, translationStateOf } from '../../services/translationAge';
import type { EditorData } from '../../stores/data';

/** Where a line stands in a text. */
export interface Place {
  from: number;
  to: number;
}
/** One global or exported line in which a translation differs from English. */
export type LineGap = {
  /** `#Name` for a variable, else the name. */
  label: string;
  name: string;
  /** What the text holds: a use of a global, an import from a tooltip, or its own export block. */
  use: GlobalKind | { from: number } | 'own';
} & (
  | { change: 'removed'; until?: number }
  | { change: 'renamed'; to: string; until?: number }
  | { change: 'added' }
);

type State = ReturnType<typeof translationStateOf>;
export type ParityState = Omit<State, 'reason'> & {
  reason?: 'numbers' | 'lines';
  gaps?: readonly LineGap[];
};

type SharedLine = Extract<RemovedLine, { id: string }>;
interface Removed {
  shared: readonly SharedLine[];
  /** By `kind/name`, or `hash/name` for a line of a tooltip: only once its removal is out. */
  published: ReadonlyMap<string, RemovedLine>;
}
const removedByData = new WeakMap<EditorData, Removed>();

/** What English has removed: published (the 90 days run) or only saved (they do not run yet). */
function removedLines(data: EditorData): Removed {
  let value = removedByData.get(data);
  if (value) return value;
  const entries = savedGlobals(data.bundle);
  const inEnglish = new Set(
    entries
      .filter((entry) => !entry.tombstone && entry.definitions.en)
      .map((entry) => `${entry.kind}/${entry.name}`),
  );
  const published = new Map<string, RemovedLine>();
  const shared = new Map<string, SharedLine>();
  for (const line of data.bundle.translationAge?.removedLines ?? []) {
    const key = line.kind === 'tooltip' ? `${line.hash}/${line.name}` : `${line.kind}/${line.name}`;
    published.set(key, line);
    if (line.kind !== 'tooltip' && !inEnglish.has(key)) shared.set(key, line);
  }
  for (const { id, kind, name, tombstone, definitions } of entries) {
    const key = `${kind}/${name}`;
    if ((tombstone || !definitions.en) && !inEnglish.has(key) && !shared.has(key))
      shared.set(key, { kind, id, name, removedAt: '', kept: {} });
  }
  value = { shared: [...shared.values()], published };
  removedByData.set(data, value);
  return value;
}

const importLine = /^import ([A-z0-9 ]+?) from (\d+) *$/gm;
const lines = (text: string | undefined) => (text ?? '').replace(/\r\n?/g, '\n');
const imports = (text: string, data: EditorData) =>
  text.includes('import ')
    ? [...text.matchAll(importLine)].flatMap((match) => {
        const name = match[1]!.trim();
        const from = resolveAlias(Number(match[2]), data.aliases);
        return from <= 3 || name === 'main' || name === 'secondary'
          ? []
          : [{ name, from, at: { from: match.index, to: match.index + match[0].length } }];
      })
    : [];

/** The one line that English had under `name` and has now, word for word, under a new name. */
function renamedTo(hash: number, name: string, now: Record<string, string>, data: EditorData) {
  const before = exportsOf(data.bundle.globalsReviewImports?.[hash]?.text.en?.text);
  const body = before[name]?.trim();
  if (!body) return undefined;
  const same = (names: Record<string, string>) =>
    Object.keys(names).filter((other) => names[other]!.trim() === body);
  const found = same(now);
  return same(before).length === 1 && found.length === 1 && !Object.hasOwn(before, found[0]!)
    ? found[0]
    : undefined;
}

/**
 * The globals and exported lines in which a translation differs from the English beside it: what
 * English has removed or renamed and the text still uses, and what English has added. A global that
 * is not translated yet is a row of its own, so it is not repeated here.
 */
export function lineGaps(tooltip: Tooltip, lang: Lang, data: EditorData): LineGap[] {
  const text = lines(tooltip.text[lang]?.text);
  if (lang === 'en' || !text.trim()) return [];
  const english = lines(tooltip.text.en?.text);
  const { shared, published } = removedLines(data);
  const gaps: LineGap[] = [];
  const until = (line: RemovedLine | undefined) =>
    line?.removedAt && line.kept[lang] !== undefined
      ? { until: Date.parse(line.removedAt) + translationMaxAge }
      : {};
  const candidates = shared.filter(({ name }) => text.includes(name));
  if (candidates.length)
    for (const { line } of newLineUses(
      { before: undefined, after: { [lang]: { text } } },
      candidates,
      (hash) => resolveAlias(hash, data.aliases),
    ))
      gaps.push({
        change: 'removed',
        name: line.name,
        label: line.kind === 'variables' ? `#${line.name}` : line.name,
        use: line.kind,
        ...until(line),
      });
  const englishImports = new Set(imports(english, data).map(({ name, from }) => `${from}/${name}`));
  for (const { name, from } of imports(text, data)) {
    const source = data.bundle.tooltips[from]?.text.en?.text;
    const now = exportsOf(source);
    // What English itself still imports is broken there first.
    if (
      !source?.trim() ||
      Object.hasOwn(now, name) ||
      englishImports.has(`${from}/${name}`) ||
      gaps.some(
        ({ use, name: known }) => typeof use === 'object' && use.from === from && known === name,
      )
    )
      continue;
    const to = renamedTo(from, name, now, data);
    const gap = { name, label: name, use: { from }, ...until(published.get(`${from}/${name}`)) };
    gaps.push(to ? { ...gap, change: 'renamed', to } : { ...gap, change: 'removed' });
  }
  // A global has no exported lines of its own.
  if (tooltip.hash > 3) {
    const own = exportsOf(text);
    const source = exportsOf(english);
    const added = new Set(Object.keys(source).filter((name) => !Object.hasOwn(own, name)));
    for (const name of Object.keys(own)) {
      if (Object.hasOwn(source, name)) continue;
      const to = renamedTo(tooltip.hash, name, source, data);
      const gap = {
        name,
        label: name,
        use: 'own' as const,
        ...until(published.get(`${tooltip.hash}/${name}`)),
      };
      if (to && added.delete(to)) gaps.push({ ...gap, change: 'renamed', to });
      else gaps.push({ ...gap, change: 'removed' });
    }
    for (const name of added) gaps.push({ change: 'added', name, label: name, use: 'own' });
  }
  return gaps;
}

/** Every place of a gap in `text`, in order; none for a line that is only missing. */
export function placesOf(text: string, gap: LineGap, data: EditorData): Place[] {
  if (gap.change === 'added') return [];
  const { use, name } = gap;
  if (use === 'own')
    return [...text.matchAll(/^export (?:hidden )?([A-z0-9 ]+?) *\(/gm)]
      .filter((match) => match[1]!.trim() === name)
      .map((match) => ({ from: match.index, to: match.index + match[0].length }));
  if (typeof use === 'object')
    return imports(text, data)
      .filter((found) => found.name === name && found.from === use.from)
      .map(({ at }) => at);
  return globalReferenceSpans(text, use)
    .filter((span) => span.name === name)
    .map(({ from, to }) => ({ from, to }));
}

/** The translation state of a tooltip or global, with what differs from English counted as work. */
export function parityStateOf(tooltip: Tooltip, lang: Lang, data: EditorData): ParityState {
  const state = translationStateOf(tooltip, lang);
  if (state.state === 'missing') return state;
  const gaps = lineGaps(tooltip, lang, data);
  if (!gaps.length) return state;
  const inEnglish =
    tooltip.hash > 3 && !!data.bundle.translationAge?.english[tooltip.hash]?.includes(lang);
  return {
    ...state,
    state: 'outdated',
    reason: state.reason ?? 'lines',
    ageMs: state.ageMs ?? 0,
    exportedInEnglish: !!state.exportedInEnglish || inEnglish,
    gaps,
  };
}

const savedStates = new WeakMap<EditorData, Map<string, WeakMap<Tooltip, ParityState>>>();
/** `parityStateOf` for a saved text, once per data set: the queue, the counts, and the finder all ask. */
export function savedParityState(tooltip: Tooltip, lang: Lang, data: EditorData): ParityState {
  let byRule = savedStates.get(data);
  if (!byRule) savedStates.set(data, (byRule = new Map()));
  const rule = `${lang}/${translationAgeOn()}`;
  let states = byRule.get(rule);
  if (!states) byRule.set(rule, (states = new WeakMap()));
  let state = states.get(tooltip);
  if (!state) states.set(tooltip, (state = parityStateOf(tooltip, lang, data)));
  return state;
}

/** Whole days until apps show English; 0 once the next publish does it. Undefined: no clock. */
export const daysLeft = (gap: LineGap, now = Date.now()): number | undefined =>
  gap.change === 'added' || gap.until === undefined
    ? undefined
    : Math.max(0, Math.ceil((gap.until - now) / 86_400_000));

export const daysText = (days: number) =>
  days ? `${days} ${days === 1 ? 'day' : 'days'} left` : 'Apps show English from the next publish';

/**
 * "12 days left: English no longer uses #Name". The days come first, so a narrow row never cuts
 * them; `clock: false` leaves them out where apps show English already.
 */
export function gapText(gap: LineGap, clock = true): string {
  const days = clock ? daysLeft(gap) : undefined;
  const what =
    gap.change === 'renamed'
      ? `English renamed ${gap.label} to ${gap.to}`
      : gap.change === 'added'
        ? `English added ${gap.label}`
        : `English no longer uses ${gap.label}`;
  return days === undefined ? what : `${daysText(days)}: ${what}`;
}

const mostUrgent = (gaps: readonly LineGap[]) =>
  [...gaps].sort((a, b) => (daysLeft(a) ?? Infinity) - (daysLeft(b) ?? Infinity) || 0)[0]!;
const andMore = (gaps: readonly LineGap[]) =>
  gaps.length > 1 ? `, and ${gaps.length - 1} more` : '';

/** The most urgent difference first, and how many more there are. */
export const gapsText = (gaps: readonly LineGap[], clock = true): string =>
  `${gapText(mostUrgent(gaps), clock)}${andMore(gaps)}`;

/** The same for a list row, which has less room: the name first. Its days have their own column. */
export function gapsLabel(gaps: readonly LineGap[]): string {
  const gap = mostUrgent(gaps);
  const what =
    gap.change === 'renamed'
      ? `${gap.label} renamed to ${gap.to} in English`
      : `${gap.label} ${gap.change} in English`;
  return `${what}${andMore(gaps)}`;
}
export const gapsDaysLeft = (gaps: readonly LineGap[]): number | undefined =>
  daysLeft(mostUrgent(gaps));
