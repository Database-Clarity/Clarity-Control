import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { languages, langSchema, type Lang } from '@clarity/core';
import { languageLabel } from '../../languageLabels';
import { GroupedPerks } from './GroupedPerks';
import { EnhancedArrow } from '../../ui/EnhancedArrow';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import {
  DiscardConfirm,
  EditorMore,
  PhoneTools,
  rawButton,
  type QueueBack,
  type ToolId,
} from './EditorMore';
import type { GroupedPerk } from './grouping';
import { editLabel, type OverrideTarget } from './variants';
import styles from './TooltipPage.module.scss';
import { MarksControl, useHeaderMarks } from '../marks/MarksControl';
import type { RawMarkupControl } from '../editor/ClarityEditor';

/** "Read-only: sign in to edit." -> "Read-only". */
export const shortReason = (reason: string) => reason.split(':')[0].trim();

/**
 * The 28px header above the editor: language, draft state, read-only reason, and the actions for
 * the enhanced version ("Edit enhanced" where it keeps text of its own), and for maintainers the
 * items and perk effects that share this entry. Everything is one line; flexible text ellipsises.
 */
export function EditorPaneHeader({
  lang,
  onLanguage,
  draft,
  saving,
  onDiscard,
  reason,
  switchTo,
  onSwitch,
  overrides,
  activeOverride,
  onEditOverride,
  onBack,
  grouped,
  markup,
  rawControl,
  queue,
  queueBack,
  draftLoader,
  destination,
  worklistControl,
  moreControls,
  inactiveHash,
  markHash,
  reserveDraft = false,
  loading,
}: {
  lang: Lang;
  onLanguage?(lang: Lang): void;
  /** Whether the text being edited has an unsaved draft. */
  draft: boolean;
  saving: boolean;
  onDiscard(): void;
  /** Why the editor is read-only; null when it is editable. */
  reason: string | null;
  switchTo?: Lang;
  onSwitch(lang: Lang): void;
  overrides: OverrideTarget[];
  activeOverride: OverrideTarget | undefined;
  onEditOverride(hash: number): void;
  onBack(): void;
  /** Maintainers only: what shares this entry; undefined hides the control. */
  grouped?: GroupedPerk[];
  /** Shows and hides the markup row; undefined where the text is read-only. */
  markup?: { open: boolean; toggle(): void };
  /** Undefined off touch layouts. Null reserves the button while the editor loads. */
  rawControl?: RawMarkupControl | null;
  /** Queue mode only: position, Previous, Next, and the way back to the Translations queue. */
  queue?: React.ReactNode;
  /** Queue mode only: the way back to the queue, for the phone's More sheet. */
  queueBack?: QueueBack;
  /** "Load draft…" for an empty tooltip with an agent-written draft (editors and maintainers). */
  draftLoader?: React.ReactNode;
  /** Scheduled changes: the badge naming the open batch this tooltip is in. */
  destination?: React.ReactNode;
  /** An action at the line's end (Globals: Actions); in More only when the line has no room. */
  worklistControl?: React.ReactNode;
  /** Rare actions that always sit in More (Add to worklist, Move to Inactive), at every width. */
  moreControls?: React.ReactNode;
  /** Undefined on batch visits, where global move actions are unavailable. */
  inactiveHash?: number;
  markHash?: number;
  reserveDraft?: boolean;
  /** The loading frame: the language cannot be changed yet. */
  loading?: boolean;
}) {
  const phone = useMedia(phoneQuery);
  if (phone)
    return (
      <PhoneToolRow
        {...{ lang, onLanguage, draft, saving, onDiscard, reason, switchTo, onSwitch }}
        {...{
          overrides,
          activeOverride,
          onEditOverride,
          onBack,
          grouped,
          markup,
          rawControl,
          queue,
          queueBack,
          draftLoader,
          destination,
          worklistControl,
          moreControls,
          inactiveHash,
          markHash,
          reserveDraft,
          loading,
        }}
      />
    );
  return (
    <DesktopToolRow
      {...{ lang, onLanguage, draft, saving, onDiscard, reason, switchTo, onSwitch }}
      {...{
        overrides,
        activeOverride,
        onEditOverride,
        onBack,
        grouped,
        markup,
        rawControl,
        queue,
        queueBack,
        draftLoader,
        destination,
        worklistControl,
        moreControls,
        inactiveHash,
        markHash,
        reserveDraft,
        loading,
      }}
    />
  );
}

