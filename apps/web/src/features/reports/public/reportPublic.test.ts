import { displayRevision, displayText } from '@clarity/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  anchorFor,
  browserLang,
  dropMarks,
  emptyDraft,
  isWholeLine,
  lineMark,
  markRange,
  reanchorDraft,
  wordAt,
  wordsOf,
  type DraftNote,
} from './draft';
import { pickerEntries, searchEntries } from './ReportPicker';
import { warmFeedbackItemRoute } from './ReportPublicPage';
import { loadReportRender, renderLines } from './tooltipRender';
import { loadReportCatalog, type ReportCatalog } from '../../../services/reports';
import { requestReportCatalog } from '../../../services/reportCatalogRequest';

const facet =
  'Collecting Elemental Pickups or destroying a <strand/>Tangle grants energy:\n• <arc/>Ionic Traces, <solar/>Firesprites: 7.5% Light Transcendence Energy \n• <stasis/>Stasis Shards: 5% Darkness';
const globals = { variables: '', titles: '' };

describe('render offsets', () => {
  it('match the core display text for icons, titles, tables, and colours', () => {
    for (const text of [
      facet,
      'A <bold Bold /> and <yellow yellow /> word',
      'Use <title Scorch [Burning damage over time] /> well',
      '< table >\n| a | b |\n| c | d |\n<$>\nAfter the table',
      '🡅 Café <solar/>',
    ]) {
      const rendered = renderLines(text, globals);
      expect(rendered.text).toBe(displayText(text, globals));
      for (const [part, start] of rendered.partOffsets)
        expect(rendered.text.slice(start, start + part.text!.length)).toBe(part.text);
    }
  });
});

describe('marking rules', () => {
  const display = displayText(facet, globals);
  const { lines } = renderLines(facet, globals);
  it('marks a line without its bullet and narrows to a word with number punctuation', () => {
    const whole = lineMark(display, lines[1])!;
    expect(display.slice(whole.start, whole.end)).toBe(
      'Ionic Traces, Firesprites: 7.5% Light Transcendence Energy',
    );
    expect(isWholeLine(display, lines[1], whole)).toBe(true);
    const at = display.indexOf('7.5%') + 1;
    const word = wordAt(display, lines[1], at)!;
    expect(display.slice(word.start, word.end)).toBe('7.5%');
    const colon = display.indexOf('Firesprites:') + 2;
    const fire = wordAt(display, lines[1], colon)!;
    expect(display.slice(fire.start, fire.end)).toBe('Firesprites');
    expect(wordsOf(display, lines[1]).map((w) => display.slice(w.start, w.end))[0]).toBe('Ionic');
  });
  it('merges overlapping marks into the earlier note and caps at five', () => {
    let notes: DraftNote[] = [];
    notes = markRange(notes, { start: 0, end: 10 }, 'en').notes;
    notes = markRange(notes, { start: 20, end: 30 }, 'en').notes;
    notes[0].text = 'one';
    notes[1].text = 'two';
    const merged = markRange(notes, { start: 5, end: 25 }, 'en');
    expect(merged.notes).toHaveLength(1);
    expect(merged.notes[0]).toMatchObject({ mark: { start: 0, end: 30 }, text: 'one two' });
    let many: DraftNote[] = [];
    for (let i = 0; i < 6; i++)
      many = markRange(many, { start: i * 10, end: i * 10 + 5 }, 'de').notes;
    expect(many).toHaveLength(5);
    expect(many[0].category).toBe('translation');
  });
  it('re-anchors a restored draft by quote: exact, moved, or Re-mark', async () => {
    const rev = await displayRevision(display);
    const mark = {
      start: display.indexOf('Firesprites'),
      end: display.indexOf('Firesprites') + 11,
    };
    const note: DraftNote = { id: 'a', category: 'other', text: 'x', mark };
    const draft = {
      ...emptyDraft('en'),
      notes: [note],
      anchors: { a: anchorFor(display, rev, lines, mark) },
    };
    expect(reanchorDraft(draft, display, rev).notes[0].mark).toEqual(mark);
    const moved = 'New first line\n' + display;
    const movedRev = await displayRevision(moved);
    const again = reanchorDraft(draft, moved, movedRev).notes[0].mark!;
    expect(moved.slice(again.start, again.end)).toBe('Firesprites');
    const gone = reanchorDraft(draft, 'Different text', 'f'.repeat(16)).notes[0];
    expect(gone).toMatchObject({ mark: null, remark: 'Firesprites', text: 'x' });
    const switched = dropMarks(draft, display, 'de');
    expect(switched.notes[0]).toMatchObject({ mark: null, remark: 'Firesprites', text: 'x' });
    expect(switched.lang).toBe('de');
  });
  it('maps browser languages onto the data languages', () => {
    expect(browserLang(['de-DE'])).toBe('de');
    expect(browserLang(['pt-PT'])).toBe('pt-br');
    expect(browserLang(['zh-TW'])).toBe('zh-cht');
    expect(browserLang(['zh-Hans-CN'])).toBe('zh-chs');
    expect(browserLang(['es-MX'])).toBe('es-mx');
    expect(browserLang(['nl', 'xx'])).toBe('en');
  });
});

