import { compendiumCopiesFile, type CompendiumCell, type Tooltip } from '@clarity/core';
import { bundleUrl, loadBundle, type Bundle } from './bundle';
import { copiesSchema } from './bundleSchema';
import { fetchJson } from './http';
import { isPendingLink } from './pendingCopy';

/** Every copy this tab has seen, by name. A name is a digest of the copy, so it never goes stale. */
const known = new Map<string, CompendiumCell>();

/**
 * Puts the copies this tab knows into these tooltips' pending links, in place: nothing has read
 * the stand-ins, and drafts made meanwhile share these objects. Returns whether all are filled.
 */
export function fillCopies(tooltips: Iterable<Tooltip>): boolean {
  let complete = true;
  for (const { compendium: link } of tooltips) {
    if (!isPendingLink(link)) continue;
    const cell = known.get(link.snapshot.pendingCopy);
    if (cell) (link as { snapshot: CompendiumCell }).snapshot = cell;
    else complete = false;
  }
  return complete;
}

/**
 * Loads the copies beside the bundle of `sourceCommit`. GitHub may serve either file minutes
 * stale, so their commits can differ; that is fine when every copy the bundle names is here
 * (`fillCopies`), because equal names are equal copies. `fresh` asks past its cache.
 */
export async function fetchCopies(sourceCommit: string, fresh = false): Promise<void> {
  const url = bundleUrl.replace(/bundle\.json$/, compendiumCopiesFile);
  const query = `commit=${sourceCommit}${fresh ? `&at=${Date.now()}` : ''}`;
  const { copies } = await fetchJson(`${url}?${query}`, copiesSchema, {
    cache: 'no-cache',
  });
  for (const [name, cell] of Object.entries(copies)) known.set(name, cell);
}

/** Fills `bundle`, loading the copies when it names one this tab does not have yet. */
export async function completeBundle(bundle: Bundle): Promise<Bundle> {
  const tooltips = Object.values(bundle.tooltips);
  if (!fillCopies(tooltips)) {
    await fetchCopies(bundle.sourceCommit);
    if (!fillCopies(tooltips)) {
      await fetchCopies(bundle.sourceCommit, true);
      if (!fillCopies(tooltips))
        throw new Error('The saved Compendium copies do not match the loaded tooltips yet');
    }
  }
  return bundle;
}

/** For scripts: the bundle with every copy in it. */
export const loadCompleteBundle = async () => completeBundle(await loadBundle());
