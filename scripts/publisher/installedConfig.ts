import { createHash } from 'node:crypto';

/** The installer (plain Node) and the item list step write the same files from one config. */
interface InstalledConfig {
  generatorSha: string;
  facts?: object;
  aliasFacts?: unknown;
}
const plainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The generator's facts for every perk. The bundle's Feedback item lists also need the
 * generator's items (with icons) and categories.json at generatorSha.
 */
export function completeFacts({ generatorSha, facts, aliasFacts }: InstalledConfig): boolean {
  return (
    Object.keys(facts ?? {}).length > 0 &&
    plainObject(aliasFacts) &&
    aliasFacts.generatorSha === generatorSha &&
    plainObject(aliasFacts.items) &&
    Object.keys(aliasFacts.items).length > 0 &&
    Object.values(aliasFacts.items).every(
      (item) => plainObject(item) && typeof item.icon === 'string',
    ) &&
    Array.isArray(aliasFacts.categories) &&
    aliasFacts.categories.length > 0 &&
    aliasFacts.categories.every(
      (category) =>
        plainObject(category) &&
        typeof category.id === 'string' &&
        category.id !== '' &&
        (category.legacyType === undefined || typeof category.legacyType === 'string'),
    )
  );
}

/** config.json and installed.json, which binds the item list to these exact config bytes. */
export function installedFiles(config: InstalledConfig) {
  const bytes = Buffer.from(JSON.stringify(config, null, 2) + '\n', 'utf8');
  const configOid = createHash('sha1')
    .update(`blob ${bytes.byteLength}\0`)
    .update(bytes)
    .digest('hex');
  const installed = { version: 1, configOid, generatorSha: config.generatorSha };
  return {
    '.publisher/config.json': bytes,
    '.publisher/installed.json': Buffer.from(JSON.stringify(installed, null, 2) + '\n'),
  };
}