function RawMarkupButton({ control }: { control: RawMarkupControl | null }) {
  return (
    <button {...rawButton(control)} className={styles.ghost}>
      Raw
    </button>
  );
}

/**
 * The desktop tools More can take, in the order they go there (the rarest first). "marksLabels" is
 * a step, not a tool: the marks' names become a count ("Marks (2)") on the line. Grouped, Add to
 * worklist, and Move to Inactive are not here: they are always in More.
 */
export const spillOrder = [
  'worklist',
  'marksLabels',
  'overrides',
  'marks',
  'discard',
  'markup',
  'raw',
] as const;
export type SpillTool = (typeof spillOrder)[number];
/** How many of the line's spare tools sit in More, and whether the line still wraps. */
export interface RowFit {
  moved: number;
  wrap: boolean;
}

/**
 * How the desktop tool line holds its tools, from widths that do not depend on the answer:
 * `need` is the line as laid out now (shrinkable text at its minimum) with `moved` tools in More,
 * `widths` each spare tool's inline width with its gap (in spill order), `more` More's own width
 * with its gap. As few tools go to More as the line needs, one at a time in spill order; a line
 * that still does not fit wraps as a last resort, so every action stays reachable. A tool comes
 * back only with a pixel to spare: scrollWidth rounds, so at an exact fit the two layouts could
 * each ask for the other forever. The first `inPlace` entries only shorten the line: no More.
 */
export function nextFit(
  need: number,
  room: number,
  widths: readonly number[],
  moved: number,
  more: number,
  inPlace = 0,
): RowFit {
  const sum = (count: number) => widths.slice(0, count).reduce((total, width) => total + width, 0);
  const moreAt = (count: number) => (count > inPlace ? more : 0);
  // The line with every tool inline: what is in More now comes back, More itself goes.
  const all = need + sum(moved) - moreAt(moved);
  for (let count = 0; count <= widths.length; count++)
    if (all - sum(count) + moreAt(count) <= room - (count < moved ? 1 : 0))
      return { moved: count, wrap: false };
  return { moved: widths.length, wrap: true };
}

/**
 * What a shrinkable item asks of the line: its min-width, except an item holding a button (the
 * read-only badge with "Switch to …"), which asks its whole width. Its short label ("Read-only")
 * outranks the spare tools, which go to More before it would ellipsise; it ellipsises only
 * once they are all there.
 */
function shrunkWidth(item: HTMLElement, style: CSSStyleDeclaration) {
  const min = parseFloat(style.minWidth) || 0;
  if (!item.querySelector('button')) return min;
  let width =
    (parseFloat(style.paddingLeft) || 0) +
    (parseFloat(style.paddingRight) || 0) +
    (parseFloat(style.borderLeftWidth) || 0) +
    (parseFloat(style.borderRightWidth) || 0) -
    (parseFloat(style.columnGap) || 0);
  for (const part of item.children)
    width +=
      Math.max(part.getBoundingClientRect().width, part.scrollWidth) +
      (parseFloat(style.columnGap) || 0);
  return Math.max(min, width);
}

/**
 * The line's width as laid out now: each item at its width, shrinkable text (the batch badge, the
 * override tag, the read-only badge) at its minimum, the right-hand group at its content width.
 */
function lineNeed(header: HTMLElement, right: HTMLElement) {
  const gap = parseFloat(getComputedStyle(header).columnGap) || 0;
  let need = -gap;
  for (const child of header.children as HTMLCollectionOf<HTMLElement>) {
    const style = getComputedStyle(child);
    // Queue mode's control has a row of its own on a narrow line (its order says so).
    if (style.position === 'absolute' || Number(style.order) > 0) continue;
    let width: number;
    if (child === right) width = Math.max(child.getBoundingClientRect().width, child.scrollWidth);
    // Counted even while hidden (the batch badge hides itself when it cannot fit), so the answer
    // never feeds back into the next measurement.
    else if (parseFloat(style.flexShrink) > 0) width = shrunkWidth(child, style);
    else {
      width = style.display === 'none' ? 0 : child.getBoundingClientRect().width;
      if (!width) continue;
    }
    need += width + gap;
  }
  return need;
}

