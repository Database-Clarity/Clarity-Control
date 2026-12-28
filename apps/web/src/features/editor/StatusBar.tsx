import {
  memo,
  useEffect,
  useCallback,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from 'react';
import { canReplaceGlyph, type GlyphWarning, type ValidationIssue } from '@clarity/core';
import { isCoarsePointer } from '../../ui/focus';
import styles from './StatusBar.module.scss';
import { NumberStatus } from './numbers/NumberTools';
import type { NumberStore } from './numbers/state';
import type { CursorPositionStore } from './cursorPosition';
import { keyOf } from './help/reference';
import { describeGap, type ParityGap } from './parity';

export type StatusPanel =
  | 'help'
  | 'issues'
  | 'glyphs'
  | 'conflicts'
  | 'retired'
  | 'diff'
  | 'parity'
  | 'terms'
  | 'numbers'
  | 'notes';

export const CursorStatusBar = memo(function CursorStatusBar({
  cursor,
  ...props
}: Omit<ComponentProps<typeof StatusBar>, 'line' | 'column'> & { cursor: CursorPositionStore }) {
  const position = useSyncExternalStore(cursor.subscribe, cursor.getSnapshot, cursor.getSnapshot);
  return <StatusBar {...props} line={position.line} column={position.column} />;
});

/** Unresolved conflict blocks in the text: the bar counts them and jumps to the next. */
export interface ConflictStatus {
  count: number;
  onNext(): void;
}

/** What the page tells the bar about the preview column. */
export interface PreviewStatus {
  /** The column is hidden, so nothing is being shown. */
  collapsed: boolean;
  /** Opens the column. */
  onShow(): void;
}

/** What a model said about its draft of this text: the number of doubts, and the first words. */
export interface NotesStatus {
  doubts: number;
  words: string;
}

export interface GlyphGroup {
  warning: GlyphWarning;
  count: number;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** How far the bar has given up its labels to fit (see `.bar[data-fit]`): 0 as wide as room allows. */
const fitSteps = 5;
/** The step with short labels: a cut read-only reason steps no further (it may always ellipsise). */
const shortLabels = 2;

/**
 * Fits the bar's items on its one line: it takes the first step (tight items, short labels,
 * the retired sign alone, Changes as its glyph, then counts with a mark) at which nothing runs past the edge, so labels shorten only
 * as far as the items need. A read-only reason cut short also steps down, as far as the short
 * labels, to give it room. It measures only when the set of items or the bar's size changes,
 * never on a caret move or a keystroke that changes neither, and it measures after the browser
 * has laid the page out (a resize observer's callback, before that frame paints), so a newly
 * mounted editor is never laid out early, inside the render that mounts it, just for the bar.
 */
function useFit(bar: RefObject<HTMLDivElement | null>, content: string) {
  const fit = useRef<() => void>(() => undefined);
  fit.current = () => {
    const element = bar.current;
    if (!element) return;
    const reason = element.querySelector<HTMLElement>('[data-status-reason]');
    const cut = (item: HTMLElement | null | undefined) =>
      !!item && item.scrollWidth > item.clientWidth + 1;
    // A squeezed preview item counts as crowded, and its text cut short steps down as far as the
    // short labels, as a cut read-only reason does.
    const preview = element.querySelector<HTMLElement>('[data-status-preview]');
    const previewText = element.querySelector<HTMLElement>('[data-status-preview-text]');
    const crowded = (step: number) =>
      element.scrollWidth > element.clientWidth + 1 ||
      cut(preview) ||
      (step < shortLabels && (cut(reason) || cut(previewText)));
    const steps = () => {
      let step = 0;
      element.dataset.fit = '0';
      while (step < fitSteps && crowded(step)) element.dataset.fit = String(++step);
    };
    delete element.dataset.previewTextDropped;
    delete element.dataset.reasonFirst;
    steps();
    // A read-only reason still cut short takes the room of the key hints, the position, and the
    // preview's text: nothing is typed meanwhile.
    if (cut(reason)) {
      element.dataset.reasonFirst = '';
      steps();
    }
    // "Preview hidden" still cut short once the labels have stepped down would read as a fragment:
    // it drops whole (Show preview says enough), and the labels fit again without it.
    if (cut(previewText)) {
      element.dataset.previewTextDropped = '';
      steps();
    }
  };
  // Asks the observer to fit again after the next layout; null without an observer.
  const refit = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const element = bar.current;
    if (!element) return;
    if (typeof ResizeObserver === 'undefined') {
      fit.current();
      return;
    }
    let pending = true;
    let width = -1;
    let height = -1;
    const resize = new ResizeObserver(() => {
      // Its own steps never resize the bar; new items, a new width or interface scale do.
      if (!pending && element.clientWidth === width && element.clientHeight === height) return;
      pending = false;
      fit.current();
      width = element.clientWidth;
      height = element.clientHeight;
    });
    resize.observe(element);
    refit.current = () => {
      // Observing the bar afresh reports it after the next layout, even at the same size.
      pending = true;
      resize.disconnect();
      resize.observe(element);
    };
    return () => {
      resize.disconnect();
      refit.current = null;
    };
  }, [bar]);
  const measured = useRef(content);
  useLayoutEffect(() => {
    if (measured.current === content) return;
    measured.current = content;
    if (refit.current) refit.current();
    else fit.current();
  }, [content]);
}

