import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { GlobalFindController } from './globalFind/controller';
import { keyboardLift } from '../../ui/useKeyboardInset';
import { globalFindHost } from './globalFind/host';
import { EditorView, runScopeHandlers, type Panel, type ViewUpdate } from '@codemirror/view';
import {
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  SearchQuery,
  selectMatches,
  setSearchQuery,
  closeSearchPanel,
} from '@codemirror/search';
import { leftAlone, replaceMatch, replaceMatches, visibleFind } from './visibleFind';

/**
 * The find and replace widget: one compact row at the top right of the text (find field with its
 * Aa / ab / .* toggles inside it, "n of m", previous, next, close) and, behind the chevron, a
 * second row for replace. It is a CodeMirror panel, so it lives inside the editor view: stepping
 * from tooltip to tooltip never remounts it, and the built-in commands (Ctrl+F, F3, Esc, ...)
 * drive it unchanged.
 *
 * "n of m" is the only costly part, so it is never computed on the input path: it is rescanned
 * after the document or the query stops changing (a quiet period, then in slices that yield), and
 * moving between matches only looks the selection up in the list from the last scan.
 */

/** Matches counted before the count reads "1000+". */
export const maxCounted = 1000;
/** Quiet time after a query change before the matches are recounted. */
const queryQuietMs = 60;
/**
 * Quiet time after a document change (typing, or stepping to another entry): longer than the gap
 * between keys or steps, so a count never lands inside either; it follows when they pause.
 */
const documentQuietMs = 350;
/** Longest uninterrupted stretch of one counting slice. */
const sliceMs = 4;

export const setReplaceOpen = StateEffect.define<boolean>();

/** Whether the replace row is showing; remembered with the rest of the find state. */
export const replaceOpenField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setReplaceOpen)) return effect.value;
    return value;
  },
});

export function replaceRowOpen(state: EditorView['state']): boolean {
  return state.field(replaceOpenField, false) ?? false;
}

export interface MatchList {
  from: number[];
  to: number[];
  /** True when counting stopped at the cap. */
  capped: boolean;
}

/** The index of the match that is exactly the selection, or -1. */
export function currentMatch(list: MatchList, from: number, to: number): number {
  let low = 0;
  let high = list.from.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (list.from[mid] < from) low = mid + 1;
    else if (list.from[mid] > from) high = mid - 1;
    else return list.to[mid] === to ? mid : -1;
  }
  return -1;
}

/** What the count reads for a scanned list and the selection (pure, for tests). */
export function countLabel(
  list: MatchList | null,
  selection: { from: number; to: number },
  search: string,
  valid: boolean,
): string {
  if (!search) return '';
  if (!valid) return 'Invalid';
  if (!list) return '';
  if (!list.from.length) return 'No results';
  const total = list.capped ? `${maxCounted}+` : String(list.from.length);
  const at = currentMatch(list, selection.from, selection.to);
  return `${at < 0 ? '?' : at + 1} of ${total}`;
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string> = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

const toggle = (name: string, label: string, title: string, glyph: string) =>
  element(
    'button',
    {
      type: 'button',
      name,
      class: 'fw-toggle',
      'aria-label': label,
      title,
      'aria-pressed': 'false',
    },
    [glyph],
  );

/**
 * Icons are drawn paths, not text glyphs: arrows and crosses come from a fallback font, and loading
 * one on the first open cost the widget a visible part of its first paint.
 */
const icons = {
  up: 'M8 12.5v-9M4.5 7 8 3.5 11.5 7',
  down: 'M8 3.5v9M4.5 9 8 12.5 11.5 9',
  close: 'M4 4l8 8M12 4l-8 8',
  chevron: 'M6 3.5 10.5 8 6 12.5',
} as const;
function icon(name: keyof typeof icons): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'fw-icon');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', icons[name]);
  svg.append(path);
  return svg;
}

const action = (name: string, label: string, title: string, glyph: keyof typeof icons) =>
  element('button', { type: 'button', name, class: 'fw-button', 'aria-label': label, title }, [
    icon(glyph),
  ]);

