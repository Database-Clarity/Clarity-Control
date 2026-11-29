import * as z from 'zod/mini';
import {
  reportFileMetadataHeader,
  type ReportFileMetadata,
} from '../../../../../packages/core/src/reports/attachments';
import { apiRequest } from '../../services/apiAuth';

const metadataSchema = z.object({ name: z.string(), note: z.string() });

export interface ReportScreenshot extends ReportFileMetadata {
  url: string;
}

/** Fetch with receipt/review authorization and use a local object URL for the image. */
export async function fetchScreenshot(id: string, n: number): Promise<ReportScreenshot | null> {
  const response = await apiRequest(`/reports/${id}/files/${n}`, { cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Screenshot unavailable (HTTP ${response.status})`);
  const raw = response.headers.get(reportFileMetadataHeader);
  let metadata: ReportFileMetadata | undefined;
  if (raw) {
    try {
      const decoded = metadataSchema.safeParse(JSON.parse(decodeURIComponent(raw)));
      if (decoded.success) metadata = decoded.data;
    } catch {
      // Older responses and intermediaries can omit metadata.
    }
  }
  return { name: '', note: '', ...metadata, url: URL.createObjectURL(await response.blob()) };
}
