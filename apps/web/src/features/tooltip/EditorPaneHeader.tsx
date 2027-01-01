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
import moreStyles from './EditorMore.module.scss';
import { MarksControl, MarksWords, useHeaderMarks } from '../marks/MarksControl';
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

/** An entry's marks go with its text (TooltipPage.module.scss); "Marks" alone is every entry's. */
const marksClass = (count: number) =>
  count ? `${styles.ghost} ${styles.entryControl}` : styles.ghost;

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
 * How the desktop tool line holds its tools: `need` is the line with every tool inline, `widths`
 * each spare tool's width with its gap (in spill order), `more` what More adds to the line. As few
 * tools go to More as the line needs, one at a time in spill order; a line that still does not fit
 * wraps as a last resort, so every action stays reachable. The first `inPlace` entries only
 * shorten the line: no More.
 */
export function rowFit(
  need: number,
  room: number,
  widths: readonly number[],
  more: number,
  inPlace = 0,
): RowFit {
  for (let moved = 0; moved <= widths.length; moved++) {
    if (need + (moved > inPlace ? more : 0) <= room) return { moved, wrap: false };
    need -= widths[moved] ?? 0;
  }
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

/** The spare tools that stand on the line itself; the others are in the right-hand group. */
const onLine: ReadonlySet<SpillTool> = new Set(['discard', 'markup', 'raw']);

/** Whether a child of the line is always there, so its width counts whatever fits. */
const isFixed = (child: Node, right: HTMLElement) =>
  child instanceof HTMLElement && child !== right && !child.dataset.spill;

/**
 * The line with every spare tool on it, from sizes that do not depend on the answer: the items that
 * never leave the line, and a hidden copy of the tools and of More (`copy`), inline or not.
 */
function measureRow(
  header: HTMLElement,
  right: HTMLElement,
  copy: HTMLElement,
  tools: readonly SpillTool[],
  moreAlways: boolean,
): RowFit {
  const box = getComputedStyle(header);
  const gap = parseFloat(box.columnGap) || 0;
  const rightGap = parseFloat(getComputedStyle(right).columnGap) || 0;
  const sizes: Record<string, number> = {};
  for (const item of copy.children as HTMLCollectionOf<HTMLElement>)
    sizes[item.dataset.copy!] = item.getBoundingClientRect().width;
  let need = 0;
  for (const child of header.children as HTMLCollectionOf<HTMLElement>) {
    if (!isFixed(child, right)) continue;
    const style = getComputedStyle(child);
    // Queue mode's control has a row of its own on a narrow line (its order says so).
    if (style.display === 'none' || style.position === 'absolute' || Number(style.order) > 0)
      continue;
    need +=
      gap +
      (parseFloat(style.flexShrink) > 0
        ? shrunkWidth(child, style)
        : child.getBoundingClientRect().width);
  }
  const widths = tools.map((tool) =>
    // The marks' names only become the count, in place.
    tool === 'marksLabels'
      ? sizes.marksLabels - sizes.marks
      : sizes[tool] + (onLine.has(tool) ? gap : rightGap),
  );
  need += widths.reduce((sum, width) => sum + width, 0);
  const back = right.querySelector(':scope > [data-back]');
  if (back) need += back.getBoundingClientRect().width + rightGap;
  if (moreAlways) need += sizes.more + rightGap;
  // The group's items have a gap less than there are items, and an empty group has none.
  const filled = !!back || moreAlways || tools.some((tool) => !onLine.has(tool));
  if (filled) need -= rightGap;
  const room =
    header.getBoundingClientRect().width -
    (parseFloat(box.paddingLeft) || 0) -
    (parseFloat(box.paddingRight) || 0);
  return rowFit(
    need,
    room,
    widths,
    moreAlways ? 0 : sizes.more + (filled ? rightGap : 0),
    tools[0] === 'marksLabels' ? 1 : 0,
  );
}

/**
 * The desktop line's fit. Measured once per real change: another width, another set of tools, or
 * an item of another size (a mark's name, the text size). A tool that moves to More or back is
 * none of these. Read in a ResizeObserver callback, where layout is clean, and applied in the same
 * frame, so the line never shows a clipped frame.
 */
function useRowFit(
  right: React.RefObject<HTMLSpanElement>,
  copy: React.RefObject<HTMLSpanElement>,
  tools: readonly SpillTool[],
  /** More is on the line whatever fits (Grouped, rare actions). */
  moreAlways: boolean,
  /** The read-only badge's words: a squeezed badge keeps its size when they change. */
  badge: string,
) {
  // The tools in More are kept by name: when one leaves the list (the last mark resolved takes
  // "marksLabels" away), the others stay where they are instead of shifting into More, so an open
  // Marks popover is not remounted mid-save.
  const [fit, setFit] = useState<{ names: readonly SpillTool[]; wrap: boolean }>({
    names: [],
    wrap: false,
  });
  const key = tools.join();
  useLayoutEffect(() => {
    const group = right.current;
    const header = group?.parentElement;
    const widths = copy.current;
    if (!group || !header || !widths || typeof ResizeObserver !== 'function') return;
    const list = key ? (key.split(',') as SpillTool[]) : [];
    const sizes = new ResizeObserver(() => {
      // The first mark makes "Marks" longer. Its open popover would close if the button went to
      // More, so while it is open on the line the other tools go there first.
      const held = group.querySelector('[data-spill^="marks"] [aria-expanded="true"]');
      const order = held ? [...list.filter((tool) => tool !== 'marks'), 'marks' as const] : list;
      const { moved, wrap } = measureRow(header, group, widths, order, moreAlways);
      const names = order.slice(0, moved);
      flushSync(() =>
        setFit((now) =>
          now.wrap === wrap && now.names.join() === names.join() ? now : { names, wrap },
        ),
      );
    });
    const observe = () => {
      sizes.disconnect();
      sizes.observe(header);
      for (const child of header.children) if (isFixed(child, group)) sizes.observe(child);
      for (const item of widths.children) sizes.observe(item);
    };
    observe();
    // The draft's dot, "Load draft…", and the badges come and go.
    const items = new MutationObserver((changes) => {
      if (
        changes.some((change) =>
          [...change.addedNodes, ...change.removedNodes].some((node) => isFixed(node, group)),
        )
      )
        observe();
    });
    items.observe(header, { childList: true });
    return () => {
      sizes.disconnect();
      items.disconnect();
    };
  }, [right, copy, key, moreAlways, badge]);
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
  // With a version open, or the draft buttons, the line is at its fullest: Discard has its place, on
  // the line or in More, before the first edit brings it.
  const reserveDraft = reserve || (!reason && (!!activeOverride || !!draftLoader));
  const { marks: marked, shown: marksShown } = useHeaderMarks(markHash, lang);
  const right = useRef<HTMLSpanElement>(null);
  const copy = useRef<HTMLSpanElement>(null);
  const moreAlways = !!grouped || !!moreControls;
  const present: Record<SpillTool, boolean> = {
    worklist: !!worklistControl,
    // Beside an open version the marks are always a count.
    marksLabels: marksShown && !!marked.length && !activeOverride,
    // Edit enhanced goes last; an open override's Back to base always stays on the line.
    overrides: !activeOverride && overrides.length > 0,
    marks: marksShown,
    discard: draft || reserveDraft,
    markup: !!markup,
    raw: rawControl !== undefined,
  };
  const tools = spillOrder.filter((tool) => present[tool]);
  const fit = useRowFit(right, copy, tools, moreAlways, `${reason}|${switchTo}`);
  const inMore = new Set(tools.filter((tool) => fit.names.includes(tool)));
  const marksCount = inMore.delete('marksLabels') || !!activeOverride;
  const marksControl = marksShown && markHash !== undefined && (
    <MarksControl
      hash={markHash}
      language={lang}
      className={marksClass(marked.length)}
      compact={marksCount}
    />
  );
  const markupWords = (
    // One flex item: the button's gap must not land between the two words.
    <span>
      Markup<span className={styles.markupWord}> tools</span>
    </span>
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
        {markupWords}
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
      {/* What comes and goes with a draft stands last on this side: no other button moves for it. */}
      {draftLoader}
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
          <span data-spill={marksCount || !marked.length ? 'marks' : 'marksLabels'}>
            {marksControl}
          </span>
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
      {/* One of each spare tool, never seen: their widths, inline or in More (useRowFit). */}
      <span ref={copy} className={styles.toolWidths} aria-hidden="true">
        {present.worklist && (
          <span data-copy="worklist" className={styles.ghost}>
            Actions
          </span>
        )}
        {present.marksLabels && (
          <span data-copy="marksLabels" className={styles.ghost}>
            <MarksWords hash={markHash!} language={lang} />
          </span>
        )}
        {present.marks && (
          <span data-copy="marks" className={styles.ghost}>
            <MarksWords hash={markHash!} language={lang} compact />
          </span>
        )}
        {present.overrides && (
          <span data-copy="overrides">
            {overrides.map((target) => (
              <span key={target.hash} className={styles.ghost}>
                {editLabel(target, overrides.length > 1)}
              </span>
            ))}
          </span>
        )}
        {present.discard && (
          <span data-copy="discard" className={styles.ghost}>
            Discard
          </span>
        )}
        {present.markup && (
          <span data-copy="markup" className={styles.ghost}>
            {markupWords}
          </span>
        )}
        {present.raw && (
          <span data-copy="raw" className={styles.ghost}>
            Raw
          </span>
        )}
        <span data-copy="more" className={moreStyles.trigger} />
      </span>
    </>
  );
}

/** Which version the editor holds while one with text of its own is open. */
function OverrideTag({ target, several }: { target: OverrideTarget; several: boolean }) {
  if (!target.enhanced)
    return (
      <span
        className={styles.overrideTag}
        data-plain
        data-entry-text
        title={`Separate text: ${target.name}`}
      >
        <span className={styles.ell}>{target.name}</span>
      </span>
    );
  const name = several ? `: ${target.name}` : '';
  return (
    <span className={styles.overrideTag} data-entry-text title={`Enhanced version${name}`}>
      <EnhancedArrow />
      <span className={styles.ell}>Enhanced{name}</span>
    </span>
  );
}

/** "Back to base"; "Back" where the line has no room for the rest. */
function BackToBase({ onBack }: { onBack(): void }) {
  return (
    <button
      type="button"
      className={styles.ghost}
      aria-label="Back to base"
      data-back
      onClick={onBack}
    >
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
  const { marks: marked, shown: marksShown } = useHeaderMarks(markHash, lang);
  const marksControl = marksShown && markHash !== undefined && (
    <MarksControl hash={markHash} language={lang} className={marksClass(marked.length)} compact />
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