const commit = 'a'.repeat(40);
const catalog: ReportCatalog = {
  v: 1,
  sourceCommit: commit,
  items: {
    '1': {
      owner: 1,
      langs: ['en'],
      variant: 'base',
      name: 'Global exports',
      icon: '',
      category: 'none',
      type: 'none',
    },
    '100': {
      owner: 100,
      langs: ['en'],
      variant: 'base',
      name: 'Base Perk',
      icon: '/i.png',
      category: 'weapon-trait',
      type: 'Weapon Trait',
    },
    '101': {
      owner: 100,
      langs: ['en'],
      variant: 'enhanced',
      name: 'Base Perk',
      icon: '/i.png',
      category: 'weapon-trait-enhanced',
      type: 'Weapon Trait Enhanced',
    },
    '102': {
      owner: 100,
      langs: ['en'],
      variant: 'base',
      name: 'Base Perk',
      icon: '/i.png',
      category: 'weapon-trait',
      type: 'Weapon Trait',
    },
    '200': {
      owner: 300,
      langs: ['en'],
      variant: 'override:200',
      name: 'Override Perk',
      icon: '',
      category: 'weapon-trait-enhanced',
      type: 'Weapon Trait Enhanced',
    },
    '300': {
      owner: 300,
      langs: ['en'],
      variant: 'base',
      name: 'Shared Source',
      icon: '',
      category: 'weapon-trait',
      type: 'Weapon Trait',
    },
  },
};
const files: Record<number, Record<string, string>> = {
  1: { en: '' },
  2: { en: 'var dmg = 40' },
  3: { en: '' },
  100: { en: 'Deals #dmg damage.\nenhanced (\n#e Extra line.\n)' },
  200: { en: 'import main from 300' },
  300: { en: 'Shared source text.' },
};

