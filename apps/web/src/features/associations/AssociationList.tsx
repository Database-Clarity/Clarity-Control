import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { Link } from 'react-router-dom';
import { resolveAlias, type Association, type AssociationKind } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { Popover } from '../../ui/Popover';
import { scaledPx } from '../../ui/scale';
import { canonicalHash, itemFor } from '../navigation/catalog';
import { GameIcon } from '../navigation/FinderIcon';
import {
  associationKinds,
  associationStep,
  otherGroupPlace,
  placeAssociation,
  type AssociationPlace,
} from './associations';
import { makeRoom, type Slot } from './dragPlaces';
import { useRowDrag } from './useRowDrag';
import styles from './AssociationsPanel.module.scss';

/** The icon and the name every row starts with, whatever its controls are. */
export function AssociationName({ data, target }: { data: EditorData; target: number }) {
  const entry = itemFor(target, data);
  const name = entry?.name ?? `Tooltip ${target}`;
  return (
    <>
      <span className={styles.icon}>
        <GameIcon icon={entry?.icon} draggable={false} />
      </span>
      <Link to={`/t/${canonicalHash(target, data)}`} className={styles.name} title={name}>
        {name}
      </Link>
    </>
  );
}

function RowMenu({
  name,
  other,
  up,
  down,
  open,
  onOpenChange,
  onStep,
  onSwitch,
  onRemove,
}: {
  name: string;
  /** The label of the group the row is not in. */
  other: string;
  up: boolean;
  down: boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
  onStep(direction: -1 | 1): void;
  onSwitch(): void;
  onRemove(): void;
}) {
  const keys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey) return;
    const items = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
    ];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'ArrowDown'
        ? at + 1
        : event.key === 'ArrowUp'
          ? at - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? -1
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    items.at(next % items.length)?.focus();
  };
  const item = (label: string, run: () => void, shortcut?: string, disabled?: boolean) => (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      aria-keyshortcuts={shortcut && `Alt+Arrow${shortcut}`}
      onClick={() => {
        onOpenChange(false);
        run();
      }}
    >
      {label}
      {shortcut && <kbd aria-hidden="true">Alt+{shortcut === 'Up' ? '↑' : '↓'}</kbd>}
    </button>
  );
  return (
    <Popover
      label={`${name}: move or remove`}
      className={styles.handle}
      triggerLabel={`Move ${name}`}
      triggerTitle="Drag to move, click for more"
      trigger={
        <svg viewBox="0 0 8 14" aria-hidden="true">
          {[2, 7, 12].flatMap((y) =>
            [2, 6].map((x) => <circle key={x + y} cx={x} cy={y} r="1.2" />),
          )}
        </svg>
      }
      open={open}
      onOpenChange={onOpenChange}
      width={open ? scaledPx(208) : undefined}
      align="start"
      gap={0}
      contain
      flush
    >
      <div role="menu" aria-label={`Move ${name}`} className={styles.menu} onKeyDown={keys}>
        {item('Move up', () => onStep(-1), 'Up', !up)}
        {item('Move down', () => onStep(1), 'Down', !down)}
        {item(`Move to ${other}`, onSwitch)}
        {item('Remove', onRemove)}
      </div>
    </Popover>
  );
}

/**
 * The two groups of the opened section. An editor drags a row by its handle, or moves it from the
 * handle's menu or with Alt+Up and Alt+Down; the stored order is worked out in associations.ts.
 */
