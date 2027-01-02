import { referenceDecoderSource } from '../../../decoder/decode-v2.mjs';
import assets from './assets.json';
import { iconSymbols } from '../../v2/vocabulary.js';
import {
  arrowGlueLimit,
  enhancedArrowSlices,
  symbolWrapEdges,
  symbolWrapRuns,
} from '../../../../core/src/markup/renderWrapping.js';
import { notePlacementSource } from './note-placement.js';

const symbols = Object.fromEntries(
  [...iconSymbols, 'arrow', 'enhancedArrow'].map((id) => [
    id,
    Object.fromEntries(
      ['light', 'dark'].map((theme) => [
        theme,
        Buffer.from(
          assets.files[`symbols/${theme}/${id}.svg` as keyof typeof assets.files],
          'base64',
        ).toString('utf8'),
      ]),
    ),
  ]),
);

// Shipped as one readable, dependency-free ES module. No HTML from the data is interpreted.
export const rendererSource =
  referenceDecoderSource() +
  `// Clarity format v2 reference renderer. Artwork provenance: kit/usage.json.\nexport { decodeV2 as decode };\nconst arrowGlueLimit = ${arrowGlueLimit};\nconst wrapRuns = ${symbolWrapRuns.toString()};\nconst wrapEdges = ${symbolWrapEdges.toString()};\nconst enhancedArrowSlices = ${enhancedArrowSlices.toString()};\nconst artwork = ${JSON.stringify(symbols)};\nfor (const themes of Object.values(artwork)) for (const theme in themes)\n  themes[theme] = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(themes[theme]);\n` +
  notePlacementSource +
  String.raw`
const styles = new Set(['bold', 'exotic', 'pve', 'pvp']);
const elements = new Set(['kinetic', 'arc', 'solar', 'void', 'stasis', 'strand', 'prismatic']);
const hasIcon = id => Object.hasOwn(artwork, id);
const symbolOf = part => part.symbol;
// The file only names the element. Drawing its symbol before the words is the app's choice: elementSymbols.
const withElementSymbol = part => !part.symbol && part.text && elements.has(part.element) ? [{ symbol: part.element }, part] : [part];
const safeUrl = value => typeof value === 'string' && /^(https?:\/\/|mailto:)/i.test(value.trim()) ? value.trim() : null;
const key = part => part.note ? 'note:' + JSON.stringify(part.note) : 'link:' + part.link;
let serial = 0;
let closeNote;
const node = (tag, text, classes) => {
  const result = document.createElement(tag);
  if (text != null) result.textContent = text;
  if (classes) result.className = classes;
  return result;
};
/** Render a decorative icon from an app's existing Bungie manifest path. */
export function renderPerkIcon(path) {
  if (typeof path !== 'string' || !/^\/common\/destiny2_content\/icons\/[a-z0-9_.-]+\.(png|jpe?g|webp)$/i.test(path)) return null;
  const image = node('img', null, 'clarity-perk-icon');
  image.alt = '';
  image.loading = 'lazy';
  image.addEventListener('error', () => image.remove(), { once: true });
  image.src = 'https://www.bungie.net' + path;
  return image;
}

export function renderHeader(name, itemTypeDisplayName, { main = false, controls = [], iconPath } = {}) {
  const band = node('div', null, 'clarity-header' + (main ? ' clarity-header-main' : ''));
  const text = node('div', null, 'clarity-header-copy');
  text.append(node('strong', name));
  if (typeof itemTypeDisplayName === 'string' && itemTypeDisplayName.trim())
    text.append(node('span', itemTypeDisplayName, 'clarity-header-type'));
  const icon = renderPerkIcon(iconPath);
  if (icon) band.append(icon);
  band.append(text, ...controls);
  return band;
}
/** Resolve one level of references from a decoded file, in authored order. */
export function references(perks, hash, language, { nameForHash } = {}) {
  return resolveReferences(perks, hash, perks[hash]?.references, language, nameForHash);
}

/** Resolve the two ordered groups from a decoded file. */
export function referenceGroups(perks, hash, language, { nameForHash } = {}) {
  const perk = perks[hash];
  const resolve = entries => resolveReferences(perks, hash, entries, language, nameForHash);
  return {
    buildsOn: resolve(perk?.buildsOn),
    references: resolve(perk?.references),
  };
}

function resolveReferences(perks, hash, entries, language, nameForHash) {
  if (!Array.isArray(entries)) return [];
  return entries.flatMap(target => {
    if (target === Number(hash) || !Object.hasOwn(perks, target)) return [];
    const perk = perks[target];
    const name = perk.name || nameForHash?.(target);
    const lines = perk.descriptions[language] ?? perk.descriptions.en;
    const hasText = typeof lines === 'string' ? Boolean(lines.trim()) :
      lines?.some(line => line.parts?.some(part => part.text?.trim() || hasIcon(symbolOf(part))));
    return name && hasText ? [{ hash: target, name, lines, ...(perk.category ? { category: perk.category } : {}) }] : [];
  });
}

/** Name tags, with the app's manifest icon when supplied. The host adds a translated heading and its interactions. */
export function renderReferences(entries, { label, interactive = false, manifestForHash } = {}) {
  const group = node('div', null, 'clarity-references');
  if (!entries.length) return group;
  if (label) group.append(node('strong', label, 'clarity-references-label'));
  const list = node('ul');
  for (const entry of entries) {
    const item = node('li');
    const name = node(interactive ? 'button' : 'span', null, 'clarity-reference-name');
    if (interactive) name.type = 'button';
    const icon = renderPerkIcon(manifestForHash?.(entry.hash)?.icon);
    if (icon) name.append(icon);
    name.append(node('span', entry.name, 'clarity-reference-label'));
    name.dataset.referenceHash = String(entry.hash);
    item.append(name);
    list.append(item);
  }
  group.append(list);
  return group;
}

export function renderReference(entry, options = {}) {
  const content = node('div', null, 'clarity-reference');
  const manifest = options.manifestForHash?.(entry.hash);
  content.append(renderHeader(entry.name, manifest?.itemTypeDisplayName, { iconPath: manifest?.icon }),
    renderDom(entry.lines, { notes: 'inline', interactive: options.interactive !== false, symbol: options.symbol ?? options.icon, elementSymbols: options.elementSymbols ?? true }));
  return content;
}
function decorate(target, value) {
  for (const style of value.style || []) if (styles.has(style)) target.classList.add('clarity-' + style);
  if (elements.has(value.element)) target.classList.add('clarity-element-' + value.element);
}
/** Notes and links share reading-order numbers; repeated bodies/addresses reuse a number. */
export function details(lines) {
  const result = [], seen = new Set();
  if (typeof lines === 'string') return result;
  for (const line of lines || []) for (const part of line.parts || []) {
    if ((!part.note && !part.link) || seen.has(key(part))) continue;
    seen.add(key(part));
    result.push({ n: result.length + 1, kind: part.note ? 'note' : 'link', label: part.text || '',
      ...(part.note ? { note: part.note } : { link: part.link }) });
  }
  return result;
}
/** Text shape strings pass through. Unknown styles/keys are ignored; unknown symbols keep text. */
export function renderText(lines, options = {}) {
  if (typeof lines === 'string') return lines;
  const opts = { notes: 'inline', links: 'address', icons: 'names', bold: 'drop', ...options };
  const entries = details(lines);
  const draw = part => {
    let text = part.text || '';
    const symbol = symbolOf(part);
    if (symbol && hasIcon(symbol)) text = (opts.symbols ?? opts.icons) === 'drop' ? '' : '[' + symbol + ']';
    if (part.note) {
      if (opts.notes === 'inline') text += ' (' + renderText(part.note, { ...opts, notes: 'inline' }) + ')';
      else if (opts.notes === 'footnotes') text += '[' + entries.find(d => key(d) === key(part)).n + ']';
    } else if (part.link && opts.links !== 'drop') {
      if (opts.notes === 'footnotes') text += '[' + entries.find(d => key(d) === key(part)).n + ']';
      else text = opts.links === 'markdown' && safeUrl(part.link) ? '[' + text + '](' + part.link + ')' : text + ' (' + (safeUrl(part.link) || 'Unsafe link omitted') + ')';
    }
    return opts.bold === 'markdown' && part.style?.includes('bold') ? '**' + text + '**' : text;
  };
  let text = (lines || []).map(line => {
    const body = line.spacer ? '' : (line.parts || []).map(draw).join('');
    return body && opts.bold === 'markdown' && line.style?.includes('bold') ? '**' + body + '**' : body;
  }).join('\n');
  if (opts.notes === 'footnotes') text += entries.filter(d => d.note || opts.links !== 'drop').map(d => '\n[' + d.n + '] ' + d.label + ': ' + (d.note ? renderText(d.note, { ...opts, notes: 'inline' }) : safeUrl(d.link) || 'Unsafe link omitted')).join('');
  return text;
}
/** A note's words, as an inline element with a button's role: a real button never breaks over two lines. */
const noteButton = text => {
  const result = node('span', text || '', 'clarity-note');
  result.setAttribute('role', 'button');
  result.tabIndex = 0;
  // Enter presses at once and Space when it is let go, as on a button. Neither scrolls the page.
  let spaceHeld = false;
  result.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (event.key === ' ') spaceHeld = true;
    else if (!event.repeat) result.click();
  });
  result.addEventListener('keyup', event => {
    if (event.key !== ' ' || !spaceHeld) return;
    spaceHeld = false;
    result.click();
  });
  result.addEventListener('blur', () => { spaceHeld = false; });
  return result;
};
/**
 * Symbols at the start of a join that ends in a note or link. Safari breaks the line between the two
 * even where no break is allowed; an invisible word joiner beside the symbols' box stops it. It is
 * display only: hidden from screen readers, and never selected or copied.
 */
const heldSymbols = icons => {
  const held = node('span', null, 'clarity-held'), symbols = node('span'), joiner = node('span', '\u2060');
  symbols.append(...icons);
  joiner.setAttribute('aria-hidden', 'true');
  held.append(symbols, joiner);
  return held;
};
/** Render tooltip content. symbol(id) may replace bundled artwork. */
export function renderDom(lines, options = {}) {
  const opts = { notes: 'popover', interactive: true, elementSymbols: true, ...options };
  const root = node(opts.nested ? 'span' : 'div', null, 'clarity-tooltip');
  if (typeof lines === 'string') { root.textContent = lines; return root; }
  const entries = details(lines);
  let expansions = [];
  const draw = part => {
    const entry = entries.find(d => key(d) === key(part));
    let result = node('span', part.text || '');
    const symbol = symbolOf(part);
    if (symbol && hasIcon(symbol)) {
      result = node('span', null, 'clarity-icon clarity-icon-' + symbol);
      result.setAttribute('role', 'img'); result.setAttribute('aria-label', symbol);
      const override = (opts.symbol ?? opts.icon)?.(symbol);
      if (override) result.append(override);
      else {
        const arrow = symbol === 'arrow' || symbol === 'enhancedArrow';
        const picture = node('picture');
        for (const theme of ['light', 'dark']) {
          const image = node('img', null, 'clarity-art-' + theme);
          image.alt = ''; image.src = artwork[symbol][theme];
          picture.append(image);
        }
        if (arrow) {
          result.classList.add('clarity-bundled-arrow');
          const art = node('span', null, 'clarity-arrow-art');
          art.append(picture);
          result.append(art);
        } else result.append(picture);
      }
    } else if (part.note) {
      if (opts.notes === 'inline' || opts.nested) {
        result.append(document.createTextNode(' ('), renderDom(part.note, { ...opts, notes: 'inline', nested: true, interactive: false }), document.createTextNode(')'));
      } else if (opts.interactive && opts.notes === 'trigger') {
        result = noteButton(part.text);
      } else if (opts.interactive && opts.notes !== 'numbered') {
        const wrapper = node('span', null, 'clarity-term');
        result = noteButton(part.text);
        const body = node(opts.notes === 'expand' ? 'div' : 'span', null, 'clarity-note-body');
        body.id = 'clarity-note-' + (++serial); body.hidden = true;
        body.append(renderDom(part.note, { ...opts, notes: 'inline', nested: true, interactive: false }));
        result.setAttribute('aria-controls', body.id);
        result.dataset.clarityDetail = String(entry.n);
        if (opts.notes === 'expand') {
          body.classList.add('clarity-expansion');
          expansions.push(body);
          result.setAttribute('aria-expanded', 'false');
          result.onclick = () => {
            body.hidden = !body.hidden;
            result.setAttribute('aria-expanded', String(!body.hidden));
            result.dispatchEvent(new Event('clarity-expansion-change', { bubbles: true }));
          };
        } else {
          body.classList.add('clarity-popover'); body.setAttribute('role', 'tooltip');
          result.setAttribute('aria-describedby', body.id);
          let controller, frame, openTimer, closeTimer, pinned = false;
          // Where the mouse rests on the word, and where it was when the note opened.
          let pointer, at;
          const hide = () => {
            clearTimeout(openTimer); clearTimeout(closeTimer); pinned = false;
            if (body.hidden) return;
            body.hidden = true;
            result.classList.remove('clarity-note-open');
            controller?.abort();
            cancelAnimationFrame(frame);
            if (closeNote === hide) closeNote = undefined;
          };
          const place = () => {
            if (!root.isConnected || !placeNote(body, result, at)) hide();
          };
          const show = () => {
            clearTimeout(openTimer); clearTimeout(closeTimer);
            if (!body.hidden) return;
            if (closeNote !== hide) closeNote?.();
            closeNote = hide;
            at = pointer && notePoint(result, pointer.x, pointer.y);
            body.hidden = false;
            result.classList.add('clarity-note-open');
            controller = new AbortController();
            const options = { signal: controller.signal, capture: true };
            const schedule = event => {
              if (event.target instanceof Node && body.contains(event.target)) return;
              cancelAnimationFrame(frame);
              frame = requestAnimationFrame(place);
            };
            window.addEventListener('scroll', schedule, options);
            window.addEventListener('resize', schedule, options);
            // Safari moves no focus when plain text is tapped, so a blur alone would leave the note open.
            // A scroll ends in no pointerup, and the note follows it. The event itself tells a tap in
            // here from one elsewhere: a closed shadow root hides its target.
            let inside;
            wrapper.addEventListener('pointerup', event => { inside = event; }, options);
            document.addEventListener('pointerup', event => {
              if (event.pointerType === 'touch' && event !== inside) hide();
            }, { signal: controller.signal });
            const anchored = root.closest('[data-perk-anchored]');
            anchored?.addEventListener('perk-close', hide, options);
            // A reference panel opening or closing in the same tooltip closes the note.
            anchored?.addEventListener('reference-overlay-open', hide, options);
            // Esc closes the note before its tooltip.
            anchored?.addEventListener('perk-escape', event => { event.preventDefault(); hide(); }, options);
            place();
          };
          // Pointer: open after a 150 ms rest, close 250 ms after leaving the term and its note. A click pins it.
          const track = event => { if (body.hidden) pointer = { x: event.clientX, y: event.clientY }; };
          wrapper.onpointermove = event => { if (event.pointerType !== 'touch') track(event); };
          wrapper.onpointerenter = event => {
            if (event.pointerType === 'touch') return;
            track(event);
            clearTimeout(closeTimer);
            if (body.hidden) openTimer = setTimeout(show, 150);
          };
          wrapper.onpointerleave = () => { pointer = undefined; clearTimeout(openTimer); if (!pinned) closeTimer = setTimeout(hide, 250); };
          result.onfocus = show; result.onblur = hide;
          result.onclick = () => {
            if (body.hidden) { show(); pinned = true; } else if (!pinned) pinned = true; else hide();
          };
          result.onkeydown = event => { if (event.key === 'Escape' && !body.hidden) { event.stopPropagation(); hide(); } };
        }
        wrapper.append(result);
        if (opts.notes !== 'expand') wrapper.append(body);
        decorate(wrapper, part); return wrapper;
      }
    } else if (part.link) {
      const url = safeUrl(part.link);
      result = node(opts.interactive && url ? 'a' : 'span', part.text || '', opts.interactive && url ? 'clarity-link' : '');
      if (opts.interactive && url) { result.href = url; result.rel = 'noreferrer'; }
    }
    if (entry) result.dataset.clarityDetail = String(entry.n);
    if (entry && opts.notes === 'numbered') result.append(node('sup', '[' + entry.n + ']', 'clarity-marker'));
    if (!hasIcon(symbol)) decorate(result, part);
    return result;
  };
  for (const line of lines || []) {
    expansions = [];
    if (opts.nested && root.childNodes.length) root.append(document.createTextNode(' '));
    const row = node(opts.nested ? 'span' : 'div', null, line.spacer ? 'clarity-line clarity-spacer' : 'clarity-line');
    decorate(row, line);
    const parts = (line.parts || []).flatMap(opts.elementSymbols ? withElementSymbol : part => [part]).flatMap(part => !part.symbol && !part.note && !part.link && part.text?.includes('🡅')
      ? enhancedArrowSlices(part.text).map(({ from, to, arrow }) => arrow
        ? { symbol: 'enhancedArrow' }
        : { ...part, text: part.text.slice(from, to) })
      : [part]);
    if (parts.some(part => hasIcon(symbolOf(part)))) {
      const layout = parts.map(part => ({
        text: part.text,
        symbol: symbolOf(part) === 'arrow' ? 'arrow' : hasIcon(symbolOf(part)) ? 'icon' : undefined,
        atomic: Boolean(part.note || part.link),
      }));
      const drawSlice = ({ index, from, to }) => {
        const part = parts[index];
        return draw(from === 0 && to === (part.text || '').length
          ? part : { ...part, text: part.text.slice(from, to) });
      };
      const runs = wrapRuns(layout, arrowGlueLimit);
      for (const { glued, slices } of runs) {
        if (!glued) {
          row.append(...slices.map(drawSlice));
          continue;
        }
        const group = node('span', null, slices.some(slice => layout[slice.index].atomic)
          ? 'clarity-glue clarity-glue-wraps' : 'clarity-glue');
        for (const edge of wrapEdges(layout, slices)) {
          const target = edge.glued ? node('span', null, 'clarity-join') : group;
          const drawn = edge.slices.map(drawSlice);
          const symbols = layout[edge.slices.at(-1).index].atomic
            ? edge.slices.findIndex(slice => !layout[slice.index].symbol) : 0;
          if (symbols > 0) target.append(heldSymbols(drawn.splice(0, symbols)));
          target.append(...drawn);
          if (edge.glued) group.append(target);
        }
        row.append(group);
      }
    } else row.append(...parts.map(draw));
    root.append(row);
    root.append(...expansions);
  }
  return root;
}
export function renderDetails(lines, options = {}) {
  const list = node('ol', null, 'clarity-details');
  for (const entry of details(lines)) {
    const item = node('li'); item.value = entry.n; item.dataset.clarityDetail = String(entry.n);
    item.append(node('strong', entry.label + ': '));
    if (entry.note) item.append(renderDom(entry.note, { ...options, notes: 'inline', nested: true }));
    else {
      const url = safeUrl(entry.link);
      const address = node(options.interactive === false || !url ? 'span' : 'a', url || 'Unsafe link omitted');
      if (address.tagName === 'A') { address.href = url; address.rel = 'noreferrer'; }
      item.append(address);
    }
    list.append(item);
  }
  return list;
}
`;
