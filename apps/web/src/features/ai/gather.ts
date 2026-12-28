import {
  resolveCompendiumLink,
  type Association,
  type CompendiumData,
  type CompendiumLink,
} from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { isPendingLink } from '../../services/pendingCopy';
import { categoryDisplay } from '../../services/categoryLabels';
import { canonicalHash, itemFor } from '../navigation/catalog';
import { linkLocation, matchLocation, sameSource } from '../compendium/sourceLocation';
import { manifestDescription, manifestText, type SandboxPerkText } from '../manifest/manifestText';
import { compareStats, type ManifestStats } from '../manifest/manifestStats';
import { referenceMarkupEntries } from '../editor/markupRow/entries';
import { offersBaseEnhanced, type ScopedMarkupGlobals } from '../editor/markupScope';
import type { EntryInputs, GlobalLine, StableInputs } from './contextPack';
import { annotatedCell } from './cellStyle';

/**
 * Collects the context pack's inputs from what the editor page already has loaded: the static
 * bundle (items, tooltips, globals), the Compendium source, the bundled manifest perk text and
 * stats, and the markup registry. Reads only; no new loader.
 */

export function stableInputs(
  styleGuide: string,
  globals: ScopedMarkupGlobals,
  data: EditorData,
): StableInputs {
  const enhanced = offersBaseEnhanced(globals);
  const markup = referenceMarkupEntries(globals).map((entry) => ({
    group: entry.group,
    label: entry.label,
    markup: entry.markup,
    about: entry.about,
  }));
  const lines: GlobalLine[] = [];
  for (const record of data.bundle.globals?.entries ?? []) {
    const english = record.definitions.en;
    if (record.tombstone || !english) continue;
    lines.push({ kind: record.kind, name: record.name, body: english.body });
  }
  return { styleGuide, markup, globals: lines, enhanced };
}

const amount = (value: number) => `${value > 0 ? '+' : ''}${value}`;

function stats(
  hash: number,
  enhancedHash: number | undefined,
  manifest: ManifestStats | undefined,
) {
  if (!manifest) return [];
  return compareStats(
    manifest.items[hash],
    enhancedHash === undefined ? undefined : (manifest.items[enhancedHash] ?? []),
  ).map(({ hash: stat, before, after, paired }) => {
    const name = manifest.names[stat] ?? String(stat);
    const value =
      !paired || before?.value === after?.value
        ? amount((before ?? after)!.value)
        : `${before ? amount(before.value) : '(none)'} → ${after ? amount(after.value) : '(none)'} enhanced`;
    const conditional = (before ?? after)!.conditional ? ' (conditional)' : '';
    return `${name}: ${value}${conditional}`;
  });
}

/** The linked cell in the loaded sheet (null when it is not there) and where it is. */
export function linkedCell(link: CompendiumLink, source: CompendiumData | null) {
  const resolution = source && resolveCompendiumLink(link, source);
  const match = resolution && 'row' in resolution ? resolution : null;
  return {
    match,
    location: match ? matchLocation(match, source) : linkLocation(link, source, { stale: true }),
  };
}

/**
 * The linked cell as it is now, and as the last save copied it into the tooltip's link: the pair
 * that marks a changed cell in the Compendium pane and in Source changes. A draft that was linked
 * to another cell since then says where the saved one is.
 */
function compendiumCell(
  link: CompendiumLink | undefined,
  saved: CompendiumLink | undefined,
  source: CompendiumData | null,
): EntryInputs['compendium'] {
  if (!link) return null;
  const { match, location } = linkedCell(link, source);
  const known = saved && !isPendingLink(saved) ? saved : null;
  return {
    location: location.label,
    current: match && annotatedCell(match.row.cell),
    saved: known && annotatedCell(known.snapshot),
    savedElsewhere:
      known && !sameSource(link, known)
        ? `${known.rowKey} (${linkLocation(known, source).label})`
        : undefined,
  };
}

const normal = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * The base exotic of an exotic class item perk, by the drafting pipeline's own rule
 * (scripts/drafting/pipeline.mjs baseExoticFor): the one exotic armour perk whose name or item
 * name holds the perk's stem ("Spirit of Osmiomancy" -> Osmiomancy Gloves); none when unclear.
 */
function baseExotic(name: string, data: EditorData): EntryInputs['baseExotic'] {
  const stem = normal(name.replace(/^Spirit of (the )?/i, ''));
  if (!stem) return null;
  const candidates = Object.values(data.items).filter(
    (base) =>
      base.categoryId === 'armor-trait-exotic' &&
      [base.name, base.itemName ?? ''].some((text) => ` ${normal(text)} `.includes(` ${stem} `)),
  );
  const equipment = candidates.filter((base) =>
    ` ${normal(base.itemName ?? '')} `.includes(` ${stem} `),
  );
  const bases = new Map(
    (equipment.length ? equipment : candidates).map((base) => [
      canonicalHash(base.hash, data),
      base,
    ]),
  );
  if (bases.size !== 1) return null;
  const [hash, base] = [...bases][0]!;
  const english = data.bundle.tooltips[hash]?.text.en?.text;
  return english?.trim() ? { name: base.itemName ?? base.name, english } : null;
}

export interface EntrySources {
  hash: number;
  /** The enhanced copy whose manifest text and stats are merged in, if any. */
  enhancedHash?: number;
  data: EditorData;
  /** The text in the editor now. */
  english: string;
  associated: readonly Association[];
  compendiumLink: CompendiumLink | undefined;
  /** The link as last saved, with its copy of the cell; undefined without one. */
  savedCompendiumLink: CompendiumLink | undefined;
  compendium: CompendiumData | null;
  perks: SandboxPerkText | undefined;
  manifestStats: ManifestStats | undefined;
  instruction: string;
}

export function entryInputs(sources: EntrySources): EntryInputs {
  const { hash, data } = sources;
  const item = itemFor(hash, data);
  const enhanced =
    sources.enhancedHash === undefined ? undefined : itemFor(sources.enhancedHash, data);
  const own = manifestDescription(manifestText(item, sources.perks));
  const upgraded = enhanced ? manifestDescription(manifestText(enhanced, sources.perks)) : '';
  const manifest =
    upgraded && upgraded !== own ? `Base:\n${own || '(none)'}\nEnhanced:\n${upgraded}` : own;
  const name = item?.name ?? String(hash);
  const categoryId = item?.categoryId ?? '';
  return {
    hash,
    name,
    category: categoryId ? categoryDisplay(categoryId).label : 'Unknown',
    manifest,
    stats: stats(hash, sources.enhancedHash, sources.manifestStats),
    compendium: compendiumCell(
      sources.compendiumLink,
      sources.savedCompendiumLink,
      sources.compendium,
    ),
    english: sources.english,
    associations: sources.associated.flatMap((row) => {
      const target = itemFor(row.hash, data);
      return [
        {
          name: target?.name ?? String(row.hash),
          kind: row.kind === 'key-context' ? ('Builds on' as const) : ('References' as const),
        },
      ];
    }),
    baseExotic: categoryId === 'armor-trait-exotic-class-item' ? baseExotic(name, data) : null,
    instruction: sources.instruction,
  };
}
