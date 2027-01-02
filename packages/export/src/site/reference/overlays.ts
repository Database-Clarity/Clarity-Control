import { notePlacementSource } from './note-placement.js';

/** Host interactions packaged into the copyable, dependency-free display examples module. */
export const overlaySource =
  notePlacementSource +
  String.raw`
const GAP = 4, INSET = 8, COLUMN_WIDTH = 320;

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

/** The height of a tooltip's fixed parts: everything except its scrolling text. */
function fixedHeight(tip) {
  return [...tip.querySelectorAll(':scope > :is(.clarity-header,.reference-footer,.clarity-credit)')]
    .reduce((sum, part) => sum + part.offsetHeight, 2);
}

function touchInput(event, touchDemo = false) {
  return touchDemo || event?.pointerType === 'touch';
}

function flyoutSide(rect) {
  const need = COLUMN_WIDTH + GAP + INSET;
  return document.documentElement.clientWidth - rect.right >= need ? 'right' :
    rect.left >= need ? 'left' : null;
}

function placeFlyout(panel, rect, side) {
  panel.style.width = COLUMN_WIDTH + 'px';
  panel.style.maxHeight = Math.max(0, innerHeight - 2 * INSET) + 'px';
  panel.style.left = (side === 'right' ? rect.right + GAP : rect.left - GAP - COLUMN_WIDTH) + 'px';
  panel.style.top = Math.max(INSET, Math.min(rect.top, innerHeight - INSET - panel.offsetHeight)) + 'px';
}

function placeAnchor(panel, rect, width, side, clearance) {
  const view = document.documentElement.clientWidth;
  width = Math.min(width, view - 2 * INSET);
  const left = Math.max(INSET, Math.min(rect.left, view - INSET - width));
  panel.style.left = left + 'px';
  panel.style.width = width + 'px';
  panel.style.maxHeight = 'none';
  const height = panel.offsetHeight;
  let belowStart = rect.bottom + GAP, belowEnd = innerHeight - INSET;
  let aboveStart = INSET, aboveEnd = rect.top - GAP;
  if (clearance && left < clearance.right && left + width > clearance.left) {
    if (belowStart >= clearance.top && belowStart < clearance.bottom) belowStart = clearance.bottom;
    else if (belowStart < clearance.top) belowEnd = Math.min(belowEnd, clearance.top);
    if (aboveEnd > clearance.top && aboveEnd <= clearance.bottom) aboveEnd = clearance.top;
    else if (aboveEnd > clearance.bottom) aboveStart = Math.max(aboveStart, clearance.bottom);
  }
  const below = Math.max(0, belowEnd - belowStart);
  const above = Math.max(0, aboveEnd - aboveStart);
  const under = side ? side === 'below' : height <= below || (height > above && below >= above);
  const top = under ? belowStart : aboveEnd - Math.min(height, above);
  panel.style.top = Math.max(INSET, top) + 'px';
  panel.style.maxHeight = (under ? below : Math.max(0, aboveEnd - Math.max(INSET, top))) + 'px';
}

function onViewport(update, options) {
  let frame;
  const schedule = event => {
    if (event.type === 'scroll' && event.target.closest?.('.reference-overlay,.reference-full,.tip-content')) return;
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; update(); });
  };
  window.addEventListener('resize', schedule, options);
  window.addEventListener('scroll', schedule, { ...options, capture: true });
  return () => cancelAnimationFrame(frame);
}

const overlayNode = (tag, className, text) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
};
const overlayButton = (glyph, label) => {
  const button = overlayNode('button', 'reference-icon-button', glyph);
  button.type = 'button';
  button.setAttribute('aria-label', label);
  return button;
};
const visibleInViewport = rect => rect.bottom > INSET && rect.top < innerHeight - INSET;
const typing = event => event.ctrlKey || event.metaKey || event.altKey ||
  Boolean(event.target.closest?.('input,select,textarea,[contenteditable]'));

function cloneWithPerkIcons(node) {
  const clone = node.cloneNode(true);
  const images = clone.matches('.clarity-perk-icon') ? [clone] : clone.querySelectorAll('.clarity-perk-icon');
  for (const image of images) image.addEventListener('error', () => image.remove(), { once: true });
  return clone;
}

function copyHeaderIcon(header, source) {
  header.querySelector('.clarity-perk-icon')?.remove();
  const icon = source?.querySelector(':scope > .clarity-header > .clarity-perk-icon');
  if (icon) header.prepend(cloneWithPerkIcons(icon));
}

function makeOverlay() {
  const panel = overlayNode('div', 'reference-overlay');
  const header = overlayNode('div', 'reference-overlay-header clarity-header');
  const title = overlayNode('strong');
  const type = overlayNode('span', 'clarity-header-type');
  const copy = overlayNode('div', 'clarity-header-copy');
  copy.append(title, type);
  type.hidden = true;
  const close = overlayButton('×', 'Close details');
  const content = overlayNode('div', 'reference-overlay-content');
  header.append(copy, close);
  panel.append(header, content);
  panel.hidden = true;
  return { panel, header, title, type, close, content };
}

/**
 * References are summoned, never opened by the tooltip: each tag opens its own panel, and Show all
 * (or the key on desktop) opens every one. Panels sit beside the tooltip, away from the perk, or on
 * its far edge sharing the room; with expand they open in place under their row.
 */
export function interactiveReferences(tip, group, bodies, { touchDemo = false, managed = false, expand = false, key = 'e' } = {}) {
  const tags = [...group.querySelectorAll('button.clarity-reference-name')];
  if (!tags.length) return () => {};
  const abort = new AbortController(), options = { signal: abort.signal };
  const area = managed ? tip.parentElement : tip;
  const host = overlayNode('div', 'reference-overlay reference-panels');
  host.id = (group.id || tip.id) + '-panels';
  host.hidden = true;
  const after = new Map();
  const panels = bodies.map((body, n) => {
    const panel = overlayNode('div', 'reference-panel');
    panel.id = host.id + '-' + n;
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', tags[n].textContent);
    const close = overlayButton('×', 'Close ' + tags[n].textContent);
    close.onclick = () => { toggle(n, false); tags[n].focus({ preventScroll: true }); };
    body.querySelector('.clarity-header')?.append(close);
    panel.append(body);
    panel.hidden = true;
    tags[n].setAttribute('aria-expanded', 'false');
    tags[n].setAttribute('aria-controls', panel.id);
    if (expand) {
      const row = tags[n].closest('ul') || group;
      (after.get(row) || row).after(panel);
      after.set(row, panel);
    } else host.append(panel);
    return panel;
  });
  if (!expand) tip.append(host);
  let all, allLabel, allItem;
  if (tags.length > 1) {
    all = overlayNode('button', 'reference-all');
    all.type = 'button';
    all.setAttribute('aria-pressed', 'false');
    allLabel = overlayNode('span', null, 'Show all');
    all.append(allLabel);
    if (!touchDemo) all.append(overlayNode('kbd', null, key.toUpperCase()));
    all.onclick = () => setAll(open.size !== tags.length);
    // One control after the first group's tags, at the end of their line.
    const first = group.querySelector('ul');
    if (first) {
      allItem = overlayNode('li', 'reference-all-item');
      allItem.append(all);
      first.append(allItem);
    } else group.append(all);
  }
  const open = new Set();
  let lastPointer;

  function sync() {
    tags.forEach((tag, n) => {
      tag.setAttribute('aria-expanded', String(open.has(n)));
      panels[n].hidden = !open.has(n);
    });
    if (all) {
      const every = open.size === tags.length;
      allLabel.textContent = every ? 'Hide all' : 'Show all';
      all.setAttribute('aria-pressed', String(every));
    }
    if (expand) { tip.dispatchEvent(new Event('clarity-expansion-change', { bubbles: true })); return; }
    host.hidden = !open.size;
    if (managed) tip.dispatchEvent(new Event('perk-reposition'));
    else layout();
  }
  function reveal(n) {
    const scroller = expand ? tip.querySelector('.tip-content') : host;
    const panel = panels[n].getBoundingClientRect(), view = scroller?.getBoundingClientRect();
    if (!view) return;
    if (panel.bottom > view.bottom) scroller.scrollTop += Math.min(panel.top - view.top, panel.bottom - view.bottom);
    else if (panel.top < view.top) scroller.scrollTop -= view.top - panel.top;
  }
  function toggle(n, value = !open.has(n)) {
    if (value) open.add(n); else open.delete(n);
    // Opening or closing a panel closes an open note in the same tooltip.
    tip.dispatchEvent(new Event('reference-overlay-open'));
    sync();
    if (value) reveal(n);
  }
  function setAll(value) {
    tags.forEach((_, n) => { if (value) open.add(n); else open.delete(n); });
    // Opening or closing a panel closes an open note in the same tooltip.
    tip.dispatchEvent(new Event('reference-overlay-open'));
    sync();
  }
  // A fade on the last edge says the panel column scrolls.
  const more = () => host.classList.toggle('reference-more', host.scrollTop + host.clientHeight < host.scrollHeight - 1);
  host.addEventListener('scroll', more, options);
  function layout() {
    place();
    if (!host.hidden) more();
  }
  function place() {
    if (expand) return;
    const rect = tip.getBoundingClientRect();
    // Panels follow their tooltip out of view and come back with it.
    host.hidden = !open.size || !visibleInViewport(rect);
    if (host.hidden) return;
    const side = managed ? tip.dataset.column : flyoutSide(rect);
    if (side) {
      host.dataset.side = side;
      placeFlyout(host, rect, side);
      return;
    }
    // No side room: attach to the edge away from the perk. The panels take up to half the room;
    // the tooltip text scrolls in the rest while its header and reference line stay in view.
    const where = managed ? (tip.dataset.where === 'above' ? 'above' : 'below')
      : innerHeight - rect.bottom >= rect.top ? 'below' : 'above';
    host.dataset.side = where;
    if (!managed) { placeAnchor(host, rect, rect.width, where); return; }
    host.style.left = rect.left + 'px';
    host.style.width = rect.width + 'px';
    host.style.maxHeight = 'none';
    const natural = host.scrollHeight;
    const body = tip.querySelector(':scope > .tip-content'), fixed = fixedHeight(tip);
    const full = fixed + (body?.scrollHeight ?? 0);
    const room = where === 'below' ? innerHeight - INSET - rect.top : rect.bottom - INSET;
    // The tooltip keeps at least four lines of its text readable, below the game's own text if that
    // is open; the panels scroll in the rest.
    const lineHeight = parseFloat(getComputedStyle(body ?? tip).lineHeight) || 18;
    const pad = body ? parseFloat(getComputedStyle(body).paddingTop) + parseFloat(getComputedStyle(body).paddingBottom) : 0;
    const original = body?.querySelector('.clarity-original')?.offsetHeight ?? 0;
    const readable = fixed + Math.min(body?.scrollHeight ?? 0, original + 4 * lineHeight + pad);
    const share = Math.max(0, Math.min(natural, Math.max(room / 2, room - full - GAP), room - GAP - readable));
    const cap = Math.max(0, Math.min(full, room - GAP - share));
    tip.style.maxHeight = cap + 'px';
    if (where === 'above') tip.style.top = rect.bottom - cap + 'px';
    host.style.top = (where === 'below' ? rect.top + cap + GAP : rect.bottom - cap - GAP - share) + 'px';
    host.style.maxHeight = share + 'px';
  }
  const mark = (n, on) => {
    tags[n].classList.toggle('reference-current', on);
    panels[n].classList.toggle('reference-current', on);
  };
  tags.forEach((tag, n) => {
    tag.addEventListener('pointerenter', () => mark(n, true), options);
    tag.addEventListener('pointerleave', () => mark(n, document.activeElement === tag), options);
    tag.addEventListener('focus', () => mark(n, true), options);
    tag.addEventListener('blur', () => mark(n, false), options);
    tag.addEventListener('click', () => toggle(n), options);
    panels[n].addEventListener('pointerenter', () => mark(n, true), options);
    panels[n].addEventListener('pointerleave', () => mark(n, false), options);
  });
  document.addEventListener('keydown', event => {
    if (event.key.toLowerCase() !== key || event.repeat || typing(event)) return;
    if (tip.hidden || !(area.matches(':hover') || area.contains(document.activeElement))) return;
    event.preventDefault();
    setAll(open.size !== tags.length);
  }, options);
  // Esc closes the panels first, then (from the host) the tooltip.
  const escape = event => {
    if (!open.size || event.defaultPrevented ||
        tip.querySelector('.clarity-popover:not([hidden]),.reference-detail:not([hidden])')) return false;
    event.preventDefault();
    const inside = panels.findIndex(panel => panel.contains(document.activeElement));
    setAll(false);
    if (inside >= 0) tags[inside].focus({ preventScroll: true });
    return true;
  };
  if (managed) tip.addEventListener('perk-escape', escape, options);
  else tip.addEventListener('keydown', event => { if (event.key === 'Escape' && escape(event)) event.stopPropagation(); }, options);
  tip.addEventListener('pointerdown', event => { lastPointer = event; }, options);
  tip.addEventListener('click', event => {
    if (!event.detail || !touchInput(event.pointerType ? event : lastPointer, touchDemo) ||
        event.target.closest('a,button,.clarity-note,input,select,textarea,.reference-panel')) return;
    // Touch: give unclaimed points to the nearest tag within its 36 px band, including wrapped rows.
    let target, nearest = Infinity;
    for (const tag of tags) {
      const rect = tag.getBoundingClientRect();
      if (!rect.width || event.clientX < rect.left || event.clientX > rect.right) continue;
      const distance = Math.max(rect.top - event.clientY, event.clientY - rect.bottom, 0);
      if (distance <= Math.max(0, (36 - rect.height) / 2) && distance < nearest) { target = tag; nearest = distance; }
    }
    target?.click();
  }, options);
  if (!managed) document.addEventListener('pointerdown', event => {
    if (open.size && touchInput(event, touchDemo) && !area.contains(event.target)) setAll(false);
  }, options);
  tip.addEventListener('perk-position', layout, options);
  if (!managed) tip.addEventListener('clarity-expansion-change', layout, options);
  tip.addEventListener('perk-close', () => { open.clear(); tags.forEach((_, n) => mark(n, false)); sync(); }, options);
  const stopViewport = managed ? () => {} : onViewport(layout, options);
  return () => { stopViewport(); abort.abort(); host.remove(); panels.forEach(panel => panel.remove()); all?.remove(); allItem?.remove(); };
}

/** Clicked or tapped notes and links use one panel at their word. Link navigation requires a second activation. */
export function anchoredDetails(host, details, { touchDemo = false } = {}) {
  const abort = new AbortController(), options = { signal: abort.signal };
  const { panel, header, title, type, close, content } = makeOverlay();
  panel.classList.add('reference-touch', 'reference-detail');
  panel.id = host.id + '-detail-popup';
  panel.setAttribute('role', 'region');
  host.append(panel);
  const lines = host.matches('.clarity-tooltip') ? host : host.querySelector('.clarity-tooltip');
  const terms = lines.querySelectorAll('[data-clarity-detail]');
  let opener, pointer, at;
  function dismiss(restore = false) {
    const prior = opener;
    opener = undefined;
    panel.hidden = true;
    prior?.setAttribute('aria-expanded', 'false');
    if (restore) prior?.focus({ preventScroll: true });
  }
  function place() {
    if (!opener) return;
    if (opener.matches('a')) {
      const rect = opener.getBoundingClientRect();
      const clip = opener.closest('.tip-content')?.getBoundingClientRect();
      if (visibleInViewport(rect) && (!clip || (rect.bottom > clip.top && rect.top < clip.bottom))) {
        placeAnchor(panel, rect, 420, undefined, perkPopoverClearance(host));
        return;
      }
    } else if (placeNote(panel, opener, at)) return;
    dismiss(panel.contains(document.activeElement));
  }
  host.addEventListener('pointerdown', event => { pointer = event; }, options);
  terms.forEach(term => {
    if (!term.matches('.clarity-note,a')) return;
    term.addEventListener('click', event => {
      const touch = touchDemo || (event.detail > 0 && touchInput(event.pointerType ? event : pointer));
      if (term.matches('a') && !touch) return;
      event.preventDefault();
      if (opener === term) { dismiss(true); return; }
      const detail = details.querySelector('[data-clarity-detail="' + term.dataset.clarityDetail + '"]');
      if (!detail) return;
      dismiss();
      opener = term;
      // A mouse click opens the note at the pointer; a tap or a key, at the word.
      at = event.detail && !touch ? notePoint(term, event.clientX, event.clientY) : undefined;
      const body = detail.cloneNode(true);
      body.querySelector('strong')?.remove();
      title.textContent = term.textContent;
      copyHeaderIcon(header, host);
      type.textContent = host.querySelector(':scope > .clarity-header .clarity-header-type')?.textContent || '';
      type.hidden = !type.textContent;
      panel.setAttribute('aria-label', title.textContent);
      content.replaceChildren(...body.childNodes);
      const link = content.querySelector('a');
      if (term.matches('a') && link) { link.textContent = 'Open link (' + term.href + ')'; link.target = '_blank'; }
      term.setAttribute('aria-controls', panel.id);
      term.setAttribute('aria-expanded', 'true');
      panel.hidden = false;
      place();
      if (opener) close.focus({ preventScroll: true });
    }, options);
  });
  close.onclick = () => dismiss(true);
  host.addEventListener('perk-close', () => dismiss(), options);
  host.addEventListener('reference-overlay-open', () => dismiss(panel.contains(document.activeElement)), options);
  host.addEventListener('perk-position', place, options);
  host.addEventListener('perk-escape', event => {
    if (opener && !event.defaultPrevented) { event.preventDefault(); dismiss(true); }
  }, options);
  host.querySelector('.tip-content')?.addEventListener('scroll', place, options);
  host.addEventListener('keydown', event => {
    if (event.key === 'Escape' && opener) { event.stopPropagation(); dismiss(true); }
  }, options);
  document.addEventListener('pointerdown', event => {
    if (opener && !panel.contains(event.target) && !opener.contains(event.target)) dismiss();
  }, options);
  const stopViewport = onViewport(place, options);
  return () => { stopViewport(); dismiss(); abort.abort(); panel.remove(); };
}

/**
 * Hold the key for footnotes and both reference groups: read-only panels beside the tooltip where
 * they fit, otherwise written out inside it. The tags stay; each group appears once.
 */
export function holdReferences(host, tip, panel, expandedReferences, showNotes = () => {}, key = 'e') {
  const column = overlayNode('div', 'reference-overlay reference-panels reference-static-flyout');
  tip.append(column);
  column.hidden = true;
  const abort = new AbortController(), options = { signal: abort.signal };
  const tags = tip.querySelectorAll('.reference-footer .clarity-reference-name');
  const footer = tip.querySelector('.reference-footer');
  for (const entry of expandedReferences?.querySelectorAll('.clarity-reference') ?? []) {
    const block = overlayNode('div', 'reference-panel');
    block.append(cloneWithPerkIcons(entry));
    column.append(block);
  }
  const update = () => {
    const rect = tip.getBoundingClientRect(), side = 'perkAnchored' in tip.dataset ? tip.dataset.column : flyoutSide(rect);
    column.hidden = panel.hidden || !column.childElementCount || !side || !visibleInViewport(rect);
    if (!column.hidden) {
      column.dataset.side = side;
      placeFlyout(column, rect, side);
      column.hidden = column.scrollHeight > innerHeight - 2 * INSET;
    }
    if (expandedReferences) expandedReferences.hidden = !column.hidden;
    // Written out inline, the entries replace the tags; in the column, the tags show as open.
    const inline = !panel.hidden && expandedReferences && !expandedReferences.hidden;
    const moved = footer && footer.hidden !== Boolean(inline);
    if (footer) footer.hidden = Boolean(inline);
    for (const tag of tags) tag.classList.toggle('reference-open', !panel.hidden && !column.hidden);
    // Details opened by a press-and-hold change the tooltip's height after it was placed.
    if (moved && !tip.hidden) tip.dispatchEvent(new Event('perk-reposition'));
  };
  const stopViewport = onViewport(update, options);
  const cleanup = holdDetails(host, panel, open => {
    showNotes(open);
    update();
    tip.dispatchEvent(new Event('perk-reposition'));
  }, () => !tip.hidden, key);
  tip.addEventListener('perk-position', update, options);
  tip.addEventListener('perk-close', () => {
    panel.hidden = true;
    showNotes(false);
    update();
  }, options);
  return () => { cleanup(); stopViewport(); abort.abort(); column.remove(); };
}

/** Open an in-place readout, or a modal when the expanded tooltip is taller than the viewport. */
export function touchReadout(trigger, tip, panel, { long = false, managed = false } = {}) {
  const abort = new AbortController(), options = { signal: abort.signal };
  const dialog = overlayNode('dialog', 'reference-full');
  const header = cloneWithPerkIcons(tip.querySelector('.clarity-header'));
  header.classList.add('reference-overlay-header');
  const close = overlayButton('×', 'Close details');
  const body = overlayNode('div', 'reference-full-content');
  const footer = tip.querySelector('.reference-footer');
  const title = header.querySelector('strong');
  dialog.id = panel.id + '-fullscreen';
  dialog.dataset.perkReadout = tip.id;
  dialog.setAttribute('aria-label', title.textContent);
  // Esc and Back close it; a backdrop tap closes it below, never the release of the press that opened it.
  dialog.setAttribute('closedby', 'closerequest');
  header.append(close);
  dialog.append(header, body);
  document.body.append(dialog);
  let timer, start, pressType;
  function expanded(value) {
    if (!managed) trigger.setAttribute('aria-expanded', String(value));
  }
  function reset() {
    panel.hidden = true;
    panel.dispatchEvent(new Event('perk-readout-reset'));
    if (footer) footer.hidden = false;
    expanded(false);
    if (!managed) trigger.setAttribute('aria-controls', panel.id);
    else tip.dispatchEvent(new Event('perk-reposition'));
  }
  function open() {
    if (dialog.open || !panel.hidden) return;
    // The readout writes both reference groups out, so the tags step aside.
    if (footer) footer.hidden = true;
    panel.hidden = false;
    expanded(true);
    const content = tip.querySelector('.tip-content');
    // In place only when the whole tooltip then shows without an inner scrollbar in the room it has.
    if (managed) tip.dispatchEvent(new Event('perk-reposition'));
    const fits = managed && !tip.hidden ? content.scrollHeight <= content.clientHeight + 1
      : content.scrollHeight + fixedHeight(tip) <= innerHeight - 2 * INSET;
    if (fits) return;
    const lines = tip.querySelector('.clarity-tooltip');
    const original = tip.querySelector('.clarity-original:not([hidden])');
    dialog.querySelector(':scope > .clarity-credit')?.remove();
    const credit = tip.querySelector(':scope > .clarity-credit');
    if (credit) dialog.append(credit.cloneNode(true));
    body.replaceChildren(...(original ? [original.cloneNode(true)] : []), lines.cloneNode(true), ...[...panel.children].map(cloneWithPerkIcons));
    panel.hidden = true;
    if (footer) footer.hidden = false;
    if (managed) tip.dispatchEvent(new Event('perk-reposition'));
    if (!managed) trigger.setAttribute('aria-controls', dialog.id);
    dialog.showModal();
    close.focus();
  }
  function dismiss() {
    if (dialog.open) {
      // The pointer can enter an underlying perk as soon as the modal is removed.
      if (managed) pausePerkHover();
      dialog.close();
    }
    reset();
  }
  function cancel() { clearTimeout(timer); start = undefined; trigger.classList.remove('perk-pressing'); }
  function toggle() { if (panel.hidden && !dialog.open) open(); else dismiss(); }
  reset();
  if (long) {
    // The ring around the perk fills over the 500 ms press (it steps with reduced motion).
    trigger.addEventListener('pointerdown', event => {
      pressType = event.pointerType;
      if (event.button !== 0) return;
      cancel();
      start = { x: event.clientX, y: event.clientY };
      trigger.classList.add('perk-pressing');
      timer = setTimeout(() => {
        trigger.classList.remove('perk-pressing');
        if (managed) trigger.dispatchEvent(new Event('perk-long-press'));
        else toggle();
      }, 500);
    }, options);
    trigger.addEventListener('pointermove', event => {
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) cancel();
    }, options);
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) trigger.addEventListener(type, cancel, options);
    // The browser's own long-press menu stays away from a touch or pen press and an open readout;
    // a right-click with a mouse keeps its menu.
    trigger.addEventListener('contextmenu', event => {
      if ((event.pointerType || pressType) !== 'mouse' && (start || !panel.hidden || dialog.open)) event.preventDefault();
    }, options);
    if (!managed) trigger.addEventListener('click', event => { if (event.detail === 0) toggle(); }, options);
  } else if (!managed) trigger.addEventListener('click', toggle, options);
  // A tap on the open perk shows the details, and the next closes the tooltip. A click or a key
  // (keep) hides them again and keeps the tooltip; a press-and-hold (hold) leaves them open.
  tip.addEventListener('perk-retap', event => {
    const { keep = false, hold = false } = event.detail ?? {};
    if (panel.hidden && !dialog.open) open();
    else if (keep) dismiss();
    else if (!hold) tip.dispatchEvent(new Event('perk-dismiss'));
  }, options);
  // Esc closes details shown in the tooltip before the tooltip itself.
  tip.addEventListener('perk-escape', event => {
    if (!panel.hidden && !event.defaultPrevented) { event.preventDefault(); dismiss(); }
  }, options);
  tip.addEventListener('perk-close', dismiss, options);
  trigger.addEventListener('keydown', event => { if (event.key === 'Escape') dismiss(); }, options);
  close.onclick = dismiss;
  if (managed) dialog.addEventListener('cancel', pausePerkHover, options);
  let backdropPress = false;
  dialog.addEventListener('pointerdown', event => { backdropPress = event.target === dialog; }, options);
  dialog.addEventListener('click', event => {
    if (backdropPress && event.target === dialog) dismiss();
    backdropPress = false;
  }, options);
  dialog.addEventListener('close', () => { reset(); trigger.focus({ preventScroll: true }); }, options);
  return () => { cancel(); abort.abort(); dismiss(); dialog.remove(); };
}

/** Hovering a footnote marker or its footnote marks both. */
export function markFootnotes(root) {
  const abort = new AbortController(), options = { signal: abort.signal };
  let marked = [];
  // Keyboard users reach both sides too: each marked term and each footnote takes focus.
  const stops = [
    ...[...root.querySelectorAll('.clarity-marker')].map(marker => marker.closest('[data-clarity-detail]')),
    ...root.querySelectorAll('.clarity-details li[data-clarity-detail]'),
  ].filter(node => node && !node.matches('a,button') && !node.hasAttribute('tabindex'));
  stops.forEach(node => { node.tabIndex = 0; });
  const set = target => {
    marked.forEach(node => node.classList.remove('clarity-marked'));
    const n = target?.closest?.('[data-clarity-detail]')?.dataset.clarityDetail;
    const scope = target?.closest?.('.tip,.reference-full-content,.snapshot') || root;
    // Each written reference numbers its own notes, so stay within the tooltip or reference hovered.
    const owner = target?.closest?.('.clarity-reference') ?? null;
    marked = n ? [...scope.querySelectorAll('[data-clarity-detail="' + n + '"]')]
      .filter(node => node.closest('.clarity-reference') === owner) : [];
    marked.forEach(node => node.classList.add('clarity-marked'));
  };
  root.addEventListener('pointerover', event => set(event.target), options);
  root.addEventListener('pointerout', event => { if (!root.contains(event.relatedTarget)) set(null); }, options);
  root.addEventListener('focusin', event => set(event.target), options);
  root.addEventListener('focusout', () => set(null), options);
  return () => { set(null); abort.abort(); stops.forEach(node => node.removeAttribute('tabindex')); };
}
`;
