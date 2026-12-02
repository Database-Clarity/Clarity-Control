import {
  refuseBaseEnhanced,
  refuseUnpairedEnhancedPublish,
  testNativeAdmission,
} from './baseEnhanced.js';
import { refuseHeldSetBonuses } from './setBonusHold.js';
import { publisherPinPath, refuseUnlowerable } from './elementTags.js';
import { pinProjectsDormantAssociations } from '../../../packages/core/src/associationPublication.js';
import { loadAliases } from './catalog.js';
import {
  pinMergesSandboxPointers,
  consumerAliasScope,
  refuseUnsupportedAliasGroups,
  withSandboxPointers,
} from './sandboxPointers.js';
import {
  pinAppliesInactiveMoves,
  pinRemovesCleared,
  clearedStates,
  storedInactiveMoves,
} from './inactiveMoves.js';
import { z } from 'zod';
import {
  admitToPublishAccount,
  classifyPublishIntent,
  publishAccountPath,
  wholeSelectionCapability,
  wholeSelectionMaxRows,
  heldRowSchema,
  globalsInPlacePath,
  translationAgeEnabled,
  globalsInPlacePublishContract,
  aliasGroupsPath,
  isTextlessDescription,
  permissionsSchema,
  showcaseMaintainerMessage,
  showcaseTooltipHash,
  publishBodySchema,
  publishIntentDigest,
  publishImpactCapability,
  publishImpactSchema,
  publishImpactPagePath,
  publishImpactProgressPath,
  publishContentDigest,
  publishSelectionPartPath,
  stagedPublishCapability,
  stagedPublishPayloadSchema,
  stagedPublishTransportSchema,
  publishImpactPageDigestsSchema,
  publishImpactPages,
  publishImpactRowsDigest,
  isPublishImpactPage,
  publishMonth,
  inactivePublishableHash,
  inactiveRemovalHash,
  inactiveMovesPath,
  tooltipSchema,
  isMovedInactive,
  selectedInactiveMoves,
  resolveAlias,
  sandboxPointersPath,
  publishOpIdSchema,
  publishPayloadSchema,
  stableStringify,
  globalIdSchema,
  hashSchema,
  translationLanguageSchema,
  translationPublishBodySchema,
  translationPublishIntentDigest,
  translationPublishPayloadSchema,
  translationPublishReasons,
  validatePublishTime,
  type Aliases,
  type PublishPayload,
  type StagedPublishPayload,
  type Tooltip,
  type TranslationPublishBody,
  type TranslationPublishPayload,
} from '@clarity/core';
import { unbase64 } from './crypto.js';
import { body, HttpError, json } from './http.js';
import { requireAccess, requireShowcasePublication } from './permissions.js';
import type { Access } from './permissions.js';
import type { GitHub, RepoFile, TreeNode } from './github.js';
import { scheduleIntentPaths, schedulePaths } from '@clarity/core/schedule';
import { switches } from './schedule/store.js';
import type { Env, Identity } from './types.js';
import { inPlaceAdmission } from './globals/inPlace.js';
import {
  requireTranslationLanguages,
  rowIdentity,
  translationPartRows,
  translationPublishEnabled,
  translationReadinessPaths,
  translationRoots,
  translationRowPaths,
  verifyTranslationRows,
  wantsTranslationContract,
} from './translationPublish.js';

const envelopeSchema = z.object({ payload: z.string(), sig: z.string() }).strict();
function requireFallbackReview(
  reviewed: boolean,
  fence: unknown,
  pin: unknown,
  destination: string,
) {
  if (reviewed !== translationAgeEnabled(fence, pin, destination))
    throw new HttpError(
      409,
      'Reload Review changes to review translation fallback for this target.',
    );
}
const logSchema = z.object({
  intentDigest: z.string().nullable(),
  request: z.unknown().optional(),
  result: z.unknown(),
});
const opPaths = (id: string) => [
  `publish/requests/${id}.json`,
  `publish/log/${publishMonth(id)}/${id}.json`,
];
const clearedPublisherMessage =
  'The installed publisher lacks the "clearedRemovals" capability; update it before publishing these rows';
const encoder = new TextEncoder();
const base64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

// One completed value per isolate, keyed by exact secret; no shared in-flight I/O.
let signingCache:
  | {
      secret: string;
      value: { key: CryptoKey; verificationKey: CryptoKey; publicKey: string; fingerprint: string };
    }
  | undefined;