const widgets = new WeakMap<HTMLElement, FindWidget>();

class FindWidget implements Panel {
  readonly dom: HTMLElement;
  readonly top = true;
  private readonly search: HTMLInputElement;
  private readonly field: HTMLElement;
  private readonly replace: HTMLInputElement;
  private readonly count: HTMLElement;
  /** What Replace or Replace all left as it is, until the text or the search changes. */
  private readonly note = element('p', { class: 'fw-note', hidden: '' });
  private readonly flags: Record<'case' | 'word' | 're', HTMLButtonElement>;
  private readonly expand: HTMLButtonElement | null;
  private query: SearchQuery;
  private list: MatchList | null = null;
  private quiet: ReturnType<typeof setTimeout> | undefined;
  private run = 0;
  private settle: ReturnType<typeof setTimeout>[] = [];
  private global: GlobalFindController | undefined;

  constructor(private readonly view: EditorView) {
    this.query = getSearchQuery(view.state);
    const readOnly = view.state.readOnly;
    this.search = element('input', {
      name: 'search',
      class: 'fw-input',
      placeholder: 'Find',
      'aria-label': 'Find',
      'main-field': 'true',
      autocomplete: 'off',
      spellcheck: 'false',
      autocapitalize: 'off',
      form: '',
    });
    this.replace = element('input', {
      name: 'replace',
      class: 'fw-input',
      placeholder: 'Replace',
      'aria-label': 'Replace',
      autocomplete: 'off',
      spellcheck: 'false',
      autocapitalize: 'off',
      form: '',
    });
    this.flags = {
      case: toggle('case', 'Match case', 'Match case (Alt+C)', 'Aa'),
      word: toggle('word', 'Match whole word', 'Match whole word (Alt+W)', 'ab'),
      re: toggle('re', 'Use regular expression', 'Use regular expression (Alt+R)', '.*'),
    };
    this.count = element('span', {
      class: 'fw-count',
      role: 'status',
      'aria-live': 'polite',
    });
    this.expand = readOnly
      ? null
      : element(
          'button',
          {
            type: 'button',
            name: 'toggleReplace',
            class: 'fw-expand',
            'aria-label': 'Toggle replace',
            title: 'Toggle replace (Ctrl+H)',
            'aria-expanded': 'false',
          },
          [element('span', { class: 'fw-chevron', 'aria-hidden': 'true' }, [icon('chevron')])],
        );
    this.field = element('div', { class: 'fw-field' }, [
      this.search,
      this.flags.case,
      this.flags.word,
      this.flags.re,
    ]);
    const find = element('div', { class: 'fw-find' }, [
      this.field,
      element('div', { class: 'fw-nav' }, [
        this.count,
        action('prev', 'Previous match', 'Previous match (Shift+Enter)', 'up'),
        action('next', 'Next match', 'Next match (Enter)', 'down'),
        action('closeFind', 'Close', 'Close (Escape)', 'close'),
      ]),
    ]);
    const rows: Node[] = [find];
    if (!readOnly) {
      rows.push(
        element('div', { class: 'fw-replace' }, [
          element('div', { class: 'fw-field' }, [this.replace]),
          element(
            'button',
            {
              type: 'button',
              name: 'replace',
              class: 'fw-button fw-text',
              'aria-label': 'Replace',
              title: 'Replace (Enter)',
            },
            ['Replace'],
          ),
          element(
            'button',
            {
              type: 'button',
              name: 'replaceAll',
              class: 'fw-button fw-text',
              'aria-label': 'Replace all',
              title: 'Replace all (Ctrl+Alt+Enter)',
            },
            ['All'],
          ),
        ]),
        this.note,
      );
    }
    this.dom = element(
      'div',
      {
        class: 'cm-search',
        role: 'search',
        'aria-label': 'Find and replace',
        // The editor keeps the caret and matches clear of its overlays (scrollMargins.ts).
        'data-editor-overlay': '',
      },
      [...(this.expand ? [this.expand] : []), element('div', { class: 'fw-rows' }, rows)],
    );
    widgets.set(this.dom, this);
    if (view.state.facet(globalFindHost)?.navigate())
      this.global = new GlobalFindController(
        view,
        this.dom,
        this.dom.querySelector('.fw-rows')!,
        this.search,
        () => {
          this.setReplaceShown(this.global?.scope === 'entry' && replaceRowOpen(view.state));
          this.sync(getSearchQuery(view.state));
          this.rescan(0);
        },
      );
    this.dom.addEventListener('keydown', (event) => this.keydown(event));
    this.dom.addEventListener('input', () => this.commit());
    this.dom.addEventListener('change', () => this.commit());
    this.dom.addEventListener('click', (event) => this.click(event));
    this.sync(this.query);
    // Building a panel happens inside an update: only the DOM is set here, the state follows.
    this.setReplaceShown(replaceRowOpen(view.state));
    this.rescan(0);
  }

