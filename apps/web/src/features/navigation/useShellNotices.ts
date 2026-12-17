import { useEffect, useState, useSyncExternalStore } from 'react';
import { dataVersionMessage } from '@clarity/core';
import { useShallow } from 'zustand/react/shallow';
import { siteOutdated, subscribeSiteOutdated } from '../../services/dataVersion';
import { retryCopies, useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { useNavigate } from 'react-router-dom';
import { useConflictStore, useOpenConflicts, usePausedForOtherTab } from '../../stores/conflicts';
import { tooltipPath } from './stepping';
import { reconcileDrafts } from '../conflicts/rebase';
import { useSaveNotice } from '../../services/save/notice';
import { useAuthStore } from '../../stores/auth';
import { publishLanguages } from '../auth/permissions';
import { useSettingsNotices } from '../settings/SettingsChoice';
import { useSettingsPanel } from '../settings/panel';
import { count, type ShellNotice } from './notices';
import { useGlobalDraftStorage } from '../globals/globalDrafts';
import {
  attentionTarget,
  attentionText,
  usePublishAttention,
  usePublishAttentionLoader,
} from '../review/publishAttention';

function nameOf(hash: number): string {
  return useDataStore.getState().data?.items[hash]?.name || String(hash);
}

/** Brief storage writes never mount an invisible notice or update the shell. */
function useSlowDraftSaving() {
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = false;
    let shown = false;
    const update = () => {
      const next = useDraftStore.getState().pending > 0;
      if (next === pending) return;
      pending = next;
      clearTimeout(timer);
      if (next) {
        timer = setTimeout(() => {
          shown = true;
          setSaving(true);
        }, 800);
      } else if (shown) {
        shown = false;
        setSaving(false);
      }
    };
    const unsubscribe = useDraftStore.subscribe(update);
    update();
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, []);
  return saving;
}

/**
 * Every condition the shell reports as an overlay notice: draft storage, adopting signed-out
 * drafts, the last save, a previous account's failure, settings sync. Loading the page's data and
 * recovering drafts are not here: they replace the page and stay in the page's own space.
 */