const statusIdsSchema = z.array(publishOpIdSchema).min(1).max(1);
const resultStatusSchema = z.object({
  status: z.enum(['done', 'unchanged', 'stale', 'rejected', 'failed', 'cancelled']),
  code: z.string().optional(),
});
const impactOwnerSchema = z.object({
  impact: z.literal('inspect'),
  opId: publishOpIdSchema,
  requester: z.object({ id: z.number() }),
  repo: z.string(),
  dataBranch: z.string(),
  liveBranch: z.string(),
});
const impactProgressSchema = z.object({
  pages: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  compared: z.number().int().positive().optional(),
  request: envelopeSchema,
});
const kickSchema = z.object({ opId: publishOpIdSchema }).strict();
const heldResultSchema = z.object({ held: z.array(heldRowSchema) });
const refusedGlobalsSchema = z.object({
  globalRefusals: z.array(z.object({ id: globalIdSchema, error: z.string().max(2000) }).strip()),
});
const scopedRowIdentity = { lang: translationLanguageSchema };
const safeResultRow = z
  .discriminatedUnion('kind', [
    z.object({ ...scopedRowIdentity, kind: z.literal('tooltip'), hash: hashSchema }),
    z.object({ ...scopedRowIdentity, kind: z.literal('global'), id: globalIdSchema }),
  ])
  .and(z.object({ reason: z.enum(Object.keys(translationPublishReasons)).optional() }));

/** PKCS8 PEM secret. Only the public SPKI and its fingerprint may leave this module. */
export async function signingKey(env: Env) {
  if (!env.PUBLISH_SIGNING_KEY) throw new HttpError(503, 'Publisher is not enabled');
  if (signingCache?.secret === env.PUBLISH_SIGNING_KEY) return signingCache.value;
  try {
    const der = unbase64(env.PUBLISH_SIGNING_KEY.replace(/-----[^-]+-----|\s/g, ''));
    const key = await crypto.subtle.importKey('pkcs8', der, 'Ed25519', true, ['sign']);
    const jwk = await crypto.subtle.exportKey('jwk', key);
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      {
        kty: 'OKP',
        crv: 'Ed25519',
        x: jwk.x,
      },
      'Ed25519',
      true,
      ['verify'],
    );
    const spki = await crypto.subtle.exportKey('spki', publicKey);
    const pem = `-----BEGIN PUBLIC KEY-----\n${base64(spki)
      .match(/.{1,64}/g)!
      .join('\n')}\n-----END PUBLIC KEY-----\n`;
    const fingerprint = [...new Uint8Array(await crypto.subtle.digest('SHA-256', spki))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const value = { key, verificationKey: publicKey, publicKey: pem, fingerprint };
    signingCache = { secret: env.PUBLISH_SIGNING_KEY, value };
    return value;
  } catch {
    throw new HttpError(503, 'Publisher signing key unavailable');
  }
}
export async function publishKey(env: Env) {
  const { publicKey, fingerprint } = await signingKey(env);
  return json({ algorithm: 'Ed25519', publicKey, fingerprint });
}
function pending(file: RepoFile | null) {
  if (!file) return undefined;
  const raw = JSON.parse(envelopeSchema.parse(file.value).payload);
  return raw?.scope === 'translations'
    ? translationPublishPayloadSchema.parse(raw)
    : raw?.staged
      ? stagedPublishPayloadSchema.parse(raw)
      : publishPayloadSchema.parse(raw);
}
function logged(file: RepoFile | null) {
  return file ? logSchema.parse(file.value) : undefined;
}

function pendingTranslation(file: RepoFile | null) {
  if (!file) return undefined;
  try {
    const raw = JSON.parse(envelopeSchema.parse(file.value).payload);
    const payload = translationPublishPayloadSchema.safeParse(raw);
    if (payload.success) return payload.data;
  } catch {
    // An unreadable request still occupies its ID.
  }
  return { intentDigest: '' };
}

async function signRequest(env: Env, value: unknown) {
  const { key } = await signingKey(env);
  const payload = stableStringify(value);
  const sig = base64(await crypto.subtle.sign('Ed25519', key, encoder.encode(payload)));
  return { payload, sig };
}

/**
 * Admission copy of the publisher's guard (R3): a hash whose batch activation conflicted waits for
 * its resolution before any manual publish. The publisher enforces it again at drain time (I1).
 */
function refuseActivationConflicts(
  listing: readonly TreeNode[] | null | undefined,
  hashes: readonly number[],
  aliases: Aliases,
): void {
  if (!listing?.length) return;
  const names = new Set(listing.map(({ name }) => name));
  const blocked = hashes.filter((hash) => names.has(`${resolveAlias(hash, aliases)}.json`));
  if (blocked.length)
    throw new HttpError(
      409,
      `Tooltip ${blocked[0]} has an unresolved batch activation; resolve it first`,
      {
        hashes: blocked,
      },
    );
}

function admitShowcase(hashes: readonly number[], access: Access, pin: unknown) {
  if (hashes.includes(showcaseTooltipHash)) requireShowcasePublication(access, pin);
}

