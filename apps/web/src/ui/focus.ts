const nonTextInputs = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

/** Whether typing in this element would raise an on-screen keyboard. */
export function isTextEntry(element: Element | null | undefined): element is HTMLElement {
  if (!(element instanceof HTMLElement)) return false;
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement) return !nonTextInputs.has(element.type);
  return (
    element.isContentEditable ||
    element.contentEditable === 'true' ||
    element.contentEditable === 'plaintext-only' ||
    element.getAttribute('contenteditable') === '' ||
    element.getAttribute('contenteditable') === 'true'
  );
}

/** A coarse pointer is a touch screen: surfaces should wait for a deliberate tap on a field. */
export function isCoarsePointer(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
  );
}

/**
 * Focuses the control a surface opens on. On a coarse pointer a text field is skipped, so opening
 * a section, popover, picker, or panel does not raise the keyboard; a fallback (the panel, a
 * button) gives focus a useful place instead. Desktop keeps the preferred control.
 */
export function focusOnOpen(
  target: HTMLElement | null | undefined,
  fallback?: HTMLElement | null,
  options?: FocusOptions,
): boolean {
  const touch = isCoarsePointer();
  const chosen = touch && isTextEntry(target) ? (fallback ?? null) : (target ?? null);
  if (!chosen || (touch && isTextEntry(chosen))) return false;
  chosen.focus(options);
  return true;
}
