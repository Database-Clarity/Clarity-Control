import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { globalNameIssue, type GlobalKind } from '@clarity/core';
import { translationAgeOn } from '../../services/translationAge';
import { Popover } from '../../ui/Popover';
import styles from './GlobalEntryWorkspace.module.scss';

const titles = {
  create: 'Create global',
  rename: 'Rename',
  remove: 'Remove',
  'remove-language': 'Remove English',
};
export type GlobalAction = keyof typeof titles;

export const emptyGlobal = { name: '', kind: 'variables' as GlobalKind, body: '' };

/** Create, rename, and remove, in English only: each one changes a draft, saved with everything else. */
export function GlobalActions({
  className,
  open,
  disabled,
  onOpenChange,
  allowed,
  unsaved,
  name: current = '',
  kind: currentKind,
  nameTaken,
  created,
  onCreatedChange,
  onCreate,
  onRename,
  onRemove,
  onRemoveLanguage,
}: {
  className?: string;
  open: boolean;
  disabled: boolean;
  onOpenChange(value: boolean): void;
  allowed: Record<GlobalAction, boolean>;
  /** The open global exists only as a draft. */
  unsaved: boolean;
  name?: string;
  kind?: GlobalKind;
  /** `renaming` leaves the open global out: it may keep its name. */
  nameTaken(kind: GlobalKind, name: string, renaming: boolean): boolean;
  /** What is typed for a new global: it stays when the menu closes; Cancel and Create clear it. */
  created: typeof emptyGlobal;
  onCreatedChange(value: typeof emptyGlobal): void;
  onCreate(kind: GlobalKind, name: string, body: string): void;
  onRename(name: string): void;
  onRemove(): void;
  onRemoveLanguage(): void;
}): ReactNode {
  const [action, setAction] = useState<GlobalAction>();
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (action) cancel.current?.focus();
  }, [action]);
  // On a phone this stands in Editor tools: when those close, it is gone and no longer open.
  useEffect(() => () => onOpenChange(false), [onOpenChange]);
  const [renamed, setRenamed] = useState('');
  const [issue, setIssue] = useState('');
  const available = (Object.keys(titles) as GlobalAction[]).filter((value) => allowed[value]);
  if (!available.length) return null;
  const naming = action === 'create' || action === 'rename';
  const { kind, body } = created;
  const name = action === 'create' ? created.name : renamed;
  const label = action ? titles[action] : 'Global actions';
  // With the translation age rule each language answers for itself (services/save/globalChanges.ts).
  const users = translationAgeOn() ? 'English ' : '';
  const explanation: Record<GlobalAction, string> = {
    create:
      'Create a definition in English. Tooltips can use it at once, and it is saved with them.',
    rename: 'Rename this global. Saving also changes the name in every text that uses it.',
    remove: unsaved
      ? 'Remove this unsaved global?'
      : `Remove this global in every language? It cannot be saved while any ${users}text still uses it.`,
    'remove-language': `Remove the English definition? It cannot be saved while any ${users}text still uses this global.`,
  };
  const submit = () => {
    if (!naming) return action === 'remove' ? onRemove() : onRemoveLanguage();
    if (action === 'create') {
      onCreatedChange(emptyGlobal);
      onCreate(kind, name, body);
    } else onRename(name);
  };
  return (
    <Popover
      label={label}
      trigger="Actions"
      className={className}
      contain
      width={360}
      open={open}
      onOpenChange={(next) => {
        if (next && disabled) return;
        setAction(undefined);
        onOpenChange(next);
      }}
    >
      {(close) =>
        !action ? (
          <div className={styles.actionMenu}>
            {available.map((value) => (
              <button
                key={value}
                onClick={() => {
                  if (value === 'rename') setRenamed(current);
                  setIssue('');
                  setAction(value);
                }}
              >
                {titles[value]}
              </button>
            ))}
          </div>
        ) : (
          <form
            className={styles.action}
            onSubmit={(event) => {
              event.preventDefault();
              if (disabled) return;
              const target = action === 'create' ? kind : currentKind;
              const problem =
                naming && target
                  ? (globalNameIssue(target, name) ??
                    (nameTaken(target, name, action === 'rename') &&
                      `Another global is already named ${name}`))
                  : undefined;
              if (problem) {
                setIssue(`${problem}.`);
                return;
              }
              close();
              submit();
            }}
          >
            <strong>{label}</strong>
            {naming && (
              <label>
                Name{' '}
                <input
                  required
                  value={name}
                  onChange={(e) => {
                    const next = e.target.value;
                    if (action === 'create') onCreatedChange({ ...created, name: next });
                    else setRenamed(next);
                    setIssue('');
                  }}
                />
              </label>
            )}
            {action === 'create' && (
              <>
                <label>
                  Kind{' '}
                  <select
                    value={kind}
                    onChange={(e) =>
                      onCreatedChange({ ...created, kind: e.target.value as GlobalKind })
                    }
                  >
                    <option value="variables">Variable</option>
                    <option value="titles">Title</option>
                    <option value="exports">Export</option>
                  </select>
                </label>
                <label>
                  Definition body{' '}
                  <textarea
                    value={body}
                    onChange={(e) => onCreatedChange({ ...created, body: e.target.value })}
                  />
                </label>
              </>
            )}
            <p>{explanation[action]}</p>
            {issue && <p role="alert">{issue}</p>}
            <div className={styles.toolbar}>
              <button
                type="button"
                ref={cancel}
                data-autofocus
                onClick={() => {
                  if (action === 'create') onCreatedChange(emptyGlobal);
                  close();
                }}
              >
                Cancel
              </button>
              <button disabled={disabled}>{label}</button>
            </div>
          </form>
        )
      }
    </Popover>
  );
}