export async function publish(request: Request, github: GitHub, user: Identity) {
  const raw = await body(request, z.unknown(), 300 * 1024);
  if (new URL(request.url).searchParams.get('upload') === 'selection') {
    const upload = stagedPublishTransportSchema.safeParse(raw);
    if (!upload.success) throw new HttpError(400, 'Invalid publish upload', upload.error.issues);
    if ('part' in upload.data) return stagePublishSelection(request, github, user, upload.data);
    const intent = {
      ...upload.data,
      kind: 'push' as const,
      repo: `${github.env.GITHUB_OWNER}/${github.env.GITHUB_REPO}`,
      dataBranch: github.env.DATA_BRANCH,
      liveBranch: github.env.LIVE_BRANCH,
      requester: { id: user.id, login: user.login },
    };
    return publishWhole(request, github, user, intent, await publishContentDigest(intent));
  }
  if (raw && typeof raw === 'object' && 'scope' in raw && raw.scope === 'translations') {
    if ('rows' in raw && Array.isArray(raw.rows) && raw.rows.length > translationPartRows)
      throw new HttpError(413, 'Reload Review changes to send this publish in smaller parts.', {
        partRows: translationPartRows,
      });
    const scoped = translationPublishBodySchema.safeParse(raw);
    if (!scoped.success) throw new HttpError(400, 'Invalid request', scoped.error.issues);
    return publishTranslations(request, github, user, scoped.data);
  }
  const parsed = publishBodySchema.safeParse(raw);
  if (!parsed.success) throw new HttpError(400, 'Invalid request', parsed.error.issues);
  const value = parsed.data;
  const intent = {
    ...value,
    kind: 'push' as const,
    repo: `${github.env.GITHUB_OWNER}/${github.env.GITHUB_REPO}`,
    dataBranch: github.env.DATA_BRANCH,
    liveBranch: github.env.LIVE_BRANCH,
    requester: { id: user.id, login: user.login },
  };
  const digest = await publishIntentDigest(intent);
  if (value.selection === 'whole') return publishWhole(request, github, user, intent, digest);
  const paths = opPaths(value.opId);
  let checkedHead: string | undefined;
  let generatorAliases: Awaited<ReturnType<typeof loadAliases>> | undefined;
  let aliases: Awaited<ReturnType<typeof loadAliases>> = {};
  // Two create attempts plus a final reconciliation. Without imports, at most 13 requests
  // including token, aliases, and native-markup checks; dependency reads use the shared budget.
  // a final read is mandatory even when the last create timed out after landing.
  for (let attempt = 0; attempt < 3; attempt++) {
    // The publisher's PIN rides in the same read: its build must lower element-tagged text.
    // While scheduled batches are enabled, a names-only listing of the activation conflicts joins
    // the same read (0 extra subrequests; spec "Activation and conflicts", R3).
    const snapshot = await github.publishSnapshot(
      [
        'config/permissions.json',
        ...paths,
        publisherPinPath,
        sandboxPointersPath,
        inactiveMovesPath,
        aliasGroupsPath,
        globalsInPlacePath,
      ],
      [],
      [
        ...(switches.scheduled() ? [{ path: schedulePaths.conflictsDir, depth: 1 as const }] : []),
        { path: 'globals', depth: 1 },
      ],
    );
    const access = requireAccess(permissionsSchema.parse(snapshot.files[0]?.value), user, [
      'maintainer',
      'editor',
    ]);
    admitShowcase(value.hashes, access, snapshot.files[1 + paths.length]?.value);
    if (
      snapshot.files.at(-1)?.value !== undefined &&
      new URL(request.url).searchParams.get('contract') !== globalsInPlacePublishContract
    )
      throw new HttpError(409, 'Reload this page before publishing shared text.');
    const existingLog = logged(snapshot.files[2]);
    // A tombstone wins even if a malformed stray request was injected later.
    const decision = classifyPublishIntent(
      digest,
      existingLog ? undefined : pending(snapshot.files[1]),
      existingLog ? { ...existingLog, intentDigest: existingLog.intentDigest ?? '' } : undefined,
    );
    if (decision.status === 'conflict')
      throw new HttpError(409, 'opId already names another publish intent');
    if (decision.status === 'complete') return json({ opId: value.opId, result: decision.result });
    if (decision.status === 'pending') return json({ opId: value.opId, status: 'pending' }, 202);
    if (attempt === 2) break;
    try {
      // body() already enforced the byte cap and full schema. Only the clock can change.
      validatePublishTime(value.opId, Date.now());
    } catch {
      throw new HttpError(400, 'Publish opId outside creation window');
    }
    if (checkedHead !== snapshot.head) {
      const pin = snapshot.files[1 + paths.length]?.value;
      await refuseUnpairedEnhancedPublish(github, snapshot.head, value.hashes, pin);
      const fence = inPlaceAdmission(
        snapshot.files.at(-1)?.value,
        pin,
        value.hashes,
        github.env.LIVE_BRANCH,
      );
      if (!fence && (value.globals || snapshot.trees[switches.scheduled() ? 1 : 0] != null))
        throw new HttpError(409, 'Complete the shared text migration before publishing.');
      if (fence) {
        // The publisher checks every in-place row. One from before cleared removals must not get one.
        if (!pinRemovesCleared(pin)) {
          const files = await github.files(
            value.hashes.map((hash) => `tooltips/${hash}.json`),
            snapshot.head,
          );
          const documents = files.flatMap((file) => (file ? tooltipSchema.parse(file.value) : []));
          const moves = storedInactiveMoves(snapshot.files[3 + paths.length]);
          if ((await clearedStates(github, snapshot.head, documents, moves)).size)
            throw new HttpError(409, clearedPublisherMessage);
        }
        checkedHead = snapshot.head;
      }
    }
    if (checkedHead !== snapshot.head) {
      // Sandbox picks join the aliases only for a publisher build that merges them itself, so the
      // reviewed digests match what that build records (an older build: a mismatch refuses).
      const pin = snapshot.files[1 + paths.length]?.value;
      const groups = snapshot.files[4 + paths.length];
      if (groups) refuseUnsupportedAliasGroups(groups, pin);
      if (!groups) generatorAliases ??= await loadAliases(github.env, github);
      const pointerFile = pinMergesSandboxPointers(pin) ? snapshot.files[2 + paths.length] : null;
      const scope = groups
        ? await consumerAliasScope(github, groups, pointerFile, value.hashes)
        : undefined;
      aliases =
        scope?.aliases ??
        (pinMergesSandboxPointers(pin)
          ? await withSandboxPointers(github, generatorAliases ?? {}, pointerFile)
          : (generatorAliases ?? {}));
      const canonical = value.hashes.map((hash) => resolveAlias(hash, aliases));
      admitShowcase(canonical, access, pin);
      if (canonical.some((hash, index) => hash !== value.hashes[index]))
        await refuseUnpairedEnhancedPublish(github, snapshot.head, canonical, pin);
      const moves = storedInactiveMoves(snapshot.files[3 + paths.length]);
      if (
        Object.keys(
          selectedInactiveMoves(
            moves,
            value.hashes.map((hash) => resolveAlias(hash, aliases)),
            aliases,
          ),
        ).length &&
        !pinAppliesInactiveMoves(pin)
      )
        throw new HttpError(
          409,
          'The installed publisher lacks the "inactiveMoves" capability; update it before publishing these rows',
        );
      const active = value.hashes.filter(
        (hash) => !isMovedInactive(resolveAlias(hash, aliases), moves),
      );
      const removals = new Map<number, string>();
      const checked = active.length
        ? await refuseBaseEnhanced(github, snapshot.head, active, aliases, [], scope, {
            moves,
            removals,
            testNativeBaseEnhanced: testNativeAdmission(github, pin),
            projectDormantAssociations: pinProjectsDormantAssociations(pin),
          })
        : new Map<number, Tooltip>();
      aliases = scope?.aliases ?? aliases;
      if (removals.size && !pinRemovesCleared(pin))
        throw new HttpError(409, clearedPublisherMessage);
      // A tagged span, `#{name}`, or `<enhanced/>` in a published tooltip or a document it reads
      // (imports, globals 2 and 3) needs a publisher build that lowers it; an older build would
      // export it unlowered.
      for (const document of checked.values())
        refuseUnlowerable(document, { value: pin }, 'published');
      refuseHeldSetBonuses(
        active.flatMap((hash) => checked.get(resolveAlias(hash, aliases)) ?? []),
      );
      if (switches.scheduled()) refuseActivationConflicts(snapshot.trees[0], value.hashes, aliases);
      for (const hash of value.hashes) {
        const canonical = resolveAlias(hash, aliases);
        const removal = isMovedInactive(canonical, moves)
          ? await inactiveRemovalHash(canonical)
          : removals.get(canonical);
        if (removal !== undefined) {
          if (removal !== value.expected[hash])
            throw new HttpError(409, `Tooltip ${hash} changed since review; refresh saved changes`);
          continue;
        }
        const tooltip = checked.get(canonical);
        if (tooltip && isTextlessDescription(tooltip))
          throw new HttpError(422, `Tooltip ${hash} has no text to publish`);
        if (
          !tooltip ||
          (await inactivePublishableHash(
            tooltip,
            aliases,
            moves,
            value.fallbackReview ? 'validation' : undefined,
          )) !== value.expected[hash]
        ) {
          throw new HttpError(409, `Tooltip ${hash} changed since review; refresh saved changes`);
        }
      }
      checkedHead = snapshot.head;
    }
    requireFallbackReview(
      value.fallbackReview !== undefined,
      snapshot.files.at(-1)?.value,
      snapshot.files[1 + paths.length]?.value,
      intent.liveBranch,
    );
    const envelope = await signRequest(github.env, {
      ...intent,
      createdAt: new Date().toISOString(),
      intentDigest: digest,
    });
    try {
      await github.createPublishRequest(snapshot.head, snapshot.tree, paths[0], envelope, user);
      return json({ opId: value.opId, status: 'pending' }, 202);
    } catch {
      // Every write failure is ambiguous. Re-read at the next head, never overwrite a request.
    }
  }
  throw new HttpError(503, 'Publish create unresolved; retry the same opId and body');
}

