import {
  clearedReviewHash,
  enhancedPairPublishMessage,
  inactivePublishableHash,
  isMovedInactive,
  translationExpectedDigest,
  usesEnglishFallback,
  type FallbackReview,
  type PublishImpactApproval,
  type Tooltip,
} from '@clarity/core';
import { languageLabel } from '../../languageLabels';
import { errorMessage } from '../../services/http';
import {
  getPublishImpact,
  kickPublish,
  postPublish,
  PublishHttpError,
  type PublishBody,
} from '../../services/publisher/api';
import { newOpId } from '../../services/publisher/ulid';
import { translationRequestRow } from '../../services/translationPublish';
import { sameUser, useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { publishLanguages } from '../auth/permissions';
import { publishMoves } from './cleared';
import { neededGlobals } from './globalsPending';
import { publishedOf } from './globalRows';
import type { LaneEntry } from './lanes';
import { canPush, type PendingTooltip } from './model';
import { publishDependencies } from './publishDependencies';
import { reviewEnhancedPairs, reviewPairCandidates } from './publishPairs';
import {
  activeGlobals,
  activeHashes,
  publishChunks,
  PublishClosureLimitError,
  publishTiming,
  publishingAlready,
  usePublishState,
  type PublishInput,
} from './publishDriver';
import { publishedFor, usePublished } from './published';
import { publishDriver } from './publisher';
import { useReviewSession } from './session';

/** The chosen rows, and the new globals they use: those publish along or hold the rows back. */
export function withNeededGlobals(
  chosen: PendingTooltip[],
  pending: PendingTooltip[],
  inFlight: ReadonlySet<number>,
  data: EditorData,
  evaluationAt = Date.now(),
) {
  const needed = neededGlobals(chosen, pending, data, evaluationAt);
  for (const { global, by } of needed) {
    if (global.unpublishable)
      throw new Error(
        `${by.name} uses the new global ${global.name}, which can't be published yet. ${global.unpublishable}`,
      );
    if (inFlight.has(global.tooltip.hash))
      throw new Error(
        `${by.name} uses the new global ${global.name}, which is being published. Publish it once that is live.`,
      );
  }
  return {
    picked: [...chosen, ...needed.map(({ global }) => global)],
    needed: new Map(needed.map(({ global, by }) => [global, by.name])),
  };
}

/** The chosen tooltips' requests; globals join the first (`queuePublish`). */
export function planReviewedPublish(
  chosen: PendingTooltip[],
  pending: PendingTooltip[],
  data: EditorData,
  fallbackReview?: FallbackReview,
) {
  const entries = chosen.filter(({ part }) => !part?.pending);
  const { bundle, aliases } = data;
  const byHash = usePublished.getState().byHash;
  const pendingByHash = new Map(
    pending
      .filter((entry) => !entry.markerOnly && !entry.part?.pending)
      .map((entry) => [entry.tooltip.hash, entry]),
  );
  const inputs = entries.map(({ tooltip, name, pushed, inactiveChange, inactiveAliases }) => ({
    tooltip,
    hash: tooltip.hash,
    name,
    pushed,
    previous: bundle.pushed[tooltip.hash],
    consumers: inactiveChange === 'remove' ? 1 : Object.keys(tooltip.text).length,
    removal:
      inactiveChange === 'remove' ||
      inactiveAliases?.some((hash) => isMovedInactive(hash, bundle.inactiveMoves)),
  }));
  const published: Record<number, Tooltip | null | undefined> = {};
  if (inputs.some(({ removal }) => removal)) {
    const versions = entries.map(({ tooltip, pushed, inactiveChange }) => ({
      hash: tooltip.hash,
      pushed,
      // A canonical removal marker records absence even when the archive retains old text.
      version:
        inactiveChange === 'restore'
          ? { status: 'ready' as const, tooltip: null }
          : publishedFor(byHash, tooltip.hash, pushed),
    }));
    if (versions.some(({ version }) => version?.status === 'missing'))
      throw new Error('Some selected changes need published versions that could not be recovered.');
    if (versions.some(({ version }) => version?.status === 'error'))
      throw new Error('Refresh Review to retry loading the published versions.');
    if (versions.some(({ version }) => version?.status !== 'ready'))
      throw new Error('Wait for the published versions to load, then publish again.');
    for (const { hash, pushed, version } of versions)
      if (version?.status === 'ready')
        published[hash] = pushed === undefined ? undefined : version.tooltip;
  }
  const dependencies = publishDependencies(
    bundle.tooltips,
    aliases,
    new Set(pendingByHash.keys()),
    entries.map((entry) => entry.tooltip),
    {
      moves: publishMoves(data, entries),
      published,
      ...(fallbackReview && {
        savedText: (tooltip: Tooltip, lang: keyof Tooltip['text']) =>
          lang !== 'en' &&
          (fallbackReview.tooltips[tooltip.hash]?.includes(lang) ||
            usesEnglishFallback(tooltip, lang, 'validation'))
            ? tooltip.text.en?.text
            : tooltip.text[lang]?.text,
        publishedText: (tooltip: Tooltip, lang: keyof Tooltip['text']) =>
          lang !== 'en' && bundle.translationFallbacks?.tooltips[tooltip.hash]?.languages[lang]
            ? tooltip.text.en?.text
            : tooltip.text[lang]?.text,
      }),
    },
  );
  for (const pair of reviewEnhancedPairs(reviewPairCandidates(pending, data), byHash)) {
    const base = dependencies.get(pair.base);
    const enhanced = dependencies.get(pair.enhanced);
    if (!!base !== !!enhanced) throw new Error(enhancedPairPublishMessage(pair));
    if (base && enhanced) {
      if (!base.includes(pair.enhanced)) base.push(pair.enhanced);
      if (!enhanced.includes(pair.base)) enhanced.push(pair.base);
    }
  }
  const missing = new Set([...dependencies.values()].flat());
  for (const { tooltip } of entries) missing.delete(tooltip.hash);
  if (missing.size) {
    const names = [...missing].map((hash) => pendingByHash.get(hash)!.name);
    throw new Error(`Include ${new Intl.ListFormat('en').format(names)} before publishing.`);
  }
  const planned = inputs.map((input) => ({
    ...input,
    dependencies: dependencies.get(input.hash),
  }));
  try {
    if (!publishDriver.whole) publishChunks(planned);
  } catch (reason) {
    if (reason instanceof PublishClosureLimitError) {
      const names = new Map(entries.map(({ tooltip, name }) => [tooltip.hash, name]));
      const format = new Intl.ListFormat('en');
      const groups = reason.groups.map(
        ({ hashes, consumers }) =>
          `A group requiring ${consumers} tooltip languages includes ${format.format(
            hashes.map((hash) => names.get(hash) ?? `Tooltip ${hash}`),
          )}.`,
      );
      throw new Error(`${reason.message} ${groups.join(' ')}`);
    }
    throw reason;
  }
  return planned;
}

/** Why these translations cannot be confirmed yet: each is shown against its signed live version. */
export function unreadyComparison(chosen: readonly PendingTooltip[]): string | undefined {
  const byHash = usePublished.getState().byHash;
  const statuses = new Set(chosen.map((entry) => publishedOf(entry, byHash)?.status ?? 'loading'));
  if (statuses.has('changed'))
    return 'Some of these changed after this list was built. Refresh to review them.';
  if (statuses.has('missing'))
    return 'Some selected changes need published versions that could not be recovered.';
  if (statuses.has('error')) return 'Refresh Review to retry loading the published versions.';
  return statuses.has('loading')
    ? 'Wait for the published versions to load, then publish again.'
    : undefined;
}

/**
 * A translator's publish: the confirmed rows as scoped requests of their languages only. The rows
 * and their reviewed facts come from the bundle; the Worker and the publisher check them again.
 */
export async function queueTranslations(
  chosen: readonly LaneEntry[],
  data: EditorData,
): Promise<boolean> {
  const { user } = useAuthStore.getState();
  const languages = publishLanguages(user);
  if (!chosen.length || useReviewSession.getState().pushing) return false;
  useReviewSession.setState({ pushing: true, notice: undefined, error: undefined });
  try {
    const reviewed = await Promise.all(
      chosen.map(
        async ({ lane }) =>
          lane.row?.status === 'ready' &&
          (await translationExpectedDigest(lane.saved)) === lane.row.expected,
      ),
    );
    if (
      useDataStore.getState().data !== data ||
      !sameUser(useAuthStore.getState().user, user) ||
      !reviewed.every(Boolean) ||
      chosen.some(({ lane }) => !languages.includes(lane.lang))
    )
      throw new Error('The list changed. Review it and publish again');
    const rows = chosen.flatMap(({ lane, name }) =>
      lane.row?.status === 'ready'
        ? [
            {
              row: translationRequestRow(lane.row, data.bundle.translationFallbacks !== undefined),
              name: languages.length > 1 ? `${name} (${languageLabel(lane.lang)})` : name,
            },
          ]
        : [],
    );
    await publishDriver.createTranslations(rows, user!.translationPublish!.partRows);
    return true;
  } catch (reason) {
    useReviewSession.setState({ error: `${errorMessage(reason).replace(/[.!?]*$/, '.')}` });
    return false;
  } finally {
    useReviewSession.setState({ pushing: false });
  }
}

/**
 * Flag-on counterpart of `publishReviewed`: digest what the confirm dialog listed, then hand the
 * set to the publisher, which stores it (stable opId) before anything is sent. Returns as soon as
 * the operation is stored; progress and the result arrive through the publish state. The `pushing`
 * lock only covers hashing and the local write, so the editor stays usable while a run goes live.
 */
export async function queuePublish(
  inputs: ReturnType<typeof planReviewedPublish>,
  chosen: readonly PendingTooltip[],
  data: EditorData,
  isMounted: () => boolean,
  impact?: PublishImpactApproval,
  fallbackReview?: FallbackReview,
): Promise<boolean> {
  const user = useAuthStore.getState().user;
  const session = useReviewSession.getState();
  const globals = selectedGlobals(chosen);
  if (!canPush(user) || !(inputs.length || globals.length) || session.pushing) return false;
  useReviewSession.setState({ pushing: true, notice: undefined, error: undefined });
  try {
    const reviewed = await reviewedInputs(inputs, chosen, data);
    // Hashing is asynchronous: never submit after leaving the page, changing account/role, or
    // replacing the reviewed snapshot. The server re-verifies these exact digests anyway.
    if (
      !isMounted() ||
      !sameUser(useAuthStore.getState().user, user) ||
      useDataStore.getState().data !== data
    )
      return false;
    // A confirmation can outlive the rows it listed: another publish may hold them by now.
    const { ops } = usePublishState.getState();
    const held = activeHashes(ops);
    const heldGlobals = activeGlobals(ops);
    if (
      reviewed.some(({ hash }) => held.has(hash)) ||
      globals.some(({ id }) => heldGlobals.has(id))
    )
      throw new Error(publishingAlready);
    if (fallbackReview)
      await publishDriver.create(reviewed, globals, !!data.bundle.globalsPending, impact, fallbackReview);
    else if (impact) await publishDriver.create(reviewed, globals, !!data.bundle.globalsPending, impact);
    else await publishDriver.create(reviewed, globals, !!data.bundle.globalsPending);
    return true;
  } catch (reason) {
    useReviewSession.setState({ error: `${errorMessage(reason).replace(/[.!?]*$/, '.')}` });
    return false;
  } finally {
    useReviewSession.setState({ pushing: false });
  }
}

function selectedGlobals(chosen: readonly PendingTooltip[]) {
  return chosen.flatMap(({ part }) =>
    part?.pending ? [{ id: part.pending.id, expected: part.pending.digest, name: part.name }] : [],
  );
}

function reviewedInputs(
  inputs: ReturnType<typeof planReviewedPublish>,
  chosen: readonly PendingTooltip[],
  data: EditorData,
): Promise<PublishInput[]> {
  const moves = publishMoves(data, chosen);
  return Promise.all(
    inputs.map(async ({ tooltip, ...input }) => {
      const marker = await inactivePublishableHash(
        tooltip, data.aliases, moves, data.bundle.translationFallbacks ? 'validation' : undefined,
      );
      // A clear is reviewed as this text against the published version it removes.
      return moves[input.hash]?.cleared
        ? { ...input, marker, digest: await clearedReviewHash(tooltip, input.pushed) }
        : { ...input, digest: marker };
    }),
  );
}

export async function inspectReviewedPublish(
  inputs: ReturnType<typeof planReviewedPublish>,
  chosen: readonly PendingTooltip[],
  data: EditorData,
  signal: AbortSignal,
  onProgress?: (message: string) => void,
  fallbackReview?: FallbackReview,
) {
  const user = useAuthStore.getState().user;
  const globals = selectedGlobals(chosen);
  if (!publishDriver.whole)
    throw new Error(
      'The installed publisher does not support inspecting and publishing this selection in one request.',
    );
  const reviewed = await reviewedInputs(inputs, chosen, data);
  signal.throwIfAborted();
  if (
    !canPush(user) ||
    !sameUser(useAuthStore.getState().user, user) ||
    useDataStore.getState().data !== data
  )
    throw new Error('The list changed. Review it and try again.');
  const started = Date.now();
  const opId = newOpId(started);
  const body: PublishBody = {
    opId,
    selection: 'whole',
    hashes: reviewed.map(({ hash }) => hash),
    expected: Object.fromEntries(reviewed.map(({ hash, digest }) => [hash, digest])),
    ...(globals.length ? { globals: globals.map(({ id, expected }) => ({ id, expected })) } : {}),
    ...(fallbackReview && { fallbackReview }),
    impact: 'inspect',
  };
  const retryable = (reason: unknown) =>
    reason instanceof PublishHttpError &&
    (reason.status === 0 || reason.status === 429 || reason.status >= 500);
  let resend = true;
  let lastProgress = '';
  let nextKick = started + publishTiming.waitingMs;
  for (;;) {
    signal.throwIfAborted();
    if (!sameUser(useAuthStore.getState().user, user) || useDataStore.getState().data !== data)
      throw new Error('The list changed. Review it and try again.');
    try {
      if (resend) {
        await postPublish(body, !!data.bundle.globalsPending, signal, (completed, total) =>
          onProgress?.(`Sending ${completed} of ${total} selected rows…`),
        );
        onProgress?.('Checking generated publish impact…');
        resend = false;
      }
      const result = await getPublishImpact(opId, signal, 0, (completed, total, compared) => {
        const message = compared
          ? `Compared ${compared} output rows across consumers…`
          : `Saved ${completed} of ${total} impact pages…`;
        if (message !== lastProgress) {
          lastProgress = message;
          nextKick = Date.now() + publishTiming.waitingMs;
          onProgress?.(message);
        }
      });
      if (result === 'unknown') resend = true;
      else if (result) return result;
      else if (Date.now() >= nextKick) {
        nextKick = Date.now() + publishTiming.waitingMs;
        try {
          await kickPublish(opId, signal);
        } catch (reason) {
          // A terminal RECORD can win the race between checking status and kicking.
          if (reason instanceof PublishHttpError && reason.status === 409) continue;
          throw reason;
        }
      }
    } catch (reason) {
      signal.throwIfAborted();
      if (!retryable(reason)) throw reason;
    }
    await new Promise<void>((resolve) =>
      setTimeout(resolve, publishTiming.pollMs(Date.now() - started)),
    );
  }
}
