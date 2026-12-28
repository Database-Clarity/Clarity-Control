import type { EditorView } from '@codemirror/view';

/** The room below the last line of the text while a view covers the bottom of it, in px. */
export const roomVar = '--overlay-room';

/**
 * The view over the text has closed: takes its room away without moving a line. A text scrolled
 * into the room keeps as much of it as its scroll position needs, and loses that as it is scrolled
 * back. Where the view had limited the text area's height (a phone), the text goes back to its full
 * height and the page takes over what was scrolled inside it. The returned function stops it.
 */
export function easeRoom(area: HTMLElement, editor: EditorView): () => void {
  const win = area.ownerDocument.defaultView ?? window;
  const page = area.ownerDocument.scrollingElement ?? area.ownerDocument.documentElement;
  const limited = area.style.maxHeight !== '';
  if (limited) {
    const top = editor.contentDOM.getBoundingClientRect().top;
    area.style.removeProperty('max-height');
    win.scrollBy(0, editor.contentDOM.getBoundingClientRect().top - top);
  }
  const own = editor.scrollDOM;
  const byPage = own.scrollHeight <= own.clientHeight;
  const scroller = byPage ? page : own;
  const events = byPage ? win : own;
  let written = area.style.getPropertyValue(roomVar);
  const stop = () => events.removeEventListener('scroll', ease);
  function ease() {
    // Another view set a room of its own.
    if (area.style.getPropertyValue(roomVar) !== written) return stop();
    const room = parseFloat(written) || 0;
    const { scrollTop, clientHeight, scrollHeight } = scroller;
    const needed = scrollTop > 0 ? scrollTop + clientHeight - (scrollHeight - room) : 0;
    if (needed > 0) {
      if (needed < room) area.style.setProperty(roomVar, `${needed}px`);
      written = area.style.getPropertyValue(roomVar);
      return;
    }
    area.style.removeProperty(roomVar);
    stop();
  }
  events.addEventListener('scroll', ease, { passive: true });
  ease();
  return stop;
}
