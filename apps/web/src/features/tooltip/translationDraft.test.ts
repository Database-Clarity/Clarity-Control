import { expect, it } from 'vitest';
import { parseMarkup } from '@clarity/core';
import { englishStructure } from '../editor/numbers/englishStructure';
import { numberContext, numberSource, numberVersions } from '../editor/numbers/model';
import { convertChineseDraft } from './chineseDraft';

it('preserves the Keep Away scaffolding and clears prose and variable references', () => {
  const text = [
    'While no enemies are within 15 meters:',
    'Grants 10 Range, <enhanced/>${30+#d} Reload Speed, and decreases Accuracy Cone Growth.',
    'var tempGrowth = 5%',
    'enhanced (',
    'var d = 5',
    'var f = 2.5',
    'var tempGrowth = <enhanced/>7.5?%',
    '<enhanced/> Grants an additional #d Reload Speed.',
    ')',
  ].join('\n');
  expect(englishStructure(text)).toBe(
    [
      '',
      '',
      'var tempGrowth = 5%',
      'enhanced (',
      'var d = 5',
      'var f = 2.5',
      'var tempGrowth = <enhanced/>7.5?%',
      '<enhanced/>',
      ')',
    ].join('\n'),
  );
  expect(englishStructure('Deal 10 damage.')).toBe('');
  expect(englishStructure('var x = 5\nenhanced (\nText\n)')).toBe('\nvar x = 5\nenhanced (\n\n)');
});

it('keeps styled table rows and their empty cell positions', () => {
  const structure = englishStructure('< table wide >\n<bold/> | Damage |r Range\n<$>');
  expect(structure).toBe('< table wide >\n<bold/> | |r\n<$>');
  const [row] = parseMarkup(structure).lines[0]!.table!;
  expect(row.classNames).toContain('bold');
  expect(row.rowContent).toHaveLength(2);
  expect(row.rowContent?.[1]?.classNames).toContain('right');
});

it('describes one formula token with both evaluated variants and source context', () => {
  const source = numberSource(
    'Gain <enhanced/>${0.8+#d}% Super Energy.\nenhanced (\nvar d = 0.3\n)',
    undefined,
    'de',
  );
  const slot = source.slots[0]!;
  expect(numberContext(slot, '1,1')).toBe('Gain 1,1 % Super');
  expect(numberVersions(slot)).toBe('Base 0,8 · Enhanced 1,1');
});

it('converts prose in either Chinese script and preserves references and logic', async () => {
  const source = [
    '获得 <title 伤害 [额外伤害] /> #{=12} 和 ${1+#d}。',
    'import 伤害 [123]',
    'title 额外伤害 (',
    '获得额外伤害。 // 伤害',
    ')',
  ].join('\n');
  const traditional = await convertChineseDraft(source, 'zh-cht');
  expect(traditional).toBe(
    [
      '獲得 <title 傷害 [额外伤害] /> #{=12} 和 ${1+#d}。',
      'import 伤害 [123]',
      'title 额外伤害 (',
      '獲得額外傷害。 // 伤害',
      ')',
    ].join('\n'),
  );
  expect(await convertChineseDraft(traditional, 'zh-chs')).toBe(source);
});
