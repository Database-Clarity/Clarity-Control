import {
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type MutableRefObject,
  type ReactNode,
  type Ref,
} from 'react';
import { flushSync } from 'react-dom';
import { EnhancedArrow } from '../../ui/EnhancedArrow';
import { FinderIcon } from './FinderIcon';
import { retainedFinderRows } from './finderWindow';
import styles from './TooltipFinder.module.scss';

export function FinderFrame({
  variant,
  children,
  feedback,
}: {
  variant: 'bar' | 'sheet' | 'selection';
  children: ReactNode;
  feedback?: boolean;
}) {
  return (
    <section
      aria-label={variant === 'selection' ? 'Add an association' : 'Tooltip navigation'}
      className={styles.finder}
      data-variant={variant}
      data-feedback={feedback || undefined}
    >
      {children}
    </section>
  );
}

export function FinderField({
  fieldRef,
  icon,
  indicator,
  ...inputProps
}: ComponentPropsWithoutRef<'input'> & {
  fieldRef: Ref<HTMLInputElement>;
  icon?: string;
  indicator?: ReactNode;
}) {
  return (
    <div className={styles.field} data-icon={icon ? '' : undefined}>
      {icon && (
        <span className={styles.fieldIcon} aria-hidden="true">
          <FinderIcon icon={icon} immediate />
        </span>
      )}
      <input
        aria-label="Tooltip"
        {...inputProps}
        ref={fieldRef}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        autoComplete="off"
        spellCheck={false}
        className={styles.input}
      />
      {indicator}
    </div>
  );
}

export function FinderListbox({
  listRef,
  count,
  rowHeight,
  draggingScrollbar,
  ...props
}: ComponentPropsWithoutRef<'ul'> & {
  listRef: Ref<HTMLUListElement>;
  count: number;
  rowHeight: number;
  draggingScrollbar?: boolean;
}) {
  return (
    <ul
      {...props}
      ref={listRef}
      role="listbox"
      aria-label="Tooltips"
      className={styles.listbox}
      data-windowed={count > 80 || undefined}
      data-scrollbar-drag={draggingScrollbar || undefined}
      data-eager-rows={count <= retainedFinderRows || undefined}
      style={
        {
          '--finder-row-height': `${rowHeight}px`,
          position: count > retainedFinderRows ? 'relative' : undefined,
        } as CSSProperties
      }
    />
  );
}

export function FinderVirtualRows({ height, children }: { height: number; children: ReactNode }) {
  return (
    <li role="presentation" style={{ height }}>
      <ul className={styles.virtualRows} role="presentation">
        {children}
      </ul>
    </li>
  );
}

export function FinderOptionView({
  id,
  index,
  current,
  active,
  total,
  virtual,
  rowHeight,
  narrow = false,
  stacked,
  title,
  global,
  grouped,
  name,
  category,
  perk,
  allCategories,
  enhanced,
  tail,
  onActive,
  onCommit,
  icon,
  markers,
}: {
  id: string;
  index: number;
  current: boolean;
  active: boolean;
  total: number;
  virtual: boolean;
  rowHeight: number;
  twoLine: boolean;
  narrow?: boolean;
  stacked: boolean;
  title?: string;
  global: boolean;
  grouped?: string;
  name: string;
  category?: string;
  perk?: string;
  allCategories: boolean;
  enhanced: boolean;
  tail: string;
  onActive(index: number): void;
  onCommit(): void;
  icon: ReactNode;
  markers?: ReactNode;
}) {
  return (
    <li
      id={id}
      style={
        virtual
          ? {
              position: 'absolute',
              top: 0,
              transform: `translateY(${index * rowHeight}px)`,
              left: 0,
              right: 0,
            }
          : undefined
      }
      role="option"
      aria-selected={current}
      aria-posinset={index + 1}
      aria-setsize={total}
      data-active={active || undefined}
      data-current={current || undefined}
      title={title}
      className={styles.option}
      data-markers={markers === undefined ? 'off' : undefined}
      data-two-line={(!global && (stacked || narrow)) || undefined}
      data-grouped={grouped || undefined}
      onMouseDown={(event) => event.preventDefault()}
      onMouseMove={() => !active && onActive(index)}
      onClick={() => onCommit()}
    >
      <span className={styles.mark} aria-hidden="true"></span>
      {icon}
      <span className={styles.name}>{name}</span>
      {global ? (
        allCategories && <small>{category}</small>
      ) : (
        <small>
          {enhanced && (
            <span className={styles.enhanced} title="Has an enhanced version">
              <EnhancedArrow />
            </span>
          )}
          {!stacked && perk && <span className={styles.perk}>{perk}</span>}
          {tail && (
            <span className={styles.tail}>
              {!stacked && perk && ' · '}
              {tail}
            </span>
          )}
        </small>
      )}
      {markers !== undefined && <span className={styles.markers}>{markers}</span>}
    </li>
  );
}

/**
 * The whole text of the highlighted row when its name or context is cut off, in the finder's own
 * surface (not a native title). It follows the highlight (pointer or keys) once it has moved in
 * this opening, and hides while the list scrolls. Screen readers already get the whole option.
 */
export function FinderHint({
  list,
  activeId,
}: {
  list: MutableRefObject<HTMLUListElement | null>;
  activeId: string | undefined;
}) {
  const [hint, setHint] = useState<{
    name: string;
    context: string;
    top: number;
    above: boolean;
  }>();
  const opened = useRef(activeId);
  useEffect(() => {
    const element = list.current;
    const hide = () => setHint(undefined);
    element?.addEventListener('scroll', hide, { passive: true });
    return () => element?.removeEventListener('scroll', hide);
  }, [list]);
  useEffect(() => {
    const element = list.current;
    const moved = activeId !== opened.current;
    opened.current = undefined;
    if (!element || !activeId || !moved) {
      setHint(undefined);
      return;
    }
    const measure = () => {
      const row = document.getElementById(activeId);
      const parts = row?.querySelectorAll<HTMLElement>(
        `.${styles.name}, small, .${styles.perk}, .${styles.tail}`,
      );
      const area = element.offsetParent;
      if (!row || !area || ![...parts!].some((part) => part.scrollWidth > part.clientWidth + 1)) {
        setHint(undefined);
        return;
      }
      const at = row.getBoundingClientRect();
      const top = area.getBoundingClientRect().top;
      // Below the row, or above it when the list's end is too close.
      const above = at.bottom + 3 * at.height > element.getBoundingClientRect().bottom;
      setHint({
        name: row.querySelector(`.${styles.name}`)?.textContent ?? '',
        context: row.querySelector('small')?.textContent ?? '',
        top: (above ? at.top : at.bottom) - top,
        above,
      });
    };
    if (typeof ResizeObserver === 'undefined') {
      measure();
      return;
    }
    // Measuring here would lay out the new rows an extra time. The observer first reports in this
    // frame, once they are laid out and before they are painted.
    const observer = new ResizeObserver(() => {
      observer.disconnect();
      flushSync(measure);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [list, activeId]);
  if (!hint) return null;
  return (
    <div
      className={styles.hint}
      aria-hidden="true"
      style={{ top: hint.top, transform: hint.above ? 'translateY(-100%)' : undefined }}
    >
      {hint.name}
      {hint.context && <small>{hint.context}</small>}
    </div>
  );
}