  mount() {
    // Opening takes focus into the find field (select() alone does not do that everywhere).
    this.search.focus();
    this.search.select();
  }

  destroy() {
    this.global?.destroy();
    window.removeEventListener('scroll', this.onScroll, true);
    for (const timer of this.settle) clearTimeout(timer);
    this.run++;
    clearTimeout(this.quiet);
  }

  private setReplaceShown(open: boolean) {
    if (!this.expand) return;
    this.dom.dataset.replace = open ? 'open' : 'closed';
    this.expand.setAttribute('aria-expanded', String(open));
  }

  /** The replace row, shown or hidden; the state field (and so the remembered state) follows. */
  showReplace(open: boolean) {
    this.setReplaceShown(open);
    if (replaceRowOpen(this.view.state) !== open)
      this.view.dispatch({ effects: setReplaceOpen.of(open) });
  }

  focusReplace() {
    this.global?.setScope('entry');
    this.showReplace(true);
    this.replace.focus();
    this.replace.select();
  }

  private sync(query: SearchQuery) {
    this.query = query;
    if (this.search.value !== query.search) this.search.value = query.search;
    if (this.replace.value !== query.replace) this.replace.value = query.replace;
    this.flags.case.setAttribute('aria-pressed', String(query.caseSensitive));
    this.flags.re.setAttribute('aria-pressed', String(query.regexp));
    this.flags.word.setAttribute('aria-pressed', String(query.wholeWord));
    const invalid =
      Boolean(query.search) && !query.valid && (!this.global || this.global.scope === 'entry');
    this.search.toggleAttribute('data-invalid', invalid);
    this.field.toggleAttribute('data-invalid', invalid);
  }

  private commit() {
    const query = new SearchQuery({
      search: this.search.value,
      replace: this.replace.value,
      caseSensitive: this.flags.case.getAttribute('aria-pressed') === 'true',
      regexp: this.flags.re.getAttribute('aria-pressed') === 'true',
      wholeWord: this.flags.word.getAttribute('aria-pressed') === 'true',
    });
    if (query.eq(this.query)) return;
    this.view.dispatch({ effects: setSearchQuery.of(query) });
  }

  private flip(name: 'case' | 'word' | 're') {
    const button = this.flags[name];
    button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
    this.commit();
  }

  private click(event: MouseEvent) {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[name]');
    if (!button) return;
    const view = this.view;
    switch (button.name) {
      case 'case':
      case 'word':
      case 're':
        this.flip(button.name);
        this.search.focus();
        break;
      case 'next':
        if (this.global && this.global.scope !== 'entry') {
          this.global.step(1);
          this.search.focus();
        } else findNext(view);
        break;
      case 'prev':
        if (this.global && this.global.scope !== 'entry') {
          this.global.step(-1);
          this.search.focus();
        } else findPrevious(view);
        break;
      case 'closeFind':
        closeSearchPanel(view);
        break;
      case 'replace':
        replaceMatch(view);
        break;
      case 'replaceAll':
        replaceMatches(view);
        break;
      case 'toggleReplace':
        if (this.dom.dataset.replace === 'open') {
          this.showReplace(false);
          this.search.focus();
        } else this.focusReplace();
        break;
    }
  }

