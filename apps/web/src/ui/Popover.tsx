import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  applyPlacement,
  followPlacement,
  HOVER_REST,
  isPhone,
  naturalHeight,
  placeAnchored,
  placeAtPointer,
  placeRowAnchored,
  pointerDrop,
  visibleArea,
} from './anchorPlacement';
import { useWorkspaceShortcutOwner } from './interaction';
import { focusOnOpen, isTextEntry } from './focus';
import styles from './Popover.module.scss';

/** A portaled dialog belongs to the surface that contains its controlling trigger. */
export function ownsPortaledPopover(
  target: EventTarget | null,
  host: ParentNode | null | undefined,
) {
  const dialog = target instanceof Element ? target.closest('[role="dialog"][id]') : null;
  return (
    !!dialog &&
    [...(host?.querySelectorAll('[aria-controls]') ?? [])].some(
      (trigger) => trigger.getAttribute('aria-controls') === dialog.id,
    )
  );
}

/**
 * Whether Escape at `target` belongs to a popup nested inside `host` rather than to the host
 * itself: the focused control has its own open tooltip (a term definition, or a disclosure such as
 * a diff's style marker that it expands and describes). The host lets that Escape through, the
 * control closes its popup and consumes the key, and the next Escape closes the host.
 */
export function innerPopupOwnsEscape(target: EventTarget | null, host: Node | null | undefined) {
  if (!(target instanceof Element) || !host?.contains(target)) return false;
  const described = target.getAttribute('aria-describedby');
  if (!described) return false;
  if (target.getAttribute('aria-expanded') === 'true') return true;
  return described.split(/\s+/).some((id) => {
    const popup = document.getElementById(id);
    try {
      return !!popup?.matches(':popover-open, [data-open]');
    } catch {
      // No :popover-open support: the fallback marks an open box with data-open.
      return !!popup?.hasAttribute('data-open');
    }
  });
}

/**
 * A small non-modal surface anchored to its trigger on every screen size: it floats under the
 * button (right-aligned), or above it when the content fits better there, inside the visible area
 * (on a phone: the page width less the edge inset, clear of the keyboard and the docked bar; see
 * anchorPlacement.ts). Esc or a press outside closes it and returns focus to the trigger. It is
 * positioned `fixed`, so no pane header or scroller clips it, and it takes no space in the flow
 * (opening it moves nothing). It follows its trigger while the page scrolls or the keyboard moves.
 */