export function useShellNotices(): ShellNotice[] {
  const {
    hydrated,
    error: draftError,
    previousAccountError,
    dismissPreviousAccountError,
    hydrate,
    retry,
    unowned,
    adopt,
    keepSeparate,
  } = useDraftStore(
    useShallow((state) => ({
      hydrated: state.hydrated,
      error: state.error,
      previousAccountError: state.previousAccountError,
      dismissPreviousAccountError: state.dismissPreviousAccountError,
      hydrate: state.hydrate,
      retry: state.retry,
      unowned: state.unowned,
      adopt: state.adopt,
      keepSeparate: state.keepSeparate,
    })),
  );
  const savingDrafts = useSlowDraftSaving();
  const globalDraftStorageFailed = useGlobalDraftStorage((state) => state.failed);
  const [adoptNote, setAdoptNote] = useState<string | null>(null);
  const saveNotice = useSaveNotice((state) => state.notice);
  const saveReview = useSaveNotice((state) => state.review);
  const assigned = publishLanguages(useAuthStore((state) => state.user));
  const dismissSaveNotice = useSaveNotice((state) => state.dismiss);
  const settingsOpen = useSettingsPanel((state) => state.open);
  const settings = useSettingsNotices();
  const pausedForOtherTab = usePausedForOtherTab();
  const rowConflicts = useOpenConflicts().filter((conflict) => conflict.rows > 0);
  const navigate = useNavigate();
  usePublishAttentionLoader();
  const publishAttention = usePublishAttention((state) => state.entries);
  const dismissPublishAttention = usePublishAttention((state) => state.dismiss);
  const outdated = useSyncExternalStore(subscribeSiteOutdated, siteOutdated, siteOutdated);
  const copiesFailed = useDataStore((state) => state.copies === 'failed');
  const refreshFailed = useDataStore((state) => state.refreshFailed);
  const unreadable = useDataStore((state) => state.data?.bundle.unreadable);
  const reload = {
    label: 'Reload',
    onClick: () =>
      void useDraftStore
        .getState()
        .flush()
        .then(() => location.reload()),
  };
  const notices: ShellNotice[] = [];

  if (outdated)
    notices.push({
      id: 'site-updated',
      level: 'alert',
      text: dataVersionMessage,
      dismissible: false,
      actions: [reload],
    });
  if (unreadable?.length)
    notices.push({
      id: 'unreadable-tooltips',
      level: 'warning',
      text: `This version of the site cannot read ${count(unreadable.length, 'tooltip')}: ${unreadable.slice(0, 5).map(nameOf).join(', ')}${unreadable.length > 5 ? `, and ${unreadable.length - 5} more` : ''}. ${unreadable.length === 1 ? 'It' : 'They'} cannot be edited or saved here. Reload the page.`,
      actions: [reload],
    });
  if (copiesFailed)
    notices.push({
      id: 'compendium-copies',
      level: 'warning',
      text: 'The saved Compendium copies did not load. You can keep editing, but linked tooltips cannot be saved until they do.',
      actions: [{ label: 'Retry', onClick: retryCopies }],
    });
  if (refreshFailed)
    notices.push({
      id: 'refresh-failed',
      level: 'warning',
      text: 'The refresh failed: the new saved Compendium copies did not load. You still see the data from before.',
      actions: [
        {
          label: 'Retry',
          onClick: () => void useDataStore.getState().load({ background: true }),
        },
      ],
    });

  // A conflict that is not text (a deleted tooltip, the Compendium link…) is answered in a row under
  // the preview, which a narrow window keeps folded: say so, and take the user there.
  const rowCount = rowConflicts.reduce((sum, conflict) => sum + conflict.rows, 0);
  if (rowCount > 0)
    notices.push({
      id: 'conflict-rows',
      level: 'warning',
      text: `${count(rowCount, 'conflict')} ${rowCount === 1 ? 'needs' : 'need'} your choice before saving. ${rowCount === 1 ? 'It is' : 'They are'} listed under the preview.`,
      dismissible: false,
      actions: [{ label: 'Open', onClick: () => navigate(tooltipPath(rowConflicts[0]!.hash, '')) }],
    });
  // Open conflicts and another tab writing the same drafts: nothing is overwritten until the user
  // answers. Reload merges what the other tab stored with this tab's resolved parts.
  if (pausedForOtherTab)
    notices.push({
      id: 'drafts-other-tab',
      level: 'alert',
      text: 'Your drafts changed in another tab while conflicts are open here. Reload keeps what you resolved here and merges the other tab’s edits; Keep mine overwrites them.',
      dismissible: false,
      actions: [
        {
          label: 'Reload',
          onClick: () =>
            void useDraftStore
              .getState()
              .reloadFromStorage(reconcileDrafts)
              .then(() => useConflictStore.getState().refresh()),
        },
        { label: 'Keep mine', onClick: () => void useDraftStore.getState().keepMine() },
      ],
    });

  if (draftError)
    notices.push({
      id: 'draft-storage',
      level: 'alert',
      text: draftError,
      actions: [
        { label: 'Retry draft storage', onClick: () => (hydrated ? retry() : void hydrate()) },
      ],
    });
  if (globalDraftStorageFailed)
    notices.push({
      id: 'global-draft-storage',
      level: 'alert',
      text: 'Could not update the draft on this device. Keep this page open, and save or copy your changes before leaving.',
      dismissible: false,
    });
  if (previousAccountError)
    notices.push({
      id: 'previous-account',
      level: 'alert',
      text: previousAccountError,
      onDismiss: dismissPreviousAccountError,
    });
  // Opening Settings is where a sync decision is made: do not repeat it over the dialog.
  if (!settingsOpen) notices.push(...settings);
  if (hydrated && unowned > 0)
    notices.push({
      id: 'adopt-drafts',
      level: 'warning',
      text: `${count(unowned, 'local draft')} on this browser ${unowned === 1 ? 'was' : 'were'} made while signed out or before drafts were tied to accounts. Add ${unowned === 1 ? 'it' : 'them'} to your account?`,
      // It asks a question; both answers are buttons.
      dismissible: false,
      actions: [
        {
          label: 'Add to my account',
          onClick: () =>
            void adopt().then(
              ({ adopted, left }) =>
                setAdoptNote(
                  adopted === 0
                    ? 'No drafts were added. Check draft storage and retry, or keep them separate.'
                    : `Added ${count(adopted, 'draft')} to your account.${left ? ` ${count(left, 'conflicting draft')} stayed separate.` : ''}`,
                ),
              (error: unknown) =>
                setAdoptNote(
                  `Could not add drafts: ${error instanceof Error ? error.message : String(error)}`,
                ),
            ),
        },
        { label: 'Keep separate', onClick: keepSeparate },
      ],
    });
  if (adoptNote)
    notices.push({
      id: 'adopt-result',
      level: 'status',
      text: adoptNote,
      onDismiss: () => setAdoptNote(null),
    });
  if (saveNotice)
    notices.push({
      id: 'save-result',
      level: 'status',
      text: saveNotice,
      onDismiss: dismissSaveNotice,
      ...(saveReview && assigned.some((lang) => lang === saveReview.lang)
        ? {
            actions: [
              {
                label: 'Review changes',
                onClick: () => {
                  dismissSaveNotice();
                  navigate(`/review?hash=${encodeURIComponent(saveReview.key)}`);
                },
              },
            ],
          }
        : {}),
    });
  // A publish whose rows were held, or that went nowhere, on this or any other device of the
  // account: shown until acknowledged here or there.
  if (publishAttention.length)
    notices.push({
      id: 'publish-attention',
      level: 'warning',
      text: attentionText(publishAttention),
      onDismiss: dismissPublishAttention,
      actions: [
        { label: 'Review changes', onClick: () => navigate(attentionTarget(publishAttention)) },
      ],
    });
  if (savingDrafts)
    // Local writes finish in a blink while typing; only a slow one is worth saying anything about.
    notices.push({ id: 'draft-saving', level: 'status', text: 'Saving local drafts…' });
  return notices;
}
