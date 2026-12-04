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
  // Arc, Amplified, Arc Damage, Bolt Charge, Jolt, Ionic Trace, Melee.
  '#89cdd1': 'arc',
  '#79bec3': 'arc',
  '#a2c4c9': 'arc',
  '#76a5af': 'arc',
  // Solar, Scorch, Solar Damage, Heat, Ignition, Restoration, Cure, Firesprite.
  '#f6b26b': 'solar',
  '#e0a261': 'solar',
  '#ff9900': 'solar',
  '#dd7e6b': 'solar',
  '#f9cb9c': 'solar',
  // Void, Void Damage, Suppression, Volatile, Weaken, Devour, Invisibility, Overshield.
  '#bba5f3': 'void',
  '#b4a7d6': 'void',
  '#8e7cc3': 'void',
  '#d5a6bd': 'void',
  '#c27ba0': 'void',
  '#a64d79': 'void',
  // Stasis, Slow, Freeze, Shatter, Stasis Crystals, Frost Armor, Stasis Shards.
  '#6fa8dc': 'stasis',
  '#3d85c6': 'stasis',
  '#3c78d8': 'stasis',
  '#9fc5e8': 'stasis',
  // Strand, Sever, Suspend, Unravel, Threadling, Tangle, Woven Mail.
  '#63d275': 'strand',
  '#6aa84f': 'strand',
  '#93c47d': 'strand',
  '#b6d7a8': 'strand',
  // Prismatic, Transcendent, Transcendence.
  '#fbbdec': 'prismatic',
  // The Landing key: PvE values light blue, PvP values red.
  '#a4c2f4': 'pve',
  '#ea9999': 'pvp',
  // Yellow exotic names/traits (Caliban's Hand, Screaming Swarm, ↑Catalyst). Enhanced values
  // carry the same yellow but start with ↑ and are skipped below.
  '#ffd966': 'exotic',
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
  pve: 'the sheet’s PvE values',
  pvp: 'PvP values',
  exotic: 'the sheet’s yellow exotic name or trait',
  small: 'smaller extension text, e.g. the +X a subclass fragment adds',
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

  return cell.runs.flatMap((run) =>
    run.text
      ? [
          {
            text: run.text,
            meaning: meaningOf(run.color, run.text),
            small: plainSize !== undefined && run.sizePt !== undefined && run.sizePt < plainSize,
          },
        ]
      : [],
  );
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
  return `Annotations: ${legend}. Tags name the sheet’s colour, not a fact about the word.\n${text}`;
}