export function Popover({
  label,
  trigger,
  children,
  className,
  triggerTitle,
  triggerLabel,
  openOnHover = false,
  flush = false,
  bodyClassName,
  contain = false,
  gap = 4,
  busy = false,
  align,
  clearTop,
  open: controlledOpen,
  onOpenChange,
  onClose,
  anchorElement,
  width = 560,
  contentKey,
  rowAnchor,
}: {
  /** Names both the trigger's popup and the surface. */
  label: string;
  /** The trigger button's content. */
  trigger?: ReactNode;
  /** Content, or a function of `close` when the content needs to close the surface itself. */
  children: ReactNode | ((close: (restoreFocus?: boolean) => void) => ReactNode);
  className?: string;
  triggerTitle?: string;
  /** The trigger's accessible name, for an icon-only trigger. */
  triggerLabel?: string;
  /** Also reveal informational content on hover or keyboard focus. */
  openOnHover?: boolean;
  /** The content runs edge to edge (a menu of rows with its own header): no body padding. */
  flush?: boolean;
  /** A class for the scrolling body around the content (a menu that lays out its own rows). */
  bodyClassName?: string;
  /**
   * A sheet of actions (More): opening moves focus to its first row (after a Close button), Tab
   * cycles inside it, and it owns the workspace shortcuts while open (Alt+PageDown does not step the
   * page behind it), like the shell's sheets.
   */
  contain?: boolean;
  /** Space between the trigger and the surface (0: flush on a bar). */
  gap?: number;
  /** Work that cannot be stopped is running: it stays open, with the focus where it is. */
  busy?: boolean;
  /** Which edge of the trigger it lines up with; `end` (the right edges) unless named. */
  align?: 'start' | 'end';
  /**
   * Phones: the lowest y the surface may reach up to (the sticky header's lower edge), read on each
   * placement; the surface then never covers that chrome.
   */
  clearTop?: () => number;
  /** Optional external control; an anchor keeps focus in an existing input. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * After a dismissal that came from inside the page (Esc, Back, a press outside): whether focus
   * went back to the trigger, so an editor-hosted popover can put it back in its own text.
   */
  onClose?: (restoredFocus: boolean) => void;
  anchorElement?: HTMLElement;
  /** Desktop surface width (a short menu of actions is narrower than a sheet). */
  width?: number;
  /** Change it when content that loads after opening has arrived: the surface is placed again. */
  contentKey?: unknown;
  /**
   * Opt-in, phones with `anchorElement` only: an editor for a list row. It opens under the row
   * while `minBelow` px fit there, otherwise above it under the header (see placeRowAnchored);
   * every other popover, search results included, keeps the default placement.
   */
  rowAnchor?: { minBelow: number };
}) {
  const [internalOpen, setOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const external = useRef({ controlledOpen, onOpenChange, onClose, anchorElement, busy });
  external.current = { controlledOpen, onOpenChange, onClose, anchorElement, busy };
  const button = useRef<HTMLButtonElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const id = useId();
  const hoverClose = useRef<ReturnType<typeof setTimeout>>();
  const restoringFocus = useRef(false);
  const returnFocus = useRef(false);
  // A hover popup opened by the mouse sits at the pointer: where it rested HOVER_REST ms,
  // relative to the trigger, so it moves with the trigger on scroll. None for keyboard focus or a
  // tap; a press during the rest opens it at the pointer.
  const pointer = useRef<{ x: number; y: number }>();
  const resting = useRef<ReturnType<typeof setTimeout>>();
  // Escape keeps a hover popup shut while the pointer stays on its trigger.
  const dismissed = useRef(false);
  const rest = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'touch' || dismissed.current) return;
    // A quick re-entry: the close pending from the last leave must not drop this point.
    clearTimeout(hoverClose.current);
    if (open) return;
    const rect = event.currentTarget.getBoundingClientRect();
    pointer.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    clearTimeout(resting.current);
    resting.current = setTimeout(() => reveal(), HOVER_REST);
  };
  const reveal = (fromFocus = false) => {
    clearTimeout(hoverClose.current);
    if (fromFocus) {
      returnFocus.current = true;
      if (!open && resting.current === undefined) pointer.current = undefined;
    }
    clearTimeout(resting.current);
    resting.current = undefined;
    if (openOnHover) {
      if (controlledOpen === undefined) setOpen(true);
      onOpenChange?.(true);
    }
  };
  const leave = () => {
    clearTimeout(hoverClose.current);
    clearTimeout(resting.current);
    resting.current = undefined;
    if (openOnHover)
      hoverClose.current = setTimeout(() => {
        const active = document.activeElement;
        if (button.current?.contains(active) || surface.current?.contains(active)) return;
        close(false);
      }, 150);
  };
  useEffect(
    () => () => {
      clearTimeout(hoverClose.current);
      clearTimeout(resting.current);
    },
    [],
  );
  useWorkspaceShortcutOwner(surface, open && contain);
  const close = useCallback((restoreFocus: boolean) => {
    if (external.current.busy) return;
    clearTimeout(hoverClose.current);
    returnFocus.current = false;
    pointer.current = undefined;
    if (external.current.controlledOpen === undefined) setOpen(false);
    external.current.onOpenChange?.(false);
    if (restoreFocus) {
      const anchor = external.current.anchorElement;
      restoringFocus.current = true;
      (anchor?.querySelector<HTMLElement>('input') ?? anchor ?? button.current)?.focus();
      restoringFocus.current = false;
    }
    external.current.onClose?.(restoreFocus);
  }, []);
  const clearTopRef = useRef(clearTop);
  const rowAnchorRef = useRef(rowAnchor);
  rowAnchorRef.current = rowAnchor;
  clearTopRef.current = clearTop;
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const element = surface.current;
      const anchor = anchorElement ?? button.current;
      if (!element || !anchor) return;
      const phone = isPhone();
      const area = visibleArea(window, phone ? clearTopRef.current?.() : undefined);
      const rect = anchor.getBoundingClientRect();
      if (anchorElement && phone && rowAnchorRef.current) {
        delete element.dataset.anchorCompact;
        applyPlacement(
          element,
          placeRowAnchored({ trigger: rect, area, gap, minBelow: rowAnchorRef.current.minBelow }),
        );
        return;
      }
      if (anchorElement && phone) {
        // Input-owned search results stay below the widget, clear of the keyboard.
        // They may cover the unused markup dock while searching, rather than the header.
        area.top = Math.max(area.top, rect.top);
        area.bottom = (area.reach ?? area.bottom) - area.edge;
        element.dataset.anchorCompact = String(area.bottom - rect.bottom - gap < 180);
      } else {
        delete element.dataset.anchorCompact;
      }
      const input = {
        trigger: rect,
        area,
        width: anchorElement ? rect.width : phone ? Infinity : width,
        gap,
        align,
        hover: openOnHover,
      };
      // Below first, at the final width, so the content's height is measured as it will wrap.
      const below = placeAnchored(input);
      applyPlacement(element, below);
      const height = naturalHeight(element, element.firstElementChild as HTMLElement | null);
      const at = openOnHover && !anchorElement ? pointer.current : undefined;
      if (at) {
        const spot = { x: rect.left + at.x, y: rect.top + at.y };
        applyPlacement(
          element,
          placeAtPointer({
            pointer: spot,
            area,
            width: below.width,
            height,
            drop: pointerDrop(anchor),
          }),
        );
      } else if (height > below.maxHeight)
        applyPlacement(element, placeAnchored({ ...input, height }));
    };
    place();
    return followPlacement(() => surface.current, place);
  }, [open, gap, align, anchorElement, width, openOnHover, contentKey]);
  useEffect(() => {
    if (!open || contain || anchorElement) return;
    // Preserve the trigger's place in sequential keyboard navigation across the portal.
    const items = () => [
      ...(surface.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], select:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
      ) ?? []),
    ];
    const tab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const list = items();
      const active = document.activeElement;
      if (!event.shiftKey && active === button.current && list.length) {
        event.preventDefault();
        list[0].focus();
      } else if (event.shiftKey && active === list[0]) {
        event.preventDefault();
        button.current?.focus();
      } else if (!event.shiftKey && active === list.at(-1)) {
        // Let the browser continue after the trigger in the original document order.
        button.current?.focus();
      } else if (event.shiftKey && list.length && !surface.current?.contains(active)) {
        // The surface's portal is at the end of body. Re-enter it when navigating
        // backwards from the control that originally followed the trigger.
        const order = [
          ...document.querySelectorAll<HTMLElement>(
            'button, a[href], select, input, textarea, [tabindex]',
          ),
        ].filter(
          (item) =>
            item.tabIndex >= 0 &&
            !item.matches(':disabled') &&
            !item.closest('[inert]') &&
            !surface.current?.contains(item) &&
            item.getClientRects().length > 0,
        );
        const index = order.indexOf(button.current!);
        if (index >= 0 && active === order[index + 1]) {
          event.preventDefault();
          list.at(-1)?.focus();
        }
      }
    };
    document.addEventListener('keydown', tab, true);
    return () => document.removeEventListener('keydown', tab, true);
  }, [open, contain, anchorElement]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      // A child popup is portaled beside its parent. Its owning trigger still lives inside us;
      // treating a click in that child as outside would unmount it before its action can run.
      if (
        ownsPortaledPopover(target, surface.current) ||
        surface.current?.contains(target) ||
        button.current?.contains(target) ||
        external.current.anchorElement?.contains(target)
      )
        return;
      close(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || innerPopupOwnsEscape(event.target, surface.current)) return;
      // An open child (its trigger is inside us) closes first; the next Escape closes this one.
      if (surface.current?.querySelector('[aria-haspopup="dialog"][aria-controls]')) return;
      event.stopPropagation();
      if (openOnHover) dismissed.current = true;
      close(!openOnHover || returnFocus.current);
    };
    const back = () => close(true);
    window.addEventListener('popstate', back);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('popstate', back);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open, close, openOnHover]);
  useEffect(() => {
    if (!open || !contain) return;
    const focusable = () => [
      ...(surface.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], select:not(:disabled), input:not(:disabled)',
      ) ?? []),
    ];
    const items = focusable();
    // The content can name its own first focus (a confirm's safe Cancel, or a form opened to
    // type) with data-autofocus; everything else waits for a tap on a touch screen.
    const named = items.find((item) => item.hasAttribute('data-autofocus'));
    if (named) named.focus();
    else {
      const preferred =
        items.find((item) => !item.getAttribute('aria-label')?.startsWith('Close')) ?? items[0];
      focusOnOpen(
        preferred,
        items.find((item) => !isTextEntry(item)),
      );
    }
    const tab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const list = focusable();
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', tab, true);
    return () => document.removeEventListener('keydown', tab, true);
  }, [open, contain]);
  return (
    <>
      {!anchorElement && (
        <button
          ref={button}
          type="button"
          className={className}
          title={triggerTitle}
          aria-label={triggerLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onPointerEnter={
            openOnHover
              ? (event) => {
                  dismissed.current = false;
                  rest(event);
                }
              : undefined
          }
          onPointerMove={openOnHover ? rest : undefined}
          onPointerLeave={
            openOnHover
              ? () => {
                  dismissed.current = false;
                  leave();
                }
              : undefined
          }
          onFocus={
            openOnHover
              ? () => {
                  if (!restoringFocus.current) reveal(true);
                }
              : undefined
          }
          onBlur={openOnHover ? leave : undefined}
          onClick={() => {
            if (busy) return;
            clearTimeout(hoverClose.current);
            returnFocus.current = true;
            if (controlledOpen === undefined) setOpen((value) => openOnHover || !value);
            onOpenChange?.(openOnHover || !open);
          }}
        >
          {trigger}
        </button>
      )}
      {open &&
        createPortal(
          <div
            ref={surface}
            id={id}
            role="dialog"
            aria-label={label}
            className={styles.surface}
            onPointerEnter={
              openOnHover
                ? (event) => {
                    if (event.pointerType !== 'touch') reveal();
                  }
                : undefined
            }
            onPointerLeave={openOnHover ? leave : undefined}
            onFocusCapture={openOnHover ? () => reveal(true) : undefined}
            onBlurCapture={openOnHover ? leave : undefined}
          >
            <div
              className={[styles.body, flush && styles.flush, bodyClassName]
                .filter(Boolean)
                .join(' ')}
            >
              {typeof children === 'function'
                ? children((restore = true) => close(restore))
                : children}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
