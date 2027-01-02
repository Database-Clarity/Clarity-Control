import {
  clearedEnglishMessage,
  languages,
  type Lang,
  type Tooltip,
  type TooltipValidationIssue,
} from '@clarity/core';
import type { EditorData } from '../../stores/data';
import type { AcceptedDraft } from '../../features/review/savedFromDrafts';
import { languageLabel } from '../../languageLabels';
import { editorPath } from '../../features/queue/editorPath';
import type { Change } from '../api';
import { changeKey, isGlobalKey, type DraftKey } from '../draftKeys';
import { savedGlobals } from '../globalDrafts';
import { sameContent } from '../sameContent';

export type SaveGroupKind = 'text' | 'translation' | 'globals' | 'review' | 'other' | 'accepted';
export interface SaveRow {
  /** Unique within the popover: group and hash (or a global's stable ID). */
  key: string;
  hash: number;
  change: Change;
  /** The language this row's diff shows (text and translation groups). */
  lang?: Lang;
  /** The snapshot evidence appears in this tooltip's staged review row. */
  reviewed?: boolean;
  /** The draft accepted in Review that the person edited since: the row's diff starts from it. */
  accepted?: string;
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

/** Changes the person already read and confirmed elsewhere: closed until asked for. */
export const confirmedElsewhere = ({ kind }: SaveGroup) => kind === 'accepted' || kind === 'review';
/** The key that opens such a group, beside the rows' own. */
export const groupKey = ({ key }: SaveGroup) => `group:${key}`;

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
    (key) => !sameContent(base?.[key] ?? (key === 'associated' ? [] : null), next[key] ?? null),
  );
}
/** Accepting a draft writes English and adds associations: nothing else is saved with it. */
const onlyDraftFields = (change: Change) =>
  !Object.keys(change.translationRevisions ?? {}).length &&
  changedFields(change).every((field) => field === 'associated') &&
  languages.every(
    (lang) => lang === 'en' || textOf(change.base, lang) === textOf(change.next, lang),
  );
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The Save popover's groups, in this order: tooltip text (English), one group per translation
 * language, globals (one row per language changed), explicitly staged Compendium reviews, then
 * other changes. Mixed changes appear in each applicable group.
 */
