import { z } from 'zod';
import { langSchema, type Lang } from './languages.js';
import { hashSchema } from './legacy.js';
import { timestampSchema, type Tooltip } from './schemas.js';
import { globalAggregateHash, globalIdSchema, globalKindSchema, type GlobalRecord } from './globals/model.js';
import type { GlobalsInPlaceDefinitions } from './globals/inPlace.js';
import type { GlobalRename } from './globals/references.js';
import { extractBlocks, extractVariables, markupBlocks } from './markup/syntax.js';
import { translationMaxAge } from './translationAge.js';

/**
 * Lines English has removed: a shared text, or a named export of a tooltip. A language whose
 * published tooltips still use the line keeps its text until they follow, or until 90 days after
 * the removal was published. Written by the publisher together with the rest of its record.
 */
export const removedLinesPath = 'live/removed-lines.json';
export const removedLineSchema = z.union([
  z.object({
    kind: globalKindSchema,
    id: globalIdSchema,
    name: z.string(),
    removedAt: timestampSchema,
    kept: z.partialRecord(langSchema, z.string()),
  }).strict(),
  z.object({
    kind: z.literal('tooltip'),
    hash: hashSchema,
    name: z.string(),
    removedAt: timestampSchema,
    kept: z.partialRecord(langSchema, z.string()),
  }).strict(),
]);
export type RemovedLine = z.infer<typeof removedLineSchema>;
export const removedLinesSchema = z.object({
  version: z.literal(1),
  destination: z.string(),
  lines: z.array(removedLineSchema),
}).strict();
export type RemovedLines = z.infer<typeof removedLinesSchema>;

/** Identity of a line. A shared text keeps its own through a rename. */
export type LineIdentity =
  | { kind: 'exports' | 'variables' | 'titles'; id: string; name: string }
  | { kind: 'tooltip'; hash: number; name: string };
export const lineKey = (line: LineIdentity): string =>
  line.kind === 'tooltip' ? `${line.hash}/${line.name}` : line.id;

export const linePast = (line: Pick<RemovedLine, 'removedAt'>, at: number): boolean =>
  at > Date.parse(line.removedAt) + translationMaxAge;

const exportOpen = /^export [A-z0-9 ]+ \(/gm;
const exportName = (block: string) =>
  block.slice(0, block.indexOf('(')).replace(/export|hidden/gi, '').trim();

/** The named exports of a text, with their body. */
export const exportsOf = (text: string | undefined): Record<string, string> =>
  text?.includes('export ') ? extractBlocks(text.replace(/\r/g, ''), 'export') : {};

/** The tooltip that defines a line: its own, or the document of all shared texts of its kind. */
export const lineSource = (line: RemovedLine): number =>
  line.kind === 'tooltip' ? line.hash : globalAggregateHash(line.kind);

/** Whether English has this line (again). */
export function definesLine(document: Tooltip | null | undefined, line: RemovedLine): boolean {
  const text = document?.text.en?.text.replace(/\r/g, '') ?? '';
  const names =
    line.kind === 'variables'
      ? extractVariables(text)
      : line.kind === 'titles'
        ? extractBlocks(text, 'title')
        : exportsOf(text);
  return Object.hasOwn(names, line.name);
}

/**
 * A text without an export block. The words of a block that shows on the page stay: only a hidden
 * one goes as a whole.
 */
function withoutExport(text: string, name: string): string {
  let result = '';
  let at = 0;
  for (const { from, to } of markupBlocks(text, exportOpen)) {
    const block = text.slice(from, to);
    if (exportName(block) !== name) continue;
    result += text.slice(at, from);
    if (!block.startsWith('export hidden ')) {
      const words = block.split('\n').slice(1, -1).join('\n');
      result += words && text[to] === '\n' ? `${words}\n` : words;
    }
    // The line break after the block belongs to it.
    at = text[to] === '\n' ? to + 1 : to;
  }
  return at ? (result + text.slice(at)).trimEnd() : text;
}

/**
 * The published text of a tooltip with its removed lines applied: a language that keeps a line
 * has it (hidden when its own text no longer does), any other language can no longer be asked for it.
 */
export function withRemovedLines(tooltip: Tooltip, lines: readonly RemovedLine[]): Tooltip {
  const own = lines.filter((line) => line.kind === 'tooltip' && line.hash === tooltip.hash);
  if (!own.length) return tooltip;
  const text = { ...tooltip.text };
  for (const [key, cell] of Object.entries(text)) {
    const lang = key as Lang;
    if (lang === 'en') continue;
    let body = cell.text.replace(/\r/g, '');
    for (const { name, kept } of own) {
      const declared = Object.hasOwn(exportsOf(body), name);
      if (kept[lang] === undefined) {
        if (declared) body = withoutExport(body, name);
      } else if (!declared) body = `${body}\nexport hidden ${name} (\n${kept[lang]}\n)`;
    }
    text[lang] = { ...cell, text: body };
  }
  return { ...tooltip, text };
}

/** Removed shared texts that come back under another name: the texts that kept them follow it. */
export const returnedNames = (
  lines: readonly RemovedLine[],
  entries: readonly Pick<GlobalRecord, 'id' | 'name' | 'tombstone' | 'definitions'>[],
): GlobalRename[] =>
  lines.flatMap((line) => {
    if (line.kind === 'tooltip') return [];
    const entry = entries.find(({ id }) => id === line.id);
    return entry && !entry.tombstone && entry.definitions.en && entry.name !== line.name
      ? [{ kind: line.kind, from: line.name, to: entry.name }]
      : [];
  });

/**
 * Shared definitions with the translations that removed lines still keep. A removed text stays
 * known in every language, so that a reader left without one is in English, not with a gap.
 */
export function withKeptDefinitions(
  definitions: GlobalsInPlaceDefinitions,
  lines: readonly RemovedLine[],
): GlobalsInPlaceDefinitions {
  const shared = lines.filter((line) => line.kind !== 'tooltip');
  if (!shared.length) return definitions;
  const result = {
    exports: Object.assign(Object.create(null), definitions.exports),
    variables: Object.assign(Object.create(null), definitions.variables),
    titles: Object.assign(Object.create(null), definitions.titles),
  };
  for (const line of shared) {
    const own = result[line.kind][line.name];
    result[line.kind][line.name] = {
      ...Object.fromEntries(Object.entries(line.kept).map(([lang, body]) => [lang, { body }])),
      // Only one language loses its text: English and the others stay as they are.
      ...(own?.en && own),
    };
  }
  return result;
}
