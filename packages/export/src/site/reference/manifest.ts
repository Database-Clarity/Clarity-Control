import { readJson } from '../util.js';

export type ReferenceInventory = Readonly<
  Record<
    string,
    { itemTypeDisplayName?: unknown; displayProperties?: { icon?: unknown; description?: unknown } }
  >
>;

const bungie = 'https://www.bungie.net';
const inventoryTable = (value: unknown): ReferenceInventory | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as ReferenceInventory)
    : undefined;

/** Optional demo metadata. The live index may have advanced beyond a carried publish pin. */
export async function readReferenceInventory(
  version: string,
  file?: string,
): Promise<ReferenceInventory | undefined> {
  try {
    if (file) {
      const manifest = readJson<{ version?: string; inventoryItem?: ReferenceInventory }>(file);
      return manifest.version === version ? inventoryTable(manifest.inventoryItem) : undefined;
    }
    const signal = AbortSignal.timeout(30_000);
    const response = await fetch(bungie + '/Platform/Destiny2/Manifest/', { signal });
    if (!response.ok) return undefined;
    const index = (await response.json()) as {
      Response?: {
        version?: string;
        jsonWorldComponentContentPaths?: { en?: { DestinyInventoryItemDefinition?: string } };
      };
    };
    if (index.Response?.version !== version) return undefined;
    const path = index.Response.jsonWorldComponentContentPaths?.en?.DestinyInventoryItemDefinition;
    if (!path?.startsWith('/common/')) return undefined;
    const inventory = await fetch(bungie + path, { signal });
    if (inventory.ok) return inventoryTable(await inventory.json());
  } catch {
    // Icon and name still render if the published manifest cannot be read.
  }
  return undefined;
}
