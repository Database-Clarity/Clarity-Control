import { SkeletonBoundary } from '../../ui/Skeleton';
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import type { Lang, Tooltip } from '@clarity/core';
import type { Item } from '../../services/generator';
import { scaledPx } from '../../ui/scale';
import type { HistoryCommit } from '../../services/history';
import { errorMessage } from '../../services/http';
import { CommitAuthor, CommitLabel } from './CommitAuthor';
import { RawSwitch } from './DiffView';
import { Segmented } from '../../ui/RightPane';
import { useDraftStore } from '../../stores/drafts';
import { projectHistory, type HistoryScope } from './scope';
import { TooltipDiff } from './TooltipDiff';
import { UploadRollback, uploadChanged } from './UploadRollback';
import type { RevisionCache, RevisionDiffSource } from './revisions';
import { innerPopupOwnsEscape } from '../../ui/Popover';
import popover from '../../ui/Popover.module.scss';
import styles from './History.module.scss';
import {
  applyPlacement,
  isPhone,
  placeAnchored,
  POINTER_CLEARANCE,
  viewportWidth,
  visibleArea,
} from '../../ui/anchorPlacement';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';
import { languageLabel } from '../../languageLabels';

const HOVER_DELAY = 120;
const LEAVE_DELAY = 160;
const LONG_PRESS = 500;
const OPENED = 'clarity-history-entry-open';
/** Sent to a trigger that Shift+Tab focuses: enter its revision's last control once it loads. */
const ENTER_LAST = 'clarity-history-enter-last';
const TAB_TARGETS =
  'a[href], button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

interface AnchorGeometry {
  rect: DOMRect;
  width: number;
}

const measureAnchor = (anchor: HTMLElement | null): AnchorGeometry | undefined =>
  anchor ? { rect: anchor.getBoundingClientRect(), width: scaledPx(640) } : undefined;

export interface HistoryEntryProps {
  scope?: HistoryScope;
  entry: HistoryCommit;
  index: number;
  commits: HistoryCommit[];
  page: number;
  hasMore: boolean;
  cache: RevisionCache;
  /** What the editor holds now: the draft, or the saved tooltip. */
  current?: Tooltip;
  item?: Item;
  /** Translators restore only their languages; shown as a note. */
  translator: boolean;
  /** The save marked this tooltip's English change "No translation impact" (TR3 audit line). */
  noTranslationImpact?: boolean;
  carriedLanguages?: readonly Lang[];
  stillCorrectLanguages?: readonly Lang[];
  /** Restore is offered only when the page may edit and drafts have loaded. */
  canRestore: boolean;
  /** Published artifacts compare the selected state to its next published state. */
  legacy?: boolean;
  /** Replaces the local draft with this revision; throws a readable error when not allowed. */
  onRestore(version: Tooltip, commit: string): void;
  /** The language this user may roll back whole uploads in (managers, maintainers), if any. */
  rollbackLang?: Lang;
  /** Receives the outcome of an upload rollback (the history list remounts after it). */
  onRolledBack?(message: string): void;
}

/**
 * One history entry. Hovering, focusing, long-pressing or clicking it opens a popover with that
 * revision's diff against its predecessor; a click (or long press) pins it until Esc or a press
 * outside. The popover is fixed-positioned, so it never moves the list.
 */
