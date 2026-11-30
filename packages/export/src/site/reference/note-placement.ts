/** Shared by hover/focus notes and the tap-anchored detail example. */
export const notePlacementSource = String.raw`
function perkBounds(trigger) {
  const button = trigger.getBoundingClientRect();
  const label = trigger.parentElement.querySelector(':scope > .perk-label')?.getBoundingClientRect();
  return label ? {
    left: Math.min(button.left, label.left), right: Math.max(button.right, label.right),
    top: Math.min(button.top, label.top), bottom: Math.max(button.bottom, label.bottom),
  } : button;
}

function perkPopoverClearance(tip) {
  if (!('perkAnchored' in tip.dataset)) return;
  const trigger = tip.parentElement.querySelector(':scope > .perk-trigger');
  if (!trigger) return;
  const box = perkBounds(trigger);
  // The two-pixel outline is offset by another two pixels.
  return { left: box.left - 4, right: box.right + 4, top: box.top - 4, bottom: box.bottom + 4 };
}

// A note sits level with its own term: beside the tooltip on the nearer free side (past an open
// reference column if one is there), else directly under or over the term's line. It never covers
// the term's line, an open panel, or the marked perk; a tie marks the term's line.
function placeNote(panel, term, tip) {
  const inset = 8, gap = 8;
  const view = document.documentElement.clientWidth, height = window.innerHeight;
  const anchor = term.getBoundingClientRect(), bounds = tip.getBoundingClientRect();
  const clip = term.closest('.tip-content')?.getBoundingClientRect() ?? bounds;
  if (!term.getClientRects().length || anchor.bottom <= Math.max(inset, clip.top) ||
      anchor.top >= Math.min(height - inset, clip.bottom)) return false;
  const columns = [...tip.querySelectorAll('.reference-overlay:not([hidden])')]
    .filter(node => node !== panel && node.getClientRects().length)
    .map(node => node.getBoundingClientRect());
  const clearance = perkPopoverClearance(tip);
  const blocked = [...columns, ...(clearance ? [clearance] : [])];
  const width = Math.min(320, view - 2 * inset);
  panel.style.width = width + 'px';
  panel.style.maxHeight = 'none';
  const size = panel.offsetHeight;
  const align = (value, min, max) => Math.max(min, Math.min(value, max));
  const middle = anchor.top + anchor.height / 2;
  const level = align(middle - 16, inset, height - inset - size);
  const left = align(anchor.left, inset, view - inset - width);
  const outer = side => side === 'right'
    ? Math.max(bounds.right, ...columns.filter(rect => rect.left >= bounds.right - 1).map(rect => rect.right)) + gap
    : Math.min(bounds.left, ...columns.filter(rect => rect.right <= bounds.left + 1).map(rect => rect.left)) - gap - width;
  const center = anchor.left + anchor.width / 2;
  const sides = center - bounds.left < bounds.right - center ? ['left', 'right'] : ['right', 'left'];
  // Under or over the line, slid off an open column if needed.
  const across = [left, ...columns.flatMap(rect => [rect.left - gap - width, rect.right + gap])];
  const slots = [
    ...sides.map(side => [side === 'right' ? bounds.right + gap : bounds.left - gap - width, level, side]),
    ...sides.map(side => [outer(side), level, side]),
    ...across.map(x => [x, anchor.bottom + gap, 'top']), ...across.map(x => [x, anchor.top - gap - size, 'bottom']),
  ];
  const clear = (x, y, side) => x >= inset && x + width <= view - inset && y >= inset && y + size <= height - inset &&
    [...blocked, ...(side === 'left' || side === 'right' ? [bounds] : [])].every(rect =>
      x + width <= rect.left || x >= rect.right || y + size <= rect.top || y >= rect.bottom);
  const slot = slots.find(slot => clear(...slot));
  if (!slot) return false;
  const [x, y, side] = slot;
  panel.style.left = x + 'px';
  panel.style.top = y + 'px';
  panel.dataset.tie = side;
  panel.style.setProperty('--tie', (side === 'left' || side === 'right'
    ? align(middle - y, 10, size - 10) : align(anchor.left + Math.min(anchor.width, 24) / 2 - x, 10, width - 10)) + 'px');
  return true;
}
`;
