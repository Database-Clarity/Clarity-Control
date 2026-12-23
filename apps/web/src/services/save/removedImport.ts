import { exportsOf, languages, resolveAlias, type Tooltip } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { savedGlobals } from '../globalDrafts';
import { translationAgeOn } from '../translationAge';

type Tooltips = Readonly<Record<number, Tooltip | undefined>>;
const unresolved = /^Unresolved import "(.+)" from (global|\d+)\.$/;
const importLine = /^import ([A-z0-9 ]+?) from (global|\d+) *$/gm;

/**
 * The line behind an unresolved import, where English had it and has it no more. A language that
 * already uses it keeps the published text for a while (the removed lines), so only a new use of
 * it is an error. Undefined with the older rule.
 */
export function removedImport(
  message: string,
  before: Tooltips,
  after: Tooltips,
  data: EditorData,
): { name: string; usedBy(text: string | undefined): boolean } | undefined {
  const [, name, from] = (translationAgeOn() && unresolved.exec(message)) || [];
  if (!name || !from) return undefined;
  const target = (written: string) =>
    written === 'global' ? written : String(resolveAlias(Number(written), data.aliases));
  const source = Number(target(from));
  const lines = data.bundle.translationAge?.removedLines ?? [];
  const has = (tooltip: Tooltip | null | undefined) =>
    languages.some((lang) => Object.hasOwn(exportsOf(tooltip?.text[lang]?.text), name));
  const removed =
    from === 'global'
      ? lines.some((line) => line.kind === 'exports' && line.name === name) ||
        savedGlobals(data.bundle).some(
          (entry) => entry.kind === 'exports' && entry.name === name && entry.tombstone,
        )
      : !Object.hasOwn(exportsOf(after[source]?.text.en?.text), name) &&
        (lines.some(
          (line) => line.kind === 'tooltip' && line.hash === source && line.name === name,
        ) ||
          has(before[source]) ||
          has(data.bundle.globalsReviewImports?.[source]));
  if (!removed) return undefined;
  return {
    name,
    usedBy: (text) =>
      [...(text ?? '').replace(/\r/g, '').matchAll(importLine)].some(
        ([, used, number]) => used!.trim() === name && target(number!) === target(from),
      ),
  };
}

export const removedImportMessage = (name: string) =>
  `This text uses ${name}, which was removed in English. Remove it from the text.`;
