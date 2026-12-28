import type { CompendiumCell } from '@clarity/core';

/**
 * The Compendium cell text with the sheet's colours as inline tags, so the drafter can read
 * them: element/subclass (`{solar}…{/solar}`), PvE and PvP values, exotic names and traits,
 * `{small}…{/small}` for text below the cell's dominant size (the `+X` a subclass fragment
 * adds), and every other highlight by a plain colour name (`{green}…{/green}`). The owner's
 * scope ruling of 2026-12-04: body text colour is never passed, meanings win over colour
 * names, and colour names use one fixed short list. Braces in the source are escaped so they
 * cannot pose as tags.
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

const COLOUR_NAMES = [
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'purple',
  'pink',
  'brown',
  'grey',
] as const;

export type CellColourName = (typeof COLOUR_NAMES)[number];

export type CellTag = CellMeaning | CellColourName;

const TAG_ORDER = [...MEANINGS, ...COLOUR_NAMES, 'small'] as const;

/**
 * One fixed table, decided from the census of every run colour in the real Compendium data
 * (2026-12-04 compendium.json, 44,493 runs, 255 hexes) and its sample texts. Comments name
 * the samples that make each hex's meaning clear. The owner ruled that #89cdd1 and #999999
 * also mark other words and are therefore colour names, not meanings; their other shades
 * keep their meaning tags.
 */
const MEANING_COLOURS: Readonly<Record<string, CellMeaning>> = {
  // Kinetic ("Kinetic"), #999999 is a colour name below because it also marks Blind.
  '#b7b7b7': 'kinetic',
  // Arc, Ionic Trace; #89cdd1 is a colour name below because it also marks Melee.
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
  // Exotic armor/class-item perk names (Vanishing Execution, Skittering Stinger).
  '#fdd24d': 'exotic',
};

/** The two shades the owner split off their meaning: they also mark Melee and Blind. */
const COLOUR_OVERRIDES: Readonly<Record<string, CellColourName>> = {
  '#89cdd1': 'teal',
  '#999999': 'grey',
};

/**
 * Body/default text colours: white, black, and the near-greys the census shows as default
 * text. The colour of the cell's own dominant text is body too. #999999 is not listed: it is
 * {grey} except where that grey is the cell's body text.
 */
const BODY_COLOURS = new Set([
  '#cccccc', // default cell text
  '#d9d9d9', // headers and info
  '#bfbfbf', // punctuation and emphasis
  '#bebab6', // neutral Armor Mods emphasis
  '#c3bec0', // neutral Armor Mods emphasis
  '#cabcb5', // neutral Armor Mods emphasis
  '#f3f3f3', // near-white labels
  '#efefef', // near-white emphasis
  '#ffffff', // white
  '#a7a7a7', // grey (blank runs only)
  '#a09fa4', // grey (blank runs only)
  '#353c45', // dark grey (blank runs only)
  '#434343', // dark grey (blank runs only)
  '#3b3833', // dark grey (blank runs only)
  '#1e2021', // near-black text
  '#000000', // black
]);

const DESCRIPTIONS: Readonly<Record<CellTag | 'small', string>> = {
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
  red: 'red',
  orange: 'orange',
  yellow: 'yellow',
  green: 'green',
  teal: 'teal',
  blue: 'blue',
  purple: 'purple',
  pink: 'pink',
  brown: 'brown',
  grey: 'grey',
};

/** Hue anchors for the ten colour names; brown is a darkened warm hue, grey a near-neutral. */
const COLOUR_ANCHORS: readonly (readonly [CellColourName, number])[] = [
  ['red', 0],
  ['orange', 30],
  ['yellow', 55],
  ['green', 120],
  ['teal', 180],
  ['blue', 220],
  ['purple', 265],
  ['pink', 325],
];

