import { scaledPx } from './scale';
import { phoneQuery } from './useMedia';

/**
 * Where a popover goes next to the control that opened it, on every screen size: below the
 * trigger, or above it when the content does not fit below and there is more room above; never
 * outside the visible area (on a phone: above the keyboard and the docked markup bar). The chosen
 * side's room is the popover's max-height, so a long popover scrolls inside instead of leaving
 * the screen. A popover above the trigger is held by its bottom edge, so content that grows while
 * it is open (a confirm in place of a row) grows away from the trigger.
 */

/**
 * The gap a hover popup keeps below its trigger. The pointer's hotspot is inside the trigger and
 * the system pointer (an arrow or a hand) is drawn down and right from it, about 20px, so a popup
 * starting this far below the trigger's bottom edge is never under the pointer. Above the trigger
 * needs only the plain gap: nothing of the pointer is drawn above its hotspot. Keyboard focus uses
 * the same gap, so a popup opens in one place however it was opened.
 */
export const POINTER_CLEARANCE = 22;

export interface TriggerRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** The area a popover may use, in layout-viewport coordinates (what `position: fixed` uses). */
export interface PlacementArea {
  /** The first usable y. */
  top: number;
  /** The last usable y. */
  bottom: number;
  /** The usable width, from x = 0. */
  width: number;
  /** The layout viewport's height (`bottom` in CSS counts from it). */
  layoutHeight: number;
  /** The gap kept from the left and right edges. */
  edge: number;
  /**
   * The lowest visible y (the visual viewport's bottom, before the docked bar and the edge): a
   * trigger on the docked bar sits between `bottom` and here, and a popover above it may stand on
   * it. Defaults to `bottom`.
   */
  reach?: number;
}

export interface Placement {
  side: 'below' | 'above';
  left: number;
  width: number;
  maxHeight: number;
  /** CSS `top` (below) or `bottom` (above); the other one is `auto`. */
  top: number | 'auto';
  bottom: number | 'auto';
}

export function placeAnchored({
  trigger,
  area,
  width,
  height = 0,
  gap = 4,
  align = 'end',
  desktop = false,
  hover = false,
}: {
  trigger: TriggerRect;
  area: PlacementArea;
  /** The popover's own width; capped at the area's width less both edges. */
  width: number;
  /** The content's natural height (0 when unknown: below wins unless above has more room). */
  height?: number;
  /** Space between the trigger and the popover. */
  gap?: number;
  /** Which trigger edge the popover lines up with (start: left edges, end: right edges). */
  align?: 'start' | 'end';
  /**
   * The desktop placement as it always was: below the trigger, at least 160px tall, no flip and no
   * vertical clamp (desktop renders stay pixel-identical).
   */
  desktop?: boolean;
  /** A hover popup: below the trigger it keeps POINTER_CLEARANCE, clear of the pointer. */
  hover?: boolean;
}): Placement {
  const { edge } = area;
  const belowGap = hover ? Math.max(gap, POINTER_CLEARANCE) : gap;
  const fit = Math.max(0, Math.min(width, area.width - edge * 2));
  const wanted = align === 'end' ? trigger.right - fit : trigger.left;
  const left = Math.max(edge, Math.min(wanted, area.width - fit - edge));
  if (desktop) {
    const top = trigger.bottom + belowGap;
    return {
      side: 'below',
      left,
      width: fit,
      maxHeight: Math.max(160, area.bottom - top),
      top,
      bottom: 'auto',
    };
  }
  // Each side starts at the trigger's edge, kept inside the visible area: a trigger under the
  // keyboard or scrolled off the top never pushes the popover out of sight.
  // Only a trigger that is itself on screen (on the docked bar) may be stood on below `bottom`;
  // a trigger pushed under the keyboard clamps to the dock-cleared limit.
  const visible = Math.max(area.bottom, area.reach ?? area.bottom);
  const reach = trigger.bottom <= visible + 0.5 ? visible : area.bottom;
  const belowTop = Math.max(area.top, Math.min(trigger.bottom + belowGap, area.bottom));
  const aboveBottom = Math.max(area.top, Math.min(trigger.top - gap, reach));
  const below = area.bottom - belowTop;
  const above = aboveBottom - area.top;
  if ((below > 0 && height <= below) || below >= above) {
    return { side: 'below', left, width: fit, maxHeight: below, top: belowTop, bottom: 'auto' };
  }
  return {
    side: 'above',
    left,
    width: fit,
    maxHeight: above,
    top: 'auto',
    bottom: area.layoutHeight - aboveBottom,
  };
}