async function stagePublishSelection(
  request: Request,
  github: GitHub,
  user: Identity,
  part: Extract<z.infer<typeof stagedPublishTransportSchema>, { part: number }>,
) {
  const path = publishSelectionPartPath(user.id, part.opId, part.part);
  const closed = opPaths(part.opId);
  for (let attempt = 0; attempt < 3; attempt++) {
    const snapshot = await github.publishSnapshot(
      ['config/permissions.json', path, publisherPinPath, globalsInPlacePath, ...closed],
      closed,
    );
    const [permissions, saved, pin, fence, queued, log] = snapshot.files;
    const access = requireAccess(permissionsSchema.parse(permissions?.value), user, [
      'maintainer',
      'editor',
    ]);
    admitShowcase(
      part.rows.flatMap((row) => ('hash' in row ? [row.hash] : [])),
      access,
      pin?.value,
    );
    if (
      fence?.value !== undefined &&
      new URL(request.url).searchParams.get('contract') !== globalsInPlacePublishContract
    )
      throw new HttpError(409, 'Reload this page before publishing shared text.');
    if (saved) {
      if (stableStringify(saved.value) !== stableStringify(part.rows))
        throw new HttpError(409, 'This part already contains a different selection.');
      return json({ opId: part.opId, part: part.part }, 202);
    }
    if (queued || log) throw new HttpError(409, 'This selection has already been submitted.');
    const capabilities = (pin?.value as { capabilities?: unknown } | null)?.capabilities;
    if (!Array.isArray(capabilities) || !capabilities.includes(stagedPublishCapability))
      throw new HttpError(409, 'Update the installed publisher before publishing this selection.');
    inPlaceAdmission(
      fence?.value,
      pin?.value,
      part.rows.flatMap((row) => ('hash' in row ? [row.hash] : [])),
      github.env.LIVE_BRANCH,
    );
    try {
      validatePublishTime(part.opId, Date.now());
    } catch {
      throw new HttpError(400, 'Publish opId outside creation window');
    }
    if (attempt === 2) break;
    try {
      await github.createPublishRequestFiles(
        snapshot.head,
        snapshot.tree,
        [{ path, value: part.rows }],
        user,
      );
      return json({ opId: part.opId, part: part.part }, 202);
    } catch {
      /* Reconcile ambiguous writes at a fresh DATA head. */
    }
  }
  throw new HttpError(503, 'Publish upload unresolved; retry the same part.');
}

