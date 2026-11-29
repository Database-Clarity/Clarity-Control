import { notePlacementSource } from './note-placement.js';

/** Host interactions packaged into the copyable, dependency-free display examples module. */
export const overlaySource =
  notePlacementSource +
  String.raw`
const GAP = 4, INSET = 8, COLUMN_WIDTH = 320;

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
  const count = overlayNode('span', 'reference-count');
  const prev = overlayButton('‹', 'Previous reference');
  const next = overlayButton('›', 'Next reference');
  const close = overlayButton('×', 'Close details');
  const content = overlayNode('div', 'reference-overlay-content');
  header.append(copy, count, prev, next, close);
  panel.append(header, content);
  panel.hidden = true;
  return { panel, header, title, type, count, prev, next, close, content };
}

/** Use a flyout beside the host where it fits, otherwise step through or tap individual names. */
export function interactiveReferences(tip, group, bodies, { touchDemo = false, managed = false, onDemand = false } = {}) {
  const buttons = [...group.querySelectorAll('button.clarity-reference-name')];
  if (!buttons.length) return () => {};
  const abort = new AbortController(), options = { signal: abort.signal };
  const { panel, header, title, type, count, prev, next, close, content } = makeOverlay();
  const column = overlayNode('div', 'reference-overlay reference-flyout');
  column.id = group.id + '-column'; column.hidden = true;
  panel.id = group.id + '-overlay';
  title.id = panel.id + '-title';
  panel.setAttribute('aria-labelledby', title.id);
  const names = buttons.map(button => button.textContent);
  const entryBodies = bodies.map(body => body.querySelector('.clarity-tooltip'));
  column.append(...bodies);
  tip.append(column, panel);
  let source = null, index = 0, mode, lastPointer, anchor, hideTimer;
  let skipFocus = false, geometry, highlighted = false, perkTouch = false;

  function mark(nextIndex, highlight = true, scroll = true) {
    index = nextIndex;
    highlighted = highlight;
    buttons.forEach((button, n) => {
      const current = highlight && n === index;
      button.classList.toggle('reference-current', current);
      bodies[n].classList.toggle('reference-current', current);
      button.setAttribute('aria-expanded', String(mode === 'flyout' || current && !!mode));
    });
    if (scroll && highlight && mode === 'flyout') {
      const block = bodies[index].getBoundingClientRect(), view = column.getBoundingClientRect();
      if (block.top < view.top) column.scrollTop -= view.top - block.top;
      else if (block.bottom > view.bottom) column.scrollTop += Math.min(block.top - view.top, block.bottom - view.bottom);
    }
  }
  function showEntry() {
    title.textContent = names[index];
    copyHeaderIcon(header, bodies[index]);
    type.textContent = bodies[index].querySelector('.clarity-header-type')?.textContent || '';
    type.hidden = !type.textContent;
    count.textContent = (index + 1) + ' of ' + buttons.length;
    content.replaceChildren(entryBodies[index].cloneNode(true));
    content.scrollTop = 0;
  }
  function refresh() {
    if (!source) return;
    const rect = tip.getBoundingClientRect();
    if (!visibleInViewport(rect)) { hide(); return; }
    const side = onDemand ? null : managed ? tip.dataset.column : flyoutSide(rect);
    if (!onDemand && !side && 'relatedOpen' in tip.dataset && source === 'perk') { hide(); return; }
    const touch = managed ? perkTouch : touchInput(lastPointer, touchDemo);
    const nextMode = side ? 'flyout' : touch ? (anchor ? 'touch' : undefined) : 'step';
    if (!nextMode) { hide(); return; }
    const changed = mode !== nextMode;
    mode = nextMode;
    if (onDemand) tip.dataset.relatedOpen = '';
    panel.hidden = mode === 'flyout';
    column.hidden = mode !== 'flyout';
    const controls = mode === 'flyout' ? column.id : panel.id;
    buttons.forEach(button => button.setAttribute('aria-controls', controls));
    if (mode === 'flyout') {
      placeFlyout(column, rect, side);
      mark(index, highlighted, changed);
      return;
    }
    panel.classList.toggle('reference-touch', mode === 'touch');
    panel.setAttribute('role', mode === 'touch' ? 'region' : 'group');
    prev.hidden = next.hidden = count.hidden = buttons.length < 2;
    close.hidden = mode !== 'touch';
    prev.tabIndex = next.tabIndex = mode === 'touch' ? 0 : -1;
    if (changed) showEntry();
    mark(index);
    const target = mode === 'touch' ? anchor.getBoundingClientRect() : rect;
    if (mode === 'touch' && !visibleInViewport(target)) { hide(); return; }
    const nextGeometry = [mode, target.x, target.y, target.width, target.height, innerWidth, innerHeight].join('/');
    if (nextGeometry !== geometry) {
      const forced = managed && mode === 'step' && !onDemand
        ? (tip.dataset.where === 'above' ? 'above' : 'below') : undefined;
      const clearance = managed && (mode === 'touch' || onDemand) ? perkPopoverClearance(tip) : undefined;
      placeAnchor(panel, target, mode === 'touch' ? 420 : rect.width, forced, clearance);
      if (onDemand && mode === 'step' && content.clientHeight < Math.min(content.scrollHeight, 36)) {
        // A tall tooltip can leave too little room on either edge. Anchor to the active
        // name instead, still aligned with the tooltip and clear of the marked perk.
        const name = buttons[index].getBoundingClientRect();
        placeAnchor(panel, { left: target.left, top: name.top, bottom: name.bottom }, rect.width, undefined, clearance);
      }
      geometry = nextGeometry;
    }
  }
  function hide({ restore = false } = {}) {
    clearTimeout(hideTimer);
    const opener = anchor ?? buttons[index];
    source = anchor = mode = geometry = undefined;
    panel.hidden = column.hidden = true;
    if (onDemand) delete tip.dataset.relatedOpen;
    buttons.forEach(button => button.removeAttribute('aria-controls'));
    mark(0, false);
    if (restore) {
      skipFocus = true;
      opener.focus({ preventScroll: true });
      skipFocus = false;
    }
  }
  function activate(kind, event) {
    clearTimeout(hideTimer);
    if (event?.pointerType) lastPointer = event;
    source = kind;
    if (onDemand) tip.dataset.relatedOpen = '';
    tip.dispatchEvent(new CustomEvent('reference-group-open', { detail: group.id }));
    refresh();
  }
  function choose(n) {
    mark(n);
    if (mode === 'step' || mode === 'touch') {
      showEntry();
      if (mode === 'step') { geometry = undefined; refresh(); }
    }
  }

  buttons.forEach((button, n) => {
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('pointerenter', event => {
      if (!touchInput(event, touchDemo)) { activate('pointer', event); choose(n); }
    }, options);
    button.addEventListener('focus', () => {
      if (!skipFocus && !anchor && !touchInput(lastPointer, touchDemo)) {
        activate('focus');
        choose(n);
      }
    }, options);
    button.addEventListener('click', event => {
      if (!touchInput(lastPointer, touchDemo) && !touchInput(event, touchDemo)) {
        activate('focus'); choose(n); return;
      }
      if (managed && mode === 'flyout') { mark(n); return; }
      if (anchor === button) { hide({ restore: true }); return; }
      tip.dispatchEvent(new Event('reference-overlay-open'));
      anchor = button;
      index = n; highlighted = true; geometry = undefined; mode = undefined;
      activate('tap', event);
      if (mode === 'touch') close.focus({ preventScroll: true });
    }, options);
  });
  tip.addEventListener('pointerenter', event => {
    clearTimeout(hideTimer);
    if (!managed && !onDemand && !touchInput(event, touchDemo)) activate('pointer', event);
  }, options);
  tip.addEventListener('pointerdown', event => { lastPointer = event; }, options);
  tip.addEventListener('click', event => {
    if (!event.detail || !touchInput(event.pointerType ? event : lastPointer, touchDemo) ||
        event.target.closest('a,button,input,select,textarea,.reference-overlay')) return;
    // The compact inline buttons own their visible boxes. Give unclaimed points
    // to the nearest name within its 36 px touch band, including wrapped rows.
    let target, nearest = Infinity;
    for (const name of tip.querySelectorAll('button.clarity-reference-name')) {
      const rect = name.getBoundingClientRect();
      const scroller = name.closest('.tip-content');
      if (scroller) {
        const bounds = scroller.getBoundingClientRect();
        const top = bounds.top + scroller.clientTop;
        const left = bounds.left + scroller.clientLeft;
        const bottom = top + scroller.clientHeight;
        const right = left + scroller.clientWidth;
        if (rect.bottom <= top || rect.top >= bottom || rect.right <= left || rect.left >= right) continue;
      }
      if (event.clientX < rect.left || event.clientX > rect.right) continue;
      const distance = Math.max(rect.top - event.clientY, event.clientY - rect.bottom, 0);
      if (distance <= Math.max(0, (36 - rect.height) / 2) && distance < nearest) {
        target = name;
        nearest = distance;
      }
    }
    if (buttons.includes(target)) target.click();
  }, options);
  tip.addEventListener('pointerleave', () => {
    if (!managed && source === 'pointer' && !tip.contains(document.activeElement)) {
      hideTimer = setTimeout(() => hide(), 120);
    }
  }, options);
  tip.addEventListener('focusin', () => {
    clearTimeout(hideTimer);
    if (!managed && !onDemand && !mode && !skipFocus && !touchInput(lastPointer, touchDemo)) activate('focus');
  }, options);
  tip.addEventListener('focusout', event => {
    if (!managed && source !== 'tap' && !tip.contains(event.relatedTarget) && !tip.matches(':hover')) hide();
  }, options);
  tip.addEventListener('keydown', event => {
    if (event.key === 'Escape' && mode) {
      event.stopPropagation(); hide({ restore: panel.contains(document.activeElement) || column.contains(document.activeElement) });
    }
  }, options);
  document.addEventListener('keydown', event => {
    if (event.key === 'Tab') lastPointer = undefined;
  }, { ...options, capture: true });
  tip.addEventListener('reference-detail-open', () => { if (mode !== 'flyout') hide(); }, options);
  tip.addEventListener('reference-group-open', event => {
    if (event.detail !== group.id && mode !== 'flyout') hide();
  }, options);
  tip.addEventListener('perk-position', event => {
    perkTouch = event.detail.touch || touchDemo;
    if (!onDemand) source ||= 'perk';
    refresh();
  }, options);
  if (onDemand) {
    for (const area of [group, panel]) {
      area.addEventListener('pointerenter', () => clearTimeout(hideTimer), options);
      area.addEventListener('pointerleave', () => {
        if (source === 'pointer' && !group.contains(document.activeElement) && !panel.contains(document.activeElement)) {
          hideTimer = setTimeout(() => hide(), 120);
        }
      }, options);
      area.addEventListener('focusout', event => {
        if (source !== 'tap' && !group.contains(event.relatedTarget) && !panel.contains(event.relatedTarget)) hide();
      }, options);
    }
  }
  tip.addEventListener('perk-close', () => hide(), options);
  document.addEventListener('pointerdown', event => {
    if (source === 'tap' && !panel.contains(event.target) && !group.contains(event.target) &&
        !column.contains(event.target)) hide();
  }, options);
  const step = delta => {
    choose((index + delta + buttons.length) % buttons.length);
    if (mode === 'step') buttons[index].focus({ preventScroll: true });
  };
  prev.onclick = () => step(-1);
  next.onclick = () => step(1);
  close.onclick = () => hide({ restore: true });
  header.classList.add('reference-step-header');
  const stopViewport = onViewport(refresh, options);
  return () => { stopViewport(); hide(); abort.abort(); panel.remove(); column.remove(); };
}

/** Touch notes and links use one anchored panel. Link navigation requires a second activation. */
export function anchoredDetails(host, details, { touchDemo = false } = {}) {
  const abort = new AbortController(), options = { signal: abort.signal };
  const { panel, header, title, type, close, content, count, prev, next } = makeOverlay();
  panel.classList.add('reference-touch');
  panel.id = host.id + '-detail-popup';
  panel.setAttribute('role', 'region');
  count.hidden = prev.hidden = next.hidden = true;
  host.append(panel);
  const lines = host.matches('.clarity-tooltip') ? host : host.querySelector('.clarity-tooltip');
  const terms = lines.querySelectorAll('[data-clarity-detail]');
  let opener, pointer;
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
    } else if (placeNote(panel, opener, host)) return;
    dismiss(panel.contains(document.activeElement));
  }
  host.addEventListener('pointerdown', event => { pointer = event; }, options);
  terms.forEach(term => {
    if (!term.matches('button,a')) return;
    term.addEventListener('click', event => {
      if (term.matches('a') && !touchInput(pointer, touchDemo)) return;
      event.preventDefault();
      if (opener === term) { dismiss(true); return; }
      const detail = details.querySelector('[data-clarity-detail="' + term.dataset.clarityDetail + '"]');
      if (!detail) return;
      dismiss();
      host.dispatchEvent(new Event('reference-detail-open'));
      opener = term;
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
  host.addEventListener('reference-overlay-open', () => dismiss(), options);
  host.addEventListener('perk-close', () => dismiss(), options);
  host.addEventListener('perk-position', place, options);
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

/** Hold D for note details plus a non-interactive column where there is room. */
export function holdReferences(host, tip, panel, expandedReferences, showNotes = () => {}) {
  const column = overlayNode('div', 'reference-overlay reference-flyout reference-static-flyout');
  tip.append(column);
  column.hidden = true;
  const abort = new AbortController(), options = { signal: abort.signal };
  const idleNames = tip.querySelector('[data-reference-kind=keyContext]') ||
    [...tip.querySelectorAll('.clarity-references:not([data-reference-kind])')].find(group => !panel.contains(group));
  if (expandedReferences?.querySelector('.clarity-reference'))
    column.append(cloneWithPerkIcons(expandedReferences));
  const update = () => {
    const rect = tip.getBoundingClientRect(), side = 'perkAnchored' in tip.dataset ? tip.dataset.column : flyoutSide(rect);
    column.hidden = panel.hidden || !column.childElementCount || !side || !visibleInViewport(rect);
    if (!column.hidden) {
      placeFlyout(column, rect, side);
      column.hidden = column.scrollHeight > innerHeight - 2 * INSET;
    }
    if (expandedReferences) expandedReferences.hidden = !column.hidden;
    if (idleNames) idleNames.hidden = !panel.hidden;
  };
  const stopViewport = onViewport(update, options);
  const cleanup = holdDetails(host, panel, open => {
    showNotes(open);
    update();
    tip.dispatchEvent(new Event('perk-reposition'));
  }, () => !tip.hidden);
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
  const idleNames = tip.querySelector('[data-reference-kind=keyContext]') ||
    [...tip.querySelectorAll('.clarity-references:not([data-reference-kind])')].find(group => !panel.contains(group));
  const relatedNames = tip.querySelector('[data-reference-kind=related]');
  const title = header.querySelector('strong');
  dialog.id = panel.id + '-fullscreen';
  dialog.dataset.perkReadout = tip.id;
  dialog.setAttribute('aria-label', title.textContent);
  dialog.setAttribute('closedby', 'any');
  header.append(close);
  dialog.append(header, body);
  document.body.append(dialog);
  let timer, start;
  function expanded(value) {
    if (!managed) trigger.setAttribute('aria-expanded', String(value));
  }
  function reset() {
    panel.hidden = true;
    if (idleNames) idleNames.hidden = false;
    expanded(false);
    if (!managed) trigger.setAttribute('aria-controls', panel.id);
    else tip.dispatchEvent(new Event('perk-reposition'));
  }
  function open() {
    if (dialog.open || !panel.hidden) return;
    if (idleNames) idleNames.hidden = true;
    panel.hidden = false;
    expanded(true);
    const naturalHeight = tip.querySelector('.tip-content').scrollHeight +
      tip.querySelector('.clarity-header').offsetHeight;
    if (naturalHeight <= innerHeight - 2 * INSET) {
      if (managed) tip.dispatchEvent(new Event('perk-reposition'));
      return;
    }
    const lines = tip.querySelector('.clarity-tooltip');
    body.replaceChildren(lines.cloneNode(true), ...[...panel.children].map(cloneWithPerkIcons));
    if (relatedNames) {
      const names = relatedNames.cloneNode(true);
      names.removeAttribute('id');
      body.append(names);
    }
    panel.hidden = true;
    if (idleNames) idleNames.hidden = false;
    if (!managed) trigger.setAttribute('aria-controls', dialog.id);
    dialog.showModal();
    close.focus();
  }
  function dismiss() {
    if (dialog.open) dialog.close();
    reset();
  }
  function cancel() { clearTimeout(timer); start = undefined; }
  function toggle() { if (panel.hidden && !dialog.open) open(); else dismiss(); }
  reset();
  if (long) {
    trigger.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      cancel();
      start = { x: event.clientX, y: event.clientY };
      timer = setTimeout(() => {
        if (managed) trigger.dispatchEvent(new Event('perk-long-press'));
        else toggle();
      }, 500);
    }, options);
    trigger.addEventListener('pointermove', event => {
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) cancel();
    }, options);
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) trigger.addEventListener(type, cancel, options);
    trigger.addEventListener('contextmenu', event => { if (!panel.hidden || dialog.open) event.preventDefault(); }, options);
    if (!managed) trigger.addEventListener('click', event => { if (event.detail === 0) toggle(); }, options);
  } else if (!managed) trigger.addEventListener('click', toggle, options);
  tip.addEventListener('perk-retap', () => {
    if (panel.hidden && !dialog.open) open();
    else tip.dispatchEvent(new Event('perk-dismiss'));
  }, options);
  tip.addEventListener('perk-close', dismiss, options);
  trigger.addEventListener('keydown', event => { if (event.key === 'Escape') dismiss(); }, options);
  close.onclick = dismiss;
  let backdropPress = false;
  dialog.addEventListener('pointerdown', event => { backdropPress = event.target === dialog; }, options);
  dialog.addEventListener('click', event => {
    if (backdropPress && event.target === dialog) dismiss();
    backdropPress = false;
  }, options);
  dialog.addEventListener('close', () => { reset(); trigger.focus({ preventScroll: true }); }, options);
  return () => { cancel(); abort.abort(); dismiss(); dialog.remove(); };
}
`;
