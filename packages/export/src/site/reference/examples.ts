import type { ExpandedItem } from '../../v2/compile.js';
import type { Line, Part } from '../../v2/transform.js';
import { iconSymbols } from '../../v2/vocabulary.js';
import { partDocs } from './docs.js';

/** The published English file, decoded: the only source of the tooltips and lines on the page. */
export type Published = Readonly<Record<string, ExpandedItem>>;
export type DocExample = { lines: Line[]; from: string[] };

const showcaseHash = '-1';
const partsOf = (line: Line): Part[] => ('parts' in line ? line.parts : []);
export const linesOf = (perk: ExpandedItem | undefined): Line[] => {
  const lines = perk?.descriptions.en;
  return Array.isArray(lines) ? lines : [];
};

/** Published lines as plain text: the no-script text of an example, and its reading length. */
export function plainLine(line: Line): string {
  return partsOf(line)
    .map((part) => {
      if (part.symbol === 'arrow') return '→';
      if (part.symbol === 'enhancedArrow') return '🡅';
      if (part.symbol) return `[${part.symbol}]`;
      if (part.note) return `${part.text} (${part.note.map(plainLine).join(' ')})`;
      return part.link ? `${part.text} (${part.link})` : (part.text ?? '');
    })
    .join('');
}

const published = (perks: Published) =>
  Object.entries(perks)
    .filter(([hash, perk]) => hash !== showcaseHash && perk.name && linesOf(perk).length)
    .sort(([a], [b]) => Number(a) - Number(b));
const within = (value: number, min: number, max: number) => value >= min && value <= max;

/** The linked perks the page can show: published in the same file, with a name and text. */
function publishedLinks(perks: Published, hash: string, key: 'buildsOn' | 'references') {
  return (perks[hash]?.[key] ?? []).filter(
    (target) => String(target) !== hash && perks[target]?.name && linesOf(perks[target]).length,
  );
}

/** How many of the two reference lists the page can show for a perk. */
export const listCount = (perks: Published, hash: string) =>
  (['buildsOn', 'references'] as const).filter((key) => publishedLinks(perks, hash, key).length)
    .length;

/** Settles a tie between equally good tooltips: Envious Arsenal, then Envious Assassin. */
const preferredTooltips = ['2817499044', '968510818'];

/**
 * The start tooltip and the second display example: published tooltips with a note, those with both
 * reference lists first, then with one, then with none; a readable length before a very short or
 * long one. The order is fixed, so the same file always gives the same two.
 */
export function displayTooltips(perks: Published): string[] {
  const ranked = published(perks)
    .filter(([, perk]) => linesOf(perk).some((line) => partsOf(line).some((part) => part.note)))
    .map(([hash, perk]) => {
      const length = linesOf(perk).map(plainLine).join('').length;
      const preferred = preferredTooltips.indexOf(hash);
      return {
        hash,
        name: perk.name,
        order: [
          -listCount(perks, hash),
          within(length, 120, 700) && linesOf(perk).length <= 12 ? 0 : 1,
          preferred < 0 ? preferredTooltips.length : preferred,
          length,
        ],
      };
    })
    .sort((a, b) => {
      const at = a.order.findIndex((value, index) => value !== b.order[index]);
      return at < 0 ? 0 : a.order[at]! - b.order[at]!;
    });
  const [first] = ranked;
  const second = ranked.find((tooltip) => tooltip.name !== first?.name);
  return [first, second].flatMap((tooltip) => (tooltip ? [tooltip.hash] : []));
}

/** The published perks the display examples need: the tooltips and the perks they link to. */
export function displayPerks(perks: Published, hashes: readonly string[]): Published {
  return Object.fromEntries(
    hashes
      .flatMap((hash) => [
        hash,
        ...publishedLinks(perks, hash, 'buildsOn'),
        ...publishedLinks(perks, hash, 'references'),
      ])
      .map((hash) => [hash, perks[hash]!]),
  );
}

/** A real link list for a format row: from a display tooltip if one has it, else the first perk. */
export function linkExample(
  perks: Published,
  key: 'buildsOn' | 'references',
): { from: string; hashes: number[] } | undefined {
  const hash = [...displayTooltips(perks), ...published(perks).map(([id]) => id)].find(
    (id) => publishedLinks(perks, id, key).length,
  );
  return hash ? { from: perks[hash]!.name!, hashes: publishedLinks(perks, hash, key) } : undefined;
}

const hasPart = (test: (part: Part) => unknown) => (line: Line) => partsOf(line).some(test);
const styled = (style: string) => hasPart((part) => part.style?.some((name) => name === style));
/** What a run of lines must contain to show each part. A longer list matches consecutive lines. */
const shows: Record<string, ((line: Line) => unknown)[]> = {
  text: [
    (line) =>
      !('style' in line) &&
      partsOf(line).length === 1 &&
      Object.keys(partsOf(line)[0]!).join() === 'text',
  ],
  'style-bold': [styled('bold')],
  'style-exotic': [styled('exotic')],
  'style-pve': [styled('pve')],
  'style-pvp': [styled('pvp')],
  'line-style': [(line) => 'style' in line],
  symbol: [hasPart((part) => (iconSymbols as readonly unknown[]).includes(part.symbol))],
  'symbol-arrow': [hasPart((part) => part.symbol === 'arrow')],
  'symbol-enhanced-arrow': [hasPart((part) => part.symbol === 'enhancedArrow')],
  element: [hasPart((part) => part.element)],
  link: [hasPart((part) => part.link)],
  note: [hasPart((part) => part.note)],
  spacer: [hasPart(() => true), (line) => 'spacer' in line, hasPart(() => true)],
  // The Lines shape section: a line, a spacer, and a line with its own style.
  lines: [hasPart(() => true), (line) => 'spacer' in line, (line) => 'style' in line],
};

/**
 * Published lines that show a part: the lines its row prefers while they still show it, else a
 * short line found in the file, else the Feature showcase's own line. Undefined when no line does.
 */
export function docExample(perks: Published, id: string): DocExample | undefined {
  const tests = shows[id]!;
  const runs = (perk: ExpandedItem) =>
    linesOf(perk).flatMap((_, index, all) => {
      const lines = all.slice(index, index + tests.length);
      return lines.length === tests.length && lines.every((line, n) => tests[n]!(line))
        ? [{ lines, from: [perk.name!], length: lines.map(plainLine).join('').length }]
        : [];
    });
  const picks = (partDocs[id]?.lines ?? []).map(([hash, from, to = from]) => {
    const perk = perks[hash];
    const lines = linesOf(perk).slice(from, to + 1);
    return perk?.name && lines.length === tests.length && lines.every((line, n) => tests[n]!(line))
      ? { lines, from: perk.name }
      : undefined;
  });
  if (picks.length && picks.every((pick) => pick !== undefined))
    return {
      lines: picks.flatMap((pick) => pick.lines),
      from: [...new Set(picks.map((pick) => pick.from))],
    };
  const found = published(perks)
    .flatMap(([, perk]) => runs(perk))
    .sort(
      (a, b) =>
        Number(!within(a.length, 20, 160)) - Number(!within(b.length, 20, 160)) ||
        a.length - b.length,
    )[0];
  const showcase = perks[showcaseHash];
  const example = found ?? (showcase?.name ? runs(showcase)[0] : undefined);
  return example && { lines: example.lines, from: example.from };
}