/**
 * A whole confirmed selection in one request. Only transitioning pairs can require a row read.
 * Admission checks access, the shared text
 * fence and contract, the installed publisher's capability, the opId window, and the schema and
 * byte cap (already applied by `body`). The publisher runs every row check the ordinary route
 * runs here, holds the rows that fail with what depends on them, and publishes the rest. The
 * request and the account index entry land in one commit.
 */
async function publishWhole(
  request: Request,
  github: GitHub,
  user: Identity,
  intent:
    | Omit<PublishPayload, 'createdAt' | 'intentDigest'>
    | Omit<StagedPublishPayload, 'createdAt' | 'intentDigest'>,
  digest: string,
) {
  const staged = 'staged' in intent;
  const hashes = staged ? [] : intent.hashes;
  const rows = staged ? intent.staged.tooltips : hashes.length;
  const globals = staged ? intent.staged.globals : (intent.globals?.length ?? 0);
  if (!staged && rows + globals > wholeSelectionMaxRows)
    throw new HttpError(413, 'Publish this selection in parts.', {
      code: 'whole-selection-too-large',
      maxRows: wholeSelectionMaxRows,
    });
  const paths = opPaths(intent.opId);
  const accountPath = publishAccountPath(user.id);
  for (let attempt = 0; attempt < 3; attempt++) {
    const snapshot = await github.publishSnapshot(
      ['config/permissions.json', ...paths, publisherPinPath, accountPath, globalsInPlacePath],
      [],
      [{ path: 'globals', depth: 1 }],
    );
    const [permissions, queued, log, pin, account, fenceFile] = snapshot.files;
    const access = requireAccess(permissionsSchema.parse(permissions?.value), user, [
      'maintainer',
      'editor',
    ]);
    admitShowcase(hashes, access, pin?.value);
    if (
      fenceFile?.value !== undefined &&
      new URL(request.url).searchParams.get('contract') !== globalsInPlacePublishContract
    )
      throw new HttpError(409, 'Reload this page before publishing shared text.');
    const existingLog = logged(log ?? null);
    const decision = classifyPublishIntent(
      digest,
      existingLog ? undefined : pending(queued ?? null),
      existingLog ? { ...existingLog, intentDigest: existingLog.intentDigest ?? '' } : undefined,
    );
    if (decision.status === 'conflict')
      throw new HttpError(409, 'opId already names another publish intent');
    if (decision.status === 'complete') return json({ opId: intent.opId, result: decision.result });
    if (decision.status === 'pending') return json({ opId: intent.opId, status: 'pending' }, 202);
    if (attempt === 2) break;
    if (!staged) await refuseUnpairedEnhancedPublish(github, snapshot.head, hashes, pin?.value);
    try {
      validatePublishTime(intent.opId, Date.now());
    } catch {
      throw new HttpError(400, 'Publish opId outside creation window');
    }
    // An older publisher would treat this request as an ordinary part and skip the row checks
    // this route leaves to it: never write one it cannot drain. The capability stands in for every
    // older one the ordinary route checks (one build declares them all); a capability gate added
    // to that route later must be added here too unless only newer builds declare it.
    const capabilities = (pin?.value as { capabilities?: unknown } | null)?.capabilities;
    if (!Array.isArray(capabilities) || !capabilities.includes(wholeSelectionCapability))
      throw new HttpError(409, 'Update the installed publisher before publishing in one request.', {
        code: 'whole-selection-unavailable',
      });
    if (intent.impact && !capabilities.includes(publishImpactCapability))
      throw new HttpError(409, 'Generated impact is unavailable until the publisher is updated.');
    if (staged && !capabilities.includes(stagedPublishCapability))
      throw new HttpError(409, 'Update the installed publisher before publishing this selection.');
    const fence = inPlaceAdmission(fenceFile?.value, pin?.value, hashes, intent.liveBranch);
    requireFallbackReview(
      staged ? intent.translationAge === true : intent.fallbackReview !== undefined,
      fenceFile?.value,
      pin?.value,
      intent.liveBranch,
    );
    if (!fence && (globals || snapshot.trees[0] != null))
      throw new HttpError(409, 'Complete the shared text migration before publishing.');
    const createdAt = new Date().toISOString();
    const envelope = await signRequest(github.env, { ...intent, createdAt, intentDigest: digest });
    const index =
      intent.impact === 'inspect'
        ? undefined
        : admitToPublishAccount(account?.value, {
            opId: intent.opId,
            createdAt,
            rows,
            globals,
            status: 'pending',
            held: 0,
            updatedAt: createdAt,
          });
    try {
      await github.createPublishRequestFiles(
        snapshot.head,
        snapshot.tree,
        [
          { path: paths[0], value: envelope },
          ...(index ? [{ path: accountPath, value: index }] : []),
        ],
        user,
      );
      return json({ opId: intent.opId, status: 'pending' }, 202);
    } catch {
      // Every write failure is ambiguous. Re-read at the next head, never overwrite a request.
    }
  }
  throw new HttpError(503, 'Publish create unresolved; retry the same opId and body');
}

