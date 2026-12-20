import { z } from 'zod';
import { apiRequest } from './api';
import { requestError } from './httpError';

const statusSchema = z.object({
  state: z.enum(['current', 'running', 'waiting', 'failed', 'bungie-unavailable']),
  checkedAt: z.string().datetime({ offset: true }),
  reason: z.string().nullish(),
  runUrl: z.string().url().nullish(),
  retryAt: z.string().datetime({ offset: true }).nullish(),
});
export type ItemListStatus = z.infer<typeof statusSchema>;

/** How the item list compares with Bungie now; `start` also starts the generator when it is behind. */
export async function itemListStatus(start = false): Promise<ItemListStatus> {
  const response = await apiRequest('/generator/refresh', start ? { method: 'POST' } : undefined);
  if (!response.ok) throw requestError('generator check', response.status, await response.text());
  return statusSchema.parse(await response.json());
}