/**
 * The line under the editor text: 24px (32px on a phone, where items are 28px targets; 48px Large),
 * one line, and only the flexible texts (read-only reason, key hints) ever ellipsise. It never
 * changes height, and the panels it opens (issues, character warnings, markup help) draw upward
 * over the text instead of resizing the editor, so the text above never moves.
 */
export type StatusBarProps = {
  readOnlyReason: string | null;
  issues: readonly ValidationIssue[];
  validating?: boolean;
  glyphCount: number;
  /** Retired markup forms in the text (core/validation/retired.ts); each is also a warning. */
  retiredCount?: number;
  /** What the English has that the translation lacks (TR1, parity.ts); 0 for English. */
  parityCount?: number;
  /**
   * Translate mode in a language the account may translate: the tooltip's terms (in-game names),
   * listed by the Terms item (Ctrl+K, then G). Undefined elsewhere: no item.
   */
  terms?: { count: number; loading: boolean; missing?: number };
  /** The AI notes of the text (Ctrl+K, then A). Undefined without any: no item. */
  notes?: NotesStatus;
  numbers?: NumberStore;
  line: number;
  column: number;
  preview?: PreviewStatus;
  conflicts?: ConflictStatus;
  /**
   * Whether the text differs from the saved version (the Changes view). Undefined where there
   * is no saved version to compare with: the item is not drawn at all.
   */
  changes?: boolean;
  panel: StatusPanel | null;
  onPanel(panel: StatusPanel | null): void;
  /** Opens the suggestion menu on request (touch has no Ctrl+Space); shown on touch only. */
  onSuggest?(): void;
  /** Whether symbols show as raw markup; undefined when this editor draws no symbols. */
  rawView?: boolean;
  onRawView?(): void;
};

export function StatusBar(props: StatusBarProps) {
  const { numbers, issues, panel, onPanel } = props;
  const toggleNumbers = useCallback(
    () => onPanel(panel === 'numbers' ? null : 'numbers'),
    [onPanel, panel],
  );
  const numberStatus = numbers ? (
    <NumberStatus
      store={numbers}
      warning={issues.some(
        (issue) => issue.message.includes('formula needs') || issue.code === 'glued-number',
      )}
      className={styles.item}
      open={panel === 'numbers'}
      onOpen={toggleNumbers}
    />
  ) : null;
  return <StatusBarView {...props} numberStatus={numberStatus} />;
}

