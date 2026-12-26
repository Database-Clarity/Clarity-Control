import { useEffect, useRef, useState, type ReactNode } from 'react';
import styles from './Review.module.scss';

/** The phone bar's "…" menu; it closes on Escape (focus back on "…"), a press outside, or use. */
export function More({ children }: { children: ReactNode }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (refocus: boolean) => {
      if (!menu.current?.open) return;
      menu.current.open = false;
      if (refocus) menu.current.querySelector('summary')?.focus();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      close(true);
    };
    const pointerdown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !menu.current?.contains(event.target)) close(false);
    };
    document.addEventListener('keydown', keydown);
    document.addEventListener('pointerdown', pointerdown, true);
    return () => {
      document.removeEventListener('keydown', keydown);
      document.removeEventListener('pointerdown', pointerdown, true);
    };
  }, [open]);
  return (
    <details
      ref={menu}
      className={styles.more}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary aria-label="More actions">…</summary>
      <div className={styles.moreMenu}>{children}</div>
    </details>
  );
}
