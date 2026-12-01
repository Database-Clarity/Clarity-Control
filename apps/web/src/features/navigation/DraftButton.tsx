import { ReadingTooltip } from '../preview/ReadingTooltip';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useLocation, useNavigate } from 'react-router-dom';
import { resolveAlias, type Lang } from '@clarity/core';
import { languageLabel } from '../../languageLabels';
import { SavePanel } from '../../services/save/SavePanel';
import { combinedDraftBase } from '../../services/save/openReview';
import { useSaveState } from '../../services/save/state';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { useOpenConflicts } from '../../stores/conflicts';
import { Dialog } from '../../ui/Dialog';
import { itemFor } from './catalog';
import { DraftList, draftRows } from './DraftList';
import { ShellOverlay } from './ShellOverlay';
import { editorPath } from '../queue/editorPath';
import styles from './DraftButton.module.scss';

/** Drafts whose hash now shares another tooltip: kept, never deleted, until the user decides. */
export function staleDraftHashes(drafts: Record<string, unknown>, data: EditorData | null) {
  return staleDraftKeys(Object.keys(drafts), data);
}
function staleDraftKeys(hashes: readonly string[], data: EditorData | null) {
  return data
    ? hashes.filter((key) => {
        const hash = Number(key);
        return (
          resolveAlias(hash, data.aliases) !== hash || combinedDraftBase(hash, data) !== undefined
        );
      })
    : [];
}

/** Recovered-draft conflicts: the preserved text, a way to the shared tooltip, and a discard. */
export function RecoveredDrafts({
  data,
  onOpen,
}: {
  data: EditorData;
  onOpen(hash: number): void;
}) {
  const drafts = useDraftStore((state) => state.drafts);
  const discard = useDraftStore((state) => state.discard);
  return (
    <>
      {staleDraftHashes(drafts, data).map((key) => {
        const hash = Number(key);
        const draft = drafts[hash];
        const combined = combinedDraftBase(hash, data);
        const canonical = combined ?? resolveAlias(hash, data.aliases);
        return (
          <details key={hash} className={styles.recovered}>
            <summary role="alert">
              {combined === undefined
                ? `Recovered draft conflict: ${hash} now shares tooltip ${canonical}`
                : `Recovered enhanced draft: ${itemFor(hash, data)?.name ?? hash}`}
            </summary>
            {combined === undefined ? (
              <p>
                This draft is preserved, but cannot be saved separately. Copy any text you want to
                keep into the shared tooltip before discarding it.
              </p>
            ) : (
              <p>
                Copy the edits you want to keep into the combined tooltip before discarding this
                draft.
              </p>
            )}
            <button type="button" onClick={() => onOpen(canonical)}>
              {combined === undefined
                ? `Open shared tooltip ${canonical}`
                : 'Open combined tooltip'}
            </button>
            {Object.entries(draft.next.text).map(([language, value]) => (
              <div key={language}>
                <strong>{languageLabel(language)}</strong>
                <ReadingTooltip text={value.text} lang={language as Lang} hash={hash} />
                <details>
                  <summary>Source markup for copying</summary>
                  <pre className={styles.recoveredText}>{value.text}</pre>
                </details>
              </div>
            ))}
            <button type="button" onClick={() => discard(hash)}>
              Discard recovered draft {hash}
            </button>
          </details>
        );
      })}
    </>
  );
}

/**
 * The drafts popover (phone: the same popover at the page width): the pinned count and review
 * action, the last save result, recovered-draft conflicts, then the drafts grouped by what they
 * change in one virtualised list (a row opens its entry; Discard asks first). It is only the view:
 * the save session itself lives in the always-mounted SaveController.
 */