export function StatusBarView({
  readOnlyReason,
  issues,
  validating = false,
  glyphCount,
  retiredCount = 0,
  parityCount = 0,
  terms,
  notes,
  numberStatus,
  line,
  column,
  preview,
  conflicts,
  changes,
  panel,
  onPanel,
  onSuggest,
  rawView,
  onRawView,
}: Omit<StatusBarProps, 'numbers'> & {
  numberStatus?: ReactNode;
}) {
  const errors = issues.filter((issue) => issue.severity === 'error').length;
  const toggle = (next: StatusPanel) => onPanel(panel === next ? null : next);
  const root = useRef<HTMLDivElement>(null);
  const previewHidden = preview?.collapsed ?? false;
  useFit(
    root,
    [
      changes !== undefined,
      readOnlyReason ?? '',
      issues.length,
      retiredCount,
      glyphCount,
      // The parity label's width changes only with its digit count and "differs"/"differ": typing a
      // number can change the count on every key, and each refit lays the bar out again.
      parityCount <= 1 ? parityCount : `n${String(parityCount).length}`,
      terms === undefined ? '' : `${terms.count}:${terms.missing ?? 0}`,
      conflicts?.count ?? 0,
      rawView !== undefined && Boolean(onRawView),
      Boolean(onSuggest),
      notes?.doubts ?? '',
      previewHidden,
    ].join('|'),
  );
  return (
    <div
      ref={root}
      className={styles.bar}
      data-editor-status
      aria-label="Editor status"
      role="group"
      aria-busy={validating || undefined}
      // Esc on a bar item closes the open panel, as it does from the text and inside the panel.
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || panel === null) return;
        event.stopPropagation();
        onPanel(null);
      }}
    >
      {changes !== undefined && (
        // First in the bar and always the same width: it is disabled, never removed, while
        // nothing is unsaved, so the first key typed moves nothing.
        <button
          type="button"
          className={styles.item}
          data-status-changes
          disabled={!changes && panel !== 'diff'}
          aria-expanded={panel === 'diff'}
          aria-controls="editor-panel-diff"
          aria-keyshortcuts="Control+K D"
          aria-label="Changes since the last save"
          title={
            changes || panel === 'diff'
              ? 'Show what changed since the last save (Ctrl+K, then D)'
              : 'No changes since the last save'
          }
          // With the caret in the text, pressing it leaves the caret there: typing goes on while
          // the view is open, and Esc in the text closes it. From anywhere else the button takes
          // focus as usual and hands it to the panel.
          onMouseDown={(event) => {
            const text = event.currentTarget
              .closest('[data-editor-root]')
              ?.querySelector('.cm-content');
            if (text?.contains(event.currentTarget.ownerDocument.activeElement))
              event.preventDefault();
          }}
          onClick={() => toggle('diff')}
        >
          <span className={styles.roomy}>Changes</span>
          <span className={styles.tiny} aria-hidden="true">
            ±
          </span>
        </button>
      )}
      {readOnlyReason && (
        <span className={styles.reason} title={readOnlyReason} data-status-reason>
          {readOnlyReason}
        </span>
      )}
      <button
        type="button"
        className={styles.item}
        data-status-help
        aria-expanded={panel === 'help'}
        aria-controls="editor-panel-help"
        aria-keyshortcuts="F1"
        aria-label="Markup help"
        data-mark="?"
        title="Markup help: what you write and what it draws, and the keys (F1)"
        // With the caret in the text, the caret stays there (F1 there opens on its markup).
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => toggle('help')}
      >
        <span className={styles.long}>Markup help</span>
        <span className={styles.short}>Help</span>
      </button>
      {numberStatus}
      {terms && (
        // Always drawn while translating (disabled while there is nothing to list), so a
        // tooltip with terms after one without moves nothing in the bar.
        <button
          type="button"
          className={styles.item}
          data-status-terms
          disabled={terms.loading && terms.count === 0 && panel !== 'terms'}
          data-severity={terms.missing ? 'warning' : undefined}
          aria-expanded={panel === 'terms'}
          aria-controls="editor-panel-terms"
          aria-keyshortcuts="Control+K G"
          aria-label={
            terms.loading
              ? 'Terms: loading'
              : terms.missing
                ? `${terms.missing} ${terms.missing === 1 ? 'term missing' : 'terms missing'} from this translation`
                : `${terms.count} ${terms.count === 1 ? 'term' : 'terms'} in this English`
          }
          data-mark="≡"
          title={
            terms.loading
              ? 'Loading terms for this language'
              : terms.count
                ? 'Agreed terms and in-game names to insert (Ctrl+K, then G)'
                : 'No terms in this English yet; open Terms to add one'
          }
          onMouseDown={(event) => {
            // With the caret in the text the caret stays there; the list takes the keys.
            const text = event.currentTarget
              .closest('[data-editor-root]')
              ?.querySelector('.cm-content');
            if (text?.contains(event.currentTarget.ownerDocument.activeElement))
              event.preventDefault();
          }}
          onClick={() => toggle('terms')}
        >
          {terms.missing ? (
            <span data-entry-text>
              ⚠ {terms.missing}
              <span className={styles.word}>
                {' '}
                {terms.missing === 1 ? 'term missing' : 'terms missing'}
              </span>
            </span>
          ) : terms.count > 0 ? (
            <span data-entry-text>
              {terms.count}
              <span className={styles.word}> {terms.count === 1 ? 'term' : 'terms'}</span>
            </span>
          ) : (
            'Terms'
          )}
        </button>
      )}
      {issues.length > 0 && (
        <button
          type="button"
          className={styles.item}
          data-severity={errors > 0 ? 'error' : 'warning'}
          data-status-issues
          aria-expanded={panel === 'issues'}
          aria-controls="editor-panel-issues"
          title="Markup issues in this text"
          aria-label={validating ? 'Checking markup' : plural(issues.length, 'markup issue')}
          data-mark="⊗"
          onClick={() => toggle('issues')}
        >
          <span>
            {issues.length}
            <span className={styles.word}> {issues.length === 1 ? 'issue' : 'issues'}</span>
          </span>
        </button>
      )}
      {rawView !== undefined && onRawView && (
        <button
          type="button"
          className={styles.item}
          title="Show the raw markup instead of symbols and colours (Ctrl+Shift+.)"
          aria-pressed={rawView}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onRawView}
        >
          Raw
        </button>
      )}
      {/* A live region so a warning that appears while typing is announced without moving focus. */}
      <span role="status" aria-live="polite" className={styles.live}>
        {retiredCount > 0 && (
          <button
            type="button"
            className={styles.item}
            data-severity="warning"
            data-status-retired
            aria-expanded={panel === 'retired'}
            aria-controls="editor-panel-retired"
            title="Retired markup: still renders, no longer supported. Click to see the fixes."
            aria-label={`${retiredCount} retired markup`}
            onClick={() => toggle('retired')}
          >
            <span>
              <span aria-hidden="true">⚠</span> {retiredCount}{' '}
              <span className={styles.long}>retired markup</span>
              <span className={`${styles.short} ${styles.roomy}`}>retired</span>
            </span>
          </button>
        )}
        {parityCount > 0 && (
          <button
            type="button"
            className={styles.item}
            data-severity="warning"
            data-status-parity
            aria-expanded={panel === 'parity'}
            aria-controls="editor-panel-parity"
            title="Symbols, variables, numbers, or lines the English has and this translation lacks; saving is allowed"
            aria-label={`${parityCount} ${parityCount === 1 ? 'difference' : 'differences'} from English`}
            onClick={() => toggle('parity')}
          >
            <span>
              <span aria-hidden="true">⚠</span> {parityCount}{' '}
              <span className={styles.long}>
                {parityCount === 1 ? 'differs' : 'differ'} from English
              </span>
              <span className={`${styles.short} ${styles.roomy}`}>vs English</span>
            </span>
          </button>
        )}
        {glyphCount > 0 && (
          <button
            type="button"
            className={styles.item}
            data-severity="warning"
            aria-expanded={panel === 'glyphs'}
            aria-controls="editor-panel-glyphs"
            title="Characters that may not display in the game; saving is allowed"
            aria-label={plural(glyphCount, 'character warning')}
            data-mark="▯"
            onClick={() => toggle('glyphs')}
          >
            <span>
              {glyphCount}
              <span className={styles.word}> </span>
              <span className={styles.long}>character warning{glyphCount === 1 ? '' : 's'}</span>
              <span className={styles.short}>glyph{glyphCount === 1 ? '' : 's'}</span>
            </span>
          </button>
        )}
      </span>
      {conflicts && conflicts.count > 0 && (
        <button
          type="button"
          className={styles.item}
          data-severity="warning"
          data-status-conflicts
          title="Unresolved conflicts. F8 jumps to the next, Shift+F8 to the previous."
          aria-label={`${plural(conflicts.count, 'unresolved conflict')}. Jump to the next`}
          data-mark="⇄"
          onClick={conflicts.onNext}
        >
          <span>
            {conflicts.count}
            <span className={styles.word}> conflict{conflicts.count === 1 ? '' : 's'}</span>
          </span>
        </button>
      )}
      {onSuggest && (
        <button
          type="button"
          className={`${styles.item} ${styles.suggest}`}
          title="List every markup option, with the ones that fit here first"
          // Pressing it must not take focus from the text: a selection is what it transforms.
          onMouseDown={(event) => event.preventDefault()}
          onClick={onSuggest}
        >
          Suggest
        </button>
      )}
      {/* The last item, so that nothing before it moves when a draft arrives. */}
      {notes && (
        <button
          type="button"
          className={styles.item}
          data-severity={notes.doubts ? 'warning' : undefined}
          data-status-notes
          aria-expanded={panel === 'notes'}
          aria-controls="editor-panel-notes"
          aria-keyshortcuts="Control+K A"
          aria-label={notes.doubts ? `AI notes, ${plural(notes.doubts, 'doubt')}` : 'AI notes'}
          data-mark={notes.doubts ? '⚠ AI' : 'AI'}
          title="What the model says about its draft (Ctrl+K, then A)"
          onClick={() => toggle('notes')}
        >
          <span>
            {notes.doubts > 0 && <span className={styles.word}>⚠ </span>}
            <span className={styles.word}>AI notes</span>
            {notes.doubts > 0 && (
              <span className={styles.long}>, {plural(notes.doubts, 'doubt')}</span>
            )}
          </span>
        </button>
      )}
      {notes?.words ? (
        <span className={styles.glimpse} aria-hidden="true">
          <span>{notes.words}</span>
        </span>
      ) : (
        // Whole hints only: one that does not fit wraps out of the one-line box instead of cutting.
        <span className={styles.hints} aria-hidden="true">
          {rawView !== undefined && (
            <span data-raw-hint>{rawView ? 'Symbols' : `${keyOf('key-raw')} markup`}</span>
          )}
          <span>{keyOf('key-suggest')} all markup</span>
          <span>{keyOf('key-find')} find</span>
          <span>{keyOf('key-definition')} go to definition</span>
          <span>{keyOf('key-leave')} leaves the editor</span>
          {conflicts && conflicts.count > 0 && <span>{keyOf('key-conflict')} next conflict</span>}
        </span>
      )}
      {preview && previewHidden && (
        <span className={styles.preview} data-status-preview>
          <span className={styles.previewText} data-status-preview-text>
            Preview hidden
          </span>
          <button type="button" className={styles.item} onClick={preview.onShow}>
            Show preview
            <kbd>Alt+P</kbd>
          </button>
        </span>
      )}
      <span className={styles.position} aria-label={`Line ${line}, column ${column}`}>
        Ln {line}, Col {column}
      </span>
    </div>
  );
}

