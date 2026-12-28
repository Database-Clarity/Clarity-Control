import {
  carryNumberTranslations,
  globalDocument,
  languages,
  merge3,
  reconcileNumberMap,
  refreshNumberFallbacks,
  stableStringify,
  type Lang,
  type Tooltip,
} from '@clarity/core';
import { withReturning } from '../../features/conflicts/returning';
import { useConflictStore } from '../../stores/conflicts';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { applySavedOverlay, replaySaved, replaySavedGlobal } from '../../stores/savedOverlay';
import { changeKey, isGlobalKey, type DraftKey } from '../draftKeys';
import {
  readSaveReceipts,
  sameDraftContent,
  type Drafts,
  writeSaveReceipt,
  type SaveReceipt,
} from '../draftStorage';
import { savedGlobals } from '../globalDrafts';
import { isPendingLink } from '../pendingCopy';
import { renameDrafts, savedRenames } from './drafts';
import { conflictNotice, useSaveNotice } from './notice';
import { useLateSaves } from './lateSaves';
import { refusalText, tooltipName } from './saveGroups';
import { readCurrentSaveOutcome, readStagedConflicts, readStagedSaved } from './stagedCurrentSave';
import { useSaveState } from './state';

/** Compare the whole submitted tooltip, including links and translation revision stamps. */
function sameSubmission(saved: Tooltip | undefined, sent: Tooltip): boolean {
  const withoutNumberMap = (tooltip: Tooltip) => {
    const en = tooltip.text.en;
    if (!en?.numbers) return tooltip;
    const entry = { ...en };
    delete entry.numbers;
    return { ...tooltip, text: { ...tooltip.text, en: entry } };
  };
  return (
    saved !== undefined &&
    stableStringify(withoutNumberMap(saved)) === stableStringify(withoutNumberMap(sent))
  );
}

/** Derive the server-owned number metadata and translation carry for an unchanged base. */
export function expectedSubmission(
  base: Tooltip | null,
  sent: Tooltip,
  revised: readonly Lang[] = [],
): Tooltip {
  const next = structuredClone(sent);
  if (next.text.en && base?.text.en?.text !== next.text.en.text) {
    const numbers = reconcileNumberMap(base?.text.en, next.text.en, next);
    delete next.text.en.numbers;
    if (numbers) next.text.en.numbers = numbers;
  }
  for (const lang of languages)
    if (lang !== 'en' && next.text[lang]?.text !== base?.text[lang]?.text)
      refreshNumberFallbacks(next, lang);
  return base && base.text.en?.text !== next.text.en?.text
    ? carryNumberTranslations(base, next, revised).tooltip
    : next;
}

/**
 * `merge3` for a view that needs only the texts, also while the Compendium copies load: it refuses
 * a link whose copy is not here yet, so then the links are left out. Never save its result.
 */
export function mergeTexts(base: Tooltip, head: Tooltip, next: Tooltip) {
  const pending = [base, head, next].some(({ compendium }) => isPendingLink(compendium));
  const side = (tooltip: Tooltip) => (pending ? { ...tooltip, compendium: undefined } : tooltip);
  return merge3(side(base), side(head), side(next));
}

/** Whether the saved global already holds what was sent (stamps and revisions are the server's). */
function sameGlobal(
  saved: Tooltip | undefined,
  { next: sent, translationRevisions }: Drafts[string],
): boolean {
  if (!saved || !saved.archive !== !sent.archive) return false;
  if (sent.archive) return true;
  return (
    saved.custom?.name === sent.custom?.name &&
    languages.every(
      (lang) =>
        saved.text[lang]?.text === sent.text[lang]?.text &&
        // A mark as still correct changes no text: the saved one has to be as new as the mark.
        (lang === 'en' ||
          !translationRevisions?.[lang] ||
          Date.parse(saved.text[lang]?.sourceUpdatedAt ?? '') >=
            Date.parse(translationRevisions[lang].sourceUpdatedAt)),
    )
  );
}

/** How often a large save that is still queued is looked up again. */
const recheckMs = 30_000;

/** Restore confirmed writes during bundle lag and recognise a lost response once the bundle
 * contains the submitted content. Any draft edited after sending is retained. A large save that
 * was refused or met a conflict after its page closed is reported here. */
