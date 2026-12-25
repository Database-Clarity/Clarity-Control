import { useEffect, useState, useSyncExternalStore } from 'react';
import { dataVersionMessage } from '@clarity/core';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { siteOutdated, subscribeSiteOutdated } from '../../services/dataVersion';
import { retryCopies, useDataStore } from '../../stores/data';
import { clashError, useDraftStore } from '../../stores/drafts';
import { isGlobalKey, type DraftKey } from '../../services/draftKeys';
import { useNavigate } from 'react-router-dom';
import { useConflictStore, useOpenConflicts } from '../../stores/conflicts';
import { tooltipPath } from './stepping';
import { endStep } from './steppingActivity';
import { reconcileDrafts } from '../conflicts/rebase';
import { signInAgainMessage } from '../../services/apiAuth';
import { useLateSaveText } from '../../services/save/lateSaveText';
import { useLateSaves } from '../../services/save/lateSaves';
import { useSaveNotice } from '../../services/save/notice';
import { useAuthStore } from '../../stores/auth';
import { publishLanguages } from '../auth/permissions';
import { useSettingsNotices } from '../settings/SettingsChoice';
import { useSettingsPanel } from '../settings/panel';
import { count, type ShellNotice } from './notices';
import {
  attentionTarget,
  attentionText,
  usePublishAttention,
  usePublishAttentionLoader,
} from '../review/publishAttention';

function nameOf(hash: number): string {
  return useDataStore.getState().data?.items[hash]?.name || String(hash);
}

type DraftStore = typeof useDraftStore;

/** The batch drafts, a store of their own that only a build with the switch on loads. */
function useBatchStore(): DraftStore | undefined {
  const [store, setStore] = useState<DraftStore>();
  useEffect(() => {
    if (import.meta.env.VITE_SCHEDULED_ENABLED !== '1') return;
    let mounted = true;
    void import('../../services/scheduled/batchDrafts').then(
      (batches) => mounted && setStore(() => batches.useBatchDraftStore),
      () => undefined,
    );
    return () => void (mounted = false);
  }, []);
  return store;
}

/** The tooltips two tabs changed, by name: "Rampage, Outlaw, and 2 more". */
function clashNames(store: DraftStore): string {
  const { clashes, drafts, stored } = store.getState();
  const names = clashes.map((key) => {
    const draft = drafts[key] ?? stored[key];
    if (isGlobalKey(key as DraftKey)) return draft?.next.custom?.name || 'A global';
    // A batch key ends with the tooltip's hash.
    return nameOf(draft?.next.hash ?? Number(key.slice(key.lastIndexOf(':') + 1)));
  });
  const shown = names.slice(0, 3);
  const more = names.length - shown.length;
  return `${shown.join(', ')}${more ? `, and ${more} more` : ''}`;
}

/**
 * Drafts that could not be stored, and tooltips this tab and another one changed: nothing is
 * overwritten until the user answers. `reload` merges both versions.
 */
function useDraftNotices(store: DraftStore, id: string, what: string, reload: () => Promise<void>) {
  const { hydrated, external, clashes, error, canRetry, previousAccountError } = useStore(
    store,
    useShallow(({ hydrated, external, clashes, error, canRetry, previousAccountError }) => ({
      hydrated,
      external,
      clashes,
      error,
      canRetry,
      previousAccountError,
    })),
  );
  const notices: ShellNotice[] = [];
  if (external)
    notices.push({
      id: `${id}s-other-tab`,
      level: 'alert',
      text: `You changed the same ${what}${clashes.length === 1 ? '' : 's'} here and in another tab: ${clashNames(store)}. Reload merges both versions and marks every part that clashes. Keep mine replaces the other tab’s version.`,
      dismissible: false,
      actions: [
        { label: 'Reload', onClick: () => void reload() },
        { label: 'Keep mine', onClick: () => void store.getState().keepMine() },
      ],
    });
  if (error && !(external && error === clashError))
    notices.push({
      id: `${id}-storage`,
      level: 'alert',
      text: error,
      ...(canRetry &&
        !external && {
          actions: [
            {
              label: 'Retry draft storage',
              onClick: () =>
                hydrated ? store.getState().retry() : void store.getState().hydrate(),
            },
          ],
        }),
    });
  if (previousAccountError)
    notices.push({
      id: `${id}-previous-account`,
      level: 'alert',
      text: previousAccountError,
      onDismiss: () => store.getState().dismissPreviousAccountError(),
    });
  return notices;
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
  const { hydrated, unowned, adopt, keepSeparate } = useDraftStore(
    useShallow((state) => ({
      hydrated: state.hydrated,
      unowned: state.unowned,
      adopt: state.adopt,
      keepSeparate: state.keepSeparate,
    })),
  );
  const savingDrafts = useSlowDraftSaving();
  const [adoptNote, setAdoptNote] = useState<string | null>(null);
  const saveNotice = useSaveNotice((state) => state.notice);
  const saveReview = useSaveNotice((state) => state.review);
  const lateSaves = useLateSaveText();
  const assigned = publishLanguages(useAuthStore((state) => state.user));
  const dismissSaveNotice = useSaveNotice((state) => state.dismiss);
  const settingsOpen = useSettingsPanel((state) => state.open);
  const settings = useSettingsNotices();
  const draftNotices = useDraftNotices(useDraftStore, 'draft', 'tooltip', () =>
    useConflictStore.getState().reload(),
  );
  const batchStore = useBatchStore();
  const batchNotices = useDraftNotices(
    batchStore ?? useDraftStore,
    'batch-draft',
    'batch draft',
    async () => batchStore?.getState().reloadFromStorage(reconcileDrafts),
  );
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
      actions: [
        {
          label: 'Open',
          onClick: () => {
            const { hash, global } = rowConflicts[0]!;
            endStep();
            navigate(global ? `/globals/${global}` : tooltipPath(hash, ''));
          },
        },
      ],
    });
  notices.push(...draftNotices);
  if (batchStore) notices.push(...batchNotices);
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
      level: saveNotice === signInAgainMessage ? 'warning' : 'status',
      text: saveNotice,
      onDismiss: dismissSaveNotice,
      ...(saveReview && assigned.some((lang) => lang === saveReview.lang)
        ? {
            actions: [
              {
                label: 'Review changes',
                onClick: () => {
                  dismissSaveNotice();
                  endStep();
                  navigate(`/review?hash=${encodeURIComponent(saveReview.key)}`);
                },
              },
            ],
          }
        : {}),
    });
  // Saves that failed after their page had closed, on this or any other device of the account.
  if (lateSaves)
    notices.push({
      id: 'late-saves',
      level: 'warning',
      text: lateSaves,
      onDismiss: () => useLateSaves.getState().seen(),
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
        {
          label: 'Review changes',
          onClick: () => {
            endStep();
            navigate(attentionTarget(publishAttention));
          },
        },
      ],
    });
  if (savingDrafts)
    // Local writes finish in a blink while typing; only a slow one is worth saying anything about.
    notices.push({ id: 'draft-saving', level: 'status', text: 'Saving local drafts…' });
  return notices;
}