/**
 * The desktop line's fit. Measured when the line or any item in it resizes, when items come or go
 * (a draft's Discard, the batch badge), and after a change of what the line holds; never per
 * keystroke. The width of the tools in More is remembered from the last time they were inline.
 */
function useRowFit(
  right: React.RefObject<HTMLSpanElement>,
  tools: readonly SpillTool[],
  key: string,
  /** The marks' names: other marks are measured again. */
  marksKey: string,
  /** More is on the line whatever fits (Grouped, rare actions): its width is already counted. */
  moreAlways: boolean,
) {
  // The tools in More are kept by name: when one leaves the list (the last mark resolved takes
  // "marksLabels" away), the others stay where they are instead of shifting into More, so an open
  // Marks popover is not remounted mid-save.
  const [fit, setFit] = useState<RowFit & { names: readonly SpillTool[] }>({
    moved: 0,
    wrap: false,
    names: [],
  });
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const toolsRef = useRef(tools);
  toolsRef.current = tools;
  const alwaysRef = useRef(moreAlways);
  alwaysRef.current = moreAlways;
  // Kept in rem, so a new interface scale does not leave a stale width.
  const widths = useRef<Partial<Record<SpillTool, number>>>({});
  const more = useRef(0);
  const measure = useRef(() => {});
  measure.current = () => {
    const element = right.current;
    const header = element?.parentElement;
    if (!element || !header) return;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const box = getComputedStyle(header);
    const gap = parseFloat(getComputedStyle(element).columnGap) || 0;
    // Spare tools stand on the line itself (Discard, Markup tools, Raw) and in the right-hand group.
    for (const group of [header, element])
      for (const tool of group.querySelectorAll<HTMLElement>(':scope > [data-spill]'))
        widths.current[tool.dataset.spill as SpillTool] =
          (tool.getBoundingClientRect().width +
            (group === header ? parseFloat(box.columnGap) || 0 : gap)) /
          rem;
    const moved = toolsRef.current.filter((tool) => fitRef.current.names.includes(tool)).length;
    const inPlace = toolsRef.current[0] === 'marksLabels' ? 1 : 0;
    const trigger = moved > inPlace ? (element.lastElementChild as HTMLElement | null) : null;
    if (trigger) more.current = (trigger.getBoundingClientRect().width + gap) / rem;
    const room =
      header.clientWidth - (parseFloat(box.paddingLeft) || 0) - (parseFloat(box.paddingRight) || 0);
    const next = nextFit(
      lineNeed(header, element),
      room,
      // A tool never seen inline yet (none: every tool starts inline) counts as nothing.
      toolsRef.current.map((tool) => {
        const width = widths.current[tool] ?? 0;
        if (tool !== 'marksLabels') return width * rem;
        // The names only become the count: about as wide as "Marks (2)" until that was seen.
        return Math.max(0, width - (widths.current.marks ?? 4.5)) * rem;
      }),
      moved,
      alwaysRef.current ? 0 : (more.current || 1.5 + gap / rem) * rem,
      inPlace,
    );
    const names = toolsRef.current.slice(0, next.moved);
    if (names.join() !== fitRef.current.names.join() || next.wrap !== fitRef.current.wrap) {
      fitRef.current = { ...next, names };
      setFit(fitRef.current);
    }
  };
  // What the line holds changed: measure before paint, so it never shows a clipped frame.
  useLayoutEffect(() => {
    delete widths.current.marksLabels;
  }, [marksKey]);
  // On mount the observer's first callback measures (below): it runs before the first paint,
  // in the frame, so a route's commit (the editor returning from the Compendium picker) does not
  // force the page's style and layout. Later changes of the line measure here.
  const measuredOnce = useRef(false);
  useLayoutEffect(() => {
    const first = !measuredOnce.current;
    measuredOnce.current = true;
    if (first && typeof ResizeObserver === 'function') return;
    measure.current();
  }, [key, marksKey]);
  useLayoutEffect(() => {
    const header = right.current?.parentElement;
    if (!header || typeof ResizeObserver !== 'function') return;
    // Applied at once (flushSync), so the measured line is what paints.
    const sizes = new ResizeObserver(() => flushSync(() => measure.current()));
    const observe = () => {
      sizes.disconnect();
      sizes.observe(header);
      for (const child of header.children) sizes.observe(child);
      for (const tool of right.current?.children ?? []) sizes.observe(tool);
    };
    observe();
    const items = new MutationObserver(() => {
      observe();
      measure.current();
    });
    items.observe(header, { childList: true });
    if (right.current) items.observe(right.current, { childList: true });
    return () => {
      sizes.disconnect();
      items.disconnect();
    };
  }, [right]);
  return fit;
}

