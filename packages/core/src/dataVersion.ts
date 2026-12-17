/**
 * The data shape this build understands. The publisher writes it into bundle.json, the web sends
 * it with every request that writes tooltips or globals, and the Worker refuses an older or
 * missing one there.
 *
 * Raise it when a tab that does not know the new shape could damage data by saving: a stored field
 * it would drop, or data that moved out of bundle.json. A new field old tabs can safely ignore
 * does not need it. Release the web first, then the Worker, then the publisher.
 *
 * 1: the Compendium copies moved out of bundle.json into their own file.
 */
export const dataVersion = 1;

/** A query parameter: an older Worker ignores it, while a new header would fail its CORS check. */
export const dataVersionParam = 'dataVersion';
export const dataVersionCode = 'data-version';
/** Only the data version check answers with this status (Upgrade Required). */
export const dataVersionStatus = 426;
export const dataVersionMessage =
  'The site has been updated. Reload this page before you save. Your drafts are kept.';

const dataRoutes = /^\/(?:save|batches|globals|alias-groups|rollback)(?:\/|$)/;

/** Whether this request writes stored tooltips or globals. */
export const writesData = (method: string, path: string): boolean =>
  !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase()) && dataRoutes.test(path);

/** `path` with this build's data version where the Worker asks for it. */
export function withDataVersion(path: string, method = 'GET'): string {
  const [pathname, query] = path.split('?', 2);
  if (!writesData(method, pathname!)) return path;
  return `${pathname}?${query ? `${query}&` : ''}${dataVersionParam}=${dataVersion}`;
}