/** An overlay that opens upward over the text, directly above the status bar. */
export function Overlay({
  id,
  label,
  heading,
  onClose,
  children,
  keyboardAnchor = false,
  low = false,
  textFocus,
}: {
  id: string;
  label: string;
  /**
   * A caption for a panel whose content scrolls: it and Close stay in a fixed row on top and
   * only the content below scrolls. Without it the whole panel scrolls as one (short panels).
   */
  heading?: ReactNode;
  onClose(): void;
  children: ReactNode;
  keyboardAnchor?: boolean;
  /** A captioned panel that stays open during work on the text: on a desktop it leaves more of it. */
  low?: boolean;
  /**
   * Set where the panel is read rather than typed past: it takes focus however it was opened, and
   * closing it calls this to put the focus in the text. A touch screen keeps its keyboard down: there
   * focus goes back to where it was.
   */
  textFocus?(): void;
}) {
  const root = useRef<HTMLElement>(null);
  // Where focus was when the panel opened (the text, or the bar item that opened it): closing
  // puts it back there, never somewhere new (a phone must not get its keyboard from a Close).
  const opener = useRef<HTMLElement | null>(null);
  const takesFocus = textFocus !== undefined;
  const close = useRef(() => undefined as void);
  close.current = () => {
    onClose();
    if (textFocus && !isCoarsePointer()) textFocus();
    else if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  };
  useEffect(() => {
    // Esc closes it from inside; the editor's own Esc handling covers the caret being in the text.
    const element = root.current;
    if (!element) return;
    // Opened from a status bar button: focus would stay on that button, outside the panel, so Esc
    // would do nothing and Tab would skip the panel. Move it into the panel (a click or Enter on
    // the item, never the caret in the text, which keeps focus).
    const active = element.ownerDocument.activeElement;
    // (React runs this twice in development: the second time the panel itself has the focus.)
    if (!element.contains(active))
      opener.current =
        active instanceof HTMLElement && active !== element.ownerDocument.body ? active : null;
    if (takesFocus || active?.closest('[data-editor-status]'))
      element.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close.current();
    };
    element.addEventListener('keydown', onKey);
    return () => element.removeEventListener('keydown', onKey);
  }, [takesFocus]);
  const headed = heading !== undefined;
  useEffect(() => {
    // A phone's keyboard shrinks the visual viewport, not the page: a captioned panel sizes
    // itself to what is really visible (see .overlay[data-headed]). Only while it is open.
    const element = root.current;
    const viewport = element?.ownerDocument.defaultView?.visualViewport;
    if (!headed || !element || !viewport) return;
    const fit = () => element.style.setProperty('--visible-h', `${Math.round(viewport.height)}px`);
    fit();
    viewport.addEventListener('resize', fit);
    return () => viewport.removeEventListener('resize', fit);
  }, [headed]);
  const closeButton = (
    <button
      type="button"
      className={styles.close}
      aria-label={`Close ${label}`}
      onClick={() => close.current()}
    >
      ×
    </button>
  );
  const panel = (
    <section
      ref={root}
      id={id}
      aria-label={label}
      tabIndex={-1}
      className={styles.overlay}
      data-editor-overlay
      data-entry-text
      data-headed={headed || undefined}
      data-low={low || undefined}
      data-keyboard-anchor={keyboardAnchor || undefined}
    >
      {headed ? (
        <>
          <div className={styles.overlayHead}>
            <span className={styles.overlayTitle}>{heading}</span>
            {closeButton}
          </div>
          <div className={styles.overlayBody} data-overlay-scroll>
            {children}
          </div>
        </>
      ) : (
        <>
          <div className={styles.overlayBody}>{children}</div>
          {closeButton}
        </>
      )}
    </section>
  );
  return low ? <div className={styles.seat}>{panel}</div> : panel;
}

