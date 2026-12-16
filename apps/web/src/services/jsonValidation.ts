import { bundleSchema, copiesSchema } from './bundleSchema';
import { itemsSchema } from './generatorSchema';

const schemas = { bundle: bundleSchema, items: itemsSchema, copies: copiesSchema };
export type ValidationKind = keyof typeof schemas;

/** Run the original schemas, including refinements/defaults and unknown-field stripping. */
export function validateJsonBytes(kind: ValidationKind, bytes: ArrayBuffer): ArrayBuffer {
  const input: unknown = JSON.parse(new TextDecoder().decode(bytes));
  const output = schemas[kind].parse(input);
  return new TextEncoder().encode(JSON.stringify(output)).buffer;
}
