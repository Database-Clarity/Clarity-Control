import { isMovedInactive, resolveAlias, showcaseTooltipHash, type Association, type Lang } from '@clarity/core';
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

export function moveAssociation<T>(
  associated: readonly T[],
  index: number,
  direction: -1 | 1,
): T[] {
  const next = [...associated];
  const target = index + direction;
  if (index < 0 || index >= next.length || target < 0 || target >= next.length) return next;
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
