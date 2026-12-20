import { z } from 'zod';
import { hashSchema } from './legacy.js';
import { aliasesSchema, resolveAlias, type Aliases } from './aliases.js';
import { timestampSchema, tooltipSchema, type Tooltip } from './schemas.js';
import { stableStringify } from './contentHash.js';
import { historicalCategoryKey } from './categoryKeys.js';
import {
  mergeSandboxPointers,
  sandboxConflictsSchema,
  sandboxPointersSchema,
  type SandboxConflicts,
  type SandboxPointers,
} from './sandboxPointers.js';

export * from './aliasGroupOperations.js';

export const aliasGroupsPath = 'config/alias-groups.json';

const hashKey = z
  .string()
  .regex(/^(0|[1-9]\d*)$/)
  .refine((v) => Number(v) <= 0xffffffff);
const actor = z.object({ id: z.string().min(1), login: z.string().min(1) }).strict();
/** Immutable archive manifest. Null records an absent tooltip; a blob preserves exact bytes.
 * Keep all references through split, recanonicalization, and ungroup. Never overwrite a manifest.
 * Each files key identifies tooltips/<hash>.json; blobs must also be retained in the archive tree.
 */
export const aliasGroupArchiveSchema = z
  .object({
    path: z
      .string()
      .regex(/^migration-archives\/alias-groups\/[0-9a-f]{40}\/(0|[1-9]\d*)\.json$/)
      .refine((path) => Number(path.split('/').at(-1)?.replace('.json', '')) <= 0xffffffff),
    files: z
      .record(
        hashKey,
        z
          .string()
          .regex(/^[0-9a-f]{40}$/)
          .nullable(),
      )
      .refine((files) => Object.keys(files).length > 0),
  })
  .strict();
