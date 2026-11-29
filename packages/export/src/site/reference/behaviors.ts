import { overlaySource } from './overlays.js';
import { perkOverlaySource } from './perk-overlay.js';

// These are host examples, not reference-renderer options. The page executes the same examples
// it offers for copying. Return a cleanup function before replacing a tooltip's content.
export const behaviorSource =
  String.raw`// SPDX-License-Identifier: MIT
export function holdDetails(host, panel, onChange = () => {}, canOpen = () => true) {
  const abort = new AbortController(), options = { signal: abort.signal };
  panel.hidden = true;
  const setOpen = open => {
    if (panel.hidden === !open) return;
    panel.hidden = !open;
    onChange(open);
  };
  document.addEventListener('keydown', event => {
    const context = host.contains(document.activeElement) || host.matches(':hover');
    if (event.key.toLowerCase() === 'd' && !event.ctrlKey && !event.metaKey && !event.altKey &&
        !event.target.closest?.('input,select,textarea,[contenteditable]') && context && canOpen()) setOpen(true);
  }, options);
  const hide = () => setOpen(false);
  document.addEventListener('keyup', event => { if (event.key.toLowerCase() === 'd') hide(); }, options);
  window.addEventListener('blur', hide, options);
  host.addEventListener('focusout', event => { if (!host.matches(':hover')) hide(); }, options);
  host.addEventListener('pointerleave', () => { if (!host.contains(document.activeElement)) hide(); }, options);
  return () => { hide(); abort.abort(); };
}
// Compatibility helpers used by existing partner integrations.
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
import { decode, referenceGroups, renderDom, renderDetails, renderHeader, renderPerkIcon, renderReference, renderReferences } from './clarity-tooltip.js';
import { interactiveReferences, anchoredDetails, holdReferences, touchReadout, perkTooltip } from './display-examples.js';
/* page helpers */
const $ = id => document.getElementById(id);
const read = id => JSON.parse($(id).textContent);
document.documentElement.classList.add('js');
const showcase = decode(read('showcase-data'));
const { examples, perks: samples } = read('display-examples'), labels = read('reference-labels');
const sampleChoices = new Map(examples.map(example => ['example-' + example.hash, example]));
const [demoHash = '-1', longDemoHash = demoHash] = sampleChoices.keys();
const manifestHeaders = read('reference-manifest');
const manifestTypeNames = JSON.parse($('reference-manifest-types')?.textContent ?? '{}');
const manifestForHash = (hash, language, sample) => {
  const { icon, itemTypeDisplayName } = Object.hasOwn(manifestHeaders, hash) ? manifestHeaders[hash] : {};
  const type = typeof itemTypeDisplayName === 'string'
    ? (language === 'en' ? itemTypeDisplayName : undefined)
    : itemTypeDisplayName?.[language];
  const demoType = language === 'en' && Object.hasOwn(manifestTypeNames, hash) ? manifestTypeNames[hash] : undefined;
  return { icon, itemTypeDisplayName: sample ? demoType ?? type : type ?? demoType };
};
const proposals = read('proposal-list');
const rendering = {
  popover: ['popover', true], expand: ['expand', true], hold: ['numbered', false],
  footnotes: ['numbered', false], anchored: ['trigger', true], tap: ['numbered', false], long: ['numbered', false],
};
let perks = showcase, selected = demoHash, cleanups = [], request, status = 'loading';
let loadedLanguage = 'en';

function contentFor(hash) {
  const example = sampleChoices.get(hash);
  const itemHash = example?.hash ?? hash;
  const perk = (example ? samples : perks)[itemHash];
  const language = Object.hasOwn(perk.descriptions, loadedLanguage) ? loadedLanguage : 'en';
  const manifest = id => manifestForHash(id, language, Boolean(example));
  const catalog = example ? { ...samples, [itemHash]: { ...perk, ...example } } : perks;
  return {
    perk, language, lines: perk.descriptions[language] ?? '', manifest: manifest(itemHash), manifestForHash: manifest,
    name: hash === '-1' ? (perk.name === 'Reference unavailable' ? perk.name : showcaseName) : perk.name || hash,
    groups: referenceGroups(catalog, itemHash, language),
    labels: labels[$('language').value],
  };
}
function referenceLists(tip, content, id, { interactive, managed = false, touchDemo = false, mode }) {
  const body = tip.querySelector('.tip-content') || tip;
  for (const [kind, entries] of Object.entries(content.groups)) {
    if (!entries.length) continue;
    const group = renderReferences(entries, { label: content.labels[kind], interactive });
    group.id = id + '-' + kind;
    group.dataset.referenceKind = kind;
    body.append(group);
    if (interactive) {
      const bodies = entries.map(entry => renderReference(entry, { manifestForHash: content.manifestForHash }));
      cleanups.push(interactiveReferences(tip, group, bodies, { managed, touchDemo, onDemand: kind === 'related' }));
    }
  }
  if (!interactive && body.querySelector('.clarity-references') && ['hold', 'tap', 'long'].includes(mode)) {
    const hint = document.createElement('span');
    hint.className = 'reference-hint';
    if (mode === 'hold') {
      const key = document.createElement('kbd'); key.textContent = 'D';
      hint.append('Hold ', key);
    } else hint.textContent = mode === 'long' ? 'Long-press' : 'Tap again';
    body.append(hint);
  }
}
function expandedEntries(entries, label, manifestForHash) {
  if (!entries.length) return null;
  const area = document.createElement('div');
  area.className = 'clarity-references';
  const heading = document.createElement('div');
  heading.className = 'clarity-references-label';
  heading.textContent = label;
  area.append(heading, ...entries.map(entry => renderReference(entry, { interactive: false, manifestForHash })));
  return area;
}
function demoTip(content, { notes, interactive }) {
  const tip = document.createElement('div'); tip.className = 'tip';
  const body = document.createElement('div'); body.className = 'tip-content';
  body.append(renderDom(content.lines, { notes, interactive }));
  tip.append(renderHeader(content.name, content.manifest?.itemTypeDisplayName, {
    main: true, iconPath: content.manifest?.icon,
  }), body);
  return tip;
}
function showSnapshot(snapshot, content, mode) {
  if (!snapshot) return;
  const { lines, groups, labels } = content;
  const details = renderDetails(lines, { interactive: false });
  const showReferences = ['popover', 'anchored', 'hold', 'tap', 'long'].includes(mode);
  const context = showReferences ? expandedEntries(groups.keyContext, labels.keyContext, content.manifestForHash) : null;
  const related = showReferences && groups.related.length
    ? renderReferences(groups.related, { label: labels.related })
    : null;
  snapshot.hidden = !details.childElementCount && !context && !related;
  const title = document.createElement('strong'); title.textContent = 'Details shown';
  snapshot.replaceChildren(title, details);
  if (context) snapshot.append(context);
  if (related) snapshot.append(related);
}
function renderPerk(output, id, index, mode, content) {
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
  if (icon) trigger.append(icon);
  trigger.setAttribute('aria-label', content.name);
  trigger.setAttribute('aria-describedby', id + '-hint');
  const label = document.createElement('span');
  label.className = 'perk-label';
  label.textContent = content.name;
  const tip = demoTip(content, { notes, interactive });
  tip.id = key + '-tip';
  slot.append(trigger, tip, label);
  output.append(slot);
  const touchDemo = mode === 'anchored' || id === 'TI-P2';
  referenceLists(tip, content, key, { interactive, managed: true, touchDemo, mode });
  const panel = document.createElement('div');
  panel.id = key + '-details';
  const details = renderDetails(content.lines, { interactive });
  if (mode !== 'hold') panel.append(details);
  const readout = mode === 'tap' || mode === 'long';
  const written = mode === 'hold' || readout ? expandedEntries(content.groups.keyContext, content.labels.keyContext, content.manifestForHash) : null;
  if (written) panel.append(written);
  const body = tip.querySelector('.tip-content');
  const names = body.querySelector('.clarity-references');
  if (mode === 'hold' && names) names.before(panel);
  else body.append(panel);
  panel.hidden = mode !== 'footnotes';
  if (mode === 'hold') {
    const numbered = body.firstElementChild;
    const inline = renderDom(content.lines, { notes: 'inline', interactive: false });
    cleanups.push(holdReferences(slot, tip, panel, written, open => {
      if (open) numbered.replaceWith(inline);
      else inline.replaceWith(numbered);
    }));
  }
  if (mode === 'anchored') cleanups.push(anchoredDetails(tip, details, { touchDemo: true }));
  if (readout) cleanups.push(touchReadout(trigger, tip, panel, { long: mode === 'long', managed: true }));
  cleanups.push(perkTooltip(trigger, tip, {
    touchDemo: touchDemo || readout || id === 'TN-P2',
    interactive,
    entries: content.groups.keyContext.length > 0 || content.groups.related.length > 0,
    column: content.groups.keyContext.length > 0 && (interactive || mode === 'hold'),
    retap: mode === 'tap',
    keyboardReadout: mode === 'long',
  }));
}
function draw() {
  cleanups.forEach(cleanup => cleanup()); cleanups = [];
  const content = contentFor(selected || demoHash);
  $('live-summary').parentElement.hidden = !selected;
  $('live-json').parentElement.hidden = !selected;
  if (selected) {
    const { perk, language, lines } = content;
    const summary = demoTip(content, { notes: 'popover', interactive: true });
    summary.querySelector('.clarity-header-copy strong').id = 'selected-name';
    $('live-summary').replaceChildren(summary);
    referenceLists(summary, content, 'live', { interactive: true });
    $('live-json').textContent = compactJson({ ...perk, descriptions: { [language]: lines } });
  }
  for (const { id, mode } of proposals) {
    const host = $(id), output = host.querySelector('[data-render]');
    output.replaceChildren();
    renderPerk(output, id, 0, mode, content);
    const alternate = selected === longDemoHash ? demoHash : longDemoHash;
    if (alternate !== (selected || demoHash)) renderPerk(output, id, 1, mode, contentFor(alternate));
    showSnapshot(host.querySelector('[data-snapshot]'), content, mode);
  }
}
function choices(searching = false) {
  const query = $('query').value.trim().toLowerCase();
  const real = Object.entries(perks).filter(([hash, perk]) => hash !== '-1' &&
    (hash + ' ' + (perk.name || '')).toLowerCase().includes(query));
  const defaults = [...sampleChoices].map(([id, { hash }]) => [id, samples[hash]]);
  defaults.push(['-1', { name: showcaseName }]);
  const matches = query ? [...real, ...defaults.filter(([id, perk]) =>
    id === '-1' && perk.name.toLowerCase().includes(query))] : [...defaults, ...real];
  const picker = $('picker');
  picker.replaceChildren(...matches.map(([hash, perk]) => {
    const option = document.createElement('option');
    option.value = hash;
    option.textContent = defaults.some(([id]) => id === hash) ? perk.name : (perk.name || 'Perk') + ' (' + hash + ')';
    return option;
  }));
  picker.disabled = !matches.length;
  if (searching || !matches.some(([hash]) => hash === selected)) selected = matches[0]?.[0] ?? '';
  picker.value = selected;
  const count = new Intl.NumberFormat('en').format(query ? matches.length : real.length);
  const noun = count === '1' ? 'perk' : 'perks';
  $('load-state').textContent = status === 'loading' ? 'Loading the published file…' :
    status === 'error' ? 'Could not load this language. Retry to load its published perks.' :
    query ? count + ' matching ' + noun + '.' : count + ' ' + noun + ' loaded.';
  draw();
}
async function load() {
  request?.abort(); request = new AbortController(); const signal = request.signal;
  const language = $('language').value;
  status = 'loading'; $('load-state').textContent = 'Loading the published file…'; $('retry').hidden = true;
  const textRequest = fetch('./v2/text/' + language + '.json', { signal }).then(async response => {
    if (!response.ok) throw new Error('Text file unavailable');
    return decode(await response.json())['-1']?.descriptions[language];
  }).catch(() => null);
  try {
    const response = await fetch('./v2/lines/' + language + '.json', { signal });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const file = await response.json();
    if (signal.aborted) return;
    perks = decode(file);
    // The showcase remains available when a carried file predates its introduction.
    if (!perks['-1']) perks['-1'] = showcase['-1'];
    loadedLanguage = language; status = 'loaded';
    $('file-json').textContent = compactJson(fileSample(file));
    choices(Boolean($('query').value.trim()));
  } catch {
    if (signal.aborted) return;
    perks = showcase; loadedLanguage = 'en'; status = 'error';
    $('file-json').textContent = 'The requested lines file is unavailable.';
    $('retry').hidden = false;
    choices();
  }
  const text = await textRequest;
  if (!signal.aborted) $('text-example').textContent = text ?? 'The requested text file is unavailable.';
}
$('query').addEventListener('input', () => choices(true));
$('picker').addEventListener('change', () => { selected = $('picker').value; draw(); });
$('language').addEventListener('change', load); $('retry').addEventListener('click', load);
$('theme').addEventListener('change', () => {
  if ($('theme').value === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = $('theme').value;
});
const sampleReferences = contentFor(demoHash).groups;
$('references-example').replaceChildren(...Object.entries(sampleReferences).map(([kind, entries]) =>
  renderReferences(entries, { label: labels.en[kind] })));
for (const feature of document.querySelectorAll('[data-feature]')) {
  const sample = JSON.parse(document.querySelector('[data-example="' + feature.dataset.feature + '"]').textContent);
  let lines = Array.isArray(sample) ? sample : [sample.parts || sample.spacer ? sample : { parts: [sample] }];
  if (feature.dataset.feature === 'part-spacer') lines = [{ parts: [{ text: 'Above the gap.' }] }, sample, { parts: [{ text: 'Below the gap.' }] }];
  if (feature.dataset.feature === 'part-icon-arrow') lines = [{ parts: [{ text: '30%' }, sample, { text: '33%' }] }];
  if (feature.dataset.feature === 'part-icon-enhanced-arrow') lines = [{ parts: [{ text: '30% ' }, sample, { text: '33%' }] }];
  const note = feature.dataset.feature === 'part-note';
  const result = renderDom(lines, { notes: note ? 'expand' : 'inline' });
  feature.replaceChildren(result);
  if (note) result.querySelector('button').click();
}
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
