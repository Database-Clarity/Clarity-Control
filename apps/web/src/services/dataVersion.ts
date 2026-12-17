import { dataVersion, dataVersionStatus, writesData } from '../../../../packages/core/src/dataVersion';

/**
 * Whether the site was updated past this tab (core dataVersion.ts): the data file carries a newer
 * number, or the Worker refused a save over it. Never goes back; only a reload does.
 */
let outdated = false;
const listeners = new Set<() => void>();
export const siteOutdated = () => outdated;
export function subscribeSiteOutdated(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
function markOutdated() {
  if (outdated) return;
  outdated = true;
  for (const listener of listeners) listener();
}

export function checkDataVersion(version: number | undefined): void {
  if (version !== undefined && version > dataVersion) markOutdated();
}

/** Elsewhere the status can mean something else: the AI relay passes the provider's on. */
export function noteRefusedVersion(response: Response, path: string, method = 'GET'): Response {
  if (response.status === dataVersionStatus && writesData(method, path.split('?', 1)[0]!))
    markOutdated();
  return response;
}
