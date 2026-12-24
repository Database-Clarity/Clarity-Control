import { z } from 'zod';
import { takeEarly } from './dataRequests';
import { validateInWorker } from './jsonValidationClient';
export { errorMessage } from './httpError';

async function parseResponse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  if (typeof Worker !== 'undefined') {
    // Match schema identity, never just a URL: callers cannot accidentally bypass validation.
    const [{ bundleSchema, copiesSchema }, { itemsSchema }] = await Promise.all([
      import('./bundleSchema'),
      import('./generatorSchema'),
    ]);
    const kind =
      (schema as z.ZodType) === bundleSchema
        ? 'bundle'
        : (schema as z.ZodType) === itemsSchema
          ? 'items'
          : (schema as z.ZodType) === copiesSchema
            ? 'copies'
            : undefined;
    if (kind) {
      const bytes = await validateInWorker(kind, await response.arrayBuffer());
      return JSON.parse(new TextDecoder().decode(bytes)) as T;
    }
  }
  return schema.parse(await response.json());
}

export async function fetchJson<T>(
  url: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  const response = await (takeEarly(url) ?? fetch(url, init));
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return parseResponse(response, schema);
}

/** Like `fetchJson`, but a 404 yields `undefined` (the file is optional). */
export async function fetchOptionalJson<T>(
  url: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T | undefined> {
  const response = await fetch(url, init);
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return parseResponse(response, schema);
}
