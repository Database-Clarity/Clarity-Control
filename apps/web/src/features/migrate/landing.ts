import { apiUrl } from '../../services/api';
import { compendiumDatasetScope } from '../../services/compendium';
import { reviewStorageKey } from '../compendium/reviewProgress';
import type { Snapshot } from './snapshot';

/**
 * Compendium review progress is stored under the API address of the build that wrote it, and the
 * sending site may use another one. Files it under this build's address, where the review page
 * looks; progress that was sent under this address already is preferred. Other keys stay as sent.
 */
export function landingPrefs(
  prefs: Snapshot['prefs'],
  dataset = compendiumDatasetScope,
  api = apiUrl,
): Snapshot['prefs'] {
  if (!api) return prefs;
  // The encoded scope holds no colon: the last one starts the account part.
  const scope = (address: string) =>
    reviewStorageKey(`${dataset}|${address}`).slice(0, -':anonymous'.length);
  const landed: Snapshot['prefs'] = {};
  for (const [key, value] of Object.entries(prefs)) {
    const here = key.startsWith(scope('https://'))
      ? scope(api) + key.slice(key.lastIndexOf(':'))
      : key;
    if (here === key || !Object.hasOwn(prefs, here)) landed[here] = value;
  }
  return landed;
}
