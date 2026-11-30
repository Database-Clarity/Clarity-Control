import type { ReactNode } from 'react';
import type { WorklistRole } from '@clarity/core';
import type { PermissionsDraft } from './AdminPage';
import { changeWorklistRoles, worklistRoles } from './permissions';
import styles from './Admin.module.scss';

const columns: readonly { role: WorklistRole | 'maintainer'; label: string }[] = [
  { role: 'maintainer', label: 'Maintainers' },
  { role: 'editor', label: 'Editors' },
  { role: 'trial', label: 'Trial editors' },
  { role: 'translator', label: 'Translators' },
];
/** Root ruling 2026-11-30: why Compendium parity is never a translator's list. */
const parityReason = 'Translators see only the saved Compendium snapshot, never source changes';
const lists = [
  {
    id: 'drafts',
    name: 'Drafts',
    lists: 'Entries with an unsaved bulk draft, one list per category',
  },
  {
    id: 'parity',
    name: 'Compendium parity',
    lists: 'Linked entries whose Compendium source changed',
  },
  {
    id: 'trial-changes',
    name: 'Trial editor changes',
    lists: 'One list per trial editor: their saved, unpublished changes',
  },
] as const;

/**
 * Management → Worklists: who sees each built-in worklist in the Worklists menu. Staged in the
 * permissions draft and saved with Save permissions; maintainers always see every list, and Trial
 * editor changes is fixed to maintainers and editors.
 */
export function WorklistsSection({
  draft,
  saveGroup,
}: {
  draft: PermissionsDraft;
  saveGroup: ReactNode;
}) {
  const { config, original } = draft;
  return (
    <section aria-label="Built-in worklists">
      <div className={styles.tools}>
        <p className={styles.toolsText}>
          Who sees each built-in worklist in the Worklists menu. Saved with the team&apos;s
          permissions.
        </p>
        {saveGroup}
      </div>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">Built-in worklist</th>
            <th scope="col" className={styles.wide}>
              Lists
            </th>
            {columns.map((column) => (
              <th key={column.role} scope="col" className={styles.tick}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lists.map((list) => {
            const fixed = list.id === 'trial-changes';
            const shown: readonly string[] = fixed ? ['editor'] : worklistRoles(config, list.id);
            const changed =
              !fixed && JSON.stringify(shown) !== JSON.stringify(worklistRoles(original, list.id));
            return (
              <tr key={list.id} data-state={changed ? 'edited' : undefined}>
                <th scope="row">{list.name}</th>
                <td className={styles.wide}>{list.lists}</td>
                {columns.map((column) => {
                  // Translators never load the live Compendium sheet (PRODUCT "Archive,
                  // translators, credits"), so Compendium parity cannot be theirs.
                  const closed =
                    fixed ||
                    column.role === 'maintainer' ||
                    (list.id === 'parity' && column.role === 'translator');
                  return (
                    <td key={column.role} className={styles.tick}>
                      <label className={styles.tickLabel}>
                        <input
                          type="checkbox"
                          aria-label={`${list.name}: ${column.label}`}
                          title={
                            list.id === 'parity' && column.role === 'translator'
                              ? parityReason
                              : undefined
                          }
                          checked={
                            column.role === 'maintainer' ||
                            (shown.includes(column.role) &&
                              !(list.id === 'parity' && column.role === 'translator'))
                          }
                          disabled={closed || draft.busy}
                          onChange={(event) => {
                            if (closed) return;
                            const role = column.role;
                            draft.set(
                              changeWorklistRoles(
                                config,
                                list.id,
                                event.target.checked
                                  ? ([...shown, role] as WorklistRole[])
                                  : (shown.filter((value) => value !== role) as WorklistRole[]),
                              ),
                            );
                          }}
                        />
                        {/* Phones: the role beside its box (no column captions there). */}
                        <span aria-hidden="true">{column.label}</span>
                      </label>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className={styles.note}>
        Maintainers always see every built-in worklist. Trial editor changes is always for
        maintainers and editors. Compendium parity: {parityReason.toLowerCase()}.
      </p>
    </section>
  );
}
