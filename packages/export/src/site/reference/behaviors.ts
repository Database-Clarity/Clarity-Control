import { overlaySource } from './overlays.js';
import { perkOverlaySource } from './perk-overlay.js';

// These are host examples, not reference-renderer options. The page executes the same examples
// it offers for copying. Return a cleanup function before replacing a tooltip's content.
export const behaviorSource =
  String.raw`// SPDX-License-Identifier: MIT
export function holdDetails(host, panel, onChange = () => {}, canOpen = () => true, key = 'e') {
  const abort = new AbortController(), options = { signal: abort.signal };
  panel.hidden = true;
  // Releasing the key hides only what the key showed, not details opened another way.
  let held = false;
  const setOpen = open => {
    if (panel.hidden === !open) return;
    held = open;
    panel.hidden = !open;
    onChange(open);
  };
  document.addEventListener('keydown', event => {
    const context = host.contains(document.activeElement) || host.matches(':hover');
    if (!event.repeat && event.key.toLowerCase() === key && !event.ctrlKey && !event.metaKey && !event.altKey &&
        !event.target.closest?.('input,select,textarea,[contenteditable]') && context && canOpen()) setOpen(true);
  }, options);
  const hide = () => { if (held) setOpen(false); };
  panel.addEventListener('perk-readout-reset', () => { held = false; }, options);
  document.addEventListener('keyup', event => { if (event.key.toLowerCase() === key) hide(); }, options);
  window.addEventListener('blur', hide, options);
  host.addEventListener('focusout', event => { if (!host.matches(':hover')) hide(); }, options);
  host.addEventListener('pointerleave', () => { if (!host.contains(document.activeElement)) hide(); }, options);
  return () => { hide(); abort.abort(); };
}
/**
 * The last line of a tooltip: where the text comes from, and a button for the game's own text.
 * original is an element in the tooltip that starts hidden. Without interactive, the app shows or
 * hides it from its own settings.
 */
export function creditLine({ logo, href, original, interactive = true }) {
  const line = document.createElement('div');
  line.className = 'clarity-credit';
  const source = document.createElement(interactive ? 'a' : 'span');
  if (interactive) source.href = href;
  const image = document.createElement('img');
  image.src = logo; image.alt = '';
  source.append(image, 'Community text by Clarity');
  line.append(source);
  if (original && interactive) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Bungie’s text';
    button.setAttribute('aria-expanded', String(!original.hidden));
    button.onclick = () => {
      original.hidden = !original.hidden;
      button.setAttribute('aria-expanded', String(!original.hidden));
      if (!original.hidden) original.parentElement.scrollTop = 0;
      button.dispatchEvent(new Event('clarity-expansion-change', { bubbles: true }));
    };
    line.append(button);
  }
  return line;
}
// Older display helpers, kept in this module. The examples on this page do not use them.
export function sheetDetails(host, panel, dialog) {
  const abort = new AbortController(); let opener;
  host.addEventListener('click', event => {
    const term = event.target.closest('.clarity-note,.clarity-link');
    if (!term) return;
    event.preventDefault(); event.stopPropagation(); opener = term;
    const detail = panel.querySelector('[data-clarity-detail="' + term.dataset.clarityDetail + '"]');
    if (!detail) return;
    const content = detail.cloneNode(true);
    content.querySelector('strong')?.remove();
    dialog.querySelector('h3').textContent = term.textContent;
    const body = dialog.querySelector('[data-body]');
    body.replaceChildren(...content.childNodes);
    if (term.matches('a')) {
      const address = body.querySelector('a');
      address.textContent = term.href;
      const open = document.createElement('a');
      open.className = 'sheet-open-link'; open.textContent = 'Open link';
      open.href = term.href; open.target = '_blank'; open.rel = 'noreferrer';
      body.append(document.createElement('br'), open);
    }
    dialog.showModal();
  }, { capture: true, signal: abort.signal });
  dialog.addEventListener('close', () => opener?.focus(), { signal: abort.signal });
  return () => abort.abort();
}
export function tapAgain(trigger, panel) {
  // With the tooltip open, the next tap shows or hides details.
  panel.hidden = true; trigger.setAttribute('aria-expanded', 'false');
  const toggle = () => { panel.hidden = !panel.hidden; trigger.setAttribute('aria-expanded', String(!panel.hidden)); };
  trigger.addEventListener('click', toggle);
  return () => trigger.removeEventListener('click', toggle);
}
export function longPress(trigger, panel) {
  const abort = new AbortController(), options = { signal: abort.signal };
  let timer, start;
  panel.hidden = true; trigger.setAttribute('aria-expanded', 'false');
  const cancel = () => clearTimeout(timer);
  const open = () => { panel.hidden = false; trigger.setAttribute('aria-expanded', 'true'); };
  trigger.addEventListener('pointerdown', event => {
    cancel(); start = { x: event.clientX, y: event.clientY };
    timer = setTimeout(open, 500);
  }, options);
  trigger.addEventListener('pointermove', event => {
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) cancel();
  }, options);
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) trigger.addEventListener(type, cancel, options);
  trigger.addEventListener('contextmenu', event => { if (!panel.hidden) event.preventDefault(); }, options);
  trigger.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
    if (event.key === 'Escape') { panel.hidden = true; trigger.setAttribute('aria-expanded', 'false'); }
  }, options);
  return () => { cancel(); abort.abort(); };
}
` +
  overlaySource +
  perkOverlaySource;

