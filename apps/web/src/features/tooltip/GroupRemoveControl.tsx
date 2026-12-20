import { useEffect, useRef, useState } from 'react';
import { resolveAlias, sharedSandboxPerks } from '@clarity/core';
import { apiUrl } from '../../services/api';
import { getAliasGroupsHead, removeGroupMember } from '../../services/aliasGroups';
import { useAuthStore } from '../../stores/auth';
import { applyGroupRemoval, useDataStore } from '../../stores/data';
import { Popover } from '../../ui/Popover';
import styles from './InactiveMoveControl.module.scss';

/**
 * Maintainers take one member out of its accepted group (never the main entry), with an in-place
 * confirm, also when Bungie changed it or its main entry so that they no longer fit.
 * A member that fits and whose sandbox perk another inventory item shares stays grouped (owner
 * 2026-11-23), unless it was joined by hand (owner 2026-12-20); the row says so instead of offering the action,
 * and the Worker refuses it the same way.
 */
export function GroupRemoveControl({
  hash,
  name,
  className,
}: {
  hash: number;
  name: string;
  className?: string;
}) {
  const user = useAuthStore((state) => state.user);
  const token = useAuthStore((state) => state.token);
  const data = useDataStore((state) => state.data);
  const [open, setOpen] = useState(false);
  const [head, setHead] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const groups = data?.bundle.aliasGroups;
  const main = Object.entries(groups?.groups ?? {}).find(
    ([key, { members }]) => members.includes(hash) && key !== String(hash),
  )?.[0];
  const canonical = main === undefined ? undefined : Number(main);
  const allowed = !!apiUrl && user?.role === 'maintainer' && canonical !== undefined;
  useEffect(() => {
    setHead(null);
    setError(null);
    if (!open || !allowed) return;
    const abort = new AbortController();
    void getAliasGroupsHead(abort.signal).then(
      (value) => {
        if (!abort.signal.aborted) setHead(value);
      },
      (reason: unknown) => {
        if (!abort.signal.aborted)
          setError(
            `${reason instanceof Error ? reason.message : 'Cannot load alias groups'}. Close and reopen to reload, then try again.`,
          );
      },
    );
    return () => abort.abort();
  }, [open, allowed, hash, token]);
  useEffect(() => {
    setOpen(false);
  }, [hash, user, token]);
  if (!allowed || !data || canonical === undefined) return null;
  const shared = sharedSandboxPerks(
    hash,
    data.items,
    data.generatorAliases ?? data.aliases,
    data.sandboxConflicts ?? {},
  );
  const target = resolveAlias(hash, data.aliases);
  if (shared.length && target === canonical && !groups?.joined?.[hash])
    return (
      <span title={`Another item also uses sandbox perk ${shared.join(', ')}`}>
        Can't remove: shared sandbox perk
      </span>
    );
  const save = async () => {
    if (!head || savingRef.current) return;
    const identity = useAuthStore.getState();
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const result = await removeGroupMember(head, canonical, hash);
      const current = useAuthStore.getState();
      if (current.user !== identity.user || current.token !== identity.token) return;
      setOpen(false);
      try {
        applyGroupRemoval(result, hash);
      } catch {
        // Saved on the server: a local failure only needs the data again.
        void useDataStore.getState().load({ background: true });
      }
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : 'Cannot remove from group';
      setError(
        message.replace(/[.!?]?$/, '.') +
          (reason instanceof Error && 'refused' in reason && reason.refused
            ? ''
            : ' Close and reopen to reload, then try again.'),
      );
      // A conflict requires closing and reopening for a fresh head and confirmation.
      setHead(null);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const label = 'Remove from group';
  const elsewhere = target !== hash && target !== canonical;
  const outcome = elsewhere
    ? `The game data now shows it as ${data.items[target]?.name ?? 'Tooltip'} (${target}), so it gets no text of its own. Apps show that entry's text for it once that entry is published.`
    : data.bundle.tooltips[hash]
      ? 'It becomes its own entry and keeps its own saved text.'
      : `It becomes its own entry and starts with a copy of the group's text in every language.${
          data.items[hash]
            ? ''
            : ' It is no longer in the game data, so the next publish takes it out of the published files.'
        }`;
  return (
    <Popover
      label={label}
      trigger={label}
      triggerLabel={label}
      triggerTitle={label}
      open={open}
      onOpenChange={setOpen}
      contain
      width={360}
      className={className}
    >
      {(close) => (
        <div className={styles.confirm}>
          <strong>Remove {name.trim() || `Tooltip ${hash}`} from the group?</strong>
          <p>{outcome} Its sandbox perks stay with it. Automatic grouping will not add it back.</p>
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
          {!head && !error && <p role="status">Checking the saved groups…</p>}
          <div className={styles.actions}>
            <button type="button" data-autofocus onClick={() => close()}>
              Cancel
            </button>
            <button type="button" disabled={!head || saving} onClick={() => void save()}>
              {saving ? 'Removing…' : 'Remove'}
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}