export const HistoryEntry = memo(function HistoryEntry(props: HistoryEntryProps) {
  const { entry, translator } = props;
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [enterLast, setEnterLast] = useState(false);
  const container = useRef<HTMLLIElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const geometry = useRef<AnchorGeometry | undefined>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  const timers = useRef<{
    intent?: number;
    enter?: number;
    leave?: number;
    press?: number;
    pointerFocus?: number;
  }>({});
  const pointerFocusing = useRef(false);
  const longPressed = useRef(false);
  const dismissed = useRef(false);
  const id = useId();
  const open = pinned || hover || focus;
  const captureAnchor = () => {
    geometry.current = measureAnchor(container.current);
  };
  const clearTimers = () => {
    window.clearTimeout(timers.current.intent);
    window.clearTimeout(timers.current.enter);
    window.clearTimeout(timers.current.leave);
    window.clearTimeout(timers.current.press);
    window.clearTimeout(timers.current.pointerFocus);
  };
  useEffect(() => clearTimers, []);
  useEffect(() => {
    const button = trigger.current;
    if (!button) return;
    const request = () => setEnterLast(true);
    button.addEventListener(ENTER_LAST, request);
    return () => button.removeEventListener(ENTER_LAST, request);
  }, []);
  // A request that never landed (focus moved on before the revision loaded) must not fire on a
  // later, unrelated open.
  useEffect(() => {
    if (!open) setEnterLast(false);
  }, [open]);
  const close = useCallback((restoreFocus: boolean) => {
    window.clearTimeout(timers.current.intent);
    window.clearTimeout(timers.current.enter);
    if (restoreFocus) dismissed.current = true;
    setHover(false);
    setFocus(false);
    setPinned(false);
    if (restoreFocus) trigger.current?.focus();
  }, []);
  useEffect(() => {
    const others = (event: Event) => {
      if ((event as CustomEvent<string>).detail === id) return;
      // Cancel pending intent even on closed rows, but do not schedule three
      // redundant React state updates on every row whenever a revision opens.
      if (open) close(false);
      else {
        window.clearTimeout(timers.current.intent);
        window.clearTimeout(timers.current.enter);
      }
    };
    document.addEventListener(OPENED, others);
    return () => document.removeEventListener(OPENED, others);
  }, [open, id, close]);
  useEffect(() => {
    if (open) document.dispatchEvent(new CustomEvent(OPENED, { detail: id }));
  }, [open, id]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const child =
        event.target instanceof Element ? event.target.closest('[role="dialog"][id]') : null;
      if (
        !(
          child &&
          [...(surface.current?.querySelectorAll('[aria-controls]') ?? [])].some(
            (trigger) => trigger.getAttribute('aria-controls') === child.id,
          )
        ) &&
        !container.current?.contains(event.target as Node) &&
        !surface.current?.contains(event.target as Node)
      )
        close(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || innerPopupOwnsEscape(event.target, surface.current)) return;
      // The markup marker's portaled dialog handles the first Escape.
      if (surface.current?.querySelector('[aria-haspopup="dialog"][aria-controls]')) return;
      event.stopPropagation();
      close(
        Boolean(
          container.current?.contains(document.activeElement) ||
          surface.current?.contains(document.activeElement),
        ),
      );
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open, close]);

  return (
    <li
      ref={container}
      className={styles.entry}
      data-open={open || undefined}
      onMouseEnter={() => {
        window.clearTimeout(timers.current.leave);
        window.clearTimeout(timers.current.intent);
        window.clearTimeout(timers.current.enter);
        timers.current.intent = window.setTimeout(() => {
          void props.cache
            .load(props.commits, props.index, props.page, props.hasMore)
            .catch(() => undefined);
        }, 60);
        timers.current.enter = window.setTimeout(() => {
          captureAnchor();
          setHover(true);
        }, HOVER_DELAY);
      }}
      onMouseLeave={() => {
        window.clearTimeout(timers.current.intent);
        window.clearTimeout(timers.current.enter);
        window.clearTimeout(timers.current.leave);
        timers.current.leave = window.setTimeout(() => setHover(false), LEAVE_DELAY);
        dismissed.current = false;
      }}
      onFocus={() => {
        if (!dismissed.current && !pointerFocusing.current) {
          captureAnchor();
          setFocus(true);
        }
      }}
      onBlur={(event) => {
        if (
          event.currentTarget.contains(event.relatedTarget) ||
          surface.current?.contains(event.relatedTarget as Node)
        )
          return;
        dismissed.current = false;
        setFocus(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={styles.entryButton}
        data-history-trigger
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title="Show what this revision changed"
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          if (event.shiftKey) {
            const rows = [
              ...(container.current?.parentElement?.querySelectorAll<HTMLButtonElement>(
                '[data-history-trigger]',
              ) ?? []),
            ];
            const previous = rows[rows.indexOf(event.currentTarget) - 1];
            if (!previous) return;
            event.preventDefault();
            // Focus opens the previous revision; it enters its own last control once the
            // revision has loaded (its controls do not exist before that).
            previous.dispatchEvent(new Event(ENTER_LAST));
            previous.focus();
            return;
          }
          if (!open || !surface.current) return;
          event.preventDefault();
          setPinned(true);
          (surface.current.querySelector<HTMLElement>(TAB_TARGETS) ?? surface.current).focus();
        }}
        onPointerDown={(event) => {
          // Pointer focus precedes click in the same input task. Opening at both
          // stages renders and lays out the popover twice; keyboard focus still opens it.
          pointerFocusing.current = true;
          window.clearTimeout(timers.current.pointerFocus);
          timers.current.pointerFocus = window.setTimeout(() => {
            pointerFocusing.current = false;
          }, 0);
          longPressed.current = false;
          if (event.pointerType !== 'touch') return;
          window.clearTimeout(timers.current.press);
          timers.current.press = window.setTimeout(() => {
            longPressed.current = true;
            captureAnchor();
            setPinned(true);
          }, LONG_PRESS);
        }}
        onPointerUp={() => window.clearTimeout(timers.current.press)}
        onPointerCancel={() => window.clearTimeout(timers.current.press)}
        onContextMenu={(event) => {
          if (longPressed.current) event.preventDefault();
        }}
        onClick={() => {
          if (longPressed.current) {
            longPressed.current = false;
            return;
          }
          if (pinned) close(false);
          else {
            captureAnchor();
            setPinned(true);
          }
        }}
      >
        <CommitAuthor entry={entry} link={false} />
        <span className={styles.message}>
          {entry.message.split(/\r?\n/, 1)[0]} <code>{entry.commit.slice(0, 8)}</code>
        </span>
        {!!props.carriedLanguages?.length && (
          <span className={styles.noImpact}>
            Numbers carried to {props.carriedLanguages.join(', ')}
          </span>
        )}
        {!!props.stillCorrectLanguages?.length && (
          <span className={styles.noImpact}>
            Marked {props.stillCorrectLanguages.map(languageLabel).join(', ')} as still correct
          </span>
        )}
        {props.noTranslationImpact && (
          <span
            className={styles.noImpact}
            title="Marked at save as having no translation impact: translations stayed current."
          >
            English change marked: no translation impact
          </span>
        )}
      </button>
      {open &&
        createPortal(
          <RevisionPopover
            surface={surface}
            {...props}
            id={id}
            anchor={container}
            initialGeometry={geometry}
            translator={translator}
            pinned={pinned}
            onClose={close}
            onPin={() => setPinned(true)}
            enterLast={enterLast}
            onEnteredLast={() => setEnterLast(false)}
            onTabEdge={(backward) => {
              if (backward) {
                trigger.current?.focus();
                return;
              }
              const items = [...document.querySelectorAll<HTMLElement>(TAB_TARGETS)];
              const index = items.indexOf(trigger.current!);
              const next = items
                .slice(index + 1)
                .find(
                  (item) =>
                    item.tabIndex >= 0 &&
                    !surface.current?.contains(item) &&
                    item.getClientRects().length > 0,
                );
              if (next) {
                close(false);
                next.focus();
              } else close(true);
            }}
          />,
          document.body,
        )}
    </li>
  );
});

