import { languages, type Lang } from '../../../../../../packages/core/src/languageCodes';
import {
  displayRevision,
  displayText,
} from '../../../../../../packages/core/src/reports/displayText';
import {
  reportLanguage,
  reportMarkupInputs,
} from '../../../../../../packages/core/src/reports/markupInputs';
import { parseMarkup } from '../../../../../../packages/core/src/markup/parse';
import { markupIcons } from '../../../../../../packages/core/src/markup/syntax';
import type {
  MarkupGlobals,
  MarkupLine,
  MarkupSpan,
} from '../../../../../../packages/core/src/markup/types';
import type { Tooltip } from '../../../../../../packages/core/src/schemas';
import {
  loadReportTooltip,
  type ReportCatalog,
  type ReportCatalogItem,
  type ReportTooltipFile,
} from '../../../services/reports';
import { loadSymbols } from '../../preview/loadSymbols';

/** One display line (a paragraph, or one table row whose cells are joined by a tab). */
export interface RenderLine {
  index: number;
  start: number;
  end: number;
}

type RenderOffsets = Omit<ReturnType<typeof indexMarkup>, 'text'>;

export interface ReportRender extends RenderOffsets {
  viewed: number;
  item: ReportCatalogItem;
  /** The language whose text is shown: English when the chosen one has none, or apps show English. */
  lang: Lang;
  /** The language the reporter chose. */
  seenLang: Lang;
  /** The chosen language has no text. */
  fallback: boolean;
  display: string;
  rev: string;
  dataCommit: string;
}

const tooltipFiles = new Map<string, Promise<ReportTooltipFile | undefined>>();
function tooltipFile(commit: string, hash: number): Promise<ReportTooltipFile | undefined> {
  const key = `${commit}:${hash}`;
  let file = tooltipFiles.get(key);
  if (!file) {
    file = loadReportTooltip(commit, hash).catch((error: unknown) => {
      tooltipFiles.delete(key);
      throw error;
    });
    tooltipFiles.set(key, file);
  }
  return file;
}

/** Finds a symbol in a text (`<arc/>`) and in its parsed lines, which have those of imports too. */
const symbol = new RegExp(`[<"](?:${markupIcons.join('|')})\\b`);
export const hasSymbol = ({ markup }: ReportRender) => symbol.test(JSON.stringify(markup));

const textOf = (file: ReportTooltipFile | undefined, lang: Lang) => file?.text[lang]?.text ?? '';

/** Whether English stands in for a translation that is out of date, as in the apps. */
export const showsEnglishInstead = (render: ReportRender) =>
  !render.fallback && render.lang !== render.seenLang;

/**
 * Loads the text a consumer sees for `viewed` in `lang` (English when that language has no text,
 * or when the catalog says that apps show English for it),
 * with the globals and every import it reads (up to the converter's five passes), all at the
 * catalog's data commit, and renders it with the core display-text function.
 */
export async function loadReportRender(
  viewed: number,
  requestedLang: string,
  catalog: ReportCatalog,
): Promise<ReportRender | undefined> {
  const item = catalog.items[String(viewed)];
  if (!item || viewed <= 3) return undefined;
  const seenLang: Lang = (languages as readonly string[]).includes(requestedLang)
    ? (requestedLang as Lang)
    : 'en';
  const commit = catalog.sourceCommit;
  const override = /^override:(\d+)$/.exec(item.variant);
  const source = override ? Number(override[1]) : item.owner;
  const file = await tooltipFile(commit, source);
  const tooltip = file as unknown as Tooltip | undefined;
  const fallback = !textOf(file, seenLang).trim();
  const lang = fallback ? 'en' : reportLanguage(tooltip, source, seenLang, catalog.english);
  const text = textOf(file, lang);
  if (symbol.test(text)) loadSymbols('beside data');
  const markupGlobals = await reportMarkupInputs(
    tooltip,
    item.type,
    lang,
    async (hash) => (await tooltipFile(commit, hash)) as unknown as Tooltip | undefined,
    (hash) => catalog.items[String(hash)]?.owner ?? hash,
    catalog.english,
  );
  const display = displayText(text, markupGlobals);
  return {
    viewed,
    item,
    lang,
    seenLang,
    fallback,
    display,
    rev: await displayRevision(display),
    ...offsetsOf(text, markupGlobals, display),
    dataCommit: commit,
  };
}

/** Replaces a stored rendition's text and offsets with the editor's settled draft. */
export function renderReportDraft(
  stored: ReportRender,
  viewed: number,
  text: string,
  globals: MarkupGlobals,
  display: string,
  rev: string,
): ReportRender {
  return { ...stored, viewed, display, rev, ...offsetsOf(text, globals, display) };
}

function offsetsOf(text: string, globals: MarkupGlobals, display: string): RenderOffsets {
  const rendered = renderLines(text, globals);
  const { markup, lines, blockOffsets, partOffsets } =
    rendered.text === display
      ? rendered
      : indexMarkup(display.split('\n').map((text) => ({ linesContent: [{ text }] })));
  return { markup, lines, blockOffsets, partOffsets };
}

/**
 * The parsed lines with display offsets. The offsets follow the core display text exactly (lines
 * joined by "\n", table cells by "\t", title popovers excluded); the caller checks the joined text
 * against `displayText` and falls back to plain lines if they ever disagree.
 */
export function renderLines(text: string, globals: MarkupGlobals) {
  return indexMarkup(parseMarkup(text, globals).lines);
}

function indexMarkup(markup: MarkupLine[]) {
  let offset = 0;
  let joined = '';
  const lines: RenderLine[] = [];
  const partOffsets = new Map<MarkupSpan, number>();
  const blockOffsets = new Map<object, RenderLine>();
  const push = (block: object, cells: MarkupSpan[][]) => {
    if (lines.length) {
      offset += 1;
      joined += '\n';
    }
    const start = offset;
    cells.forEach((cell, index) => {
      if (index > 0) {
        offset += 1;
        joined += '\t';
      }
      for (const span of cell) {
        if (!span.text) continue;
        partOffsets.set(span, offset);
        offset += span.text.length;
        joined += span.text;
      }
    });
    const range = { index: lines.length, start, end: offset };
    lines.push(range);
    blockOffsets.set(block, range);
  };
  for (const line of markup) {
    if (line.table)
      for (const row of line.table)
        push(
          row,
          (row.rowContent ?? []).map((cell) => cell.cellContent),
        );
    else push(line, [line.linesContent ?? []]);
  }
  return { text: joined, markup, lines, blockOffsets, partOffsets };
}

/** The display line holding offset `at`. */
export function lineAt(lines: RenderLine[], at: number): RenderLine | undefined {
  return lines.find((line) => at >= line.start && at <= line.end);
}