export const pageSource = String.raw`
import { decode, details, referenceGroups, renderDom, renderDetails, renderHeader, renderPerkIcon, renderReference, renderReferences } from './clarity-tooltip.js';
import { creditLine, interactiveReferences, anchoredDetails, holdReferences, touchReadout, perkTooltip, markFootnotes } from './display-examples.js';
/* page helpers */
const $ = id => document.getElementById(id);
const read = id => JSON.parse($(id).textContent);
document.documentElement.classList.add('js');
// Each response can come from a different deployment or cache entry.
const decodePublished = file => decode(file, { source: 'published-reference' });
const showcase = decode(read('showcase-data'));
// The Feature showcase and a short published tooltip, chosen when the page was built.
const { tooltips, perks: samples, linkTags } = read('display-examples'), labels = read('reference-labels');
const [demoHash = '-1', secondHash = demoHash] = tooltips;
const manifestHeaders = read('reference-manifest');
const manifestTypeNames = JSON.parse($('reference-manifest-types')?.textContent ?? '{}');
const manifestForHash = (hash, language) => {
  const { icon, itemTypeDisplayName } = Object.hasOwn(manifestHeaders, hash) ? manifestHeaders[hash] : {};
  const type = typeof itemTypeDisplayName === 'string'
    ? (language === 'en' ? itemTypeDisplayName : undefined)
    : itemTypeDisplayName?.[language];
  const demoType = language === 'en' && Object.hasOwn(manifestTypeNames, hash) ? manifestTypeNames[hash] : undefined;
  const bungieText = Object.hasOwn(manifestHeaders, hash) && language === 'en' ? manifestHeaders[hash].bungieText : undefined;
  return { icon, bungieText, itemTypeDisplayName: Object.hasOwn(samples, hash) ? demoType ?? type : type ?? demoType };
};
const proposals = read('proposal-list');
const rendering = {
  popover: ['popover', true], expand: ['expand', true], hold: ['numbered', false],
  footnotes: ['numbered', false], anchored: ['trigger', true], tap: ['numbered', false], long: ['numbered', false],
};
const embedded = { ...showcase, ...samples };
let perks = embedded, selected = demoHash, cleanups = [], request, status = 'loading';
let loadedLanguage = 'en';
// The reader's own choice on this page: the symbol before words that name an element.
const symbolSwitches = [...document.querySelectorAll('[data-element-symbols]')];
let elementSymbols = true;

function contentFor(hash) {
  const perk = perks[hash];
  const language = Object.hasOwn(perk.descriptions, loadedLanguage) ? loadedLanguage : 'en';
  const manifest = id => manifestForHash(id, language);
  return {
    perk, language, lines: perk.descriptions[language] ?? '', manifest: manifest(hash), manifestForHash: manifest,
    name: hash === '-1' ? (perk.name === 'Reference unavailable' ? perk.name : showcaseName) : perk.name || hash,
    groups: referenceGroups(perks, hash, language),
    labels: labels[$('language').value],
  };
}
// One reference line under the text, Builds on then References, as tags. It stays in view while the
// text scrolls, except with Expand in place, where entries open inside the text.
function referenceFooter(tip, content, id, { interactive, mode }) {
  const body = tip.querySelector('.tip-content');
  const footer = document.createElement('div');
  footer.className = 'reference-footer';
  footer.id = id + '-references';
  const entries = [];
  for (const [kind, list] of Object.entries(content.groups)) {
    if (!list.length) continue;
    const group = renderReferences(list, { label: content.labels[kind], interactive, manifestForHash: content.manifestForHash });
    group.dataset.referenceKind = kind;
    footer.append(group);
    entries.push(...list);
  }
  // Non-interactive tooltips always name the gesture that shows notes and references.
  if (!interactive && (entries.length || details(content.lines).length) && ['hold', 'tap', 'long'].includes(mode)) {
    const hint = document.createElement('span');
    hint.className = 'reference-hint';
    if (mode === 'hold') {
      const key = document.createElement('kbd'); key.textContent = 'E';
      hint.append('Hold ', key, ', or press and hold the perk, for details');
    } else hint.textContent = mode === 'long' ? 'Press and hold the perk for details' : 'Tap or click the perk again for details';
    footer.append(hint);
  }
  if (!footer.childElementCount) return null;
  if (mode === 'expand') body.append(footer);
  else body.after(footer);
  return { footer, entries };
}
function referenceLists(tip, content, id, options) {
  const { interactive, managed = false, mode } = options;
  const { footer, entries } = referenceFooter(tip, content, id, options) ?? {};
  if (footer && interactive) {
    const bodies = entries.map(entry => renderReference(entry, { elementSymbols, manifestForHash: content.manifestForHash }));
    cleanups.push(interactiveReferences(tip, footer, bodies, { managed, expand: mode === 'expand' }));
  }
}
// Both groups written out, each under its own heading, for readouts and holds without side room.
function writtenReferences(content) {
  const area = document.createElement('div');
  area.className = 'reference-written';
  for (const [kind, entries] of Object.entries(content.groups)) {
    if (!entries.length) continue;
    const group = document.createElement('div');
    group.className = 'clarity-references';
    group.dataset.referenceKind = kind;
    const heading = document.createElement('div');
    heading.className = 'clarity-references-label';
    heading.textContent = content.labels[kind];
    group.append(heading, ...entries.map(entry => renderReference(entry, { interactive: false, elementSymbols, manifestForHash: content.manifestForHash })));
    area.append(group);
  }
  return area.childElementCount ? area : null;
}
function demoTip(content, { notes, interactive, showOriginal = false }) {
  const tip = document.createElement('div'); tip.className = 'tip';
  const body = document.createElement('div'); body.className = 'tip-content';
  const original = document.createElement('div');
  original.className = 'clarity-original';
  original.hidden = !showOriginal;
  // Apps have this text in their own manifest. The page carries it only for its own examples.
  original.textContent = content.manifest.bungieText ?? 'Your app shows Bungie’s own description here.';
  body.append(original, renderDom(content.lines, { notes, interactive, elementSymbols }));
  tip.append(renderHeader(content.name, content.manifest.itemTypeDisplayName, {
    main: true, iconPath: content.manifest.icon,
  }), body, creditLine({ logo: 'kit/brand/clarity-icon.svg', href: 'https://d2clarity.com', original, interactive }));
  return tip;
}
// A still picture of the finished tooltip with its details open. It takes no input.
function showSnapshot(snapshot, content, mode, showOriginal) {
  const [notes, interactive] = rendering[mode];
  const tip = demoTip(content, { notes, interactive, showOriginal });
  const body = tip.querySelector('.tip-content');
  const written = ['hold', 'tap', 'long'].includes(mode) ? writtenReferences(content) : null;
  if (!interactive) body.append(renderDetails(content.lines, { interactive: false, elementSymbols }));
  if (written) body.append(written);
  const { footer, entries } = written ? {} : referenceFooter(tip, content, snapshot.parentElement.id + '-still', { interactive, mode }) ?? {};
  const caption = document.createElement('small');
  caption.textContent = 'A picture of the open tooltip. Open a perk above to try it.';
  const parts = [caption, tip];
  if (footer && interactive) {
    // The shortest linked tooltip, so the picture stays small.
    const size = entry => JSON.stringify(entry.lines).length;
    const shown = entries.reduce((best, entry) => size(entry) < size(best) ? entry : best);
    const panel = document.createElement('div');
    panel.className = 'reference-panel';
    panel.append(renderReference(shown, { interactive: false, elementSymbols, manifestForHash: content.manifestForHash }));
    footer.querySelector('[data-reference-hash="' + shown.hash + '"]').classList.add('reference-open');
    if (mode === 'expand') footer.append(panel);
    else {
      const below = document.createElement('div');
      below.className = 'reference-panels';
      below.dataset.side = 'below';
      below.append(panel);
      parts.push(below);
    }
  }
  snapshot.replaceChildren(...parts);
}
function renderPerk(output, id, index, mode, content, showOriginal) {
  const [notes, interactive] = rendering[mode];
  const key = id + '-' + index;
  const slot = document.createElement('div');
  slot.className = 'perk-control';
  const trigger = document.createElement('button');
  trigger.className = 'perk-trigger';
  trigger.type = 'button';
  const glyph = document.createElement('span');
  glyph.textContent = index === 0 ? '+' : '◇';
  glyph.setAttribute('aria-hidden', 'true');
  trigger.append(glyph);
  const icon = renderPerkIcon(content.manifest?.icon);
  if (icon) { icon.draggable = false; trigger.append(icon); }
  trigger.setAttribute('aria-label', content.name);
  trigger.setAttribute('aria-describedby', id + '-hint');
  const label = document.createElement('span');
  label.className = 'perk-label';
  label.textContent = content.name;
  const tip = demoTip(content, { notes, interactive, showOriginal });
  tip.id = key + '-tip';
  slot.append(trigger, tip, label);
  output.append(slot);
  // Every example takes mouse, keyboard, and touch; each event's own pointer type decides.
  referenceLists(tip, content, key, { interactive, managed: true, mode });
  const panel = document.createElement('div');
  panel.id = key + '-details';
  const details = renderDetails(content.lines, { interactive, elementSymbols });
  panel.append(details);
  const readout = mode === 'tap' || mode === 'long';
  const written = mode === 'hold' || readout ? writtenReferences(content) : null;
  if (written) panel.append(written);
  tip.querySelector('.tip-content').append(panel);
  panel.hidden = mode !== 'footnotes';
  if (!interactive) cleanups.push(markFootnotes(tip));
  if (mode === 'hold') cleanups.push(holdReferences(slot, tip, panel, written));
  if (mode === 'anchored') cleanups.push(anchoredDetails(tip, details));
  // Hold a key also opens its details with a press and hold of the perk, which stay open for reading.
  if (readout || mode === 'hold') cleanups.push(touchReadout(trigger, tip, panel, { long: mode !== 'tap', managed: true }));
  const entries = content.groups.buildsOn.length > 0 || content.groups.references.length > 0;
  cleanups.push(perkTooltip(trigger, tip, {
    interactive,
    entries,
    column: entries && mode !== 'expand' && (interactive || mode === 'hold'),
    retap: mode === 'tap',
    keyboardReadout: mode === 'long',
  }));
}
function draw() {
  cleanups.forEach(cleanup => cleanup()); cleanups = [];
  const content = contentFor(selected);
  const other = selected === secondHash ? demoHash : secondHash;
  const second = other !== selected && Object.hasOwn(perks, other) ? contentFor(other) : null;
  // Hints name the tags, Show all, and E only while a shown tooltip has links.
  const linked = [content, second].some(shown => shown && Object.values(shown.groups).some(list => list.length));
  $('display-links').hidden = !linked;
  const { perk, language, lines } = content;
  const summary = demoTip(content, { notes: 'popover', interactive: true });
  summary.querySelector('.clarity-header-copy strong').id = 'selected-name';
  $('live-summary').replaceChildren(summary);
  referenceLists(summary, content, 'live', { interactive: true });
  $('live-json').textContent = compactJson({ ...perk, descriptions: { [language]: lines } });
  for (const { id, mode, hint, linkHint } of proposals) {
    $(id + '-hint').textContent = linked && linkHint || hint;
    const host = $(id), output = host.querySelector('[data-render]');
    // Tooltips that take no clicks get Bungie's text from a setting of the app instead.
    const showOriginal = host.querySelector('[data-original]')?.checked ?? false;
    output.replaceChildren();
    renderPerk(output, id, 0, mode, content, showOriginal);
    if (second) renderPerk(output, id, 1, mode, second, showOriginal);
    // The pictures show the selected tooltip, but the short example instead of the long showcase,
    // except where that example has no footnotes to show.
    const short = selected === '-1' && second && (mode !== 'footnotes' || details(second.lines).length);
    showSnapshot(host.querySelector('[data-snapshot]'), short ? second : content, mode, showOriginal);
  }
}
// One searchable control picks the tooltip. Typing filters the list; the shown tooltip changes only
// when an option is chosen (click, or Enter on the active option). Esc or leaving restores the name.
const LIST_LIMIT = 50, query = $('query'), list = $('perk-list');
let matches = [], active = -1;
const count = value => new Intl.NumberFormat('en').format(value);
function nameOf(id) {
  if (id === '-1') return showcaseName;
  return (perks[id]?.name || 'Perk') + ' (' + id + ')';
}
function search(text) {
  const term = text.trim().toLowerCase();
  const found = id => !term || (id + ' ' + nameOf(id)).toLowerCase().includes(term);
  const features = ['-1'].filter(found).map(id => ({ id, group: 'All format features' }));
  // Names that start with the text come first, then a word that does, then the hash, then the rest.
  const rank = id => {
    const name = (perks[id]?.name || '').toLowerCase();
    return !term ? 0 : name.startsWith(term) ? 0 : name.split(/[\s\-'’(]+/).some(word => word.startsWith(term)) ? 1 : id.startsWith(term) ? 2 : 3;
  };
  const real = Object.keys(perks).filter(id => id !== '-1' && found(id)).map(id => ({ id, group: 'Published perks', rank: rank(id) }))
    .sort((a, b) => a.rank - b.rank);
  return [...features, ...real];
}
function showStatus() {
  const total = Object.keys(perks).filter(id => id !== '-1').length;
  const filtering = !list.hidden && query.value.trim() && query.value !== nameOf(selected);
  const shown = matches.length;
  $('load-state').textContent = status === 'loading' ? 'Loading the published file…' :
    status === 'error' ? 'Could not load this language. Retry to load its published perks.' :
    filtering ? count(shown) + (shown === 1 ? ' matching perk.' : ' matching perks.') : count(total) + ' perks loaded.';
}
function renderList() {
  const items = [];
  let group;
  matches.slice(0, LIST_LIMIT).forEach((match, index) => {
    if (match.group !== group) {
      group = match.group;
      const heading = document.createElement('li');
      heading.className = 'combo-group';
      heading.setAttribute('role', 'presentation');
      heading.textContent = group;
      items.push(heading);
    }
    const option = document.createElement('li');
    option.id = 'perk-option-' + index;
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', String(match.id === selected));
    option.dataset.index = String(index);
    option.classList.toggle('combo-active', index === active);
    option.textContent = nameOf(match.id);
    items.push(option);
  });
  const note = document.createElement('li');
  note.setAttribute('role', 'presentation');
  note.className = 'combo-note';
  if (!matches.length) note.textContent = 'No perks match “' + query.value.trim() + '”. Try part of a name or a hash.';
  else if (matches.length > LIST_LIMIT) note.textContent = 'Showing ' + LIST_LIMIT + ' of ' + count(matches.length) + '. Type more to narrow the list.';
  if (note.textContent) items.push(note);
  list.replaceChildren(...items);
  const option = active >= 0 ? $('perk-option-' + active) : null;
  if (option) {
    query.setAttribute('aria-activedescendant', option.id);
    const view = list.getBoundingClientRect(), box = option.getBoundingClientRect();
    if (box.bottom > view.bottom) list.scrollTop += box.bottom - view.bottom;
    else if (box.top < view.top) list.scrollTop -= view.top - box.top;
  } else query.removeAttribute('aria-activedescendant');
  showStatus();
}
function openList(text) {
  matches = search(text);
  let current = text.trim() ? -1 : matches.findIndex(match => match.id === selected);
  // A chosen published perk past the rendered list moves to the top of its group, so the active
  // option is always one the list shows.
  if (current >= LIST_LIMIT) {
    const [match] = matches.splice(current, 1);
    current = matches.findIndex(other => other.group === match.group);
    matches.splice(current, 0, match);
  }
  active = matches.length ? Math.max(0, current) : -1;
  list.hidden = false;
  query.setAttribute('aria-expanded', 'true');
  renderList();
}
function closeList() {
  list.hidden = true;
  active = -1;
  query.setAttribute('aria-expanded', 'false');
  query.removeAttribute('aria-activedescendant');
  query.value = nameOf(selected);
  showStatus();
}
function commit(index) {
  // Only an option the list shows can be chosen.
  const match = index >= 0 && index < LIST_LIMIT ? matches[index] : undefined;
  if (!match) return;
  selected = match.id;
  closeList();
  draw();
}
function choices() {
  if (!Object.hasOwn(perks, selected)) selected = Object.hasOwn(perks, demoHash) ? demoHash : '-1';
  if (list.hidden) query.value = nameOf(selected);
  else openList(query.value === nameOf(selected) ? '' : query.value);
  showStatus();
  draw();
}
query.addEventListener('input', () => openList(query.value));
query.addEventListener('click', () => { if (list.hidden) { query.select(); openList(''); } });
query.addEventListener('keydown', event => {
  const last = Math.min(matches.length, LIST_LIMIT) - 1;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (list.hidden) { openList(''); return; }
    if (last < 0) return;
    active = event.key === 'ArrowDown' ? Math.min(last, active + 1) : Math.max(0, active - 1);
    renderList();
  } else if (event.key === 'Enter' && !list.hidden) {
    event.preventDefault();
    commit(active);
  } else if (event.key === 'Escape' && (!list.hidden || query.value !== nameOf(selected))) {
    event.preventDefault();
    event.stopPropagation();
    closeList();
  }
});
query.addEventListener('blur', () => { if (!list.hidden || query.value !== nameOf(selected)) closeList(); });
// Keep focus in the field while choosing with the pointer.
list.addEventListener('pointerdown', event => event.preventDefault());
list.addEventListener('click', event => {
  const option = event.target.closest('[role=option]');
  if (option) commit(Number(option.dataset.index));
});
async function load(event) {
  request?.abort(); request = new AbortController(); const signal = request.signal;
  const cache = event?.currentTarget === $('retry') ? 'reload' : 'default';
  const language = $('language').value;
  status = 'loading'; showStatus(); $('retry').hidden = true;
  const textRequest = fetch('./v2/text/' + language + '.json', { signal, cache }).then(async response => {
    if (!response.ok) throw new Error('Text file unavailable');
    return decodePublished(await response.json())[demoHash]?.descriptions[language];
  }).catch(() => null);
  try {
    const response = await fetch('./v2/lines/' + language + '.json', { signal, cache });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const file = await response.json();
    if (signal.aborted) return;
    perks = decodePublished(file);
    // The showcase remains available when a carried file predates its introduction.
    if (!perks['-1']) perks['-1'] = showcase['-1'];
    loadedLanguage = language; status = 'loaded';
    $('file-json').textContent = compactJson(fileSample(file, perks));
    choices();
  } catch {
    if (signal.aborted) return;
    perks = embedded; loadedLanguage = 'en'; status = 'error';
    $('file-json').textContent = 'The requested lines file is unavailable.';
    $('retry').hidden = false;
    choices();
  }
  const text = await textRequest;
  if (!signal.aborted) $('text-example').textContent = text ?? 'The requested text file is unavailable.';
}
$('language').addEventListener('change', load); $('retry').addEventListener('click', load);
$('theme').addEventListener('change', () => {
  if ($('theme').value === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = $('theme').value;
});
for (const row of document.querySelectorAll('[data-link-row]')) {
  const key = row.dataset.linkRow;
  row.replaceChildren(renderReferences(linkTags[key], { label: labels.en[key], manifestForHash: hash => manifestForHash(hash, 'en') }));
}
for (const setting of document.querySelectorAll('[data-original]')) setting.addEventListener('change', draw);
for (const input of symbolSwitches) input.addEventListener('change', () => {
  elementSymbols = input.checked;
  for (const other of symbolSwitches) other.checked = elementSymbols;
  draw(); drawFeatures();
});
function drawFeatures() {
  for (const feature of document.querySelectorAll('[data-feature]')) {
    const sample = JSON.parse(document.querySelector('[data-example="' + feature.dataset.feature + '"]').textContent);
    // Rows show real published lines; a row without them shows its bare part.
    const lines = Array.isArray(sample) ? sample : [sample.parts || sample.spacer ? sample : { parts: [sample] }];
    const note = feature.dataset.feature === 'part-note';
    const result = renderDom(lines, { notes: note ? 'expand' : 'inline', elementSymbols });
    feature.replaceChildren(result);
    if (note) result.querySelector('.clarity-note').click();
    // The symbols row draws the whole set in the documented order.
    const ids = feature.closest('tr')?.querySelectorAll('.symbol-ids code') ?? [];
    if (ids.length && result.querySelectorAll('.clarity-icon').length < ids.length) {
      const strip = renderDom([{ parts: [...ids].flatMap((id, n) => [...(n ? [{ text: ' ' }] : []), { symbol: id.textContent }]) }]);
      strip.classList.add('symbol-strip');
      strip.setAttribute('aria-label', 'All ' + ids.length + ' game symbols');
      feature.append(strip);
    }
  }
}
elementSymbols = symbolSwitches[0]?.checked ?? true;
for (const other of symbolSwitches) other.checked = elementSymbols;
drawFeatures();
for (const button of document.querySelectorAll('[data-copy]')) button.onclick = async () => {
  try {
    const source = button.dataset.source;
    const loadSource = async () => {
      const response = await fetch(source);
      if (!response.ok) throw new Error('Source unavailable');
      return response.text();
    };
    if (source) {
      if (typeof ClipboardItem === 'function' && navigator.clipboard.write) {
        const plaintext = loadSource().then(value => new Blob([value], { type: 'text/plain' }));
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': plaintext })]);
      } else await navigator.clipboard.writeText(await loadSource());
    } else await navigator.clipboard.writeText($(button.dataset.copy).textContent);
    button.textContent = 'Copied';
  } catch { button.textContent = 'Copy failed'; }
};
const nav = document.querySelector('nav');
const links = [...nav.querySelectorAll('a')];
let current, navFrame;
function currentSection() {
  navFrame = 0;
  const top = Math.max(0, nav.getBoundingClientRect().bottom);
  const threshold = nav.clientWidth >= document.documentElement.clientWidth - 1
    ? top + 16 : Math.min(148, innerHeight * .2);
  const active = links.findLast(link => $(link.hash.slice(1)).getBoundingClientRect().top <= threshold) || links[0];
  if (active === current) return;
  current?.removeAttribute('aria-current');
  current = active;
  current.setAttribute('aria-current', 'location');
  const bounds = nav.getBoundingClientRect(), target = current.getBoundingClientRect();
  if (target.left < bounds.left) nav.scrollLeft -= bounds.left - target.left;
  if (target.right > bounds.right) nav.scrollLeft += target.right - bounds.right;
}
function scheduleNav() {
  if (!navFrame) navFrame = requestAnimationFrame(currentSection);
}
for (const type of ['scroll', 'resize', 'hashchange']) window.addEventListener(type, scheduleNav, { passive: true });
choices(); load(); scheduleNav();
`;
