import {
  buildLegacy,
  deployedLegacyPresets,
  legacyPresets,
  type LegacyInput,
  type LegacyPreset,
} from '../../packages/export/src/legacy.js';
import { createHash, createPublicKey, verify } from 'node:crypto';
import {
  associationHash,
  activeAliases,
  stableStringify,
  pinSupportsShowcase,
  projectShowcase,
  showcaseMaintainerMessage,
  showcaseTooltipHash,
  baseEnhancedPublishMessage,
  isHeldSetBonus,
  isProductionPublishTarget,
  setBonusHoldMessage,
  publishPayloadSchema,
  publishImpactSchema,
  publishImpactPages,
  publishImpactPagePath,
  publishImpactPageSize,
  publishContentDigest,
  publishImpactProgressPath,
  publishSelectionPartPath,
  publishSelectionPartSize,
  publishSelectionRowsSchema,
  stagedPublishPayloadSchema,
  type StagedPublishPayload,
  publishImpactPageDigestsSchema,
  publishImpactRowsDigest,
  isPublishImpactPage,
  exportEnginePath,
  exportEnginePinPath,
  exportEngineCapabilitiesPath,
  engineSupportsNativeBaseEnhanced,
  engineSupportsProductionPublishHolds,
  isNativeBaseEnhancedTestTarget,
  engineSupportsEnhancedOriginVariant,
  missingEnhancedOriginEngineCapability,
  usesEnhancedOriginVariant,
  publishHoldsRelease,
  usesElementTags,
  type PublishImpact,
  type PublishImpactDisposition,
  parsePublishRequestPayload,
  parseScopedPublishRequestPayload,
  isTranslationPublishPayload,
  scopedPublishRequestIntentDigest,
  translationPublishPayloadSchema,
  publishMonth,
  publishOpIdSchema,
  exportLegacy,
  enhancedArrowMarkup,
  exportWithInactiveMoves,
  globalsInPlaceCapability,
  globalsInPlacePath,
  globalsReleasePaths,
  applyInactiveLive,
  inactiveMovesPath,
  inactiveMovesSchema,
  inactivePublishableHash,
  legacyPublishableHash,
  markupFingerprintText,
  publishableHashInput,
  hasUnpublishedInactiveMove,
  unreviewedInactiveMessage,
  isMovedInactive,
  clearedReviewInput,
  clearedState,
  inactiveRemovalInput,
  archivedReviewInput,
  removedFromManifest,
  withDerivedMoves,
  withoutEnglish,
  selectedInactiveMoves,
  withEnhancedOriginFacts,
  type InactiveMoves,
  mergeLivePerks,
  waitingRows,
  isTextlessDescription,
  tooltipSchema,
  permissionsSchema,
  pushedSchema,
  resolveAlias,
  aliasGroupsPath,
  aliasGroupsSchema,
  composeAliases,
  fittingAliases,
  requireGroupedItems,
  type AliasGroups,
  type AliasItems,
  sandboxPointersPath,
  compendiumCopiesFile,
  dataVersion,
  sandboxPointersSchema,
  currentSaveStagePaths,
  type PublishPayload,
  type HeldRow,
  publishAccountPath,
  admitToPublishAccount,
  recordInPublishAccount,
  type PublishRequestPayload,
  type ScopedPublishRequestPayload,
  type TranslationPublishPayload,
  type Aliases,
  type EnhancedPublishPair,
  type SandboxConflicts,
  type LegacyCatalog,
  type Tooltip,
  withReplacedEnglish,
  type RemovedLine,
} from '../../packages/core/src/index.js';
import {
  activate,
  activationConflictSchema,
  boundTranslationSources,
  approvedDigest,
  batchPublishPayloadSchema,
  batchSchema,
  compose,
  fieldValue,
  savedChangesApprovalDigest,
  schedulePaths,
  scheduleIntentPaths,
  canClaimPreparedBatch,
  withField,
  type BatchMember,
  type BatchPublishPayload,
} from '@clarity/core/schedule';
import { stampUploads } from '../../apps/worker/src/stamp.js';
import { splitCompendiumCopies } from './compendiumCopies.js';
import { usageCensus } from './usageCensus.js';
import { reportItemFiles } from '../../apps/web/src/features/reports/reportItems.js';
import {
  globalUsagesFile,
  globalUsageStampInputs,
} from '../../apps/web/src/features/globals/usageStamp.js';
import {
  pinProjectsDormantAssociations,
  publishedAssociationTarget,
  hasTypedAssociations,
} from '../../packages/core/src/associationPublication.js';
import { snippetsPath } from '../../packages/core/src/customSnippets.js';
import { langSchema } from '../../packages/core/src/languages.js';
import { marksPath } from '../../packages/core/src/marks.js';
import {
  appCredits,
  requesterCredits,
  RefRace,
  type CommitCredits,
  type Repository,
  type Tree,
} from './git.js';
import {
  batchMembers,
  editDue,
  editIndex,
  iso,
  resolveActivationMessage,
  supersededMessage,
  unpublishedMessage,
  withEvent,
} from './batch.js';
import {
  bundleGlobals,
  GlobalsPublisher,
  hasGlobals,
  type GlobalReleaseReceipt,
} from './globals.js';
import { SchedulePreparer } from '../schedule-prepare/prepare.js';
import { drainCurrentSaves } from './currentSave.js';
import {
  comparePublishImpact,
  type ConsumerImpact,
  preservePublishedConsumerData,
  proveRewrittenEnhancedPairOutputs,
  projectedAssociations,
  requireDormantAssociationsEngine,
  requireElementTagsEngine,
  requireEnhancedEngine,
  sameAssociations,
  setProjectedAssociations,
  unloweredEntry,
} from './consumerOutput.js';
import {
  composedEnhancedPairRewrites,
  changesDeparted,
  clearedPointerMessage,
  departedMainMessage,
  type DepartedMains,
  type DepartedPerk,
  heldRows,
  keptPayload,
  sameHeld,
  splitEnhancedPair,
} from './selection.js';
import {
  assertInPlaceDocuments,
  assertScheduledGlobalNames,
  assertInPlaceLibraries,
  assertInPlaceRoots,
  authoredInPlaceOptions,
  bundleInPlaceReview,
  activeGlobalsFence,
  inPlacePublishError,
  inPlaceStores,
  liveGlobalsInput,
  neutralRenameHashes,
  provePublication,
  planInPlaceRelease,
  refillImportedTooltips,
  requireGlobalsMode,
  rewritePushed,
} from './globalsInPlace.js';
import { ageScope, recordRemovedLines, releasedDocuments } from './removedLines.js';
import {
  assertTranslationTree,
  bundleTranslations,
  liveTranslationAliases,
  planTranslations,
  TranslationPartRefusal,
  translationCheckRefusal,
  translationLivePath,
  translationPlanTimeout,
  translationRoots,
  translationRootsPath,
  translationRuntimeInstalled,
} from './translations.js';
import {
  verifiedSource,
  verifiedRequest,
  verifyPreparedPublication,
  type PreparedPublication,
} from '../schedule-prepare/intents.js';
import type { TranslationWork } from './translationWork.js';

const json = (v: unknown) => JSON.stringify(v, null, 2) + '\n';

export { unloweredEntry };
const dataRef = (branch: string) => `refs/heads/${branch}`;
export const paths = (id: string) => {
  publishOpIdSchema.parse(id);
  const month = publishMonth(id);
  return {
    request: `publish/requests/${id}.json`,
    log: `publish/log/${month}/${id}.json`,
    receipt: `.publish/receipts/${month}/${id}.json`,
    candidate: `refs/heads/publish-candidate/${id}`,
  };
};
interface Entry {
  hash: number;
  digest: string;
  tooltipBlob: string;
}
export interface Receipt {
  opId: string;
  requestBlob: string;
  sourceCommit: string;
  liveParent: string;
  now: number;
  publisherSha: string;
  generatorSha: string;
  verifierSha256?: string;
  outcome: 'published' | 'unchanged';
  entries: Entry[];
  // Frozen rebase inputs: export output and changed set from S, never revalidated on recovery.
  exported: ReturnType<typeof exportLegacy>;
  changed: number[];
  requester: PublishPayload['requester'];
  intentDigest: string;
  /** Batch operations only; sourceCommit is the claim or a revalidated snapshot after it. */
  batchId?: string;
  contentRevision?: number;
  globals?: GlobalReleaseReceipt;
  inPlace?: {
    globals: string[];
    refills: number[];
    refusals?: { id: string; error: string }[];
    /** With the translation age rule: the moment that judged it, and the removed lines it leaves. */
    age?: { at: number; removedLines: RemovedLine[] };
  };
  /** Whole-selection requests only: the rows held back, derived again at RECORD. */
  held?: HeldRow[];
  translations?: {
    rows: Awaited<ReturnType<typeof planTranslations>>['rows'];
    data: Record<string, string>;
    runUrl: string;
  };
}
export function translationRecordLog(receipt: Receipt, candidate: string, request: unknown) {
  return {
    request,
    intentDigest: receipt.intentDigest,
    candidateCommit: candidate,
    result: {
      status: receipt.outcome === 'unchanged' ? 'unchanged' : 'done',
      outcomes: [],
      rows: receipt.translations!.rows,
    },
    liveCommit: candidate,
    recordCommit: null,
    pins: { publisherSha: receipt.publisherSha, generatorSha: receipt.generatorSha },
    runUrl: receipt.translations!.runUrl,
    times: { now: receipt.now },
  };
}
/** When the live write was confirmed by this run's CAS, or first observed after an ambiguity (R8). */
export interface Landing {
  at: number;
  source: 'cas' | 'observed';
}
type BatchOutcome = { hash: number; status: string; fields?: string[]; reason?: string };
type Failure = {
  status: 'stale' | 'rejected' | 'superseded';
  error?: string;
  outcomes?: BatchOutcome[];
  /** Null when a previous acknowledgement no longer covers any affected fields. */
  savedChanges?: { digest: string; valuesDigest: string } | null;
  /** Known authored-content refusal; never inferred from a generic repository error. */
  proposalRejected?: true;
  retryable?: true;
};
/** A pending request as the queue orders it, read WITHOUT verification (ordering only). */
type QueueEntry =
  | { opId: string; kind: 'push'; createdAt?: number }
  | {
      opId: string;
      kind: 'batch';
      key: number;
      due: boolean;
      /** batch.json at the head is publishing under this opId (a claim whose run died). */
      claimed: boolean;
      payload: BatchPublishPayload;
    };
export interface Options {
  repo: string;
  dataBranch: string;
  liveBranch: string;
  publicKey: string;
  keyFingerprint: string;
  publisherSha: string;
  /** Verified running bundle digest, supplied by CLI rather than persisted config. */
  publisherDigest?: string;
  publisherConfigDigest?: string;
  verifierDigest?: string;
  generatorSha: string;
  aliases: Aliases;
  /**
   * The generator's sandboxConflicts.json at `generatorSha`, like `aliases`. Maintainer picks in
   * the data branch's config/sandbox-pointers.json join the aliases only through it (PIN capability
   * `sandboxPointers`); without it no pick applies, so stale reviews are refused, never mis-exported.
   */
  sandboxConflicts?: SandboxConflicts;
  facts: LegacyCatalog;
  /**
   * Complete generator items pinned alongside aliases and legacy facts; installed at G2. With the
   * generator's categories.json from the same commit, the bundle also carries the Feedback item
   * lists (report-items.json and report-items.worker.json).
   */
  aliasFacts?: {
    generatorSha: string;
    items: AliasItems;
    categories?: readonly { id: string; legacyType?: string }[];
  };
  now: () => number;
  runUrl: string;
}
export class ConsumerOutputRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConsumerOutputRejected';
  }
}
/** Only conversion of the merged proposal can attribute an output fault to that proposal. */
export class ProposalOutputRejected extends ConsumerOutputRejected {}
class MissingEngine extends ConsumerOutputRejected {}
class ImpactCheckpointFailure extends Error {}
/** When this run's comparison started, and the consumers compared since its last checkpoint. */
interface UnsavedImpact {
  started: number;
  consumers: { base: string; result: ConsumerImpact }[];
}
const impactPageCheckpointSize = 32;
const impactComparisonChunkSize = 512;
/** A comparison shorter than this stores no progress: each save costs a push. */
const impactFirstCheckpointMs = 10_000;
const impactWorkPrefix = (opId: string) => `publish/impact-work/${publishMonth(opId)}/${opId}/`;
class EnhancedPairRefusal extends ConsumerOutputRejected {
  constructor(readonly pair: NonNullable<ReturnType<typeof splitEnhancedPair>>) {
    super(pair.message);
  }
}
export class TextlessConsumerOutput extends ProposalOutputRejected {
  constructor(message: string) {
    super(message);
    this.name = 'TextlessConsumerOutput';
  }
}
class SourceAdvanced extends Error {
  constructor(
    readonly candidate: string,
    readonly requestBlob: string,
    readonly source: string,
    readonly head: string,
    readonly hashes: readonly number[],
    readonly batch = false,
    readonly scoped = false,
  ) {
    super(
      batch
        ? 'The scheduled publish source kept changing. The batch is still due.'
        : 'The manual publish source kept changing. The request is still queued.',
    );
  }
}
class NamedPartRefusal extends ConsumerOutputRejected {
  constructor(
    message: string,
    readonly outcomes?: unknown,
  ) {
    super(message);
  }
}
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const aliasUploadStampCapability = 'aliasUploadStampV1';
const referenceUploadStampCapability = 'referenceUploadStampV1';
const removalMarker = (hash: number) => sha256(inactiveRemovalInput(hash));

type EmptyOutputs = Map<LegacyPreset, Set<string>>;
export class Publisher {
  private checkedOutput?: { key: string; after: EmptyOutputs };
  private candidateOutput?: { commit: string; pin: string; after: EmptyOutputs };
  constructor(
    readonly git: Repository,
    readonly options: Options,
    private readonly translationWork?: TranslationWork,
  ) {
    const facts = withEnhancedOriginFacts(options.facts, options.aliasFacts?.items);
    if (facts !== options.facts) this.options = { ...options, facts };
  }
  head(branch: string) {
    const h = this.git.head(dataRef(branch));
    if (!h) throw new Error(`Missing branch ${branch}`);
    return h;
  }
  read<T>(tree: Tree, path: string): T | undefined {
    return tree[path] ? (JSON.parse(this.git.blob(tree[path])) as T) : undefined;
  }