function DesktopToolRow({
  lang,
  onLanguage,
  draft,
  saving,
  onDiscard,
  reason,
  switchTo,
  onSwitch,
  overrides,
  activeOverride,
  onEditOverride,
  onBack,
  grouped,
  markup,
  rawControl,
  queue,
  draftLoader,
  destination,
  worklistControl,
  moreControls,
  inactiveHash,
  markHash,
  reserveDraft: reserve = false,
  loading,
}: Parameters<typeof EditorPaneHeader>[0]) {
  // With a version open the line is at its fullest: the first edit must not move the text.
  const reserveDraft = reserve || (!!activeOverride && !reason);
  const { marks: marked, shown: marksShown } = useHeaderMarks(markHash, lang);
  const marksKey = marked.map((mark) => mark.label).join('|');
  const right = useRef<HTMLSpanElement>(null);
  const moreAlways = !!grouped || !!moreControls;
  const present: Record<SpillTool, boolean> = {
    worklist: !!worklistControl,
    // Beside an open version the marks are always a count.
    marksLabels: marksShown && !!marksKey && !activeOverride,
    // Edit enhanced goes last; an open override's Back to base always stays on the line.
    overrides: !activeOverride && overrides.length > 0,
    marks: marksShown,
    discard: draft || reserveDraft,
    markup: !!markup,
    raw: rawControl !== undefined,
  };
  const tools = spillOrder.filter((tool) => present[tool]);
  const fit = useRowFit(
    right,
    tools,
    [
      draft,
      reserveDraft,
      lang,
      reason,
      switchTo,
      activeOverride?.hash,
      overrides.length,
      moreAlways,
      Boolean(queue),
      Boolean(draftLoader),
      Boolean(markup),
      rawControl !== undefined,
      Boolean(worklistControl),
      marksShown,
    ].join('|'),
    marksKey,
    moreAlways,
  );
  const inMore = new Set(tools.filter((tool) => fit.names.includes(tool)));
  const marksCount = inMore.delete('marksLabels') || !!activeOverride;
  const marksControl = marksShown && markHash !== undefined && (
    <MarksControl hash={markHash} language={lang} className={styles.ghost} compact={marksCount} />
  );
  const markupTools = markup && !inMore.has('markup') && (
    <span data-spill="markup">
      <button
        type="button"
        className={styles.ghost}
        aria-pressed={markup.open}
        aria-keyshortcuts="Control+."
        title="Show or hide the markup row at the top of the editor (Ctrl+.)"
        onClick={markup.toggle}
      >
        {/* One flex item: the button's gap must not land between the two words. */}
        <span>
          Markup<span className={styles.markupWord}> tools</span>
        </span>
      </button>
    </span>
  );
  return (
    <>
      <LanguageSelect lang={lang} onLanguage={onLanguage} disabled={loading} />
      {/* Starts at its clock and grows to the batch name: in a header that wraps (queue mode) it
          never breaks the line at its whole width, so the line keeps one row. */}
      <span className={styles.destination}>{destination}</span>
      {activeOverride && <OverrideTag target={activeOverride} several={overrides.length > 1} />}
      {/* The dot's place is always held, and Discard goes to More where the line has no room: the
          first edit (or a kept change) must not give the header another row. */}
      {draft ? (
        <span className={styles.dot} role="img" aria-label="Unsaved draft" title="Unsaved draft" />
      ) : (
        !reason && (
          <span className={styles.dot} style={{ visibility: 'hidden' }} aria-hidden="true" />
        )
      )}
      {(draft || reserveDraft) && !inMore.has('discard') && (
        <span data-spill="discard">
          {draft ? (
            <DiscardConfirm className={styles.ghost} saving={saving} onDiscard={onDiscard} />
          ) : (
            <span className={styles.ghost} style={{ visibility: 'hidden' }} aria-hidden="true">
              Discard
            </span>
          )}
        </span>
      )}
      {draftLoader}
      {reason && (
        // The status bar under the editor says the whole sentence; the badge only names the state
        // (its tooltip has the sentence too), so the same words are not on screen twice.
        <span className={styles.badge} role="status" title={reason}>
          <span className={styles.ell}>{shortReason(reason)}</span>
          {switchTo && (
            <button type="button" className={styles.ghost} onClick={() => onSwitch(switchTo)}>
              Switch to {languageLabel(switchTo)}
            </button>
          )}
        </span>
      )}
      {rawControl !== undefined && !inMore.has('raw') && (
        <span data-spill="raw">
          <RawMarkupButton control={rawControl} />
        </span>
      )}
      {markupTools}
      {queue}
      <span
        ref={right}
        className={styles.paneRight}
        data-tool-fit={inMore.size || moreAlways ? 'spill' : 'full'}
        data-wrap={fit.wrap || undefined}
      >
        {worklistControl && !inMore.has('worklist') && (
          <span data-spill="worklist">{worklistControl}</span>
        )}
        {marksControl && !inMore.has('marks') && (
          <span data-spill={marksCount || !marksKey ? 'marks' : 'marksLabels'}>{marksControl}</span>
        )}
        {activeOverride ? (
          <BackToBase onBack={onBack} />
        ) : (
          overrides.length > 0 &&
          !inMore.has('overrides') && (
            <span data-spill="overrides">
              {overrides.map((target) => (
                <button
                  key={target.hash}
                  type="button"
                  className={styles.ghost}
                  onClick={() => onEditOverride(target.hash)}
                >
                  {editLabel(target, overrides.length > 1)}
                </button>
              ))}
            </span>
          )
        )}
        {(inMore.size > 0 || moreAlways) && (
          // Grouped, the rare actions, and the tools that did not fit, in the phone's More (same
          // rows, same handlers).
          <EditorMore
            raw={rawControl}
            markup={markup}
            draft={draft}
            saving={saving}
            onDiscard={onDiscard}
            grouped={grouped}
            overrides={inMore.has('overrides') ? overrides : []}
            onEditOverride={onEditOverride}
            renderGrouped={(perks) => <GroupedPerks perks={perks} currentHash={inactiveHash} />}
            rows={
              new Set<ToolId>([
                ...(['raw', 'markup', 'discard'] as const).filter((tool) => inMore.has(tool)),
                ...(grouped ? (['grouped'] as const) : []),
                ...(inMore.has('overrides')
                  ? overrides.map((target) => `override:${target.hash}` as const)
                  : []),
              ])
            }
            extra={
              inMore.has('worklist') || inMore.has('marks') || moreControls ? (
                <>
                  {inMore.has('marks') && marksControl}
                  {inMore.has('worklist') && worklistControl}
                  {moreControls}
                </>
              ) : undefined
            }
          />
        )}
      </span>
    </>
  );
}

