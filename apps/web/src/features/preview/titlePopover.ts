/**
 * The preview's term tooltips (`<title Name [key] />`) are popovers in the browser's top layer, so no
 * pane, scroller or `contain` ancestor can clip or cover them (the Popover API; where it does not
 * exist the element is simply `position: fixed`). Opened by the mouse, the box sits at the pointer,
 * just below the drawn pointer (the I-beam over text; placeAtPointer, the shared hover rule), and stays there while it is
 * open. Opened by keyboard focus or a tap (no pointer), it is placed from the anchor's own client
 * rect: below-right of it (below-left at the right edge), POINTER_CLEARANCE below it. Either way it
 * flips above when that leaves more room, stays inside the viewport, and is height-limited
 * (scrolling) only when neither side fits.
 * Everything happens in one synchronous pass on open (one forced layout, no React render); the
 * anchor's close grace lets the pointer cross into the box.
 */
import {
  placeAtPointer,
  POINTER_CLEARANCE,
  pointerDrop,
  viewportWidth,
} from '../../ui/anchorPlacement';

const EDGE = 8;
const GAP = 4;
let shown: HTMLElement | null = null;
let shownBy: HTMLElement | null = null;
/** A tap opened the box, or went into it: then it stays when the focus moves on. */
let tapped = false;

type PopoverElement = HTMLElement & { showPopover?(): void; hidePopover?(): void };

/** Safari moves no focus when plain text is tapped, so a blur alone would leave any box open. */
function pressElsewhere(event: PointerEvent) {
  const closes = tapped || event.pointerType === 'touch';
  if (closes && shown && !shownBy?.contains(event.target as Node)) closeTitlePopover(shown);
}

/** The keys that close a box with the focus in its term, wherever the focus is after a tap. */
function pressKey(event: KeyboardEvent) {
  const closes =
    event.key === 'Tab' ||
    // In the term, the term answers Escape itself.
    (event.key === 'Escape' && !shownBy?.contains(event.target as Node));
  if (tapped && shown && closes) closeTitlePopover(shown);
}

export const isTitlePopoverTapped = (box: HTMLElement) => tapped && shown === box;

export function tapTitlePopover(box: HTMLElement) {
  if (shown === box) tapped = true;
}

export function openTitlePopover(
  anchor: HTMLElement,
  box: HTMLElement,
  pointer?: { x: number; y: number },
  byTap = false,
) {
  // One at a time: a box still in its close grace gives way to the next one.
  if (shown && shown !== box) closeTitlePopover(shown);
  shown = box;
  shownBy = anchor;
  tapped = byTap;
  document.addEventListener('pointerdown', pressElsewhere, true);
  document.addEventListener('keydown', pressKey, true);
  // What the pointer is drawn as: the element under it, read before the box opens over anything.
  const drop = pointer
    ? pointerDrop(document.elementFromPoint?.(pointer.x, pointer.y) ?? anchor)
    : 0;
  const popover = box as PopoverElement;
  if (typeof popover.showPopover === 'function') {
    if (!box.matches(':popover-open')) popover.showPopover();
  } else box.dataset.open = '';
  // The width left of the reserved scrollbar gutter (the shared popover rule): a box over the
  // gutter is clipped there, so cap and clamp by it to keep the edge inset and the right border.
  const viewW = viewportWidth(),
    viewH = document.documentElement.clientHeight;
  box.style.maxWidth = `min(18.75rem, ${viewW - EDGE * 2}px)`;
  box.style.maxHeight = '';
  const width = box.offsetWidth;
  let height = box.offsetHeight;
  let left: number, top: number;
  if (pointer) {
    const area = { top: EDGE, bottom: viewH - EDGE, width: viewW, layoutHeight: viewH, edge: EDGE };
    const placed = placeAtPointer({ pointer, area, width, height, drop });
    if (height > placed.maxHeight) {
      box.style.maxHeight = `${Math.max(placed.maxHeight, 64)}px`;
      height = box.offsetHeight;
    }
    left = placed.left;
    top = placed.top === 'auto' ? viewH - (placed.bottom as number) - height : placed.top;
  } else {
    const rects = anchor.getClientRects();
    const first = rects[0] ?? anchor.getBoundingClientRect();
    // Below keeps clear of the finger that tapped the anchor, on whichever of its lines.
    const rect = (byTap && rects[rects.length - 1]) || first;
    const below = viewH - rect.bottom - POINTER_CLEARANCE - EDGE;
    const above = first.top - GAP - EDGE;
    const placeAbove = height > below && above > below;
    const room = placeAbove ? above : below;
    if (height > room) {
      box.style.maxHeight = `${Math.max(room, 64)}px`;
      height = box.offsetHeight;
    }
    // Below-right of the anchor, or below-left when the right has no room, so the box never
    // covers the anchor's own column. Clamped inside the viewport when neither fits.
    left =
      rect.right + width <= viewW - EDGE
        ? rect.right
        : rect.left - width >= EDGE
          ? rect.left - width
          : Math.max(EDGE, Math.min(rect.left, viewW - width - EDGE));
    top = placeAbove ? first.top - GAP - height : rect.bottom + POINTER_CLEARANCE;
  }
  box.style.left = `${left}px`;
  // A plain box (nothing to click, nothing to scroll) does not take the mouse: one still in its
  // close grace over another anchor (the next row's finder marker) lets that anchor's hover through.
  // A box opened by a tap stays, and a tap on it must not press what it covers.
  const interactive =
    byTap || box.scrollHeight > box.clientHeight + 1 || !!box.querySelector('a[href]');
  box.style.pointerEvents = interactive ? '' : 'none';
  box.style.top = `${top}px`;
}

/** Whether the box is open; without :popover-open support, the fallback marks it data-open. */
export function isTitlePopoverOpen(box: HTMLElement): boolean {
  try {
    return box.matches(':popover-open, [data-open]');
  } catch {
    return box.hasAttribute('data-open');
  }
}

export function closeTitlePopover(box: HTMLElement) {
  if (shown === box) {
    shown = shownBy = null;
    tapped = false;
    document.removeEventListener('pointerdown', pressElsewhere, true);
    document.removeEventListener('keydown', pressKey, true);
  }
  const popover = box as PopoverElement;
  if (typeof popover.hidePopover === 'function') {
    if (box.matches(':popover-open')) popover.hidePopover();
  } else delete box.dataset.open;
}
