import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { redo, undo } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { writeVariable, type MarkupGlobals } from '@clarity/core';
import {
  applyPlacement,
  followPlacement,
  isPhone,
  placeAnchored,
  visibleArea,
} from '../../ui/anchorPlacement';
import { focusOnOpen } from '../../ui/focus';
import { globalAggregates } from '../../services/globalsFlag';
import { MarkupSnippet } from '../preview';
import {
  closeLink,
  leaveLink,
  removeLink,
  unfilled as placeholdersIn,
  writeLinkField,
  type OpenLink,
} from './linkFields';
import {
  addressNote,
  addressProblem,
  placeholderAddress,
  resolveAddress,
  webAddress,
} from './links';
import { NewTitleFields } from './NewTitleFields';
import {
  canOpen,
  openDefinition,
  renderGlobals,
  resolveIn,
  type ReferenceHost,
} from './referenceActions';
import { locateBlocks, locateVariables } from './references';
import { leaveStop } from './suggest/stops';
import { openUrl } from './urls';
import styles from './LinkPopover.module.scss';

interface Choice {
  name: string;
  /** Defined in this tooltip, else in the global variables or titles. */
  own: boolean;
  /** The address the variable stands for; a title's text is shown under the list instead. */
  hint?: string;
}

/** `#name` or `#{name}` alone: the variable's name. */
const variableIn = (target: string) => /^#\{?([a-zA-Z0-9]+)\}?$/.exec(target.trim())?.[1];

/** An address as it can stand between a link's brackets: what would end the markup is encoded. */
const encodeAddress = (address: string) =>
  address
    .trim()
    .replace(/[[\]<>\s]/g, (found) => `%${found.charCodeAt(0).toString(16).toUpperCase()}`)
    .replaceAll('/*', '/%2A');

function choicesFor(name: string, doc: string, globals: MarkupGlobals): Choice[] {
  const found = new Map<string, Choice>();
  if (name === 'title') {
    for (const [title] of locateBlocks(doc, 'title')) found.set(title, { name: title, own: true });
    for (const [title] of locateBlocks(globals.titles, 'title'))
      found.set(title, { name: title, own: false });
  } else {
    const add = (text: string, own: boolean) => {
      for (const [variable, { value }] of locateVariables(text))
        if (webAddress(value)) found.set(variable, { name: variable, own, hint: value });
    };
    add(doc, true);
    add(globals.variables, false);
  }
  return [...found.values()];
}

/** Scrolls a list, and only the list, to its highlighted choice. */
function showActive(list: Element | null) {
  const option = list?.querySelector('[aria-selected="true"]')?.getBoundingClientRect();
  if (!list || !option) return;
  const box = list.getBoundingClientRect();
  if (option.top < box.top) list.scrollTop -= box.top - option.top;
  else if (option.bottom > box.bottom) list.scrollTop += option.bottom - box.bottom;
}

/**
 * The fields of the link or title that is open (linkFields.ts): its text, and its address or title.
 * Each edit goes straight into the text; what the text cannot hold stays in the field with the
 * reason, and the text keeps what it had. Beside the link's text, on every screen size.
 */