  /**
   * referenceUploadStampV1: the published references a row's reference change is held at, when
   * its saved references differ from its readable published snapshot (not for a removal).
   */
  private heldReferences(tree: Tree, document: Tooltip, digest: string) {
    try {
      const snapshot = tooltipSchema.parse(this.read(tree, `live/tooltips/${document.hash}.json`));
      return snapshot.hash === document.hash &&
        !sameAssociations(snapshot.associated, document.associated) &&
        digest !== removalMarker(document.hash)
        ? snapshot.associated
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** The stamp decision is shared by inspection, publication, and frozen receipt verification. */
  private async uploadStampHashes(
    tree: Tree,
    entries: readonly Entry[],
    documents: readonly Tooltip[],
    baseline: LegacyInput,
    exported: Receipt['exported'],
    digestOf: (tooltip: Tooltip) => Promise<string>,
    neutral?: ReadonlySet<number>,
  ): Promise<number[]> {
    const pushed = pushedSchema.parse(this.read(tree, 'live/pushed.json'));
    const pin = this.read<{ capabilities?: string[] }>(tree, '.publisher/PIN');
    const capable = (name: string) =>
      Array.isArray(pin?.capabilities) && pin.capabilities.includes(name);
    const byHash = new Map(documents.map((tooltip) => [tooltip.hash, tooltip]));
    // Reference changes never stamp here: the row stamps as it would with its references held at
    // their published value. merge() stamps a held row whose published references change; it
    // judges them only when it projects dormant associations, so the hold needs that too.
    if (capable(referenceUploadStampCapability) && pinProjectsDormantAssociations(pin))
      entries = await Promise.all(
        entries.map(async (entry) => {
          const document = byHash.get(entry.hash)!;
          const associated = this.heldReferences(tree, document, entry.digest);
          if (!associated) return entry;
          const held = { ...document, associated };
          byHash.set(entry.hash, held);
          return { ...entry, digest: await digestOf(held) };
        }),
      );
    const changed = entries.filter(
      ({ hash, digest }) => !neutral?.has(hash) && pushed[hash] !== digest,
    );
    if (!capable(aliasUploadStampCapability)) return changed.map(({ hash }) => hash);

    let liveAliases: Aliases | undefined;
    const aliasOnly = async (hash: number, digest: string): Promise<boolean> => {
      const marker = pushed[hash];
      const before = baseline.perks[hash];
      const after = exported[hash];
      if (
        !marker ||
        !before ||
        !('editor' in before) ||
        !after ||
        !('editor' in after) ||
        digest === removalMarker(hash)
      )
        return false;
      const document = byHash.get(hash)!;
      const input = publishableHashInput(document);
      const bare = sha256(input);
      // A marker that includes the published aliases binds every non-alias field as well.
      if (marker !== bare) {
        try {
          if (
            marker ===
            sha256(
              publishableHashInput(document, (liveAliases ??= liveTranslationAliases(baseline))),
            )
          )
            return true;
        } catch {
          // Unsupported historical alias graphs give no proof for alias-bearing markers.
          liveAliases = {};
        }
      }
      if (digest === bare) return false;

      const path = `live/tooltips/${hash}.json`;
      let snapshot: Tooltip | undefined;
      try {
        if (tree[path]) {
          snapshot = tooltipSchema.parse(this.read(tree, path));
          if (snapshot.hash !== hash || publishableHashInput(snapshot) !== input) return false;
        }
      } catch {
        return false;
      }
      if (snapshot && marker === bare) return true;

      // Bare markers can predate snapshots, fallback, and number tokens. Corroborate with
      // LIVE's main text and fallback flags when the old marker alone cannot bind those fields.
      const main = (editor: typeof before.editor) =>
        Object.fromEntries(
          Object.entries(editor).map(([lang, { main, englishFallback }]) => [
            lang,
            [markupFingerprintText(main), !!englishFallback],
          ]),
        );
      return (
        stableStringify(main(before.editor)) === stableStringify(main(after.editor)) &&
        (marker === bare || (!!snapshot && marker === (await legacyPublishableHash(snapshot))))
      );
    };
    const stamps: number[] = [];
    for (const { hash, digest } of changed) {
      if (!(await aliasOnly(hash, digest))) stamps.push(hash);
    }
    return stamps;
  }
  writeBlob(bytes: string) {
    return this.git.writeBlob(bytes);
  }
  /**
   * Generator aliases plus the maintainer sandbox picks at this snapshot (core mergeSandboxPointers,
   * the same merge as the Worker and the editor). A malformed picks file throws: fail closed.
   */
  aliasesAt(tree: Tree, options = this.options): Aliases {
    try {
      return Publisher.aliasesAt(
        options,
        this.read<unknown>(tree, aliasGroupsPath),
        this.read<unknown>(tree, sandboxPointersPath),
      );
    } catch (error) {
      throw new ConsumerOutputRejected(String(error));
    }
  }
  /** The read-only parity command shares the same pinned-fact checks and composition. */
  static aliasesAt(...args: Parameters<typeof Publisher.composedAt>): Aliases {
    return Publisher.composedAt(...args).aliases;
  }
  /** A grouped perk that no longer fits leaves its own group (an issue) and refuses nothing else. */
  private static composedAt(
    options: Pick<
      Options,
      'aliases' | 'facts' | 'generatorSha' | 'aliasFacts' | 'sandboxConflicts'
    >,
    raw: unknown,
    pointers: unknown,
  ) {
    const groups = raw === undefined ? undefined : aliasGroupsSchema.parse(raw);
    if (groups) {
      const facts = options.aliasFacts;
      if (
        !facts ||
        !/^[0-9a-f]{40}$/.test(facts.generatorSha) ||
        facts.generatorSha !== options.generatorSha
      )
        throw new Error('Alias groups require matching pinned generator facts');
      if (!facts.items || typeof facts.items !== 'object' || Array.isArray(facts.items))
        throw new Error('Alias groups require complete pinned generator items');
      requireGroupedItems(groups, facts.items);
      // Do not mistake a LegacyCatalog or a partial group-only catalog for generator items.
      for (const hash of new Set([
        ...Object.keys(options.facts),
        ...Object.keys(facts.items ?? {}),
      ])) {
        const item = facts.items?.[hash];
        if (
          !item ||
          !Number.isInteger(item.hash) ||
          item.hash < 0 ||
          item.hash > 0xffffffff ||
          String(item.hash) !== hash ||
          typeof item.name !== 'string' ||
          typeof item.categoryId !== 'string' ||
          !item.categoryId ||
          typeof item.inGameDescription !== 'string' ||
          typeof options.facts[hash]?.name !== 'string' ||
          typeof options.facts[hash]?.type !== 'string'
        )
          throw new Error(`Incomplete pinned alias facts for ${hash}`);
        for (const flag of ['isEnhanced', 'exotic'] as const)
          if (item[flag] !== undefined && typeof item[flag] !== 'boolean')
            throw new Error(`Invalid pinned alias fact ${hash}.${flag}`);
        for (const field of ['plugCategoryHash', 'baseHash', 'dimBaseHash', 'itemHash'] as const)
          if (
            item[field] !== undefined &&
            (!Number.isInteger(item[field]) || item[field]! < 0 || item[field]! > 0xffffffff)
          )
            throw new Error(`Invalid pinned alias fact ${hash}.${field}`);
        if (
          item.owners !== undefined &&
          (!Array.isArray(item.owners) ||
            item.owners.some(
              (owner) => !Number.isInteger(owner) || owner < 0 || owner > 0xffffffff,
            ))
        )
          throw new Error(`Invalid pinned alias owners for ${hash}`);
      }
    }
    return composeAliases(
      options.aliases,
      groups,
      options.aliasFacts?.items ?? {},
      options.sandboxConflicts ?? {},
      pointers === undefined ? undefined : sandboxPointersSchema.parse(pointers),
    );
  }
  /**
   * Main entries whose publish would change the text of perks that do not belong with them: the
   * members of a main entry that no longer fits its group, perks a maintainer took out that have
   * not published their own text, perks that wait for another main entry's publish, and members
   * the generator points at another entry. Read from the live rows. A member that changed itself
   * keeps following a main entry that still fits. One that fits may show the main entry's text,
   * but a removal of that entry would take its row. An entry Bungie removed takes its pointers
   * along when its removal is published, so every other perk that shows its text counts.
   */
  private departedMains(
    tree: Tree,
    perks: LegacyInput['perks'],
    moves: InactiveMoves,
  ): DepartedMains {
    const showing = new Map<number, DepartedPerk[]>();
    const raw = this.read<unknown>(tree, aliasGroupsPath);
    const { facts } = this.options;
    const { aliases, issues } = Publisher.composedAt(
      this.options,
      raw,
      this.read<unknown>(tree, sandboxPointersPath),
    );
    const config =
      raw === undefined
        ? { version: 1 as const, groups: {}, rejected: {} }
        : aliasGroupsSchema.parse(raw);
    /** Taking a perk out of its group gives it a text; anything else needs a saved one. */
    const textless = ({ hash, grouped, clearedBy }: DepartedPerk) => {
      if ((grouped && hash === clearedBy) || isMovedInactive(clearedBy, moves)) return false;
      const raw = this.read<unknown>(tree, `tooltips/${clearedBy}.json`);
      const saved = tooltipSchema.safeParse(raw).data;
      return !saved || isTextlessDescription(saved);
    };
    const show = (main: number, perk: DepartedPerk) => {
      const list = showing.get(main) ?? [];
      if (!list.some(({ hash }) => hash === perk.hash))
        showing.set(main, [...list, { ...perk, textless: textless(perk) }]);
    };
    const home = new Map(
      Object.entries(config.groups).flatMap(([main, { members }]) =>
        members.map((hash) => [hash, Number(main)] as const),
      ),
    );
    const changedMains = new Set(
      issues.flatMap(({ canonical, member }) => (member === undefined ? canonical : [])),
    );
    const listed = [...home.keys(), ...Object.keys(config.removed ?? {}).map(Number)];
    let fitting: Aliases | undefined;
    for (const hash of [...new Set(listed)].sort((a, b) => a - b)) {
      const row = perks[hash];
      if (!row || !('aliasOf' in row) || row.aliasKind !== 'name') continue;
      const main = resolveAlias(row.aliasOf, aliases);
      const clearedBy = resolveAlias(hash, aliases);
      if (clearedBy === main) continue;
      const grouped = home.get(hash) === row.aliasOf;
      if (grouped && !changedMains.has(row.aliasOf) && !this.options.aliases[hash]) continue;
      fitting ??= fittingAliases(this.options.aliases, config, this.options.aliasFacts!.items!);
      if (
        !isMovedInactive(main, moves) &&
        resolveAlias(hash, fitting) === resolveAlias(main, fitting)
      )
        continue;
      // A perk gone from the game has to leave any group before Archive can confirm it.
      const listed = !facts[hash] && home.has(hash);
      show(main, { hash, grouped: grouped || listed, clearedBy, shown: row.aliasOf });
    }
    const published = (hash: number) => !!perks[hash] && !('aliasOf' in perks[hash]);
    for (const [key, row] of Object.entries(perks)) {
      if (!('aliasOf' in row) || facts[row.aliasOf] || !published(row.aliasOf)) continue;
      const hash = Number(key);
      const main = resolveAlias(hash, aliases);
      const perk = {
        hash,
        grouped: !facts[hash] && home.has(hash),
        clearedBy: hash,
        shown: row.aliasOf,
      };
      // The generator points it at another entry now: this publish follows it once that has text.
      if (main !== hash && main !== row.aliasOf) {
        if (!published(main)) show(row.aliasOf, { ...perk, clearedBy: main });
      } else if (facts[hash] || tree[`tooltips/${hash}.json`]) show(row.aliasOf, perk);
    }
    return showing;
  }
  movesAt(tree: Tree): InactiveMoves {
    try {
      return inactiveMovesSchema.parse(
        tree[inactiveMovesPath] ? this.read<unknown>(tree, inactiveMovesPath) : {},
      );
    } catch {
      throw new ConsumerOutputRejected(`Invalid ${inactiveMovesPath}`);
    }
  }
  /** A malformed published version has no English: it must not stop the bundle or the queue. */
  private publishedEnglish(tree: Tree, hash: number): boolean {
    try {
      return !withoutEnglish(tooltipSchema.parse(this.read(tree, `live/tooltips/${hash}.json`)));
    } catch {
      return false;
    }
  }
  /** Each document's cleared state at `tree` (core clearedState), for the ones that have one. */
  clearedStates(tree: Tree, documents: readonly Tooltip[], moves: InactiveMoves) {
    const states = new Map<number, 'removal' | 'removed'>();
    const candidates = documents.filter(
      (document) => withoutEnglish(document) && !isMovedInactive(document.hash, moves),
    );
    if (!candidates.length) return states;
    const pushed = pushedSchema.parse(this.read(tree, 'live/pushed.json'));
    for (const document of candidates) {
      const { hash } = document;
      const state = clearedState(
        document,
        pushed[hash],
        removalMarker(hash),
        this.publishedEnglish(tree, hash),
      );
      if (state) states.set(hash, state);
    }
    return states;
  }
  /**
   * Saved tooltips whose perk the pinned item list no longer has, by the rule Archive uses: none
   * while too many are missing at once, or when the list itself cannot be used (paused).
   */
  private removedPerks(
    tree: Tree,
    moves: InactiveMoves,
    documents: Readonly<Record<string, Tooltip>> = this.savedTooltips(tree),
  ): { paused: boolean; removed: ReadonlySet<number> } {
    const inactive = Object.keys(moves).map(Number);
    let aliases: Aliases;
    try {
      aliases = this.aliasesAt(tree);
    } catch {
      return { paused: true, removed: new Set() };
    }
    const { paused, removed } = removedFromManifest(
      Object.values(documents),
      this.options.aliasFacts?.items,
      aliases,
      new Set(inactive.filter((hash) => isMovedInactive(hash, moves))),
    );
    return { paused, removed: new Set(removed.map(({ hash }) => hash)) };
  }
  private savedTooltips(tree: Tree): Record<string, Tooltip> {
    return Object.fromEntries(
      Object.keys(tree).flatMap((path) => {
        if (!path.startsWith('tooltips/')) return [];
        const tooltip = tooltipSchema.safeParse(this.read(tree, path)).data;
        return tooltip ? [[tooltip.hash, tooltip]] : [];
      }),
    );
  }
  /** The saved documents whose removal from the game a maintainer confirmed in Archive. */
  private archivedRemovals(
    tree: Tree,
    documents: readonly Tooltip[],
    moves: InactiveMoves,
  ): number[] {
    const { items } = this.options.aliasFacts ?? {};
    const confirmed = documents.filter(
      ({ hash, archive }) => archive && items && !items[hash] && !isMovedInactive(hash, moves),
    );
    if (!confirmed.length) return [];
    const { removed } = this.removedPerks(tree, moves);
    return confirmed.flatMap(({ hash }) => (removed.has(hash) ? [hash] : []));
  }
  /** The stored moves, and the removals these saved documents ask for (core DerivedRemoval). */
  movesWithDerived(tree: Tree, documents: readonly Tooltip[]): InactiveMoves {
    const moves = this.movesAt(tree);
    return withDerivedMoves(moves, [
      ...[...this.clearedStates(tree, documents, moves)].flatMap(([hash, state]) =>
        state === 'removal' ? [[hash, 'cleared'] as const] : [],
      ),
      ...this.archivedRemovals(tree, documents, moves).map((hash) => [hash, 'removed'] as const),
    ]);
  }
  /** The digests a review names: an entry's marker, or what a derived removal was reviewed as. */
  private reviewedEntries(
    tree: Tree,
    entries: readonly Entry[],
    documents: readonly Tooltip[],
    moves: InactiveMoves,
  ): Entry[] {
    const derived = documents.filter(({ hash }) => moves[hash]?.derived);
    if (!derived.length) return [...entries];
    const pushed = pushedSchema.parse(this.read(tree, 'live/pushed.json'));
    const reviewed = new Map(
      derived.map((document) => [
        document.hash,
        sha256(
          moves[document.hash]!.derived === 'removed'
            ? archivedReviewInput(document)
            : clearedReviewInput(document, pushed[document.hash]),
        ),
      ]),
    );
    return entries.map((entry) => ({ ...entry, digest: reviewed.get(entry.hash) ?? entry.digest }));
  }
  /**
   * Published tooltips whose saved text gained or lost its English: how Review knows a clear. A
   * removed one is published without English.
   */
  private englishChanged(tree: Tree, tooltips: Readonly<Record<string, Tooltip>>): number[] {
    const pushed = pushedSchema.parse(this.read(tree, 'live/pushed.json'));
    return Object.values(tooltips).flatMap((tooltip) => {
      const { hash } = tooltip;
      const path = `live/tooltips/${hash}.json`;
      if (hash <= 3 || !pushed[hash] || !tree[path] || tree[path] === tree[`tooltips/${hash}.json`])
        return [];
      const english = this.publishedEnglish(tree, hash) && pushed[hash] !== removalMarker(hash);
      return english === withoutEnglish(tooltip) ? [hash] : [];
    });
  }
  /**
   * The live-merge recompute for a publish from this snapshot (core mergeLivePerks): every key the
   * picks file names, with the same merged aliases the export used. No picks file: none (v2).
   */
  pickRecomputeAt(tree: Tree) {
    const raw = this.read<unknown>(tree, sandboxPointersPath);
    if (raw === undefined) return undefined;
    const { pointers } = sandboxPointersSchema.parse(raw);
    const aliases = this.aliasesAt(tree);
    // A pick of an entry Bungie removed stays as it is until that removal is published.
    const keys = Object.entries(pointers).flatMap(([key, pick]) =>
      'to' in pick && !aliases[key] && !this.options.facts[pick.to] ? [] : [key],
    );
    return keys.length ? { keys, aliases, catalog: this.options.facts } : undefined;
  }
  /** Check direct association targets at the drain snapshot, without walking their drafts. */
  checkAssociatedDescriptions(
    tree: Tree,
    tooltips: readonly Tooltip[],
    aliases: Aliases = this.options.aliases,
    live?: LegacyInput,
  ): void {
    const known = new Map(tooltips.map((tooltip) => [tooltip.hash, tooltip]));
    for (const tooltip of tooltips) {
      for (const { hash: reference } of tooltip.associated) {
        const hash = resolveAlias(reference, aliases);
        if (hash === tooltip.hash) continue;
        let target = known.get(hash);
        if (!target) {
          const value = this.read<unknown>(tree, `tooltips/${hash}.json`);
          if (value !== undefined) {
            target = tooltipSchema.parse(value);
            if (target.hash !== hash) throw new Error('Stored association tooltip hash mismatch');
            known.set(hash, target);
          }
        }
        const state = target && this.clearedStates(tree, [target], this.movesAt(tree)).get(hash);
        if (state === 'removal' || (state && !live))
          throw new Error(`Tooltip ${tooltip.hash} associates cleared tooltip ${hash}`);
        if (!live && target && isTextlessDescription(target))
          throw new Error(`Association ${tooltip.hash} -> ${hash} has no text to publish`);
        if (live && !this.options.facts[hash] && !target?.custom && !live.perks[hash])
          throw new Error(`Tooltip ${tooltip.hash} associates unknown tooltip ${hash}`);
      }
    }
  }
  /** Every pending request in git addition order, classified for ordering (unverified). */
  pendingRequests(head: string): QueueEntry[] {
    const tree = this.git.tree(head);
    const pending = new Set(
      Object.keys(tree).filter((p) =>
        /^publish\/requests\/[0-7][0-9A-HJKMNP-TV-Z]{25}\.json$/.test(p),
      ),
    );
    const added = new Map<string, number>();
    for (const [i, entry] of this.git.additions(head, 'publish/requests/').entries())
      if (pending.has(entry.path)) added.set(entry.path, i);
    const now = this.options.now();
    return [...pending]
      .sort((a, b) => added.get(a)! - added.get(b)! || a.localeCompare(b))
      .map((p): QueueEntry => {
        const opId = p.slice(17, -5);
        let value: unknown;
        try {
          value = JSON.parse(this.read<{ payload: string }>(tree, p)!.payload);
        } catch {
          return { opId, kind: 'push' };
        }
        const batch = batchPublishPayloadSchema.safeParse(value);
        if (batch.success) {
          const notBefore = Date.parse(batch.data.notBefore);
          const stored = batchSchema.safeParse(
            this.read<unknown>(tree, schedulePaths.batch(batch.data.batchId)),
          ).data;
          return {
            opId,
            kind: 'batch',
            key: Math.max(notBefore, Date.parse(batch.data.createdAt)),
            due: notBefore <= now,
            claimed:
              stored?.status === 'publishing' &&
              stored.opId === opId &&
              stored.claim?.opId === opId,
            payload: batch.data,
          };
        }
        const push =
          value && (value as { scope?: unknown }).scope === 'translations'
            ? translationPublishPayloadSchema.safeParse(value)
            : (value as { staged?: unknown } | null)?.staged
              ? stagedPublishPayloadSchema.safeParse(value)
              : publishPayloadSchema.safeParse(value);
        return push.success
          ? { opId, kind: 'push', createdAt: Date.parse(push.data.createdAt) }
          : { opId, kind: 'push' };
      });
  }
  /**
   * The drain order (spec "Publication path" 3): pending `push` requests (and anything that is not
   * a valid batch request, which then fails verification) in git addition order, with each DUE
   * batch request positioned at max(notBefore, createdAt): before the first push created at or
   * after that instant. A batch not yet due (notBefore > runner clock) is neither drained nor
   * pending work; scheduledQueue lists it. IN-FLIGHT operations drain before all fresh work, in
   * that order: a batch already CLAIMED by its opId, and any request with a publish candidate or
   * a receipt on live that is not yet recorded (a run died). Each was at the head of the queue
   * when it froze its inputs, and a request ordered ahead of it later (a batch committed after
   * the push's run began, or a push landing after a claim) would publish in between: the frozen
   * operation would then revert it on live, or it would drop the frozen one's live output.
   */
  queue(head: string): string[] {
    const tree = this.git.tree(head);
    const entries = this.pendingRequests(head).filter((entry) => {
      if (entry.kind !== 'batch') return true;
      const batch = batchSchema.safeParse(
        this.read(tree, schedulePaths.batch(entry.payload.batchId)),
      ).data;
      return (
        !batch ||
        batch.opId !== entry.opId ||
        !['preparing', 'needs_attention'].includes(batch.status)
      );
    });
    // Only a fresh due batch can be ordered ahead of a request that is already in flight (pushes
    // keep addition order), so the ref and receipt probes run only then (a remote head() is a
    // network round trip per request).
    const reorders = entries.some((e) => e.kind === 'batch' && e.due && !e.claimed);
    const liveHead = reorders ? this.git.head(dataRef(this.options.liveBranch)) : undefined;
    const inFlight = (e: QueueEntry) =>
      (e.kind === 'batch' && e.claimed) ||
      (reorders &&
        ((liveHead !== undefined && this.receipt(liveHead, e.opId) !== undefined) ||
          this.git.head(paths(e.opId).candidate) !== undefined));
    const fresh = entries.filter((e) => !inFlight(e));
    const claimed = entries.filter(inFlight).map((e) => e.opId);
    const batches = fresh
      .filter((e) => e.kind === 'batch' && e.due)
      .map((e, i) => ({ e, i, key: (e as { key: number }).key }))
      .sort((a, b) => a.key - b.key || a.i - b.i);
    const order: string[] = [];
    for (const e of fresh) {
      if (e.kind === 'batch') continue;
      if (e.createdAt !== undefined)
        while (batches.length && batches[0].key <= e.createdAt) order.push(batches.shift()!.e.opId);
      order.push(e.opId);
    }
    return [...claimed, ...order, ...batches.map((b) => b.e.opId)];
  }
  /** Batch requests not yet due, soonest first (bundle.json `scheduledQueue`). */
  scheduledQueue(head: string): BatchPublishPayload[] {
    return this.pendingRequests(head)
      .flatMap((e) => (e.kind === 'batch' && !e.due ? [e.payload] : []))
      .sort((a, b) => a.notBefore.localeCompare(b.notBefore) || a.opId.localeCompare(b.opId));
  }
  verifyRequest(blob: string, opId: string, tree: Tree): Promise<PublishRequestPayload>;
  verifyRequest(
    blob: string,
    opId: string,
    tree: Tree,
    live: string,
  ): Promise<ScopedPublishRequestPayload>;
  async verifyRequest(
    blob: string,
    opId: string,
    tree: Tree,
    live?: string,
  ): Promise<ScopedPublishRequestPayload> {
    const envelope = JSON.parse(this.git.blob(blob));
    if (envelope.sourceIntent) {
      const payload = await verifyPreparedPublication(this, envelope, opId);
      const permissions = permissionsSchema.parse(this.read(tree, 'config/permissions.json'));
      if (!['maintainer', 'editor'].includes(permissions.users[String(payload.requester.id)]?.role))
        throw new Error('Requester revoked');
      this.requireShowcasePublication(
        tree,
        payload.hashes,
        permissions.users[String(payload.requester.id)]?.role,
      );
      requesterCredits(payload.requester);
      return payload;
    }
    if (typeof envelope.payload !== 'string' || typeof envelope.sig !== 'string')
      throw new Error('Invalid signed envelope');
    const key = createPublicKey(this.options.publicKey);
    const fingerprint = createHash('sha256')
      .update(key.export({ type: 'spki', format: 'der' }))
      .digest('hex');
    if (
      fingerprint !== this.options.keyFingerprint ||
      !verify(null, Buffer.from(envelope.payload), key, Buffer.from(envelope.sig, 'base64'))
    )
      throw new Error('Invalid signature or key pin');
    const raw = JSON.parse(envelope.payload);
    const staged = raw?.staged ? stagedPublishPayloadSchema.parse(raw) : undefined;
    const p = staged
      ? await this.assemblePublishSelection(tree, staged)
      : live && raw?.scope === 'translations'
        ? translationPublishPayloadSchema.parse(raw)
        : await parsePublishRequestPayload(raw);
    if (
      stableStringify(staged ?? p) !== envelope.payload ||
      (staged
        ? await publishContentDigest({ ...staged, createdAt: undefined, intentDigest: undefined })
        : await scopedPublishRequestIntentDigest(p)) !== p.intentDigest
    )
      throw new Error('Noncanonical or altered intent');
    if (
      p.opId !== opId ||
      p.repo !== this.options.repo ||
      p.dataBranch !== this.options.dataBranch ||
      p.liveBranch !== this.options.liveBranch
    )
      throw new Error('Request target mismatch');
    const permissions = permissionsSchema.parse(this.read(tree, 'config/permissions.json'));
    const access = permissions.users[String(p.requester.id)];
    if (isTranslationPublishPayload(p)) {
      if (
        !translationRuntimeInstalled(this, tree) ||
        access?.role !== 'translator' ||
        p.rows.some(
          (row) =>
            !access.languages?.includes(row.lang) ||
            (row.kind === 'tooltip' && row.hash === showcaseTooltipHash),
        )
      )
        throw new Error('Translation publication is unavailable or the requester was revoked');
      const aliases = liveTranslationAliases(liveGlobalsInput(this, live!));
      const refused = p.rows.flatMap((row) =>
        row.kind === 'tooltip' && Object.hasOwn(aliases, row.hash)
          ? [
              {
                kind: row.kind,
                hash: row.hash,
                lang: row.lang,
                status: 'rejected' as const,
                reason: 'alias-root' as const,
              },
            ]
          : [],
      );
      if (refused.length) throw new TranslationPartRefusal(refused);
      await parseScopedPublishRequestPayload(p, aliases);
    } else if (!['maintainer', 'editor'].includes(access?.role))
      throw new Error('Requester revoked');
    if (!isTranslationPublishPayload(p))
      this.requireShowcasePublication(tree, p.hashes, access?.role);
    requesterCredits(p.requester);
    return p;
  }
  private requireShowcasePublication(
    tree: Tree,
    hashes: readonly number[],
    role: string | undefined,
  ) {
    if (!hashes.includes(showcaseTooltipHash)) return;
    if (role !== 'maintainer') throw new Error(showcaseMaintainerMessage);
    if (!pinSupportsShowcase(this.read(tree, '.publisher/PIN')))
      throw new Error('Update the installed publisher before publishing the Feature showcase.');
  }
  private refuseShowcaseAlias(hashes: readonly number[], aliases: Aliases) {
    if (
      hashes.some((hash) =>
        hash === showcaseTooltipHash
          ? resolveAlias(hash, aliases) !== hash
          : resolveAlias(hash, aliases) === showcaseTooltipHash,
      )
    )
      throw new Error('The Feature showcase cannot participate in aliases.');
  }
  private stagedRows(tree: Tree, payload: StagedPublishPayload) {
    const { staged, opId, requester, ...metadata } = payload;
    const hashes: number[] = [];
    const expected: PublishPayload['expected'] = {};
    const globals: NonNullable<PublishPayload['globals']> = [];
    const parts: ReturnType<typeof publishSelectionRowsSchema.parse>[] = [];
    for (let i = 0; i < staged.parts; i++) {
      const part = publishSelectionRowsSchema.parse(
        this.read(tree, publishSelectionPartPath(requester.id, opId, i)),
      );
      if (
        part.length !==
        Math.min(
          publishSelectionPartSize,
          staged.tooltips + staged.globals - i * publishSelectionPartSize,
        )
      )
        throw new Error('Staged publish part length mismatch');
      parts.push(part);
      for (const row of part) {
        if ('hash' in row) {
          hashes.push(row.hash);
          expected[row.hash] = row.expected;
        } else globals.push(row);
      }
    }
    if (hashes.length !== staged.tooltips || globals.length !== staged.globals)
      throw new Error('Staged publish selection count mismatch');
    return {
      parts,
      payload: publishPayloadSchema.parse({
        ...metadata,
        opId,
        requester,
        selection: 'whole',
        hashes,
        expected,
        ...(globals.length ? { globals } : {}),
      }),
    };
  }
  private async assemblePublishSelection(tree: Tree, manifest: StagedPublishPayload) {
    const { parts, payload } = this.stagedRows(tree, manifest);
    const digests = await Promise.all(parts.map(publishContentDigest));
    if ((await publishContentDigest(digests)) !== manifest.staged.root)
      throw new Error('Staged publish selection digest mismatch');
    return payload;
  }
  /** Recovery credits come from the signed envelope, never from an unverified log or receipt. */
  credits(blob: string, opId: string): CommitCredits {
    const envelope = JSON.parse(this.git.blob(blob));
    if (envelope.sourceIntent) {
      const { intent } = verifiedSource(this, envelope.sourceIntent);
      const payload = batchPublishPayloadSchema.parse(JSON.parse(envelope.payload));
      if (
        intent.kind !== 'schedule' ||
        intent.requestId !== opId ||
        payload.opId !== opId ||
        stableStringify(payload.requester) !== stableStringify(intent.requester) ||
        payload.batchId !== intent.batchId ||
        payload.notBefore !== intent.notBefore ||
        payload.contentRevision !== intent.contentRevision
      )
        throw new Error('Prepared credit identity mismatch');
      return requesterCredits(intent.requester);
    }
    const key = createPublicKey(this.options.publicKey);
    if (
      createHash('sha256')
        .update(key.export({ type: 'spki', format: 'der' }))
        .digest('hex') !== this.options.keyFingerprint ||
      typeof envelope.payload !== 'string' ||
      typeof envelope.sig !== 'string' ||
      !verify(null, Buffer.from(envelope.payload), key, Buffer.from(envelope.sig, 'base64'))
    )
      throw new Error('Invalid credit envelope');
    const raw = JSON.parse(envelope.payload);
    const payload =
      raw.scope === 'translations'
        ? translationPublishPayloadSchema.parse(raw)
        : raw.kind === 'batch'
          ? batchPublishPayloadSchema.parse(raw)
          : raw.staged
            ? stagedPublishPayloadSchema.parse(raw)
            : publishPayloadSchema.parse(raw);
    if (
      stableStringify(payload) !== envelope.payload ||
      payload.opId !== opId ||
      payload.repo !== this.options.repo ||
      payload.dataBranch !== this.options.dataBranch ||
      payload.liveBranch !== this.options.liveBranch
    )
      throw new Error('Credit request target mismatch');
    return requesterCredits(payload.requester);
  }
  async duplicateIntent(blob: string, opId: string) {
    const raw = JSON.parse(JSON.parse(this.git.blob(blob)).payload);
    if (raw.scope === 'translations') {
      this.credits(blob, opId);
      const payload = translationPublishPayloadSchema.parse(raw);
      if ((await scopedPublishRequestIntentDigest(payload)) !== payload.intentDigest)
        throw new Error('Altered translation intent');
    }
    return raw.intentDigest;
  }
  receipt(commit: string, opId: string): Receipt | undefined {
    return this.read(this.git.tree(commit), paths(opId).receipt);
  }
  candidate(opId: string, blob: string) {
    const c = this.git.head(paths(opId).candidate);
    if (c) {
      const r = this.receipt(c, opId);
      if (!r || r.opId !== opId || r.requestBlob !== blob)
        throw new Error('Candidate mismatch; operator required');
      return { c, r };
    }
  }
  /**
   * The sandbox pointers of removed group members. They name the main entry they resolved through,
   * and only the item list tied them to the member: those no perk in it claims any more belong to
   * the members it lost, and leave with the last of them.
   */
  orphanedPointers(
    live: LegacyInput['perks'],
    aliases: Aliases,
    moves: InactiveMoves,
    hashes: readonly number[],
  ): number[] {
    const { facts, aliasFacts, sandboxConflicts } = this.options;
    const removed = hashes.filter((hash) => moves[hash]?.derived === 'removed');
    const mains = new Set(
      removed.flatMap((hash) => {
        const row = live[hash];
        return row && 'aliasOf' in row ? [row.aliasOf] : [];
      }),
    );
    if (!mains.size) return [];
    const pointers = Object.values(live).filter((row) => 'aliasOf' in row);
    for (const { hash, aliasOf, aliasKind } of pointers)
      if (aliasKind !== 'sandbox' && !facts[hash] && !removed.includes(hash)) mains.delete(aliasOf);
    return pointers.flatMap(({ hash, aliasOf, aliasKind }) =>
      aliasKind === 'sandbox' &&
      mains.has(aliasOf) &&
      !aliases[hash] &&
      !sandboxConflicts?.[hash] &&
      !aliasFacts?.items[aliasOf]?.sandboxPerkHashes?.includes(hash)
        ? [hash]
        : [],
    );
  }
  mergePublicationPerks(
    sourceTree: Tree,
    live: Record<string, unknown>,
    entries: Receipt['exported'],
    hashes: Iterable<number>,
    moves = this.movesAt(sourceTree),
    publishedParent = live,
    referenceDocuments?: readonly Tooltip[],
  ) {
    const aliases = this.aliasesAt(sourceTree);
    const raw = this.read<unknown>(sourceTree, aliasGroupsPath);
    const groups = raw === undefined ? undefined : { aliases, catalog: this.options.facts };
    const config = raw === undefined ? undefined : aliasGroupsSchema.parse(raw);
    const merged = mergeLivePerks(
      live,
      entries,
      this.pickRecomputeAt(sourceTree),
      groups,
      config?.removed,
      config?.groups,
    ) as LegacyInput['perks'];
    const projectSelected = (perks: LegacyInput['perks']) => {
      const active = activeAliases(aliases, moves);
      for (const { hash, associated } of referenceDocuments ?? [])
        if (Object.hasOwn(entries, hash))
          setProjectedAssociations(
            perks,
            hash,
            projectedAssociations(perks, hash, associated, active),
          );
    };
    // Keep edges to still-live targets through the removal guard. Absent targets do not
    // turn unrelated moves into removal conflicts.
    if (referenceDocuments) projectSelected(merged);
    const selected = [...hashes];
    const orphans = this.orphanedPointers(live as LegacyInput['perks'], aliases, moves, selected);
    const candidate = applyInactiveLive(
      merged,
      withDerivedMoves(
        moves,
        orphans.map((hash) => [hash, 'removed'] as const),
      ),
      [...selected, ...orphans],
      aliases,
      live,
    ) as LegacyInput['perks'];
    if (referenceDocuments && candidate !== merged) projectSelected(candidate);
    return preservePublishedConsumerData(publishedParent as LegacyInput['perks'], candidate);
  }
  private projectPublishedAssociations(
    source: Tree,
    parent: string,
    before: LegacyInput['perks'],
    after: LegacyInput['perks'],
    selected: readonly Tooltip[],
  ): boolean {
    const snapshot = (hash: number) => {
      const value = this.read(source, `live/tooltips/${hash}.json`);
      if (value === undefined) return;
      const document = tooltipSchema.parse(value);
      if (document.hash !== hash) throw new Error('Stored published tooltip hash mismatch');
      return document;
    };
    const recorded = this.read<{ destination: string; liveCommit: string }>(
      source,
      translationRootsPath,
    );
    const bound =
      recorded?.destination === this.options.liveBranch && recorded.liveCommit === parent;
    let newVisibleReference = false;
    const selectedHashes = new Set(selected.map(({ hash }) => hash));
    for (const document of selected) {
      const { hash, associated } = document;
      const old = before[hash];
      const next = after[hash];
      if (!next || !('editor' in next)) continue;
      const previousRefs = old && 'editor' in old ? (old.associated ?? []) : [];
      newVisibleReference ||=
        next.associated?.some(
          (target) =>
            !previousRefs.some((prior) => associationHash(prior) === associationHash(target)),
        ) ?? false;
      if (!old || !('editor' in old)) continue;
      if (!bound || !sameAssociations(old.associated ?? [], next.associated ?? [], false)) continue;
      const prior = snapshot(hash);
      if (!prior || sameAssociations(prior.associated, associated)) continue;
      // A hidden association edit advances the authored digest but does not update the
      // consumer's edit stamp. Historical row representation may still differ on export.
      if (
        stableStringify(prior.text) === stableStringify(document.text) &&
        stableStringify(prior.custom ?? null) === stableStringify(document.custom ?? null)
      ) {
        const unstamped = { ...next, lastUpload: old.lastUpload, uploadedBy: old.uploadedBy };
        after[hash] = stableStringify(old) === stableStringify(unstamped) ? old : unstamped;
      }
    }
    // Associations can change only when a row's published identity or availability changes.
    const targets = new Set([...Object.keys(before), ...Object.keys(after)]);
    if (
      ![...targets].some(
        (key) =>
          publishedAssociationTarget(before, Number(key)) !==
          publishedAssociationTarget(after, Number(key)),
      )
    )
      return newVisibleReference;

    // The same atomic RECORD that approves the source snapshots records this LIVE tip.
    for (const [key, row] of Object.entries(after)) {
      const hash = Number(key);
      const prior = before[hash];
      if (selectedHashes.has(hash) || !prior || !('editor' in prior) || !('editor' in row))
        continue;
      const associated = snapshot(hash)?.associated;
      if (!associated?.length) continue;
      const visible = projectedAssociations(before, hash, associated);
      if (!sameAssociations(prior.associated ?? [], visible)) continue;
      const next = projectedAssociations(after, hash, associated);
      if (sameAssociations(visible, next)) continue;
      if (!bound)
        throw new Error(
          'Published reference snapshots do not match the current publication parent',
        );
      setProjectedAssociations(after, hash, next);
      newVisibleReference ||= next.some(
        (target) => !visible.some((prior) => associationHash(prior) === associationHash(target)),
      );
    }
    return newVisibleReference;
  }
  private impactScope(
    payload: PublishPayload,
    receipt: Receipt,
    bytes: string,
    pageDigests: string[],
  ) {
    const tree = this.git.tree(receipt.sourceCommit);
    // Request and status recording advance the DATA head without changing projection inputs.
    const source = Object.fromEntries(
      Object.entries(tree).filter(([path]) => !path.startsWith('publish/')),
    );
    return sha256(
      stableStringify({
        source,
        bytes: sha256(bytes),
        pageDigests,
        live: receipt.liveParent,
        now: receipt.now,
        generator: receipt.generatorSha,
        publisher: receipt.publisherSha,
        runtime: this.read<{ sha256: string }>(tree, '.publisher/PIN')?.sha256,
        kept: receipt.entries.map(({ hash, digest }) => ({ hash, digest })),
        held: receipt.held ?? [],
        globalsApplied: receipt.inPlace?.globals ?? [],
        globalsRefused: receipt.inPlace?.refusals ?? [],
        selection: {
          repo: payload.repo,
          dataBranch: payload.dataBranch,
          liveBranch: payload.liveBranch,
          requester: payload.requester,
          hashes: payload.hashes,
          expected: payload.expected,
          globals: payload.globals,
        },
      }),
    );
  }

  private async impactPreview(tree: Tree, payload: PublishPayload) {
    if (!payload.impact || payload.impact === 'inspect') return;
    try {
      return await this.readImpactPreview(tree, payload.impact, payload.requester.id);
    } catch (error) {
      if (error instanceof RefRace || error instanceof SourceAdvanced) throw error;
      throw new ConsumerOutputRejected('Generated impact changed. Review the publish again.');
    }
  }

  private async readImpactPreview(
    tree: Tree,
    approval: NonNullable<Exclude<PublishPayload['impact'], 'inspect'>>,
    requesterId: number,
  ) {
    const { opId, scope } = approval;
    const log = this.read<{
      request?: { payload: string };
      result?: {
        status?: string;
        impact?: PublishImpact;
        impactTime?: number;
        impactPageDigests?: string[];
      };
    }>(tree, paths(opId).log);
    const expected = publishImpactSchema.safeParse(log?.result?.impact);
    const digests = publishImpactPageDigestsSchema.safeParse(log?.result?.impactPageDigests);
    const raw = JSON.parse(log?.request?.payload ?? 'null');
    const preview = raw?.staged
      ? stagedPublishPayloadSchema.safeParse(raw)
      : publishPayloadSchema.safeParse(raw);
    if (
      log?.result?.status !== 'done' ||
      !expected.success ||
      !digests.success ||
      expected.data.page !== 0 ||
      expected.data.approval.opId !== opId ||
      expected.data.approval.scope !== scope ||
      expected.data.partial?.kept === 0 ||
      !preview.success ||
      preview.data.impact !== 'inspect' ||
      preview.data.requester.id !== requesterId ||
      typeof log.result.impactTime !== 'number' ||
      !Number.isSafeInteger(log.result.impactTime)
    )
      throw new ConsumerOutputRejected('Generated impact changed. Review the publish again.');
    this.credits(this.git.writeBlob(json(log.request)), opId);
    if (digests.data.length !== publishImpactPages(expected.data.total))
      throw new Error('Inspection is missing page digests');
    for (const [page, digest] of digests.data.entries()) {
      const saved =
        page === 0
          ? expected.data
          : publishImpactSchema.parse(this.read(tree, publishImpactPagePath(opId, page)));
      if (
        !isPublishImpactPage(expected.data, page, saved) ||
        (await publishImpactRowsDigest(saved.rows)) !== digest
      )
        throw new Error('Inspection page mismatch');
    }
    return { now: log.result.impactTime, pageDigests: digests.data };
  }

  private impactDispositions(payload: PublishPayload, r: Receipt): PublishImpactDisposition[] {
    if (!r.held?.length && !r.inPlace?.refusals?.length) return [];
    const tree = this.git.tree(r.sourceCommit);
    const aliases = this.aliasesAt(tree);
    const kept = new Set(r.entries.map(({ hash }) => hash));
    const held = new Map(r.held?.map(({ hash, reason }) => [hash, reason]));
    const keptGlobals = new Set(r.inPlace?.globals);
    const refusedGlobals = new Map(r.inPlace?.refusals?.map(({ id, error }) => [id, error]));
    const rows: PublishImpactDisposition[] = [];
    for (const id of payload.hashes) {
      const hash = resolveAlias(id, aliases);
      const reason = held.get(hash);
      const row = {
        kind: 'tooltip' as const,
        id: String(id),
        name: this.partNames(tree, [hash]).slice(0, 160),
      };
      if (reason) rows.push({ ...row, disposition: 'held', reason });
      else if (kept.has(hash)) rows.push({ ...row, disposition: 'kept' });
      else throw new Error('Inspection is missing a selected tooltip');
    }
    if (payload.globals?.length) {
      const { saved, published } = inPlaceStores(this, tree);
      const names = new Map(
        [...published.store.entries, ...saved.entries].map(({ id, name }) => [id, name]),
      );
      for (const { id } of payload.globals) {
        const reason = refusedGlobals.get(id);
        const row = { kind: 'global' as const, id, name: (names.get(id) ?? id).slice(0, 160) };
        if (reason) rows.push({ ...row, disposition: 'held', reason });
        else if (keptGlobals.has(id)) rows.push({ ...row, disposition: 'kept' });
        else throw new Error('Inspection is missing a selected shared definition');
      }
    }
    return rows.sort((a, b) => Number(b.disposition === 'held') - Number(a.disposition === 'held'));
  }

  private async installedPublishConverter(tree: Tree) {
    const installed = tree[exportEnginePath];
    if (!installed || !tree[exportEnginePinPath])
      throw new ConsumerOutputRejected('Generated impact is unavailable for this publish target.');
    const encoded = Buffer.from(this.git.blob(installed)).toString('base64');
    return (await import(`data:text/javascript;base64,${encoded}`)) as {
      buildLegacy: typeof buildLegacy;
    };
  }

  private reviewedPairRewrites(
    tree: Tree,
    live: string,
    hashes: readonly number[],
    aliases: Aliases,
    tooltips: readonly Tooltip[],
  ) {
    const rewrites = composedEnhancedPairRewrites(this, tree, hashes, aliases, tooltips);
    return rewrites.length && this.publishHoldsAt(tree, live) ? rewrites : [];
  }

  private async provePairRewrites(
    live: string,
    bytes: string,
    pairs: readonly EnhancedPublishPair[],
  ) {
    try {
      const engine = await this.installedPublishConverter(this.git.tree(live));
      proveRewrittenEnhancedPairOutputs(
        engine.buildLegacy,
        JSON.parse(bytes) as LegacyInput,
        pairs,
      );
    } catch (error) {
      throw new ConsumerOutputRejected(error instanceof Error ? error.message : String(error));
    }
  }

  private async inspectPublishImpact(payload: PublishPayload, r: Receipt, bytes: string) {
    const tree = this.git.tree(r.liveParent);
    const disposition = this.impactDispositions(payload, r);
    const held = disposition.filter((row) => row.disposition === 'held').length;
    const partial = held ? { held, kept: disposition.length - held } : undefined;
    const rows: PublishImpact['rows'] = [...disposition];
    if (partial?.kept !== 0) {
      const engine = await this.installedPublishConverter(tree);
      const before = this.read<LegacyInput>(tree, 'liveDescriptions.json')!;
      const after = JSON.parse(bytes) as LegacyInput;
      const checkpoints = this.git.tree(r.sourceCommit);
      const scope = sha256(
        stableStringify([r.requestBlob, this.impactScope(payload, r, bytes, [])]),
      );
      const unsaved: UnsavedImpact = { started: this.options.now(), consumers: [] };
      for (const row of comparePublishImpact(
        engine.buildLegacy,
        before,
        after,
        new Set(r.entries.map(({ hash }) => hash)),
        (preset, compare, previouslyCompared) =>
          this.impactConsumer(r, checkpoints, scope, unsaved, preset, compare, previouslyCompared),
      ))
        rows.push(row);
    }
    const total = rows.length;
    const pageRows = Array.from({ length: publishImpactPages(total) }, (_, page) =>
      rows.slice(page * publishImpactPageSize, (page + 1) * publishImpactPageSize),
    );
    const pageDigests = await Promise.all(pageRows.map(publishImpactRowsDigest));
    const approval = {
      opId: payload.opId,
      scope: this.impactScope(payload, r, bytes, pageDigests),
    };
    const pages = pageRows.map((rows, page) =>
      publishImpactSchema.parse({
        approval,
        total,
        partial,
        page,
        rows,
      }),
    );
    return { pages, pageDigests };
  }

  private impactConsumer(
    r: Receipt,
    checkpoints: Tree,
    scope: string,
    unsaved: UnsavedImpact,
    preset: LegacyPreset,
    compare: () => ConsumerImpact,
    previouslyCompared: number,
  ): ConsumerImpact {
    const prefix = impactWorkPrefix(r.opId) + preset;
    const manifest = prefix + '.json';
    const cached = this.read<{ scope: string; compared: number; blobs: string[] }>(
      checkpoints,
      manifest,
    );
    // The projection scope covers the immutable LIVE parent and converter, frozen DATA inputs,
    // runtime, receipt disposition and projected bytes. Never resume a different projection.
    if (
      cached?.scope === scope &&
      Number.isSafeInteger(cached.compared) &&
      cached.compared >= 0 &&
      Array.isArray(cached.blobs) &&
      cached.blobs.every(
        (blob, i) => typeof blob === 'string' && checkpoints[prefix + '-' + i + '.json'] === blob,
      )
    ) {
      const rows: ConsumerImpact['rows'] = [];
      for (let i = 0; i < cached.blobs.length; i++) {
        const chunk = this.read<ConsumerImpact['rows']>(checkpoints, prefix + '-' + i + '.json');
        if (!Array.isArray(chunk) || chunk.length > impactComparisonChunkSize)
          throw new ConsumerOutputRejected('Invalid impact comparison checkpoint.');
        for (const row of chunk) rows.push(row);
      }
      return { rows, compared: cached.compared };
    }

    const result = compare();
    unsaved.consumers.push({ base: prefix, result });
    const due = this.options.now() - unsaved.started >= impactFirstCheckpointMs;
    if (!due && preset !== legacyPresets.at(-1)) return result;
    try {
      this.writeImpactCheckpoint(r.opId, r.requestBlob, (tree, path) => {
        // A short comparison ends with the request check alone.
        if (!due) return;
        const next = { ...tree };
        for (const { base, result: consumer } of unsaved.consumers) {
          const blobs: string[] = [];
          for (let start = 0; start < consumer.rows.length; start += impactComparisonChunkSize) {
            const blob = this.git.writeBlob(
              json(consumer.rows.slice(start, start + impactComparisonChunkSize)),
            );
            next[base + '-' + blobs.length + '.json'] = blob;
            blobs.push(blob);
          }
          next[base + '.json'] = this.git.writeBlob(
            json({ scope, compared: consumer.compared, blobs }),
          );
        }
        next[path] = this.git.writeBlob(
          json({
            scope,
            now: r.now,
            compared: previouslyCompared + result.compared,
            pages: 0,
            total: 0,
            request: this.read(tree, paths(r.opId).request),
          }),
        );
        return next;
      });
    } catch (cause) {
      throw new ImpactCheckpointFailure('Impact comparison checkpoint could not be saved', {
        cause,
      });
    }
    unsaved.consumers = [];
    return result;
  }

  private writeImpactCheckpoint(
    opId: string,
    requestBlob: string,
    update: (tree: Tree, path: string) => Tree | undefined,
  ) {
    const path = publishImpactProgressPath(opId);
    for (;;) {
      const head = this.head(this.options.dataBranch);
      const tree = this.git.tree(head);
      if (tree[paths(opId).log]) return;
      if (tree[paths(opId).request] !== requestBlob)
        throw new RefRace('Inspection request changed');
      const next = update(tree, path);
      if (!next) return;
      const commit = this.git.commit(
        head,
        next,
        `Checkpoint publish inspection ${opId}`,
        this.credits(requestBlob, opId),
      );
      try {
        this.git.cas(dataRef(this.options.dataBranch), head, commit);
        return;
      } catch (error) {
        if (!(error instanceof RefRace)) throw error;
      }
    }
  }

  private checkpointImpact(opId: string, requestBlob: string, now: number, pages: PublishImpact[]) {
    const groupSize = impactPageCheckpointSize;
    if (pages.length <= groupSize) return { impactPages: pages.slice(1) };
    const checkpointFiles: Record<string, string> = {};
    for (let start = 1; start < pages.length; start += groupSize) {
      const end = Math.min(start + groupSize, pages.length);
      const files = pages
        .slice(start, end)
        .map(
          (page) =>
            [publishImpactPagePath(opId, page.page), this.git.writeBlob(json(page))] as const,
        );
      Object.assign(checkpointFiles, Object.fromEntries(files));
      this.writeImpactCheckpoint(opId, requestBlob, (tree, path) => {
        const prior = this.read<{ scope: string; pages: number }>(tree, path);
        const scope = pages[0]!.approval.scope;
        if (
          prior?.scope === scope &&
          prior.pages >= end &&
          files.every(([name, blob]) => tree[name] === blob)
        )
          return;
        const progress = {
          scope,
          now,
          pages: end,
          total: pages.length,
          request: this.read(tree, paths(opId).request),
        };
        return {
          ...tree,
          ...Object.fromEntries(files),
          [path]: this.git.writeBlob(json(progress)),
        };
      });
    }
    return { checkpointFiles };
  }

  merge(parent: string, r: Receipt): { bytes: string; outcome: Receipt['outcome'] } {
    const tree = this.git.tree(parent);
    const live = this.read<{
      perks: Record<string, unknown>;
      databaseSettings: Record<string, unknown>;
      showcase?: LegacyInput['showcase'];
    }>(tree, 'liveDescriptions.json');
    if (!live?.perks || !live.databaseSettings) throw new Error('Invalid live file');
    const entries = structuredClone(r.exported);
    const sample = r.entries.find(({ hash }) => hash === showcaseTooltipHash);
    const ordinaryEntries = sample
      ? r.entries.filter(({ hash }) => hash !== showcaseTooltipHash)
      : r.entries;
    const showcase =
      sample && projectShowcase(tooltipSchema.parse(JSON.parse(this.git.blob(sample.tooltipBlob))));
    if (!r.translations)
      stampUploads(entries, new Set(r.changed), live.perks, r.now, r.requester.login);
    let perks: Record<string, unknown>;
    let hasMoves: boolean;
    try {
      const sourceTree = this.git.tree(r.sourceCommit);
      if (
        !r.translations &&
        sourceTree[aliasGroupsPath] &&
        r.generatorSha !== this.options.generatorSha
      )
        throw new Error('Generator revision differs from frozen alias-group receipt');
      // Only a removal has an entry without an export, or with a refill of its published text.
      const stored = this.movesAt(sourceTree);
      const projectsDormant = pinProjectsDormantAssociations(
        this.read(sourceTree, '.publisher/PIN'),
      );
      const referenceDocuments = projectsDormant
        ? ordinaryEntries.map(({ tooltipBlob }) =>
            tooltipSchema.parse(JSON.parse(this.git.blob(tooltipBlob))),
          )
        : undefined;
      const moves = this.movesWithDerived(
        sourceTree,
        ordinaryEntries
          .filter(
            ({ hash }) =>
              (!Object.hasOwn(r.exported, hash) || r.inPlace?.refills.includes(hash)) &&
              !isMovedInactive(hash, stored),
          )
          .map(({ tooltipBlob }) => tooltipSchema.parse(JSON.parse(this.git.blob(tooltipBlob)))),
      );
      hasMoves = !!r.translations || Object.keys(moves).length > 0;
      const base = r.inPlace ? { ...live.perks } : live.perks;
      for (const hash of r.inPlace?.refills ?? []) {
        base[hash] = entries[hash];
        delete entries[hash];
      }
      perks = r.translations
        ? { ...live.perks, ...entries }
        : r.inPlace && !ordinaryEntries.length
          ? base
          : this.mergePublicationPerks(
              sourceTree,
              base,
              entries,
              ordinaryEntries.map(({ hash }) => hash),
              moves,
              live.perks,
              referenceDocuments,
            );
      const openedReferences = Boolean(
        referenceDocuments?.length &&
        this.projectPublishedAssociations(
          sourceTree,
          parent,
          live.perks as LegacyInput['perks'],
          perks as LegacyInput['perks'],
          referenceDocuments,
        ),
      );
      // A held reference change stamps once it changes the published references of the merged row.
      const pin = this.read<{ capabilities?: unknown }>(sourceTree, '.publisher/PIN');
      if (
        referenceDocuments &&
        !r.translations &&
        Array.isArray(pin?.capabilities) &&
        pin.capabilities.includes(referenceUploadStampCapability)
      ) {
        const changed = new Set(r.changed);
        for (const [index, document] of referenceDocuments.entries()) {
          const { hash, digest } = ordinaryEntries[index]!;
          const old = (live.perks as LegacyInput['perks'])[hash];
          const next = (perks as LegacyInput['perks'])[hash];
          if (
            !changed.has(hash) &&
            old &&
            'editor' in old &&
            next &&
            'editor' in next &&
            !sameAssociations(old.associated ?? [], next.associated ?? []) &&
            this.heldReferences(sourceTree, document, digest)
          )
            perks[hash] = { ...next, lastUpload: r.now, uploadedBy: r.requester.login };
        }
      }
      if (openedReferences || hasTypedAssociations(perks))
        requireDormantAssociationsEngine(this.git, tree);
      hasMoves ||= openedReferences;
    } catch (error) {
      throw new ConsumerOutputRejected(String(error));
    }
    const merged = { ...live, perks, ...(showcase && { showcase }) };
    const bytes =
      r.translations && !Object.keys(entries).length
        ? this.git.blob(tree[translationLivePath])
        : json(merged);
    if (
      bytes.includes(enhancedArrowMarkup) &&
      (!merged.showcase?.text.includes(enhancedArrowMarkup) ||
        json(perks).includes(enhancedArrowMarkup))
    )
      requireEnhancedEngine(this.git, tree);
    if (usesEnhancedOriginVariant(perks)) this.requireEnhancedOriginEngine(tree);
    if (usesElementTags(perks))
      try {
        requireElementTagsEngine(this.git, tree);
      } catch (error) {
        throw new MissingEngine(error instanceof Error ? error.message : String(error));
      }
    if (
      bytes.includes('{{') &&
      Object.values(perks as LegacyInput['perks']).some(
        (row) =>
          'editor' in row &&
          Object.values(row.editor).some(
            (cell) => cell?.main.includes('{{') || cell?.secondary.includes('{{'),
          ),
      ) &&
      !this.publishHoldsAt(this.git.tree(r.sourceCommit), parent)
    )
      throw new ConsumerOutputRejected(baseEnhancedPublishMessage);
    if (
      isProductionPublishTarget(this.options.repo, this.options.liveBranch) &&
      Object.values(perks as LegacyInput['perks']).some(
        (row) => 'editor' in row && isHeldSetBonus({}, row),
      ) &&
      this.publishHoldsAt(this.git.tree(r.sourceCommit), parent) !== 'production'
    )
      throw new ConsumerOutputRejected(setBonusHoldMessage);
    const { publisherSha, publisherDigest } = this.options;
    const pin = JSON.stringify([publisherSha, publisherDigest]);
    const presets = hasMoves
      ? [...deployedLegacyPresets, 'clarityV2' as const]
      : deployedLegacyPresets;
    const checkKey = createHash('sha256')
      .update(JSON.stringify([parent, pin, presets]))
      .update(bytes)
      .digest('hex');
    // Compare actual converter results for both snapshots. Only a previous result for this
    // exact parent and preset can stand in for the before conversion.
    if (this.checkedOutput?.key !== checkKey) {
      const candidate = this.candidateOutput;
      const before =
        candidate?.commit === parent && candidate.pin === pin ? candidate.after : undefined;
      const after = new Map<LegacyPreset, Set<string>>();
      for (const preset of presets) {
        const emptyRows = (input: unknown, identical?: string[]) => {
          try {
            const rows = JSON.parse(
              new TextDecoder().decode(buildLegacy(input as LegacyInput, preset, { identical })),
            ) as Record<string, { descriptions?: Record<string, unknown>; aliasOf?: number }>;
            return new Set(
              Object.entries(rows).flatMap(([hash, row]) =>
                row.aliasOf === undefined && Object.keys(row.descriptions ?? {}).length === 0
                  ? [hash]
                  : [],
              ),
            );
          } catch (error) {
            throw new ConsumerOutputRejected(`${preset} conversion failed: ${String(error)}`);
          }
        };
        let afterEmpty: Set<string>;
        try {
          afterEmpty = emptyRows(merged);
        } catch (error) {
          // The live file may already have this error: then no proposal caused it.
          if (!before?.has(preset)) emptyRows(live);
          throw new ProposalOutputRejected(error instanceof Error ? error.message : String(error));
        }
        // Of the old file, only the rows that are empty now matter, and what a pointer shows.
        const rows = (live as LegacyInput).perks;
        const needed = new Set(
          [...afterEmpty].flatMap((hash) => [
            hash,
            String((rows[hash] as { aliasOf?: number })?.aliasOf),
          ]),
        );
        const beforeEmpty =
          before?.get(preset) ??
          emptyRows(
            live,
            Object.keys(rows).filter((hash) => !needed.has(hash)),
          );
        for (const hash of afterEmpty) {
          if (!beforeEmpty.has(hash))
            throw new TextlessConsumerOutput(
              `${preset} tooltip ${hash} has no descriptions; nothing published`,
            );
        }
        after.set(preset, afterEmpty);
      }
      this.checkedOutput = { key: checkKey, after };
    }
    return {
      bytes,
      outcome:
        bytes === this.git.blob(tree['liveDescriptions.json']) &&
        !Object.keys(r.translations?.data ?? {}).length
          ? 'unchanged'
          : 'published',
    };
  }
  buildCandidate(parent: string, receipt: Receipt) {
    const { bytes, outcome } = this.merge(parent, receipt);
    const after = this.checkedOutput?.after;
    const r = { ...receipt, liveParent: parent, outcome };
    const tree = {
      ...this.git.tree(parent),
      'liveDescriptions.json': this.git.writeBlob(bytes),
      [paths(r.opId).receipt]: this.git.writeBlob(json(r)),
    };
    const candidate = this.git.commit(
      parent,
      tree,
      `Publish ${r.opId}`,
      this.credits(r.requestBlob, r.opId),
    );
    if (after) {
      const { publisherSha, publisherDigest } = this.options;
      this.candidateOutput = {
        commit: candidate,
        pin: JSON.stringify([publisherSha, publisherDigest]),
        after,
      };
    }
    return candidate;
  }

  private requireEnhancedOriginEngine(tree: Tree) {
    const record = tree[exportEngineCapabilitiesPath];
    if (
      !engineSupportsEnhancedOriginVariant(
        record ? this.git.blob(record) : undefined,
        tree[exportEnginePath],
        tree[exportEnginePinPath],
      )
    )
      throw new MissingEngine(missingEnhancedOriginEngineCapability);
  }

  private verifyEnhancedOriginCandidate(receipt: Receipt, candidate: string) {
    const tree = this.git.tree(candidate);
    const output = this.read<LegacyInput>(tree, 'liveDescriptions.json');
    if (!output || !usesEnhancedOriginVariant(output.perks)) return;
    const parents = this.git.commitParents(candidate);
    if (parents.length !== 1 || parents[0] !== receipt.liveParent)
      throw new ConsumerOutputRejected('Enhanced origin candidate does not match its LIVE parent.');
    this.requireEnhancedOriginEngine(this.git.tree(receipt.liveParent));
    this.requireEnhancedOriginEngine(tree);
  }
  private sourceAdvance(source: string, head: string, tree: Tree, opId: string, batch = false) {
    if (!this.git.ancestor(source, head)) return 'blocked';
    const reviewed = this.git.tree(source);
    const reviewedModes = this.git.treeModes?.(source);
    const currentModes = this.git.treeModes?.(head);
    // The commit writer reconstructs directories from tracked leaves. An explicit empty
    // subtree has its own Git identity and cannot be carried forward by that writer.
    if (
      Object.keys(reviewedModes ?? {}).some((path) => !Object.hasOwn(reviewed, path)) ||
      Object.keys(currentModes ?? {}).some((path) => !Object.hasOwn(tree, path))
    )
      return 'blocked';
    const regular = (modes: Record<string, string> | undefined, path: string) =>
      !modes || modes[path] === '100644';
    let peerWrites: Map<string, string | null> | undefined;
    const scopedRecord = (path: string) => {
      if (
        !/^(?:live\/(?:pushed\.json|translation-roots\.json|tooltips\/\d+\.json)|publish\/requests\/[^/]+\.json)$/.test(
          path,
        )
      )
        return false;
      if (!peerWrites) {
        peerWrites = new Map();
        const live = this.head(this.options.liveBranch);
        for (const name of Object.keys(tree)) {
          const id = /^publish\/log\/\d{4}-\d{2}\/([0-7][0-9A-HJKMNP-TV-Z]{25})\.json$/.exec(
            name,
          )?.[1];
          if (!id || id === opId || reviewed[name] || paths(id).log !== name) continue;
          const record = this.read<{
            liveCommit?: string;
            candidateCommit?: string;
            intentDigest?: string;
          }>(tree, name);
          const candidate = record?.candidateCommit;
          if (
            !candidate ||
            !/^[a-f0-9]{40}$/.test(candidate) ||
            record.liveCommit !== candidate ||
            !this.git.ancestor(candidate, live)
          )
            continue;
          const peer = this.receipt(candidate, id);
          if (!peer?.translations || peer.opId !== id || peer.intentDigest !== record.intentDigest)
            continue;
          const requested = paths(id).request;
          if (reviewed[requested] && reviewed[requested] !== peer.requestBlob) continue;
          if (this.git.tree(peer.sourceCommit)[requested] !== peer.requestBlob) continue;
          peerWrites.set(requested, null);
          for (const [key, oid] of Object.entries(peer.translations.data))
            if (tree[key] === oid) peerWrites.set(key, oid);
          if (candidate === live && tree[translationRootsPath]) {
            const index = this.read<{ liveCommit: string; destination: string }>(
              tree,
              translationRootsPath,
            );
            if (index?.liveCommit === live && index.destination === this.options.liveBranch)
              peerWrites.set(translationRootsPath, tree[translationRootsPath]);
          }
        }
      }
      return peerWrites.has(path) && peerWrites.get(path) === (tree[path] ?? null);
    };
    // The Worker takes back the waiting request of a scheduled batch in two ways only:
    // 1. Unschedule, Cancel, and a new time (apps/worker/src/schedule/lifecycle.ts and admission.ts)
    //    record it as cancelled in the same commit.
    // 2. A save into the batch (admission.ts) writes no log. It keeps the operation, and moves the
    //    signed request unchanged into the batch's folder.
    // A missing or unreadable file fits neither: it refuses this publish. Only this check is that
    // lenient: invalid JSON in a batch file still fails the run in the steps that read every batch.
    const withdrawnBatch = (path: string) => {
      const id = /^publish\/requests\/([^/]+)\.json$/.exec(path)?.[1];
      if (!id || id === opId || tree[path] || !publishOpIdSchema.safeParse(id).success)
        return false;
      const parsed = (text: string | undefined): unknown => {
        try {
          return JSON.parse(text ?? '');
        } catch {
          return undefined;
        }
      };
      const file = (from: Tree, name: string) =>
        parsed(from[name] ? this.git.blob(from[name]) : undefined);
      const request = file(reviewed, path) as { payload?: string } | undefined;
      const intent = batchPublishPayloadSchema.safeParse(parsed(request?.payload)).data;
      if (intent?.opId !== id) return false;
      const same = (value: unknown) =>
        value !== undefined && stableStringify(value) === stableStringify(request);
      const { log } = paths(id);
      if (reviewed[log]) return false;
      if (tree[log]) {
        const record = file(tree, log) as
          | {
              request?: unknown;
              candidateCommit?: string | null;
              liveCommit?: string | null;
              result?: { status?: string };
            }
          | undefined;
        return (
          record?.result?.status === 'cancelled' &&
          !record.candidateCommit &&
          !record.liveCommit &&
          same(record.request)
        );
      }
      const kept = batchSchema.safeParse(file(tree, schedulePaths.batch(intent.batchId))).data;
      return (
        kept?.opId === id &&
        ['preparing', 'needs_attention'].includes(kept.status) &&
        same(file(tree, scheduleIntentPaths.publication(intent.batchId)))
      );
    };
    let rebuild = false;
    const acceptChange = (path: string) => {
      if (
        (Object.hasOwn(reviewed, path) && !regular(reviewedModes, path)) ||
        (Object.hasOwn(tree, path) && !regular(currentModes, path))
      )
        return false;
      // A concurrent staged Current save consumes its kick with the staged parts.
      if (batch && !tree[path]) {
        const staged = /^publish\/kicks\/current-save-([^/]+)\.json$/.exec(path)?.[1];
        if (
          staged &&
          publishOpIdSchema.safeParse(staged).success &&
          reviewed[currentSaveStagePaths.record(staged)]
        )
          return true;
      }
      const localized = /^(?:glossary|snippets)\/([^/]+)\.json$/.exec(path)?.[1];
      if (
        path === marksPath ||
        (localized !== 'en' && langSchema.safeParse(localized).success) ||
        /^exports\/projects\/[a-z0-9][a-z0-9-]*\.json$/.test(path) ||
        // Account publish indexes: admissions and RECORDs of other whole-selection publishes.
        /^publish\/accounts\/[1-9]\d*\.json$/.test(path) ||
        /^publish\/impact-progress\/\d{4}-\d{2}\/[0-7][0-9A-HJKMNP-TV-Z]{25}\.json$/.test(path) ||
        /^publish\/impact-work\/\d{4}-\d{2}\/[0-7][0-9A-HJKMNP-TV-Z]{25}\/[a-zA-Z0-9-]+\.json$/.test(
          path,
        ) ||
        /^current-saves\/(?:[0-7][0-9A-HJKMNP-TV-Z]{25}\/(?:\d+|request|conflicts)|requesters\/\d+)\.json$/.test(
          path,
        )
      )
        return true;
      if (
        /^tooltips\/(?:0|[1-9]\d*)\.json$/.test(path) ||
        /^globals\/(?:layout\.json$|sync\.json$|catalog\.json$|(?:entries|causes|intents|names|projections|pages|proofs|retries)\/)/.test(
          path,
        ) ||
        (reviewed[globalsInPlacePath] &&
          path === globalsReleasePaths.published(this.options.liveBranch)) ||
        path.startsWith('schedule/') ||
        [snippetsPath, inactiveMovesPath, aliasGroupsPath, sandboxPointersPath].includes(path)
      ) {
        rebuild = true;
        return true;
      }
      if (scopedRecord(path) || withdrawnBatch(path)) {
        rebuild = true;
        return true;
      }
      // A signed scheduled request can revalidate its whole plan against the new head.
      // Keep the same bookkeeping classification and never bypass the Git mode checks.
      if (batch) rebuild = true;
      return batch;
    };

    for (const [path, oid] of Object.entries(reviewed)) {
      if (!Object.hasOwn(tree, path)) {
        if (!acceptChange(path)) return 'blocked';
      } else {
        if (
          currentModes &&
          (!Object.hasOwn(currentModes, path) || currentModes[path] !== reviewedModes?.[path])
        )
          return 'blocked';
        if (tree[path] !== oid && !acceptChange(path)) return 'blocked';
      }
    }
    for (const path of Object.keys(tree)) {
      if (Object.hasOwn(reviewed, path)) continue;
      if (!regular(currentModes, path)) return 'blocked';
      const request = /^publish\/requests\/([^/]+)\.json$/.exec(path)?.[1];
      const kick = /^publish\/kicks\/(?:batch-)?([^/]+)-[0-9]+\.json$/.exec(path)?.[1];
      const saveKick = /^publish\/kicks\/current-save-([^/]+)\.json$/.exec(path)?.[1];
      const log = /^publish\/log\/([^/]+)\/([^/.]+)(?:\.dup-[0-9]+)?\.json$/.exec(path);
      const impact =
        /^publish\/impact\/(\d{4}-\d{2})\/([0-7][0-9A-HJKMNP-TV-Z]{25})-([1-9]\d*)\.json$/.exec(
          path,
        );
      const selection =
        /^publish\/selection\/[1-9]\d*\/([0-7][0-9A-HJKMNP-TV-Z]{25})\/\d+\.json$/.exec(path);
      const queueAddition =
        (request !== opId && publishOpIdSchema.safeParse(request).success) ||
        (selection && selection[1] !== opId) ||
        publishOpIdSchema.safeParse(kick).success ||
        publishOpIdSchema.safeParse(saveKick).success ||
        /^publish\/kicks\/due-[0-9]{12}-[0-9]+\.json$/.test(path) ||
        (log &&
          log[2] !== opId &&
          publishOpIdSchema.safeParse(log[2]).success &&
          log[1] === publishMonth(log[2])) ||
        (impact &&
          impact[2] !== opId &&
          impact[1] === publishMonth(impact[2]) &&
          (tree[paths(impact[2]).log] || tree[publishImpactProgressPath(impact[2])]) &&
          !reviewed[paths(impact[2]).log]);
      if (!queueAddition && !acceptChange(path)) return 'blocked';
    }
    return rebuild ? 'rebuild' : 'bookkeeping';
  }
  private assertRequestedDigests(
    entries: Entry[],
    hashes: number[],
    expected: (hash: number) => string | undefined,
    aliases: Aliases,
  ) {
    const markers = new Map(entries.map(({ hash, digest }) => [hash, digest]));
    if (markers.size !== entries.length)
      throw new ConsumerOutputRejected('Publication has duplicate markers');
    for (const hash of hashes) {
      const digest = expected(hash);
      if (!digest || markers.get(resolveAlias(hash, aliases)) !== digest)
        throw new ConsumerOutputRejected(
          `Tooltip ${hash} would publish a different revision than requested. Review the changes again.`,
        );
    }
  }
  /**
   * The rows a whole-selection request holds at `tree` (selection.ts), with the reviewed digest
   * computed exactly as the ordinary path below compares it.
   */
  private async wholeSelectionHeld(
    tree: Tree,
    payload: PublishPayload,
    aliases: Aliases,
    live: string,
    publisher: Publisher = this,
    checkInstalledPin = true,
  ) {
    const stored = this.movesAt(tree);
    const documents = [
      ...new Set(payload.hashes.map((hash) => resolveAlias(hash, aliases))),
    ].flatMap((hash) => {
      const parsed = tooltipSchema.safeParse(this.read<unknown>(tree, `tooltips/${hash}.json`));
      return parsed.success && parsed.data.hash === hash ? [parsed.data] : [];
    });
    const moves = publisher.movesWithDerived(tree, documents);
    const liveInput = liveGlobalsInput(this, live);
    const associationParent = pinProjectsDormantAssociations(this.read(tree, '.publisher/PIN'))
      ? liveInput
      : undefined;
    const holds = publisher.publishHoldsAt(tree, live);
    return heldRows(
      {
        reader: this,
        tree,
        aliases,
        stored,
        moves,
        facts: publisher.options.facts,
        perks: liveInput.perks,
        listPaused: () => publisher.removedPerks(tree, stored).paused,
        orphans: (removals) =>
          publisher.orphanedPointers(liveInput.perks, aliases, moves, removals),
        departedMains: publisher.departedMains(tree, liveInput.perks, moves),
        waiting: waitingRows(aliases, liveInput.perks),
        isPointer: (hash) => 'aliasOf' in (liveInput.perks[hash] ?? {}),
        translationAge: !!activeGlobalsFence(this, tree)?.translationAge,
        testNativeBaseEnhanced: !!holds,
        setBonusesReleased: holds === 'production',
        ...(associationParent && {
          checkAssociations: (document: Tooltip) =>
            publisher.checkAssociatedDescriptions(tree, [document], aliases, associationParent),
          publishedAssociations: (hash: number) => {
            const row = associationParent.perks[hash];
            return row && 'editor' in row ? (row.associated ?? []).map(associationHash) : [];
          },
        }),
        digest: async (document, hash) => {
          const digest = await inactivePublishableHash(document, aliases, moves);
          return this.reviewedEntries(
            tree,
            [{ hash, digest, tooltipBlob: '' }],
            [document],
            moves,
          )[0]!.digest;
        },
        // checkAndExport's shared-text check, one document at a time.
        inPlace: (kept, documents) => {
          const refused = new Map<number, string>();
          let options: ReturnType<typeof authoredInPlaceOptions>;
          try {
            const inPlace = publisher.inPlaceOptions(
              tree,
              {
                ...payload,
                hashes: payload.hashes.filter((hash) => kept.includes(resolveAlias(hash, aliases))),
              },
              live,
              checkInstalledPin,
              { documents, aliases, moves, now: this.options.now() },
            );
            for (const [hash, issue] of inPlace.age?.issues ?? []) refused.set(hash, issue);
            const selected = selectedInactiveMoves(moves, kept, aliases);
            options = authoredInPlaceOptions(
              publisher,
              tree,
              inPlace.live,
              inPlace,
              documents.filter(
                ({ hash }) => hash !== showcaseTooltipHash && !isMovedInactive(hash, selected),
              ),
              activeAliases(aliases, selected),
            );
          } catch {
            return refused; // Not one row's fault: the publication itself decides.
          }
          for (const document of documents.filter(({ hash }) => hash !== showcaseTooltipHash))
            try {
              assertInPlaceDocuments([document], options);
            } catch (error) {
              refused.set(document.hash, error instanceof Error ? error.message : String(error));
            }
          return refused;
        },
      },
      payload,
    );
  }
  private async verifyReceiptDigests(receipt: Receipt, candidate?: string) {
    if (!receipt.inPlace || receipt.globals)
      throw new ConsumerOutputRejected(
        'Use the pre-migration publisher to recover a legacy receipt.',
      );
    const frozen = this.git.tree(receipt.sourceCommit);
    if (
      this.read<{ sourceSha: string }>(frozen, '.publisher/PIN')?.sourceSha !== receipt.publisherSha
    )
      throw new ConsumerOutputRejected('Receipt does not match its frozen publisher PIN');
    const verified = await this.verifyRequest(receipt.requestBlob, receipt.opId, frozen);
    if (verified.kind === 'push' && verified.impact) {
      if (verified.impact === 'inspect')
        throw new ConsumerOutputRejected('An impact inspection cannot publish.');
      const preview = await this.impactPreview(frozen, verified);
      const blob = candidate && this.git.tree(candidate)['liveDescriptions.json'];
      if (
        !preview ||
        preview.now !== receipt.now ||
        !blob ||
        verified.impact.scope !==
          this.impactScope(verified, receipt, this.git.blob(blob), preview.pageDigests)
      )
        throw new ConsumerOutputRejected('Generated impact changed. Review the publish again.');
    }
    const options =
      receipt.generatorSha === this.options.generatorSha
        ? this.options
        : this.read<Options>(frozen, '.publisher/config.json');
    if (options?.generatorSha !== receipt.generatorSha)
      throw new ConsumerOutputRejected(
        'Missing pinned generator facts for the publication receipt',
      );
    const verifier =
      options === this.options
        ? this
        : new Publisher(this.git, {
            ...this.options,
            generatorSha: options.generatorSha,
            aliases: options.aliases,
            facts: options.facts,
            aliasFacts: options.aliasFacts,
            sandboxConflicts: options.sandboxConflicts,
          });
    const aliases = this.aliasesAt(frozen, options);
    this.refuseShowcaseAlias(verified.hashes, aliases);
    const pairError = splitEnhancedPair(this, frozen, verified.hashes, aliases);
    if (pairError) throw new ConsumerOutputRejected(pairError.message);
    // A whole selection publishes what it did not hold: derive the held rows again at the frozen
    // source and check the receipt against the rest.
    let signed = verified;
    if (verified.kind === 'push' && verified.selection === 'whole') {
      const held = await this.wholeSelectionHeld(
        frozen,
        verified,
        aliases,
        receipt.liveParent,
        verifier,
        false,
      );
      if (!sameHeld(held, receipt.held))
        throw new ConsumerOutputRejected('Receipt held rows differ from the signed selection');
      signed = keptPayload(verified, held, aliases);
    } else if (receipt.held !== undefined)
      throw new ConsumerOutputRejected('Only a whole-selection receipt holds rows');
    const pushed = pushedSchema.parse(this.read(frozen, 'live/pushed.json'));
    if (
      signed.intentDigest !== receipt.intentDigest ||
      stableStringify(signed.requester) !== stableStringify(receipt.requester)
    )
      throw new ConsumerOutputRejected('Receipt does not match the signed publication intent');
    if (
      receipt.entries.length !==
      new Set(signed.hashes.map((hash) => resolveAlias(hash, aliases))).size
    )
      throw new ConsumerOutputRejected('Receipt does not match the requested rows');
    let documents: Tooltip[];
    let moves: InactiveMoves;
    try {
      documents = receipt.entries.map(({ tooltipBlob }) =>
        tooltipSchema.parse(JSON.parse(this.git.blob(tooltipBlob))),
      );
      moves =
        signed.kind === 'push'
          ? verifier.movesWithDerived(frozen, documents)
          : this.movesAt(frozen);
    } catch (error) {
      throw new ConsumerOutputRejected(String(error));
    }
    const rewrites =
      signed.kind === 'push'
        ? this.reviewedPairRewrites(frozen, receipt.liveParent, signed.hashes, aliases, documents)
        : [];
    const composedPairError = splitEnhancedPair(
      this,
      frozen,
      signed.hashes,
      aliases,
      documents,
      rewrites,
    );
    if (composedPairError) throw new ConsumerOutputRejected(composedPairError.message);
    if (signed.kind === 'push') {
      this.assertRequestedDigests(
        this.reviewedEntries(frozen, receipt.entries, documents, moves),
        signed.hashes,
        (hash) => signed.expected[hash],
        aliases,
      );
    } else {
      const members = batchMembers(this, frozen, signed.batchId);
      if (
        signed.batchId !== receipt.batchId ||
        signed.contentRevision !== receipt.contentRevision ||
        stableStringify(members.map(({ hash }) => hash)) !== stableStringify(signed.hashes) ||
        (await approvedDigest(members)) !== signed.approvedDigest
      )
        throw new ConsumerOutputRejected('Batch receipt differs from the signed request');
      const expected = new Map<number, string>();
      const entries = new Map(receipt.entries.map((entry) => [entry.hash, entry]));
      for (const member of members) {
        const { hash } = member;
        const document = (prefix: string) => {
          const raw = this.read<unknown>(frozen, `${prefix}/${hash}.json`);
          return raw === undefined ? null : tooltipSchema.parse(raw);
        };
        const composed = this.composeMember(
          member,
          document('live/tooltips'),
          document('tooltips'),
          pushed[hash] !== undefined,
          receipt.inPlace.age?.at,
        );
        if (
          composed.status === 'stale' ||
          this.git.writeBlob(json(composed.tooltip)) !== entries.get(hash)?.tooltipBlob
        )
          throw new ConsumerOutputRejected(
            `Tooltip ${hash} differs from the approved batch composition`,
          );
        expected.set(hash, await inactivePublishableHash(composed.tooltip, aliases, moves));
      }
      this.assertRequestedDigests(
        receipt.entries,
        signed.hashes,
        (hash) => expected.get(hash),
        aliases,
      );
    }
    // Recovery verifies the frozen bytes independently of the receipt's claimed markers.
    try {
      for (const [index, entry] of receipt.entries.entries()) {
        const document = documents[index]!;
        if (
          document.hash !== entry.hash ||
          (await inactivePublishableHash(document, aliases, moves)) !== entry.digest
        )
          throw new Error(`Tooltip ${entry.hash} does not match its receipt marker`);
        if (signed.kind === 'push') {
          const source =
            this.read<unknown>(frozen, `tooltips/${entry.hash}.json`) ??
            (isMovedInactive(entry.hash, moves)
              ? { hash: entry.hash, text: {}, associated: [] }
              : undefined);
          if (stableStringify(document) !== stableStringify(tooltipSchema.parse(source)))
            throw new Error(`Tooltip ${entry.hash} does not match the frozen source snapshot`);
        }
      }
      const inPlace = verifier.inPlaceOptions(frozen, signed, receipt.liveParent, false, {
        documents,
        aliases,
        moves,
        now: receipt.inPlace?.age?.at ?? receipt.now,
      });
      if (inPlace.age?.issues.size) throw new Error([...inPlace.age.issues.values()][0]);
      const neutral = neutralRenameHashes(this, frozen, receipt.entries, inPlace.rewritten);
      const publishable = releasedDocuments(
        inPlace,
        documents.filter(({ hash }) => hash !== showcaseTooltipHash && !neutral?.has(hash)),
      );
      const selected = selectedInactiveMoves(
        moves,
        publishable.map(({ hash }) => hash),
        aliases,
      );
      const active = publishable.filter(({ hash }) => !isMovedInactive(hash, selected));
      if (
        !inPlace.setBonusesReleased &&
        active.some((tooltip) => isHeldSetBonus(tooltip, verifier.options.facts[tooltip.hash]))
      )
        throw new Error(setBonusHoldMessage);
      const globalsInPlace = authoredInPlaceOptions(
        verifier,
        frozen,
        inPlace.live,
        inPlace,
        active,
        activeAliases(aliases, selected),
        inPlace.testNativeBaseEnhanced,
      );
      assertInPlaceDocuments(active, globalsInPlace);
      if (signed.kind === 'batch') assertScheduledGlobalNames(active, inPlace);
      const exported = exportWithInactiveMoves(
        publishable,
        receipt.now,
        verifier.options.facts,
        aliases,
        selected,
        { globalsInPlace, testNativeBaseEnhanced: inPlace.testNativeBaseEnhanced },
      );
      if (publishable.length) {
        refillImportedTooltips(
          verifier,
          frozen,
          inPlace,
          active,
          activeAliases(aliases, selected),
          exported,
        );
        provePublication(
          verifier,
          frozen,
          inPlace.live,
          publishable,
          aliases,
          selected,
          receipt.now,
          exported,
          globalsInPlace,
          inPlace.testNativeBaseEnhanced,
        );
      }
      const output = this.publicationOutput(inPlace, exported);
      if (
        stableStringify(output.exported) !== stableStringify(receipt.exported) ||
        stableStringify(output.inPlace) !== stableStringify(receipt.inPlace) ||
        stableStringify(
          await verifier.uploadStampHashes(
            frozen,
            receipt.entries,
            documents,
            inPlace.baseline,
            output.exported,
            (tooltip) => inactivePublishableHash(tooltip, aliases, moves),
            neutral,
          ),
        ) !== stableStringify(receipt.changed)
      )
        throw new Error('Publication receipt export or upload markers differ from its snapshots');
      if (rewrites.length || documents.some(({ hash }) => hash === showcaseTooltipHash)) {
        const merged = verifier.merge(receipt.liveParent, receipt).bytes;
        const stored = candidate && this.git.tree(candidate)['liveDescriptions.json'];
        if (!stored || this.git.blob(stored) !== merged)
          throw new Error(
            rewrites.length
              ? 'Stored candidate differs from its reviewed enhanced pair'
              : 'Stored candidate differs from its reviewed Feature showcase',
          );
        if (rewrites.length) await verifier.provePairRewrites(receipt.liveParent, merged, rewrites);
      }
      return inPlace;
    } catch (error) {
      throw new ConsumerOutputRejected(String(error));
    }
  }
  private async translationReceipt(
    blob: string,
    source: string,
    live: string,
    payload: TranslationPublishPayload,
    now = this.options.now(),
    deadline?: number,
  ): Promise<Receipt> {
    const timeout = deadline === undefined ? undefined : Math.floor(deadline - performance.now());
    if (timeout !== undefined && timeout <= 0)
      throw translationCheckRefusal(payload.rows, 'review-changed');
    const plan = this.translationWork
      ? await this.translationWork.plan(this.git, this.options, source, live, payload, timeout)
      : await planTranslations(this, this.git.tree(source), live, payload, timeout);
    return {
      opId: payload.opId,
      requestBlob: blob,
      sourceCommit: source,
      liveParent: live,
      now,
      publisherSha: this.options.publisherSha,
      generatorSha: this.options.generatorSha,
      ...(this.options.verifierDigest ? { verifierSha256: this.options.verifierDigest } : {}),
      outcome: plan.changed ? 'published' : 'unchanged',
      entries: [],
      exported: plan.exported,
      changed: [],
      requester: payload.requester,
      intentDigest: payload.intentDigest,
      translations: {
        rows: plan.rows,
        runUrl: this.options.runUrl,
        data: Object.fromEntries(
          [...plan.data].map(([path, bytes]) => [path, this.git.writeBlob(bytes)]),
        ),
      },
    };
  }

  async verifyTranslationReceipt(receipt: Receipt, candidate: string, deadline?: number) {
    const parents = this.git.commitParents(candidate);
    if (parents.length !== 1 || parents[0] !== receipt.liveParent)
      throw new ConsumerOutputRejected(
        'Translation receipt does not match its candidate LIVE parent.',
      );
    const frozen = this.git.tree(receipt.sourceCommit);
    if (frozen[paths(receipt.opId).request] !== receipt.requestBlob)
      throw new ConsumerOutputRejected(
        'Translation receipt request differs from its frozen source.',
      );
    requireGlobalsMode(this, frozen);
    const pin = this.read<{ sourceSha: string; sha256: string; verifierSha256?: string }>(
      frozen,
      '.publisher/PIN',
    );
    const config =
      receipt.generatorSha === this.options.generatorSha
        ? this.options
        : this.read<Options>(frozen, '.publisher/config.json');
    if (
      pin?.sourceSha !== receipt.publisherSha ||
      config?.generatorSha !== receipt.generatorSha ||
      (pin.verifierSha256 && pin.verifierSha256 !== receipt.verifierSha256)
    )
      throw new ConsumerOutputRejected('Translation receipt pins differ from its frozen source.');
    const verifier = new Publisher(
      this.git,
      {
        ...this.options,
        ...config,
        publisherSha: receipt.publisherSha,
        verifierDigest: receipt.verifierSha256,
        runUrl: receipt.translations!.runUrl,
      },
      this.translationWork,
    );
    const signed = await verifier.verifyRequest(
      receipt.requestBlob,
      receipt.opId,
      frozen,
      receipt.liveParent,
    );
    if (!isTranslationPublishPayload(signed))
      throw new ConsumerOutputRejected(
        'Translation receipt does not have a scoped signed request.',
      );
    const expected = await verifier.translationReceipt(
      receipt.requestBlob,
      receipt.sourceCommit,
      receipt.liveParent,
      signed,
      receipt.now,
      deadline,
    );
    if (stableStringify(expected) !== stableStringify(receipt))
      throw new ConsumerOutputRejected(
        'Translation receipt differs from the independently reconstructed publication.',
      );
    const parent = this.git.tree(receipt.liveParent);
    const input = liveGlobalsInput(this, receipt.liveParent);
    const bytes = Object.keys(expected.exported).length
      ? json({ ...input, perks: { ...input.perks, ...expected.exported } })
      : this.git.blob(parent[translationLivePath]);
    const allowed = new Map([
      [translationLivePath, this.git.writeBlob(bytes)],
      [paths(receipt.opId).receipt, this.git.writeBlob(json(expected))],
    ]);
    assertTranslationTree(parent, this.git.tree(candidate), allowed);
    this.assertTranslationModes(receipt.liveParent, candidate, allowed);
    return { input: JSON.parse(bytes) as LegacyInput, bytes, data: expected.translations!.data };
  }

  assertTranslationModes(
    parent: string,
    candidate: string,
    paths: ReadonlyMap<string, string | null>,
  ) {
    if (!this.git.treeModes) return;
    const regular = new Map(
      [...paths].map(([path, oid]) => [path, oid === null ? null : '100644']),
    );
    assertTranslationTree(this.git.treeModes(parent), this.git.treeModes(candidate), regular);
  }
  assertScopedRecordParent(receipt: Receipt, head: string, tree: Tree, candidate: string) {
    if (this.head(this.options.liveBranch) !== candidate)
      throw new RefRace('Cannot recover a translation RECORD over a changed publication.');
    if (head === receipt.sourceCommit) return;
    const frozen = this.git.tree(receipt.sourceCommit);
    const catalog = globalsReleasePaths.published(this.options.liveBranch);
    const publication = (snapshot: Tree) =>
      Object.fromEntries(
        Object.entries(snapshot).filter(
          ([path]) =>
            path === catalog || (path.startsWith('live/') && path !== translationRootsPath),
        ),
      );
    if (
      !this.git.ancestor(receipt.sourceCommit, head) ||
      tree[globalsInPlacePath] !== frozen[globalsInPlacePath] ||
      stableStringify(publication(frozen)) !== stableStringify(publication(tree))
    )
      throw new RefRace('Cannot recover a translation RECORD over a changed publication.');
  }

  /**
   * A whole-selection RECORD also updates the requester's account publish index (written with
   * the request by the Worker) in the same commit. Only a verified signed request names the
   * account, and only an entry already listed for this opId changes.
   */
  private recordAccountOutcome(
    tree: Tree,
    opId: string,
    blob: string,
    receipt: Receipt | undefined,
    result: { status: string; held?: HeldRow[]; enhancedPairRefusal?: true } | undefined,
  ) {
    let payload: PublishPayload | StagedPublishPayload | undefined;
    try {
      this.credits(blob, opId);
      const raw = JSON.parse((JSON.parse(this.git.blob(blob)) as { payload: string }).payload);
      payload = raw.staged
        ? stagedPublishPayloadSchema.parse(raw)
        : publishPayloadSchema.parse(raw);
    } catch {
      return;
    }
    if (
      !payload ||
      payload.impact === 'inspect' ||
      (!('staged' in payload) && payload.selection !== 'whole' && !result?.enhancedPairRefusal)
    )
      return;
    const path = publishAccountPath(payload.requester.id);
    const status = result
      ? ((['stale', 'rejected', 'done', 'unchanged'] as const).find((s) => s === result.status) ??
        'rejected')
      : receipt?.outcome === 'unchanged'
        ? 'unchanged'
        : 'done';
    const previous = this.read<unknown>(tree, path);
    const outcome = {
      status,
      // Held tooltips and refused shared definitions: whatever of it did not go live.
      held:
        (result?.held ?? receipt?.held ?? []).length + (receipt?.inPlace?.refusals?.length ?? 0),
      updatedAt: iso(this.options.now()),
    };
    const index =
      recordInPublishAccount(previous, opId, outcome) ??
      (result?.enhancedPairRefusal
        ? admitToPublishAccount(previous, {
            opId,
            createdAt: payload.createdAt,
            rows: 'staged' in payload ? payload.staged.tooltips : payload.hashes.length,
            globals: 'staged' in payload ? payload.staged.globals : (payload.globals?.length ?? 0),
            ...outcome,
          })
        : undefined);
    if (index) tree[path] = this.git.writeBlob(json(index));
  }
  async record(
    opId: string,
    receipt: Receipt | undefined,
    candidate: string | undefined,
    result?: {
      status: string;
      code?: 'selected-rows-changed';
      error?: string;
      outcomes?: unknown;
      rows?: unknown;
      held?: HeldRow[];
      impact?: PublishImpact;
      impactPages?: PublishImpact[];
      impactPageDigests?: string[];
      checkpointFiles?: Record<string, string>;
      impactTime?: number;
      enhancedPairRefusal?: true;
    },
    requestBlob?: string,
    landing?: Landing,
    atomicLive?: {
      parent: string;
      candidate: string;
      runtime?: Tree;
      translationDeadline?: number;
    },
    refusalFence?: string | { requestBlob: string },
  ) {
    const p = paths(opId);
    let inPlace: Awaited<ReturnType<Publisher['verifyReceiptDigests']>> | undefined;
    let scoped: Awaited<ReturnType<Publisher['verifyTranslationReceipt']>> | undefined;
    let checkedCandidate = false;
    for (let i = 0; i < 5; i++) {
      const h = this.head(this.options.dataBranch),
        tree = this.git.tree(h);
      requireGlobalsMode(this, tree);
      if (tree[p.log]) return;
      if (receipt && candidate && !checkedCandidate) {
        this.verifyEnhancedOriginCandidate(receipt, candidate);
        checkedCandidate = true;
      }
      if (receipt && landing?.source === 'observed') {
        const live = this.head(this.options.liveBranch);
        if (live !== candidate) {
          const target = this.git.tree(live);
          const output = this.read<LegacyInput>(target, 'liveDescriptions.json');
          if (output && usesEnhancedOriginVariant(output.perks))
            this.requireEnhancedOriginEngine(target);
        }
      }
      if (
        result?.checkpointFiles &&
        Object.entries(result.checkpointFiles).some(([path, blob]) => tree[path] !== blob)
      )
        throw new RefRace('Inspection pages changed before completion');
      if (receipt && !receipt.translations)
        inPlace ??= await this.verifyReceiptDigests(receipt, candidate);
      if (
        receipt &&
        tree[globalsInPlacePath] !== this.git.tree(receipt.sourceCommit)[globalsInPlacePath]
      )
        throw new ConsumerOutputRejected('Publication is fenced by a different shared text mode.');
      if (typeof refusalFence === 'string' && refusalFence !== h)
        throw new RefRace('Batch refusal source moved');
      if (typeof refusalFence === 'object' && tree[p.request] !== refusalFence.requestBlob)
        return false;
      // An admitted save keeps the publication opId but withdraws its ready envelope.
      // A late rejection must never tombstone it or remove the preparation's due kick.
      if (
        !receipt &&
        new SchedulePreparer(this)
          .batches(tree)
          .some(
            (batch) =>
              batch.opId === opId && ['preparing', 'needs_attention'].includes(batch.status),
          )
      )
        return;
      if (atomicLive) {
        if (receipt?.batchId && !this.git.casMany)
          throw new Error('Atomic scheduled publication is unavailable');
        if (!receipt || !this.git.casMany)
          throw new ConsumerOutputRejected('Atomic globals publication is unavailable');
        const source = receipt.sourceCommit;
        if (receipt.translations) {
          if (tree[p.request] !== receipt.requestBlob)
            throw new SourceAdvanced(
              atomicLive.candidate,
              receipt.requestBlob,
              source,
              h,
              [],
              false,
              true,
            );
          this.assertBatchRuntime(tree, atomicLive.runtime);
        }
        if (receipt.batchId) {
          this.assertBatchRuntime(tree, atomicLive.runtime);
          const path = schedulePaths.batch(receipt.batchId);
          if (tree[p.request] !== receipt.requestBlob) return;
          if (tree[path] !== this.git.tree(source)[path]) {
            const batch = batchSchema.safeParse(this.read(tree, path)).data;
            if (batch?.opId !== opId) throw new ConsumerOutputRejected(supersededMessage);
            throw new ConsumerOutputRejected('The batch changed after publishing started.');
          }
        }
        const signed = await this.verifyRequest(
          receipt.requestBlob,
          opId,
          tree,
          atomicLive.parent,
        ).catch((error) => {
          if (error instanceof TranslationPartRefusal) throw error;
          throw new ConsumerOutputRejected(error instanceof Error ? error.message : String(error));
        });
        if (tree[p.request] !== receipt.requestBlob)
          throw new ConsumerOutputRejected(
            'Publication changed before landing; review the tooltip again.',
          );
        const liveMoved = i > 0 && this.head(this.options.liveBranch) !== atomicLive.parent;
        if (source !== h || liveMoved) {
          const advance = this.sourceAdvance(source, h, tree, opId, signed.kind === 'batch');
          if (isTranslationPublishPayload(signed)) {
            if (!this.git.ancestor(source, h))
              throw new RefRace('Translation publish source diverged');
            if (advance !== 'bookkeeping' || liveMoved)
              throw new SourceAdvanced(
                atomicLive.candidate,
                receipt.requestBlob,
                source,
                h,
                [],
                false,
                true,
              );
          } else {
            if (advance === 'blocked' && signed.kind === 'batch')
              throw new RefRace('Claimed batch source no longer matches its publication fence');
            if (advance === 'blocked')
              throw new ConsumerOutputRejected(
                'Something else changed while this publish was being built. Nothing went live. Publish again.',
              );
            if (advance === 'rebuild' || liveMoved)
              throw new SourceAdvanced(
                atomicLive.candidate,
                receipt.requestBlob,
                source,
                h,
                signed.hashes,
                signed.kind === 'batch',
              );
          }
        }
      }
      if (receipt?.translations)
        scoped ??= await this.verifyTranslationReceipt(
          receipt,
          candidate!,
          atomicLive?.translationDeadline,
        );
      const blob = receipt?.requestBlob ?? requestBlob ?? tree[p.request];
      let request: unknown;
      try {
        request = JSON.parse(this.git.blob(blob));
      } catch {
        request = { invalidRequestBlob: blob };
      }
      let intentDigest: string | undefined;
      let batchPayload: BatchPublishPayload | undefined;
      try {
        const value = JSON.parse((request as { payload: string }).payload);
        intentDigest = value.intentDigest;
        batchPayload = batchPublishPayloadSchema.safeParse(value).data;
      } catch {
        /* rejected malformed envelope */
      }
      // Batch requests: activation, conflict files, and the batch/due/index updates join THIS
      // commit (spec "Publication path" 6), computed from the receipt and this RECORD snapshot.
      const batchTimes = batchPayload
        ? this.recordBatch(tree, opId, batchPayload, receipt, candidate, result, landing)
        : undefined;
      const beforeRecord = scoped ? { ...tree } : undefined;
      if (scoped) {
        if (!atomicLive) this.assertScopedRecordParent(receipt!, h, tree, candidate!);
        Object.assign(tree, scoped.data);
      } else if (receipt) {
        const pushed = pushedSchema.parse(this.read(tree, 'live/pushed.json'));
        const neutral =
          inPlace && neutralRenameHashes(this, tree, receipt.entries, inPlace.rewritten);
        if (inPlace && receipt.inPlace?.globals.length) {
          rewritePushed(this, tree, pushed, inPlace.rewritten);
          for (const [hash, tooltip] of inPlace.rewritten)
            tree[`live/tooltips/${hash}.json`] = this.git.writeBlob(json(tooltip));
          tree[globalsReleasePaths.published(this.options.liveBranch)] = this.git.writeBlob(
            json(inPlace.published),
          );
        }
        for (const e of receipt.entries) {
          if (neutral?.has(e.hash)) continue;
          pushed[e.hash] = e.digest;
          tree[`live/tooltips/${e.hash}.json`] = e.tooltipBlob;
        }
        if (receipt.inPlace?.age) recordRemovedLines(this, tree, receipt.inPlace.age.removedLines);
        // As the editor reads them (ownMarkers), so the stored ones stop misleading the Worker
        // and the schedule. The rows apps get after this publish decide, not an older candidate's.
        const perks = this.livePerks(atomicLive?.candidate);
        const kept = this.ownMarkers(pushed, perks);
        // A joined perk whose row left with its entry is in no file any more, so undoing the join
        // must list it as new. Any other perk without a row, also a joined one that has a text of
        // its own again, keeps the marker of its own removal.
        const joined = this.read<AliasGroups>(tree, aliasGroupsPath)?.joined ?? {};
        for (const hash of Object.keys(joined))
          if (perks && !perks[hash] && !tree[`tooltips/${hash}.json`]) delete kept[hash];
        tree['live/pushed.json'] = this.git.writeBlob(json(kept));
      }
      let duplicatePath: string | undefined;
      if (tree[p.request] && tree[p.request] !== blob) {
        let strayIntent: string | undefined;
        try {
          strayIntent = await this.duplicateIntent(tree[p.request], opId);
        } catch {
          /* malformed stray is a conflict */
        }
        let n = 1;
        while (tree[p.log.replace('.json', `.dup-${n}.json`)]) n++;
        duplicatePath = p.log.replace('.json', `.dup-${n}.json`);
        tree[duplicatePath] = this.git.writeBlob(
          json({
            status:
              strayIntent !== undefined && strayIntent === (receipt?.intentDigest ?? intentDigest)
                ? 'duplicate'
                : 'conflict',
            requestBlob: tree[p.request],
          }),
        );
      }
      delete tree[p.request];
      let credits = appCredits;
      if (receipt) credits = this.credits(blob, opId);
      else {
        try {
          credits = this.credits(blob, opId);
        } catch {
          /* Unverified rejection is app-only; successful recovery must retain its author. */
        }
      }
      // Globals materialization and validation can take a full minute. Stamp each atomic
      // attempt only after that work, when sealing the commit that will be pushed.
      if (atomicLive && batchPayload && batchTimes) {
        const landedAt = iso(this.options.now());
        const path = schedulePaths.batch(batchPayload.batchId);
        const batch = batchSchema.parse(this.read(tree, path));
        if (batch.result?.status === 'published') {
          batch.result.landedAt = landedAt;
          batch.result.landedAtSource = 'cas';
          tree[path] = this.git.writeBlob(json(batch));
        }
        batchTimes.landedAt = landedAt;
        batchTimes.landedAtSource = 'cas';
      }
      if (receipt && candidate && translationRuntimeInstalled(this, tree)) {
        tree[translationRootsPath] = this.git.writeBlob(
          json(
            translationRoots(
              this,
              tree,
              candidate,
              scoped?.input ?? liveGlobalsInput(this, candidate),
              scoped ? undefined : { data: this.git.tree(h), liveCommit: receipt.liveParent },
            ),
          ),
        );
      }
      // A commit cannot contain its own SHA. recordCommit is deliberately null; resolve it via log blob history.
      const impactPages = result?.impactPages;
      const statusResult = { ...result };
      delete statusResult.impactPages;
      delete statusResult.checkpointFiles;
      delete tree[publishImpactProgressPath(opId)];
      const work = impactWorkPrefix(opId);
      for (const path of Object.keys(tree)) if (path.startsWith(work)) delete tree[path];
      for (const page of impactPages ?? [])
        tree[publishImpactPagePath(opId, page.page)] = this.git.writeBlob(json(page));
      tree[p.log] = this.git.writeBlob(
        json(
          scoped
            ? translationRecordLog(receipt!, candidate!, request)
            : {
                request,
                intentDigest: receipt?.intentDigest ?? intentDigest ?? null,
                candidateCommit: candidate ?? null,
                result: result
                  ? statusResult
                  : {
                      status: receipt?.outcome === 'unchanged' ? 'unchanged' : 'done',
                      outcomes: receipt?.entries.map((e) => ({
                        hash: e.hash,
                        digest: e.digest,
                        status: receipt.outcome,
                      })),
                      ...(receipt?.inPlace?.globals.length
                        ? { globals: receipt.inPlace.globals }
                        : {}),
                      ...(receipt?.inPlace?.refusals?.length
                        ? { globalRefusals: receipt.inPlace.refusals }
                        : {}),
                      ...(receipt?.held?.length ? { held: receipt.held } : {}),
                    },
                liveCommit: candidate ?? null,
                recordCommit: null,
                pins: receipt
                  ? { publisherSha: receipt.publisherSha, generatorSha: receipt.generatorSha }
                  : {
                      publisherSha: this.options.publisherSha,
                      generatorSha: this.options.generatorSha,
                    },
                runUrl: this.options.runUrl,
                times: { now: receipt?.now ?? this.options.now(), ...batchTimes },
              },
        ),
      );
      this.recordAccountOutcome(tree, opId, blob, receipt, result);
      const c = this.git.commit(h, tree, `Record ${opId}`, credits);
      if (scoped && beforeRecord) {
        const allowed = new Map<string, string | null>(Object.entries(scoped.data));
        allowed.set(p.log, tree[p.log]);
        allowed.set(p.request, null);
        if (duplicatePath) allowed.set(duplicatePath, tree[duplicatePath]);
        if (tree[translationRootsPath])
          allowed.set(translationRootsPath, tree[translationRootsPath]);
        assertTranslationTree(beforeRecord, this.git.tree(c), allowed);
        this.assertTranslationModes(h, c, allowed);
      }
      try {
        if (atomicLive)
          this.git.casMany!([
            { ref: dataRef(this.options.dataBranch), old: h, next: c },
            {
              ref: dataRef(this.options.liveBranch),
              old: atomicLive.parent,
              next: atomicLive.candidate,
            },
          ]);
        else this.git.cas(dataRef(this.options.dataBranch), h, c);
        return;
      } catch (e) {
        if (!(e instanceof RefRace)) throw e;
      }
    }
    // A write that never wins its lease must not send the queue back through a scoped plan.
    if (typeof refusalFence === 'object') return false;
    if (atomicLive && receipt?.translations)
      throw new SourceAdvanced(
        atomicLive.candidate,
        receipt.requestBlob,
        receipt.sourceCommit,
        this.head(this.options.dataBranch),
        [],
        false,
        true,
      );
    throw new Error('RECORD exhausted; drain stopped');
  }
  async duplicate(opId: string) {
    const p = paths(opId);
    for (let i = 0; i < 5; i++) {
      const h = this.head(this.options.dataBranch),
        t = this.git.tree(h);
      requireGlobalsMode(this, t);
      if (!t[p.request]) return;
      const original = this.read<{ intentDigest: string }>(t, p.log)!;
      let intent: string | undefined;
      try {
        intent = await this.duplicateIntent(t[p.request], opId);
      } catch {
        /* conflict */
      }
      let n = 1;
      while (t[p.log.replace('.json', `.dup-${n}.json`)]) n++;
      t[p.log.replace('.json', `.dup-${n}.json`)] = this.git.writeBlob(
        json({
          status: intent === original.intentDigest ? 'duplicate' : 'conflict',
          requestBlob: t[p.request],
        }),
      );
      let credits = appCredits;
      try {
        credits = this.credits(t[p.request], opId);
      } catch {
        /* A forged or malformed duplicate has no verified requester. */
      }
      delete t[p.request];
      try {
        this.git.cas(
          dataRef(this.options.dataBranch),
          h,
          this.git.commit(h, t, `Close duplicate ${opId}`, credits),
        );
        return;
      } catch (e) {
        if (!(e instanceof RefRace)) throw e;
      }
    }
    throw new Error('Duplicate closure raced');
  }
  async operation(
    opId: string,
    runtime = this.git.tree(this.head(this.options.dataBranch)),
  ): Promise<void | 'deferred'> {
    const p = paths(opId);
    // At most two full-length checks in total. Short checks leave room for a rebuild.
    const translationDeadline = performance.now() + 2 * translationPlanTimeout;
    let rebuilding: SourceAdvanced | undefined;
    for (let attempt = 0; ; attempt++) {
      let s = this.head(this.options.dataBranch);
      let tree = this.git.tree(s);
      requireGlobalsMode(this, tree);
      try {
        if (rebuilding && !tree[p.log] && rebuilding.scoped) {
          if (tree[p.request] !== rebuilding.requestBlob || !this.git.ancestor(rebuilding.head, s))
            throw new RefRace('Translation publish source no longer matches the retry fence');
        } else if (rebuilding && !tree[p.log]) {
          if (rebuilding.batch && !tree[p.request]) return;
          if (
            tree[p.request] !== rebuilding.requestBlob ||
            (s !== rebuilding.head &&
              this.sourceAdvance(rebuilding.head, s, tree, opId, rebuilding.batch) === 'blocked')
          )
            throw new RefRace('Manual publish source no longer matches the retry fence');
          const checked = await new GlobalsPublisher(this).maintainAuthored(s);
          s = this.head(this.options.dataBranch);
          tree = this.git.tree(s);
          if (
            s !== checked &&
            !tree[p.log] &&
            this.sourceAdvance(checked, s, tree, opId, rebuilding.batch) !== 'bookkeeping'
          )
            throw new RefRace('Manual publish source moved during authored globals upkeep');
        }
        return await this.publishOperation(opId, s, tree, runtime, translationDeadline, rebuilding);
      } catch (error) {
        if (
          error instanceof SourceAdvanced &&
          attempt < 2 &&
          (!error.scoped || (attempt === 0 && performance.now() < translationDeadline))
        ) {
          rebuilding = error;
          continue;
        }
        if (rebuilding && error instanceof RefRace) {
          const landed = this.receipt(this.head(this.options.liveBranch), opId);
          if (
            landed?.requestBlob === rebuilding.requestBlob &&
            this.git.tree(this.head(this.options.dataBranch))[p.log]
          )
            return;
          if (attempt < 2 && !rebuilding.scoped) continue;
        }
        const moved =
          error instanceof SourceAdvanced && error.scoped
            ? error
            : error instanceof RefRace && rebuilding?.scoped
              ? rebuilding
              : undefined;
        let refusal = error instanceof TranslationPartRefusal ? error : undefined;
        const requestBlob = moved?.requestBlob ?? tree[p.request];
        if (moved) {
          this.credits(requestBlob, opId);
          const envelope = JSON.parse(this.git.blob(requestBlob));
          const payload = translationPublishPayloadSchema.parse(JSON.parse(envelope.payload));
          refusal = translationCheckRefusal(payload.rows, 'review-changed');
        }
        if (!refusal && !(error instanceof ConsumerOutputRejected)) throw error;
        const live = this.head(this.options.liveBranch);
        const pending = this.git.head(p.candidate);
        if (this.receipt(live, opId) || (pending && this.git.ancestor(pending, live)))
          throw new Error('Publication already landed. Operator required to finish RECORD.', {
            cause: error,
          });
        // A terminal content refusal closes the signed request without changing LIVE.
        const recorded = await this.record(
          opId,
          undefined,
          undefined,
          refusal
            ? {
                status: 'rejected',
                code: 'selected-rows-changed',
                error: refusal.message,
                rows: refusal.rows,
              }
            : error instanceof NamedPartRefusal
              ? {
                  status: 'rejected',
                  code: 'selected-rows-changed',
                  error: error.message,
                  outcomes: error.outcomes,
                }
              : error instanceof EnhancedPairRefusal
                ? {
                    status: 'rejected',
                    error: String(error),
                    enhancedPairRefusal: true,
                    held: [{ hash: error.pair.hash, code: 'refused', reason: error.message }],
                  }
                : { status: 'rejected', error: String(error) },
          requestBlob,
          undefined,
          undefined,
          refusal || rebuilding?.scoped ? { requestBlob } : rebuilding?.batch ? s : undefined,
        );
        try {
          if (
            pending &&
            (recorded !== false ||
              (this.receipt(pending, opId)?.requestBlob === requestBlob &&
                this.git.tree(this.head(this.options.dataBranch))[p.request] !== requestBlob &&
                !this.git.ancestor(pending, this.head(this.options.liveBranch))))
          )
            this.git.cas(p.candidate, pending, undefined);
        } catch {
          /* A changed candidate lease belongs to the winning writer. */
        }
        return recorded === false ? 'deferred' : undefined;
      }
    }
  }
  private assertBatchRuntime(tree: Tree, runtime?: Tree) {
    const paths = ['PIN', 'config.json', 'publisher.mjs', 'verify-publication.mjs'].map(
      (name) => `.publisher/${name}`,
    );
    if (runtime && paths.some((path) => tree[path] !== runtime[path]))
      throw new RefRace('Publisher installation changed during this run');
    if (
      this.options.publisherConfigDigest &&
      (!tree[paths[1]] ||
        createHash('sha256').update(this.git.blob(tree[paths[1]])).digest('hex') !==
          this.options.publisherConfigDigest)
    )
      throw new RefRace('Wait for the installed publisher configuration to run');
    if (tree[paths[0]] || this.options.publisherConfigDigest) {
      const pin = this.read<{ sourceSha: string; sha256: string }>(tree, paths[0]);
      if (
        pin?.sourceSha !== this.options.publisherSha ||
        (this.options.publisherDigest && pin.sha256 !== this.options.publisherDigest)
      )
        throw new RefRace('Wait for the installed publisher to run');
    }
  }
  private partNames(previous: Tree, hashes: readonly number[], current: Tooltip[] = []) {
    return [
      ...new Set(
        hashes.map(
          (hash) =>
            current.find((tooltip) => tooltip.hash === hash)?.custom?.name ||
            this.read<Tooltip>(previous, `tooltips/${hash}.json`)?.custom?.name ||
            this.options.facts[hash]?.name ||
            `Tooltip ${hash}`,
        ),
      ),
    ].join(', ');
  }
  private async publishOperation(
    opId: string,
    s: string,
    tree: Tree,
    runtime: Tree,
    translationDeadline: number,
    rebuilding?: SourceAdvanced,
  ): Promise<void> {
    const p = paths(opId);
    if (tree[p.log]) {
      await this.duplicate(opId);
      return;
    }
    const live = this.head(this.options.liveBranch),
      landed = this.receipt(live, opId);
    if (landed) {
      // Find the actual receipt-adding commit even if another writer advanced LIVE.
      const c = this.git.additions(live, p.receipt)[0]?.commit;
      if (!c) throw new Error('Receipt addition commit missing');
      await this.record(opId, landed, c, undefined, undefined, {
        at: this.options.now(),
        source: 'observed',
      });
      return;
    }
    const blob = tree[p.request];
    let candidate = this.candidate(opId, blob);
    if (rebuilding && !candidate) throw new RefRace('Publish candidate moved');
    if (candidate && !candidate.r.translations) {
      if (candidate.r.batchId) this.assertBatchRuntime(tree, runtime);
      const { c, r } = candidate;
      if (
        c !== rebuilding?.candidate &&
        (r.publisherSha !== this.options.publisherSha ||
          r.generatorSha !== this.options.generatorSha ||
          r.verifierSha256 !== this.options.verifierDigest) &&
        !this.git.ancestor(c, live)
      )
        throw new SourceAdvanced(
          c,
          blob,
          r.sourceCommit,
          s,
          r.entries.map(({ hash }) => hash),
          !!r.batchId,
        );
    }
    if (!candidate || candidate.c === rebuilding?.candidate) {
      let payload: ScopedPublishRequestPayload;
      try {
        payload = await this.verifyRequest(blob, opId, tree, live);
      } catch (e) {
        if (e instanceof TranslationPartRefusal) throw e;
        await this.record(
          opId,
          undefined,
          undefined,
          { status: 'rejected', error: String(e) },
          blob,
        );
        return;
      }
      if (isTranslationPublishPayload(payload)) {
        this.assertBatchRuntime(tree, runtime);
        const receipt = await this.translationReceipt(
          blob,
          s,
          live,
          payload,
          undefined,
          translationDeadline,
        );
        candidate = this.createCandidate(opId, blob, live, receipt, rebuilding?.candidate);
      } else {
        let aliases: Aliases;
        try {
          aliases = this.aliasesAt(tree);
          this.refuseShowcaseAlias(payload.hashes, aliases);
        } catch (e) {
          await this.record(
            opId,
            undefined,
            undefined,
            {
              status: 'rejected',
              error: `Invalid alias configuration (${sandboxPointersPath}, ${aliasGroupsPath}): ${String(e)}`,
            },
            blob,
          );
          return;
        }
        if (payload.kind === 'batch') {
          this.assertBatchRuntime(tree, runtime);
          const r = await this.claimBatch(opId, blob, s, tree, live, payload, aliases);
          if (!r) {
            if (candidate && this.git.tree(this.head(this.options.dataBranch))[p.log]) {
              try {
                this.git.cas(p.candidate, candidate.c, undefined);
              } catch {
                /* The terminal log owns the result. */
              }
            }
            return;
          }
          candidate = this.createCandidate(opId, blob, live, r, rebuilding?.candidate);
        } else {
          const pairError = splitEnhancedPair(this, tree, payload.hashes, aliases);
          if (pairError) throw new EnhancedPairRefusal(pairError);
          // A whole selection holds the rows that fail a row check (and what depends on them)
          // and publishes the rest; nothing at all left to publish closes the request.
          let held: HeldRow[] | undefined;
          let push = payload;
          if (push.selection === 'whole') {
            held = await this.wholeSelectionHeld(tree, push, aliases, live);
            push = keptPayload(push, held, aliases);
            if (!push.impact && !push.hashes.length && !push.globals?.length) {
              const changed = held.some(({ code }) => code === 'changed');
              await this.record(
                opId,
                undefined,
                undefined,
                {
                  status: changed ? 'stale' : 'rejected',
                  error: 'Nothing in this publish could go live. Review the held tooltips.',
                  held,
                },
                blob,
              );
              return;
            }
          }
          const stored = this.movesAt(tree);
          const sources = new Map(
            push.hashes.map((hash) => {
              const canonical = resolveAlias(hash, aliases),
                oid = tree[`tooltips/${canonical}.json`];
              return [
                canonical,
                tooltipSchema.safeParse(
                  oid
                    ? JSON.parse(this.git.blob(oid))
                    : isMovedInactive(canonical, stored)
                      ? { hash: canonical, text: {}, associated: [] }
                      : undefined,
                ),
              ] as const;
            }),
          );
          const moves = this.movesWithDerived(
            tree,
            [...sources.values()].flatMap(({ data }) => data ?? []),
          );
          const entries: Entry[] = [],
            tooltips: Tooltip[] = [],
            outcomes: { hash: number; status: string }[] = [];
          const seen = new Set<number>();
          // Publisher guard (R3): a hash with an activation conflict file publishes only after the
          // conflict is resolved, so a manual request can never overwrite the batch's live state.
          const blocked = [...new Set(push.hashes.map((h) => resolveAlias(h, aliases)))].filter(
            (h) => tree[schedulePaths.conflict(h)],
          );
          if (blocked.length) {
            await this.record(
              opId,
              undefined,
              undefined,
              { status: 'rejected', error: `${resolveActivationMessage}: ${blocked.join(', ')}` },
              blob,
            );
            return;
          }
          for (const hash of push.hashes) {
            const canonical = resolveAlias(hash, aliases),
              oid = tree[`tooltips/${canonical}.json`];
            const tooltip = sources.get(canonical)!;
            if (!tooltip.success || tooltip.data.hash !== canonical) {
              outcomes.push({ hash: canonical, status: 'missing' });
              continue;
            }
            const digest = await inactivePublishableHash(tooltip.data, aliases, moves);
            const entry = { hash: canonical, digest, tooltipBlob: '' };
            const [reviewed] = this.reviewedEntries(tree, [entry], [tooltip.data], moves);
            outcomes.push({
              hash: canonical,
              status: reviewed!.digest === push.expected[hash] ? 'accepted' : 'stale',
            });
            if (!seen.has(canonical)) {
              entries.push({
                ...entry,
                tooltipBlob: oid ?? this.git.writeBlob(json(tooltip.data)),
              });
              tooltips.push(tooltip.data);
              seen.add(canonical);
            }
          }
          if (outcomes.some((e) => e.status !== 'accepted')) {
            if (rebuilding) {
              const previous = this.git.tree(rebuilding.source);
              const hashes = outcomes
                .filter(({ status }) => status !== 'accepted')
                .map(({ hash }) => hash);
              const guidance = outcomes.some(({ status }) => status === 'accepted')
                ? 'The other rows in this part also stayed unpublished. You can publish them again.'
                : 'Nothing in this part went live. Review the changed text before publishing again.';
              throw new NamedPartRefusal(
                `Saved text changed after review for ${this.partNames(previous, hashes, tooltips)}. ${guidance}`,
                outcomes,
              );
            }
            await this.record(opId, undefined, undefined, { status: 'stale', outcomes }, blob);
            return;
          }
          this.assertRequestedDigests(
            this.reviewedEntries(tree, entries, tooltips, moves),
            push.hashes,
            (hash) => push.expected[hash],
            aliases,
          );
          // Check the English that survived review and holds, just as for a composed batch.
          const rewrites = this.reviewedPairRewrites(tree, live, push.hashes, aliases, tooltips);
          const composedPairError = splitEnhancedPair(
            this,
            tree,
            push.hashes,
            aliases,
            tooltips,
            rewrites,
          );
          if (composedPairError) throw new EnhancedPairRefusal(composedPairError);
          const preview = await this.impactPreview(tree, push);
          const checkpoint =
            push.impact === 'inspect'
              ? this.read<{ now: number }>(tree, publishImpactProgressPath(opId))
              : undefined;
          const now =
            preview?.now ??
            (Number.isSafeInteger(checkpoint?.now) ? checkpoint!.now : this.options.now());
          const inPlace = this.inPlaceOptions(tree, push, live, true, {
            documents: tooltips,
            aliases,
            moves,
            now,
          });
          const neutral = neutralRenameHashes(this, tree, entries, inPlace.rewritten);
          const publishable = neutral?.size
            ? tooltips.filter(({ hash }) => !neutral.has(hash))
            : tooltips;
          const checked = this.checkAndExport(tree, publishable, aliases, inPlace, moves, now);
          if ('error' in checked) {
            await this.record(
              opId,
              undefined,
              undefined,
              { status: 'rejected', error: checked.error },
              blob,
            );
            return;
          }
          const r: Receipt = {
            opId,
            requestBlob: blob,
            sourceCommit: s,
            liveParent: live,
            now: checked.now,
            publisherSha: this.options.publisherSha,
            generatorSha: this.options.generatorSha,
            ...(this.options.verifierDigest ? { verifierSha256: this.options.verifierDigest } : {}),
            outcome: 'published',
            entries,
            exported: checked.exported,
            changed: await this.uploadStampHashes(
              tree,
              entries,
              tooltips,
              inPlace.baseline,
              checked.exported,
              (tooltip) => inactivePublishableHash(tooltip, aliases, moves),
              neutral,
            ),
            requester: push.requester,
            intentDigest: push.intentDigest,
            inPlace: checked.inPlace,
            ...(held ? { held } : {}),
          };
          if (rewrites.length)
            await this.provePairRewrites(live, this.merge(live, r).bytes, rewrites);
          if (push.impact) {
            if (push.impact === 'inspect') {
              let projection: Awaited<ReturnType<Publisher['inspectPublishImpact']>>;
              try {
                const bytes =
                  r.entries.length || r.inPlace?.globals.length
                    ? this.merge(live, r).bytes
                    : this.git.blob(this.git.tree(live)['liveDescriptions.json']);
                projection = await this.inspectPublishImpact(payload, r, bytes);
              } catch (error) {
                if (
                  error instanceof RefRace ||
                  error instanceof SourceAdvanced ||
                  error instanceof MissingEngine ||
                  error instanceof ImpactCheckpointFailure
                )
                  throw error;
                throw new ConsumerOutputRejected(
                  'Generated impact is unavailable for this publish target.',
                );
              }
              await this.record(
                opId,
                undefined,
                undefined,
                {
                  status: 'done',
                  impact: projection.pages[0],
                  ...this.checkpointImpact(opId, blob, r.now, projection.pages),
                  impactPageDigests: projection.pageDigests,
                  impactTime: r.now,
                },
                blob,
              );
              return;
            }
            if (!r.entries.length && !r.inPlace?.globals.length)
              throw new ConsumerOutputRejected(
                'Generated impact changed. Review the publish again.',
              );
            const { bytes } = this.merge(live, r);
            if (
              !preview ||
              push.impact.scope !== this.impactScope(payload, r, bytes, preview.pageDigests)
            )
              throw new ConsumerOutputRejected(
                'Generated impact changed. Review the publish again.',
              );
          }
          candidate = this.createCandidate(opId, blob, live, r, rebuilding?.candidate);
        }
      }
    }
    candidate = this.candidate(opId, blob);
    if (!candidate) {
      const landed = this.receipt(this.head(this.options.liveBranch), opId);
      if (landed?.requestBlob === blob && this.git.tree(this.head(this.options.dataBranch))[p.log])
        return;
      throw new Error('Candidate disappeared');
    }
    const { c, r } = candidate;
    const l = this.head(this.options.liveBranch);
    const found = this.receipt(l, opId);
    if (found || this.git.ancestor(c, l)) {
      await this.record(opId, found ?? r, c, undefined, undefined, {
        at: this.options.now(),
        source: 'observed',
      });
    } else {
      requireGlobalsMode(this, this.git.tree(this.head(this.options.dataBranch)));
      if ((!r.inPlace && !r.translations) || r.globals)
        throw new ConsumerOutputRejected(
          'Use the pre-migration publisher to recover a legacy candidate.',
        );
      if (l !== r.liveParent)
        throw new SourceAdvanced(
          c,
          blob,
          r.sourceCommit,
          this.head(this.options.dataBranch),
          r.entries.map(({ hash }) => hash),
          !!r.batchId,
          !!r.translations,
        );
      const checked = this.merge(l, r);
      const candidateBytes = this.git.blob(this.git.tree(c)['liveDescriptions.json']);
      if (candidateBytes !== checked.bytes)
        throw new ConsumerOutputRejected(
          'stored candidate differs from its checked receipt; nothing published',
        );
      await this.record(
        opId,
        r,
        c,
        undefined,
        undefined,
        { at: this.options.now(), source: 'cas' },
        {
          parent: l,
          candidate: c,
          ...(r.batchId || r.translations ? { runtime } : {}),
          ...(r.translations ? { translationDeadline } : {}),
        },
      );
    }
    try {
      this.git.cas(p.candidate, c, undefined);
    } catch {
      /* RECORD owns the terminal result. */
    }
  }
  /**
   * The manual-publish content checks and the export, shared by `push` and `batch` (same order,
   * same messages). An error is a terminal rejection before any write.
   */
  checkAndExport(
    tree: Tree,
    tooltips: Tooltip[],
    aliases: Aliases,
    inPlace: ReturnType<Publisher['inPlaceOptions']>,
    allMoves = this.movesAt(tree),
    now = this.options.now(),
  ):
    | { error: string; proposalRejected?: true; retryable?: true }
    | ({ now: number } & ReturnType<Publisher['publicationOutput']>) {
    const showcase = tooltips.find(({ hash }) => hash === showcaseTooltipHash);
    if (showcase) {
      try {
        projectShowcase(showcase);
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error),
          proposalRejected: true,
        };
      }
      tooltips = tooltips.filter(({ hash }) => hash !== showcaseTooltipHash);
    }
    const moves = selectedInactiveMoves(
      allMoves,
      tooltips.map((t) => t.hash),
      aliases,
    );
    const pointer = tooltips.find(
      ({ hash }) =>
        moves[hash]?.derived === 'cleared' && 'aliasOf' in (inPlace.baseline.perks[hash] ?? {}),
    );
    if (pointer) return { error: clearedPointerMessage(pointer.hash), proposalRejected: true };
    const active = tooltips.filter((t) => !isMovedInactive(t.hash, moves));
    if (active.some(isTextlessDescription))
      return { error: 'Tooltip has no text to publish', proposalRejected: true };
    // A batch never carries a clear, and a removed tooltip needs its English back first.
    const [cleared] = this.clearedStates(tree, active, allMoves).keys();
    if (cleared !== undefined)
      return {
        error: `Tooltip ${cleared} was cleared and has no text to publish`,
        proposalRejected: true,
      };
    try {
      this.checkAssociatedDescriptions(
        tree,
        active,
        aliases,
        pinProjectsDormantAssociations(this.read(tree, '.publisher/PIN'))
          ? inPlace.baseline
          : undefined,
      );
    } catch (error) {
      return { error: String(error), retryable: true };
    }
    if (active.some((t) => !t.custom && !this.options.facts[t.hash]))
      return { error: 'Missing generator facts', retryable: true };
    // A whole selection already held these rows.
    const selected = new Set(tooltips.map(({ hash }) => hash));
    for (const [main, showing] of this.departedMains(tree, inPlace.baseline.perks, allMoves)) {
      const document = tooltips.find(({ hash }) => hash === main);
      const left = showing.filter((perk) => !selected.has(perk.clearedBy));
      if (document && changesDeparted(this, tree, document, allMoves, left))
        return {
          error: departedMainMessage(main, left, this.options.facts, inPlace.baseline.perks),
          retryable: true,
        };
    }
    // The data head can advance after the Worker signs. In particular, stale
    // translation fallback can hide raw native markup from publishableHash.
    // Reject it terminally instead of letting exportLegacy wedge the queue.
    if (
      !inPlace.testNativeBaseEnhanced &&
      active.some((tooltip) =>
        Object.values(tooltip.text).some((translation) => translation?.text.includes('{{')),
      )
    )
      return { error: baseEnhancedPublishMessage, proposalRejected: true };
    if (
      !inPlace.setBonusesReleased &&
      active.some((t) => isHeldSetBonus(t, this.options.facts[t.hash]))
    )
      return { error: setBonusHoldMessage, proposalRejected: true };
    const [issue] = inPlace.age?.issues.values() ?? [];
    if (issue) return { error: issue, proposalRejected: true };
    tooltips = releasedDocuments(inPlace, tooltips);
    let exported: ReturnType<typeof exportLegacy>;
    try {
      const globalsInPlace = authoredInPlaceOptions(
        this,
        tree,
        inPlace.live,
        inPlace,
        active,
        activeAliases(aliases, moves),
        inPlace.testNativeBaseEnhanced,
      );
      assertInPlaceDocuments(active, globalsInPlace);
      exported = exportWithInactiveMoves(tooltips, now, this.options.facts, aliases, moves, {
        globalsInPlace,
        testNativeBaseEnhanced: inPlace.testNativeBaseEnhanced,
      });
      if (tooltips.length) {
        refillImportedTooltips(
          this,
          tree,
          inPlace,
          active,
          activeAliases(aliases, moves),
          exported,
        );
        provePublication(
          this,
          tree,
          inPlace.live,
          tooltips,
          aliases,
          moves,
          now,
          exported,
          globalsInPlace,
          inPlace.testNativeBaseEnhanced,
        );
      }
    } catch (error) {
      if (error instanceof ConsumerOutputRejected && !(error instanceof ProposalOutputRejected))
        return { error: error.message, retryable: true };
      return {
        error: inPlacePublishError(error, this, tree, inPlace.baseline, inPlace),
        proposalRejected: true,
      };
    }
    // Fail closed: exportLegacy keeps an element tag only when the export engine lowers it to
    // today's `<solar/>Scorch`, and lowers `#{d}`. An export that holds a tag the engine cannot
    // lower, a preview marker, or `#{` would make apps drop text or print the markup.
    const unlowered = unloweredEntry(exported);
    if (unlowered !== undefined)
      return {
        error: `The export of tooltip ${unlowered} still holds unlowered markup`,
        proposalRejected: true,
      };
    return { now, ...this.publicationOutput(inPlace, exported) };
  }
  publishHoldsAt(source: Tree, live: string) {
    const { repo, liveBranch } = this.options;
    if (
      !isProductionPublishTarget(repo, liveBranch) &&
      !isNativeBaseEnhancedTestTarget(repo, liveBranch)
    )
      return undefined;
    const release = publishHoldsRelease(this.read(source, '.publisher/PIN'), repo, liveBranch);
    if (!release) return undefined;
    const tree = this.git.tree(live);
    const record = tree[exportEngineCapabilitiesPath];
    const supports =
      release === 'production'
        ? engineSupportsProductionPublishHolds
        : engineSupportsNativeBaseEnhanced;
    if (
      supports(
        record ? this.git.blob(record) : undefined,
        tree[exportEnginePath],
        tree[exportEnginePinPath],
      )
    )
      return release;
  }

