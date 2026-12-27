import { refuseBaseEnhanced } from './baseEnhanced.js';
import { refuseHeldSetBonuses } from './setBonusHold.js';
import { refuseTaggedEntries } from './elementTags.js';
import { z } from 'zod';
import {
  associationHash,
  inactivePublishableHash,
  enhancedArrowMarkup,
  usesEnhancedOriginVariant,
  aliasGroupsPath,
  inactiveMovesPath,
  isMovedInactive,
  selectedInactiveMoves,
  exportWithInactiveMoves,
  applyInactiveLive,
  type InactiveMoves,
  isTextlessDescription,
  isLegacyAliasStub,
  mergeLivePerks,
  hashSchema,
  pushedSchema,
  tooltipSchema,
  resolveAlias,
  sandboxPointersPath,
  type AliasGroups,
  type Aliases,
  type LegacyCatalog,
  type Permissions,
  type Tooltip,
} from '@clarity/core';
import { catalog, type AliasScope } from './catalog.js';
import { blobContent, blobsPerQuery, RefRace, type GitHub } from './github.js';
import { body, HttpError, json } from './http.js';
import { permissions, requireAccess } from './permissions.js';
import { stampUploads } from './stamp.js';
import {
  consumerAliasScope,
  pushSandboxPicks,
  storedAliasGroups,
  storedSandboxPointers,
} from './sandboxPointers.js';
import { clearedStates, storedInactiveMoves } from './inactiveMoves.js';
import {
  hasTypedAssociations,
  publishedAssociationTarget,
} from '../../../packages/core/src/associationPublication.js';
import type { Identity } from './types.js';

/**
 * Not a product limit: a request this large is far past every tooltip there is. The Worker reads
 * the tooltips in batches (see GitHub.blobs), so the number of GitHub calls barely grows with the
 * selection; this only keeps one request inside the 48-subrequest budget (see below) and body.
 */
const maxHashes = 10_000;
const pushSchema = z
  .object({
    hashes: z
      .array(hashSchema)
      .min(1)
      .max(maxHashes)
      .refine((hashes) => new Set(hashes).size === hashes.length, 'Duplicate tooltip hash'),
    expected: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)).optional(),
  })
  .strict();
const liveSchema = z
  .object({
    perks: z.record(z.string(), z.unknown()),
    databaseSettings: z.record(z.string(), z.unknown()),
  })
  .passthrough();
const roles: Permissions['users'][string]['role'][] = ['maintainer', 'editor'];

/**
 * Subrequests (Workers FREE plan: 50 per request; GitHub.subrequestLimit keeps two spare):
 *   token 1 + catalog 3 (once without groups), or pinned group inputs 5 per new data head +
 *   write live, per attempt: head 1, permissions 1*, metadata 1*, tooltip batches ceil(n/500)*,
 *     generator sandbox conflicts 1* only when a pick points at a tooltip, globals 1*, marker 1*,
 *     live head 1, live file 2 (contents + blob, it is over 1 MB), PUT 1 = 9 + batches.
 *   record, per attempt: head 1, permissions 1, live head 1, marker 1, commit 4 = 8
 * (* skipped when the data head did not move since the previous attempt). The total for a
 * first-try push without imports is 20 + batches, i.e. 26 for all ~2500 tooltips.
 * Import graph reads also spend from the same fail-closed budget. A
 * retry that no longer fits stops before touching GitHub, so a push can never run the
 * platform out of subrequests halfway through (the dangerous point is after the live write).
 */
const writeLiveCost = (batches: number) => 10 + batches;
const recordCost = 8;

interface Loaded {
  globals: boolean;
  scope?: AliasScope;
  moves: InactiveMoves;
  facts: LegacyCatalog;
  head: string;
  /** Generator aliases plus the sandbox picks at `head`: what this push's stubs and digests use. */
  aliases: Aliases;
  /** Every key the picks file names; the live merge recomputes their entries (mergeLivePerks). */
  pickKeys: string[];
  /** Members a maintainer removed from a group; unpublished ones keep their live stub. */
  removed: AliasGroups['removed'];
  grouped: AliasGroups['groups'] | undefined;
  config: Permissions;
  canonicalHashes: number[];
  tooltips: Tooltip[];
  snapshots: Record<string, Tooltip>;
  exportedHashes: Record<string, string>;
  pushed: Record<string, string>;
}

