/** The shared perk trigger and placement used by the reference page examples. */
export const perkOverlaySource = String.raw`
const PERK_GAP = 10, TIP_WIDTH = 372, HEADER_CENTER = 22;
// ref4-room and ref4-timing are independent choices.
const KEEP_COLUMN_BY_STACKING = true;
const OPEN_DELAY = 150, CLOSE_DELAY = 250;
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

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
  const box = perkBounds(tip.parentElement.querySelector('.perk-trigger'));
  // The two-pixel outline is offset by another two pixels.
  return { left: box.left - 4, right: box.right + 4, top: box.top - 4, bottom: box.bottom + 4 };
}

function placePerk(tip, perk, bounds, notch, wantColumn, wantStep) {
  const view = document.documentElement.clientWidth;
  const width = view < 480 ? view - INSET * 2 : Math.min(TIP_WIDTH, view - INSET * 2);
  tip.style.width = width + 'px';
  const body = tip.querySelector('.tip-content'), header = tip.querySelector('.clarity-header');
  const height = body.scrollHeight + header.offsetHeight + 2;
  const centerX = perk.left + perk.width / 2, centerY = perk.top + perk.height / 2;
  const chain = width + GAP + COLUMN_WIDTH;
  const roomRight = view - INSET - bounds.right - PERK_GAP;
  const roomLeft = bounds.left - PERK_GAP - INSET;
  const fitSide = need => roomRight >= need ? 'right' : roomLeft >= need ? 'left' : null;
  const canStack = KEEP_COLUMN_BY_STACKING && wantColumn && view >= chain + INSET * 2;
  let side = fitSide(wantColumn ? chain : width);
  let column = wantColumn ? side : null;
  if (!side && !canStack) side = fitSide(width);
  let x, y, pointerX, pointerY, where;
  const stepRoom = wantStep && !column && !canStack ? 88 : 0;
  if (side) {
    where = side;
    const cap = Math.max(0, innerHeight - INSET * 2 - stepRoom);
    const actual = Math.min(height, cap);
    x = side === 'right' ? bounds.right + PERK_GAP : bounds.left - PERK_GAP - width;
    y = clamp(centerY - HEADER_CENTER, INSET, innerHeight - INSET - actual - stepRoom);
    tip.style.maxHeight = cap + 'px';
    pointerX = side === 'right' ? x : x + width;
    pointerY = clamp(centerY, y + 12, y + actual - 12);
  } else {
    const below = Math.max(0, innerHeight - INSET - PERK_GAP - bounds.bottom);
    const above = Math.max(0, bounds.top - PERK_GAP - INSET);
    const under = height + stepRoom <= below || (height + stepRoom > above && below >= above);
    where = under ? 'below' : 'above';
    const room = under ? below : above;
    const cap = Math.max(0, room - Math.min(stepRoom, room / 3));
    const actual = Math.min(height, cap);
    y = under ? bounds.bottom + PERK_GAP : bounds.top - PERK_GAP - actual;
    tip.style.maxHeight = cap + 'px';
    const low = Math.max(INSET, centerX + 12 - width);
    const high = Math.min(view - INSET - width, centerX - 12);
    x = clamp(perk.left, low, high);
    if (canStack) {
      const rightLimit = Math.min(high, view - INSET - chain);
      const leftLimit = Math.max(low, INSET + GAP + COLUMN_WIDTH);
      if (low <= rightLimit) { x = clamp(perk.left, low, rightLimit); column = 'right'; }
      else if (leftLimit <= high) { x = clamp(perk.left, leftLimit, high); column = 'left'; }
    }
    pointerX = clamp(centerX, x + 12, x + width - 12);
    pointerY = under ? y : y + actual;
  }
  tip.style.left = x + 'px';
  tip.style.top = y + 'px';
  tip.dataset.column = column || '';
  tip.dataset.where = where;
  notch.dataset.where = where;
  notch.style.left = pointerX + 'px';
  notch.style.top = pointerY + 'px';
}

let currentPerk, pendingPerk;

/** Bind a perk button to a tooltip immediately after it in the tab order. */
export function perkTooltip(trigger, tip, { touchDemo = false, entries = false, interactive = false,
    column = interactive, retap = false, keyboardReadout = false } = {}) {
  const area = trigger.parentElement;
  const abort = new AbortController(), options = { signal: abort.signal };
  const notch = overlayNode('span', 'reference-notch');
  notch.setAttribute('aria-hidden', 'true');
  tip.append(notch);
  tip.classList.add('perk-tooltip');
  tip.dataset.perkAnchored = '';
  trigger.setAttribute('aria-controls', tip.id);
  let timer, closeTimer, pointer, origin, suppressFocus, watcher, skipClick;
  const send = (kind, detail) => tip.dispatchEvent(new CustomEvent('perk-' + kind, { detail }));
  const recalc = () => {
    if (tip.hidden) return;
    const rect = trigger.getBoundingClientRect();
    if (!visibleInViewport(rect)) { close(); return; }
    const touch = origin === 'touch';
    const bounds = perkBounds(trigger);
    const row = area.getBoundingClientRect();
    placePerk(tip, rect, {
      left: bounds.left, right: bounds.right,
      top: Math.min(bounds.top, row.top), bottom: Math.max(bounds.bottom, row.bottom),
    }, notch, entries && column, entries && interactive && !touch);
    send('position', { touch });
  };
  function cancelOpen() {
    clearTimeout(timer);
    if (pendingPerk === cancelOpen) pendingPerk = undefined;
  }
  function close(focus = false) {
    cancelOpen();
    clearTimeout(closeTimer);
    if (tip.hidden) return;
    tip.hidden = notch.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    watcher?.destroy();
    watcher = undefined;
    if (currentPerk === close) currentPerk = undefined;
    send('close');
    if (focus) {
      suppressFocus = true;
      trigger.focus({ preventScroll: true });
      suppressFocus = false;
    }
  }
  function open(kind) {
    cancelOpen();
    clearTimeout(closeTimer);
    if (currentPerk !== close) currentPerk?.();
    currentPerk = close;
    origin = kind;
    tip.hidden = notch.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    recalc();
    if (kind === 'touch' && !tip.hidden && !watcher && typeof CloseWatcher === 'function') {
      watcher = new CloseWatcher();
      watcher.addEventListener('close', () => close(true));
    }
  }
  function queueOpen() {
    pendingPerk?.();
    pendingPerk = cancelOpen;
    if (currentPerk || OPEN_DELAY === 0) open('pointer');
    else timer = setTimeout(() => open('pointer'), OPEN_DELAY);
  }
  tip.hidden = notch.hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
  trigger.addEventListener('pointerenter', event => {
    clearTimeout(closeTimer);
    if (!touchInput(event, touchDemo) && tip.hidden) queueOpen();
  }, options);
  trigger.addEventListener('pointerleave', cancelOpen, options);
  area.addEventListener('pointerenter', () => clearTimeout(closeTimer), options);
  area.addEventListener('pointerleave', () => {
    if (origin === 'pointer') closeTimer = setTimeout(close, CLOSE_DELAY);
  }, options);
  trigger.addEventListener('pointerdown', event => { pointer = event; skipClick = false; }, options);
  trigger.addEventListener('pointercancel', () => { pointer = undefined; }, options);
  trigger.addEventListener('focus', () => {
    if (!suppressFocus && !pointer) open('keyboard');
  }, options);
  area.addEventListener('focusout', event => {
    const readout = event.relatedTarget?.closest?.('.reference-full');
    if (origin === 'keyboard' && !area.contains(event.relatedTarget) && readout?.dataset.perkReadout !== tip.id) close();
  }, options);
  trigger.addEventListener('click', event => {
    const touch = touchInput(event.pointerType ? event : pointer, touchDemo);
    pointer = undefined;
    if (skipClick && event.detail) { skipClick = false; return; }
    skipClick = false;
    if (keyboardReadout && event.detail === 0) {
      if (tip.hidden) open('keyboard');
      send('retap');
      return;
    }
    if (!touch && event.detail) return;
    if (tip.hidden) open(touch ? 'touch' : 'keyboard');
    else if (retap) send('retap');
    else if (touch) close(true);
  }, options);
  trigger.addEventListener('perk-long-press', () => {
    skipClick = true;
    if (tip.hidden) open('touch');
    send('retap');
  }, options);
  tip.addEventListener('perk-reposition', recalc, options);
  tip.addEventListener('clarity-expansion-change', recalc, options);
  tip.addEventListener('perk-dismiss', () => close(true), options);
  document.addEventListener('keydown', event => {
    if (event.key === 'Tab') {
      pointer = undefined;
      if (!tip.hidden && area.contains(document.activeElement)) origin = 'keyboard';
    }
    if (event.key === 'Escape' && !tip.hidden && !document.querySelector('.reference-full[open]')) {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  }, { ...options, capture: true });
  document.addEventListener('pointerdown', event => {
    if (origin === 'touch' && !area.contains(event.target) && !event.target.closest?.('.reference-full')) close();
  }, options);
  const stopViewport = onViewport(recalc, options);
  return () => { close(); abort.abort(); stopViewport(); notch.remove(); };
}
`;