  private inPlaceOptions(
    tree: Tree,
    payload: PublishRequestPayload,
    live: string,
    checkInstalledPin = true,
    /** What the publish does to the selected tooltips, for the translation age rule. */
    after?: { documents: readonly Tooltip[]; aliases: Aliases; moves: InactiveMoves; now: number },
  ) {
    try {
      const selection = payload.kind === 'push' ? (payload.globals ?? []) : [];
      const fence = requireGlobalsMode(this, tree);
      if (checkInstalledPin) this.assertBatchRuntime(tree);
      const pin = this.read<{ capabilities: string[] }>(tree, '.publisher/PIN');
      if (!pin?.capabilities.includes(globalsInPlaceCapability))
        throw new Error('Update the installed publisher before publishing shared text.');
      assertInPlaceRoots(payload.hashes);
      if (!this.git.ancestor(fence.migratedLive, live))
        throw new Error('LIVE has no in-place migration.');
      const input = liveGlobalsInput(this, live);
      assertInPlaceLibraries(input);
      const role = permissionsSchema.parse(this.read(tree, 'config/permissions.json')).users[
        payload.requester.id
      ]?.role;
      const holds = this.publishHoldsAt(tree, live);
      const testNativeBaseEnhanced = !!holds;
      const plan = planInPlaceRelease(
        this,
        tree,
        input,
        selection,
        role === 'maintainer',
        payload.hashes.length > 0,
        payload.kind === 'push' && !!payload.impact,
        testNativeBaseEnhanced,
        undefined,
        fence.translationAge && after
          ? ageScope(after, payload.kind === 'push' ? Date.parse(payload.createdAt) : after.now)
          : undefined,
      );
      return {
        ...plan,
        testNativeBaseEnhanced,
        setBonusesReleased: holds === 'production',
        baseline: input,
        live: { ...input, perks: { ...input.perks, ...plan.refills } as LegacyInput['perks'] },
      };
    } catch (error) {
      throw new ConsumerOutputRejected(String(error));
    }
  }
  private publicationOutput(
    plan: ReturnType<typeof planInPlaceRelease>,
    exported: Receipt['exported'],
  ): Pick<Receipt, 'exported'> & Required<Pick<Receipt, 'inPlace'>> {
    return {
      exported: { ...plan.refills, ...exported },
      inPlace: {
        globals: plan.globals,
        refills: Object.keys(plan.refills)
          .filter((hash) => !exported[hash])
          .map(Number),
        ...(plan.refusals.length ? { refusals: plan.refusals } : {}),
        ...(plan.age ? { age: { at: plan.age.scope.at, removedLines: plan.age.lines } } : {}),
      },
    };
  }
  createCandidate(opId: string, blob: string, live: string, r: Receipt, previous?: string) {
    const p = paths(opId);
    const c = this.buildCandidate(live, r);
    let candidate: ReturnType<Publisher['candidate']>;
    for (let i = 0; i < 6 && !candidate; i++) {
      try {
        this.git.cas(p.candidate, previous, c);
      } catch {
        /* ambiguous: always read back */
      }
      candidate = this.candidate(opId, blob);
      if (candidate?.c === previous) candidate = undefined;
    }
    if (!candidate && previous) throw new RefRace('Replacement candidate moved');
    if (!candidate) throw new Error('Candidate create unresolved');
    return candidate;
  }
  /**
   * What a batch publishes from snapshot `tree` (spec "Publication path" 4, "Composition"): every
   * guard on effective publication, inside the publisher (I1). Read-only; a failure is terminal.
   */
  async batchPlan(
    tree: Tree,
    payload: BatchPublishPayload,
    aliases: Aliases,
    live = this.head(this.options.liveBranch),
    /** When this operation claimed the batch, if it did so in an earlier run. */
    claimedAt?: string,
  ): Promise<
    | { failure: Failure }
    | {
        entries: Entry[];
        now: number;
        exported: ReturnType<typeof exportLegacy>;
        changed: number[];
        inPlace?: Receipt['inPlace'];
      }
  > {
    let members;
    try {
      members = batchMembers(this, tree, payload.batchId);
    } catch (e) {
      return { failure: { status: 'rejected', error: `Invalid batch member: ${String(e)}` } };
    }
    if (members.map((m) => m.hash).join() !== payload.hashes.join())
      return {
        failure: { status: 'rejected', error: 'Batch members differ from the signed request' },
      };
    const pairError = splitEnhancedPair(this, tree, payload.hashes, aliases);
    if (pairError) return { failure: { status: 'rejected', error: pairError.message } };
    if ((await approvedDigest(members)) !== payload.approvedDigest)
      return {
        failure: { status: 'rejected', error: 'Batch content differs from what was approved' },
      };
    const blocked = members.filter((m) => tree[schedulePaths.conflict(m.hash)]).map((m) => m.hash);
    if (blocked.length)
      return {
        failure: {
          status: 'rejected',
          error: `${resolveActivationMessage}: ${blocked.join(', ')}`,
        },
      };
    let pushed: Record<string, string>;
    try {
      pushed = pushedSchema.parse(this.read(tree, 'live/pushed.json'));
    } catch (e) {
      return { failure: { status: 'rejected', error: `Invalid live/pushed.json: ${String(e)}` } };
    }
    const outcomes: BatchOutcome[] = [];
    const tooltips: Tooltip[] = [];
    const now = this.options.now();
    const claimed = claimedAt ? Date.parse(claimedAt) : now;
    const wentLive = activeGlobalsFence(this, tree)?.translationAge ? claimed : undefined;
    const savedChanges = createHash('sha256').update(
      `schedule-saved-changes-v1:${payload.batchId}\n`,
    );
    const unpublished: (BatchOutcome & { fields: string[] })[] = [];
    const moves = this.movesAt(tree);
    for (const m of members) {
      const stored = (path: string) => {
        const value = this.read<unknown>(tree, path);
        if (value === undefined) return null;
        const tooltip = tooltipSchema.parse(value);
        if (tooltip.hash !== m.hash) throw new Error(`${path} carries another hash`);
        return tooltip;
      };
      let current: Tooltip | null, snapshot: Tooltip | null;
      try {
        current = stored(`tooltips/${m.hash}.json`);
        snapshot = stored(`live/tooltips/${m.hash}.json`);
      } catch (e) {
        return { failure: { status: 'rejected', error: String(e) } };
      }
      if (resolveAlias(m.hash, aliases) !== m.hash) {
        outcomes.push({ hash: m.hash, status: 'alias' });
        continue;
      }
      if (await hasUnpublishedInactiveMove(m.hash, snapshot, pushed[m.hash], aliases, moves)) {
        outcomes.push({ hash: m.hash, status: 'stale', reason: unreviewedInactiveMessage });
        continue;
      }
      // Non-translation merge3 against current (translations follow Q4 and never block).
      const activation = activate({ base: m.base, current, proposed: m.proposed });
      if (!activation.ok) {
        outcomes.push({
          hash: m.hash,
          status: 'stale',
          fields: activation.fields,
          ...(activation.reason ? { reason: activation.reason } : {}),
        });
        continue;
      }
      const composed = this.composeMember(
        m,
        snapshot,
        current,
        pushed[m.hash] !== undefined,
        wentLive,
      );
      if (composed.status === 'stale') {
        outcomes.push({ hash: m.hash, status: 'stale', reason: composed.reason });
        continue;
      }
      // Approval binds the exact values that contribute to publication. Current still goes
      // through activation, where Q4 takes the batch's translation.
      if (composed.status === 'overlay' && composed.unpublished.length) {
        unpublished.push({
          hash: m.hash,
          status: 'unpublished',
          fields: composed.unpublished,
          reason: unpublishedMessage,
        });
        for (const field of composed.unpublished) {
          savedChanges.update(
            stableStringify({
              hash: m.hash,
              field,
              base: m.base ? fieldValue(m.base, field) : undefined,
              published: snapshot ? fieldValue(snapshot, field) : undefined,
              proposed: fieldValue(m.proposed, field),
              composed: fieldValue(composed.tooltip, field),
            }) + '\n',
          );
        }
      }
      outcomes.push({ hash: m.hash, status: 'accepted' });
      tooltips.push(composed.tooltip);
    }
    if (outcomes.some((o) => o.status !== 'accepted'))
      return { failure: { status: 'stale', outcomes } };
    const valuesDigest = savedChanges.digest('hex');
    const digest = unpublished.length
      ? await savedChangesApprovalDigest(payload.batchId, unpublished, valuesDigest)
      : undefined;
    if (digest !== payload.savedChangesDigest) {
      const error = payload.savedChangesDigest
        ? 'The saved changes moved. Review the current fields and schedule again.'
        : unpublishedMessage;
      return {
        failure: {
          status: 'stale',
          error,
          ...(digest
            ? {
                outcomes: unpublished.map((outcome) => ({ ...outcome, reason: error })),
                savedChanges: { digest, valuesDigest },
              }
            : { savedChanges: null }),
        },
      };
    }
    const proposedPairError = splitEnhancedPair(this, tree, payload.hashes, aliases, tooltips);
    if (proposedPairError)
      return { failure: { status: 'rejected', error: proposedPairError.message } };
    let inPlace;
    try {
      inPlace = this.inPlaceOptions(tree, payload, live, true, {
        documents: tooltips,
        aliases,
        moves,
        now: claimed,
      });
    } catch (error) {
      return { failure: { status: 'rejected', error: String(error), retryable: true } };
    }
    try {
      assertScheduledGlobalNames(
        tooltips.filter(({ hash }) => hash !== showcaseTooltipHash),
        inPlace,
      );
    } catch (error) {
      return { failure: { status: 'rejected', error: String(error) } };
    }
    const checked = this.checkAndExport(tree, tooltips, aliases, inPlace, moves, now);
    if ('error' in checked) return { failure: { status: 'rejected', ...checked } };
    const entries: Entry[] = [];
    for (const tooltip of tooltips)
      entries.push({
        hash: tooltip.hash,
        digest: await inactivePublishableHash(tooltip, aliases, moves),
        tooltipBlob: this.git.writeBlob(json(tooltip)),
      });
    return {
      entries,
      now: checked.now,
      exported: checked.exported,
      changed: await this.uploadStampHashes(
        tree,
        entries,
        tooltips,
        inPlace.baseline,
        checked.exported,
        (tooltip) => inactivePublishableHash(tooltip, aliases, moves),
      ),
      inPlace: checked.inPlace,
    };
  }
  /**
   * compose() for one member (C1-C4), with the stamps of the texts and the Bungie snapshot taken
   * from activation: when current already holds the batch's content for such a field, merge3's
   * stamped rule keeps current's stamps in RECORD, so live takes them too and equals a manual
   * publish of the activated tooltip (CONSUMER OUTPUT byte identity). Content always comes from
   * the proposal (a clean activation has the proposal's content in every non-translation changed
   * field, and its text of every changed translation); source stamps are bounded against final
   * English exactly as in activation. `current` is the
   * saved tooltip at the snapshot the claim validated (S, equal to S' outside schedule/).
   */
  composeMember(
    m: BatchMember,
    snapshot: Tooltip | null,
    current: Tooltip | null,
    pushed: boolean,
    /** When the batch goes live, with the translation age rule on. */
    live?: number,
  ): ReturnType<typeof compose> {
    // English stamps are selected below; bounding earlier can age a translation of the final
    // (convergent) English against the proposal's older revision.
    const result = compose(
      { hash: m.hash, base: m.base, proposed: m.proposed, snapshot, pushed },
      false,
    );
    if (result.status === 'stale') return result;
    const activation = activate({ base: m.base, current, proposed: m.proposed });
    let tooltip = result.tooltip;
    if (activation.ok)
      for (const field of result.changed)
        if (field.startsWith('text.') || field === 'bungieSnapshot')
          tooltip = withField(tooltip, activation.tooltip, field);
    tooltip = boundTranslationSources(tooltip);
    return {
      ...result,
      tooltip: withReplacedEnglish(current, tooltip, live),
    };
  }
  /** S' for a batch this opId already claimed: the oldest commit of the head's claimed run. */
  claimCommit(batchId: string, opId: string, head = this.head(this.options.dataBranch)): string {
    // Only the claim commit sets `claim` (opIds are unique) and it stays until RECORD ends the
    // operation, so the commits claimed by this opId are one suffix of first-parent history:
    // binary search finds its first commit in O(log n) tree reads, however long the outage.
    const commits = this.git.history(head);
    const claimedAt = (i: number) =>
      batchSchema.safeParse(
        this.read<unknown>(this.git.tree(commits[i]), schedulePaths.batch(batchId)),
      ).data?.claim?.opId === opId;
    let unclaimed = 0,
      claimed = commits.length - 1;
    // Fail closed unless the boundary is proven: an unclaimed first commit, a claimed head.
    if (claimed < 1 || !claimedAt(claimed) || claimedAt(unclaimed))
      throw new Error('Claim commit not found; operator required');
    while (claimed - unclaimed > 1) {
      const mid = (unclaimed + claimed) >> 1;
      if (claimedAt(mid)) claimed = mid;
      else unclaimed = mid;
    }
    return commits[claimed];
  }
  /**
   * Validate at S, then CLAIM (spec "Publication path" 4, I2): one CAS S → S' marks the batch
   * publishing and its due entry claimed. A race or an ambiguous CAS returns to run(), which
   * re-reads the head and the queue order (a request admitted meanwhile may now come first) and
   * re-validates from the top. A batch this opId already claimed (a run died after the claim)
   * resumes from S' and drains before any other request. Returns the frozen receipt, or
   * undefined once the operation is handled or left for the next queue pass.
   */
  async claimBatch(
    opId: string,
    blob: string,
    s: string,
    tree: Tree,
    live: string,
    payload: BatchPublishPayload,
    aliases: Aliases,
  ): Promise<Receipt | undefined> {
    const path = schedulePaths.batch(payload.batchId);
    const parsed = batchSchema.safeParse(this.read<unknown>(tree, path));
    const claimed =
      parsed.data?.status === 'publishing' &&
      parsed.data.opId === opId &&
      parsed.data.claim?.opId === opId;
    const fail = async (failure: Failure) => {
      const { status, error, outcomes } = failure;
      await this.record(
        opId,
        undefined,
        undefined,
        { status, error, outcomes },
        blob,
        undefined,
        undefined,
        claimed ? s : undefined,
      );
      return undefined;
    };
    if (!parsed.success)
      return fail({ status: 'rejected', error: 'Missing or invalid batch.json' });
    const batch = parsed.data;
    if (batch.opId === opId && ['preparing', 'needs_attention'].includes(batch.status)) return;
    if (
      batch.opId !== opId ||
      (batch.status !== 'scheduled' && !claimed) ||
      batch.scheduledContentRevision !== payload.contentRevision ||
      batch.contentRevision !== payload.contentRevision ||
      batch.notBefore !== payload.notBefore
    )
      return fail({ status: 'superseded', error: supersededMessage });
    const envelope = JSON.parse(this.git.blob(blob)) as Partial<PreparedPublication>;
    if (!claimed && Date.parse(payload.notBefore) > this.options.now()) return;
    if (
      batch.preparedRequestId != null ||
      envelope.preparedRequestId != null ||
      envelope.sourceIntent
    ) {
      if (
        (!claimed && !canClaimPreparedBatch(batch, envelope.preparedRequestId ?? '')) ||
        (claimed &&
          (batch.preparation ||
            !batch.preparedRequestId ||
            batch.preparedRequestId !== envelope.preparedRequestId))
      )
        return fail({ status: 'rejected', error: 'Batch preparation ready fence mismatch' });
      try {
        new SchedulePreparer(this).pin(tree);
        const checked = verifiedRequest(
          this,
          tree,
          scheduleIntentPaths.request(batch.preparedRequestId!),
        );
        if (checked.request.status !== 'completed' || checked.intent.batchId !== batch.id)
          throw new Error('Preparation result does not authorize this batch');
        if (checked.intent.kind === 'save') {
          const result = new SchedulePreparer(this).validateSave(
            tree,
            checked,
            !payload.savedChangesDigest,
          );
          for (const member of result.written) {
            const accepted = this.read<BatchMember>(
              tree,
              schedulePaths.member(batch.id, member.hash),
            );
            if (stableStringify(accepted?.proposed) !== stableStringify(member.proposed))
              throw new Error('Accepted translations differ from prepared signed save');
          }
        } else if (
          checked.intent.requestId !== payload.opId ||
          stableStringify(checked.request.envelope) !== stableStringify(envelope.sourceIntent)
        )
          throw new Error('Prepared schedule approval mismatch');
      } catch (error) {
        return fail({ status: 'rejected', error: String(error) });
      }
    }
    const claim = claimed ? this.claimCommit(payload.batchId, opId, s) : s;
    if (claim !== s) {
      const frozen = this.git.tree(claim);
      const prefix = `schedule/batches/${batch.id}/tooltips/`;
      const modes = this.git.treeModes?.(s);
      if (Object.keys(modes ?? {}).some((name) => !Object.hasOwn(tree, name)))
        throw new RefRace('Cannot preserve an empty Git tree during publication');
      if (
        tree[path] !== frozen[path] ||
        blob !== frozen[paths(opId).request] ||
        Object.keys(frozen).some(
          (name) => name.startsWith(prefix) && tree[name] !== frozen[name],
        ) ||
        Object.keys(tree).some((name) => name.startsWith(prefix) && !frozen[name])
      )
        return fail({ status: 'rejected', error: 'The batch changed after publishing started.' });
    }
    const plan = await this.batchPlan(
      tree,
      payload,
      aliases,
      live,
      claimed ? batch.claim?.claimedAt : undefined,
    );
    if ('failure' in plan) {
      const { failure } = plan;
      if (
        claimed &&
        failure.status === 'stale' &&
        failure.outcomes?.length &&
        failure.savedChanges === undefined
      ) {
        const affected = failure.outcomes.filter(({ status }) => status !== 'accepted');
        const names = this.partNames(
          this.git.tree(claim),
          affected.map(({ hash }) => hash),
          batchMembers(this, tree, payload.batchId).map(({ proposed }) => proposed),
        );
        return fail({
          ...failure,
          error: `Current changes conflict with the scheduled changes for ${names}. Edit the batch before scheduling again.`,
        });
      }
      return fail(failure);
    }
    const receipt: Receipt = {
      opId,
      requestBlob: blob,
      sourceCommit: s,
      liveParent: live,
      now: plan.now,
      publisherSha: this.options.publisherSha,
      generatorSha: this.options.generatorSha,
      ...(this.options.verifierDigest ? { verifierSha256: this.options.verifierDigest } : {}),
      outcome: 'published',
      entries: plan.entries,
      exported: plan.exported,
      changed: plan.changed,
      requester: payload.requester,
      intentDigest: payload.intentDigest,
      batchId: payload.batchId,
      contentRevision: payload.contentRevision,
      inPlace: plan.inPlace,
    };
    // A refused batch must not leave even a claim commit behind.
    this.merge(live, receipt);
    let sourceCommit = s;
    if (!claimed) {
      const next = { ...tree };
      const claimedAt = iso(this.options.now());
      const updated = withEvent(
        this,
        next,
        batch,
        { status: 'publishing', claim: { opId, claimedAt } },
        { at: claimedAt, by: payload.requester, action: 'claim', notBefore: payload.notBefore },
      );
      next[path] = this.git.writeBlob(json(updated));
      editDue(this, next, (entries) => [
        ...entries.filter((e) => e.batchId !== batch.id && e.opId !== opId),
        { batchId: batch.id, opId, notBefore: payload.notBefore, claimed: true },
      ]);
      editIndex(this, next, updated, payload.hashes, claimedAt);
      const c = this.git.commit(
        s,
        next,
        `Claim batch ${batch.id} for ${opId}`,
        this.credits(blob, opId),
      );
      try {
        this.git.cas(dataRef(this.options.dataBranch), s, c);
        sourceCommit = c;
      } catch {
        // RefRace (a Worker write won) or ambiguous (it may have landed: then the batch is
        // claimed and drains first): run() re-reads the queue and re-validates from the top.
        return undefined;
      }
    }
    return { ...receipt, sourceCommit };
  }
  /**
   * The batch part of RECORD at head `tree` (edited in place). With a landed receipt: activation
   * per member (base and proposed from the receipt's snapshot, current from this head),
   * conflict files for legacy landed receipts, and the published batch. A refused claim needs
   * attention. An unclaimed refusal still returns to draft while this opId owns it (R15).
   */
  recordBatch(
    tree: Tree,
    opId: string,
    payload: BatchPublishPayload,
    receipt: Receipt | undefined,
    candidate: string | undefined,
    result: { status: string; error?: string; outcomes?: unknown } | undefined,
    landing: Landing | undefined,
  ) {
    const recordedAt = iso(this.options.now());
    const path = schedulePaths.batch(payload.batchId);
    const dropDue = () => editDue(this, tree, (entries) => entries.filter((e) => e.opId !== opId));
    if (!receipt) {
      dropDue();
      const batch = batchSchema.safeParse(this.read<unknown>(tree, path)).data;
      const owned =
        batch &&
        batch.opId === opId &&
        (batch.status === 'scheduled' ||
          (batch.status === 'publishing' && batch.claim?.opId === opId));
      if (owned) {
        const status = (['stale', 'rejected', 'superseded'] as const).find(
          (s) => s === result?.status,
        );
        if (!status) throw new Error(`Unexpected batch result ${result?.status}`);
        const outcomes = Array.isArray(result?.outcomes) ? result.outcomes : undefined;
        const attention = batch.status === 'publishing' && status !== 'superseded';
        const updated = withEvent(
          this,
          tree,
          batch,
          {
            status: attention ? 'needs_attention' : 'draft',
            preparedRequestId: null,
            opId: null,
            scheduledContentRevision: null,
            claim: null,
            notBefore: null,
            zone: null,
            result: {
              opId,
              status,
              recordedAt,
              ...(outcomes ? { outcomes } : {}),
              ...(result?.error ? { error: result.error.slice(0, 2000) } : {}),
            },
          },
          { at: recordedAt, by: payload.requester, action: status },
        );
        tree[path] = this.git.writeBlob(json(updated));
        editIndex(this, tree, updated, payload.hashes, recordedAt);
      }
      return { recordedAt };
    }
    if (receipt.batchId !== payload.batchId) throw new Error('Receipt batch mismatch');
    const frozen = this.git.tree(receipt.sourceCommit);
    const members = batchMembers(this, frozen, payload.batchId);
    const batch = batchSchema.parse(this.read<unknown>(tree, path));
    if (batch.status !== 'publishing' || batch.opId !== opId || batch.claim?.opId !== opId)
      throw new Error(`Batch ${batch.id} is not claimed by ${opId}; operator required`);
    const outcomes: { hash: number; status: string; fields?: string[] }[] = [];
    for (const m of members) {
      const currentPath = `tooltips/${m.hash}.json`;
      const raw = this.read<unknown>(tree, currentPath);
      const current = raw === undefined ? null : tooltipSchema.parse(raw);
      const activation = activate({ base: m.base, current, proposed: m.proposed });
      if (activation.ok) {
        const age = receipt.inPlace?.age;
        const activated = withReplacedEnglish(current, activation.tooltip, age?.at);
        if (!current || stableStringify(current) !== stableStringify(activated))
          tree[currentPath] = this.git.writeBlob(json(activated));
        outcomes.push({ hash: m.hash, status: activation.created ? 'created' : 'activated' });
        continue;
      }
      // I4: keep current entirely; the authoritative conflict file lists the conflicted fields
      // and ALL batch-changed ones. Only the resolve route removes it.
      const conflictPath = schedulePaths.conflict(m.hash);
      if (tree[conflictPath])
        throw new Error(`Activation conflict for ${m.hash} already exists; operator required`);
      const file = activationConflictSchema.parse({
        hash: m.hash,
        batchId: batch.id,
        opId,
        fields: activation.fields,
        changed: activation.changed,
        base: m.base,
        proposed: m.proposed,
        currentAtRecord: current,
      });
      tree[conflictPath] = this.git.writeBlob(json(file));
      outcomes.push({ hash: m.hash, status: 'conflict', fields: activation.fields });
    }
    const land = landing ?? { at: this.options.now(), source: 'observed' as const };
    const landedAt = iso(land.at);
    const unchanged = receipt.outcome === 'unchanged';
    const updated = withEvent(
      this,
      tree,
      batch,
      {
        status: 'published',
        memberHashes: payload.hashes,
        result: {
          opId,
          status: unchanged ? 'unchanged' : 'published',
          recordedAt,
          exportNow: iso(receipt.now),
          outcomes,
          ...(unchanged ? {} : { landedAt, landedAtSource: land.source, liveCommit: candidate }),
        },
      },
      {
        at: recordedAt,
        by: payload.requester,
        action: unchanged ? 'unchanged' : 'published',
        hashes: payload.hashes,
      },
    );
    tree[path] = this.git.writeBlob(json(updated));
    dropDue();
    editIndex(this, tree, updated, payload.hashes, recordedAt);
    return { landedAt, landedAtSource: land.source, recordedAt };
  }
  bundle(scoped?: { sourceCommit: string; value: Awaited<ReturnType<typeof bundleTranslations>> }) {
    const ref = dataRef('editor-data-bundle');
    let old = this.git.head(ref);
    for (let attempt = 0; ; attempt++) {
      try {
        return this.bundleAt(ref, old, scoped);
      } catch (error) {
        if (!(error instanceof RefRace) || attempt === 2) throw error;
        const current = this.git.head(ref);
        if (!current || current === old || (old && !this.git.ancestor(old, current))) throw error;
        old = current;
      }
    }
  }
  /**
   * The markers without those of rows live shows as a pointer: a perk's marker from before it was
   * grouped says nothing about the text apps show for it now. The editor then treats its own text
   * as new, and clearing that text is no removal.
   */
  private ownMarkers(
    pushed: Record<string, string>,
    perks: LegacyInput['perks'] | undefined,
  ): Record<string, string> {
    if (!perks) return pushed;
    return Object.fromEntries(
      Object.entries(pushed).filter(([hash]) => !perks[hash] || !('aliasOf' in perks[hash])),
    );
  }
  /** The published rows. Unreadable live data must not stop the bundle or the queue. */
  private livePerks(commit?: string): LegacyInput['perks'] | undefined {
    try {
      return liveGlobalsInput(this, commit ?? this.head(this.options.liveBranch)).perks;
    } catch {
      return undefined;
    }
  }
  private bundleAt(
    ref: string,
    old: string | undefined,
    scoped?: { sourceCommit: string; value: Awaited<ReturnType<typeof bundleTranslations>> },
  ) {
    const h = this.head(this.options.dataBranch),
      t = this.git.tree(h),
      oldTree = old ? this.git.tree(old) : {};
    const fence = activeGlobalsFence(this, t);
    if (!fence) return;
    if (scoped && scoped.sourceCommit !== h) throw new RefRace('Translation bundle source moved');
    const liveHead = this.git.head(dataRef(this.options.liveBranch));
    const setBonusesReleased = Boolean(
      liveHead && this.publishHoldsAt(t, liveHead) === 'production',
    );
    const prior = old
      ? this.read<{
          sourceCommit: string;
          setBonusesReleased?: true;
          translationPublish?: { liveCommit: string };
        }>(oldTree, 'bundle.json')
      : undefined;
    if (
      prior?.sourceCommit === h &&
      Boolean(prior.setBonusesReleased) === setBonusesReleased &&
      (!scoped || prior.translationPublish?.liveCommit === scoped.value.liveCommit)
    )
      return;
    if (prior && !this.git.ancestor(prior.sourceCommit, h))
      throw new Error('Bundle source would move backwards');
    const tooltipPaths = Object.keys(t)
      .filter((p) => p.startsWith('tooltips/'))
      .sort();
    if (!tooltipPaths.length) throw new Error('No tooltips found');
    const tooltips = Object.fromEntries(
      tooltipPaths.map((p) => {
        if (!/^tooltips\/(0|[1-9]\d*)\.json$/.test(p)) throw new Error('Unexpected tooltip entry');
        const hash = p.slice(9, -5),
          tooltip = tooltipSchema.parse(this.read(t, p));
        if (String(tooltip.hash) !== hash) throw new Error('Tooltip hash does not match filename');
        return [hash, tooltip];
      }),
    );
    const batchEntry = (p: BatchPublishPayload) => ({
      opId: p.opId,
      kind: p.kind,
      batchId: p.batchId,
      requester: p.requester,
      hashes: p.hashes,
      createdAt: p.createdAt,
      notBefore: p.notBefore,
    });
    const publishQueue = this.queue(h).flatMap((id) => {
      try {
        const e = this.read<{ payload: string }>(t, paths(id).request);
        const value = JSON.parse(e!.payload);
        if (value?.kind === 'batch') return batchEntry(batchPublishPayloadSchema.parse(value));
        if (value?.scope === 'translations') return [];
        if (value?.impact === 'inspect') return [];
        const p = value?.staged
          ? this.stagedRows(t, stagedPublishPayloadSchema.parse(value)).payload
          : publishPayloadSchema.parse(value);
        return {
          opId: id,
          requester: p.requester,
          hashes: p.hashes,
          createdAt: p.createdAt,
          ...(p.globals ? { globals: p.globals.map(({ id }) => id) } : {}),
        };
      } catch {
        return { opId: id, invalid: true };
      }
    });
    // Batch requests not yet due: listed, never drained or counted as pending work (spec step 3).
    const scheduledQueue = this.scheduledQueue(h).map(batchEntry);
    // Maintainer sandbox picks ride along for the editor's alias view; omitted while there are
    // none. A malformed file is left out rather than stopping the bundle (and with it the queue):
    // publish requests are refused terminally on it (aliasesAt), and the Worker fails closed.
    const sandboxPointers = sandboxPointersSchema.safeParse(
      this.read<unknown>(t, sandboxPointersPath),
    ).data;
    let inactiveMoves: InactiveMoves | undefined;
    try {
      if (t[inactiveMovesPath]) inactiveMoves = this.movesAt(t);
    } catch {
      // Invalid JSON and invalid shapes must not wedge terminal rejection or bundle refresh.
    }
    const englishChanged = this.englishChanged(t, tooltips);
    const inPlace = bundleInPlaceReview(this, t, fence, tooltips);
    const live = this.livePerks();
    const removedPerks = [...this.removedPerks(t, inactiveMoves ?? {}, tooltips).removed].filter(
      (hash) => live?.[hash],
    );
    const split = splitCompendiumCopies(tooltips);
    const bundle = {
      dataVersion,
      sourceCommit: h,
      generatedAt: new Date(this.options.now()).toISOString(),
      tooltips: split.tooltips,
      compendiumLinks: split.links,
      permissions: permissionsSchema.parse(this.read(t, 'config/permissions.json')),
      pushed: this.ownMarkers(inPlace.pushed, live),
      ...(setBonusesReleased && { setBonusesReleased }),
      // Preserve malformed config too: omitting it would resurrect archived members in readers.
      // Raw invalid JSON becomes null, which the web schema rejects, without wedging the queue.
      ...(t[aliasGroupsPath]
        ? {
            aliasGroups: (() => {
              try {
                return this.read<unknown>(t, aliasGroupsPath);
              } catch {
                return null;
              }
            })(),
          }
        : {}),
      ...(inactiveMoves ? { inactiveMoves } : {}),
      ...(englishChanged.length ? { englishChanged } : {}),
      // Published perks the item list no longer has: what Review may list as Removed.
      ...(removedPerks.length ? { removedPerks } : {}),
      ...(sandboxPointers && Object.keys(sandboxPointers.pointers).length
        ? { sandboxPointers }
        : {}),
      publishQueue,
      ...(scheduledQueue.length ? { scheduledQueue } : {}),
      globalsPending: inPlace.globalsPending,
      // Review reads only the text of these.
      globalsReviewImports: splitCompendiumCopies(inPlace.reviewImports).tooltips,
      ...(inPlace.translationAge ? { translationAge: inPlace.translationAge } : {}),
      ...(scoped ? { translationPublish: scoped.value } : {}),
      ...(Object.keys(inPlace.reviewDefinitions).length
        ? { globalsReviewDefinitions: inPlace.reviewDefinitions }
        : {}),
      // The globals catalogue at this same head; null (never a partial list) when malformed,
      // so the editor says it is unavailable without stopping the bundle or the queue.
      ...(hasGlobals(t)
        ? {
            globals: (() => {
              try {
                return bundleGlobals(t, (tree, path) => this.read<unknown>(tree, path));
              } catch {
                return null;
              }
            })(),
          }
        : {}),
    };
    const catalog = bundle.globals;
    const aliasFacts = this.options.aliasFacts;
    // Older installations did not pin the full generator items. They still publish a usable
    // catalogue, and the editor uses its compatibility calculation until the config is updated.
    const nextTree: Tree = {
      ...oldTree,
      'bundle.json': this.git.writeBlob(json(bundle)),
      [compendiumCopiesFile]: this.git.writeBlob(
        JSON.stringify({ sourceCommit: h, copies: split.copies }) + '\n',
      ),
    };
    delete nextTree[globalUsagesFile];
    const pinned = aliasFacts?.generatorSha === this.options.generatorSha && aliasFacts.items;
    let composed: { groups: AliasGroups | undefined; aliases: Aliases } | undefined;
    if (pinned) {
      try {
        const groups =
          bundle.aliasGroups === undefined
            ? undefined
            : aliasGroupsSchema.parse(bundle.aliasGroups);
        if (groups) requireGroupedItems(groups, aliasFacts.items);
        composed = {
          groups,
          aliases: composeAliases(
            this.options.aliases,
            groups,
            aliasFacts.items,
            this.options.sandboxConflicts,
            bundle.sandboxPointers,
          ).aliases,
        };
      } catch (error) {
        // Publishing stops on the same facts: keep the previous usages and Feedback item lists.
        if (oldTree[globalUsagesFile]) nextTree[globalUsagesFile] = oldTree[globalUsagesFile];
        console.warn('::warning::Global usages and Feedback item lists not rebuilt');
        console.warn('Could not compose alias groups for derived bundle files:', error);
      }
    }
    if (catalog && pinned && composed) {
      try {
        const { groups, aliases } = composed;
        const { items, aliases: importAliases } = globalUsageStampInputs(
          aliasFacts.items,
          aliases,
          groups,
        );
        nextTree[globalUsagesFile] = this.git.writeBlob(
          json({
            stamp: {
              version: 1,
              sourceCommit: h,
              itemsHash: createHash('sha256').update(items).digest('hex'),
              aliasesHash: createHash('sha256').update(importAliases).digest('hex'),
            },
            usages: usageCensus(
              { bundle, aliases, items: aliasFacts.items },
              catalog.entries,
              Object.entries(t).filter(([path]) => path.startsWith('tooltips/')),
            ),
          }),
        );
      } catch (error) {
        // Usages are derived. Failure here must not stop refreshed definitions or the queue.
        console.warn('Could not precompute global usages:', error);
      }
    }
    // The Feedback item lists for this same head. Without pinned categories, or if building them
    // fails, the previous lists carry forward: the Feedback site and Worker keep a consistent pair.
    // The build is deterministic, so it runs again only at the next editor-data commit.
    if (pinned && composed && aliasFacts.categories?.length) {
      try {
        const files = reportItemFiles(
          {
            items: aliasFacts.items,
            categories: aliasFacts.categories,
            aliases: composed.aliases,
            tooltips: bundle.tooltips,
            aliasGroups: composed.groups,
            english: inPlace.translationAge?.english,
          },
          h,
          this.options.generatorSha,
        );
        for (const [path, text] of Object.entries(files)) nextTree[path] = this.git.writeBlob(text);
      } catch (error) {
        // A run annotation as well: the bundle still lands, so the run stays green.
        console.warn('::warning::Feedback item lists not rebuilt');
        console.warn('Could not build the Feedback item lists:', error);
      }
    }
    // Publish the bundle, its Compendium copies, the usages, and the Feedback item lists in one
    // tree. The rest of the tree is carried forward byte-identical.
    const c = this.git.commit(old, nextTree, `Bundle ${h}`, appCredits);
    this.git.cas(ref, old, c);
  }
  async prepareBundle() {
    await new GlobalsPublisher(this).maintainAuthored();
    this.prepareTranslationRoots();
  }

