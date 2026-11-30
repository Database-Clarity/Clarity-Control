export const exportEnginePath = '.exports/engine.mjs';
export const exportEnginePinPath = '.exports/PIN';
export const exportEngineCapabilitiesPath = '.exports/capabilities.json';
export const enhancedSymbolPublisherCapability = 'enhancedSymbolV1';
export const testNativeBaseEnhancedCapability = 'testNativeBaseEnhancedV1';
export const isNativeBaseEnhancedTestTarget = (repo: string, branch: string) =>
  repo === 'Database-Clarity/Live-Clarity-Database' && branch === 'converter-v2-test';
export const missingEnhancedEngineCapability =
  'The target converter is missing the native enhanced symbol engine capability. Install the compatible engine before publishing.';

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

function engineSupports(
  record: string | undefined,
  engineOid: string | undefined,
  pinOid: string | undefined,
  feature: 'enhancedSymbol' | 'nativeBaseEnhanced',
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
