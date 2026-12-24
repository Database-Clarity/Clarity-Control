import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseMarkup, type Tooltip } from '@clarity/core';
import { buildLegacy } from '@clarity/export';
import { reports, type ReportsDatabase } from '../../../../worker/src/reports.js';
import type { Env } from '../../../../worker/src/types.js';
import { reportCatalogSchema } from '../../services/reportCatalog';
import { setTranslationAge } from '../../services/translationAge';
import {
  importGlobals,
  previewNumberGlobals,
  versionNumberGlobals,
} from '../../services/tooltipImports';
import type { EditorData } from '../../stores/data';
import { texts } from '../preview/testTexts';
import { anchorFor } from '../reports/public/draft';
import { formatV2Text } from '../../../../../scripts/publisher/testInPlace.js';
import { globalKey, publishedCell } from './globalsPending';
import { reviewGlobals } from './kinds';
import { day, world, type Texts } from './testTranslationWorld';

/**
 * Where the translation age rule and the numbers of a translation meet: the editor preview, Review,
 * the Feedback page with its Worker route, and the published file of one German page, through real
 * publishes.
 */
type World = Awaited<ReturnType<typeof world>>;
const page = 145;
const english = { en: 'Damage 4.5 and 7.25.' };
const kinds: [name: string, german: string][] = [
  ['a plain decimal', 'Schaden 4.5 und 7.25.'],
  ['a linked number', 'Schaden #{=1} und 7.25.'],
];

