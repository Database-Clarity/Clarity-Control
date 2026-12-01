import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import styles from './PickerStage.module.scss';
import { useNativeDialogShortcutOwner } from '../../ui/interaction';

// Retain the user's picker state, without rebuilding its hidden sheets for every entry
// visited after the dialog has closed. Reopening reconciles the current entry before focus.
const StageContents = memo(
  function StageContents({ children }: { children: ReactNode; open: boolean }) {
    return <>{children}</>;
  },
  (previous, next) => !next.open || previous.children === next.children,
);

/**
 * A dedicated stage: native modality owns focus and pointer interaction. Its contents own the
 * title row (with Back); Escape goes Back unless an open popup inside takes it first (it listens
 * for `pickerstage:escape` on the dialog and cancels that event).
 */
export function PickerStage({
  children,
  onBack,
  open,
}: {
  children: ReactNode;
  onBack(): void;
  open: boolean;
}) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);
  const ref = useRef<HTMLDialogElement>(null);
  useNativeDialogShortcutOwner(ref, mounted);
  const back = useRef(onBack);
  back.current = onBack;
  useEffect(() => {
    if (!open || !mounted) return;
    const dialog = ref.current!;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    // Focus starts in the sheet (Enter links a preselected row), else on the first control.
    (
      dialog.querySelector<HTMLElement>('[data-picker-sheet]') ??
      dialog.querySelector<HTMLElement>('input,select')
    )?.focus({ preventScroll: true });
    const stop = (event: KeyboardEvent) => {
      if (event.key === 'Tab') {
        const controls = [
          ...dialog.querySelectorAll<HTMLElement>(
            'button:not(:disabled):not([tabindex="-1"]), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex="0"]',
          ),
        ].filter((node) => node.getClientRects().length > 0);
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        // An open list or preview inside the stage closes first; the next Escape goes Back.
        const inner = new Event('pickerstage:escape', { cancelable: true });
        dialog.dispatchEvent(inner);
        if (!inner.defaultPrevented) back.current();
      } else if (event.key.toLowerCase() === 'a' || event.key.toLowerCase() === 's') {
        // Do not prevent text entry; suspend page-level decision shortcuts.
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', stop, true);
    return () => {
      window.removeEventListener('keydown', stop, true);
      dialog.close();
      document.body.style.overflow = overflow;
      // Back where the stage opened from, in the next frame and without scrolling to it: focus
      // lays the page out, and inside this commit it would lay out the returning page twice.
      // Skipped when focus has moved on meanwhile (a control, or the stage open again).
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (previous?.isConnected && (!now || now === document.body))
          previous.focus({ preventScroll: true });
      });
    };
  }, [open, mounted]);
  if (!mounted) return null;
  return createPortal(
    <dialog
      ref={ref}
      className={styles.stage}
      aria-label="Choose Compendium source"
      onCancel={(event) => {
        event.preventDefault();
        onBack();
      }}
    >
      <StageContents open={open}>{children}</StageContents>
    </dialog>,
    document.body,
  );
}