/**
 * An editor anchored to a list row (opt-in; Management → Team on phones): under the row while at
 * least `minBelow` px fit there, otherwise above the row, down from the area's top (the app header
 * kept clear through `clearTop`). The row's width; the chosen side's room is the max-height.
 */
export function placeRowAnchored({
  trigger,
  area,
  gap = 4,
  minBelow,
}: {
  trigger: TriggerRect;
  area: PlacementArea;
  gap?: number;
  minBelow: number;
}): Placement {
  const left = trigger.left;
  const width = trigger.right - trigger.left;
  const belowTop = trigger.bottom + gap;
  const below = area.bottom - belowTop;
  const above = trigger.top - gap - area.top;
  if (below >= minBelow || below >= above)
    return {
      side: 'below',
      left,
      width,
      maxHeight: Math.max(0, below),
      top: belowTop,
      bottom: 'auto',
    };
  return {
    side: 'above',
    left,
    width,
    maxHeight: Math.max(0, above),
    top: 'auto',
    bottom: area.layoutHeight - (trigger.top - gap),
  };
}

/**
 * Where a hover popup's corner sits from the pointer's hotspot, as Chrome's native title tooltip
 * on Windows: its left edge at the hotspot, its top just below the arrow (20px under the hotspot).
 */
export const POINTER_OFFSET = { x: 0, y: 20 };

/**
 * Over text the pointer is the I-beam, drawn centred on its hotspot, so only its lower half (about
 * 10px) is below it; the native tooltip sits that much closer (owner's 2026-11-28 screenshots).
 */
export const TEXT_POINTER_DROP = 10;

/**
 * How far below its hotspot the pointer showing over `element` (the element under the pointer)
 * is drawn: the I-beam's lower half over text (`text`, or `auto` on an element holding text), else
 * the arrow's or hand's height. Read once when a popup opens.
 */
export function pointerDrop(element: Element | null | undefined): number {
  if (!element) return POINTER_OFFSET.y;
  const cursor = getComputedStyle(element).cursor;
  const text =
    cursor === 'text' ||
    (cursor === 'auto' &&
      [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent?.trim()));
  return text ? TEXT_POINTER_DROP : POINTER_OFFSET.y;
}

/** How long the pointer rests on a hover trigger before its popup opens, at the latest point. */
export const HOVER_REST = 150;

/**
 * A popup opened by the mouse, at the pointer: its top-left at the hotspot, `drop` below it;
 * its right edge at the hotspot when the right has no room (clamped inside the area when neither side fits);
 * above the hotspot when below is too short and above has more room (nothing of the arrow is
 * drawn above its hotspot, so `gap` is enough there; the I-beam's upper half needs `drop`). Never under the pointer. The chosen side's
 * room is the max-height, as in `placeAnchored`.
 */
export function placeAtPointer({
  pointer,
  area,
  width,
  height = 0,
  gap = 8,
  drop = POINTER_OFFSET.y,
}: {
  pointer: { x: number; y: number };
  area: PlacementArea;
  width: number;
  height?: number;
  gap?: number;
  /** How far the drawn pointer reaches below its hotspot (pointerDrop). */
  drop?: number;
}): Placement {
  const { edge } = area;
  const fit = Math.max(0, Math.min(width, area.width - edge * 2));
  const right = pointer.x + POINTER_OFFSET.x;
  const leftOf = pointer.x - fit;
  const left =
    right + fit <= area.width - edge
      ? right
      : leftOf >= edge
        ? leftOf
        : Math.max(edge, Math.min(right, area.width - fit - edge));
  const belowTop = Math.max(area.top, Math.min(pointer.y + drop, area.bottom));
  // The I-beam (a drop shorter than the arrow's) reaches as far above its hotspot as below it.
  const aboveGap = drop < POINTER_OFFSET.y ? Math.max(gap, drop) : gap;
  const aboveBottom = Math.max(area.top, Math.min(pointer.y - aboveGap, area.bottom));
  const below = area.bottom - belowTop;
  const above = aboveBottom - area.top;
  if (height <= below || below >= above) {
    return { side: 'below', left, width: fit, maxHeight: below, top: belowTop, bottom: 'auto' };
  }
  return {
    side: 'above',
    left,
    width: fit,
    maxHeight: above,
    top: 'auto',
    bottom: area.layoutHeight - aboveBottom,
  };
}