export function saveGroups(
  changes: readonly Change[],
  reviewed?: ReadonlySet<number>,
): SaveGroup[] {
  const text: SaveRow[] = [];
  const translations = new Map<Lang, SaveRow[]>();
  const review: SaveRow[] = [];
  const other: SaveRow[] = [];
  const globals: SaveRow[] = [];
  for (const change of changes) {
    if (change.global) {
      globals.push(...globalRows(change, change.global));
      continue;
    }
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
  if (globals.length)
    groups.push({ key: 'globals', kind: 'globals', title: 'Globals', rows: globals });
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

/**
 * The groups as the list shows them: a tooltip that is exactly a draft accepted in Review moves to
 * a group of its own at the end, and one whose text was edited since is compared with that draft.
 * With another association than the draft's, it stays a normal change: a link taken out again shows
 * in no row. Only what is shown: the save and its message come from the groups above.
 */
export function shownGroups(
  groups: readonly SaveGroup[],
  acceptedDraft: (hash: number) => AcceptedDraft | undefined,
): SaveGroup[] {
  const accepted: SaveRow[] = [];
  const shown = groups.map((group) => {
    if (group.kind !== 'text') return group;
    const rows: SaveRow[] = [];
    for (const row of group.rows) {
      const { base, next } = row.change;
      const draft = acceptedDraft(row.hash);
      const text = textOf(next, 'en');
      if (
        !draft?.unsaved ||
        !text ||
        textOf(base, 'en') !== draft.unsaved.before ||
        !sameContent(next.associated, draft.unsaved.associated)
      )
        rows.push(row);
      else if (text !== draft.text)
        rows.push({ ...row, accepted: draft.text, word: 'Accepted draft, edited since' });
      else if (onlyDraftFields(row.change)) accepted.push({ ...row, word: 'Accepted draft' });
      else rows.push(row);
    }
    return { ...group, rows };
  });
  // The associations of an accepted draft are part of its row.
  const whole = new Set(accepted.map(({ hash }) => hash));
  const rest = shown.map((group) =>
    group.kind === 'other'
      ? { ...group, rows: group.rows.filter(({ hash }) => !whole.has(hash)) }
      : group,
  );
  if (accepted.length)
    rest.push({ key: 'accepted', kind: 'accepted', title: 'Accepted drafts', rows: accepted });
  return rest.filter(({ rows }) => rows.length);
}

function globalRows(change: Change, id: string): SaveRow[] {
  const { hash, base, next } = change;
  const whole = (word: string) => ({ key: `other:${id}`, hash, change, word });
  if (next.archive) return [whole('Removed')];
  const rows: SaveRow[] = [];
  if (base && base.custom?.name !== next.custom?.name)
    rows.push(whole(`Renamed from ${base.custom?.name}`));
  for (const lang of languages) {
    if (base?.text[lang]?.text === next.text[lang]?.text) continue;
    const word = !base
      ? 'New global'
      : !next.text[lang]
        ? 'Text removed'
        : lang === 'en'
          ? 'Text changed'
          : 'Translation changed';
    rows.push({ key: `${lang}:${id}`, hash, change, lang, word });
  }
  return rows.length ? rows : [whole(base ? 'Changed' : 'New global')];
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;
const list = (parts: string[]) =>
  parts.length < 3 ? parts.join(' and ') : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;

/**
 * The automatic save message: one clause per group, largest group first, at most three clauses
 * then "and n other changes" (owner-approved phrases, 2026-11-28).
 */
export function autoMessage(groups: readonly SaveGroup[], nameOf: (key: DraftKey) => string) {
  const clauses = [...groups]
    .sort((a, b) => b.rows.length - a.rows.length)
    .map((group) => {
      const count = group.rows.length;
      switch (group.kind) {
        case 'text': {
          const names = new Set(group.rows.map((row) => nameOf(changeKey(row.change))));
          const name = [...names][0];
          return count === 1
            ? `updated ${name}`
            : names.size === 1
              ? `updated ${count} ${name} tooltips`
              : `updated ${count} tooltips`;
        }
        case 'translation':
          return `updated ${plural(count, `${languageLabel(group.lang!)} translation`)}`;
        case 'globals': {
          const ids = new Set(group.rows.map((row) => changeKey(row.change)));
          return ids.size === 1
            ? `updated global ${nameOf([...ids][0]!)}`
            : `updated ${ids.size} globals`;
        }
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

const globalName = (id: string, data: EditorData, change?: Pick<Change, 'base' | 'next'>) =>
  change?.next.custom?.name ??
  savedGlobals(data.bundle).find((entry) => entry.id === id)?.name ??
  'This global';

export const tooltipName = (
  hash: DraftKey,
  data: EditorData,
  change?: Pick<Change, 'base' | 'next'>,
): string =>
  isGlobalKey(hash) ? globalName(hash, data, change) : documentName(Number(hash), data, change);

const documentName = (hash: number, data: EditorData, change?: Pick<Change, 'base' | 'next'>) =>
  data.items[hash]?.name ??
  change?.next.custom?.name ??
  change?.base?.custom?.name ??
  data.bundle.tooltips[hash]?.custom?.name ??
  String(hash);

/** Where a row opens in the editor. */
export const rowPath = (key: DraftKey, data: EditorData, lang?: Lang): string =>
  isGlobalKey(key)
    ? `/globals/${key}${lang ? `?lang=${lang}` : ''}`
    : editorPath(Number(key), data, lang);

/** Errors block saving, and a cleared text removes a tooltip: both show on their row. */
export const blocksOrClears = ({ severity, message }: TooltipValidationIssue) =>
  severity === 'error' || message === clearedEnglishMessage;
