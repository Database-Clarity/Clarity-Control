import { isTextEntry } from '../../ui/focus';

/** Ctrl+Z, Ctrl+Shift+Z, and Ctrl+Y (Cmd+Z and Cmd+Shift+Z); a text field keeps its own. */
export function historyKey(event: KeyboardEvent): 'undo' | 'redo' | undefined {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return undefined;
  if (event.target instanceof Element && isTextEntry(event.target)) return undefined;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  return key === 'y' && event.ctrlKey && !event.shiftKey ? 'redo' : undefined;
}
