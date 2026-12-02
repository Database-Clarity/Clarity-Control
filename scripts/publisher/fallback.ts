import {
  hasRetiredNumberFallback,
  isLegacyAliasStub,
  languages,
  translationFallbacksPath,
  translationFallbacksSchema,
  usesEnglishFallback,
  type Lang,
  type LegacyEntry,
  type Tooltip,
  type TranslationFallbackMode,
  type TranslationFallbacks,
} from '@clarity/core';
import type { Tree } from './git.js';
import type { LegacyInput } from '../../packages/export/src/index.js';
import type { Publisher, Receipt } from './publisher.js';

type AppliedTooltip = TranslationFallbacks['tooltips'][string];

export function fallbackLanguages(editor: LegacyEntry['editor'] | undefined): Lang[] {
  return languages.filter((lang) => lang !== 'en' && editor?.[lang]?.englishFallback);
}

export function appliedTooltip(
  editor: LegacyEntry['editor'],
  document: Tooltip | undefined,
  evaluatedAt: number,
  policy?: TranslationFallbackMode,
): AppliedTooltip {
  const causes: AppliedTooltip['languages'] = {};
  for (const lang of languages) {
    if (lang === 'en' || !editor[lang]?.englishFallback) continue;
    causes[lang] =
      document && hasRetiredNumberFallback(document, lang)
        ? 'numbers'
        : document && usesEnglishFallback(document, lang, policy)
          ? 'age'
          : 'dependency';
  }
  return { evaluatedAt, languages: causes };
}

export function committedFallbacks(
  pub: Publisher,
  tree: Tree,
  live: LegacyInput,
): TranslationFallbacks {
  const stored = pub.read<unknown>(tree, translationFallbacksPath);
  const state =
    stored === undefined
      ? ({ tooltips: {}, globals: {} } as TranslationFallbacks)
      : translationFallbacksSchema.parse(stored);
  for (const [hash, row] of Object.entries(live.perks)) {
    if (!('editor' in row) || state.tooltips[hash] || !fallbackLanguages(row.editor).length)
      continue;
    const source = pub.read<Tooltip>(tree, `live/tooltips/${hash}.json`);
    state.tooltips[hash] = appliedTooltip(row.editor, source, 0);
  }
  return state;
}

export function frozenOwnFallback(
  state: TranslationFallbacks,
  hash: number,
  evaluationAt: number,
): TranslationFallbackMode {
  return {
    evaluationAt,
    own: (_source, language) =>
      language !== 'en' && state.tooltips[hash]?.languages[language] === 'age',
  };
}

export function recordFallbacks(
  pub: Publisher,
  tree: Tree,
  live: LegacyInput,
  receipt: Receipt,
  neutral: ReadonlySet<number> | undefined,
) {
  if (receipt.ageAt === undefined) return;
  const state = committedFallbacks(pub, tree, live);
  const authored = new Map(
    receipt.entries
      .filter(({ hash }) => !neutral?.has(hash))
      .map((row) => [row.hash, row.tooltipBlob]),
  );
  for (const [hash, row] of Object.entries(receipt.exported)) {
    if (isLegacyAliasStub(row)) continue;
    const root = authored.get(row.hash);
    if (!Object.keys(row.editor).some((lang) => lang !== 'en')) {
      delete state.tooltips[hash];
      continue;
    }
    const source = root
      ? (JSON.parse(pub.git.blob(root)) as Tooltip)
      : pub.read<Tooltip>(tree, `live/tooltips/${hash}.json`);
    const priorLanes = state.tooltips[hash]?.laneEvaluatedAt;
    state.tooltips[hash] = appliedTooltip(
      row.editor,
      source,
      root ? receipt.ageAt : (state.tooltips[hash]?.evaluatedAt ?? 0),
      root ? { evaluationAt: receipt.ageAt } : frozenOwnFallback(state, row.hash, receipt.ageAt),
    );
    if (!root && priorLanes) state.tooltips[hash].laneEvaluatedAt = priorLanes;
  }
  for (const hash of authored.keys()) if (!receipt.exported[hash]) delete state.tooltips[hash];
  for (const id of receipt.inPlace?.globals ?? []) {
    state.globals[id] = receipt.ageAt;
    if (state.globalLanes) delete state.globalLanes[id];
  }
  if (receipt.inPlace?.globalWithdrawals)
    state.globalWithdrawals = receipt.inPlace.globalWithdrawals;
  if (receipt.inPlace?.exportWithdrawals)
    state.exportWithdrawals = receipt.inPlace.exportWithdrawals;
  tree[translationFallbacksPath] = pub.git.writeBlob(JSON.stringify(state, null, 2) + '\n');
}
