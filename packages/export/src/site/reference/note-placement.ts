/** Shared by hover/focus notes (renderer) and the note panel a click or tap opens (overlays). */
export const notePlacementSource = String.raw`
// A note opens at its word, over whatever is around it, and never covers the word itself. The rule
// and numbers are the editor preview's (apps/web/src/ui/anchorPlacement.ts, placeAtPointer, and
// features/preview/titlePopover.ts): opened by the mouse, its left edge is at the pointer and its
// top just below the drawn hand (20px); it flips left or above only at the window's edges. Opened
// by keyboard or touch, it sits 4px under the word, left edges aligned, or above it. Taller than
// the room on that side, it scrolls. The at value is the pointer's offset from the word when the note
// opened, so the note stays with its word while the page scrolls. False: the word is out of view.
// A note's words can break over several lines. The word here is then only the line under the pointer,
// or the first line when the note is opened by keyboard or touch.
function notePoint(term, x, y) {
  const lines = [...term.getClientRects()];
  const far = word => Math.max(word.top - y, y - word.bottom, 0);
  const line = lines.reduce((best, word, n) => far(word) < far(lines[best]) ? n : best, 0);
  return { line, x: x - (lines[line]?.left ?? 0), y: y - (lines[line]?.top ?? 0) };
}
function placeNote(panel, term, at) {
  const edge = 8, gap = 4;
  const view = document.documentElement.clientWidth, height = window.innerHeight;
  const lines = term.getClientRects();
  if (!lines.length) return false;
  const word = lines[Math.min(at?.line ?? 0, lines.length - 1)];
  const clip = term.closest('.tip-content')?.getBoundingClientRect();
  if (word.bottom <= Math.max(edge, clip?.top ?? edge) ||
      word.top >= Math.min(height - edge, clip?.bottom ?? height)) return false;
  const width = Math.min(320, view - 2 * edge);
  panel.style.width = width + 'px';
  panel.style.maxHeight = 'none';
  const size = panel.offsetHeight;
  const x = word.left + (at?.x ?? 0);
  // Flipped left, it reaches 4px past the pointer, so moving straight down or up lands on it.
  const flipped = x - width + 4;
  const left = at && x + width > view - edge && flipped >= edge ? flipped : x;
  const top = Math.max(edge, word.bottom + gap, at ? word.top + at.y + 20 : 0);
  const bottom = Math.min(height - edge, word.top - gap, at ? word.top + at.y - 8 : height);
  const below = Math.max(0, height - edge - top), above = Math.max(0, bottom - edge);
  const under = size <= below || below >= above;
  panel.style.maxHeight = (under ? below : above) + 'px';
  panel.style.left = Math.max(edge, Math.min(left, view - edge - width)) + 'px';
  panel.style.top = (under ? top : bottom - Math.min(size, above)) + 'px';
  return true;
}
`;
