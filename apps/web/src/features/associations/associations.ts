import { isMovedInactive, resolveAlias, type Association, type Lang } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { itemFor } from '../navigation/catalog';

interface Candidate {
  hash: number;
  name: string;
  search: string[];
}
const candidateIndexes = new WeakMap<EditorData, Candidate[]>();

function candidateIndex(data: EditorData) {
  const cached = candidateIndexes.get(data);
  if (cached) return cached;
  const candidates = new Map<number, Candidate>();
  const hashes = new Set([
    ...Object.keys(data.items),
    ...Object.keys(data.bundle.tooltips),
    ...Object.keys(data.aliases),
  ]);
  for (const hash of hashes) {
    const canonical = resolveAlias(Number(hash), data.aliases);
    if (canonical <= 3 || data.bundle.tooltips[canonical]?.archive) continue;
    let candidate = candidates.get(canonical);
    if (!candidate) {
      candidate = { hash: canonical, name: itemFor(canonical, data)?.name ?? '', search: [] };
      candidates.set(canonical, candidate);
    }
    const item = itemFor(Number(hash), data) ?? itemFor(canonical, data);
    candidate.search.push(hash);
    if (item) candidate.search.push(item.name.toLowerCase());
  }
  const index = [...candidates.values()].sort(
    (left, right) => left.name.localeCompare(right.name) || left.hash - right.hash,
  );
  candidateIndexes.set(data, index);
  return index;
}

export function associationCandidates(
  data: EditorData,
  query: string,
  self: number,
  selected: readonly number[],
) {
  const search = query.trim().toLowerCase();
  const excluded = new Set([self, ...selected].map((hash) => resolveAlias(hash, data.aliases)));
  return candidateIndex(data)
    .filter(
      (candidate) =>
        !excluded.has(candidate.hash) &&
        (!search || candidate.search.some((token) => token.includes(search))),
    )
    .map((candidate) => candidate.hash);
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

/** Keep existing entries and their kinds while appending new, active targets in draft order. */
export function draftReferenceAdds(
  data: EditorData,
  self: number,
  existing: readonly Association[],
  references: readonly Association[],
): Association[] {
  const excluded = new Set([
    resolveAlias(self, data.aliases),
    ...existing.map(({ hash }) => resolveAlias(hash, data.aliases)),
  ]);
  const added: Association[] = [];
  for (const reference of references) {
    const hash = resolveAlias(reference.hash, data.aliases);
    const tooltip = data.bundle.tooltips[hash];
    if (
      excluded.has(hash) ||
      hash <= 3 ||
      (!data.items[hash] && !tooltip) ||
      tooltip?.archive ||
      isMovedInactive(hash, data.bundle.inactiveMoves)
    )
      continue;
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