export function LinkPopover({
  open,
  view,
  host,
  readOnly,
}: {
  open: OpenLink;
  view: EditorView;
  host: ReferenceHost;
  readOnly: boolean;
}) {
  const { link } = open;
  const { state } = view;
  const isTitle = link.name === 'title';
  const surface = useRef<HTMLDivElement>(null);
  const textField = useRef<HTMLInputElement>(null);
  const targetField = useRef<HTMLInputElement>(null);
  const doc = state.doc.toString();
  const text = state.sliceDoc(link.openTo, link.closeFrom);
  const target = state.sliceDoc(link.target.from, link.target.to);
  const globals = useMemo(() => renderGlobals(host, doc), [host, doc]);
  const choices = useMemo(
    () => choicesFor(link.name, doc, host.globals),
    [link.name, doc, host.globals],
  );

  // A new title is made in the place of the title's field, for as long as this link is open.
  const [making, setMaking] = useState<{ request: number; typed: string; typing: boolean }>();
  const makes = isTitle && !readOnly && making?.request === open.request;
  // A global's own page holds no titles of its own.
  const hash = host.selfHash();
  const canMake = isTitle && hash !== undefined && !globalAggregates.includes(hash);

  useLayoutEffect(() => {
    const field = open.focus === 'target' ? targetField.current : textField.current;
    if (!open.focus || !field) return;
    // Just inserted, with something to fill in: what is typed next belongs in the field, also on a
    // touch screen, where it would otherwise go into the text.
    if (open.blank.text || open.blank.target) field.focus();
    else if (!focusOnOpen(field)) return;
    field.select();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once each time the link is opened.
  }, [open.focus, open.request]);

  const back = useRef(false);
  useLayoutEffect(() => {
    if (back.current) focusOnOpen(targetField.current, surface.current);
    back.current = false;
  }, [makes]);

  // Focus never falls to the page when the link goes away under a focused field (undo).
  useLayoutEffect(() => {
    const element = surface.current;
    return () => {
      if (element?.contains(document.activeElement)) view.focus();
    };
  }, [view]);

  // A press anywhere else closes it. A press on a link's text is answered by its click.
  useEffect(() => {
    const press = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || surface.current?.contains(event.target)) return;
      if (event.target.closest('.cm-ref') && view.dom.contains(event.target)) return;
      closeLink(view);
    };
    document.addEventListener('pointerdown', press, true);
    return () => document.removeEventListener('pointerdown', press, true);
  }, [view]);

  // The room the open list was last fitted to; 0 without a list.
  const listRoom = useRef(0);
  const place = () => {
    const element = surface.current;
    if (!element) return;
    const { scrollTop } = element;
    const first = view.coordsAtPos(link.openTo, 1);
    const last = view.coordsAtPos(link.closeFrom, -1);
    const scroller = view.scrollDOM.getBoundingClientRect();
    const shown = first && last && last.bottom > scroller.top && first.top < scroller.bottom;
    element.style.visibility = shown ? '' : 'hidden';
    if (!shown) return;
    const area = visibleArea();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    element.style.maxHeight = '';
    const placement = placeAnchored({
      trigger: { top: first.top, bottom: last.bottom, left: first.left, right: last.right },
      area,
      width: isPhone() ? area.width : 23 * rem,
      height: element.scrollHeight + 2,
      align: 'start',
    });
    applyPlacement(element, placement);
    element.style.setProperty('--room', `${placement.maxHeight}px`);
    element.scrollTop = scrollTop;
    // Where not everything fits (a phone's keyboard), an open list keeps its field above it.
    const list = element.querySelector('[role="listbox"]');
    const room = list ? placement.maxHeight : 0;
    if (list?.parentElement && room !== listRoom.current) {
      element.scrollTop +=
        list.parentElement.getBoundingClientRect().top -
        element.getBoundingClientRect().top -
        rem / 2;
      showActive(list);
    }
    listRoom.current = room;
  };
  const placeNow = useRef(place);
  placeNow.current = place;
  useLayoutEffect(() => placeNow.current());
  useEffect(
    () =>
      followPlacement(
        () => surface.current,
        () => placeNow.current(),
      ),
    [],
  );

  const done = () => {
    if (!leaveStop(view)) leaveLink(view);
  };
  const keys = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (event.key === 'Escape') {
      closeLink(view);
      view.focus();
    } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) done();
    else if (mod && !event.altKey && (key === 'z' || key === 'y')) {
      // One history: a field's edit is an edit of the text.
      if (key === 'y' || event.shiftKey) redo(view);
      else undo(view);
    } else if (event.key === 'Tab') {
      // Tab stays among the fields and buttons; Enter and Escape go back to the text.
      const stops = [
        ...(surface.current?.querySelectorAll<HTMLElement>(
          'input, textarea, button:not([tabindex="-1"]), [role="group"]',
        ) ?? []),
      ].filter(
        (stop) =>
          !stop.hasAttribute('disabled') &&
          // A long explanation scrolls by key.
          (stop.role !== 'group' || stop.scrollHeight > stop.clientHeight),
      );
      const at = stops.indexOf(document.activeElement as HTMLElement);
      stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const definition = isTitle
    ? resolveIn({ kind: 'title', name: target }, doc, host)
    : (variableIn(target) &&
        resolveIn({ kind: 'variable', name: variableIn(target)! }, doc, host)) ||
      null;
  const address = isTitle ? null : resolveAddress(target, globals);
  const unfilled = !!open.blank.target && target === (isTitle ? 'Name' : placeholderAddress);
  const problem = isTitle
    ? definition?.status === 'missing'
      ? unfilled
        ? 'Choose the title this text shows.'
        : `There is no title named ${target}.`
      : null
    : addressProblem(target, globals);

  /** The document's value of a target as the field shows it: a known variable by its name. */
  const variable = isTitle ? undefined : variableIn(target);
  const shownTarget =
    variable && definition?.status === 'found' && !definition.fallback ? variable : target;
  const writeTarget = (value: string): string | null => {
    const name = value.trim();
    const choice = choices.find((item) => item.name === name);
    if (isTitle) {
      if (!choice) return `There is no title named ${name}.`;
      return writeLinkField(view, 'target', name) ? null : 'This title cannot be used here.';
    }
    if (choice && variable === name) return null;
    const written = choice ? writeVariable(name) : encodeAddress(value);
    return writeLinkField(view, 'target', written) ? null : 'This address cannot be used here.';
  };

  return createPortal(
    <div
      ref={surface}
      className={styles.popover}
      role="dialog"
      aria-label={makes ? 'New title' : isTitle ? 'Title' : 'Link'}
      tabIndex={-1}
      onKeyDown={keys}
    >
      {(!makes || open.blank.text) && (
        <Field
          key={`text${link.from}:${open.request}`}
          label="Text"
          input={textField}
          value={text}
          stored={text}
          restore={(stored) => writeLinkField(view, 'text', stored)}
          blank={!!open.blank.text}
          readOnly={readOnly}
          write={(value) =>
            writeLinkField(view, 'text', value)
              ? null
              : 'This text cannot hold tags, symbols, square brackets, or //.'
          }
        />
      )}
      {makes ? (
        <NewTitleFields
          view={view}
          host={host}
          words={placeholdersIn(state, link).text ? '' : text}
          typed={making.typed}
          typing={making.typing}
          fit={() => placeNow.current()}
          onBack={() => {
            back.current = true;
            setMaking(undefined);
          }}
        />
      ) : (
        <>
          <Field
            key={`target${link.from}:${open.request}`}
            label={isTitle ? 'Title' : 'Address'}
            input={targetField}
            value={shownTarget}
            stored={target}
            restore={(stored) => writeLinkField(view, 'target', stored)}
            blank={!!open.blank.target}
            readOnly={readOnly}
            choices={choices}
            choicesLabel={isTitle ? 'Titles' : 'Variables with an address'}
            listAtOnce={isTitle}
            placeholder={isTitle ? 'Choose a title' : 'https://'}
            write={writeTarget}
            fit={() => placeNow.current()}
            onNew={
              canMake
                ? (typed, typing) => setMaking({ request: open.request, typed, typing })
                : undefined
            }
            problem={problem}
            note={isTitle || problem ? null : addressNote(target, globals)}
            about={(name) => {
              if (name === '') return null;
              const chosen = name ?? (isTitle ? target : undefined);
              if (isTitle && chosen) {
                const found = resolveIn({ kind: 'title', name: chosen }, doc, host);
                if (found.status !== 'found') return null;
                return (
                  <div
                    className={styles.explanation}
                    role="group"
                    aria-label="Explanation"
                    tabIndex={-1}
                  >
                    <MarkupSnippet
                      text={found.value ?? ''}
                      lang={found.lang ?? host.lang}
                      globals={globals}
                    />
                  </div>
                );
              }
              const stands = name
                ? choices.find((item) => item.name === name)?.hint
                : address !== target.trim()
                  ? address
                  : null;
              return stands ? <p className={styles.address}>{stands}</p> : null;
            }}
          />
          <div className={styles.actions}>
            {isTitle ? (
              definition &&
              canOpen(definition, host) && (
                <button
                  type="button"
                  onClick={() => {
                    closeLink(view);
                    openDefinition(view, definition, host);
                  }}
                >
                  Go to definition
                </button>
              )
            ) : (
              <button
                type="button"
                disabled={problem !== null}
                onClick={() => address && openUrl(address)}
              >
                Open address
              </button>
            )}
            {!readOnly && (
              <button type="button" onClick={() => removeLink(view)}>
                {isTitle ? 'Remove title' : 'Remove link'}
              </button>
            )}
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}

/**
 * One field. `write` puts a value into the text, or says why it cannot; the text then keeps the
 * last value it took, and an emptied field puts back the value it opened with.
 */
function Field({
  label,
  input,
  value,
  stored,
  restore,
  blank,
  readOnly,
  write,
  placeholder,
  problem = null,
  note = null,
  choices,
  choicesLabel,
  listAtOnce = false,
  fit,
  onNew,
  about,
}: {
  label: string;
  input: React.RefObject<HTMLInputElement>;
  value: string;
  /** The value as it is written in the text. */
  stored: string;
  /** Puts the text back as it was when the field opened. */
  restore(stored: string): void;
  blank: boolean;
  readOnly: boolean;
  write(value: string): string | null;
  placeholder?: string;
  /** What is wrong with the value in the text. */
  problem?: string | null;
  /** A warning about a value that works. */
  note?: string | null;
  choices?: readonly Choice[];
  choicesLabel?: string;
  /** The list opens with the field (a title is always chosen from it). */
  listAtOnce?: boolean;
  /** Fits the popover again when the list opens, closes, or changes its length. */
  fit?(): void;
  /**
   * Makes a new title, where there is none for what the field holds: first in the list (`typing`),
   * and under the field while the list is closed.
   */
  onNew?(typed: string, typing: boolean): void;
  /** What a choice, or the value in the text, stands for (nothing for an empty or refused draft). */
  about?(choice?: string): ReactNode;
}) {
  const id = useId();
  const [draft, setDraft] = useState(blank ? '' : value);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [listed, setListed] = useState(false);
  const [filter, setFilter] = useState('');
  const [active, setActive] = useState(-1);
  const opened = useRef(stored);
  // The value this field last saw in the text: any other one came from elsewhere (undo).
  const seen = useRef(value);
  if (seen.current !== value) {
    seen.current = value;
    if (draft.trim() !== value && draft.trim()) {
      setDraft(value);
      setRefusal(null);
    }
  }
  const listbox = useRef<HTMLUListElement>(null);
  useEffect(() => showActive(listbox.current), [active]);

  const offersNew = (name: string) =>
    !!onNew &&
    !readOnly &&
    (name
      ? !choices?.some((item) => item.name === name) && (name !== value || problem !== null)
      : blank);
  /** The list for what is typed: null is the new title. */
  const rowsFor = (name: string, filter: string): (Choice | null)[] => {
    const wanted = filter.trim().replace(/^#\{?/, '').toLowerCase();
    const matching = (choices ?? []).filter((item) => item.name.toLowerCase().includes(wanted));
    return offersNew(name.trim()) ? [null, ...matching] : matching;
  };
  const rows = rowsFor(draft, filter);
  const showList = listed && !readOnly && rows.length > 0;
  const fitNow = useRef(fit);
  fitNow.current = fit;
  useLayoutEffect(() => fitNow.current?.(), [showList, rows.length]);
  const openList = () => {
    if (!choices?.length || readOnly) return;
    setFilter('');
    setListed(true);
    setActive(rowsFor(draft, '').findIndex((item) => item?.name === draft.trim()));
  };
  const change = (next: string) => {
    setDraft(next);
    const reason = next.trim() ? write(next) : null;
    if (!next.trim()) restore(opened.current);
    setRefusal(reason);
    return reason;
  };
  const choose = (choice: Choice | null) => {
    if (!choice) return onNew?.(draft.trim(), true);
    change(choice.name);
    setListed(false);
    input.current?.focus();
  };
  const keys = (event: KeyboardEvent) => {
    if (!choices?.length || event.nativeEvent.isComposing) return;
    const picks = showList ? rows[active] : undefined;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      if (!showList) openList();
      else setActive((active + step + rows.length) % rows.length);
    } else if (event.key === 'Enter' && picks !== undefined) choose(picks);
    else if (showList && event.key === 'Escape') setListed(false);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  // An empty field says nothing until something was typed: the placeholder asks for it. Neither
  // does a name being typed while the list has a match, whose meaning shows instead.
  const matched = showList && !!rows[active];
  const reason = matched || (blank && !draft.trim()) ? null : (refusal ?? problem);
  const said = reason ?? (matched || !draft.trim() ? null : note);

  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      <div
        className={styles.control}
        // Leaving the field for anything but its list closes the list, and an emptied field shows
        // what the text has.
        onBlur={(event) => {
          if (event.currentTarget.contains(event.relatedTarget)) return;
          setListed(false);
          if (!blank && !draft.trim()) setDraft(value);
        }}
      >
        <input
          ref={input}
          id={id}
          type="text"
          autoComplete="off"
          spellCheck={choices ? false : undefined}
          enterKeyHint="done"
          value={draft}
          readOnly={readOnly}
          placeholder={placeholder}
          aria-invalid={reason ? true : undefined}
          aria-describedby={said ? `${id}-reason` : undefined}
          {...(choices?.length &&
            !readOnly && {
              role: 'combobox',
              'aria-expanded': showList,
              'aria-controls': `${id}-list`,
              'aria-autocomplete': 'list' as const,
              'aria-activedescendant':
                showList && active >= 0 ? `${id}-choice-${active}` : undefined,
            })}
          onFocus={() => listAtOnce && blank && !draft && openList()}
          onClick={() => listAtOnce && openList()}
          onKeyDown={(event) => {
            // A refused value is not lost to Enter: the field stays, with the reason.
            if (event.key === 'Enter' && refusal && !(showList && active >= 0))
              event.stopPropagation();
            else keys(event);
          }}
          onChange={(event) => {
            const next = event.target.value;
            change(next);
            if (!choices?.length) return;
            // A web address needs no list; a name, or a title, filters it.
            setFilter(next);
            setActive(
              next.trim()
                ? Math.max(
                    0,
                    rowsFor(next, next).findIndex((item) => item),
                  )
                : -1,
            );
            setListed(listAtOnce || (next.trim() !== '' && !next.includes('/')));
          }}
        />
        {!!choices?.length && !readOnly && (
          <button
            type="button"
            tabIndex={-1}
            className={styles.toggle}
            aria-label={choicesLabel}
            title={choicesLabel}
            aria-expanded={showList}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => (showList ? setListed(false) : openList())}
          />
        )}
        {showList && (
          <ul
            ref={listbox}
            id={`${id}-list`}
            className={styles.list}
            role="listbox"
            aria-label={choicesLabel}
            onPointerDown={(event) => event.pointerType === 'mouse' && event.preventDefault()}
          >
            {rows.map((item, index) => (
              <li
                key={item?.name ?? ''}
                id={`${id}-choice-${index}`}
                role="option"
                className={item ? undefined : styles.new}
                aria-selected={index === active}
                tabIndex={-1}
                onPointerMove={(event) => event.pointerType === 'mouse' && setActive(index)}
                onClick={() => choose(item)}
              >
                <span>{item?.name ?? 'New title'}</span>
                <small>{!item || item.own ? 'This tooltip' : 'Global'}</small>
              </li>
            ))}
          </ul>
        )}
      </div>
      {said && (
        <p id={`${id}-reason`} className={styles.problem} role="status">
          {said}
        </p>
      )}
      {!showList && offersNew(draft.trim()) && (
        <button
          type="button"
          className={styles.newButton}
          onClick={() => onNew!(draft.trim(), false)}
        >
          New title
        </button>
      )}
      {about?.(
        showList
          ? rows[active] === null
            ? ''
            : rows[active]?.name
          : draft.trim() && !refusal
            ? undefined
            : '',
      )}
    </div>
  );
}
