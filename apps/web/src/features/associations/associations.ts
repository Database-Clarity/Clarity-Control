import {
  isMovedInactive,
  resolveAlias,
  showcaseTooltipHash,
  type Association,
  type AssociationKind,
  type Lang,
} from '@clarity/core';
import type { Item } from '../../services/generator';
import type { EditorData } from '../../stores/data';
import { itemFor } from '../navigation/catalog';

const targetItems = new WeakMap<EditorData, Item[]>();

export function associationTargetItems(data: EditorData) {
  const cached = targetItems.get(data);
  if (cached) return cached;
  const items: Item[] = [];
  for (const key of new Set([...Object.keys(data.items), ...Object.keys(data.bundle.tooltips)])) {
    const hash = Number(key);
    if (
      hash <= 3 ||
      hash === showcaseTooltipHash ||
      !Number.isInteger(hash) ||
      hash > 0xffffffff ||
      data.aliases[hash] ||
      data.bundle.tooltips[hash]?.archive ||
      isMovedInactive(hash, data.bundle.inactiveMoves)
    )
      continue;
    // Stored tooltips can survive without a catalogue entry. Text is optional for targets.
    items.push(
      itemFor(hash, data) ?? {
        hash,
        name: `Tooltip ${hash}`,
        categoryId: 'other',
        icon: '',
        inGameDescription: '',
      },
    );
  }
  targetItems.set(data, items);
  return items;
}

export const associationKindLabels = {
  en: { 'key-context': 'Builds on', related: 'References' },
  de: { 'key-context': 'Baut auf', related: 'Verweise' },
  es: { 'key-context': 'Se basa en', related: 'Referencias' },
  'es-mx': { 'key-context': 'Se basa en', related: 'Referencias' },
  fr: { 'key-context': 'S’appuie sur', related: 'Références' },
  it: { 'key-context': 'Si basa su', related: 'Riferimenti' },
  ja: { 'key-context': '前提', related: '参考' },
  ko: { 'key-context': '기반 항목', related: '참고' },
  pl: { 'key-context': 'Opiera się na', related: 'Odnośniki' },
  'pt-br': { 'key-context': 'Baseia-se em', related: 'Referências' },
  ru: { 'key-context': 'Опирается на', related: 'Ссылки' },
  'zh-chs': { 'key-context': '基于', related: '参考' },
  'zh-cht': { 'key-context': '基於', related: '參考' },
} satisfies Record<Lang, { 'key-context': string; related: string }>;

/** Whether a canonical hash names an entry that can be associated: known, and not retired. */
export function isActiveTarget(data: EditorData, hash: number): boolean {
  const tooltip = data.bundle.tooltips[hash];
  return (
    hash > 3 &&
    hash !== showcaseTooltipHash &&
    Boolean(data.items[hash] || tooltip) &&
    !tooltip?.archive &&
    !isMovedInactive(hash, data.bundle.inactiveMoves)
  );
}

/** Keep existing entries and their kinds while appending new, active targets in draft order. */
export function draftReferenceAdds(
  data: EditorData,
  self: number,
  existing: readonly Association[],
  references: readonly Association[],
): Association[] {
  if (self === showcaseTooltipHash) return [];
  const excluded = new Set([
    resolveAlias(self, data.aliases),
    ...existing.map(({ hash }) => resolveAlias(hash, data.aliases)),
  ]);
  const added: Association[] = [];
  for (const reference of references) {
    const hash = resolveAlias(reference.hash, data.aliases);
    if (excluded.has(hash) || !isActiveTarget(data, hash)) continue;
    excluded.add(hash);
    added.push({ hash, kind: reference.kind });
  }
  return added;
}

/** The groups of the list, in the order they are shown. */
export const associationKinds = ['key-context', 'related'] as const satisfies AssociationKind[];

/** A place in the shown list: a group, and an index among its entries without the moved one. */
export interface AssociationPlace {
  kind: AssociationKind;
  index: number;
}

/**
 * Puts one entry at a place in a group. The stored list stays one array: a move inside a group
 * only reorders that group's entries among their own places; a move to the other group puts the
 * entry between its new neighbours, as near to its old place as they allow. Nothing else moves.
 */
export function placeAssociation(
  associated: readonly Association[],
  hash: number,
  { kind, index }: AssociationPlace,
): Association[] {
  const from = associated.findIndex((entry) => entry.hash === hash);
  if (from < 0) return [...associated];
  const moved = { ...associated[from], kind };
  const others = associated.filter((_, at) => at !== from);
  const group = others.filter((entry) => entry.kind === kind);
  const at = Math.max(0, Math.min(index, group.length));
  if (associated[from].kind === kind) {
    const ordered = [...group.slice(0, at), moved, ...group.slice(at)];
    return associated.map((entry) => (entry.kind === kind ? ordered.shift()! : entry));
  }
  const after = at > 0 ? others.indexOf(group[at - 1]) + 1 : 0;
  const before = at < group.length ? others.indexOf(group[at]) : others.length;
  const to = Math.max(after, Math.min(from, before));
  return [...others.slice(0, to), moved, ...others.slice(to)];
}

/** One step up or down in the shown list, also across the border between the groups. */
export function associationStep(
  associated: readonly Association[],
  hash: number,
  direction: -1 | 1,
): AssociationPlace | undefined {
  const entry = associated.find((entry) => entry.hash === hash);
  if (!entry) return undefined;
  const group = associated.filter(({ kind }) => kind === entry.kind);
  const index = group.indexOf(entry) + direction;
  if (index >= 0 && index < group.length) return { kind: entry.kind, index };
  const kind = associationKinds[associationKinds.indexOf(entry.kind) + direction];
  return kind && otherGroupPlace(associated, entry.kind);
}

/** The place in the other group that is nearest: the end of the first, the start of the second. */
export function otherGroupPlace(
  associated: readonly Association[],
  kind: AssociationKind,
): AssociationPlace {
  return kind === 'related'
    ? {
        kind: 'key-context',
        index: associated.filter((entry) => entry.kind === 'key-context').length,
      }
    : { kind: 'related', index: 0 };
}
