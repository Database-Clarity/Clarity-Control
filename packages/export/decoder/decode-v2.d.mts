// Types of the reference decoder (decode-v2.mjs), for packages that type-check without allowJs.
type V2ReadOptions = {
  source?: 'current' | 'published-legacy' | 'published-reference';
  preserveSymbolKey?: boolean;
  preserveParentKeys?: boolean;
};

// Each perk keeps the keys the file chose, including buildsOn and references.
export function decodeV2(
  file: unknown,
  options?: V2ReadOptions,
): Record<string, { hash: number; descriptions: object; [key: string]: unknown }>;
export function validateV2(file: unknown, options?: V2ReadOptions): 'icon' | 'symbol' | undefined;
export function referenceDecoderSource(): string;
