import { converterSettings, expandAliases, type IntermediatePerks } from './converter/index.js';
import { customJsonStringify } from './converter/helpers.js';
import { databaseConverter } from './converter/publisher.js';
import { lowerInput } from './elementTags.js';
import { isSetBonusPerk, withSetBonusType } from './setBonus.js';
import { currentCategoryKey, type PublishedShowcase } from '@clarity/core';

/** The eight held presets, in the order the held converter builds them. */
export const legacyPresets = [
  'clarity',
  'dim',
  'crayon',
  'foundry',
  'lightGG',
  'braytech',
  'vaultZero',
  'clarityV2',
] as const;
export type LegacyPreset = (typeof legacyPresets)[number];

/** The seven presets that have a file at the old URLs today (clarityV2 has none). */
export const deployedLegacyPresets: readonly LegacyPreset[] = legacyPresets.filter(
  (preset) => preset !== 'clarityV2',
);

/** The published input: `liveDescriptions.json` (`perks`, plus `databaseSettings`, which is not used). */
export type LegacyInput = {
  perks: IntermediatePerks;
  databaseSettings?: unknown;
  showcase?: PublishedShowcase;
};

/** Bungie's manifest items, only the description is read (`DestinyInventoryItemDefinition`). */
export type InventoryItems = Record<
  string,
  { displayProperties?: { description?: string } } | undefined
>;

/**
 * Bungie's sandbox perks (`DestinySandboxPerkDefinition`), only the description is read. A set bonus
 * is keyed by its sandbox perk hash, so its Bungie text is here, not in the inventory items.
 */
export type SandboxPerks = InventoryItems;

export type LegacyOptions = {
  /**
   * Hashes whose English text equals Bungie's own description (see `bungieIdentical`).
   * Live outputs omit these rows. Empty when not given.
   */
  identical?: Iterable<string | number>;
  /** clarityV2: use the portable arrow character instead of the symbol. */
  arrowFallback?: boolean;
  /** Refresh a retained URL using the historical selection for its preset. */
  retained?: true;
  /** Also write Clarity's keywords: only for the publisher's check, which has to read every row. */
  keywords?: true;
};

/** The file name of a preset at the old URLs, with its exact case (`lightGG.json`, `vaultZero.json`). */
export const legacyFileName = (preset: LegacyPreset) => `${preset}.json`;

const encoder = new TextEncoder();

const isLegacyPreset = (preset: string): preset is LegacyPreset =>
  (legacyPresets as readonly string[]).includes(preset) && Object.hasOwn(converterSettings, preset);

/** Whether a retained legacy URL needs a build with the preset's historical row selection. */
export const retainedLegacyIncludesBungieIdentical = (preset: LegacyPreset) =>
  converterSettings[preset]?.optional === true;

/**
 * The hashes whose English text (after trimming) equals Bungie's description for that hash, the
 * same test the held publisher made against the manifest. An alias is tested with the text of the
 * tooltip it points at and its own hash's Bungie description. A set bonus is also tested with its
 * sandbox perk's description when `sandboxPerk` is given (set bonuses have no inventory item).
 */
export function bungieIdentical(
  input: LegacyInput,
  inventoryItem: InventoryItems,
  sandboxPerk?: SandboxPerks,
): string[] {
  const lookup = expandAliases(lowerInput(input).perks);
  const hashes: string[] = [];
  for (const hash of Object.keys(input.perks)) {
    const perk = lookup[hash];
    if (perk === undefined) continue;
    const english = perk.editor.en?.main.trim() || '';
    if (
      english === inventoryItem[hash]?.displayProperties?.description ||
      (isSetBonusPerk(perk) && english === sandboxPerk?.[hash]?.displayProperties?.description)
    ) {
      hashes.push(hash);
    }
  }
  return hashes;
}

/**
 * Builds one legacy file using the held converter format. Live files exclude Bungie-identical
 * rows. Set bonuses have the legacy type name `Armor Set Bonus` (see setBonus.ts). The seven files
 * at the old URLs leave out Clarity's keywords, such as Devour (owner 2026-12-29), but text that
 * imports a keyword still resolves.
 * Throws if the preset is unknown or the input is invalid for it (bad references, missing imports).
 */
export function buildLegacy(
  input: LegacyInput,
  preset: LegacyPreset,
  options: LegacyOptions = {},
): Uint8Array {
  if (!isLegacyPreset(preset)) throw new Error(`Unknown legacy preset: ${String(preset)}`);
  const identical = new Set([...(options.identical ?? [])].map(String));
  const perks = withSetBonusType(
    lowerInput(
      input,
      preset === 'clarityV2' ? (options.arrowFallback ? 'fallback' : undefined) : 'legacy',
    ).perks,
  );
  const output = databaseConverter(
    preset,
    perks,
    identical,
    options.retained === true && retainedLegacyIncludesBungieIdentical(preset),
  );
  if (preset !== 'clarityV2' && !options.keywords)
    for (const [hash, { type }] of Object.entries(expandAliases(perks)))
      if (type && currentCategoryKey(type) === 'keyword') delete output[hash];
  const text = customJsonStringify(output, ['stat', 'multiplier', 'weaponTypes', 'classNames']);
  return encoder.encode(text);
}

/** `versions.json` contents: any other keys are kept as they are. */
export type LegacyVersions = { descriptions: number; [key: string]: unknown };

/** The next `versions.json`: `descriptions` + 0.0001, written as the held publisher wrote it. */
export function nextVersions(previous: LegacyVersions): {
  value: LegacyVersions;
  bytes: Uint8Array;
} {
  if (typeof previous?.descriptions !== 'number' || !Number.isFinite(previous.descriptions)) {
    throw new Error('versions.json needs a numeric "descriptions" value');
  }
  const value = {
    ...previous,
    descriptions: Number((previous.descriptions * 10000 + 1).toFixed(4)) / 10000,
  };
  return { value, bytes: encoder.encode(JSON.stringify(value, null, 1)) };
}

export type LegacyFileResult =
  | { preset: LegacyPreset; name: string; ok: true; bytes: Uint8Array }
  | { preset: LegacyPreset; name: string; ok: false; error: Error };

export type LegacyBuild = {
  files: LegacyFileResult[];
  versions: { name: 'versions.json'; value: LegacyVersions; bytes: Uint8Array };
};

/**
 * Builds every legacy file on its own: one preset failing never stops the others. Its result has
 * `ok: false` and the error, and the caller keeps (carries forward) the old file. `versions.json`
 * is always bumped by 0.0001 from `previousVersions`, whatever the files' outcomes.
 */
export function buildAllLegacy(
  input: LegacyInput,
  previousVersions: LegacyVersions,
  options: LegacyOptions & { presets?: readonly LegacyPreset[] } = {},
): LegacyBuild {
  const versions = nextVersions(previousVersions);
  const identical = [...(options.identical ?? [])];
  const files = (options.presets ?? deployedLegacyPresets).map((preset): LegacyFileResult => {
    const name = legacyFileName(preset);
    try {
      return {
        preset,
        name,
        ok: true,
        bytes: buildLegacy(input, preset, { identical, retained: options.retained }),
      };
    } catch (error) {
      return {
        preset,
        name,
        ok: false,
        error: error instanceof Error ? error : new Error(String(error)),
      };
    }
  });
  return { files, versions: { name: 'versions.json', ...versions } };
}
