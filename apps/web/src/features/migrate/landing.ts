import { apiUrl } from '../../services/api';
import { compendiumDatasetScope } from '../../services/compendium';
import { reviewStorageKey } from '../compendium/reviewProgress';
import type { Snapshot } from './snapshot';

/**
 * Compendium review progress is stored under the API address of the build that wrote it, and the
 * sending site may use another one. Files it under this build's address, where the review page
 * looks, or under the earlier address this browser still has the person's own progress at.
 * Progress that was sent under this build's address is preferred. Other keys stay as sent.
 */
export function landingPrefs(
  prefs: Snapshot['prefs'],
  local: Pick<Storage, 'getItem' | 'key' | 'length'>,
  dataset = compendiumDatasetScope,
  api = apiUrl,
): Snapshot['prefs'] {
  if (!api) return prefs;
  // The encoded scope holds no colon: the last one starts the account part.
  const account = (key: string) => key.slice(key.lastIndexOf(':'));
  const scope = (address: string) =>
    reviewStorageKey(`${dataset}|${address}`).slice(0, -':anonymous'.length);
  const localKeys = Array.from({ length: local.length }, (_, index) => local.key(index) ?? '');
  const landed: Snapshot['prefs'] = {};
  for (const [key, value] of Object.entries(prefs)) {
    if (!key.startsWith(scope('https://'))) {
      landed[key] = value;
      continue;
    }
    const own = scope(api) + account(key);
    if (key !== own && Object.hasOwn(prefs, own)) continue;
    const earlier =
      local.getItem(own) === null &&
      localKeys.find(
        (entry) => entry.startsWith(scope('https://')) && account(entry) === account(key),
      );
    landed[earlier || own] = value;
  }
  return landed;
}