/** Whether popovers use the phone rules (the page edge inset, the full page width). */
export function isPhone(win: Window = window): boolean {
  return win.matchMedia?.(phoneQuery).matches ?? false;
}

/**
 * The width a fixed popover may use, from x = 0: the layout viewport less the scrollbar gutter
 * global.scss reserves on the root (`scrollbar-gutter: stable`). `innerWidth` counts that gutter
 * (a classic 15px scrollbar), and so can the root's `clientWidth` while nothing overflows; a box
 * over the gutter is clipped there. The root's own box width leaves it out, so the smallest of the
 * three is used (a zero, as in a detached or unlaid-out document, is ignored).
 */
export function viewportWidth(win: Window = window): number {
  const root = win.document?.documentElement as HTMLElement | undefined;
  const widths = [win.innerWidth, root?.clientWidth, root?.offsetWidth].filter(
    (value): value is number => typeof value === 'number' && value > 0,
  );
  return widths.length ? Math.min(...widths) : win.innerWidth;
}

/**
 * The visible area now: the visual viewport (the keyboard shrinks it), less the docked markup
 * bar (`--dock-h`, set while it is on screen) and the edge gap. On a phone the edge is the page's
 * side inset (`--page-x`, 0.5rem); elsewhere 8px. `clearTop` raises the top limit (a popover
 * that must not cover the sticky header), used as given, with no edge gap.
 */
export function visibleArea(win: Window = window, clearTop?: number): PlacementArea {
  const phone = isPhone(win);
  const edge = phone ? scaledPx(8) : 8;
  const viewport = win.visualViewport;
  const layoutHeight = win.innerHeight;
  const visibleTop = viewport ? Math.max(0, viewport.offsetTop) : 0;
  const visibleBottom = viewport
    ? Math.min(layoutHeight, viewport.offsetTop + viewport.height)
    : layoutHeight;
  const dock = phone
    ? parseFloat(win.getComputedStyle(win.document.documentElement).getPropertyValue('--dock-h'))
    : 0;
  return {
    top: clearTop === undefined ? visibleTop + edge : Math.max(visibleTop, clearTop),
    bottom: visibleBottom - (Number.isFinite(dock) ? dock : 0) - edge,
    reach: visibleBottom,
    width: viewportWidth(win),
    layoutHeight,
    edge,
  };
}

/**
 * The natural height of a surface whose `scroller` child holds the content: the surface as drawn,
 * less the scroller's visible part, plus everything the scroller holds.
 */
export function naturalHeight(surface: HTMLElement, scroller: HTMLElement | null): number {
  if (!scroller) return surface.offsetHeight;
  return surface.offsetHeight - scroller.clientHeight + scroller.scrollHeight;
}

/** Writes a placement onto a fixed element (direct style writes: no React render). */
export function applyPlacement(element: HTMLElement, placement: Placement): void {
  const px = (value: number | 'auto') => (value === 'auto' ? 'auto' : `${value}px`);
  Object.assign(element.style, {
    left: `${placement.left}px`,
    width: `${placement.width}px`,
    maxHeight: `${placement.maxHeight}px`,
    top: px(placement.top),
    bottom: px(placement.bottom),
  });
}

/**
 * Runs `place` once a frame at most while the trigger can move or the visible area changes:
 * window resize, the visual viewport (the keyboard, pinch), and any scroll outside `surface`.
 */
export function followPlacement(surface: () => Element | null, place: () => void): () => void {
  let frame = 0;
  const schedule = (event?: Event) => {
    const element = surface();
    if (event?.target instanceof Node && element?.contains(event.target)) return;
    if (!frame) frame = requestAnimationFrame(run);
  };
  const run = () => {
    frame = 0;
    place();
  };
  const viewport = window.visualViewport;
  window.addEventListener('resize', schedule);
  window.addEventListener('scroll', schedule, true);
  viewport?.addEventListener('resize', schedule);
  viewport?.addEventListener('scroll', schedule);
  return () => {
    window.removeEventListener('resize', schedule);
    window.removeEventListener('scroll', schedule, true);
    viewport?.removeEventListener('resize', schedule);
    viewport?.removeEventListener('scroll', schedule);
    if (frame) cancelAnimationFrame(frame);
  };
}
