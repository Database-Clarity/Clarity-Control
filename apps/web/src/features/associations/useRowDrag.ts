import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { visibleArea } from '../../ui/anchorPlacement';
import { nearestSlot, slotTop, type ListShape, type Slot } from './dragPlaces';

export interface RowDrag {
  shape: ListShape;
  from: Slot;
  to: Slot;
}

/** A press that moves less than this is a click on the handle. */
const threshold = 4;
/** How near an edge of a scroller the pointer starts to scroll it, and its fastest step a frame. */
const edge = 36;
const fastest = 12;

/** Every element around `element` that can scroll it up or down, the page last. */
function scrollersOf(element: HTMLElement): Element[] {
  const found: Element[] = [];
  const page = document.scrollingElement;
  for (let at = element.parentElement; at; at = at.parentElement)
    if (at !== page && /auto|scroll/.test(getComputedStyle(at).overflowY)) found.push(at);
  return page ? [...found, page] : found;
}

/**
 * Drags a row of the list by its handle. The dragged row follows the pointer through a direct style
 * write; `drag` changes only when the row is over another place, and the list then draws the others
 * moved aside. Escape, a lost pointer, or leaving the list puts everything back.
 */
export function useRowDrag({
  list,
  counts,
  onLift,
  onDrop,
}: {
  list: RefObject<HTMLElement>;
  counts: readonly number[];
  /** The press became a drag: menus and open fields go before the list is measured. */
  onLift(): void;
  onDrop(from: Slot, to: Slot): void;
}) {
  const [drag, setDrag] = useState<RowDrag>();
  const latest = useRef({ counts, onLift, onDrop });
  latest.current = { counts, onLift, onDrop };
  const cancel = useRef<() => void>();
  useEffect(() => () => cancel.current?.(), []);

  function start(event: PointerEvent<HTMLElement>, from: Slot) {
    const row = event.currentTarget.closest<HTMLElement>('li');
    const handle = event.target;
    if (event.button !== 0 || !event.isPrimary || cancel.current) return;
    if (!row || !(handle instanceof Element) || !event.currentTarget.contains(handle)) return;
    const { pointerId, clientY: startY } = event;
    const grab = startY - row.getBoundingClientRect().top;
    let y = startY;
    let frame = 0;
    let current: RowDrag | undefined;
    let scrollers: Element[] = [];

    const others = (group: number) => latest.current.counts[group] - Number(group === from.group);
    const lowest = () => {
      const rest = latest.current.counts.map((_, group) => others(group));
      return slotTop(current!.shape, rest, { group: 1, index: rest[1] });
    };
    const lift = () => {
      flushSync(() => latest.current.onLift());
      const heads = [...list.current!.querySelectorAll('[data-group-head]')].map(
        (head) => head.getBoundingClientRect().height,
      );
      const shape = { row: row.getBoundingClientRect().height, heads };
      current = { shape, from, to: from };
      scrollers = scrollersOf(list.current!);
      setDrag(current);
    };
    const follow = () => {
      if (!current || !list.current) return;
      const { shape, to } = current;
      const listTop = list.current.getBoundingClientRect().top;
      const top = Math.max(shape.heads[0], Math.min(y - grab - listTop, lowest()));
      row.style.transform = `translateY(${top - slotTop(shape, latest.current.counts, from)}px)`;
      const next = nearestSlot(
        shape,
        latest.current.counts.map((_, group) => others(group)),
        top,
      );
      if (next.group !== to.group || next.index !== to.index) {
        current = { ...current, to: next };
        setDrag(current);
      }
      if (!frame) frame = requestAnimationFrame(scroll);
    };
    /** Scrolls the innermost scroller that hides a part of the list on the pointer's side. */
    const scroll = () => {
      frame = 0;
      if (!current || !list.current) return;
      const area = visibleArea();
      const box = list.current.getBoundingClientRect();
      const end = box.top + lowest() + current.shape.row;
      for (const scroller of scrollers) {
        const own =
          scroller === document.scrollingElement ? area : scroller.getBoundingClientRect();
        const top = Math.max(own.top, area.top);
        const bottom = Math.min(own.bottom, area.bottom);
        const past =
          y < top + edge && box.top < top
            ? y - top - edge
            : y > bottom - edge && end > bottom
              ? y - bottom + edge
              : 0;
        if (!past) continue;
        const before = scroller.scrollTop;
        scroller.scrollTop += Math.sign(past) * Math.min(fastest, Math.ceil(Math.abs(past) / 3));
        if (scroller.scrollTop !== before) {
          follow();
          return;
        }
      }
    };

    const move = (next: globalThis.PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      y = next.clientY;
      if (!current) {
        if (Math.abs(y - startY) < threshold) return;
        lift();
      }
      follow();
    };
    const finish = (drop: boolean) => {
      cancel.current = undefined;
      cancelAnimationFrame(frame);
      for (const [type, listener] of listeners)
        window.removeEventListener(type, listener as EventListener, true);
      if (!current) return;
      const { to } = current;
      current = undefined;
      row.style.transform = '';
      setDrag(undefined);
      if (drop && (to.group !== from.group || to.index !== from.index))
        latest.current.onDrop(from, to);
      // The click that ends a drag is not a click on the handle. A key press is (detail 0).
      const swallow = (click: MouseEvent) => {
        if (click.detail === 0) return;
        click.preventDefault();
        click.stopPropagation();
      };
      window.addEventListener('click', swallow, true);
      const pressed = () => {
        window.removeEventListener('click', swallow, true);
        window.removeEventListener('pointerdown', pressed, true);
      };
      window.addEventListener('pointerdown', pressed, true);
    };
    const ends = (drop: boolean) => (next: globalThis.PointerEvent) => {
      if (next.pointerId === pointerId) finish(drop);
    };
    const key = (press: KeyboardEvent) => {
      if (press.key !== 'Escape' || !current) return;
      press.preventDefault();
      press.stopPropagation();
      finish(false);
    };
    const listeners = [
      ['pointermove', move],
      ['pointerup', ends(true)],
      ['pointercancel', ends(false)],
      ['lostpointercapture', ends(false)],
      ['keydown', key],
    ] as const;
    for (const [type, listener] of listeners)
      window.addEventListener(type, listener as EventListener, true);
    cancel.current = () => finish(false);
    handle.setPointerCapture?.(pointerId);
  }

  return { drag, start };
}
