type Fields = Record<string, unknown>;

/** A field of its own: `constructor` is no field unless the data holds one by that name. */
const field = (value: Fields, key: string) => (Object.hasOwn(value, key) ? value[key] : undefined);
const isPlain = (value: object) => Object.getPrototypeOf(value) === Object.prototype;

/**
 * Whether two JSON values hold the same: the answer of comparing their `stableStringify` texts,
 * without making them. The order of fields does not count, nor does a field that is `undefined`.
 * Anything that is not JSON, such as a date, is only the same as itself.
 */
export function sameContent(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let at = 0; at < a.length; at++) if (!sameContent(a[at], b[at])) return false;
    return true;
  }
  if (!isPlain(a) || !isPlain(b)) return false;
  const [left, right] = [a as Fields, b as Fields];
  for (const key of Object.keys(left)) if (!sameContent(left[key], field(right, key))) return false;
  for (const key of Object.keys(right))
    if (right[key] !== undefined && field(left, key) === undefined) return false;
  return true;
}
