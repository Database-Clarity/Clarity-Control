import {
  globalAggregateKind,
  globalReferenceSpans,
  stableStringify,
  type Lang,
} from '@clarity/core';
import { save, SaveRefusal, UnauthorizedError, type Change, type SaveResult } from '../api';
import { changeKey, draftKey, type DraftKey } from '../draftKeys';
import { errorMessage } from '../http';
import { withReturning } from '../../features/conflicts/returning';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { writeSaveReceipt, type Drafts } from '../draftStorage';
import { newOpId } from '../publisher/ulid';
import { translationStateOf } from '../translationAge';
import { acceptSaved } from './drafts';
import { fitsSaveRequest, jsonBytes, planSaveParts, saveRequestLimits } from './requestSize';
import { atomicSave } from './atomicSave';
import { useLateSaves } from './lateSaves';
import { earlierSave, SaveWait, stageCurrentSave } from './stagedCurrentSave';
import { useSaveState, type SaveReview } from './state';
import { hasRecoveryOnlyDraft, recoveryOnlySaveMessage } from './openReview';

type CurrentResult = { accepted: Set<DraftKey> } & (
  | { kind: 'saved'; commit: string; skippedConfirmations?: number }
  | { kind: 'interrupted'; commit?: string }
  | { kind: 'failed'; error: string; reload?: boolean; refused?: DraftKey }
  | { kind: 'conflicts'; result: Extract<SaveResult, { kind: 'conflicts' }>; kept: Change[] }
);

/** A large save this review queued without hearing what became of it: Retry asks first. */
const unanswered = new WeakMap<SaveReview, { stageId: string; receiptId: string }>();

export function saveRemainder(review: SaveReview, accepted: ReadonlySet<DraftKey>): SaveReview {
  return {
    changes: review.changes.filter((change) => !accepted.has(changeKey(change))),
    submitted: Object.fromEntries(
      Object.entries(review.submitted).filter(([key]) => !accepted.has(draftKey(key))),
    ),
  };
}

/**
 * `left` and every row that uses a new name only a left-out global brings, again and again: such a
 * row would save a name nobody defines, or one another global may take meanwhile.
 */
export function withDependents(
  changes: readonly Change[],
  left: ReadonlySet<DraftKey>,
): Set<DraftKey> {
  const out = new Set(left);
  for (;;) {
    const names = changes.flatMap(({ global, base, next }) =>
      global && out.has(global) && !next.archive && base?.custom?.name !== next.custom?.name
        ? [{ kind: globalAggregateKind(next.hash), name: next.custom!.name }]
        : [],
    );
    const uses = changes.filter(
      (change) =>
        !out.has(changeKey(change)) &&
        Object.values(change.next.text).some(({ text }) =>
          names.some(
            ({ kind, name }) =>
              text.includes(name) &&
              globalReferenceSpans(text, kind).some((span) => span.name === name),
          ),
        ),
    );
    if (!uses.length) return out;
    for (const change of uses) out.add(changeKey(change));
  }
}

/**
 * Names, new globals, and removals touch texts only the publisher can read, so such a save goes
 * through the staged route. The Worker decides the same way; this only saves the round trip.
 */
const needsPublisher = ({ global, base, next }: Change) =>
  !!global &&
  (!base ||
    !!next.archive ||
    base.custom?.name !== next.custom?.name ||
    (!!base.text.en && !next.text.en));

const stamps = new Set(['updatedAt', 'updatedBy', 'sourceUpdatedAt', 'snapshotAt']);
/** What a draft holds, whoever wrote it and whenever. */
const contentOf = ({ next, translationRevisions = {} }: Drafts[string]) =>
  stableStringify([
    JSON.parse(JSON.stringify(next, (key, value) => (stamps.has(key) ? undefined : value))),
    translationRevisions,
  ]);