  private keydown(event: KeyboardEvent) {
    const key = event.key;
    const mod = event.ctrlKey || event.metaKey;
    const view = this.view;
    if (this.global?.keydown(event)) {
      event.preventDefault();
      return;
    }
    if (runScopeHandlers(view, event, 'search-panel')) {
      event.preventDefault();
      return;
    }
    // Plain Enter belongs to the two fields; on a button it keeps its own meaning (activate it).
    const inField = event.target === this.search || event.target === this.replace;
    if (key === 'Enter' && !event.isComposing && (inField || event.altKey)) {
      event.preventDefault();
      if (mod && event.altKey) replaceMatches(view);
      else if (event.altKey) selectMatches(view);
      else if (event.target === this.replace) replaceMatch(view);
      else (event.shiftKey ? findPrevious : findNext)(view);
      return;
    }
    if (event.altKey && !mod) {
      const flag = ({ c: 'case', w: 'word', r: 're' } as const)[key.toLowerCase() as 'c'];
      if (flag) {
        event.preventDefault();
        this.flip(flag);
      }
    }
  }

  update(update: ViewUpdate) {
    this.global?.update();
    let queryChanged = false;
    let note = '';
    for (const tr of update.transactions)
      for (const effect of tr.effects) {
        if (effect.is(leftAlone)) note = effect.value;
        if (effect.is(setSearchQuery)) {
          if (!effect.value.eq(this.query)) this.sync(effect.value);
          queryChanged = true;
        } else if (effect.is(setReplaceOpen)) this.setReplaceShown(effect.value);
      }
    if (note || queryChanged || update.docChanged) {
      this.note.textContent = note;
      this.note.hidden = !note;
    }
    if (
      update.transactions.some(
        (tr) => tr.isUserEvent('select.search') || tr.isUserEvent('input.replace'),
      )
    )
      this.avoid();
    if (queryChanged || update.docChanged) {
      this.list = null;
      this.rescan(queryChanged ? queryQuietMs : documentQuietMs);
    } else if (update.selectionSet) this.paint();
  }

  /**
   * After a find or replace command lands on a match, keep that match in view: if the widget sits
   * on it, the widget moves (to the other side, or just below the match) instead of the
   * text, which never moves. Only commands trigger it, so typing never pays for the measurement.
   */
  private avoid() {
    this.place();
    // A scroll the command started (a phone's page) lands a frame later: place it again on every
    // scroll event until things settle, so the first frame after the scroll is already clear.
    for (const timer of this.settle) clearTimeout(timer);
    window.addEventListener('scroll', this.onScroll, { capture: true, passive: true });
    this.settle = [120, 400, 700].map((delay, index, all) =>
      setTimeout(() => {
        this.place();
        if (index === all.length - 1) window.removeEventListener('scroll', this.onScroll, true);
      }, delay),
    );
  }

  private readonly onScroll = () => this.place();

  private place() {
    const view = this.view;
    view.requestMeasure({
      key: this,
      read: () => {
        const selection = view.state.selection.main;
        const from = view.coordsAtPos(selection.from, 1);
        const to = view.coordsAtPos(selection.to, -1);
        if (!from || !to) return null;
        const editor = view.dom.getBoundingClientRect();
        const strip = (this.dom.parentElement ?? this.dom).getBoundingClientRect();
        const box = this.dom.getBoundingClientRect();
        const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        return {
          match: placeMatch(from, to, editor),
          editor,
          strip,
          width: box.width,
          height: box.height,
          pad: { x: 0.875 * root, left: 0.5 * root, y: 0.25 * root },
          view: window.innerHeight - keyboardLift(),
          now: { side: this.dom.dataset.side === 'left' ? ('left' as const) : ('right' as const) },
        };
      },
      write: (measured) => {
        if (!measured) return;
        const choice = chooseSpot(measured);
        this.dom.dataset.side = choice.side;
        this.dom.style.setProperty('--fw-y', `${Math.round(choice.offset)}px`);
      },
    });
  }