  private prepareTranslationRoots() {
    for (let attempt = 0; attempt < 3; attempt++) {
      const sourceCommit = this.head(this.options.dataBranch);
      const tree = this.git.tree(sourceCommit);
      if (!activeGlobalsFence(this, tree) || !translationRuntimeInstalled(this, tree)) return;
      const live = this.head(this.options.liveBranch);
      const index = this.read<{ destination: string; liveCommit: string }>(
        tree,
        translationRootsPath,
      );
      if (index?.liveCommit === live && index.destination === this.options.liveBranch) return;
      try {
        const roots = translationRoots(this, tree, live, liveGlobalsInput(this, live));
        if (this.head(this.options.liveBranch) !== live)
          throw new RefRace('Translation root index LIVE source moved');
        const next = this.git.commit(
          sourceCommit,
          { ...tree, [translationRootsPath]: this.git.writeBlob(json(roots)) },
          'Index active translation sources',
          appCredits,
        );
        this.git.cas(dataRef(this.options.dataBranch), sourceCommit, next);
        return;
      } catch (error) {
        if (!(error instanceof RefRace)) throw error;
      }
    }
  }

  async refreshTranslationBundle() {
    try {
      const sourceCommit = this.head(this.options.dataBranch);
      const tree = this.git.tree(sourceCommit);
      if (!activeGlobalsFence(this, tree) || !translationRuntimeInstalled(this, tree)) return;
      const live = this.head(this.options.liveBranch);
      const index = this.read<{ destination: string; liveCommit: string }>(
        tree,
        translationRootsPath,
      );
      if (index?.liveCommit !== live || index.destination !== this.options.liveBranch) return;
      const bundle = this.git.head(dataRef('editor-data-bundle'));
      const prior =
        bundle &&
        this.read<{
          sourceCommit: string;
          translationPublish?: { liveCommit: string };
        }>(this.git.tree(bundle), 'bundle.json');
      if (
        prior &&
        prior.sourceCommit === sourceCommit &&
        prior.translationPublish?.liveCommit === live
      )
        return;
      const value = this.translationWork
        ? await this.translationWork.preview(this.git, this.options, sourceCommit, live)
        : await bundleTranslations(
            this,
            tree,
            live,
            new GlobalsPublisher(this).documents(tree, 'tooltips'),
          );
      if (value && value.liveCommit === live && this.head(this.options.liveBranch) === live)
        this.bundle({ sourceCommit, value });
    } catch (error) {
      // Advance the ordinary bundle if a save won the race. Preview failures are optional.
      if (error instanceof RefRace) {
        try {
          this.bundle();
          return;
        } catch {
          // The ordinary bundle published before the check remains available.
        }
      }
      console.warn('Translation readiness refresh unavailable.');
    }
  }

  async publishBundle(materializeRoots = true) {
    if (materializeRoots) this.prepareTranslationRoots();
    this.bundle();
    await this.refreshTranslationBundle();
  }

  async run(prepare = true, refreshTranslations = true) {
    const start = this.options.now();
    const runtime = this.git.tree(this.head(this.options.dataBranch));
    if (!activeGlobalsFence(this, runtime)) return;
    try {
      if (prepare) {
        await drainCurrentSaves(this);
        await new SchedulePreparer(this).drain();
        await this.prepareBundle();
      }
      await new SchedulePreparer(this).drain(true);
      if (this.queue(this.head(this.options.dataBranch)).length) this.bundle();
      const deferred = new Set<string>();
      for (let n = 0; n < 20 && this.options.now() - start < 20 * 60_000; n++) {
        const id = this.queue(this.head(this.options.dataBranch)).find(
          (opId) => !deferred.has(opId),
        );
        if (!id) break;
        if ((await this.operation(id, runtime)) === 'deferred') deferred.add(id);
      }
    } finally {
      this.bundle();
    }
    if (refreshTranslations) await this.refreshTranslationBundle();
  }
}