export function GlyphPanel({
  groups,
  value,
  readOnly,
  onReplace,
  onClose,
}: {
  groups: readonly GlyphGroup[];
  value: string;
  readOnly: boolean;
  onReplace(character: string, replacement: string): void;
  onClose(): void;
}) {
  return (
    <Overlay id="editor-panel-glyphs" label="Character display warnings" onClose={onClose}>
      <p className={styles.lead}>
        These characters may not display in the game. Saving is allowed.
      </p>
      <ul aria-label="Character display warnings">
        {groups.slice(0, 6).map(({ warning, count }) => (
          <li key={warning.character}>
            {warning.message} {count > 1 && `(${count} occurrences)`}{' '}
            {!readOnly && canReplaceGlyph(value, warning) && (
              <button
                type="button"
                onClick={() => onReplace(warning.character, warning.replacement!)}
              >
                Replace first {warning.codePoint} with {warning.replacement}
              </button>
            )}
          </li>
        ))}
      </ul>
      {groups.length > 6 && (
        <p>{groups.length - 6} more character types highlighted in the editor.</p>
      )}
    </Overlay>
  );
}

const fixLabel = (fix: string) =>
  fix === ''
    ? 'Remove the spaces'
    : fix.startsWith('\n')
      ? 'Move it to its own line'
      : `Write ${fix}`;

