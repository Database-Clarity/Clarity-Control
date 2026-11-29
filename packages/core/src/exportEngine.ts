export const exportEnginePath = '.exports/engine.mjs';
export const exportEnginePinPath = '.exports/PIN';
export const exportEngineCapabilitiesPath = '.exports/capabilities.json';
export const enhancedSymbolPublisherCapability = 'enhancedSymbolV1';

/** The install record is valid only for the engine and source PIN in the same Git tree. */
export function engineSupportsEnhancedSymbol(
  record: unknown,
  engineOid: string | undefined,
  pinOid: string | undefined,
): boolean {
  if (!record || typeof record !== 'object') return false;
  const capability = record as Record<string, unknown>;
  return (
    capability.version === 1 &&
    capability.enhancedSymbol === true &&
    typeof capability.engineOid === 'string' &&
    typeof capability.pinOid === 'string' &&
    /^[a-f0-9]{40}$/.test(capability.engineOid) &&
    /^[a-f0-9]{40}$/.test(capability.pinOid) &&
    capability.engineOid === engineOid &&
    capability.pinOid === pinOid
  );
}
