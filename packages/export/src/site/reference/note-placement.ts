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

function placeNote(panel, term, tip) {
  const inset = 8, gap = 4;
  const view = document.documentElement.clientWidth, height = window.innerHeight;
  const anchor = term.getBoundingClientRect(), bounds = tip.getBoundingClientRect();
  const clip = term.closest('.tip-content')?.getBoundingClientRect() ?? bounds;
  if (!term.getClientRects().length || anchor.bottom <= Math.max(inset, clip.top) ||
      anchor.top >= Math.min(height - inset, clip.bottom)) return false;
  const columns = [...tip.querySelectorAll('.reference-overlay:not([hidden])')]
    .filter(node => node !== panel && node.getClientRects().length)
    .map(node => node.getBoundingClientRect());
  const clearance = perkPopoverClearance(tip);
  const occupied = [bounds, ...columns, ...(clearance ? [clearance] : [])];
  const width = Math.min(320, view - 2 * inset);
  panel.style.width = width + 'px';
  panel.style.maxHeight = 'none';
  const size = panel.offsetHeight;
  const align = (value, min, max) => Math.max(min, Math.min(value, max));
  const left = align(anchor.left, inset, view - inset - width);
  const top = align(anchor.top, inset, height - inset - size);
  const edges = {
    left: Math.min(...occupied.map(rect => rect.left)),
    right: Math.max(...occupied.map(rect => rect.right)),
    top: Math.min(...occupied.map(rect => rect.top)),
    bottom: Math.max(...occupied.map(rect => rect.bottom)),
  };
  const slots = [
    ...columns.map(column => [
      column.left >= bounds.right ? bounds.right + gap : bounds.left - gap - width,
      Math.min(top, column.top - gap - size),
    ]),
    [bounds.right + gap, top], [bounds.left - gap - width, top],
    [edges.right + gap, top], [edges.left - gap - width, top],
    [left, edges.bottom + gap], [left, edges.top - gap - size],
  ];
  const slot = slots.find(([x, y]) => x >= inset && x + width <= view - inset &&
    y >= inset && y + size <= height - inset && occupied.every(rect =>
      x + width <= rect.left || x >= rect.right || y + size <= rect.top || y >= rect.bottom));
  if (!slot) return false;
  panel.style.left = slot[0] + 'px';
  panel.style.top = slot[1] + 'px';
  return true;
}
`;