/** The markup issues in the text; it closes itself once there are none. */
export function IssuesPanel({
  issues,
  onFix,
  onClose,
}: {
  issues: readonly ValidationIssue[];
  /** Applies an issue's `fix`; undefined while the text is read-only or being checked. */
  onFix?(issue: ValidationIssue): void;
  onClose(): void;
}) {
  return (
    <Overlay id="editor-panel-issues" label="Markup issues" onClose={onClose}>
      <ul aria-label="Markup issues">
        {issues.slice(0, 50).map((issue, index) => (
          <li key={index} data-severity={issue.severity}>
            {issue.severity}: {issue.message}{' '}
            {issue.fix !== undefined && (
              <button type="button" disabled={!onFix} onClick={() => onFix?.(issue)}>
                {fixLabel(issue.fix)}
              </button>
            )}
          </li>
        ))}
        {issues.length > 50 && <li>{issues.length - 50} more issues highlighted in the editor.</li>}
      </ul>
    </Overlay>
  );
}

/** The parity warnings (TR1): one line per thing the translation has fewer of than the English. */
export function ParityPanel({ gaps, onClose }: { gaps: readonly ParityGap[]; onClose(): void }) {
  return (
    <Overlay id="editor-panel-parity" label="Differences from English" onClose={onClose}>
      <p className={styles.lead}>The English has these and this translation does not yet.</p>
      <ul aria-label="Differences from English">
        {gaps.map((gap) => (
          <li key={`${gap.kind}:${gap.key}`} data-severity="warning" data-parity={gap.kind}>
            {describeGap(gap)}
          </li>
        ))}
      </ul>
    </Overlay>
  );
}

