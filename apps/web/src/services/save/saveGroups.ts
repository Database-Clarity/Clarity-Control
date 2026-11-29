import {
  clearedEnglishMessage,
  languages,
  stableStringify,
  type Lang,
  type Tooltip,
  type TooltipValidationIssue,
} from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { languageLabel } from '../../languageLabels';
import type { Change } from '../api';

export type SaveGroupKind = 'text' | 'translation' | 'review' | 'other';
export interface SaveRow {
  /** Unique within the popover: group and hash. */
  key: string;
  hash: number;
  change: Change;
  /** The language this row's diff shows (text and translation groups). */
  lang?: Lang;
  /** The snapshot evidence appears in this tooltip's staged review row. */
  reviewed?: boolean;
  /** The plain change word ("Text changed", "Marked as reviewed"). */
  word: string;
}
export interface SaveGroup {
  key: string;
  kind: SaveGroupKind;
  lang?: Lang;
  title: string;
  rows: SaveRow[];
}

const textOf = (tooltip: Tooltip | null | undefined, lang: Lang) => tooltip?.text[lang]?.text ?? '';
const fieldNames = {
  associated: 'associations',
  archive: 'archive',
  custom: 'identity',
  compendium: 'Compendium',
  bungieSnapshot: 'Bungie snapshot',
  legacy: 'legacy metadata',
};
type Field = keyof typeof fieldNames;

/** Tooltip fields other than language text that differ. */
function changedFields(change: Change): Field[] {
  const { base, next } = change;
  return (Object.keys(fieldNames) as Field[]).filter(
    (key) =>
      stableStringify(base?.[key] ?? (key === 'associated' ? [] : null)) !==
      stableStringify(next[key] ?? null),
  );
}
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The Save popover's groups, in this order: tooltip text (English), one group per translation
 * language, explicitly staged Compendium reviews, then other changes. Mixed changes appear
 * in each applicable group.
 */
export function saveGroups(
  changes: readonly Change[],
  reviewed?: ReadonlySet<number>,
): SaveGroup[] {
  const text: SaveRow[] = [];
  const translations = new Map<Lang, SaveRow[]>();
  const review: SaveRow[] = [];
  const other: SaveRow[] = [];
  for (const change of changes) {
    const { hash, base, next, translationRevisions } = change;
    let wording = false;
    for (const lang of languages) {
      const proof = lang === 'en' ? undefined : translationRevisions?.[lang];
      if (textOf(base, lang) === textOf(next, lang) && proof === undefined) continue;
      wording = true;
      const word =
        lang === 'en'
          ? !base
            ? 'New tooltip'
            : !textOf(next, lang)
              ? 'Text cleared'
              : 'Text changed'
          : proof !== undefined && textOf(base, lang) === textOf(next, lang)
            ? proof.restore
              ? 'Restored translation revision'
              : 'Marked as still correct'
            : 'Translation changed';
      const row = { key: `${lang}:${hash}`, hash, change, lang, word };
      if (lang === 'en') text.push(row);
      else translations.set(lang, [...(translations.get(lang) ?? []), row]);
    }
    const staged = reviewed?.has(hash);
    const fields = changedFields(change).filter(
      (field) => !staged || (field !== 'compendium' && field !== 'bungieSnapshot'),
    );
    if (staged) review.push({ key: `review:${hash}`, hash, change, word: 'Marked as reviewed' });
    if (fields.length || (!wording && !staged))
      other.push({
        key: `other:${hash}`,
        hash,
        change,
        reviewed: staged,
        word: fields.length
          ? `${capital(fields.map((field) => fieldNames[field]).join(', '))} changed`
          : 'Changed',
      });
  }
  const groups: SaveGroup[] = [];
  if (text.length) groups.push({ key: 'text', kind: 'text', title: 'Tooltip text', rows: text });
  for (const lang of languages)
    if (translations.has(lang))
      groups.push({
        key: `translation:${lang}`,
        kind: 'translation',
        lang,
        title: `${languageLabel(lang)} translations`,
        rows: translations.get(lang)!,
      });
  if (review.length)
    groups.push({
      key: 'review',
      kind: 'review',
      title: 'Compendium marked as reviewed',
      rows: review,
    });
  if (other.length)
    groups.push({ key: 'other', kind: 'other', title: 'Other changes', rows: other });
  return groups;
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;
const list = (parts: string[]) =>
  parts.length < 3 ? parts.join(' and ') : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;

/**
 * The automatic save message: one clause per group, largest group first, at most three clauses
 * then "and n other changes" (owner-approved phrases, 2026-11-28).
 */
export function autoMessage(groups: readonly SaveGroup[], nameOf: (hash: number) => string) {
  const clauses = [...groups]
    .sort((a, b) => b.rows.length - a.rows.length)
    .map((group) => {
      const count = group.rows.length;
      switch (group.kind) {
        case 'text': {
          const names = new Set(group.rows.map((row) => nameOf(row.hash)));
          const name = [...names][0];
          return count === 1
            ? `updated ${name}`
            : names.size === 1
              ? `updated ${count} ${name} tooltips`
              : `updated ${count} tooltips`;
        }
        case 'translation':
          return `updated ${plural(count, `${languageLabel(group.lang!)} translation`)}`;
        case 'review':
          return `reviewed ${plural(count, 'Compendium change')}`;
        default:
          return plural(count, 'miscellaneous tooltip change');
      }
    });
  const rest = [...groups]
    .sort((a, b) => b.rows.length - a.rows.length)
    .slice(3)
    .reduce((sum, group) => sum + group.rows.length, 0);
  const parts = clauses.slice(0, 3);
  if (rest) parts.push(plural(rest, 'other change'));
  return capital(list(parts));
}

export const tooltipName = (hash: number, data: EditorData, change?: Change): string =>
  data.items[hash]?.name ??
  change?.next.custom?.name ??
  change?.base?.custom?.name ??
  data.bundle.tooltips[hash]?.custom?.name ??
  String(hash);

/** Errors block saving, and a cleared text removes a tooltip: both show on their row. */
export const blocksOrClears = ({ severity, message }: TooltipValidationIssue) =>
  severity === 'error' || message === clearedEnglishMessage;
