import { z } from 'zod';
import { takeEarly } from './dataRequests';
import type { ValidationKind } from './jsonValidation';
import { startWorker, validateInWorker } from './jsonValidationClient';
export { errorMessage } from './httpError';

/**
 * The large files, which a worker checks. Matches schema identity, never just a URL: callers
 * cannot accidentally bypass validation.
 */
async function workerKind(schema: z.ZodType): Promise<ValidationKind | undefined> {
  if (typeof Worker === 'undefined') return;
  const [{ bundleSchema, copiesSchema }, { itemsSchema }] = await Promise.all([
    import('./bundleSchema'),
    import('./generatorSchema'),
  ]);
  if (schema === bundleSchema) return 'bundle';
  if (schema === itemsSchema) return 'items';
  return schema === copiesSchema ? 'copies' : undefined;
}

export async function fetchJson<T>(
  url: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  const kind = await workerKind(schema);
  if (kind) startWorker(); // It loads while the file does.
  const response = await (takeEarly(url) ?? fetch(url, init));
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  if (!kind) return schema.parse(await response.json());
  const bytes = await validateInWorker(kind, await response.arrayBuffer());
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

/** Like `fetchJson` for a small file, but a 404 yields `undefined` (the file is optional). */
export async function fetchOptionalJson<T>(
  url: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T | undefined> {
  const response = await fetch(url, init);
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return schema.parse(await response.json());
}
