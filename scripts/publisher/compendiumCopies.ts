import { createHash } from 'node:crypto';
import {
  stableStringify,
  type CompendiumCell,
  type CompendiumLinkRef,
  type Tooltip,
} from '../../packages/core/src/index.js';

/**
 * Takes the Compendium copies (each link's `snapshot`) out of the tooltips for bundle.json. Links
 * keep everything else and name their copy by a digest of its content, so each copy is written
 * once and a name always means the same copy, whichever commit a reader got it from. The stored
 * tooltip files are not touched.
 */
export function splitCompendiumCopies(tooltips: Record<string, Tooltip>) {
  const copies: Record<string, CompendiumCell> = {};
  const links: Record<string, CompendiumLinkRef> = {};
  const rest: Record<string, Tooltip> = {};
  for (const [hash, tooltip] of Object.entries(tooltips)) {
    const { compendium, ...fields } = tooltip;
    rest[hash] = fields;
    if (!compendium) continue;
    const { snapshot, ...link } = compendium;
    const copy = createHash('sha256').update(stableStringify(snapshot)).digest('hex').slice(0, 32);
    copies[copy] ??= snapshot;
    links[hash] = { ...link, copy };
  }
  return { tooltips: rest, links, copies };
}