export function DraftsContent({ onClose }: { onClose(): void }) {
  const data = useDataStore((state) => state.data);
  const drafts = useDraftStore((state) => state.drafts);
  const discard = useDraftStore((state) => state.discard);
  const openConflicts = useOpenConflicts();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<number | null>(null);
  const rows = useMemo(() => draftRows(drafts), [drafts]);
  const stale = useMemo(() => new Set(staleDraftHashes(drafts, data)), [drafts, data]);
  const name = useCallback(
    (hash: number) =>
      stale.has(String(hash))
        ? `Recovered draft ${hash}`
        : (data && itemFor(resolveAlias(hash, data.aliases), data)?.name) || `Tooltip ${hash}`,
    [stale, data],
  );
  const conflictsOf = useCallback(
    (hash: number) => openConflicts.find((conflict) => conflict.hash === hash)?.total ?? 0,
    [openConflicts],
  );
  const isStale = useCallback((hash: number) => stale.has(String(hash)), [stale]);
  const open = useCallback(
    (hash: number) => {
      // Close first, then go: the leave guard may answer with its own prompt, which then owns focus.
      onClose();
      navigate(data ? editorPath(resolveAlias(hash, data.aliases), data) : `/t/${hash}`);
    },
    [onClose, navigate, data],
  );
  return (
    <div className={styles.drafts}>
      <SavePanel className={styles.summary} onReview={onClose} onResolve={open}>
        {data && stale.size > 0 && (
          <div className={styles.recoveredBox}>
            <RecoveredDrafts data={data} onOpen={open} />
          </div>
        )}
        {rows.length > 0 && (
          <DraftList
            rows={rows}
            nameOf={name}
            conflictsOf={conflictsOf}
            isStale={isStale}
            onOpen={open}
            onDiscard={setConfirm}
          />
        )}
      </SavePanel>
      {confirm !== null && (
        <Dialog
          title="Discard draft"
          compact
          onClose={() => setConfirm(null)}
          footer={
            <>
              <button
                type="button"
                onClick={() => {
                  const hash = confirm;
                  setConfirm(null);
                  discard(hash);
                  // The row is gone. Keep the list (focus back on it, for the next Delete) when
                  // drafts remain, else close so focus lands on the drafts button in the header.
                  setTimeout(() => {
                    if (Object.keys(useDraftStore.getState().drafts).length === 0) onClose();
                    else
                      document
                        .querySelector<HTMLElement>('[role="tree"][aria-label="Local drafts"]')
                        ?.focus();
                  }, 0);
                }}
              >
                Discard draft
              </button>
              <button type="button" onClick={() => setConfirm(null)}>
                Keep draft
              </button>
            </>
          }
        >
          <p>
            Discard the local draft of {name(confirm)}? Its unsaved changes are lost; the saved text
            is not affected.
          </p>
        </Dialog>
      )}
    </div>
  );
}

function toolbarDiscardRect() {
  return document
    .querySelector('[aria-label="Editor tools"] button[aria-label="Discard this draft"]')
    ?.getBoundingClientRect();
}

/** Header button: the draft count, a dot while anything needs attention. */
export function DraftButton({ iconOnly = false }: { iconOnly?: boolean }) {
  const hashes = useDraftStore(useShallow((state) => Object.keys(state.drafts)));
  const draftError = useDraftStore((state) => state.error);
  const data = useDataStore((state) => state.data);
  const reviewing = useSaveState((state) => state.review !== null);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const { pathname, search } = useLocation();
  // Back/Forward or any navigation moves the page behind a modal popover: close it.
  useEffect(() => setOpen(false), [pathname, search]);
  const count = hashes.length;
  const stale = useMemo(() => staleDraftKeys(hashes, data).length > 0, [hashes, data]);
  const conflicts = useOpenConflicts();
  const attention = Boolean(draftError) || stale || conflicts.length > 0;
  // A review in progress belongs to the native dialog, not to this popover.
  useEffect(() => {
    if (reviewing) setOpen(false);
  }, [reviewing]);
  const label = `Drafts: ${count} local draft${count === 1 ? '' : 's'}${attention ? ', needs attention' : ''}`;
  return (
    <>
      <button
        ref={button}
        type="button"
        className={styles.button}
        data-drafts-button
        data-icon-only={iconOnly || undefined}
        data-attention={attention || undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen((value) => !value)}
      >
        {iconOnly ? (
          <svg
            className={styles.icon}
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <rect x="3" y="2" width="14" height="16" rx="1.5" />
            <path d="M7 7h6m-6 4h6" />
          </svg>
        ) : (
          'Drafts'
        )}
        {count > 0 && (
          <span className={styles.count} aria-hidden="true">
            {count}
          </span>
        )}
        {attention && <span className={styles.alertDot} aria-hidden="true" />}
      </button>
      <ShellOverlay
        open={open}
        onClose={() => setOpen(false)}
        label="Drafts"
        anchorRef={button}
        width={460}
        align="end"
        className={styles.overlay}
        desktopClearance={toolbarDiscardRect}
      >
        <DraftsContent onClose={() => setOpen(false)} />
      </ShellOverlay>
    </>
  );
}
