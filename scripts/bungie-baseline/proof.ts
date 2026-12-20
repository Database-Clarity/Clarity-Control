// What the baseline must not change, computed with the functions the app and the publisher use.
import {
  composeAliases,
  exportLegacy,
  isTextlessDescription,
  publishableHashInput,
  tooltipSchema,
  translationQueue,
  type AliasGroups,
  type Aliases,
  type AliasItems,
  type LegacyCatalog,
  type SandboxConflicts,
  type SandboxPointers,
} from '../../packages/core/src/index.js';
import { buildLegacy, legacyPresets, type LegacyInput } from '../../packages/export/src/index.js';
import { sha256, sorted, type Files } from './plan.js';

export interface Facts {
  items: AliasItems;
  categories: { id: string; legacyType?: string }[];
  aliases: Aliases;
  sandboxConflicts: SandboxConflicts;
  groups?: AliasGroups;
  pointers?: SandboxPointers;
}

/** Digests of the Review inputs, the translation states, and every output file. */
export function outputs(files: Files, facts: Facts, now: number): Record<string, string> {
  const tooltips = sorted(files).map(([, bytes]) => tooltipSchema.parse(JSON.parse(bytes)));
  const { aliases } = composeAliases(
    facts.aliases,
    facts.groups,
    facts.items,
    facts.sandboxConflicts,
    facts.pointers,
  );
  const catalog: LegacyCatalog = {};
  for (const [hash, item] of Object.entries(facts.items)) {
    const type = facts.categories.find(({ id }) => id === item.categoryId)?.legacyType;
    catalog[hash] = {
      name: item.name,
      type: type ?? item.categoryId,
      ...(item.itemHash === undefined ? {} : { itemHash: item.itemHash }),
    };
  }
  // Empty tooltips export nothing, and an export refuses an association to one: leave both out.
  // It also refuses the pilot's `{{base||enhanced}}` text without the option.
  const written = tooltips.filter((tooltip) => !isTextlessDescription(tooltip));
  const hashes = new Set(written.map(({ hash }) => hash));
  const exported = written.map((tooltip) => ({
    ...tooltip,
    associated: tooltip.associated.filter(({ hash }) => hashes.has(hash)),
  }));
  const perks = exportLegacy(exported, now, catalog, aliases, { testNativeBaseEnhanced: true });
  const shared = JSON.stringify({ perks });
  const input = JSON.parse(shared) as LegacyInput;
  return {
    review: sha256(tooltips.map((tooltip) => publishableHashInput(tooltip, aliases)).join('\n')),
    translations: sha256(
      JSON.stringify(
        translationQueue(tooltips, undefined, aliases).map(({ tooltip, ...state }) => [
          tooltip.hash,
          state,
        ]),
      ),
    ),
    shared: sha256(shared),
    ...Object.fromEntries(
      legacyPresets.map((preset) => [
        preset,
        sha256(Buffer.from(buildLegacy(input, preset, { identical: [] })).toString('utf8')),
      ]),
    ),
  };
}