  /** Recount after a quiet period; any newer change cancels a count still running. */
  private rescan(delay: number) {
    const token = ++this.run;
    clearTimeout(this.quiet);
    if (this.global && this.global.scope !== 'entry') return;
    const start = () => {
      if (token !== this.run) return;
      const state = this.view.state;
      const query = getSearchQuery(state);
      const list: MatchList = { from: [], to: [], capped: false };
      if (!query.search || !query.valid) {
        this.finish(list);
        return;
      }
      const cursor = query.getCursor(state);
      const slice = () => {
        if (token !== this.run) return;
        const began = performance.now();
        for (let counted = 1; ; counted++) {
          const next = cursor.next();
          if (next.done) break;
          list.from.push(next.value.from);
          list.to.push(next.value.to);
          if (list.from.length >= maxCounted) {
            list.capped = true;
            break;
          }
          if (counted % 32 === 0 && performance.now() - began > sliceMs) {
            this.quiet = setTimeout(slice, 0);
            return;
          }
        }
        this.finish(list);
      };
      slice();
    };
    if (delay) this.quiet = setTimeout(start, delay);
    else start();
  }

  private finish(list: MatchList) {
    this.list = list;
    this.paint();
  }

  private paint() {
    const query = getSearchQuery(this.view.state);
    const text = countLabel(this.list, this.view.state.selection.main, query.search, query.valid);
    if (this.count.textContent !== text) this.count.textContent = text;
    this.count.toggleAttribute('data-empty', text === 'No results' || text === 'Invalid');
  }
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The selected match as a box: its own span on one line, the full width when it spans lines. */
export function placeMatch(from: Box, to: Box, editor: Box): Box {
  const top = Math.min(from.top, to.top);
  const bottom = Math.max(from.bottom, to.bottom);
  return from.top === to.top
    ? { left: Math.min(from.left, to.left), right: Math.max(from.right, to.right), top, bottom }
    : { left: editor.left, right: editor.right, top, bottom };
}

interface Spot {
  match: Box;
  editor: Box;
  strip: Box;
  width: number;
  height: number;
  pad: { x: number; left: number; y: number };
  view: number;
  now: { side: 'left' | 'right' };
}

/**
 * Where the widget goes so the match stays visible: its current place if that is clear, else the
 * other side, else just below the match (kept inside the editor and the window).
 * `offset` is how far below its resting place (the top of the strip) the widget sits.
 */
export function chooseSpot(spot: Spot): { side: 'left' | 'right'; offset: number } {
  const { match, editor, strip, width, height, pad } = spot;
  const other = spot.now.side === 'left' ? 'right' : 'left';
  const rest = strip.top + pad.y;
  const limit = Math.min(editor.bottom, spot.view);
  const clear = (side: 'left' | 'right', top: number) => {
    const left = side === 'right' ? editor.right - pad.x - width : editor.left + pad.left;
    const right = left + width;
    const inside = top >= strip.top && top + height <= limit;
    const overlaps =
      match.left < right + 2 &&
      match.right > left - 2 &&
      match.top < top + height + 2 &&
      match.bottom > top - 2;
    return inside && !overlaps;
  };
  const tops = [rest, match.bottom + pad.y];
  for (const top of tops)
    for (const side of [spot.now.side, other] as const)
      if (clear(side, top)) return { side, offset: top - rest };
  return { side: 'right', offset: 0 };
}

/** Ctrl+H: open the find widget with the replace row showing and the replace field focused. */
export function openReplace(view: EditorView): boolean {
  if (view.state.readOnly) return openSearchPanel(view);
  openSearchPanel(view);
  const dom = view.dom.querySelector<HTMLElement>('.cm-search');
  const widget = dom && widgets.get(dom);
  if (!widget) return false;
  widget.focusReplace();
  return true;
}

/** Replaces the default panel with the compact widget; spread into the search() configuration. */
export function findWidgetPanel(view: EditorView): Panel {
  return new FindWidget(view);
}

export const findWidgetExtension: Extension = [replaceOpenField, visibleFind];