describe('loadReportRender', () => {
  afterEach(() => vi.unstubAllGlobals());
  const stubFetch = () =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const match = /\/([a-f0-9]{40})\/tooltips\/(\d+)\.json$/.exec(url);
        expect(match?.[1]).toBe(commit);
        const text = files[Number(match![2])];
        return text
          ? new Response(
              JSON.stringify({
                text: Object.fromEntries(Object.entries(text).map(([l, t]) => [l, { text: t }])),
              }),
            )
          : new Response('', { status: 404 });
      }),
    );
  it('renders base and enhanced variants with their types and globals', async () => {
    stubFetch();
    const base = (await loadReportRender(100, 'en', catalog))!;
    expect(base.display).toBe('Deals 40 damage.');
    const enhanced = (await loadReportRender(101, 'en', catalog))!;
    expect(enhanced.display).toContain('Extra line.');
    expect(enhanced.rev).toMatch(/^[a-f0-9]{16}$/);
    expect(enhanced.dataCommit).toBe(commit);
  });
  it('resolves alias imports using the same live catalog as the rendered identity', async () => {
    stubFetch();
    const aliased = {
      ...catalog,
      items: {
        ...catalog.items,
        201: { ...catalog.items[200], variant: 'override:500' },
        400: { ...catalog.items[300], owner: 300 },
      },
    };
    files[500] = { en: 'import main from 400' };
    const slim = await loadReportRender(201, 'en', aliased);
    expect(slim?.display).toBe('Shared source text.');
    delete files[500];
  });
  it('writes numbers as the language of the shown text does', async () => {
    stubFetch();
    files[110] = { en: 'Deals 4.5 damage.', de: 'Verursacht 4.5 Schaden.' };
    const numbers = {
      ...catalog,
      items: { ...catalog.items, 110: { ...catalog.items[100], owner: 110 } },
    };
    expect((await loadReportRender(110, 'de', numbers))!.display).toBe('Verursacht 4,5 Schaden.');
    expect((await loadReportRender(110, 'en', numbers))!.display).toBe('Deals 4.5 damage.');
    // English stands in for French: it keeps its numbers.
    expect((await loadReportRender(110, 'fr', numbers))!.display).toBe('Deals 4.5 damage.');
    delete files[110];
    // An old translation keeps its own words and their numbers, as in the reports pane.
    const { fetch: plain } = globalThis;
    vi.stubGlobal('fetch', async (url: string) =>
      url.endsWith('/tooltips/111.json')
        ? new Response(
            JSON.stringify({
              text: {
                en: { text: 'Deals 4.5 damage.', updatedAt: '2026-12-01T00:00:00Z' },
                de: { text: 'Verursacht 4.5 Schaden.', sourceUpdatedAt: '2026-01-01T00:00:00Z' },
              },
            }),
          )
        : plain(url),
    );
    const old = {
      ...catalog,
      items: { ...catalog.items, 111: { ...catalog.items[100], owner: 111 } },
    };
    expect((await loadReportRender(111, 'de', old))!.display).toBe('Verursacht 4,5 Schaden.');
  });
  it('shows linked numbers from the English of the text they stand in', async () => {
    stubFetch();
    const { fetch: plain } = globalThis;
    const at = '2026-12-01T00:00:00Z';
    const file = (en: string, de: string, sourceUpdatedAt = at) => ({
      text: { en: { text: en, updatedAt: at }, de: { text: de, sourceUpdatedAt } },
    });
    const own = 'import main from 121\nVerursacht #{=1} Schaden und 7.5.';
    const linked: Record<number, unknown> = {
      120: file('Deals 4.5 damage.', own),
      121: file('Shared 2.25.', 'Geteilt #{=1}.'),
      // Only the English imports the shared text.
      122: file(
        'import main from 121\nDeals 4.5 damage.',
        'Verursacht #{=1} Schaden und 7.5.',
        '2026-01-01T00:00:00Z',
      ),
    };
    vi.stubGlobal('fetch', async (url: string) => {
      const hash = Number(/tooltips\/(\d+)\.json$/.exec(url)?.[1]);
      return linked[hash] ? new Response(JSON.stringify(linked[hash])) : plain(url);
    });
    const items = { ...catalog.items };
    for (const hash of [120, 121, 122]) items[hash] = { ...catalog.items[100], owner: hash };
    const shown = async (hash: number) =>
      (await loadReportRender(hash, 'de', { ...catalog, items }))!.display;
    expect(await shown(120)).toBe('Geteilt 2,25.\nVerursacht 4,5 Schaden und 7,5.');
    // An old translation with a linked number shows its English, as the editor preview does.
    expect(await shown(122)).toBe('Geteilt 2.25.\nDeals 4.5 damage.');
  });
  it('shows the language that apps show where the catalog says so', async () => {
    stubFetch();
    const { fetch: plain } = globalThis;
    const at = '2026-12-01T00:00:00Z';
    const file = (en: string, de: string, extra = {}) => ({
      text: {
        en: { text: en, updatedAt: at, ...extra },
        // Old by the older rule, which has no say here.
        de: { text: de, sourceUpdatedAt: '2026-01-01T00:00:00Z' },
      },
    });
    const files: Record<number, unknown> = {
      130: file('import main from 131\nDeals 4.5.', 'import main from 131\nVerursacht #{=1}.'),
      131: file('Shared 2.25.', 'Geteilt #{=1}.'),
      // Nothing can write its linked number any more.
      132: file('Deals much.', 'Verursacht #{=1} Schaden 1.5.', {
        numbers: { ids: [], next: 2, retired: { 1: null } },
      }),
      133: file(' ', 'Nur Deutsch.'),
    };
    vi.stubGlobal('fetch', async (url: string) => {
      const hash = Number(/tooltips\/(\d+)\.json$/.exec(url)?.[1]);
      return files[hash] ? new Response(JSON.stringify(files[hash])) : plain(url);
    });
    const items = { ...catalog.items };
    for (const hash of [130, 131, 132, 133]) items[hash] = { ...catalog.items[100], owner: hash };
    const shown = async (hash: number, english: Record<string, string[]>) => {
      const render = await loadReportRender(hash, 'de', { ...catalog, items, english });
      const { display, lang, seenLang, fallback } = render!;
      expect({ seenLang, fallback }).toEqual({ seenLang: 'de', fallback: false });
      return [display, lang];
    };
    expect(await shown(130, {})).toEqual(['Geteilt 2,25.\nVerursacht 4,5.', 'de']);
    expect(await shown(130, { 130: ['de'] })).toEqual(['Shared 2.25.\nDeals 4.5.', 'en']);
    expect(await shown(130, { 130: ['fr'], 131: ['de'] })).toEqual([
      'Geteilt 2,25.\nVerursacht 4,5.',
      'de',
    ]);
    expect(await shown(132, {})).toEqual(['Deals much.', 'en']);
    // A version with its own text goes by that text, not by its owner's.
    items[131] = { ...items[131], owner: 130, variant: 'override:131' };
    expect(await shown(131, { 130: ['de'] })).toEqual(['Geteilt 2,25.', 'de']);
    expect(await shown(131, { 131: ['de'] })).toEqual(['Shared 2.25.', 'en']);
    // Without a saved English text there is nothing else to show.
    expect(await shown(133, { 133: ['de'] })).toEqual(['Nur Deutsch.', 'de']);
  });
  it('follows imports for overrides and falls back to English', async () => {
    stubFetch();
    const override = (await loadReportRender(200, 'de', catalog))!;
    expect(override.display).toBe('Shared source text.');
    expect(override).toMatchObject({ lang: 'en', seenLang: 'de', fallback: true });
    expect(await loadReportRender(999, 'en', catalog)).toBeUndefined();
    expect(await loadReportRender(1, 'en', catalog)).toBeUndefined();
  });
});