/**
 * Why `changes` of an open review cannot be saved now: one of its drafts was changed or discarded
 * since, in another tab, and the review would save what the person gave up there. Once the save is
 * `running`, only a discard counts: a newer edit stays as a draft on the saved text. A large save
 * without an answer may have landed, which clears its drafts: its Retry asks about that first.
 */
export function outdatedReview(
  review: SaveReview,
  changes: readonly Change[],
  running = false,
): string | undefined {
  if (unanswered.has(review)) return;
  const { drafts } = useDraftStore.getState();
  const outdated = changes.some((change) => {
    const key = changeKey(change);
    const sent = review.submitted[key];
    const now = drafts[key];
    return sent && (!now || (!running && now !== sent && contentOf(now) !== contentOf(sent)));
  });
  if (outdated)
    return 'A draft in this review was changed or discarded in another tab. Close this review, then open it again';
}

export async function saveCurrent({
  prepared,
  review,
  data,
  message,
  noTranslationImpact,
  sameSession,
  accountChanged,
}: {
  prepared: Change[];
  review: SaveReview;
  data: EditorData;
  message: string;
  noTranslationImpact: boolean;
  sameSession(): boolean;
  accountChanged(): boolean;
}): Promise<CurrentResult> {
  const accepted = new Set<DraftKey>();
  const owner = typeof indexedDB === 'undefined' ? null : useDraftStore.getState().owner;
  const previous = useSaveState.getState().progress.done;
  const total = previous + prepared.length;
  const mark = (failed: string | null = null) => {
    if (useSaveState.getState().review === review)
      useSaveState.setState({
        progress: {
          phase: failed ? 'failed' : 'saving',
          done: previous + accepted.size,
          total,
          failed,
          confirmed: [
            ...new Set([...(useSaveState.getState().progress.confirmed ?? []), ...accepted]),
          ],
        },
      });
  };
  const onSafe = (safe: boolean) => {
    if (!accountChanged() && useSaveState.getState().review === review)
      useSaveState.setState(({ progress }) => ({ progress: { ...progress, safe } }));
  };
  const fail = (message: string, reload = false): CurrentResult => {
    const error = message.replace(/\.+$/, '');
    mark(error);
    return { kind: 'failed', accepted, error, reload };
  };

  let commit: string | undefined;
  let skippedConfirmations = 0;
  let waited = false;
  const stopped = (chunk: Change[]): CurrentResult | undefined => {
    if (accountChanged() || useSaveState.getState().review !== review)
      return { kind: 'interrupted', accepted, commit };
    if (!sameSession()) return fail('Your login changed. Close this review and check your role');
    if (useDraftStore.getState().external)
      return fail('Another tab changed your drafts. Choose Reload or Keep mine first');
    const outdated = outdatedReview(review, chunk, true);
    if (outdated) return fail(outdated);
    const current = useDataStore.getState().data;
    if (hasRecoveryOnlyDraft(chunk, review.submitted, current))
      return fail(recoveryOnlySaveMessage);
    // After waiting for the hourly limit the data may be newer; the server merges or refuses.
    if (current !== data && !waited)
      return fail('The save snapshot changed. Review the current validation before saving');
  };
  mark();
  try {
    const chunk = prepared;
    const tooltips = chunk.filter((change) => !change.global);
    const globals = chunk.length - tooltips.length;
    const parts =
      globals || fitsSaveRequest(chunk, message, noTranslationImpact)
        ? [chunk]
        : planSaveParts(chunk, message, noTranslationImpact);
    {
      const stop = stopped(chunk);
      if (stop) return stop;
      const submitted = Object.fromEntries(
        chunk.flatMap((change) => {
          const draft = review.submitted[changeKey(change)];
          return draft ? [[changeKey(change), draft]] : [];
        }),
      );
      let stageId =
        chunk.some(needsPublisher) ||
        globals > saveRequestLimits.globals ||
        // Parts carry tooltips only, so a save with globals whose tooltips need them is staged.
        (globals > 0 && planSaveParts(tooltips, message, noTranslationImpact).length > 1) ||
        parts.length > 6 ||
        chunk.length > saveRequestLimits.changes ||
        (parts.length > 1 && jsonBytes(chunk) > 512 * 1024) ||
        parts.some(
          (part) => !fitsSaveRequest(part, message, noTranslationImpact, saveRequestLimits.atomic),
        )
          ? newOpId()
          : undefined;
      let earlier = unanswered.get(review);
      unanswered.delete(review);
      const receipt = {
        // Retry keeps the earlier attempt's receipt, so one outcome clears it.
        id: owner ? earlier?.receiptId || crypto.randomUUID() : '',
        at: Date.now(),
        submitted,
        tooltips: chunk.filter((change) => !change.global).map(({ next }) => next),
        confirmed: false,
      };
      const beforeWrite = () => {
        const stop = stopped(chunk);
        if (stop) throw new Error(stop.kind === 'failed' ? stop.error : 'The save review closed');
      };
      const proceeding = () =>
        !accountChanged() &&
        sameSession() &&
        useSaveState.getState().review === review &&
        !useDraftStore.getState().external;
      let wroteReceipt = false;
      let queued = false;
      const attempt = async (): Promise<SaveResult | CurrentResult> => {
        wroteReceipt = false;
        queued = false;
        // A rename it already landed would otherwise come back as a conflict with itself.
        const asked = earlier;
        earlier = undefined;
        const known =
          asked &&
          (await earlierSave(asked.stageId, chunk, proceeding).catch((error: unknown) => {
            // Still unknown: the next Retry must ask again.
            if (!(error instanceof SaveRefusal)) unanswered.set(review, asked);
            throw error;
          }));
        if (known) {
          stageId = asked.stageId;
          return known;
        }
        if (owner && (stageId || parts.length === 1)) {
          await writeSaveReceipt(owner, receipt.id, { ...receipt, stageId });
          wroteReceipt = true;
          const stop = stopped(chunk);
          if (stop) {
            await writeSaveReceipt(owner, receipt.id);
            return stop;
          }
        }
        return stageId
          ? stageCurrentSave(
              stageId,
              chunk,
              message,
              noTranslationImpact,
              proceeding,
              (uploaded) => {
                if (accountChanged() || useSaveState.getState().review !== review) return;
                useSaveState.setState({
                  progress: {
                    phase: uploaded === null ? 'landing' : 'staging',
                    done: previous + accepted.size + (uploaded ?? chunk.length),
                    total,
                    failed: null,
                    safe: useSaveState.getState().progress.safe,
                    confirmed: useSaveState.getState().progress.confirmed,
                  },
                });
              },
              () => {
                beforeWrite();
                queued = true;
              },
              onSafe,
            ).catch((error: unknown) => {
              if (queued && !(error instanceof SaveRefusal))
                unanswered.set(review, { stageId: stageId!, receiptId: receipt.id });
              throw error;
            })
          : parts.length > 1
            ? atomicSave(
                parts,
                message,
                noTranslationImpact,
                beforeWrite,
                async (tooltips) => {
                  if (owner) {
                    await writeSaveReceipt(owner, receipt.id, { ...receipt, tooltips });
                    wroteReceipt = true;
                  }
                },
                onSafe,
              )
            : save(chunk, message, noTranslationImpact, onSafe);
      };
      let result: SaveResult | CurrentResult;
      for (;;) {
        try {
          result = await attempt();
        } catch (error) {
          // The refusal is shown now: a later visit must not report it again.
          if (
            (error instanceof SaveRefusal ||
              (error instanceof UnauthorizedError && wroteReceipt && !queued)) &&
            owner
          )
            await writeSaveReceipt(owner, receipt.id).catch(() => {});
          if (!(error instanceof SaveWait)) throw error;
          // The hourly limit: nothing was uploaded. Wait, then go on by itself.
          waited = true;
          while (Date.now() <= error.retryAt) {
            const stop = stopped(chunk);
            if (stop) return stop;
            useSaveState.setState(({ progress }) => ({
              progress: { ...progress, phase: 'waiting', retryAt: error.retryAt },
            }));
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
          mark();
          stageId = newOpId();
          continue;
        }
        if (result.kind !== 'stage') break;
        stageId = newOpId();
      }
      if ('accepted' in result) return result;
      if (owner && result.kind !== 'saved')
        void writeSaveReceipt(owner, receipt.id).catch(() => {});
      if (result.kind === 'conflicts')
        result = { ...result, conflicts: await Promise.all(result.conflicts.map(withReturning)) };
      if (accountChanged() && result.kind !== 'saved')
        return { kind: 'interrupted', accepted, commit };
      if (result.kind === 'conflicts') {
        const conflicted = new Set(result.conflicts.map(changeKey));
        return {
          kind: 'conflicts',
          accepted,
          result,
          kept: chunk.filter((change) => !conflicted.has(changeKey(change))),
        };
      }
      if (result.kind === 'retry') return fail(result.error);
      commit = result.commit;
      const expected = new Set(chunk.map(changeKey));
      const returned = [
        ...result.tooltips.map(({ hash }) => hash),
        ...(result.globals ?? []).map(({ id }) => id),
      ];
      if (returned.length !== expected.size || returned.some((key) => !expected.delete(key))) {
        return fail(
          `Remote save ${commit} succeeded, but returned an incomplete set. Drafts are retained. Close this dialog and reload data before continuing`,
          true,
        );
      }
      for (const change of chunk) {
        // The server refuses a global's confirmation it cannot use, instead of skipping it.
        if (!change.translationRevisions || change.global) continue;
        const tooltip = result.tooltips.find(({ hash }) => hash === change.hash)!;
        for (const [lang, proof] of Object.entries(change.translationRevisions))
          if (
            !proof.restore &&
            (tooltip.archive ||
              !tooltip.text.en ||
              translationStateOf(tooltip, lang as Lang).reason === 'numbers')
          )
            skippedConfirmations++;
      }
      try {
        if (owner)
          await writeSaveReceipt(owner, receipt.id, {
            ...receipt,
            // A large save can land long after it was sent; the overlay counts from here.
            at: Date.now(),
            commit,
            tooltips: result.tooltips,
            globals: result.globals,
            stageId,
            savedAt: result.savedAt,
            confirmed: true,
          });
        if (accountChanged()) return { kind: 'interrupted', accepted, commit };
        acceptSaved(submitted, result.tooltips, commit, [], result.savedAt, result.globals);
        for (const change of chunk) accepted.add(changeKey(change));
        useLateSaves.getState().saved(accepted);
        const drafts = useDraftStore.getState();
        await drafts.flush();
        if (accountChanged()) return { kind: 'interrupted', accepted, commit };
        if (useDraftStore.getState().error)
          throw new Error('The saved result could not be reconciled with local draft storage');
      } catch (error) {
        return fail(
          `Remote save ${commit} succeeded, but local reconciliation failed. ${errorMessage(error)}. Close this dialog and reload data before continuing`,
          true,
        );
      }
      mark();
    }
    if (!commit) throw new Error('There are no changes to save.');
    return {
      kind: 'saved',
      accepted,
      commit,
      ...(skippedConfirmations && { skippedConfirmations }),
    };
  } catch (error) {
    if (error instanceof UnauthorizedError) throw error;
    if (error instanceof SaveRefusal) {
      const message = error.message.replace(/\.+$/, '');
      mark(message);
      // The English may have changed under the mark: load it, so that the page shows it.
      if (
        review.changes.some((change) => change.translationRevisions && change.global === error.key)
      )
        void useDataStore.getState().load({ background: true, fresh: true });
      return { kind: 'failed', accepted, error: message, refused: error.key };
    }
    return fail(errorMessage(error));
  }
}