export function AssociationList({
  data,
  associated,
  labels,
  editable,
  adding,
  picker,
  tail,
  root,
  onAdding,
  onChange,
  onRemove,
}: {
  data: EditorData;
  associated: readonly Association[];
  labels: Record<AssociationKind, string>;
  editable: boolean;
  /** The group whose field is open, and the field. */
  adding: AssociationKind | undefined;
  picker: ReactNode;
  /** What follows the groups (the suggestions). */
  tail: ReactNode;
  root: RefObject<HTMLDivElement>;
  onAdding(kind: AssociationKind | undefined): void;
  onChange(update: (associated: Association[]) => Association[]): void;
  onRemove(hash: number): void;
}) {
  const id = useId();
  const [menu, setMenu] = useState<number>();
  const [said, setSaid] = useState('');
  // The row (or the group's +) that has the focus once the change is drawn.
  const focus = useRef<string>();
  useLayoutEffect(() => {
    if (!focus.current) return;
    root.current?.querySelector<HTMLElement>(focus.current)?.focus();
    focus.current = undefined;
  });
  const groups = associationKinds.map((kind) => associated.filter((entry) => entry.kind === kind));
  const nameOf = (hash: number) => {
    const target = resolveAlias(hash, data.aliases);
    return itemFor(target, data)?.name ?? `Tooltip ${target}`;
  };
  const place = (hash: number, to: AssociationPlace | undefined, keepFocus = true) => {
    if (!to) return;
    onChange((entries) => placeAssociation(entries, hash, to));
    if (keepFocus) focus.current = `[data-association="${hash}"] button`;
    const count = groups[associationKinds.indexOf(to.kind)].filter(
      (entry) => entry.hash !== hash,
    ).length;
    setSaid(`${nameOf(hash)}: ${labels[to.kind]}, ${to.index + 1} of ${count + 1}`);
  };
  const step = (hash: number, direction: -1 | 1) => {
    setMenu(undefined);
    place(hash, associationStep(associated, hash, direction));
  };
  const remove = (hash: number, kind: AssociationKind) => {
    const group = groups[associationKinds.indexOf(kind)];
    const at = group.findIndex((entry) => entry.hash === hash);
    const next = group[at + 1] ?? group[at - 1];
    focus.current = next
      ? `[data-association="${next.hash}"] button`
      : `[data-group="${kind}"] [data-add]`;
    setSaid(`${nameOf(hash)} removed`);
    onRemove(hash);
  };
  const { drag, start } = useRowDrag({
    list: root,
    counts: groups.map((group) => group.length),
    onLift: () => {
      setMenu(undefined);
      onAdding(undefined);
    },
    onDrop: (from, to) =>
      place(
        groups[from.group][from.index].hash,
        { kind: associationKinds[to.group], index: to.index },
        false,
      ),
  });
  const room =
    drag &&
    makeRoom(
      drag.shape,
      groups.map((group) => group.length),
      drag.from,
      drag.to,
    );
  const shift = (pixels: number | undefined) =>
    pixels ? { transform: `translateY(${pixels}px)` } : undefined;
  return (
    <div ref={root} className={styles.groups} data-dragging={drag ? '' : undefined}>
      {associationKinds.map((kind, group) => {
        const rows = groups[group];
        const dragged = drag?.from.group === group ? drag.from.index : undefined;
        const empty = rows.length === (dragged === undefined ? 0 : 1);
        return (
          <div
            key={kind}
            role="group"
            aria-labelledby={`${id}-${kind}`}
            data-group={kind}
            className={styles.group}
          >
            <div data-group-head style={group ? shift(room?.head) : undefined}>
              <div className={styles.heading}>
                <span id={`${id}-${kind}`}>{labels[kind]}</span>
                {editable && (
                  <button
                    type="button"
                    data-add
                    className={styles.quiet}
                    aria-label={`Add to ${labels[kind]}`}
                    title={`Add to ${labels[kind]}`}
                    aria-expanded={adding === kind}
                    onClick={() => onAdding(adding === kind ? undefined : kind)}
                  >
                    +
                  </button>
                )}
              </div>
              {adding === kind && picker}
            </div>
            {empty && (
              <p
                className={styles.none}
                data-over={drag?.to.group === group || undefined}
                style={group ? shift(room?.head) : undefined}
              >
                None
              </p>
            )}
            {rows.length > 0 && (
              <ol className={styles.rows}>
                {rows.map(({ hash }, index) => {
                  const at: Slot = { group, index };
                  const name = nameOf(hash);
                  return (
                    <li
                      key={hash}
                      data-association={hash}
                      data-dragged={dragged === index || undefined}
                      style={dragged === index ? undefined : shift(room?.row(at))}
                      onKeyDown={(event) => {
                        const direction =
                          event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : undefined;
                        if (!editable || drag || !direction || !event.altKey) return;
                        if (event.ctrlKey || event.metaKey || event.shiftKey) return;
                        event.preventDefault();
                        event.stopPropagation();
                        step(hash, direction);
                      }}
                    >
                      {editable && (
                        <span className={styles.grip} onPointerDown={(event) => start(event, at)}>
                          <RowMenu
                            name={name}
                            other={labels[associationKinds[1 - group]]}
                            up={Boolean(associationStep(associated, hash, -1))}
                            down={Boolean(associationStep(associated, hash, 1))}
                            open={menu === hash}
                            onOpenChange={(open) => setMenu(open ? hash : undefined)}
                            onStep={(direction) => step(hash, direction)}
                            onSwitch={() => place(hash, otherGroupPlace(associated, kind))}
                            onRemove={() => remove(hash, kind)}
                          />
                        </span>
                      )}
                      <AssociationName data={data} target={resolveAlias(hash, data.aliases)} />
                      {editable && (
                        <button
                          type="button"
                          className={`${styles.quiet} ${styles.remove}`}
                          aria-label={`Remove ${name}`}
                          title={`Remove ${name}`}
                          onClick={() => remove(hash, kind)}
                        >
                          ✕
                        </button>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        );
      })}
      {tail && <div style={shift(room?.tail)}>{tail}</div>}
      <span role="status" className="sr-only">
        {said}
      </span>
    </div>
  );
}
