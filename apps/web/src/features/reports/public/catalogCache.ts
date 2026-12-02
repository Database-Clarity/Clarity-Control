import { showcaseTooltipHash } from '@clarity/core/markup/showcase';
import { loadReportCatalog, type ReportCatalog } from '../../../services/reports';

/** Search, forms, and account views share the public catalog within this page. */
let catalogPromise: Promise<ReportCatalog> | undefined;
export function reportCatalog(fresh = false): Promise<ReportCatalog> {
  if (!catalogPromise || fresh) {
    const current = loadReportCatalog().catch((error: unknown) => {
      if (catalogPromise === current) catalogPromise = undefined;
      throw error;
    });
    catalogPromise = current;
  }
  return catalogPromise;
}

/** Direct links resolve identity from the current public catalog. */
export async function reportItemCatalog(viewed: number): Promise<ReportCatalog> {
  if (
    !Number.isInteger(viewed) ||
    viewed <= 3 ||
    viewed > 0xffffffff ||
    viewed === showcaseTooltipHash
  )
    return { v: 1, sourceCommit: '0'.repeat(40), items: {} };
  return reportCatalog(true);
}
