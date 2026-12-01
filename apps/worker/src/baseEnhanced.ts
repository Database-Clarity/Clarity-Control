import {
  baseEnhancedPublishMessage,
  enhancedPairPublishCapability,
  enhancedPairPublishMessage,
  enhancedPublishPairs,
  isTextlessDescription,
  markupImports,
  productionPublishHoldsCapability,
  publishHoldsCapability,
  resolveAlias,
  splitComposedEnhancedPair,
  switchingEnhancedPair,
  showcaseTooltipHash,
  tooltipSchema,
  type Aliases,
  type InactiveMoves,
  type Tooltip,
} from '@clarity/core';
import { refuseReservedNames } from './elementTags.js';
import type { GitHub } from './github.js';
import type { AliasScope } from './catalog.js';
import { HttpError } from './http.js';
import { clearedStates } from './inactiveMoves.js';

/** Unrelated requests stay on the same path. Read both sources at the admission head. */
export async function refuseUnpairedEnhancedPublish(
  github: GitHub,
  head: string,
  hashes: readonly number[],
  pin: unknown,
  batch?: {
    proposed: readonly Tooltip[];
    snapshots: ReadonlyMap<number, Tooltip | null>;
  },
) {
  const capabilities = (pin as { capabilities?: unknown } | null)?.capabilities;
  const supported =
    Array.isArray(capabilities) && capabilities.includes(enhancedPairPublishCapability);
  const pairs = enhancedPublishPairs.filter(({ base, enhanced }) => {
    const hasBase = hashes.includes(base);
    const hasEnhanced = hashes.includes(enhanced);
    return hasBase !== hasEnhanced || (hasBase && (!supported || !!batch));
  });
  if (!pairs.length) return;
  const files = await github.files(
    pairs.flatMap(({ base, enhanced }) => [
      `live/tooltips/${enhanced}.json`,
      `tooltips/${enhanced}.json`,
      `tooltips/${base}.json`,
    ]),
    head,
  );
  for (const [index, pair] of pairs.entries()) {
    const english = (file: (typeof files)[number] | undefined, hash: number) => {
      if (!file) return undefined;
      const tooltip = tooltipSchema.parse(file.value);
      if (tooltip.hash !== hash) throw new HttpError(502, 'Stored tooltip hash mismatch');
      return tooltip.text.en?.text;
    };
    const live = english(files[index * 3], pair.enhanced);
    const enhanced = english(files[index * 3 + 1], pair.enhanced);
    const base = english(files[index * 3 + 2], pair.base);
    const proposedEnglish = (hash: number) =>
      batch?.proposed.find((tooltip) => tooltip.hash === hash)?.text.en?.text;
    if (
      switchingEnhancedPair(pair, base, enhanced, live) ||
      switchingEnhancedPair(pair, proposedEnglish(pair.base), proposedEnglish(pair.enhanced), live)
    ) {
      if (!hashes.includes(pair.base) || !hashes.includes(pair.enhanced))
        throw new HttpError(422, enhancedPairPublishMessage(pair));
      if (!supported)
        throw new HttpError(
          409,
          `Update the installed publisher. ${enhancedPairPublishMessage(pair)}`,
        );
      if (
        batch &&
        splitComposedEnhancedPair(
          pair,
          proposedEnglish(pair.base),
          proposedEnglish(pair.enhanced),
          batch.snapshots.get(pair.base)?.text.en?.text,
          live,
        )
      )
        throw new HttpError(422, enhancedPairPublishMessage(pair));
    }
  }
}

/**
 * A text without English, published with it, reads as having none. `removals` collects the roots
 * a publish removes for that, with their reviewed digest: they are left out of the checks and of
 * the result.
 */
interface Clearing {
  moves: InactiveMoves;
  removals?: Map<number, string>;
  projectDormantAssociations?: boolean;
  testNativeBaseEnhanced?: () => Promise<boolean>;
}

export function publicationHoldsAdmission(github: GitHub, pin: unknown) {
  const { GITHUB_OWNER, GITHUB_REPO, LIVE_BRANCH } = github.env;
  const capability = publishHoldsCapability(pin, `${GITHUB_OWNER}/${GITHUB_REPO}`, LIVE_BRANCH);
  let verified: Promise<boolean> | undefined;
  const native = () =>
    (verified ??= capability
      ? github.supportsNativePublication(capability)
      : Promise.resolve(false));
  const setBonuses = () =>
    capability === productionPublishHoldsCapability ? native() : Promise.resolve(false);
  return { native, setBonuses };
}

/** Fail closed, at one immutable data commit, before signing or writing consumer input.
 * Scan all languages and whole imported documents, including named exports and globals.
 * A visited set bounds cycles; GitHub's request budget bounds arbitrarily deep graphs.
 */