/** Which version the editor holds while one with text of its own is open. */
function OverrideTag({ target, several }: { target: OverrideTarget; several: boolean }) {
  if (!target.enhanced)
    return (
      <span className={styles.overrideTag} data-plain title={`Separate text: ${target.name}`}>
        <span className={styles.ell}>{target.name}</span>
      </span>
    );
  const name = several ? `: ${target.name}` : '';
  return (
    <span className={styles.overrideTag} title={`Enhanced version${name}`}>
      <EnhancedArrow />
      <span className={styles.ell}>Enhanced{name}</span>
    </span>
  );
}

/** "Back to base"; "Back" where the line has no room for the rest. */
function BackToBase({ onBack }: { onBack(): void }) {
  return (
    <button type="button" className={styles.ghost} aria-label="Back to base" onClick={onBack}>
      {/* One flex item: the button's gap must not land between the words. */}
      <span>
        Back<span className={styles.backWords}> to base</span>
      </span>
    </button>
  );
}

function LanguageSelect({
  lang,
  onLanguage,
  disabled = !onLanguage,
}: {
  lang: Lang;
  onLanguage?(lang: Lang): void;
  disabled?: boolean;
}) {
  return (
    <select
      className={styles.langSelect}
      aria-label="Language"
      value={lang}
      disabled={disabled}
      onChange={(event) => onLanguage?.(langSchema.parse(event.target.value))}
    >
      {(onLanguage ? languages : [lang]).map((language) => (
        <option key={language} value={language}>
          {languageLabel(language)}
        </option>
      ))}
    </select>
  );
}