async function publishTranslations(
  request: Request,
  github: GitHub,
  user: Identity,
  value: TranslationPublishBody,
) {
  if (!wantsTranslationContract(new URL(request.url)))
    throw new HttpError(409, 'Reload Review changes before publishing translations.');
  const { opId, rows } = value;
  if (rows.some((row) => row.kind === 'tooltip' && row.hash === showcaseTooltipHash))
    throw new HttpError(403, showcaseMaintainerMessage);
  const [requestPath, logPath] = opPaths(opId);
  const reservationPath = scheduleIntentPaths.request(opId);
  const { env } = github;
  const rowPaths = translationRowPaths(rows, env.LIVE_BRANCH);
  const intent = {
    ...value,
    kind: 'push' as const,
    repo: `${env.GITHUB_OWNER}/${env.GITHUB_REPO}`,
    dataBranch: env.DATA_BRANCH,
    liveBranch: env.LIVE_BRANCH,
    requester: { id: user.id, login: user.login },
  };
  const digest = await translationPublishIntentDigest(intent);
  const admissionPaths = ['config/permissions.json', requestPath, logPath, reservationPath];
  // One write attempt per invocation. After an ambiguous write, reconcile at a fresh
  // head without rereading reviewed sources. A new HTTP attempt revalidates before it writes.
  for (const creating of [true, false]) {
    const snapshot = await github.publishSnapshot(
      creating ? [...admissionPaths, ...translationReadinessPaths, ...rowPaths] : admissionPaths,
      [reservationPath],
      creating ? [{ path: schedulePaths.conflictsDir, depth: 1 }] : [],
    );
    const [permissions, queued, logFile, reservation, ...sources] = snapshot.files;
    const access = requireAccess(permissionsSchema.parse(permissions?.value), user, ['translator']);
    requireTranslationLanguages(access, rows);
    const log = logged(logFile);
    const decision = classifyPublishIntent(
      digest,
      log ? undefined : pendingTranslation(queued),
      log ? { ...log, intentDigest: log.intentDigest ?? '' } : undefined,
    );
    if (decision.status === 'conflict')
      throw new HttpError(409, 'opId already names another publish intent');
    if (decision.status === 'complete')
      return json({ opId, result: safeTranslationResult(log?.result, value) });
    if (decision.status === 'pending') return json({ opId, status: 'pending' }, 202);
    // Schedule preparation reserves the publication ID before its signed request exists.
    if (reservation) throw new HttpError(409, 'opId already names another publish intent');
    if (!creating) break;
    if (!translationPublishEnabled(env))
      throw new HttpError(503, 'Translation publishing is not enabled.');
    const roots = translationRoots(sources, env.LIVE_BRANCH);
    if (!roots)
      throw new HttpError(409, 'This destination is not ready for translation publishing.');
    const ageEnabled = translationAgeEnabled(sources[1]?.value, sources[0]?.value, env.LIVE_BRANCH);
    if (rows.some((row) => (row.expectedEnglishFallback !== undefined) !== ageEnabled))
      throw new HttpError(
        409,
        'Reload Review changes to review translation fallback for this target.',
      );
    try {
      validatePublishTime(opId, Date.now());
    } catch {
      throw new HttpError(400, 'Publish opId outside creation window');
    }
    const files = new Map(
      rowPaths.map((path, i) => [path, sources[i + translationReadinessPaths.length] ?? null]),
    );
    await verifyTranslationRows(rows, env.LIVE_BRANCH, files, roots, snapshot.trees[0]);
    const envelope = await signRequest(env, {
      ...intent,
      createdAt: new Date().toISOString(),
      intentDigest: digest,
    });
    try {
      await github.createPublishRequest(snapshot.head, snapshot.tree, requestPath, envelope, user);
      return json({ opId, status: 'pending' }, 202);
    } catch {
      // Reconcile the existing request or log before asking the client to retry.
    }
  }
  throw new HttpError(503, 'Publish create unresolved; retry the same opId and body');
}