export async function refuseBaseEnhanced(
  github: GitHub,
  head: string,
  roots: readonly number[],
  aliases: Aliases,
  loaded: readonly Tooltip[] = [],
  scope?: AliasScope,
  { moves, removals, testNativeBaseEnhanced, projectDormantAssociations }: Clearing = { moves: {} },
): Promise<ReadonlyMap<number, Tooltip>> {
  const known = new Map(loaded.map((tooltip) => [tooltip.hash, tooltip]));
  const loadMissing = async (hashes: readonly number[]) => {
    const missing = hashes.filter((hash) => !known.has(hash));
    if (!missing.length) return;
    const files = await github.files(
      missing.map((hash) => `tooltips/${hash}.json`),
      head,
    );
    files.forEach((file, index) => {
      if (!file) return;
      const tooltip = tooltipSchema.parse(file.value);
      if (tooltip.hash !== missing[index]) throw new HttpError(502, 'Stored tooltip hash mismatch');
      known.set(tooltip.hash, tooltip);
    });
  };
  const loadedStates = (hashes: readonly number[]) =>
    clearedStates(
      github,
      head,
      hashes.flatMap((hash) => known.get(hash) ?? []),
      moves,
    );
  const visited = new Set<number>();
  let pending = roots.every((hash) => hash === showcaseTooltipHash) ? [...roots] : [...roots, 2, 3];
  while (pending.length) {
    if (scope) aliases = scope.extend(pending);
    const first = !visited.size;
    const targets = [...new Set(pending.map((hash) => resolveAlias(hash, aliases)))];
    const imported = first ? undefined : targets.find((hash) => removals?.has(hash));
    if (imported !== undefined)
      throw new HttpError(422, `A selected tooltip imports cleared tooltip ${imported}`);
    const hashes = targets.filter((hash) => !visited.has(hash));
    if (!hashes.length) break;
    hashes.forEach((hash) => visited.add(hash));
    await loadMissing(hashes);
    const states = await loadedStates(hashes);
    pending = [];
    for (const hash of hashes) {
      const tooltip = known.get(hash);
      if (!tooltip) continue;
      if (hash === showcaseTooltipHash) {
        if (!first || !roots.includes(hash))
          throw new HttpError(422, 'The Feature showcase cannot be imported.');
        // The publish/save guard validates this isolated example with the format v2 parser.
        continue;
      }
      const cleared = states.get(hash);
      if (first && removals && cleared?.state === 'removal') {
        removals.set(hash, cleared.reviewed);
        continue;
      }
      if (first && removals && cleared?.state === 'removed')
        throw new HttpError(409, `Tooltip ${hash} changed since review; refresh saved changes`);
      if (cleared && !first)
        throw new HttpError(422, `A selected tooltip imports cleared tooltip ${hash}`);
      if (cleared || isTextlessDescription(tooltip))
        throw new HttpError(422, `Tooltip ${hash} has no text to publish`);
      for (const translation of Object.values(tooltip.text)) {
        if (!translation) continue;
        const text = translation.text;
        if (text.includes('{{') && !(await testNativeBaseEnhanced?.()))
          throw new HttpError(422, baseEnhancedPublishMessage);
        for (const line of markupImports(text)) {
          const from = line.match(/ from (\d+|global) *$/)?.[1];
          if (!from) continue;
          const target = from === 'global' ? 1 : Number(from);
          if (resolveAlias(target, aliases) === showcaseTooltipHash)
            throw new HttpError(422, 'The Feature showcase cannot be imported.');
          pending.push(target);
        }
      }
    }
  }
  // Associations reference live entries, not their draft markup or draft associations.
  // Check only direct targets of the selected roots, separately from the import walk.
  const targets = roots.flatMap((hash) => {
    const root = resolveAlias(hash, aliases);
    return removals?.has(root) ? [] : (known.get(root)?.associated.map(({ hash }) => hash) ?? []);
  });
  if (scope) aliases = scope.extend(targets);
  const associated = [...new Set(targets.map((hash) => resolveAlias(hash, aliases)))];
  await loadMissing(associated);
  const states = await loadedStates(associated);
  for (const hash of associated) {
    const target = known.get(hash);
    const state = states.get(hash)?.state;
    if (state === 'removal' || (state && !projectDormantAssociations))
      throw new HttpError(422, `A selected tooltip associates cleared tooltip ${hash}`);
    if (!projectDormantAssociations && target && isTextlessDescription(target)) {
      const source = roots
        .map((root) => resolveAlias(root, aliases))
        .find((root) =>
          known
            .get(root)
            ?.associated.some((reference) => resolveAlias(reference.hash, aliases) === hash),
        );
      throw new HttpError(
        422,
        `Tooltip ${source} references tooltip ${hash}, which has no text to publish`,
      );
    }
    // A reference is not a read of its target's saved description. Keep the documents
    // actually used by this publish for the caller's content checks.
    if (projectDormantAssociations && !visited.has(hash)) known.delete(hash);
  }
  for (const hash of removals?.keys() ?? []) known.delete(hash);
  // Variable names starting like a brace holder (Zb1w…) would take a holder's place in the
  // export: refused in every document a publish or push reads, as /save refuses them.
  for (const tooltip of known.values()) refuseReservedNames(tooltip);
  return known;
}