/**
 * The phone's tool row: language, the draft dot, the tools that fit inline, then the queue stepper
 * and More (only for two or more tools that do not fit) as one group on the right (it wraps to a
 * second line as a unit at a large interface scale). The read-only badge takes a second line of its
 * own. An open override shares the first (its tag and Back take the marks' place, and the tools that
 * no longer fit go to More), so opening it does not move the text.
 */
function PhoneToolRow({
  lang,
  onLanguage,
  draft,
  saving,
  onDiscard,
  reason,
  switchTo,
  onSwitch,
  overrides,
  activeOverride,
  onEditOverride,
  onBack,
  grouped,
  markup,
  rawControl,
  queue,
  queueBack,
  draftLoader,
  destination,
  worklistControl,
  moreControls,
  inactiveHash,
  markHash,
  reserveDraft: reserve = false,
  loading,
}: Parameters<typeof EditorPaneHeader>[0]) {
  const reserveDraft = reserve || (!!activeOverride && !reason);
  const { shown: marksShown } = useHeaderMarks(markHash, lang);
  const marksControl = marksShown && markHash !== undefined && (
    <MarksControl hash={markHash} language={lang} className={styles.ghost} compact />
  );
  return (
    <>
      <LanguageSelect lang={lang} onLanguage={onLanguage} disabled={loading} />
      {destination}
      {activeOverride ? (
        <>
          <OverrideTag target={activeOverride} several={overrides.length > 1} />
          <BackToBase onBack={onBack} />
        </>
      ) : (
        marksControl
      )}
      {/* Its place is always held: the first letter typed must not move the row or the text. */}
      {draft ? (
        <span className={styles.dot} role="img" aria-label="Unsaved draft" title="Unsaved draft" />
      ) : (
        <span className={styles.dot} style={{ visibility: 'hidden' }} aria-hidden="true" />
      )}
      {draftLoader}
      <PhoneTools
        // The tools fit the room left of them: they measure again when the draft button comes or goes.
        key={draftLoader ? 'after-draft' : 'tools'}
        raw={rawControl}
        markup={markup}
        draft={draft}
        reserveDraft={reserveDraft}
        saving={saving}
        onDiscard={onDiscard}
        grouped={grouped}
        overrides={activeOverride ? [] : overrides}
        onEditOverride={onEditOverride}
        queueBack={queueBack}
        queue={queue}
        renderGrouped={(perks) => <GroupedPerks perks={perks} currentHash={inactiveHash} />}
        extra={
          worklistControl || moreControls || (activeOverride && marksControl) ? (
            <>
              {activeOverride && marksControl}
              {worklistControl}
              {moreControls}
            </>
          ) : undefined
        }
      />
      {reason && (
        <span className={styles.badge} role="status" title={reason}>
          <span className={styles.ell}>{shortReason(reason)}</span>
          {switchTo && (
            <button type="button" className={styles.ghost} onClick={() => onSwitch(switchTo)}>
              Switch to {languageLabel(switchTo)}
            </button>
          )}
        </span>
      )}
    </>
  );
}