async function verifiedTranslationPayload(
  raw: unknown,
  opId: string,
  env: Env,
): Promise<TranslationPublishPayload | undefined> {
  const envelope = envelopeSchema.safeParse(raw);
  if (!envelope.success) return undefined;
  try {
    const { payload, sig } = envelope.data;
    const parsed = translationPublishPayloadSchema.safeParse(JSON.parse(payload));
    if (!parsed.success) return undefined;
    const value = parsed.data;
    if (
      value.opId !== opId ||
      value.repo !== `${env.GITHUB_OWNER}/${env.GITHUB_REPO}` ||
      value.dataBranch !== env.DATA_BRANCH ||
      value.liveBranch !== env.LIVE_BRANCH
    )
      return undefined;
    const { verificationKey } = await signingKey(env);
    if (
      await crypto.subtle.verify('Ed25519', verificationKey, unbase64(sig), encoder.encode(payload))
    )
      return value;
  } catch {
    // A log can legitimately carry a rejected, unverifiable envelope. It has no scoped owner.
  }
  return undefined;
}

function safeTranslationResult(raw: unknown, request: TranslationPublishBody) {
  const result = resultStatusSchema.safeParse(raw);
  const rawRows = (raw as { rows?: unknown } | null)?.rows;
  const rowKey = ({ kind, lang, ...row }: ReturnType<typeof rowIdentity>) =>
    `${kind}/${'hash' in row ? row.hash : row.id}/${lang}`;
  const selected = new Set(request.rows.map((row) => rowKey(rowIdentity(row))));
  const rows = [];
  if (Array.isArray(rawRows)) {
    for (const rawRow of rawRows.slice(0, request.rows.length)) {
      const parsed = safeResultRow.safeParse(rawRow);
      if (!parsed.success) continue;
      const { reason, ...row } = parsed.data;
      if (reason && selected.delete(rowKey(row))) rows.push({ ...row, reason });
    }
  }
  return { status: result.success ? result.data.status : ('failed' as const), rows };
}

