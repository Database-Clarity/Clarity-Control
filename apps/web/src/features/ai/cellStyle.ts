import type { CompendiumCell } from '@clarity/core';

/**
 * The Compendium cell text with the sheet's meaningful colours as inline tags, so the drafter
 * can read them: element/subclass (`{solar}…{/solar}`), PvE and PvP values, exotic names and
 * traits, and `{small}…{/small}` for text below the cell's dominant size (the `+X` a subclass
 * fragment adds). The mapping is the owner's scope ruling of 2026-12-04: only those meanings;
 * every other colour stays plain. Braces in the source are escaped so they cannot pose as tags.
 */

const MEANINGS = [
  'kinetic',
  'arc',
  'solar',
  'void',
  'stasis',
  'strand',
  'prismatic',
  'pve',
  'pvp',
  'exotic',
] as const;

export type CellMeaning = (typeof MEANINGS)[number];

const TAG_ORDER = [...MEANINGS, 'small'] as const;

/**
 * One fixed table, decided from the census of every run colour in the real Compendium data
 * (2026-12-04 compendium.json, 44,493 runs, 237 hexes) and its sample texts. Comments name
 * the samples that make each hex's meaning clear. Hexes not listed are reported to the owner
 * in .agents/reports/ai-cell-style-colours.md and stay plain.
 */
const CELL_COLOURS: Readonly<Record<string, CellMeaning>> = {
  // Kinetic Damage, Kinetic, Primary Weapons.
  '#999999': 'kinetic',
  '#b7b7b7': 'kinetic',
  // Arc, Amplified, Arc Damage, Bolt Charge, Jolt, Ionic Trace.
  '#89cdd1': 'arc',
  '#a2c4c9': 'arc',
  '#76a5af': 'arc',
  // Solar, Scorch, Solar Damage, Heat, Ignition.
  '#f6b26b': 'solar',
  '#ff9900': 'solar',
  // Void, Void Damage, Suppression, Weaken, Devour.
  '#bba5f3': 'void',
  '#8e7cc3': 'void',
  '#c27ba0': 'void',
  '#a64d79': 'void',
  // Stasis, Slow, Freeze, Shatter, Stasis Crystals, Frost Armor, Stasis Shards.
  '#6fa8dc': 'stasis',
  '#3d85c6': 'stasis',
  '#3c78d8': 'stasis',
  '#9fc5e8': 'stasis',
  // Strand, Sever, Suspend, Unravel, Threadling.
  '#6aa84f': 'strand',
  '#b6d7a8': 'strand',
  // Prismatic, Transcendent, Transcendence.
  '#fbbdec': 'prismatic',
  // The Landing key at R22C5/R22C12: PvP values red, PvE values light blue.
  '#a4c2f4': 'pve',
  '#ea9999': 'pvp',
  // Exotic armor/class-item perk names (Vanishing Execution, Skittering Stinger). The general
  // sheet yellow (#ffd966) also marks Super/orb terms, so it stays plain and is in the annex.
  '#fdd24d': 'exotic',
};

const DESCRIPTIONS: Readonly<Record<CellMeaning | 'small', string>> = {
  kinetic: 'the sheet’s Kinetic colour',
  arc: 'the sheet’s Arc colour',
  solar: 'the sheet’s Solar colour',
  void: 'the sheet’s Void colour',
  stasis: 'the sheet’s Stasis colour',
  strand: 'the sheet’s Strand colour',
  prismatic: 'the sheet’s Prismatic colour',
  pve: 'PvE values',
  pvp: 'PvP values',
  exotic: 'the sheet’s exotic perk-name colour',
  small: 'smaller text, e.g. the +X a fragment adds or a side note',
};

interface StyledRun {
  text: string;
  meaning: CellMeaning | null;
  small: boolean;
}

/** The meaning a run's colour carries, or null when it is not one the owner named. */
function meaningOf(color: string | undefined, text: string): CellMeaning | null {
  if (!color) return null;
  const meaning = CELL_COLOURS[color];
  if (!meaning) return null;
  // The sheet marks enhanced values with ↑ in the same yellow as exotic names.
  if (meaning === 'exotic' && text.trimStart().startsWith('↑')) return null;
  return meaning;
}

function styledRuns(cell: CompendiumCell): StyledRun[] {
  const sizes = new Map<number, number>();
  for (const run of cell.runs) {
    if (!run.text || run.sizePt === undefined) continue;
    sizes.set(run.sizePt, (sizes.get(run.sizePt) ?? 0) + run.text.length);
  }
  let plainSize: number | undefined;
  let plainWeight = -1;
  for (const [size, weight] of sizes) {
    if (weight > plainWeight || (weight === plainWeight && size > (plainSize ?? 0))) {
      plainSize = size;
      plainWeight = weight;
    }
  }

  // Whitespace-only runs keep the previous style so a gap merges into the tag around it and
  // never becomes an empty tag (or a legend for a cell that marks nothing).
  let previous: { meaning: CellMeaning | null; small: boolean } = { meaning: null, small: false };
  return cell.runs.flatMap((run) => {
    if (!run.text) return [];
    const blank = run.text.trim().length === 0;
    const meaning = blank ? previous.meaning : meaningOf(run.color, run.text);
    const small = blank
      ? previous.small
      : plainSize !== undefined && run.sizePt !== undefined && run.sizePt < plainSize;
    if (!blank) previous = { meaning, small };
    return [{ text: run.text, meaning, small }];
  });
}

function group<T>(runs: StyledRun[], key: (run: StyledRun) => T): { key: T; runs: StyledRun[] }[] {
  const groups: { key: T; runs: StyledRun[] }[] = [];
  for (const run of runs) {
    const value = key(run);
    const last = groups.at(-1);
    if (last && Object.is(last.key, value)) last.runs.push(run);
    else groups.push({ key: value, runs: [run] });
  }
  return groups;
}

const brace = (text: string) => text.replace(/[{}]/g, '\\$&');

function body(runs: StyledRun[]): string {
  return group(runs, (run) => run.meaning)
    .map((meaning) => {
      const text = group(meaning.runs, (run) => run.small)
        .map((small) => {
          const escaped = small.runs.map((run) => brace(run.text)).join('');
          return small.key ? `{small}${escaped}{/small}` : escaped;
        })
        .join('');
      return meaning.key ? `{${meaning.key}}${text}{/${meaning.key}}` : text;
    })
    .join('');
}

function sentence(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')}, and ${items.at(-1)}`;
}

/** The annotated cell text, with a legend naming only the tags this cell actually uses. */
export function annotatedCellText(cell: CompendiumCell): string {
  const runs = styledRuns(cell);
  const used = new Set<CellMeaning | 'small'>();
  for (const run of runs) {
    if (run.meaning) used.add(run.meaning);
    if (run.small) used.add('small');
  }
  const text = body(runs);
  if (!used.size) return text;
  const tags = TAG_ORDER.filter((tag) => used.has(tag));
  const legend = sentence(tags.map((tag) => `{${tag}}…{/${tag}} = ${DESCRIPTIONS[tag]}`));
  return `Annotations: ${legend}. Tags are source-only; a tag names the sheet’s colour or size, not a fact about the word.\n${text}`;
}
