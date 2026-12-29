import { offersBaseEnhanced } from '../markupScope';
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import { EditorView } from '@codemirror/view';
import { markupSnippetExamples, type Lang, type MarkupGlobals } from '@clarity/core';
import { EntryGlyph } from './EntryGlyph';
import { AllPopover } from './AllPopover';
import {
  entryMessage,
  establishedSnippets,
  leadEntries,
  markupEntries,
  pressEntry,
  rowEntries,
  rowSeparator,
  tagEntryId,
  type MarkupEntry,
} from './entries';
import { observeDock } from './dock';
import {
  elementLabel,
  isElementName,
  type TagSelection,
  type TagSelectionStore,
} from '../elementTags';
import { useKeyboardFollow, useKeyboardInset } from '../../../ui/useKeyboardInset';
import type { UsageCorpus } from '../suggest/usage';
import styles from './MarkupRow.module.scss';
import { NumberStrip } from '../numbers/NumberTools';
import type { NumberStore } from '../numbers/state';
import { useSnippetCatalogue } from '../suggest/custom';

const noSubscription = () => () => {};
const untagged: TagSelection = { kind: 'none' };
const noTagSelection = () => untagged;
const noneSwitchedOn = () => null;
const isElementIcon = (entry: MarkupEntry) =>
  entry.id.startsWith('icon:') && isElementName(entry.id.slice('icon:'.length));

/** Buttons with a number key: the first nine on the row. */
const numbered = 9;

/**
 * The markup row: a 30px strip at the top of the editor (44px on touch) with the options an
 * author reaches for most, and "All" pinned at its end for every other one. The buttons never take
 * focus from the text, so the selection they act on stays put; keyboard users move along the row
 * with the arrow keys, insert with Enter or a number, and land back in the text. "Raw", beside
 * "All", flips the whole text between symbols and raw markup (the Ctrl+Shift+. toggle).
 *
 * Docked (a phone), the same row is a bar fixed to the bottom of the visible page, on the keyboard:
 * Suggest sits beside "All", and Raw moves to the status bar. While translating, it leads with the
 * entries the English text uses (`leadEntries`).
 */