export async function publishStatus(request: Request, github: GitHub, user: Identity) {
  const url = new URL(request.url);
  const scoped = wantsTranslationContract(url);
  const pageParameter = url.searchParams.get('impactPage');
  const page = pageParameter === null ? 0 : Number(pageParameter);
  const pageKeys = url.searchParams.getAll('impactPage');
  const parsed = statusIdsSchema.safeParse(url.searchParams.getAll('opId'));
  if (
    !parsed.success ||
    pageKeys.length > 1 ||
    (pageParameter !== null &&
      (scoped || !/^\d+$/.test(pageParameter) || !Number.isSafeInteger(page))) ||
    [...url.searchParams.keys()].some(
      (k) => k !== 'opId' && k !== 'impactPage' && !(scoped && k === 'contract'),
    )
  )
    throw new HttpError(400, 'Supply exactly one opId query parameter');
  const ids = parsed.data;
  // Terminal logs retain per-hash results. A single log per call bounds parse CPU;
  // pending request bodies are never fetched for status.
  const snapshot = await github.publishSnapshot(
    [
      'config/permissions.json',
      ...ids.flatMap(opPaths),
      ...(!scoped
        ? [page ? publishImpactPagePath(ids[0], page) : publishImpactProgressPath(ids[0])]
        : []),
    ],
    ids.map((id) => opPaths(id)[0]),
  );
  const access = requireAccess(permissionsSchema.parse(snapshot.files[0]?.value), user, [
    'maintainer',
    'editor',
    ...(scoped ? ['translator' as const] : []),
  ]);
  if (scoped) {
    const [opId] = ids;
    const logFile = snapshot.files[2];
    const log = logSchema.safeParse(logFile?.value).data;
    const translator = access.role === 'translator';
    // Editors and maintainers can already see every status. Read a pending envelope only
    // when verifying a translator's ownership, at the same pinned DATA head as permissions.
    const [queued] =
      translator && !logFile && snapshot.files[1]
        ? await github.blobs([{ ref: snapshot.head, path: opPaths(opId)[0] }])
        : [];
    const owner = await verifiedTranslationPayload(
      logFile ? log?.request : queued?.value,
      opId,
      github.env,
    );
    if (
      translator &&
      (!owner ||
        owner.requester.id !== user.id ||
        (logFile && owner.intentDigest !== log?.intentDigest))
    )
      return json({ operations: [{ opId, status: 'unknown' }] });
    if (log && owner && owner.intentDigest === log.intentDigest)
      return json({ operations: [{ opId, ...safeTranslationResult(log.result, owner) }] });
  }
  // Fixed projection: no signed requests, tooltips, digests, run errors or repository metadata;
  // a whole selection adds its held rows and refused shared definitions with their reasons.
  return json({
    operations: await Promise.all(
      ids.map(async (opId, i) => {
        const log = logged(snapshot.files[2 + i * 2]);
        const result = resultStatusSchema.safeParse(log?.result);
        // A whole-selection publish names the rows it held and why (row checks, never text).
        const held = heldResultSchema.safeParse(log?.result).data?.held;
        const globalRefusals = refusedGlobalsSchema.safeParse(log?.result).data?.globalRefusals;
        const recorded = log?.result as
          { impact?: unknown; impactPageDigests?: unknown } | undefined;
        const first = publishImpactSchema.safeParse(recorded?.impact).data;
        const pageDigests = publishImpactPageDigestsSchema.safeParse(
          recorded?.impactPageDigests,
        ).data;
        const progress =
          !page && !log ? impactProgressSchema.safeParse(snapshot.files[3]?.value).data : undefined;
        const requester =
          progress?.request ?? (first && envelopeSchema.safeParse(log?.request).data);
        let inspect: z.infer<typeof impactOwnerSchema> | undefined;
        if (requester) {
          try {
            const signed = impactOwnerSchema.safeParse(JSON.parse(requester.payload)).data;
            const { env } = github;
            if (
              signed?.opId === opId &&
              signed.repo === `${env.GITHUB_OWNER}/${env.GITHUB_REPO}` &&
              signed.dataBranch === env.DATA_BRANCH &&
              signed.liveBranch === env.LIVE_BRANCH &&
              (await crypto.subtle.verify(
                'Ed25519',
                (await signingKey(env)).verificationKey,
                unbase64(requester.sig),
                encoder.encode(requester.payload),
              ))
            )
              inspect = signed;
          } catch {
            // A malformed log never exposes generated output.
          }
        }
        if ((first || page || progress) && inspect?.requester.id !== user.id)
          return { opId, status: 'unknown' };
        const impact = page ? publishImpactSchema.safeParse(snapshot.files[3]?.value).data : first;
        const bound =
          first?.approval.opId === opId &&
          impact &&
          pageDigests?.length === publishImpactPages(first.total) &&
          isPublishImpactPage(first, page, impact) &&
          pageDigests[page] === (await publishImpactRowsDigest(impact.rows));
        return {
          opId,
          ...(bound ? { impact } : {}),
          ...(progress
            ? {
                progress: {
                  pages: Math.max(0, progress.pages - 1),
                  total: progress.total,
                  compared: progress.compared,
                },
              }
            : {}),
          ...(held?.length ? { held } : {}),
          ...(globalRefusals?.length ? { globalRefusals } : {}),
          status: log
            ? result.success
              ? result.data.status
              : 'failed'
            : snapshot.files[1 + i * 2]
              ? 'pending'
              : 'unknown',
        };
      }),
    ),
  });
}

export async function publishKick(request: Request, github: GitHub, user: Identity) {
  const { opId } = await body(request, kickSchema, 1024);
  const paths = opPaths(opId);
  const snapshot = await github.publishSnapshot(['config/permissions.json', ...paths], paths);
  const access = requireAccess(permissionsSchema.parse(snapshot.files[0]?.value), user, [
    'maintainer',
    'editor',
    'translator',
  ]);
  if (access.role === 'translator') {
    const terminal = !!snapshot.files[2];
    const [file] =
      terminal || snapshot.files[1]
        ? await github.blobs([{ ref: snapshot.head, path: paths[terminal ? 1 : 0] }])
        : [];
    const log = terminal ? logSchema.safeParse(file?.value).data : undefined;
    const owner = await verifiedTranslationPayload(
      terminal ? log?.request : file?.value,
      opId,
      github.env,
    );
    if (
      !owner ||
      owner.requester.id !== user.id ||
      (terminal && owner.intentDigest !== log?.intentDigest)
    )
      throw new HttpError(403, 'Permission denied');
    if (!terminal) requireTranslationLanguages(access, owner.rows);
  }
  if (snapshot.files[2] || !snapshot.files[1])
    throw new HttpError(409, 'Publish request is not pending');
  await signingKey(github.env); // Kicks remain disabled until the enable-time secret is installed.
  await github.kickPublish(opId);
  return json({ opId, status: 'pending' }, 202);
}
