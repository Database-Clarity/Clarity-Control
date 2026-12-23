import { inactiveMovesSchema } from '@clarity/core';
import { fetchJson, fetchOptionalJson } from './http';
import { bundleSchema, type Bundle } from './bundleSchema';
import { setTranslationAge } from './translationAge';
export { bundleSchema, type Bundle } from './bundleSchema';

/** Why a tooltip in the bundle's `unreadable` list cannot be edited or saved. */
export const unreadableMessage =
  'this version of the site cannot read it. Reload the page to edit it.';

export const bundleUrl =
  'https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database/editor-data-bundle/bundle.json';

export const inactiveMovesUrl =
  'https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database/editor-data/config/inactive.json';

/** `fresh` asks past GitHub's cache, which can serve the file minutes stale. */
export async function loadBundle(signal?: AbortSignal, fresh = false): Promise<Bundle> {
  // Moves are small, authoritative editor data. Do not wait for the asynchronously rebuilt
  // bundle to hide a moved item from another role's queue, or to restore it on reload.
  const [bundle, moves] = await Promise.all([
    fetchJson(fresh ? `${bundleUrl}?at=${Date.now()}` : bundleUrl, bundleSchema, {
      signal,
      cache: 'no-cache',
    }),
    fetchOptionalJson(`${inactiveMovesUrl}?at=${Date.now()}`, inactiveMovesSchema, {
      signal,
      cache: 'no-store',
    }),
  ]);
  setTranslationAge(!!bundle.translationAge);
  return { ...bundle, inactiveMoves: moves ?? {} };
}
