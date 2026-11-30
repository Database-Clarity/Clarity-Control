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

// A note stays outside the tooltip: level with its own term beside the tooltip on the nearer free
// side (past an open reference column if one is there), else above or below the tooltip, on the
// side away from the perk, off the panels where possible. Only when there is no room outside does
// it sit under or over the term's line, still clear of the reference tags. It never covers the
// term's line or the marked perk; a tie points at the term.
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
  // Horizontal positions: under the term, then slid off each open column.
  const across = [left, ...columns.flatMap(rect => [rect.left - gap - width, rect.right + gap])];
  // Outside the tooltip: below first when the perk is above it (the panel side), else nearer the term.
  const below = clearance ? clearance.bottom <= bounds.top + 1 : middle > bounds.top + bounds.height / 2;
  const edges = [[bounds.bottom + gap, 'top'], [bounds.top - gap - size, 'bottom']];
  if (!below) edges.reverse();
  const footer = tip.querySelector('.reference-footer:not([hidden])')?.getBoundingClientRect();
  const fits = (x, y, rects, tall = size) => x >= inset && x + width <= view - inset && y >= inset && y + tall <= height - inset &&
    rects.every(rect => x + width <= rect.left || x >= rect.right || y + tall <= rect.top || y >= rect.bottom);
  const perk = clearance ? [clearance] : [];
  const outside = [
    ...sides.map(side => [side === 'right' ? bounds.right + gap : bounds.left - gap - width, level, side, [...blocked, bounds]]),
    ...sides.map(side => [outer(side), level, side, [...blocked, bounds]]),
    ...edges.flatMap(([y, side]) => across.map(x => [x, y, side, [...blocked, bounds]])),
    // Over an open panel rather than over the tooltip text.
    ...edges.map(([y, side]) => [left, y, side, [...perk, bounds]]),
  ];
  // Still outside, shorter and scrolling, when the full note does not fit above or below.
  const shorter = edges.map(([, side]) => {
    const room = Math.floor(side === 'top' ? height - inset - bounds.bottom - gap : bounds.top - gap - inset);
    return [left, side === 'top' ? bounds.bottom + gap : bounds.top - gap - room, side, [...perk, bounds], room];
  }).filter(([, , , , room]) => room >= Math.min(size, 96) && room < size);
  // No room outside: under or over the term's line, clear of the tags and Show all.
  const inside = [
    ...across.map(x => [x, anchor.bottom + gap, 'top', [...blocked, ...(footer ? [footer] : [])]]),
    ...across.map(x => [x, anchor.top - gap - size, 'bottom', [...blocked, ...(footer ? [footer] : [])]]),
  ];
  const slot = outside.find(([x, y, , rects]) => fits(x, y, rects)) ??
    shorter.find(([x, y, , rects, room]) => fits(x, y, rects, room)) ??
    inside.find(([x, y, , rects]) => fits(x, y, rects));
  if (!slot) return false;
  const [x, y, side, , room] = slot;
  if (room) panel.style.maxHeight = room + 'px';
  panel.style.left = x + 'px';
  panel.style.top = y + 'px';
  panel.dataset.tie = side;
  panel.style.setProperty('--tie', (side === 'left' || side === 'right'
    ? align(middle - y, 10, size - 10) : align(anchor.left + Math.min(anchor.width, 24) / 2 - x, 10, width - 10)) + 'px');
  return true;
}
`;
