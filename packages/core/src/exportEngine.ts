import { hasElementTags } from './markup/elementTags.js';
import { pinVersion } from './publisherVersion.js';

export const exportEnginePath = '.exports/engine.mjs';
export const exportEnginePinPath = '.exports/PIN';
export const exportEngineCapabilitiesPath = '.exports/capabilities.json';
export const enhancedSymbolPublisherCapability = 'enhancedSymbolV1';
export const isNativeBaseEnhancedTestTarget = (repo: string, branch: string) =>
  repo === 'Database-Clarity/Live-Clarity-Database' && branch === 'converter-v2-test';
export const isProductionPublishTarget = (repo: string, branch: string) =>
  repo === 'Database-Clarity/Live-Clarity-Database' && branch === 'converter';

export type PublishHoldsRelease = 'production' | 'test';

/**
 * Which target the installed publisher may publish held rows to: base/enhanced pairs on both, and
 * set bonuses on production only. The target's converter engine must allow the same.
 */
export function publishHoldsRelease(
  pin: unknown,
  repo: string,
  branch: string,
): PublishHoldsRelease | undefined {
  const version = pinVersion(pin);
  if (isProductionPublishTarget(repo, branch)) return version >= 6 ? 'production' : undefined;
  if (isNativeBaseEnhancedTestTarget(repo, branch)) return version >= 1 ? 'test' : undefined;
}

export const missingEnhancedEngineCapability =
  'The target converter is missing the native enhanced symbol engine capability. Install the compatible engine before publishing.';
export const missingDormantAssociationsEngineCapability =
  'Install the compatible export engine before publishing references.';
export const missingEnhancedOriginEngineCapability =
  'The target converter is missing enhanced origin variant support. Install the compatible engine before publishing.';
export const missingElementTagsEngineCapability =
  'The target converter cannot read element tags yet. Install the compatible export engine before publishing.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** An alias can select the variant from its own facts when it has a concrete text source. */
export function usesEnhancedOriginVariant(perks: Readonly<Record<string, unknown>>): boolean {
  return Object.values(perks).some((row) => {
    if (!isRecord(row) || row.isEnhancedOrigin !== true) return false;
    const source =
      'aliasOf' in row
        ? (typeof row.aliasOf === 'number' || typeof row.aliasOf === 'string') && perks[row.aliasOf]
        : row;
    return (
      isRecord(source) &&
      !('aliasOf' in source) &&
      isRecord(source.editor) &&
      Object.values(source.editor).some(
        (cell) =>
          isRecord(cell) &&
          [cell.main, cell.secondary].some(
            (text) => typeof text === 'string' && text.trim() !== '',
          ),
      )
    );
  });
}

/** Whether a published text holds an element tag, which only an engine that declares it may get. */
export function usesElementTags(perks: Readonly<Record<string, unknown>>): boolean {
  return Object.values(perks).some(
    (row) =>
      isRecord(row) &&
      isRecord(row.editor) &&
      Object.values(row.editor).some(
        (cell) =>
          isRecord(cell) &&
          [cell.main, cell.secondary].some(
            (text) => typeof text === 'string' && hasElementTags(text),
          ),
      ),
  );
}

/** The install record is valid only for the engine and source PIN in the same Git tree. */
export function engineSupportsEnhancedSymbol(
  record: string | undefined,
  engineOid: string | undefined,
  pinOid: string | undefined,
): boolean {
  return engineSupports(record, engineOid, pinOid, 'enhancedSymbol');
}

export function engineSupportsNativeBaseEnhanced(
  record: string | undefined,
  engineOid: string | undefined,
  pinOid: string | undefined,
): boolean {
  return engineSupports(record, engineOid, pinOid, 'nativeBaseEnhanced');
}

export function engineSupportsProductionPublishHolds(
  record: string | undefined,
  engineOid: string | undefined,
  pinOid: string | undefined,
): boolean {
  return (
    engineSupportsNativeBaseEnhanced(record, engineOid, pinOid) &&
    engineSupports(record, engineOid, pinOid, 'productionPublishHolds')
  );
}

export function engineSupportsEnhancedOriginVariant(
  record: string | undefined,
  engineOid: string | undefined,
  pinOid: string | undefined,
): boolean {
  return engineSupports(record, engineOid, pinOid, 'enhancedOriginVariant');
}

export function engineSupportsDormantAssociations(
  record: string | undefined,
  engineOid: string | undefined,
  pinOid: string | undefined,
): boolean {
  return engineSupports(record, engineOid, pinOid, 'dormantAssociations');
}

export function engineSupportsElementTags(
  record: string | undefined,
  engineOid: string | undefined,
  pinOid: string | undefined,
): boolean {
  return engineSupports(record, engineOid, pinOid, 'elementTags');
}

function engineSupports(
  record: string | undefined,
  engineOid: string | undefined,
  pinOid: string | undefined,
  feature:
    | 'enhancedSymbol'
    | 'nativeBaseEnhanced'
    | 'productionPublishHolds'
    | 'enhancedOriginVariant'
    | 'dormantAssociations'
    | 'elementTags',
): boolean {
  if (!record || record.length > 1024) return false;
  let capability: Record<string, unknown>;
  try {
    capability = JSON.parse(record);
  } catch {
    return false;
  }
  if (!capability || typeof capability !== 'object') return false;
  return (
    capability.version === 1 &&
    capability[feature] === true &&
    typeof capability.engineOid === 'string' &&
    typeof capability.pinOid === 'string' &&
    /^[a-f0-9]{40}$/.test(capability.engineOid) &&
    /^[a-f0-9]{40}$/.test(capability.pinOid) &&
    capability.engineOid === engineOid &&
    capability.pinOid === pinOid
  );
}
