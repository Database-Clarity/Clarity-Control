export const markupColors = [
  'blue',
  'green',
  'purple',
  'yellow',
  'exotic',
  'center',
  'bold',
  'pve',
  'pvp',
];
export const markupIcons = [
  'kinetic',
  'arc',
  'solar',
  'stasis',
  'void',
  'strand',
  'prismatic',
  'heavy',
  'primary',
  'special',
  'barrier',
  'overload',
  'unstoppable',
  'hunter',
  'titan',
  'warlock',
  'arrow',
];
export const markupEmpty = ['background', 'breakSpaces', 'bold'];
export const markupLineClasses = [...markupColors, ...markupEmpty];
/**
 * Retired markup (owner 2026-11-09): the parser still reads these, so old text renders as before,
 * but no editor surface offers them and the validator flags them (validation/retired.ts).
 */
export const markupRetiredColors = ['blue', 'green', 'purple'];
export const markupRetiredLineStyles = ['center', 'breakSpaces', 'background'];
export const markupRetired = [...markupRetiredColors, ...markupRetiredLineStyles, 'yellow'];
export const markupTableClasses = [
  'background_1',
  'background_2',
  'centerTable',
  'formula',
  'wide',
];
export function extractVariables(text: string): Record<string, string> {
  return Object.fromEntries(
    [...text.matchAll(/^var ([a-zA-Z0-9]+) = (.+)$/gm)].map((match) => [
      match[1],
      match[2].trim() === 'empty' ? '' : match[2].trim(),
    ]),
  );
}

/** Pair each opener with the first following close, consuming each delimiter at most once. */
export function* markupBlocks(text: string, opener: RegExp) {
  const closes = /\n\)$/gm;
  let end = 0;
  for (const open of text.matchAll(opener)) {
    if (open.index < end) continue;
    closes.lastIndex = open.index + open[0].length;
    const close = closes.exec(text);
    if (!close) break;
    end = closes.lastIndex;
    yield { from: open.index, to: end };
  }
}

export const titleBlockOpen = /^title [A-z0-9 ]+ \(/gm;
export const hiddenExportBlockOpen = /^export hidden .* \(/gm;
export const unusedTitleBlockOpen = /\n?^title .+ \(/gm;

export function* namedExportBlocks(text: string) {
  for (const { from, to } of markupBlocks(text, /^export [A-z0-9 ]+ \(/gm)) {
    const block = text.slice(from, to);
    const name = block.slice(0, block.indexOf('\n')).replace(/export|hidden|\(.*/gi, '').trim();
    yield { from, to, name, block };
  }
}

export function removeMarkupBlocks(text: string, opener: RegExp): string {
  let result = '';
  let at = 0;
  for (const { from, to } of markupBlocks(text, opener)) {
    result += text.slice(at, from);
    at = to;
  }
  return result + text.slice(at);
}

export function extractBlocks(text: string, kind: 'title' | 'export'): Record<string, string> {
  if (kind === 'export')
    return Object.fromEntries(Array.from(namedExportBlocks(text), ({ name, block }) =>
      [name, block.split('\n').slice(1, -1).join('\n')]));
  return Object.fromEntries(
    Array.from(markupBlocks(text, titleBlockOpen), ({ from, to }) => {
      const lines = text.slice(from, to).split('\n');
      const name = lines[0].replace(/title|\(.*/gi, '').trim();
      return [name, lines.slice(1, -1).join('\n')];
    }),
  );
}
import type { Lang } from '../languages.js';

export function markupLanguage(lang: Lang): string {
  return lang === 'zh-chs' ? 'zh-Hans' : lang === 'zh-cht' ? 'zh-Hant' : lang;
}