export const MarkupRow = memo(function MarkupRow({
  view,
  globals,
  liveGlobals,
  lang = 'en',
  usage,
  rawView,
  onRawView,
  docked = false,
  disabled = false,
  onSuggest,
  sourceText,
  tagSelection,
  numbers,
  onNumbers,
}: {
  view: RefObject<EditorView | null>;
  /** The definitions the buttons depend on: another object only when those change. */
  globals: MarkupGlobals;
  /** What an insertion reads: also the texts of other drafts, as they are now. */
  liveGlobals: { readonly current: MarkupGlobals };
  lang?: Lang;
  usage?: UsageCorpus;
  /** Whether the text shows as raw markup; undefined when this editor draws no symbols. */
  rawView?: boolean;
  onRawView?(): void;
  /** Fixed to the bottom of the visible page, on the keyboard (a phone). */
  docked?: boolean;
  /** The text is paused read-only: the row keeps its place but nothing in it can be used. */
  disabled?: boolean;
  /** Opens the suggestion menu; shown on the docked bar only. */
  onSuggest?(): void;
  /** The English text of this tooltip while translating: the docked bar leads with its entries. */
  sourceText?: string;
  /** Whether the selection can be tagged with an element (the row's "Tag selection" mode). */
  tagSelection?: TagSelectionStore;
  numbers?: NumberStore;
  onNumbers?(): void;
}) {
  const tagMode = useSyncExternalStore(
    tagSelection?.subscribe ?? noSubscription,
    tagSelection?.getSnapshot ?? noTagSelection,
  );
  const switchedOn = useSyncExternalStore(
    tagSelection?.subscribe ?? noSubscription,
    tagSelection?.getSwitchedOn ?? noneSwitchedOn,
  );
  // The toolbar catalogue depends only on variable definitions.
  const variables = globals.variables;
  const allowBaseEnhanced = offersBaseEnhanced(globals);
  const catalogue = useSnippetCatalogue((state) => state.byLang[lang]);
  const entries = useMemo(() => {
    const scoped = { variables, titles: '', allowBaseEnhanced };
    // Until the team's snippets have loaded, the usual ones hold their places (disabled), so the
    // buttons after them never move.
    return markupEntries(
      scoped,
      '',
      catalogue ? establishedSnippets(catalogue, scoped) : markupSnippetExamples,
    );
  }, [variables, allowBaseEnhanced, catalogue]);
  const lead = docked ? sourceText : undefined;
  const items = useMemo(() => leadEntries(rowEntries(entries), lead), [entries, lead]);
  const buttons = items.filter((item): item is MarkupEntry => item !== rowSeparator);
  const scroller = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [message, setMessage] = useState('');
  /** Shows a message and reads it out in the editor's own live region, which is always there. */
  function say(text: string) {
    setMessage(text);
    if (text) view.current?.dispatch({ effects: EditorView.announce.of(text) });
  }
  const bar = useRef<HTMLDivElement>(null);
  useKeyboardInset(docked);
  // The keyboard opening keeps the caret's paragraph (or a focused field, the All filter) in view.
  useKeyboardFollow(docked);
  useEffect(() => {
    const element = bar.current;
    if (!docked || !element) return;
    return observeDock(element);
  }, [docked]);

  const waits = (entry: MarkupEntry) => !catalogue && entry.team === true;

  function run(entry: MarkupEntry) {
    const editor = view.current;
    if (!editor || waits(entry)) return;
    const refusal = tagMode.kind === 'refused' && isElementIcon(entry) ? tagMode.reason : '';
    const result = pressEntry(entry, editor, liveGlobals.current);
    // A selection that cannot be tagged: the icon went in at the caret as before; say why.
    say(
      refusal && (result === 'inserted' || result === 'context' || typeof result === 'object')
        ? `${result === 'inserted' ? 'Symbol inserted at the caret. ' : ''}${refusal}`
        : entryMessage(result),
    );
    if (result !== 'inserted') editor.focus();
  }

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 6000);
    return () => window.clearTimeout(timer);
  }, [message]);

  const showNumbers = Boolean(numbers && onNumbers);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const wrap = element.parentElement!;
    const cuts = {
      start: wrap.style.getPropertyValue('--cut-start'),
      end: wrap.style.getPropertyValue('--cut-end'),
    };
    const measure = () => {
      const { scrollLeft, clientWidth, scrollWidth } = element;
      // How much shows of a button cut at either edge, when less than half of it does (else 0).
      // Tag mode's slim fades (scrollWrap ::before/::after) widen over such a sliver: its accent
      // outline would otherwise stand at full contrast just past the fade. Read on scroll and
      // resize only (never per key); the writes happen after the reads and only on a change.
      const right = scrollLeft + clientWidth;
      let start = 0;
      let end = 0;
      for (const child of element.children) {
        if (!(child instanceof HTMLElement) || !child.hasAttribute('data-row-button')) continue;
        const left = child.offsetLeft - element.offsetLeft;
        const width = child.offsetWidth;
        if (left < scrollLeft && left + width > scrollLeft) {
          const shows = left + width - scrollLeft;
          if (shows * 2 <= width) start = shows;
        } else if (left < right && left + width > right) {
          const shows = right - left;
          if (shows * 2 <= width) end = shows;
          break;
        }
      }
      // Apply the observer's measurement in this frame, including when the editor remounts
      // for another global. A React state update here can leave one paint without the fades.
      wrap.toggleAttribute('data-more-start', scrollLeft > 1);
      wrap.toggleAttribute('data-more-end', right < scrollWidth - 1);
      for (const [edge, shows] of [
        ['start', start],
        ['end', end],
      ] as const) {
        const value = shows ? `${shows}px` : '';
        if (cuts[edge] === value) continue;
        cuts[edge] = value;
        if (value) wrap.style.setProperty(`--cut-${edge}`, value);
        else wrap.style.removeProperty(`--cut-${edge}`);
      }
    };
    element.addEventListener('scroll', measure, { passive: true });
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    // ResizeObserver supplies the initial dimensions after layout. Measuring here would
    // force a layout halfway through the editor's document switch.
    const frame = observer ? undefined : requestAnimationFrame(measure);
    // Number chips can be replaced while the scroller's own dimensions stay fixed.
    let contentFrame = 0;
    const content = new MutationObserver(() => {
      if (contentFrame) return;
      contentFrame = requestAnimationFrame(() => {
        contentFrame = 0;
        measure();
      });
    });
    content.observe(element, { childList: true, subtree: true, characterData: true });
    // The wheel scrolls the row sideways (a vertical wheel has nothing else to do over it).
    const wheel = (event: WheelEvent) => {
      if (element.scrollWidth <= element.clientWidth) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      element.scrollLeft += delta;
      event.preventDefault();
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      element.removeEventListener('scroll', measure);
      element.removeEventListener('wheel', wheel);
      observer?.disconnect();
      content.disconnect();
      cancelAnimationFrame(contentFrame);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [items, showNumbers]);

  // Entering "Tag selection" mode brings the element symbols into view when the strip hides any
  // of them (once per entry; the label sits at the row's end, so nothing else moves).
  const wrapping = tagMode.kind === 'wrap';
  useEffect(() => {
    const element = scroller.current;
    if (!wrapping || !element) return;
    const group = element.querySelectorAll<HTMLElement>('[data-wrap]');
    if (!group.length) return;
    const first = group[0].offsetLeft - element.offsetLeft;
    const last = group[group.length - 1];
    const end = last.offsetLeft - element.offsetLeft + last.offsetWidth;
    // Clear of the edge fades (scrollWrap ::before/::after), which cover a button's edge.
    const fade = parseFloat(getComputedStyle(element.parentElement!, '::after').width) || 0;
    const { scrollLeft, clientWidth } = element;
    if (first - fade >= scrollLeft && end + fade <= scrollLeft + clientWidth) return;
    const width = end - first;
    element.scrollLeft =
      width + 2 * fade <= clientWidth
        ? Math.max(0, end + fade - clientWidth)
        : width <= clientWidth
          ? // Only the fades are in the way: centred, every symbol shows whole.
            Math.max(0, first - (clientWidth - width) / 2)
          : Math.max(0, first - fade);
  }, [wrapping]);

  function focusButton(index: number) {
    const all = scroller.current?.querySelectorAll<HTMLButtonElement>('[data-row-button]');
    const target = all?.[Math.max(0, Math.min(index, (all?.length ?? 1) - 1))];
    if (!target) return;
    target.focus();
    target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  function keyDown(event: React.KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowRight') focusButton(active + 1);
    else if (event.key === 'ArrowLeft') focusButton(active - 1);
    else if (event.key === 'Home') focusButton(0);
    else if (event.key === 'End') focusButton(buttons.length - 1);
    else if (event.key === 'Escape') view.current?.focus();
    else if (/^[1-9]$/.test(event.key) && !event.shiftKey) {
      const entry = buttons[Number(event.key) - 1];
      if (entry) run(entry);
    } else return;
    event.preventDefault();
  }

  // It stands on the buttons for a few seconds, so it never covers the text and nothing moves.
  const note = message && (
    <div
      className={styles.note}
      data-row-note
      title="Click to close"
      // Pressing it never moves focus out of the text.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => setMessage('')}
    >
      {message}
    </div>
  );
  let index = -1;
  return (
    <div
      ref={bar}
      className={styles.row}
      data-markup-row
      data-docked={docked || undefined}
      data-tag-wrap={(docked && wrapping) || undefined}
      data-disabled={disabled || undefined}
      aria-disabled={disabled || undefined}
      {...(disabled ? { inert: '' } : {})}
    >
      <div className={styles.scrollWrap}>
        <div
          ref={scroller}
          className={styles.scroller}
          role="toolbar"
          aria-label="Markup tools"
          aria-orientation="horizontal"
          onKeyDown={keyDown}
        >
          {numbers && onNumbers && <NumberStrip store={numbers} view={view} onOpen={onNumbers} />}
          {items.map((item, position) => {
            if (item === rowSeparator)
              return (
                <span
                  key={`separator-${position}`}
                  className={styles.separator}
                  aria-hidden="true"
                />
              );
            index++;
            const own = index;
            const key = own < numbered ? own + 1 : undefined;
            const wraps = tagMode.kind === 'wrap' && isElementIcon(item);
            const on = switchedOn !== null && tagEntryId(switchedOn) === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={styles.button}
                data-row-button
                data-entry={item.id}
                data-wrap={wraps || undefined}
                tabIndex={own === active ? 0 : -1}
                aria-disabled={waits(item) || undefined}
                aria-label={wraps ? `Tag selection as ${elementLabel(item.label)}` : item.label}
                aria-pressed={on || undefined}
                aria-keyshortcuts={key ? String(key) : undefined}
                title={
                  on
                    ? `${elementLabel(item.label)}: remove the tag, keep the text${key ? `  ·  key ${key} while here` : ''}`
                    : wraps
                      ? `Tag selection as ${elementLabel(item.label)}: <${item.label} … />${key ? `  ·  key ${key} while here` : ''}`
                      : `${item.id === 'inline:exotic' ? `${item.label}: ` : ''}${item.markup}${key ? `  ·  key ${key} while here` : ''}`
                }
                // Pressing never moves focus out of the text, so the selection stays put.
                onMouseDown={(event) => event.preventDefault()}
                onFocus={() => setActive(own)}
                onClick={() => run(item)}
              >
                <EntryGlyph glyph={item.glyph} />
              </button>
            );
          })}
          {numbers && onNumbers && (
            <NumberStrip store={numbers} view={view} onOpen={onNumbers} countOnly />
          )}
        </div>
        {/* Raw and All stay in reach beside it; the docked bar is narrow and gives it all its width. */}
        {!docked && note}
      </div>
      {/* The element symbols' outlined edge marks the mode; the label points back at them. On a
        phone the bar's width goes to the seven symbols instead. */}
      {tagMode.kind === 'wrap' && !docked ? (
        <span
          className={styles.tagLabel}
          data-tag-mode="wrap"
          title="The outlined element symbols tag the selection"
        >
          <span aria-hidden="true">← </span>Tag selection
        </span>
      ) : tagMode.kind === 'refused' && !docked ? (
        <span className={styles.tagLabel} data-tag-mode="refused" title={tagMode.reason}>
          Can't tag
        </span>
      ) : null}
      {rawView !== undefined && onRawView && (
        <button
          type="button"
          className={styles.rawButton}
          data-raw-toggle
          aria-pressed={rawView}
          aria-keyshortcuts="Control+Shift+Period"
          title="Show the raw markup instead of symbols and colours (Ctrl+Shift+.)"
          // Pressing it never moves focus out of the text.
          onMouseDown={(event) => event.preventDefault()}
          onClick={onRawView}
        >
          Raw
        </button>
      )}
      {docked && onSuggest && (
        <button
          type="button"
          className={styles.suggestButton}
          data-suggest-button
          title="List every markup option, with the ones that fit here first"
          // Pressing it never moves focus out of the text: a selection is what it transforms.
          onMouseDown={(event) => event.preventDefault()}
          onClick={onSuggest}
        >
          Suggest
        </button>
      )}
      <AllPopover
        view={view}
        globals={globals}
        liveGlobals={liveGlobals}
        usage={usage}
        switchedOn={switchedOn}
        onResult={say}
        docked={docked}
      />
      {docked && note}
    </div>
  );
});