/**
 * Phone / touch version of the conflict actions: the in-text widget is one chip, and this panel
 * (touch-size targets) opens upward over the text with the same choices.
 */
export function ConflictPanel({
  index,
  count,
  readOnly,
  onResolve,
  onCompare,
  onStep,
  onClose,
}: {
  index: number;
  count: number;
  readOnly: boolean;
  onResolve(choice: 'mine' | 'theirs' | 'both'): void;
  onCompare(): void;
  onStep(direction: 1 | -1): void;
  onClose(): void;
}) {
  return (
    <Overlay id="editor-panel-conflicts" label="Resolve conflict" onClose={onClose}>
      <p className={styles.lead}>
        Conflict {index + 1} of {count}: your lines and theirs differ.
      </p>
      <div className={styles.conflictActions}>
        {!readOnly && (
          <>
            <button type="button" onClick={() => onResolve('mine')}>
              Accept mine
            </button>
            <button type="button" onClick={() => onResolve('theirs')}>
              Accept theirs
            </button>
            <button type="button" onClick={() => onResolve('both')}>
              Accept both
            </button>
          </>
        )}
        <button type="button" onClick={onCompare}>
          Compare
        </button>
        {count > 1 && (
          <>
            <button type="button" onClick={() => onStep(-1)}>
              Previous
            </button>
            <button type="button" onClick={() => onStep(1)}>
              Next
            </button>
          </>
        )}
      </div>
    </Overlay>
  );
}