async function loadAtHead(
  github: GitHub,
  head: string,
  config: Permissions,
  hashes: number[],
  generated: () => Promise<Awaited<ReturnType<typeof catalog>>>,
  expected: Record<string, string> | undefined,
): Promise<Loaded> {
  const metadata = await github.publishSnapshot(
    [
      sandboxPointersPath,
      inactiveMovesPath,
      aliasGroupsPath,
      'globals/sync.json',
      'globals/layout.json',
    ],
    ['globals/sync.json', 'globals/layout.json'],
    [{ path: 'globals', depth: 1 }],
  );
  if (metadata.head !== head) throw new RefRace('Data branch changed');
  const [pointers, movesFile, groups] = metadata.files;
  const scope = groups
    ? await consumerAliasScope(github, groups, pointers, hashes, true)
    : undefined;
  const legacy = scope ? undefined : await generated();
  const picks = scope
    ? { aliases: scope.aliases, keys: Object.keys(storedSandboxPointers(pointers)?.pointers ?? {}) }
    : await pushSandboxPicks(github, legacy!.aliases, pointers);
  let aliases = scope?.aliases ?? picks.aliases;
  const facts = scope?.facts ?? legacy!.facts;
  const moves = storedInactiveMoves(movesFile);
  const canonicalHashes = [...new Set(hashes.map((hash) => resolveAlias(hash, aliases)))];
  const files = await github.files(
    canonicalHashes.map((hash) => `tooltips/${hash}.json`),
    head,
  );
  const tooltips: Tooltip[] = [];
  const snapshots: Record<string, Tooltip> = {};
  const exportedHashes: Record<string, string> = {};
  for (const [index, hash] of canonicalHashes.entries()) {
    const file = files[index];
    if (!file && !isMovedInactive(hash, moves))
      throw new HttpError(404, `Tooltip ${hash} does not exist`);
    const tooltip = tooltipSchema.parse(file?.value ?? { hash, text: {}, associated: [] });
    if (tooltip.hash !== hash) throw new HttpError(502, 'Stored tooltip hash mismatch');
    if (!isMovedInactive(hash, moves) && isTextlessDescription(tooltip))
      throw new HttpError(422, `Tooltip ${hash} has no text to publish`);
    tooltips.push(tooltip);
    snapshots[`live/tooltips/${hash}.json`] = tooltip;
    exportedHashes[hash] = await inactivePublishableHash(tooltip, aliases, moves);
  }
  // A clear needs one fence over both branches, which only the publisher has.
  const [cleared] = (await clearedStates(github, head, tooltips, moves)).keys();
  if (cleared !== undefined) throw new HttpError(422, `Tooltip ${cleared} has no text to publish`);
  for (const hash of canonicalHashes)
    if (expected && expected[hash] !== exportedHashes[hash])
      throw new HttpError(409, `Tooltip ${hash} changed since review; refresh saved changes`);
  const active = tooltips.filter((tooltip) => !isMovedInactive(tooltip.hash, moves));
  for (const tooltip of active) {
    if (!facts[tooltip.hash] && !tooltip.custom) {
      throw new HttpError(422, `Missing generator facts for tooltip ${tooltip.hash}`);
    }
  }
  refuseHeldSetBonuses(active, facts);
  // Element-tagged text needs no hold here: exportLegacy lowers it to today's format, and the
  // export itself is checked below (refuseTaggedEntries) before anything is written.
  if (active.length)
    await refuseBaseEnhanced(
      github,
      head,
      active.map((t) => t.hash),
      aliases,
      active,
      scope,
      { moves },
    );
  aliases = scope?.aliases ?? aliases;
  // A malformed marker is reported by the marker step below; here it just means "all changed".
  const pushed =
    pushedSchema.safeParse((await github.requiredFile('live/pushed.json', head)).value).data ?? {};
  const pickKeys = picks.keys;
  return {
    globals: metadata.trees[0] !== null,
    scope,
    head,
    aliases,
    facts,
    moves,
    pickKeys,
    removed: storedAliasGroups(groups)?.removed,
    grouped: storedAliasGroups(groups)?.groups,
    config,
    canonicalHashes,
    tooltips,
    snapshots,
    exportedHashes,
    pushed,
  };
}

