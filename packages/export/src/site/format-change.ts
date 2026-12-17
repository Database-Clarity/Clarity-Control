// When a kept format v2 URL stops updating (PRODUCT.md "Format v2 compatibility"): only when
// something it served is removed, renamed, or retyped in the format. Additions never count, and
// neither does a key, style, or symbol that no current text happens to use.
import {
  isCategoryValueMarker,
  isDataKeyed,
  markerChange,
  type MarkerChange,
} from '../v2/markers.js';
import { formatSchema } from './reference/features.js';

type SchemaNode = {
  $ref?: string;
  type?: string;
  const?: unknown;
  enum?: readonly string[];
  oneOf?: SchemaNode[];
  items?: SchemaNode;
  properties?: Record<string, SchemaNode>;
  additionalProperties?: SchemaNode | boolean;
};

// A note holds the same lines as a description, so its markers are those of a top-level part.
const flattenNotes = (marker: string) => marker.replaceAll('.parts[].note[]', '');

/** Every key path, type, and class the published JSON Schema allows, as `markerSet` writes them. */
export function formatMarkers(): Set<string> {
  const schema = formatSchema() as unknown as SchemaNode & { $defs: Record<string, SchemaNode> };
  const markers = new Set<string>();
  const visit = (node: SchemaNode, path: string) => {
    if (node.$ref) return visit(schema.$defs[node.$ref.slice('#/$defs/'.length)]!, path);
    if (node.oneOf) return node.oneOf.forEach((option) => visit(option, path));
    const type = node.type ?? typeof (node.const ?? node.enum?.[0]);
    markers.add(`${path}:${type === 'integer' ? 'number' : type}`);
    for (const value of node.enum ?? []) markers.add(`class ${path}=${value}`);
    if (node.items && !path.endsWith('.note')) visit(node.items, `${path}[]`);
    for (const [key, child] of Object.entries(node.properties ?? {}))
      visit(child, `${path}.${isDataKeyed(path, true) ? '*' : key}`);
    if (typeof node.additionalProperties === 'object')
      visit(node.additionalProperties, `${path}.*`);
  };
  for (const shape of schema.oneOf!) visit(shape, '$');
  return markers;
}

const pathOf = (marker: string) => marker.slice(0, marker.lastIndexOf(':') + 1);

/**
 * The breaking changes between the markers a kept URL has served and those of its new build;
 * undefined when it can keep updating. `tokens` are the file's configured strings (outputTokens).
 */
export function formatChange(
  served: readonly string[],
  current: readonly string[],
  tokens: readonly string[],
): MarkerChange | undefined {
  const before = new Set(served.map(flattenNotes));
  const after = new Set(current.map(flattenNotes));
  const allowed = formatMarkers();
  for (const token of tokens) allowed.add(`token ${JSON.stringify(token)}`);
  const knownPaths = new Set([...before].filter((marker) => marker.startsWith('$')).map(pathOf));
  const categories = markerChange(
    served.filter(isCategoryValueMarker),
    current.filter(isCategoryValueMarker),
  );
  const added = [...after].filter(
    (marker) => marker.startsWith('$') && !before.has(marker) && knownPaths.has(pathOf(marker)),
  );
  const removed = [...before].filter(
    (marker) => !after.has(marker) && !allowed.has(marker) && !isCategoryValueMarker(marker),
  );
  added.push(...(categories?.added ?? []));
  removed.push(...(categories?.removed ?? []));
  return added.length || removed.length ? { added, removed } : undefined;
}