export function startSaveRecovery(): () => void {
  if (typeof indexedDB === 'undefined') return () => {};
  let stopped = false;
  let generation = -1;
  let receipts: SaveReceipt[] | null = null;
  /** The account's receipts, read once per `generation` and after `readAgain`. */
  let reading: { generation: number; receipts: Promise<SaveReceipt[]> } | undefined;
  /** Receipts that are in the saved overlay. */
  const replayed = new Set<string>();
  let recheck: ReturnType<typeof setTimeout> | undefined;
  /** An outcome arrived while a save review was open. */
  let missed = false;
  /** Saves confirmed here whose renames the remaining drafts do not have yet. */
  const renaming = new Set<string>();

  /** Reads the receipts and their outcomes again. */
  function readAgain() {
    clearTimeout(recheck);
    missed = false;
    generation = -1;
    reading = undefined;
    recover();
  }

  /**
   * Puts confirmed saves over the data. This needs neither the drafts nor the Compendium copies: a
   * receipt holds whole tooltips. Data that is still loading gets them from the overlay (data.ts).
   */
  function replay(records: readonly SaveReceipt[]) {
    const confirmed = records.filter((receipt) => receipt.confirmed).sort((a, b) => a.at - b.at);
    // An open review saves the data it was made from.
    if (useSaveState.getState().locked || confirmed.every(({ id }) => replayed.has(id))) return;
    for (const receipt of confirmed) {
      replayed.add(receipt.id);
      replaySaved(receipt.tooltips, receipt.at, receipt.savedAt, receipt.commit);
      for (const entry of receipt.globals ?? [])
        replaySavedGlobal(entry, receipt.commit, receipt.at);
    }
    const { data } = useDataStore.getState();
    if (!data) return;
    const bundle = applySavedOverlay(data.bundle, Date.now(), data.tooltipSnapshot);
    if (bundle !== data.bundle) useDataStore.setState({ data: { ...data, bundle } });
  }

  /** The drafts exactly as this save sent them: only those may be answered for. */
  const unchanged = (receipt: SaveReceipt, key: DraftKey) => {
    const draft = useDraftStore.getState().drafts[key];
    const sent = receipt.submitted[key];
    return !!draft && !!sent && sameDraftContent(draft, sent);
  };

  function recover() {
    const {
      hydrated,
      owner,
      generation: current,
      external,
      error,
      drafts,
    } = useDraftStore.getState();
    if (stopped || !owner) return;
    if (reading?.generation !== current) {
      const mine = (reading = { generation: current, receipts: readSaveReceipts(owner) });
      mine.receipts
        .then((records) => {
          const { generation: latest } = useDraftStore.getState();
          if (!stopped && reading === mine && latest === current) replay(records);
        })
        .catch(() => {
          // Without receipts the page shows the data as it was fetched.
        });
    }
    const { data, copies } = useDataStore.getState();
    if (!hydrated || !data || useSaveState.getState().locked) return;
    // Drafts are compared with whole saved tooltips.
    if (copies !== 'ready') return;
    if (generation !== current) {
      generation = current;
      receipts = null;
      void reading.receipts
        .then(async (records) => {
          const stillCurrent = () => !stopped && useDraftStore.getState().generation === current;
          const late = useLateSaves.getState;
          for (const receipt of [...records]) {
            if (!stillCurrent()) return;
            if (!receipt.stageId || receipt.confirmed) continue;
            try {
              const result = await readCurrentSaveOutcome(receipt.stageId);
              if (!stillCurrent()) return;
              if (result.status === 'queued') {
                clearTimeout(recheck);
                recheck = setTimeout(readAgain, recheckMs);
                continue;
              }
              if (result.status !== 'saved') {
                const conflicts =
                  result.status === 'conflicts'
                    ? await Promise.all(
                        (await readStagedConflicts(result.head, receipt.stageId)).map(
                          withReturning,
                        ),
                      )
                    : [];
                if (!stillCurrent()) return;
                if (useSaveState.getState().locked) {
                  missed = true;
                  return;
                }
                await writeSaveReceipt(owner, receipt.id);
                let told = false;
                if (result.status === 'conflicts') {
                  const open = conflicts.filter((row) => unchanged(receipt, changeKey(row)));
                  if (open.length) {
                    useSaveNotice
                      .getState()
                      .show(conflictNotice(useConflictStore.getState().begin(open)));
                    told = true;
                  }
                } else if (Object.keys(receipt.submitted).length) {
                  const refused =
                    result.details &&
                    ('hash' in result.details ? result.details.hash : result.details.global);
                  const refusal =
                    refused === undefined
                      ? result.error
                      : refusalText(
                          tooltipName(refused, data, receipt.submitted[refused]),
                          result.error,
                        );
                  useSaveNotice
                    .getState()
                    .show(
                      `Your last large save did not land. ${refusal.replace(/\.+$/, '')}. The drafts were kept: review and save again.`,
                    );
                  told = true;
                }
                if (told) late().seen([receipt.stageId]);
                else late().pass(receipt.stageId);
                records.splice(records.indexOf(receipt), 1);
                continue;
              }
              const saved = await readStagedSaved(
                result.commit,
                receipt.tooltips.map(({ hash }) => hash),
                Object.keys(receipt.submitted).filter(isGlobalKey),
              );
              if (!stillCurrent()) return;
              const confirmed = {
                ...receipt,
                confirmed: true,
                commit: result.commit,
                ...saved,
                savedAt: result.savedAt,
                at: result.savedAt,
              };
              await writeSaveReceipt(owner, receipt.id, confirmed);
              records[records.indexOf(receipt)] = confirmed;
              renaming.add(receipt.id);
            } catch {
              // The next bundle can confirm the original attempt when status or raw is unavailable.
              // One that never reached the publisher has only its note.
              late().pass(receipt.stageId);
            }
          }
          if (stopped || useDraftStore.getState().generation !== current) return;
          receipts = records.sort((a, b) => a.at - b.at);
          recover();
        })
        .catch(() => {
          // A failed receipt read never removes a draft.
        });
      return;
    }
    if (!receipts?.length) return;

    // Work on this snapshot once. Updating the overlay or drafts can notify the subscriptions.
    const records = receipts;
    receipts = null;
    replay(records);
    const { bundle } = useDataStore.getState().data!;
    if (external || error) {
      receipts = records;
      return;
    }

    let remaining = drafts;
    for (const receipt of records) {
      for (const tooltip of receipt.tooltips) {
        const currentDraft = remaining[tooltip.hash];
        const submitted = receipt.submitted[tooltip.hash];
        if (
          currentDraft &&
          submitted &&
          sameDraftContent(currentDraft, submitted) &&
          (sameSubmission(bundle.tooltips[tooltip.hash], tooltip) ||
            (!receipt.confirmed &&
              sameSubmission(
                bundle.tooltips[tooltip.hash],
                expectedSubmission(
                  submitted.base,
                  tooltip,
                  languages.filter(
                    (lang) => lang !== 'en' && submitted.translationRevisions?.[lang],
                  ),
                ),
              )))
        ) {
          if (remaining === drafts) remaining = { ...drafts };
          delete remaining[tooltip.hash];
        }
      }
    }
    const stored = new Map(savedGlobals(bundle).map((entry) => [entry.id, entry]));
    for (const receipt of records)
      for (const [id, sent] of Object.entries(receipt.submitted)) {
        const entry = isGlobalKey(id) ? stored.get(id) : undefined;
        if (!entry || !remaining[id] || !sameDraftContent(remaining[id], sent)) continue;
        if (!sameGlobal(globalDocument(entry), sent)) continue;
        if (remaining === drafts) remaining = { ...drafts };
        delete remaining[id];
      }
    for (const receipt of records) {
      if (!renaming.delete(receipt.id)) continue;
      // As in acceptSaved, but after the drafts it answers for are gone: they keep the old names.
      remaining = renameDrafts(remaining, savedRenames(receipt.submitted, receipt.globals ?? []));
    }
    if (remaining !== drafts) {
      useDraftStore.setState({ drafts: remaining });
      useDraftStore.getState().retry();
    }
    // Keep unresolved attempts available for later static bundle refreshes.
    receipts = records.filter((record) => !record.confirmed);
  }

  const stopData = useDataStore.subscribe((value, old) => {
    if (value.data !== old.data || value.copies !== old.copies) recover();
  });
  const stopDrafts = useDraftStore.subscribe((value, old) => {
    if (
      value.hydrated !== old.hydrated ||
      value.generation !== old.generation ||
      (old.external && !value.external) ||
      (old.error && !value.error)
    )
      recover();
  });
  const stopSave = useSaveState.subscribe((value, old) => {
    if (value.locked || !old.locked) return;
    // A large save the page stopped waiting for, or a lost reply, may have an outcome by now.
    if (missed || old.progress.phase === 'failed') readAgain();
    else recover();
  });
  recover();
  return () => {
    stopped = true;
    clearTimeout(recheck);
    stopData();
    stopDrafts();
    stopSave();
  };
}
