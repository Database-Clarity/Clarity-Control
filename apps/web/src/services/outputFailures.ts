import { z } from 'zod';
import { apiRequest } from './api';
import { requestError } from './httpError';

const failuresSchema = z.object({
  failures: z.array(
    z.object({
      scope: z.enum(['all', 'v2', 'files']),
      files: z.array(z.string()),
      since: z.string().datetime({ offset: true }).nullable().catch(null),
      reason: z.string(),
      runUrl: z.string().url().nullable(),
      retry: z.enum(['hourly', 'running', 'stopped', 'missing', 'never']),
    }),
  ),
});
export type OutputFailure = z.infer<typeof failuresSchema>['failures'][number];

/** Maintainers: the app files that are behind the published data or failed to build, and why. */
export async function getOutputFailures(): Promise<OutputFailure[]> {
  const response = await apiRequest('/outputs/status');
  if (!response.ok) throw requestError('app file check', response.status, await response.text());
  return failuresSchema.parse(await response.json()).failures;
}
