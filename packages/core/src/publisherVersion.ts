/**
 * The publisher build's version. build.mjs writes it into `.publisher/PIN` as `publisherVersion`;
 * the Worker hands a request to the installed publisher only when that PIN's version is at least
 * the one the request needs, and the installer refuses to install a lower one. The publisher
 * runtime itself still reads the names below.
 *
 * Raise it when a build learns something an older installed publisher would get wrong. The check
 * for the new feature then needs the new number; every older check keeps the number it has.
 *
 * 1: everything up to the editable showcase and reference upload stamps (the names below).
 * 2: a grouped perk keeps its published row until its main entry publishes (joined perks).
 * 3: the Feature showcase carries its associated tooltips.
 * 5: a large save may arrive packed (currentSaveStage.ts).
 * 6: base/enhanced pairs and set bonuses may publish to production, with an engine that allows it.
 */
export const publisherVersion = 6;

/**
 * The names version 1 declares. PINs built before the version (such as the live install a7b4f31bb, runtime
 * 2cf26961) list only these; such a PIN reads as version 1 when it lists all of them. New PINs still
 * list them: the publisher runtime reads them, and so do Workers and installers from before the
 * version. Remove this reading once a PIN with `publisherVersion` is installed on every target and
 * no Worker older than it can be rolled back to; the names themselves go when the runtime moves to
 * the version too.
 */
export const publisherVersion1Capabilities: readonly string[] = [
  'elementTags',
  'sandboxPointers',
  'scheduledBatches',
  'markupBraces',
  'prismaticTags',
  'inactiveMoves',
  'arrowSymbol',
  'numberTokens',
  'aliasGroups',
  'globalsRelease',
  'globalsExportsV1',
  'globalsConfigWithoutMarksV1',
  'globalsSaveV1',
  'scheduledGlobalsV1',
  'schedulePreparationV1',
  'savedChangesAcknowledgementV1',
  'draftBatchStagingV1',
  'scheduledBatchStagingV1',
  'currentSaveStagingV1',
  'exoticTags',
  'aliasGroupRemovals',
  'globalsInPlaceV1',
  'translationPublishV1',
  'clearedRemovals',
  'wholeSelectionV1',
  'enhancedSymbolV1',
  'enhancedPairPublishV1',
  'generatedPublishImpactV1',
  'stagedPublishV1',
  'aliasUploadStampV1',
  'testNativeBaseEnhancedV1',
  'dormantAssociationsV1',
  'editableShowcaseV1',
  'referenceUploadStampV1',
];

/** The version of the publisher a `.publisher/PIN` value describes; 0 for none or an unknown one. */
export function pinVersion(pin: unknown): number {
  if (pin === null || typeof pin !== 'object') return 0;
  const { publisherVersion: version, capabilities } = pin as Record<string, unknown>;
  if (version !== undefined)
    return typeof version === 'number' && Number.isSafeInteger(version) && version > 0
      ? version
      : 0;
  return Array.isArray(capabilities) &&
    publisherVersion1Capabilities.every((name) => capabilities.includes(name))
    ? 1
    : 0;
}
