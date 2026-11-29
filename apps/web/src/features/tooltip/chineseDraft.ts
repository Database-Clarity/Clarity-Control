import {
  markupCommentContext,
  numberBlockOpen,
  numberMathRanges,
  numberTargetRanges,
  variableReferences,
} from '@clarity/core';

export async function convertChineseDraft(text: string, target: 'zh-chs' | 'zh-cht') {
  const convert =
    target === 'zh-cht'
      ? (await import('opencc-js/cn2t')).Converter({ from: 'cn', to: 't' })
      : (await import('opencc-js/t2cn')).Converter({ from: 't', to: 'cn' });
  const { comments } = markupCommentContext(text);
  const protectedRanges = [...comments, ...numberMathRanges(text), ...variableReferences(text)];
  for (const match of text.matchAll(/[^\r\n]+/g)) {
    const line = match[0];
    const from = match.index;
    if (numberBlockOpen.test(line.trim()) || /^\s*import\b/.test(line)) {
      protectedRanges.push({ from, to: from + line.length });
      continue;
    }
    for (const range of numberTargetRanges(line))
      protectedRanges.push({ from: from + range.from, to: from + range.to });
    for (const url of line.matchAll(/(?:https?:\/\/|mailto:)[^\s<>]+/g))
      protectedRanges.push({ from: from + url.index, to: from + url.index + url[0].length });
  }

  let result = '';
  let at = 0;
  for (const { from, to } of protectedRanges.sort((a, b) => a.from - b.from)) {
    if (to <= at) continue;
    if (from > at) result += convert(text.slice(at, from));
    result += text.slice(Math.max(at, from), to);
    at = to;
  }
  return result + convert(text.slice(at));
}
