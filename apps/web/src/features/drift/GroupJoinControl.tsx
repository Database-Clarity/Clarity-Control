import { useEffect, useRef, useState } from 'react';
import { type AliasJoinPreview, type Lang, type Tooltip } from '@clarity/core';
import { languageLabel } from '../../languageLabels';
import { apiUrl } from '../../services/api';
import { joinEntry, previewJoin } from '../../services/aliasGroups';
import { useAuthStore } from '../../stores/auth';
import { applyGroupJoin, useDataStore, type EditorData } from '../../stores/data';
import { Popover } from '../../ui/Popover';
import { TooltipDiff } from '../history/TooltipDiff';
import confirm from '../tooltip/InactiveMoveControl.module.scss';
import { brokenReaders } from './joinReaders';
import styles from './GroupJoinControl.module.scss';

const list = new Intl.ListFormat('en');
/** Two different perks differ in their Compendium links too, which a join does not touch. */
const textOnly = (tooltip: Tooltip): Tooltip => ({ ...tooltip, compendium: undefined });

/** The batches still to publish: one stops for a perk that has no text of its own any more. */
async function openBatches(signal: AbortSignal) {
  const [{ listBatches }, { isOpenStatus }] = await Promise.all([
    import('../../services/scheduled/api'),
    import('@clarity/core/schedule'),
  ]);
  const { index } = await listBatches(signal);
  return index.batches.filter((entry) => isOpenStatus(entry.status));
}

/**
 * Maintainers join a perk Bungie renamed into the entry that already has its new name. The confirm
 * shows the texts the server read at the head it then saves on, so nothing unseen gives way.
 */
export function GroupJoinControl({
  member,
  canonical,
  oldName,
  data,
}: {
  member: number;
  canonical: number;
  /** The perk's name before Bungie changed it. */
  oldName: string;
  data: EditorData;
}) {
  const user = useAuthStore((state) => state.user);
  const token = useAuthStore((state) => state.token);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<AliasJoinPreview | null>(null);
  /** Null when they could not be read. */
  const [batches, setBatches] = useState<Awaited<ReturnType<typeof openBatches>> | null>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const allowed = !!apiUrl && user?.role === 'maintainer';
  const checking = import.meta.env.VITE_SCHEDULED_ENABLED === '1' && batches === undefined;
  const retry = (reason: unknown, fallback: string) => {
    const message = (reason instanceof Error ? reason.message : fallback).replace(/[.!?]?$/, '.');
    const refused = reason instanceof Error && 'refused' in reason && reason.refused;
    return refused ? message : `${message} Close and reopen to reload, then try again.`;
  };
  useEffect(() => {
    setPreview(null);
    setError(null);
    setBatches(undefined);
    if (!open || !allowed) return;
    const abort = new AbortController();
    if (import.meta.env.VITE_SCHEDULED_ENABLED === '1')
      void openBatches(abort.signal).then(
        (value) => {
          if (!abort.signal.aborted) setBatches(value);
        },
        () => {
          if (!abort.signal.aborted) setBatches(null);
        },
      );
    void previewJoin(member, canonical, abort.signal).then(
      (value) => {
        if (!abort.signal.aborted) setPreview(value);
      },
      (reason: unknown) => {
        if (!abort.signal.aborted) setError(retry(reason, 'Cannot load both texts'));
      },
    );
    return () => abort.abort();
  }, [open, allowed, member, canonical, token]);
  useEffect(() => {
    setOpen(false);
  }, [member, canonical, user, token]);
  if (!allowed) return null;
  const name = data.items[canonical]?.name.trim() || `Tooltip ${canonical}`;
  const readers = preview ? brokenReaders(preview.pairs, data.bundle.tooltips) : [];
  const joining = preview?.pairs.map((pair) => pair.member) ?? [member];
  const stopped = batches?.filter((batch) => joining.some((hash) => batch.hashes.includes(hash)));
  const save = async () => {
    if (!preview || savingRef.current) return;
    const identity = useAuthStore.getState();
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const result = await joinEntry(preview);
      const current = useAuthStore.getState();
      if (current.user !== identity.user || current.token !== identity.token) return;
      setOpen(false);
      try {
        applyGroupJoin(
          result,
          preview.pairs.map((pair) => pair.member),
        );
      } catch {
        // Saved on the server: a local failure only needs the data again.
        void useDataStore.getState().load({ background: true });
      }
    } catch (reason) {
      setError(retry(reason, 'Cannot join these perks'));
      // A conflict requires closing and reopening for a fresh head and confirmation.
      setPreview(null);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const label = `Join ${name}`;
  return (
    <Popover
      label={label}
      trigger={label}
      triggerTitle={`Use the text of ${name} (${canonical}) for this perk too`}
      open={open}
      onOpenChange={setOpen}
      contain
      width={560}
      contentKey={`${preview?.head ?? error} ${batches === undefined}`}
    >
      {(close) => (
        <div className={confirm.confirm}>
          <strong>
            Join {oldName} ({member}) with {name} ({canonical})?
          </strong>
          <p>
            Both then use the text of {name} in every language. The text of {oldName} stays in the
            history. Apps change once {name} is published in Review.
          </p>
          {preview && preview.missing.length > 0 && (
            <p className={confirm.error}>
              {name} has no{' '}
              {list.format(preview.missing.map((lang) => languageLabel(lang as Lang)))} text, so
              that text of {oldName} will no longer be used.
            </p>
          )}
          {batches === null && (
            <p className={confirm.error}>The batches could not be checked for {oldName}.</p>
          )}
          {stopped?.map(({ id, name: batch }) => (
            <p key={id} className={confirm.error}>
              {oldName} is in the batch “{batch}”. That batch will need attention after this.
            </p>
          ))}
          {preview?.notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
          {preview && (
            <div className={styles.texts}>
              {preview.pairs.map((pair, index) => (
                <section key={pair.member} aria-label={index ? 'Enhanced texts' : 'Texts'}>
                  {index > 0 && (
                    <h3>
                      Enhanced: {pair.member} joins {pair.canonical}
                    </h3>
                  )}
                  {pair.before && pair.after ? (
                    <TooltipDiff
                      before={textOnly(pair.before)}
                      current={textOnly(pair.after)}
                      beforeLabel={`${oldName} (${pair.member})`}
                      afterLabel={`${name} (${pair.canonical})`}
                      toggle={false}
                      eagerLanguages
                    />
                  ) : (
                    <p>
                      {pair.before ? `${name} (${pair.canonical})` : `${oldName} (${pair.member})`}{' '}
                      has no saved text.
                    </p>
                  )}
                </section>
              ))}
            </div>
          )}
          {readers.length > 0 && (
            <p role="alert" className={confirm.error}>
              Change these tooltips first. They import a part that {name} does not have:{' '}
              {readers
                .map(
                  ({ hash, part, from }) =>
                    `${data.items[hash]?.name ?? 'Tooltip'} (${hash}) imports ${part} from ${from}`,
                )
                .join('; ')}
              .
            </p>
          )}
          {error && (
            <p role="alert" className={confirm.error}>
              {error}
            </p>
          )}
          {!preview && !error && <p role="status">Loading both texts…</p>}
          {preview && checking && <p role="status">Checking the batches…</p>}
          <div className={`${confirm.actions} ${styles.actions}`}>
            <button type="button" data-autofocus onClick={() => close()}>
              Cancel
            </button>
            <button
              type="button"
              disabled={!preview || checking || saving || readers.length > 0}
              onClick={() => void save()}
            >
              {saving ? 'Joining…' : 'Join'}
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}
