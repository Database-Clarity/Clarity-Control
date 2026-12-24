import { z } from 'zod';
import { takeEarly } from './dataRequests';
import { startValidation, validateInWorker } from './jsonValidationClient';
import { workerChecked } from './workerChecked';
export { errorMessage } from './httpError';

async function request<T>(url: string, schema: z.ZodType<T>, init?: RequestInit) {
  const kind = typeof Worker === 'undefined' ? undefined : workerChecked.get(schema);
  // The worker starts while the answer is on its way.
  if (kind) startValidation();
  const response = await (takeEarly(url) ?? fetch(url, init));
  return {
    response,
    async read(): Promise<T> {
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
      if (!kind) return schema.parse(await response.json());
      const bytes = await validateInWorker(kind, await response.arrayBuffer());
      return JSON.parse(new TextDecoder().decode(bytes)) as T;
    },
  };
}

export async function fetchJson<T>(
  url: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  return (await request(url, schema, init)).read();
}

/** Like `fetchJson`, but a 404 yields `undefined` (the file is optional). */
export async function fetchOptionalJson<T>(
  url: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T | undefined> {
  const { response, read } = await request(url, schema, init);
  return response.status === 404 ? undefined : read();
}