/** The nearest colour name to a hex's hue: greys stay grey, dark warm tones read as brown. */
function colourNameOf(color: string): CellColourName {
  const value = Number.parseInt(color.slice(1), 16);
  const r = ((value >> 16) & 255) / 255;
  const g = ((value >> 8) & 255) / 255;
  const b = (value & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const delta = max - min;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  if (saturation < 0.12) return 'grey';
  let hue = 0;
  if (delta !== 0) {
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  if (lightness < 0.4 && (hue <= 50 || hue >= 345)) return 'brown';
  let nearest: CellColourName = 'red';
  let distance = 360;
  for (const [name, anchor] of COLOUR_ANCHORS) {
    const raw = Math.abs(hue - anchor);
    const axis = Math.min(raw, 360 - raw);
    if (axis < distance) {
      distance = axis;
      nearest = name;
    }
  }
  return nearest;
}

interface StyledRun {
  text: string;
  tag: CellTag | null;
  small: boolean;
}

/** The colour of the cell's dominant text: the most characters among non-blank runs. */
function dominantColour(cell: CompendiumCell): string | undefined {
  const weights = new Map<string, number>();
  for (const run of cell.runs) {
    if (!run.color || !run.text.trim()) continue;
    weights.set(run.color, (weights.get(run.color) ?? 0) + run.text.length);
  }
  let dominant: string | undefined;
  let most = 0;
  for (const [color, weight] of weights) {
    if (weight > most) {
      dominant = color;
      most = weight;
    }
  }
  return dominant;
}

/** The tag a run's colour carries, or null when it is body/default text. */
function tagOf(
  color: string | undefined,
  text: string,
  dominant: string | undefined,
): CellTag | null {
  if (!color) return null;
  const meaning = MEANING_COLOURS[color];
  if (meaning) {
    // The sheet marks enhanced values with ↑ in the same yellow as exotic names.
    if (meaning === 'exotic' && text.trimStart().startsWith('↑')) return null;
    return meaning;
  }
  if (color === dominant || BODY_COLOURS.has(color)) return null;
  return COLOUR_OVERRIDES[color] ?? colourNameOf(color);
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
  const dominant = dominantColour(cell);

  // Whitespace-only runs keep the previous style so a gap merges into the tag around it and
  // never becomes an empty tag (or a legend for a cell that marks nothing).
  let previous: { tag: CellTag | null; small: boolean } = { tag: null, small: false };
  return cell.runs.flatMap((run) => {
    if (!run.text) return [];
    const blank = run.text.trim().length === 0;
    const tag = blank ? previous.tag : tagOf(run.color, run.text, dominant);
    const small = blank
      ? previous.small
      : plainSize !== undefined && run.sizePt !== undefined && run.sizePt < plainSize;
    if (!blank) previous = { tag, small };
    return [{ text: run.text, tag, small }];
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
  return group(runs, (run) => run.tag)
    .map((tag) => {
      const text = group(tag.runs, (run) => run.small)
        .map((small) => {
          const escaped = small.runs.map((run) => brace(run.text)).join('');
          return small.key ? `{small}${escaped}{/small}` : escaped;
        })
        .join('');
      return tag.key ? `{${tag.key}}${text}{/${tag.key}}` : text;
    })
    .join('');
}

function sentence(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')}, and ${items.at(-1)}`;
}

/** A cell's annotated text, and the legend for the tags it uses ('' without any). */
export interface AnnotatedCell {
  legend: string;
  text: string;
}

/** The annotated cell, with a legend naming only the tags this cell actually uses. */
export function annotatedCell(cell: CompendiumCell): AnnotatedCell {
  const runs = styledRuns(cell);
  const used = new Set<CellTag | 'small'>();
  for (const run of runs) {
    if (run.tag) used.add(run.tag);
    if (run.small) used.add('small');
  }
  const text = body(runs);
  if (!used.size) return { legend: '', text };
  const tags = TAG_ORDER.filter((tag) => used.has(tag));
  const legend = tags.map((tag) => `{${tag}}…{/${tag}} = ${DESCRIPTIONS[tag]}`);
  const colourNote = COLOUR_NAMES.some((name) => used.has(name))
    ? ' Colour names are the sheet’s own highlighting, without a documented meaning.'
    : '';
  return {
    legend: `Annotations: ${sentence(legend)}.${colourNote} Tags are source-only; a tag names the sheet’s colour or size, not a fact about the word.`,
    text,
  };
}

/** The legend, when there is one, above the text. */
export const cellText = ({ legend, text }: AnnotatedCell): string =>
  legend ? `${legend}\n${text}` : text;