afterEach(() => {
  setTranslationAge(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Runs a read of the site at the time of the publisher's clock. */
function onSite<T>(w: World, read: (data: EditorData) => T): T {
  const data = w.editorData();
  setTranslationAge(!!data.bundle.translationAge);
  vi.useFakeTimers({ toFake: ['Date'], now: w.time() });
  try {
    return read(data);
  } finally {
    vi.useRealTimers();
  }
}
/** The server writes the document of all variables with every save; the fixture does not. */
function variablesOf(data: EditorData) {
  const variables: Tooltip = { hash: 2, associated: [], text: {} };
  for (const { kind, name, definitions } of data.bundle.globals!.entries)
    for (const lang of kind === 'variables' ? (['en', 'de'] as const) : []) {
      const { body, ...stamp } = definitions[lang] ?? definitions.en!;
      const text = `${variables.text[lang]?.text ?? ''}var ${name} = ${body}\n`;
      variables.text[lang] = { updatedAt: stamp.updatedAt!, updatedBy: 'alice', text };
    }
  return variables;
}
const preview = (w: World) =>
  onSite(w, (data) => {
    const open = data.bundle.tooltips[page]!;
    const tooltips = { ...data.bundle.tooltips, 2: variablesOf(data) };
    const saved = { ...data, bundle: { ...data.bundle, tooltips } };
    const globals = previewNumberGlobals(open, 'de', importGlobals(saved, {}, 'de'));
    return texts(parseMarkup(open.text.de!.text, globals).lines);
  });
/** As the Review page renders a cell: `next` before the publish, `live` after it. */
const review = (w: World, side: 'live' | 'next', selected: ReadonlySet<number>) =>
  onSite(w, (data) => {
    const tooltip =
      side === 'next'
        ? data.bundle.tooltips[page]!
        : (w.read(`live/tooltips/${page}.json`) as Tooltip);
    const cell = publishedCell(data, tooltip, 'de', side, selected);
    const shared = reviewGlobals(data, cell.language, page, side, selected);
    const globals = versionNumberGlobals(tooltip, 'de', cell.text, shared);
    return texts(parseMarkup(cell.text, globals).lines);
  });
/** A store in which nobody has sent anything yet. */
const statement = (query: string): ReturnType<ReportsDatabase['prepare']> => ({
  bind: () => statement(query),
  first: async <T>() => (query.includes('daily_salt') ? ({ value: '1:salt' } as T) : null),
  all: async () => ({ results: [] }),
  run: async () => ({ meta: { changes: 1 } }),
});
const database: ReportsDatabase = {
  prepare: statement,
  batch: async (all) => all.map(() => ({ results: [], meta: { changes: 1 } })),
  exec: async () => undefined,
};
let owners = 0;
/**
 * The Feedback page in German, from the lists the publisher wrote. The Worker must accept a marked
 * note on exactly the text shown, and refuse one for German while the page shows English.
 */
async function feedback(w: World) {
  const data = w.editorData();
  const lists = w.git.tree(w.pub.head('editor-data-bundle'));
  const catalog = reportCatalogSchema.parse(w.pub.read(lists, 'report-items.json'));
  const saved = w.git.tree(catalog.sourceCommit);
  vi.stubGlobal('fetch', async (input: string) => {
    const url = String(input);
    if (url.includes('siteverify'))
      return Response.json({ success: true, action: 'report', hostname: 'site.example' });
    const list = /report-items(\.worker)?\.json$/.exec(url);
    if (list) return new Response(w.git.blob(lists[list[0]]!));
    const path = /tooltips\/\d+\.json$/.exec(url)![0];
    if (path === 'tooltips/2.json') return Response.json(variablesOf(data));
    return saved[path] ? new Response(w.git.blob(saved[path])) : new Response('', { status: 404 });
  });
  const { loadReportRender } = await import('../reports/public/tooltipRender');
  const shown = (await loadReportRender(page, 'de', catalog))!;
  const env = {
    // The Worker keeps the lists of a repository for five minutes.
    ...{ GITHUB_OWNER: `owner${++owners}`, GITHUB_REPO: 'data', DATA_BRANCH: 'editor-data' },
    ...{ SITE_ORIGIN: 'https://site.example', TURNSTILE_SECRET: 'secret', REPORTS_DB: database },
  } as unknown as Env;
  const send = async (lang: string) => {
    const mark = { start: 0, end: 4 };
    const note = {
      category: 'wording',
      text: 'Note',
      anchor: anchorFor(shown.display, shown.rev, shown.lines, mark),
      source: { viewed_hash: page, variant: 'base' },
    };
    const body = {
      ...{ request_id: crypto.randomUUID(), withdraw_secret: 'a'.repeat(43), turnstile: 'token' },
      ...{ viewed_hash: page, owner_hash: page, variant: 'base', lang, rev: shown.rev },
      ...{ data_commit: shown.dataCommit, category: 'wording', note: '', notes: [note], links: [] },
    };
    const init = { method: 'POST', body: JSON.stringify(body) };
    const headers = { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' };
    const request = new Request('https://api.example/reports', { ...init, headers });
    return reports(request, env).then(
      ({ status }) => status,
      (error: { status?: number }) => error.status ?? error,
    );
  };
  expect(await send(shown.lang)).toBe(201);
  if (shown.lang === 'en') expect(await send('de')).toBe(409);
  return { text: texts(shown.markup), lang: shown.lang };
}
function published(w: World) {
  const file = JSON.parse(Buffer.from(buildLegacy(w.live(), 'clarity')).toString());
  return texts(file[page].descriptions.de);
}

/** Publishes, and expects both sides of Review and both files to show `text`. */
async function publish(w: World, text: string, hashes: number[], names: string[] = []) {
  const ids = w.pending().filter(({ name }) => names.includes(name));
  const selected = new Set([...hashes, ...ids.map(({ id }) => globalKey(id))]);
  if (hashes.includes(page)) expect(review(w, 'next', selected)).toBe(text);
  const result = await w.publish(hashes, { globals: names.length > 0, names });
  expect(result.status, JSON.stringify(result)).toBe('done');
  expect(result.globalRefusals ?? []).toEqual([]);
  expect(review(w, 'live', new Set())).toBe(text);
  expect(published(w)).toBe(text);
  const v2 = formatV2Text(w.live(), page, 'de');
  for (const number of text.match(/\d+[.,]\d+/g)!) expect(v2).toContain(number);
  // With the rule off, the Feedback page shows what the editor preview shows.
  const on = !!w.editorData().bundle.translationAge;
  const { text: shown, lang } = await feedback(w);
  expect(shown).toBe(on ? text : preview(w));
  const row = w.live().perks[page]!;
  const inEnglish = 'editor' in row && !!row.editor.de?.englishFallback;
  expect(lang).toBe(on && inEnglish ? 'en' : 'de');
}
/** A world whose bundle has the item lists of the Feedback page. */
async function feedbackWorld(on = true) {
  const w = await world({ on });
  // The page keeps files by commit, and the commits of two worlds have the same names.
  vi.resetModules();
  const item = (hash: number) => ({
    hash,
    name: `T${hash}`,
    icon: '/i.png',
    categoryId: 'mod',
    inGameDescription: '',
  });
  w.options.aliasFacts = {
    generatorSha: w.options.generatorSha,
    items: { 140: item(140), [page]: item(page) },
    categories: [{ id: 'mod' }],
  };
  return w;
}
/** Its English changes long after the translation was made, and 91 days pass: old by both rules. */
async function age(w: World, change: (text: string) => Promise<void>) {
  w.pass(91 * day);
  await change('one');
  w.pass(91 * day);
  await change('two');
}

describe.each([
  ['off', false],
  ['on', true],
])('with the age rule %s', (_rule, on) => {
  describe.each(kinds)('%s', (name, german) => {
    const own = 'Schaden 4,5 und 7,25.';
    const start = async (texts: Texts, shared?: Texts) => {
      const w = await feedbackWorld(on);
      if (shared) w.text('Beta', shared);
      w.save(page, texts);
      return w;
    };

    it('is the same everywhere on a current page', async () => {
      const w = await start({ ...english, de: german });
      await publish(w, own, [page]);
      expect(preview(w)).toBe(own);
    });

    it('is English on a page that is too old, and German where its words are shown', async () => {
      const w = await start({ ...english, de: german });
      await publish(w, own, [page]);
      await age(w, async (word) => {
        w.save(page, { en: `${english.en} ${word}` });
        if (word === 'two') await publish(w, `${english.en} two`, [page]);
      });
      // Only a linked number turns the preview of an old text into its English.
      expect(preview(w)).toBe(name === 'a plain decimal' ? own : `${english.en} two`);
    });

    it('is English on a page with a shared text that is too old', async () => {
      const w = await start(
        { en: `${english.en} #Beta`, de: `${german} #Beta` },
        { en: 'Shared 1.5', de: 'Geteilt 1.5' },
      );
      await publish(w, `${own} Geteilt 1,5`, [page], ['Beta']);
      expect(preview(w)).toBe(`${own} Geteilt 1,5`);
      await age(w, async (word) => {
        w.text('Beta', { en: `Shared 2.5 ${word}` });
        if (word === 'two') await publish(w, `${english.en} Shared 2.5 two`, [page], ['Beta']);
      });
      expect(preview(w)).toBe(`${own} Geteilt 1,5`);
    });

    it('is the same everywhere on a page that keeps a line which English removed', async () => {
      const block = (words: string) => `export hidden Info (\n${words}\n)`;
      const w = await start({ en: `${english.en}`, de: `import Info from 140\n${german}` });
      w.save(140, { en: `Source\n${block('Line 1.5')}`, de: `Quelle\n${block('Zeile 1.5')}` });
      await publish(w, `Zeile 1,5${own}`, [140, page]);
      w.pass(day);
      w.save(140, { en: 'Source 2' });
      await publish(w, `Zeile 1,5${own}`, [140]);
      w.pass(day);
      w.save(page, { de: `import Info from 140\n${german} Neu` });
      await publish(w, `Zeile 1,5${own} Neu`, [page]);
      expect(preview(w)).toBe(`Zeile 1,5${own} Neu`);
    });
  });
});

it('judges an import with a linked number by the same date as the publisher', async () => {
  const w = await feedbackWorld();
  w.save(140, { en: 'Shared 1.5', de: 'Geteilt #{=1}' });
  w.save(page, { en: 'import main from 140\nDamage 4.5', de: 'import main from 140\nSchaden 4.5' });
  await publish(w, 'Geteilt 1,5Schaden 4,5', [140, page]);
  // The older rule calls the import too old here. The 90 days only start now.
  w.pass(91 * day);
  w.save(140, { en: 'Shared 2.5' });
  await publish(w, 'Geteilt 2,5Schaden 4,5', [140]);
  expect(preview(w)).toBe('Geteilt 2,5Schaden 4,5');
  w.pass(91 * day);
  w.save(140, { en: 'Shared 3.5' });
  await publish(w, 'Shared 3.5Damage 4.5', [140, page]);
});

it('keeps German numbers on the live side of Review when a page is now too old', async () => {
  const w = await feedbackWorld();
  w.save(page, { ...english, de: kinds[0]![1] });
  await publish(w, 'Schaden 4,5 und 7,25.', [page]);
  w.pass(day);
  w.save(page, { en: 'Damage 5.5 and 7.25.' });
  w.pass(91 * day);
  // Nobody has published it, so German is still out. The next publish brings the English.
  expect(review(w, 'live', new Set())).toBe('Schaden 4,5 und 7,25.');
  expect(review(w, 'next', new Set([page]))).toBe('Damage 5.5 and 7.25.');
  // Apps still show the German, and so does the Feedback page.
  expect(await feedback(w)).toEqual({ text: 'Schaden 4,5 und 7,25.', lang: 'de' });
  await publish(w, 'Damage 5.5 and 7.25.', [page]);
});
