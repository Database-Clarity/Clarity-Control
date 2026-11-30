import { save, type Change, type SaveResult } from '../api';
import { errorMessage } from '../http';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { writeSaveReceipt } from '../draftStorage';
import { newOpId } from '../publisher/ulid';
import { acceptSaved } from './drafts';
import { fitsSaveRequest, jsonBytes, planSaveParts, saveRequestLimits } from './requestSize';
import { atomicSave, SavePartRefusal } from './atomicSave';
import { stageCurrentSave } from './stagedCurrentSave';
import { useSaveState, type SaveReview } from './state';
import { translationStateOf, type Lang } from '@clarity/core';
import { hasRecoveryOnlyDraft, recoveryOnlySaveMessage } from './openReview';

type CurrentResult = { accepted: Set<number> } & (
  | { kind: 'saved'; commit: string; skippedConfirmations?: number }
  | { kind: 'interrupted'; commit?: string }
  | { kind: 'failed'; error: string; reload?: boolean; refused?: number }
  | { kind: 'conflicts'; result: Extract<SaveResult, { kind: 'conflicts' }>; kept: Change[] }
);

export function saveRemainder(review: SaveReview, accepted: ReadonlySet<number>): SaveReview {
  return {
    changes: review.changes.filter(({ hash }) => !accepted.has(hash)),
    submitted: Object.fromEntries(
      Object.entries(review.submitted).filter(([hash]) => !accepted.has(Number(hash))),
    ),
  };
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
  const accepted = new Set<number>();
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
  const fail = (message: string, reload = false): CurrentResult => {
    const error = message.replace(/\.+$/, '');
    mark(error);
    return { kind: 'failed', accepted, error, reload };
  };

  let commit: string | undefined;
  let skippedConfirmations = 0;
  const stopped = (chunk: Change[]): CurrentResult | undefined => {
    if (accountChanged() || useSaveState.getState().review !== review)
      return { kind: 'interrupted', accepted, commit };
    if (!sameSession()) return fail('Your login changed. Close this review and check your role');
    if (useDraftStore.getState().external)
      return fail('Another tab changed your drafts. Choose Reload or Keep mine first');
    const current = useDataStore.getState().data;
    if (hasRecoveryOnlyDraft(chunk, review.submitted, current))
      return fail(recoveryOnlySaveMessage);
    if (current !== data)
      return fail('The save snapshot changed. Review the current validation before saving');
  };
  mark();
  try {
    const chunk = prepared;
    const parts = fitsSaveRequest(chunk, message, noTranslationImpact)
      ? [chunk]
      : planSaveParts(chunk, message, noTranslationImpact);
    {
      const stop = stopped(chunk);
      if (stop) return stop;
      const submitted = Object.fromEntries(
        chunk.flatMap(({ hash }) =>
          review.submitted[hash] ? [[hash, review.submitted[hash]]] : [],
        ),
      );
      const stageId =
        parts.length > 6 ||
        chunk.length > saveRequestLimits.changes ||
        (parts.length > 1 && jsonBytes(chunk) > 512 * 1024) ||
        parts.some(
          (part) => !fitsSaveRequest(part, message, noTranslationImpact, saveRequestLimits.atomic),
        )
          ? newOpId()
          : undefined;
      const receipt = {
        id: owner ? crypto.randomUUID() : '',
        at: Date.now(),
        submitted,
        tooltips: chunk.map(({ next }) => next),
        confirmed: false,
        stageId,
      };
      if (owner && (stageId || parts.length === 1)) {
        await writeSaveReceipt(owner, receipt.id, receipt);
        const stop = stopped(chunk);
        if (stop) {
          await writeSaveReceipt(owner, receipt.id);
          return stop;
        }
      }
      const beforeWrite = () => {
        const stop = stopped(chunk);
        if (stop) throw new Error(stop.kind === 'failed' ? stop.error : 'The save review closed');
      };
      const result = stageId
        ? await stageCurrentSave(
            stageId,
            chunk,
            message,
            noTranslationImpact,
            () =>
              !accountChanged() &&
              sameSession() &&
              useSaveState.getState().review === review &&
              !useDraftStore.getState().external,
            (uploaded) => {
              if (accountChanged() || useSaveState.getState().review !== review) return;
              useSaveState.setState({
                progress: {
                  phase: uploaded === null ? 'landing' : 'staging',
                  done: previous + accepted.size + (uploaded ?? chunk.length),
                  total,
                  failed: null,
                  confirmed: useSaveState.getState().progress.confirmed,
                },
              });
            },
            beforeWrite,
          )
        : parts.length > 1
          ? await atomicSave(parts, message, noTranslationImpact, beforeWrite, async (tooltips) => {
              if (owner) await writeSaveReceipt(owner, receipt.id, { ...receipt, tooltips });
            })
          : await save(chunk, message, noTranslationImpact);
      if (owner && result.kind !== 'saved')
        void writeSaveReceipt(owner, receipt.id).catch(() => {});
      if (accountChanged() && result.kind !== 'saved')
        return { kind: 'interrupted', accepted, commit };
      if (result.kind === 'conflicts') {
        const conflicted = new Set(result.conflicts.map(({ hash }) => hash));
        return {
          kind: 'conflicts',
          accepted,
          result,
          kept: chunk.filter(({ hash }) => !conflicted.has(hash)),
        };
      }
      if (result.kind === 'retry') return fail(result.error);
      commit = result.commit;
      const expected = new Set(chunk.map(({ hash }) => hash));
      if (
        result.tooltips.length !== expected.size ||
        result.tooltips.some(({ hash }) => !expected.delete(hash))
      ) {
        return fail(
          `Remote save ${commit} succeeded, but returned an incomplete tooltip set. Drafts are retained. Close this dialog and reload data before continuing`,
          true,
        );
      }
      for (const change of chunk) {
        if (!change.translationRevisions) continue;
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
            commit,
            tooltips: result.tooltips,
            savedAt: result.savedAt,
            confirmed: true,
          });
        if (accountChanged()) return { kind: 'interrupted', accepted, commit };
        acceptSaved(submitted, result.tooltips, commit, [], result.savedAt);
        for (const { hash } of chunk) accepted.add(hash);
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
    if (error instanceof SavePartRefusal) {
      mark(error.message);
      return { kind: 'failed', accepted, error: error.message, refused: error.hash };
    }
    return fail(errorMessage(error));
  }
}
