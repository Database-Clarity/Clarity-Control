import { z } from 'zod';
import { apiRequest } from '../../../services/api';
import { ReportsHttpError } from '../pane/api';

/** The Reports page's lanes, by the report status each lists. */
export type LaneId = 'open' | 'triaged' | 'fixed';
export const lanes: readonly LaneId[] = ['open', 'triaged', 'fixed'];

const flag = z.union([z.boolean(), z.number()]).transform(Boolean);

/**
 * One row of `GET /reports/list`: a tooltip and language with reports in the asked status. The
 * kind and proof fields come from a newer Worker; an older one leaves them out.
 */
export const listRowSchema = z.object({
  owner_hash: z.number(),
  lang: z.string(),
  reports: z.number(),
  created_at: z.number(),
  has_role: flag.optional().default(false),
  has_account: flag.optional().default(false),
  dominant_kind: z.string().nullable().optional(),
  kind_counts: z.record(z.string(), z.number()).nullable().optional(),
  has_proof: flag.nullable().optional(),
});
export type ListRow = z.infer<typeof listRowSchema>;

const pageSchema = z.object({
  rows: z.array(listRowSchema),
  cursor: z.string().nullable().optional(),
});

export interface ListPage {
  /** The cursor this page was asked with ('' for the first). */
  from: string;
  rows: ListRow[];
  next: string | null;
  etag: string | undefined;
}

/**
 * One page of a lane. `etag` revalidates a page asked with the same cursor before: a 304 answers
 * `unchanged`. `no-store` keeps the browser cache out of it, so a 304 reaches this code.
 */
export async function fetchListPage(
  status: LaneId,
  from: string,
  etag: string | undefined,
  signal: AbortSignal,
): Promise<{ unchanged: true } | ({ unchanged: false } & ListPage)> {
  const query = new URLSearchParams({ status });
  if (from) query.set('cursor', from);
  const response = await apiRequest(`/reports/list?${query}`, {
    method: 'GET',
    cache: 'no-store',
    signal,
    headers: etag ? { 'If-None-Match': etag } : undefined,
  });
  if (response.status === 304) return { unchanged: true };
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === 'string') message = body.error;
    } catch {
      // Keep the status line.
    }
    throw new ReportsHttpError(response.status, message);
  }
  const page = pageSchema.parse(await response.json());
  return {
    unchanged: false,
    from,
    rows: page.rows,
    next: page.cursor ?? null,
    etag: response.headers.get('ETag') ?? undefined,
  };
}