describe('picker', () => {
  it('lists each consumer item once and ranks name prefixes first', () => {
    const entries = pickerEntries(catalog);
    expect(entries.map((e) => e.name)).toEqual([
      'Base Perk',
      'Base Perk',
      'Override Perk',
      'Shared Source',
    ]);
    expect(
      entries.find((e) => e.name === 'Base Perk' && e.category === 'Weapon Traits')?.hash,
    ).toBe(100);
    expect(searchEntries(entries, 'source').map((e) => e.name)).toEqual(['Shared Source']);
    expect(searchEntries(entries, 'per').map((e) => e.name)[0]).toBe('Base Perk');
    expect(searchEntries(entries, '  ')).toEqual([]);
  });
});

describe('the catalog asked for while the form loads', () => {
  afterEach(() => vi.unstubAllGlobals());
  const catalog = { v: 1, sourceCommit: 'a'.repeat(40), items: {} };

  it('serves the first load only: every later load asks again', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(catalog));
    vi.stubGlobal('fetch', fetch);
    requestReportCatalog();
    await expect(loadReportCatalog()).resolves.toEqual(catalog);
    expect(fetch).toHaveBeenCalledTimes(1);
    await loadReportCatalog();
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [, init] of fetch.mock.calls) expect(init).toEqual({ cache: 'no-cache' });
  });

  it('is asked for at once on an item address, and nowhere else', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(catalog));
    vi.stubGlobal('fetch', fetch);
    for (const other of ['', '/mine', '/r/abc', '/3640170453/x'])
      warmFeedbackItemRoute(`#/feedback${other}`);
    expect(fetch).not.toHaveBeenCalled();
    for (const item of ['', '/', '?lang=de']) {
      fetch.mockClear();
      warmFeedbackItemRoute(`#/feedback/3640170453${item}`);
      expect(fetch).toHaveBeenCalledTimes(1);
      await loadReportCatalog();
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it('reports its failure to that load, and the next load asks again', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 503 })),
    );
    requestReportCatalog();
    await expect(loadReportCatalog()).rejects.toThrow('HTTP 503');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(catalog)),
    );
    await expect(loadReportCatalog()).resolves.toEqual(catalog);
  });
});
