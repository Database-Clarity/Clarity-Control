import {
  engineSupportsEnhancedSymbol,
  exportEngineCapabilitiesPath,
  exportEnginePath,
  exportEnginePinPath,
  findElementTags,
  missingEnhancedEngineCapability,
} from '../../packages/core/src/index.js';
import type { Repository, Tree } from './git.js';

export function requireEnhancedEngine(repo: Pick<Repository, 'blob'>, tree: Tree): void {
  const record = tree[exportEngineCapabilitiesPath];
  if (
    !engineSupportsEnhancedSymbol(
      record ? repo.blob(record) : undefined,
      tree[exportEnginePath],
      tree[exportEnginePinPath],
    )
  )
    throw new Error(missingEnhancedEngineCapability);
}

/** Reject authored tokens the legacy consumer cannot render. */
export function unloweredEntry(entries: Record<string, unknown>): string | undefined {
  const strings = (value: unknown): string[] =>
    typeof value === 'string'
      ? [value]
      : value && typeof value === 'object'
        ? Object.values(value).flatMap(strings)
        : [];
  const unlowered = (text: string) =>
    /[\uE000\uE001]/.test(text) || findElementTags(text).length > 0 || text.includes('#{');
  for (const [hash, entry] of Object.entries(entries))
    if (strings(entry).some(unlowered)) return hash;
  return undefined;
}
