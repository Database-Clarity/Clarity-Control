import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { globalNameIssue, type GlobalKind, type Lang } from '@clarity/core';
import { languageLabel } from '../../languageLabels';
import { Popover } from '../../ui/Popover';
import styles from './GlobalEntryWorkspace.module.scss';

const titles = {
  create: 'Create global',
  rename: 'Rename',
  remove: 'Remove',
  'remove-language': 'Remove language',
};
export type GlobalAction = keyof typeof titles;

const emptyGlobal = { name: '', kind: 'variables' as GlobalKind, body: '' };

/** Create, rename, and remove: each one changes a draft, saved with everything else. */
export function GlobalActions({
  className,
  open,
  disabled,
  onOpenChange,
  allowed,
  unsaved,
  name: current = '',
  kind: currentKind,
  lang,
  nameTaken,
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
  lang: Lang;
  /** `renaming` leaves the open global out: it may keep its name. */
  nameTaken(kind: GlobalKind, name: string, renaming: boolean): boolean;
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
  // What is typed for a new global stays when the menu closes; Cancel and Create clear it.
  const [created, setCreated] = useState(emptyGlobal);
  const [renamed, setRenamed] = useState('');
  const [issue, setIssue] = useState('');
  const available = (Object.keys(titles) as GlobalAction[]).filter((value) => allowed[value]);
  if (!available.length) return null;
  const naming = action === 'create' || action === 'rename';
  const { kind, body } = created;
  const name = action === 'create' ? created.name : renamed;
  const label = action ? titles[action] : 'Global actions';
  const explanation: Record<GlobalAction, string> = {
    create: `Create a definition in ${languageLabel(lang)}. Tooltips can use it at once, and it is saved with them.`,
    rename: 'Rename this global. Saving also changes the name in every text that uses it.',
    remove: unsaved
      ? 'Remove this unsaved global?'
      : 'Remove this global in every language? It cannot be saved while any text still uses it.',
    'remove-language':
      lang === 'en'
        ? `Remove the ${languageLabel(lang)} definition? It cannot be saved while any text still uses this global.`
        : `Remove the ${languageLabel(lang)} definition? Once that is published, tooltips that use it show English in ${languageLabel(lang)}.`,
  };
  const submit = () => {
    if (!naming) return action === 'remove' ? onRemove() : onRemoveLanguage();
    if (action === 'create') {
      setCreated(emptyGlobal);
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
                    (nameTaken(target, name, action === 'rename') && `Another global is already named ${name}`))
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
                    if (action === 'create') setCreated((old) => ({ ...old, name: next }));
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
                    onChange={(e) => setCreated({ ...created, kind: e.target.value as GlobalKind })}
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
                    onChange={(e) => setCreated({ ...created, body: e.target.value })}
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
                  if (action === 'create') setCreated(emptyGlobal);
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