export type AliasGroupArchive = z.infer<typeof aliasGroupArchiveSchema>;
export const aliasGroupsSchema = z
  .object({
    version: z.literal(1),
    groups: z.record(
      hashKey,
      z
        .object({
          members: z
            .array(hashSchema)
            .min(2)
            .refine((v) => new Set(v).size === v.length),
          kind: z.enum(['S', 'X']),
          basis: z
            .object({
              name: z.string(),
              categoryId: z.string(),
              exoticFrameOwner: hashSchema.optional(),
            })
            .strict(),
          by: actor,
          at: timestampSchema,
          note: z.string().optional(),
        })
        .strict(),
    ),
    rejected: z.record(
      z.string().regex(/^[0-9a-f]{64}$/),
      z
        .object({
          by: actor,
          at: timestampSchema,
          reason: z.string().optional(),
        })
        .strict(),
    ),
    archives: z.array(aliasGroupArchiveSchema).optional(),
    /** Members a maintainer took out of a group. Adoption tools never regroup them silently;
     * a manual accept that includes one clears its entry. */
    removed: z
      .record(hashKey, z.object({ canonical: hashSchema, by: actor, at: timestampSchema }).strict())
      .optional(),
    /** Grouped perks a maintainer joined by hand (op `join`): only these may be taken out again
     * while another item shares their sandbox perk (owner 2026-12-20). */
    joined: z.record(hashKey, z.object({ by: actor, at: timestampSchema }).strict()).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const seen = new Set<number>();
    const paths = value.archives?.map((archive) => archive.path) ?? [];
    if (new Set(paths).size !== paths.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate alias archive path' });
    for (const [key, group] of Object.entries(value.groups)) {
      if (!group.members.includes(Number(key)))
        ctx.addIssue({ code: 'custom', message: 'Canonical must be a member' });
      for (const member of group.members) {
        if (seen.has(member)) ctx.addIssue({ code: 'custom', message: 'Overlapping alias groups' });
        seen.add(member);
      }
    }
  });
export type AliasGroups = z.infer<typeof aliasGroupsSchema>;

/** Forget that these perks were joined by hand: they left their group, or lead it now. */
export function forgetJoined(config: AliasGroups, hashes: readonly number[]): void {
  if (!config.joined) return;
  const joined = Object.fromEntries(
    Object.entries(config.joined).filter(([key]) => !hashes.includes(Number(key))),
  );
  if (Object.keys(joined).length) config.joined = joined;
  else delete config.joined;
}

export const emptyAliasGroups = (): AliasGroups => ({ version: 1, groups: {}, rejected: {} });

export const aliasGroupIssueSchema = z
  .object({ canonical: hashSchema, member: hashSchema.optional(), reason: z.string().min(1) })
  .strict();
export type AliasGroupIssue = z.infer<typeof aliasGroupIssueSchema>;

/** GET and successful POST share a snapshot. GET has no affected canonicals.
 * POST lists both old and new editor identities, including changes to incoming sandbox stubs.
 * Archive blob references are metadata, never consumer export input.
 */
export const aliasGroupsResponseSchema = z
  .object({
    head: z.string().regex(/^[0-9a-f]{40}$/),
    config: aliasGroupsSchema,
    issues: z.array(aliasGroupIssueSchema),
    affectedCanonicals: z.array(hashSchema).refine((v) => new Set(v).size === v.length),
    /** A removed member's stored document, when it has one. */
    tooltip: tooltipSchema.optional(),
  })
  .strict();
export type AliasGroupsResponse = z.infer<typeof aliasGroupsResponseSchema>;

/** Supply complete generator facts from one pinned revision, keyed by the item's own hash.
 * Explicit enhanced/exotic flags take precedence over legacy category fallbacks. Never derive
 * missing plug categories, exotic owners, or enhanced base pointers from display names.
 */
export interface AliasItem {
  hash: number;
  name: string;
  categoryId: string;
  inGameDescription: string;
  isEnhanced?: boolean;
  exotic?: boolean;
  plugCategoryHash?: number;
  baseHash?: number;
  dimBaseHash?: number;
  itemHash?: number;
  owners?: number[];
  sandboxPerkHashes?: number[];
}
export type AliasItems = Readonly<Record<string, AliasItem>>;

/** Sandbox perks of `member` that another inventory item also uses: the generator lists them as
 * shared (conflicts) or aliased them to another owner. Such a member cannot leave its group,
 * because its sandbox perk would no longer follow it alone (owner 2026-11-23).
 */
export function sharedSandboxPerks(
  member: number,
  items: AliasItems,
  generated: Aliases,
  conflicts: SandboxConflicts,
): number[] {
  return (items[member]?.sandboxPerkHashes ?? []).filter(
    (perk) =>
      Object.hasOwn(conflicts, String(perk)) ||
      (Object.hasOwn(generated, String(perk)) && generated[perk]!.to !== member),
  );
}

/** Rejections expire when membership or authoritative grouping facts change. This digest is
 * recomputed by the server from pinned generator facts, never from a submitted proposal.
 */
export async function aliasGroupFactsDigest(members: number[], items: AliasItems): Promise<string> {
  const selected = z
    .array(hashSchema)
    .min(2)
    .refine((values) => new Set(values).size === values.length)
    .parse(members);
  const facts = [...selected]
    .sort((a, b) => a - b)
    .map((hash) => {
      const item = items[hash];
      if (!item || item.hash !== hash) throw new Error(`Missing alias facts for ${hash}`);
      return {
        hash,
        name: item.name,
        categoryId: historicalCategoryKey(item.categoryId),
        inGameDescription: item.inGameDescription,
        isEnhanced: item.isEnhanced,
        exotic: item.exotic,
        plugCategoryHash: item.plugCategoryHash,
        baseHash: item.baseHash,
        dimBaseHash: item.dimBaseHash,
        itemHash: item.itemHash,
        owners: item.owners ? [...item.owners].sort((a, b) => a - b) : undefined,
      };
    });
  const bytes = new TextEncoder().encode(stableStringify(facts));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
/** Generator-resolved enhanced mod; an absent/ambiguous base is never inferred by name. */
export function isPairedEnhancedMod(item: Pick<AliasItem, 'categoryId' | 'baseHash'>): boolean {
  return category(item) === 'weapon-mod-enhanced' && item.baseHash !== undefined;
}
// Existing pairing rules and rejection digests use the historical aliases as stable identities.
const category = (item: Pick<AliasItem, 'categoryId'>) => historicalCategoryKey(item.categoryId);
const enhanced = (item: AliasItem) =>
  !exotic(item) && (item.isEnhanced ?? category(item).includes('-enhanced'));
const exotic = (item: AliasItem) => item.exotic ?? category(item).endsWith('-exotic');
const name = (item: AliasItem) => item.name.trim().toLowerCase();
const inScope = (item: AliasItem) =>
  /^(weapon-(perk|trait|mod)|armor-mod|subclass)(-|$)/.test(category(item));
const subclass = (item: AliasItem) => /^subclass(-|$)/.test(category(item));
const owns = (item: AliasItem, owner: number) =>
  item.itemHash === owner || Boolean(item.owners?.includes(owner));
const numbered = (item: AliasItem) => / (II|III|IV)$/.test(item.name);

/** Both items have the same, complete list of sandbox perks: the game gives them one behaviour.
 * Whole lists only, because some generic sandbox perks sit on many unrelated items.
 */
export function sameSandboxPerks(
  a: Pick<AliasItem, 'sandboxPerkHashes'> | undefined,
  b: Pick<AliasItem, 'sandboxPerkHashes'> | undefined,
): boolean {
  const [left, right] = [new Set(a?.sandboxPerkHashes), new Set(b?.sandboxPerkHashes)];
  return left.size > 0 && left.size === right.size && [...left].every((hash) => right.has(hash));
}

/** Whether a member's name and, for subclass perks, its description match its main entry's. */
export function sameGroupText(item: AliasItem, base: AliasItem): boolean {
  if (category(base) === 'weapon-frame-exotic')
    return (
      numbered(item) &&
      item.name
        .replace(/ (II|III|IV)$/, '')
        .trim()
        .toLowerCase() === name(base)
    );
  return (
    name(item) === name(base) &&
    (!subclass(base) || item.inGameDescription === base.inGameDescription)
  );
}

/** The same enhanced/base proof used to validate accepted groups, exposed for consumer routing.
 * An absent or ambiguous base is never guessed unless all candidates resolve to one base group.
 */
export function aliasPairedBase(
  item: AliasItem | undefined,
  items: AliasItems,
  aliases: Aliases,
): number | undefined {
  if (!item || !enhanced(item)) return item?.baseHash;
  if (item.baseHash !== undefined)
    return items[item.baseHash] && items[resolveAlias(item.baseHash, aliases)]
      ? item.baseHash
      : undefined;
  const candidates = Object.values(items).filter(
    (base) =>
      !enhanced(base) &&
      !exotic(base) &&
      inScope(base) &&
      name(base) === name(item) &&
      item.plugCategoryHash !== undefined &&
      base.plugCategoryHash === item.plugCategoryHash &&
      category(base) === category(item).replace(/-enhanced$/, ''),
  );
  const targets = new Set(candidates.map((base) => resolveAlias(base.hash, aliases)));
  const target = [...targets][0];
  return candidates.length > 1 && targets.size === 1 && target !== undefined && items[target]
    ? target
    : undefined;
}

/**
 * A member missing from the item list only leaves its own group, so refuse a list that lost the
 * facts of many members at once instead of dissolving the groups (the share removedFromManifest
 * pauses at). A real rename or category change is usable, however many a game update brings.
 */
export function requireGroupedItems(groups: Pick<AliasGroups, 'groups'>, items: object): void {
  const members = Object.values(groups.groups).flatMap((group) => group.members);
  const facts = items as Readonly<Record<string, Partial<AliasItem> | undefined>>;
  const lost = members.filter(
    (hash) => !facts[hash]?.name?.trim() || facts[hash].plugCategoryHash === undefined,
  ).length;
  if (lost > members.length * 0.05)
    throw new Error(
      `The item list lacks ${lost} of ${members.length} grouped perks, or their name or plug category; refusing to use it`,
    );
}

/** What a group of these perks is accepted on, or undefined when its main entry has no facts. */
export function aliasGroupBasis(
  canonical: number,
  members: readonly number[],
  items: AliasItems,
): AliasGroups['groups'][string]['basis'] | undefined {
  const base = items[canonical];
  if (!base) return undefined;
  const owner =
    category(base) === 'weapon-frame-exotic'
      ? [base.itemHash, ...(base.owners ?? [])].find(
          (candidate) =>
            candidate !== undefined &&
            members.every((hash) => items[hash] && owns(items[hash], candidate)),
        )
      : undefined;
  return {
    name: base.name,
    categoryId: base.categoryId,
    ...(owner === undefined ? {} : { exoticFrameOwner: owner }),
  };
}

/**
 * The aliases the same fit rules give when every group is judged on its main entry's facts of
 * today, with the perks a maintainer took out back in it, also when that group has another main
 * entry by now. A perk it leaves out does not belong with its former main entry any more: a
 * changed text of that entry would be wrong for it.
 */
export function fittingAliases(
  generated: Aliases,
  config: AliasGroups,
  items: AliasItems,
): Aliases {
  const groups = Object.fromEntries(
    Object.entries(config.groups).map(([key, group]) => {
      const { name, categoryId } = items[key] ?? group.basis;
      return [key, { ...group, basis: { ...group.basis, name, categoryId } }];
    }),
  );
  const home = new Map(
    Object.entries(config.groups).flatMap(([key, { members }]) =>
      members.map((hash) => [hash, Number(key)] as const),
    ),
  );
  for (const [key, { canonical, by, at }] of Object.entries(config.removed ?? {})) {
    const hash = Number(key);
    if (home.has(hash)) continue;
    const main = home.get(canonical) ?? canonical;
    const group = groups[main];
    const members = [...(group?.members ?? [main]), hash];
    const basis = group?.basis ?? aliasGroupBasis(main, members, items);
    if (!basis) continue;
    groups[main] = { ...(group ?? { kind: 'S', by, at }), basis, members };
    home.set(main, main).set(hash, main);
  }
  return effectiveAliases(generated, { version: 1, rejected: {}, groups }, items).aliases;
}

/** Revalidate persisted decisions against current facts. Generated aliases always win.
 * A member whose name or description no longer matches still fits while the game gives it exactly
 * the main entry's sandbox perks: the same behaviour keeps the same tooltip (owner 2026-12-20).
 * A change of category, kind, or exotic state always takes it out. An issue without a member says
 * that the main entry changed; the members that left are the ones without an alias to it.
 */
export function effectiveAliases(
  generated: Aliases,
  input: AliasGroups,
  items: AliasItems,
): {
  aliases: Aliases;
  issues: AliasGroupIssue[];
} {
  const groups = aliasGroupsSchema.parse(input);
  const aliases: Aliases = { ...aliasesSchema.parse(generated) };
  const issues: AliasGroupIssue[] = [];
  for (const [key, item] of Object.entries(items)) {
    if (String(item.hash) !== key) throw new Error(`Alias fact key does not match hash: ${key}`);
  }
  for (const [key, group] of Object.entries(groups.groups)) {
    const canonical = Number(key),
      base = items[key];
    const frameOwner = group.basis.exoticFrameOwner;
    if (group.kind === 'X') {
      issues.push({ canonical, reason: 'Cross-category alias groups are disabled' });
      continue;
    }
    const exoticFrame = Boolean(
      base &&
      group.kind === 'S' &&
      category(base) === 'weapon-frame-exotic' &&
      frameOwner !== undefined &&
      owns(base, frameOwner) &&
      !numbered(base),
    );
    if (!base || (!inScope(base) && !exoticFrame) || generated[key]) {
      issues.push({ canonical, reason: 'Canonical missing, excluded, or generated alias' });
      continue;
    }
    const changed = 'Canonical no longer satisfies alias group basis';
    if (category(base) !== historicalCategoryKey(group.basis.categoryId)) {
      issues.push({ canonical, reason: changed });
      continue;
    }
    const renamed = name(base) !== group.basis.name.trim().toLowerCase();
    const same = (hash: number) => sameSandboxPerks(items[hash], base);
    if (renamed && !group.members.every((hash) => generated[hash] || same(hash)))
      issues.push({ canonical, reason: changed });
    const eligibleMembers: number[] = [];
    for (const hash of group.members) {
      if (hash === canonical) continue;
      if (generated[hash]) {
        issues.push({ canonical, member: hash, reason: 'Generated alias takes precedence' });
        continue;
      }
      // A renamed main entry keeps only the members that still behave like it.
      if (renamed && !same(hash)) continue;
      const item = items[hash];
      if (
        !item ||
        (!inScope(item) && !exoticFrame) ||
        (exoticFrame &&
          (category(item) !== 'weapon-frame-exotic' ||
            frameOwner === undefined ||
            !owns(item, frameOwner))) ||
        exotic(item) !== exotic(base) ||
        enhanced(item) !== enhanced(base) ||
        (group.kind === 'S' &&
          (category(item) !== category(base) ||
            (!subclass(base) &&
              (item.plugCategoryHash === undefined ||
                base.plugCategoryHash === undefined ||
                item.plugCategoryHash !== base.plugCategoryHash)))) ||
        (!sameGroupText(item, base) && !same(hash))
      ) {
        issues.push({
          canonical,
          member: hash,
          reason: 'Member no longer satisfies alias group facts',
        });
        continue;
      }
      eligibleMembers.push(hash);
    }
    // Excluded members cannot invalidate surviving edges. Shared exotic traits still need
    // one proven owner common to the canonical and every otherwise eligible member.
    const sharedExoticOwner = [base.itemHash, ...(base.owners ?? [])].some(
      (owner) => owner !== undefined && eligibleMembers.every((hash) => owns(items[hash]!, owner)),
    );
    for (const hash of eligibleMembers) {
      if (exotic(base) && !exoticFrame && !sharedExoticOwner) {
        issues.push({
          canonical,
          member: hash,
          reason: 'Member no longer satisfies alias group facts',
        });
      } else {
        aliases[hash] = { to: canonical, kind: 'name' };
      }
    }
  }
  for (const key of Object.keys(aliases)) resolveAlias(Number(key), aliases);
  // Base-group drift can invalidate enhanced members even when their own facts still match.
  // Compare only active members, and repeat because removing an alias can expose another mismatch.
  let changed: boolean;
  do {
    changed = false;
    for (const [key, group] of Object.entries(groups.groups)) {
      const canonical = Number(key),
        item = items[key];
      if (!item || !enhanced(item) || generated[key]) continue;
      const canonicalBase = aliasPairedBase(item, items, aliases);
      for (const member of group.members) {
        if (aliases[member]?.kind !== 'name' || aliases[member]?.to !== canonical) continue;
        const memberBase = aliasPairedBase(items[member], items, aliases);
        if (
          canonicalBase === undefined ||
          memberBase === undefined ||
          resolveAlias(memberBase, aliases) !== resolveAlias(canonicalBase, aliases)
        ) {
          delete aliases[member];
          issues.push({
            canonical,
            member,
            reason: 'Enhanced member no longer shares the canonical base group',
          });
          changed = true;
        }
      }
    }
  } while (changed);
  return { aliases, issues };
}

/** The only composition order: generated aliases, accepted name groups, then sandbox picks.
 * Validate picks against GENERATED aliases first, preserving existing inactive/undone behavior.
 * A previously valid pick follows its target through an accepted name group to canonical text.
 * A group may not turn a sandbox identity into a name alias: fail closed instead of dropping a
 * reviewed pick. All configs and facts must be read at the consumer's immutable source commit.
 */
export function composeAliases(
  generated: Aliases,
  groups: AliasGroups | null | undefined,
  items: AliasItems,
  conflicts: SandboxConflicts = {},
  pointers?: SandboxPointers | null,
): { aliases: Aliases; issues: AliasGroupIssue[] } {
  aliasesSchema.parse(generated);
  sandboxConflictsSchema.parse(conflicts);
  if (pointers != null) sandboxPointersSchema.parse(pointers);
  for (const key of Object.keys(generated)) resolveAlias(Number(key), generated);
  const picked = mergeSandboxPointers(generated, conflicts, pointers);
  if (groups == null) return { aliases: picked, issues: [] };
  const result = effectiveAliases(generated, groups, items);
  const aliases: Aliases = { ...result.aliases };
  for (const [hash, alias] of Object.entries(result.aliases)) {
    if (Object.hasOwn(generated, hash)) continue;
    if (
      alias.kind === 'name' &&
      (Object.hasOwn(conflicts, hash) || Object.hasOwn(conflicts, String(alias.to)))
    )
      throw new Error(`Alias group member ${hash} is a shared sandbox identity`);
  }
  for (const [hash, alias] of Object.entries(picked)) {
    if (Object.hasOwn(generated, hash)) continue;
    aliases[hash] = { ...alias, to: resolveAlias(alias.to, result.aliases) };
  }
  for (const key of Object.keys(aliases)) resolveAlias(Number(key), aliases);
  return { aliases, issues: result.issues };
}

/** Identities whose tooltip or incoming stubs can change, including old and new canonicals.
 * Consumers reload/review these identities even when grouping leaves no outgoing edge behind.
 */
export function affectedAliasCanonicals(
  before: Aliases,
  after: Aliases,
  items: AliasItems,
): number[] {
  const affected = new Set<number>();
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const old = before[key],
      next = after[key];
    if (
      old?.to === next?.to &&
      old?.kind === next?.kind &&
      resolveAlias(Number(key), before) === resolveAlias(Number(key), after)
    )
      continue;
    affected.add(aliasCanonicalHash(Number(key), items, before));
    affected.add(aliasCanonicalHash(Number(key), items, after));
  }
  return [...affected].sort((a, b) => a - b);
}

/** Alias -> enhanced canonical -> base -> base canonical, preserving frame editor ownership. */
export function aliasCanonicalHash(hash: number, items: AliasItems, aliases: Aliases): number {
  const seen = new Set<number>();
  while (!seen.has(hash)) {
    seen.add(hash);
    const resolved = resolveAlias(hash, aliases);
    if (resolved !== hash) {
      hash = resolved;
      continue;
    }
    if (
      Object.values(aliases).some((a) => a.kind === 'frame' && resolveAlias(a.to, aliases) === hash)
    )
      return hash;
    const item = items[hash];
    const base = item?.baseHash;
    if (base === undefined || (item && exotic(item))) return hash;
    hash = base;
  }
  throw new Error(`Cyclic tooltip pairing at ${hash}`);
}
export function aliasVariantHashes(hash: number, items: AliasItems, aliases: Aliases): number[] {
  const base = aliasCanonicalHash(hash, items, aliases);
  return [
    base,
    ...Object.values(items)
      .filter(
        (i) =>
          i.hash !== base &&
          resolveAlias(i.hash, aliases) === i.hash &&
          aliasCanonicalHash(i.hash, items, aliases) === base,
      )
      .map((i) => i.hash)
      .sort((a, b) => a - b),
  ];
}

export const aliasProposalSchema = z
  .object({
    kind: z.enum(['S', 'X']),
    canonical: hashSchema,
    members: z
      .array(hashSchema)
      .min(2)
      .refine((v) => new Set(v).size === v.length),
    basis: z
      .object({
        name: z.string(),
        categoryId: z.string(),
        isEnhanced: z.boolean(),
        exotic: z.boolean(),
        plugCategoryHash: hashSchema.optional(),
        exoticFrameOwner: hashSchema.optional(),
      })
      .strict(),
    descriptionDiff: z.enum(['identical', 'wording', 'numbers']),
    statsDiff: z.boolean(),
    enhancedLink: hashSchema.optional(),
    weapons: z.record(hashKey, z.array(z.object({ hash: hashSchema, name: z.string() }).strict())),
  })
  .strict();
export const aliasProposalsSchema = z
  .object({
    version: z.literal(1),
    proposals: z.array(aliasProposalSchema),
    possibleEnhanced: z
      .array(
        z
          .object({
            baseHash: hashSchema,
            variantHash: hashSchema,
            reason: z.literal('possible enhanced — maintainer call'),
          })
          .strict(),
      )
      .default([]),
  })
  .strict();
export type AliasProposal = z.infer<typeof aliasProposalSchema>;
/** Unlabelled DIM pairs stay outside the alias queue until a maintainer determines their meaning. */
export function readPossibleEnhanced(input: unknown) {
  return aliasProposalsSchema.parse(input).possibleEnhanced;
}
/** Reader enrichment uses editor data only; the generator never selects text. */
export function readAliasProposals(input: unknown, tooltips: Readonly<Record<string, Tooltip>>) {
  return aliasProposalsSchema.parse(input).proposals.map((proposal) => {
    const inGroupImport = new RegExp(`^import main from (${proposal.members.join('|')})\\s*$`);
    const texts = proposal.members.map((h) =>
      Object.fromEntries(
        Object.entries(tooltips[h]?.text ?? {}).filter(
          ([, value]) => !inGroupImport.test(value.text.trim()),
        ),
      ),
    );
    const conflicts =
      new Set(texts.flatMap((t) => Object.keys(t))).size > 0 &&
      [...new Set(texts.flatMap((t) => Object.keys(t)))].some(
        (lang) =>
          new Set(texts.map((t) => t[lang as keyof typeof t]?.text.trim()).filter(Boolean)).size >
          1,
      );
    const own = proposal.members.filter((h) =>
      Object.values(tooltips[h]?.text ?? {}).some(
        (t) => t?.text.trim() && !inGroupImport.test(t.text.trim()),
      ),
    );
    const canonical =
      proposal.basis.exoticFrameOwner === undefined && own.length === 1
        ? own[0]!
        : proposal.canonical;
    const enhancedMarkup = Object.values(tooltips[canonical]?.text ?? {}).some((t) =>
      /enhanced\s*\(|#e\b|<enhanced\/>/.test(t?.text ?? ''),
    );
    return {
      ...proposal,
      canonical,
      textState: conflicts ? 'conflict' : own.length ? 'one text' : 'all empty',
      action: proposal.kind === 'X' && enhancedMarkup ? 'derive' : 'alias',
      bulkEligible: proposal.kind === 'S' && proposal.descriptionDiff === 'identical' && !conflicts,
    };
  });
}

/** Real enhanced pairs with different manifest wording and no enhanced English section. */
export function enhancedWordingNeeded(
  items: AliasItems,
  aliases: Aliases,
  tooltips: Readonly<Record<string, Tooltip>>,
) {
  const result = new Map<number, { baseHash: number; enhancedHashes: number[] }>();
  for (const item of Object.values(items)) {
    // Enhanced parts and paired mods are edited with their base.
    if (
      !enhanced(item) ||
      item.baseHash === undefined ||
      category(item) === 'weapon-perk-enhanced' ||
      isPairedEnhancedMod(item)
    )
      continue;
    const base = items[item.baseHash];
    if (!base || item.inGameDescription === base.inGameDescription) continue;
    const baseHash = aliasCanonicalHash(item.hash, items, aliases);
    if (/enhanced\s*\(|#e\b|<enhanced\/>/.test(tooltips[baseHash]?.text.en?.text ?? '')) continue;
    const row = result.get(baseHash) ?? { baseHash, enhancedHashes: [] };
    const target = resolveAlias(item.hash, aliases);
    if (!row.enhancedHashes.includes(target)) row.enhancedHashes.push(target);
    result.set(baseHash, row);
  }
  return [...result.values()]
    .sort((a, b) => a.baseHash - b.baseHash)
    .map((row) => ({ ...row, enhancedHashes: row.enhancedHashes.sort((a, b) => a - b) }));
}
