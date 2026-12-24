import { useEffect, useState, type RefObject } from 'react';

const widths = new WeakMap<HTMLElement, number>();
const lastWidths = new Map<string, number>();

/**
 * The element's content width in CSS pixels, kept current; undefined where it cannot be measured.
 * With `place`, a page that opens again starts from the width last measured there, so what depends
 * on it stands right in the first picture.
 */
export function useElementWidth(
  ref: RefObject<HTMLElement | null>,
  place?: string,
): number | undefined {
  const last = place === undefined ? undefined : lastWidths.get(place);
  const [width, setWidth] = useState<number | undefined>(() =>
    ref.current ? (widths.get(ref.current) ?? last) : last,
  );
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    let active = true;
    setWidth((now) => widths.get(element) ?? (place === undefined ? undefined : now));
    const observer = new ResizeObserver((entries) => {
      const entry = entries.find((entry) => entry.target === element);
      if (!active || !entry) return;
      const next = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
      widths.set(element, next);
      if (place !== undefined && next) lastWidths.set(place, next);
      setWidth(next);
    });
    observer.observe(element, { box: 'border-box' });
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [ref, place]);
  return width;
}