export async function pushLive(
  request: Request,
  github: GitHub,
  user: Identity,
): Promise<Response> {
  const { hashes, expected } = await body(request, pushSchema);
  let liveCommit: string | undefined;
  let loaded: Loaded | undefined;
  let generated: Awaited<ReturnType<typeof catalog>> | undefined;
  let canonicalHashes: number[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    if (
      github.remaining <
      writeLiveCost(Math.ceil((hashes.length + 2) / blobsPerQuery)) + recordCost
    ) {
      if (!attempt) {
        throw new HttpError(503, 'This push needs too many upstream requests; push fewer tooltips');
      }
      break;
    }
    const head = await github.head();
    // Permissions are re-checked every attempt. Files at one commit never change, so when the
    // data head has not moved the already-read copy is the current one.
    const config = loaded?.head === head ? loaded.config : await permissions(github, head);
    requireAccess(config, user, roles);
    if (loaded?.head !== head) {
      try {
        loaded = await loadAtHead(
          github,
          head,
          config,
          hashes,
          async () => (generated ??= await catalog(github.env, github)),
          expected,
        );
      } catch (error) {
        if (error instanceof RefRace) continue;
        throw error;
      }
    }
    canonicalHashes = loaded.canonicalHashes;
    if (loaded.globals) {
      // The legacy two-branch writer cannot atomically pin dependency reviews and
      // write live. Global repositories must use the publisher transaction.
      throw new HttpError(409, 'Global publication requires the dependency-safe publisher');
    }
    const { tooltips, exportedHashes, pushed } = loaded;
    const changed = new Set(
      canonicalHashes.filter((hash) => pushed[hash] !== exportedHashes[hash]),
    );
    // Dependency traversal has a variable cost. Re-check the reservation after its
    // actual reads, before any live I/O, so a successful PUT always leaves recordCost.
    if (github.remaining < 4 + recordCost) {
      if (!attempt)
        throw new HttpError(503, 'This push needs too many upstream requests; push fewer tooltips');
      break;
    }
    const liveHead = await github.head(github.env.LIVE_BRANCH);
    const file = await github.requiredFile('liveDescriptions.json', liveHead);
    const live = liveSchema.parse(file.value);
    const oldNames = Object.entries(live.perks)
      .filter(
        ([, entry]) =>
          !!entry &&
          typeof entry === 'object' &&
          'aliasKind' in entry &&
          entry.aliasKind === 'name',
      )
      .map(([hash]) => hash);
    // Every recomputed live key needs its effective alias, even outside the selected roots, and
    // a removed member's retained stub needs that of the entry it shows.
    const { removed } = loaded;
    const shown = oldNames
      .filter((hash) => removed?.[hash])
      .map((hash) => Number((live.perks[hash] as { aliasOf?: unknown }).aliasOf));
    loaded.aliases =
      loaded.scope?.extend([...[...loaded.pickKeys, ...oldNames].map(Number), ...shown]) ??
      loaded.aliases;
    const now = Date.now();
    let entries: ReturnType<typeof exportWithInactiveMoves>;
    try {
      entries = exportWithInactiveMoves(
        tooltips,
        now,
        loaded.facts,
        loaded.aliases,
        selectedInactiveMoves(loaded.moves, canonicalHashes, loaded.aliases),
        { lowerElementTags: true },
      );
    } catch (error) {
      if (Object.keys(loaded.moves).length) throw new HttpError(422, String(error));
      throw error;
    }
    refuseTaggedEntries(entries);
    stampUploads(entries, changed, live.perks, now, user.login);
    let perks: Record<string, unknown>;
    try {
      // Reuse the existing bounded alias cleanup for obsolete name stubs after ungroup or
      // recanonicalization. Canonical live records remain protected by mergeLivePerks.
      // Stubs that resolve through a removed member follow its retained stub too.
      const aliasKeys = [
        ...loaded.pickKeys,
        ...oldNames,
        ...Object.keys(live.perks).filter(
          (hash) => loaded!.aliases[hash] && removed?.[resolveAlias(Number(hash), loaded!.aliases)],
        ),
      ];
      perks = applyInactiveLive(
        mergeLivePerks(
          live.perks,
          entries,
          aliasKeys.length
            ? { keys: aliasKeys, aliases: loaded.aliases, catalog: loaded.facts }
            : undefined,
          undefined,
          removed,
          loaded.grouped,
        ),
        loaded.moves,
        canonicalHashes,
        loaded.aliases,
        live.perks,
      );
    } catch (error) {
      throw new HttpError(422, String(error));
    }
    // The compatibility writer commits the live file before recording the source snapshot.
    // A dormant approval needs the signed publisher's atomic record, even if bytes are unchanged.
    for (const hash of canonicalHashes) {
      const entry = entries[hash];
      if (!entry || isLegacyAliasStub(entry)) continue;
      const old = live.perks[hash] as typeof entry | undefined;
      for (const reference of entry.associated ?? []) {
        const target = associationHash(reference);
        if (
          !old?.associated?.some((entry) => associationHash(entry) === target) &&
          publishedAssociationTarget(perks, target) === undefined
        )
          throw new HttpError(
            422,
            `Tooltip ${hash} references tooltip ${target} without published text. Use the signed publisher.`,
          );
      }
    }
    const text = blobContent({ ...live, perks });
    const enhancedSymbol = text.includes(enhancedArrowMarkup);
    const enhancedOriginVariant = usesEnhancedOriginVariant(perks);
    const typedAssociations = hasTypedAssociations(perks);
    const engineBound = enhancedSymbol || enhancedOriginVariant || typedAssociations;
    if (engineBound && github.remaining < 4 + recordCost)
      throw new HttpError(503, 'This push needs too many upstream requests; push fewer tooltips');
    try {
      liveCommit = engineBound
        ? await github.putEngineBoundLive(liveHead, text, user, {
            enhancedSymbol,
            enhancedOriginVariant,
            typedAssociations,
          })
        : await github.putLive(file.sha, text, user);
      break;
    } catch (error) {
      if (!(error instanceof RefRace)) throw error;
    }
  }
  if (!liveCommit || !loaded) throw new HttpError(409, 'Live branch kept moving; retry push-live');
  const { exportedHashes, snapshots } = loaded;

  // The two branches cannot be committed atomically. Never mark a newer save as pushed.
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (github.remaining < recordCost) break;
      const head = await github.head();
      requireAccess(await permissions(github, head), user, roles);
      if ((await github.head(github.env.LIVE_BRANCH)) !== liveCommit) {
        throw new HttpError(409, 'Live changed before recording push; retry push-live');
      }
      const pushed = pushedSchema.parse(
        (await github.requiredFile('live/pushed.json', head)).value,
      );
      try {
        const commit = await github.commit(
          head,
          {
            'live/pushed.json': { ...pushed, ...exportedHashes },
            ...snapshots,
          },
          `Record push to ${github.env.LIVE_BRANCH} at ${liveCommit}`,
          user,
        );
        return json({ commit, liveCommit, pushed: exportedHashes, branch: github.env.LIVE_BRANCH });
      } catch (error) {
        if (!(error instanceof RefRace)) throw error;
      }
    }
    throw new HttpError(409, 'Data branch kept moving; retry push-live to record its status');
  } catch (error) {
    if (error instanceof HttpError) {
      throw new HttpError(error.status, error.message, { liveCommit, pushedRecorded: false });
    }
    console.error(
      'Push marker failed after live write',
      error instanceof Error || error instanceof z.ZodError
        ? error.constructor.name
        : 'UnknownError',
      ...(error instanceof z.ZodError
        ? [{ issueCount: error.issues.length, issueCodes: error.issues.map((issue) => issue.code) }]
        : []),
    );
    throw new HttpError(502, 'Live was written, but recording the push failed; retry push-live', {
      liveCommit,
      pushedRecorded: false,
    });
  }
}