function RevisionPopover({
  surface,
  id,
  anchor,
  initialGeometry,
  pinned,
  onClose,
  onPin,
  onTabEdge,
  enterLast,
  onEnteredLast,
  entry,
  index,
  commits,
  page,
  hasMore,
  cache,
  current,
  item,
  translator,
  canRestore,
  onRestore,
  legacy,
  scope,
  rollbackLang,
  onRolledBack,
}: HistoryEntryProps & {
  surface: RefObject<HTMLDivElement>;
  id: string;
  anchor: RefObject<HTMLElement | null>;
  initialGeometry: RefObject<AnchorGeometry | undefined>;
  pinned: boolean;
  onClose(restoreFocus: boolean): void;
  onPin(): void;
  onTabEdge(backward: boolean): void;
  enterLast: boolean;
  onEnteredLast(): void;
}) {
  const [source, setSource] = useState<RevisionDiffSource>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [mode, setMode] = useState<'previous' | 'current'>('previous');
  const drafted = useDraftStore((state) => !!current && !!state.drafts[current.hash]);
  const [confirm, setConfirm] = useState(false);
  const [restoreError, setRestoreError] = useState<string>();
  const restoreButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const revisionContent = useRef<HTMLDivElement>(null);
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (!confirm) {
      if (wasConfirming.current) restoreButton.current?.focus();
      wasConfirming.current = false;
      return;
    }
    wasConfirming.current = true;
    let timer: number | undefined;
    // Let placement settle before focusing/scrolling the new confirmation row.
    const frame = window.requestAnimationFrame(() => {
      timer = window.setTimeout(() => confirmButton.current?.focus(), 0);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [confirm]);
  useLayoutEffect(() => {
    const element = surface.current;
    const content = revisionContent.current;
    if (!element || !content) return;
    let geometry = initialGeometry.current ?? measureAnchor(anchor.current);
    let measuredHeight = 0;
    const place = () => {
      if (!geometry) return;
      const { rect } = geometry;
      if (isPhone()) {
        // A phone: by the entry, the page width less the edge inset, below it or above it
        // (whichever fits), clear of the keyboard; the shared popover placement.
        applyPlacement(
          element,
          placeAnchored({
            trigger: rect,
            area: visibleArea(window),
            width: Infinity,
            height: measuredHeight,
          }),
        );
        return;
      }
      const edge = 8;
      // The width left of the reserved scrollbar gutter (the shared popover rule): innerWidth
      // counts the gutter, and a box over it is clipped there.
      const viewW = viewportWidth();
      const width = Math.min(geometry.width, viewW - edge * 2);
      // Beside the entry or below it, clear of the pointer that hovers it (anchorPlacement.ts).
      const gap = POINTER_CLEARANCE;
      const beside = rect.right + gap + width <= viewW - edge;
      const height = Math.min(measuredHeight, window.innerHeight - edge * 2);
      const below = rect.bottom + gap;
      const belowRoom = window.innerHeight - edge - below;
      const aboveRoom = rect.top - 4 - edge;
      // Beside, slide up rather than squash near the bottom of the window. Otherwise below, or
      // above when only that fits; when neither fits, the larger side, its height capped there
      // (the content scrolls), so the box never covers the entry.
      const side =
        beside || height <= belowRoom || (height > aboveRoom && belowRoom >= aboveRoom)
          ? 'below'
          : 'above';
      const room = beside
        ? window.innerHeight - edge * 2
        : Math.max(0, side === 'below' ? belowRoom : aboveRoom);
      const top = beside
        ? Math.min(Math.max(edge, rect.top), window.innerHeight - height - edge)
        : side === 'below'
          ? below
          : rect.top - 4 - Math.min(height, room);
      // Placement owns only these geometry properties. Updating them directly
      // avoids rendering the entire diff again after each size notification.
      Object.assign(element.style, {
        left: `${beside ? rect.right + gap : Math.max(edge, viewW - width - edge)}px`,
        top: `${top}px`,
        // A phone placement held it by its bottom edge (a rotation can switch placements).
        bottom: 'auto',
        width: `${width}px`,
        maxHeight: `${room}px`,
      });
    };
    const refresh = (event?: Event) => {
      if (event?.target instanceof Node && element.contains(event.target)) return;
      geometry = measureAnchor(anchor.current);
      place();
    };
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver((entries) => {
            const entry = entries.find((entry) => entry.target === content);
            // Measure the unclamped content plus the surface's 1px borders.
            if (entry)
              measuredHeight =
                Math.round(entry.borderBoxSize?.[0]?.blockSize ?? content.offsetHeight) + 2;
            // ResizeObserver runs after layout; read all geometry before writing.
            geometry = measureAnchor(anchor.current);
            place();
          });
    // Only old browsers without ResizeObserver need the synchronous fallback.
    if (!observer) measuredHeight = content.offsetHeight + 2;
    place();
    observer?.observe(content, { box: 'border-box' });
    // Lazy classifications can remove or resize earlier rows without scrolling.
    if (anchor.current?.parentElement) observer?.observe(anchor.current.parentElement);
    // The visual viewport too: the iOS keyboard and its pan change the room without a resize.
    const viewport = window.visualViewport;
    window.addEventListener('resize', refresh);
    window.addEventListener('scroll', refresh, true);
    viewport?.addEventListener('resize', refresh);
    viewport?.addEventListener('scroll', refresh);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', refresh);
      window.removeEventListener('scroll', refresh, true);
      viewport?.removeEventListener('resize', refresh);
      viewport?.removeEventListener('scroll', refresh);
    };
  }, [anchor, initialGeometry, surface]);
  useEffect(() => {
    let live = true;
    setError(undefined);
    cache.load(commits, index, page, hasMore).then(
      (result) => live && setSource(result),
      (reason: unknown) => live && setError(errorMessage(reason)),
    );
    return () => {
      live = false;
    };
    // The entry's own commit identifies the request; the list only grows.
  }, [cache, entry.commit, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!enterLast || (!source && !error)) return;
    // Let the loaded controls render and placement settle before moving focus into them.
    const frame = window.requestAnimationFrame(() => {
      onEnteredLast();
      // Only while focus is still on this revision's trigger: never pull it back from elsewhere.
      if (!anchor.current?.contains(document.activeElement)) return;
      const controls = surface.current?.querySelectorAll<HTMLElement>(TAB_TARGETS);
      controls?.item(controls.length - 1)?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [enterLast, source, error]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown =
    scope && source
      ? {
          ...source,
          revision: projectHistory(source.revision, scope),
          previous: projectHistory(source.previous, scope),
        }
      : source;
  const shownCurrent = scope && current ? projectHistory(current, scope)! : current;

  function restore() {
    if (!source?.revision) return;
    try {
      onRestore(source.revision, entry.commit);
      onClose(true);
    } catch (reason) {
      setRestoreError(errorMessage(reason));
    }
  }

  return (
    <div
      ref={surface}
      id={id}
      role="dialog"
      tabIndex={-1}
      onFocusCapture={onPin}
      onPointerDownCapture={onPin}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const items = [...(surface.current?.querySelectorAll<HTMLElement>(TAB_TARGETS) ?? [])];
        const edge = event.shiftKey ? items[0] : items.at(-1);
        if (
          !items.length ||
          document.activeElement === edge ||
          document.activeElement === surface.current
        ) {
          event.preventDefault();
          onTabEdge(event.shiftKey);
        }
      }}
      aria-label={`Revision ${entry.commit.slice(0, 8)}`}
      data-pinned={pinned || undefined}
      className={`${popover.surface} ${styles.revision}`}
    >
      <div className={`${popover.body} ${styles.revisionScroll}`}>
        <div ref={revisionContent} className={styles.revisionBody}>
          <div className={styles.revisionHead}>
            <Segmented<'previous' | 'current'>
              label="Compare"
              value={mode}
              options={[
                { value: 'previous', label: 'This change' },
                {
                  value: 'current',
                  label: 'Up to your draft',
                  disabled: !current || !source,
                  title: drafted
                    ? 'Compare this revision with your draft'
                    : 'Compare this revision with the saved text',
                },
              ]}
              onChange={setMode}
            />
            <RawSwitch />
          </div>
          {error && (
            <InlineAlert onRetry={() => setAttempt((value) => value + 1)}>
              {plainError(error)}
            </InlineAlert>
          )}

          <SkeletonBoundary
            pending={!source}
            error={!!error}
            identity={entry.commit}
            label="Loading revision..."
          >
            {shown &&
              (mode === 'previous' ? (
                <>
                  {!shown.hasPredecessor && (
                    <p className={styles.revisionNote}>
                      {legacy ? 'Earliest recorded publish.' : 'First revision: everything is new.'}
                    </p>
                  )}
                  {shown.hasPredecessor && !shown.previous && shown.revision && (
                    <p className={styles.revisionNote}>Restored in this revision.</p>
                  )}
                  <TooltipDiff
                    before={shown.previous}
                    current={
                      shown.revision ?? {
                        hash: shown.previous?.hash ?? 0,
                        text: {},
                        associated: [],
                      }
                    }
                    item={legacy ? undefined : item}
                    eagerLanguages={legacy}
                    toggle={false}
                    beforeLabel={
                      shown.previousCommit ? <CommitLabel entry={shown.previousCommit} /> : 'Before'
                    }
                    afterLabel={<CommitLabel entry={entry} />}
                  />
                </>
              ) : (
                shownCurrent && (
                  <TooltipDiff
                    before={shown.revision}
                    current={
                      legacy
                        ? { hash: shownCurrent.hash, text: shownCurrent.text, associated: [] }
                        : shownCurrent
                    }
                    item={item}
                    eagerLanguages={legacy}
                    toggle={false}
                    beforeLabel={<CommitLabel entry={entry} />}
                    afterLabel={drafted ? 'Your draft now' : 'Saved now'}
                  />
                )
              ))}
          </SkeletonBoundary>
          {source?.revision && canRestore && (
            <div className={styles.revisionActions}>
              {translator && (
                <p>
                  Restore replaces only the shown, assigned translation language. English and
                  tooltip details are shown for comparison.
                </p>
              )}
              {restoreError && <InlineAlert>{plainError(restoreError)}</InlineAlert>}
              {!confirm ? (
                <span className={styles.confirmRow}>
                  <button ref={restoreButton} type="button" onClick={() => setConfirm(true)}>
                    Restore this revision
                  </button>
                  {legacy && (
                    <span className={styles.revisionNote}>Restores the language text only.</span>
                  )}
                </span>
              ) : (
                <>
                  <p>
                    Restore this version as a new draft? This replaces your local edits without
                    saving or pushing.
                  </p>
                  <span className={styles.confirmRow}>
                    <button ref={confirmButton} type="button" onClick={restore}>
                      Load as draft
                    </button>
                    <button type="button" onClick={() => setConfirm(false)}>
                      Cancel
                    </button>
                  </span>
                </>
              )}
            </div>
          )}
          {source && rollbackLang && !legacy && uploadChanged(entry.message, rollbackLang) && (
            <UploadRollback commit={entry.commit} lang={rollbackLang} onDone={onRolledBack} />
          )}
        </div>
      </div>
    </div>
  );
}
