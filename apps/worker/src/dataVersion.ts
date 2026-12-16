import {
  dataVersion,
  dataVersionCode,
  dataVersionMessage,
  dataVersionParam,
  dataVersionStatus,
  writesData,
} from '@clarity/core';
import { json } from './http.js';

/**
 * Refuses a write of tooltips or globals from a tab that does not know the current data shape
 * (core dataVersion.ts). Such a tab may have loaded tooltips without fields it would then drop.
 * `kind` and `message` are the /globals envelope, so tabs already open can show the sentence too.
 */
export function refuseOldDataVersion(method: string, url: URL): Response | undefined {
  if (!writesData(method, url.pathname)) return;
  const sent = url.searchParams.get(dataVersionParam) ?? '';
  if (/^[1-9]\d{0,8}$/.test(sent) && Number(sent) >= dataVersion) return;
  return json(
    {
      error: dataVersionMessage,
      code: dataVersionCode,
      kind: 'invalid',
      message: dataVersionMessage,
    },
    dataVersionStatus,
  );
}
