import { describe, expect, it } from 'vitest';
import {
  exportsOf,
  globalsInPlacePath,
  removedLinesPath,
  translationMaxAge,
  withReplacedEnglish,
  type GlobalRecord,
} from '@clarity/core';
import { L, encode } from '../../../../../scripts/publisher/testInPlace.js';
import { day, iso, line, world } from './testTranslationWorld';

/**
 * The removed-line table and the translation age rule, through real signed publishes and both
 * file builders. Each text is one marker word, so a page tells which language wrote each line.
 */
/** 140 exports Info; 142 reads it in German only, 143 in French only. */
async function removed({
  fr = true,
  from = 140,
  second = false,
}: { fr?: boolean; from?: number; second?: boolean } = {}) {
  const w = await world();
  w.save(140, {
    en: `enSource\n${line('Info', 'enLine')}`,
    de: `deSource\n${line('Info', 'deLine')}`,
    fr: `frSource\n${line('Info', 'frLine')}`,
  });
  w.save(142, { en: 'enReader', de: `deReader\nimport Info from ${from}` });
  if (fr) w.save(143, { en: 'enOther', fr: 'frOther\nimport Info from 140' });
  if (second) w.save(145, { en: 'enSecond', de: 'deSecond\nimport Info from 140' });
  w.save(141, { en: 'enOuter', de: 'deOuter' });
  w.save(144, { en: 'enAlone', de: 'deAlone' });
  if (from === 999) w.alias(140);
  await w.done([140, 141, 142, 144, ...(fr ? [143] : []), ...(second ? [145] : [])]);
  expect(w.page(142, 'de')).toBe('deLine deReader');
  w.pass(day);
  w.save(140, { en: 'enSource2' });
  await w.done([140]);
  return w;
}
const deadline = translationMaxAge;

describe('translation age', () => {
  it.each([
    ['one moment before 90 days', -1, 'deText'],
    ['at 90 days', 0, 'deText'],
    ['one moment after 90 days', 1, 'enSecond enThird'],
  ])('counts from the first English change: %s', async (_label, offset, shown) => {
    const w = await world();
    w.save(140, { en: 'enFirst', de: 'deText' });
    await w.done([140]);
    w.pass(100 * day);
    w.save(140, { en: 'enSecond' });
    await w.done([140]);
    // 100 days between the revisions, but the change is new.
    expect(w.page(140, 'de')).toBe('deText');
    w.pass(translationMaxAge + offset);
    w.save(140, { en: 'enSecond\nenThird' });
    expect(w.page(140, 'de')).toBe('deText');
    await w.done([140]);
    expect(w.page(140, 'de')).toBe(shown);
    expect(w.stored(140)!.text.de!.text).toBe('deText');
  });

  it('never changes a tooltip by itself, also when another one publishes', async () => {
    const w = await world();
    w.save(140, { en: 'enFirst', de: 'deText' });
    w.save(141, { en: 'enOther' });
    await w.done([140, 141]);
    w.save(140, { en: 'enSecond' });
    await w.done([140]);
    w.pass(translationMaxAge + 1);
    w.save(141, { en: 'enOther2' });
    await w.done([141]);
    expect(w.page(140, 'de')).toBe('deText');
  });

  it('starts no clock for an edit that keeps the English revision, and ends it with Still correct', async () => {
    const w = await world();
    w.save(140, { en: 'enFirst', de: 'deText' });
    await w.done([140]);
    const same = w.stored(140)!;
    same.text.en!.text = '<bold enFirst />';
    w.change({ 'tooltips/140.json': withReplacedEnglish(w.stored(140), same, w.time()) });
    w.pass(translationMaxAge + day);
    await w.done([140]);
    expect(w.page(140, 'de')).toBe('deText');
    w.save(140, { en: 'enSecond' });
    w.pass(80 * day);
    const correct = w.stored(140)!;
    correct.text.de!.sourceUpdatedAt = correct.text.en!.updatedAt;
    w.change({ 'tooltips/140.json': correct });
    w.pass(80 * day);
    await w.done([140]);
    expect(w.page(140, 'de')).toBe('deText');
    // The next change starts a new clock.
    w.save(140, { en: 'enThird' });
    w.pass(translationMaxAge + 1);
    await w.done([140]);
    expect(w.page(140, 'de')).toBe('enThird');
  });

  it.each(['main', 'Info'])('takes the whole tooltip to English for an old import of %s', async (name) => {
    const w = await world();
    const source = (text: string) => `${text}Source\n${line('Info', `${text}Line`)}`;
    w.save(140, { en: source('en'), de: source('de') });
    w.save(142, { en: `enReader\nimport ${name} from 140`, de: `deReader\nimport ${name} from 140` });
    w.save(141, { en: 'enOuter\nimport main from 142', de: 'deOuter\nimport main from 142' });
    await w.done([140, 141, 142]);
    expect(w.page(141, 'de')).toMatch(/^de\w+ de\w+ de\w+$/);
    w.pass(day);
    w.save(140, { en: `${source('en')}\nenNew` });
    await w.done([140]);
    w.pass(translationMaxAge + 1);
    // Only the outer one publishes. Its nested import is too old, though that one still shows German.
    w.save(141, { en: 'enOuter2\nimport main from 142', de: 'deOuter2\nimport main from 142' });
    await w.done([141]);
    expect(w.page(141, 'de')).toMatch(/^en\w+( en\w+)*$/);
    expect(w.page(142, 'de')).toMatch(/^de\w+ de\w+$/);
    // The source itself takes its published readers along, and brings them back.
    w.save(140, { en: `${source('en')}\nenNew2` });
    await w.done([140]);
    expect(w.page(142, 'de')).toMatch(/^en\w+( en\w+)*$/);
    w.save(140, { de: source('de') });
    await w.done([140]);
    expect(w.page(142, 'de')).toMatch(/^de\w+ de\w+$/);
    expect(w.page(141, 'de')).toMatch(/^de\w+ de\w+ de\w+$/);
  });

  it('lists a confirmed translation that players still see in English', async () => {
    const w = await world();
    w.save(140, { en: 'enSource', de: 'deSource', fr: 'frSource' });
    await w.done([140]);
    w.pass(10 * day);
    w.save(140, { en: 'enSource2' });
    await w.done([140]);
    w.pass(translationMaxAge + 1);
    expect(await w.waiting(140)).toBe(false);
    w.save(140, { fr: 'frSource2' });
    await w.done([140]);
    expect(w.page(140, 'de')).toBe('enSource2');
    expect(await w.waiting(140)).toBe(false);
    // Still correct: only the dates of the German change.
    w.save(140, { de: 'deSource' });
    expect(await w.waiting(140)).toBe(true);
    await w.done([140]);
    expect(w.page(140, 'de')).toBe('deSource');
    expect(await w.waiting(140)).toBe(false);
  });

  it('lists other markup in a translation that the older rule would not publish', async () => {
    const w = await world();
    const source = iso(w.time());
    w.save(140, { en: 'enSource', de: 'deSource' });
    await w.done([140]);
    w.pass(100 * day);
    w.save(140, { en: 'enSource2' });
    await w.done([140]);
    expect(w.page(140, 'de')).toBe('deSource');
    expect(await w.waiting(140)).toBe(false);
    w.save(140, { de: 'deSource deBold' }, { source });
    expect(await w.waiting(140)).toBe(true);
    await w.done([140]);
    expect(w.page(140, 'de')).toBe('deBold deSource');
    expect(await w.waiting(140)).toBe(false);
  });

  it.each([['editor', false], ['translator', true]])(
    'brings a reader back when the %s publishes its renewed source',
    async (_label, translator) => {
      const w = await world();
      w.save(140, { en: 'enSource', de: 'deSource' });
      w.save(142, { en: 'enReader', de: 'deReader' });
      w.save(143, { en: 'enOther', de: 'deOther' });
      await w.done([140, 142, 143]);
      w.pass(day);
      w.save(140, { en: 'enSource2' });
      await w.done([140]);
      w.pass(translationMaxAge + 1);
      // The source still shows German, but is too old for a text that is published now.
      w.save(142, { de: 'deReader2\nimport main from 140' });
      await w.done([142]);
      expect(w.page(140, 'de')).toBe('deSource');
      expect(w.page(142, 'de')).toBe('enReader');
      w.save(140, { de: 'deSource2' });
      await w.pub.publishBundle();
      if (translator) await w.translate([140], 'de');
      else await w.done([140]);
      expect(w.page(142, 'de')).toBe('deReader2 deSource2');
      // Who imports the reader now gets one language as well.
      w.save(143, { de: 'deOther2\nimport main from 142' });
      await w.done([143]);
      expect(w.page(143, 'de')).toBe('deOther2 deReader2 deSource2');
    },
  );

  it('is never mixed where a tooltip asks itself for a line that it lacks', async () => {
    const w = await world();
    w.save(142, { en: 'enReader', de: 'deReader\nimport Info from 999' });
    w.save(143, { en: 'enOther', de: 'deOther\nimport main from 999' });
    w.save(144, { en: 'enAlone', de: 'deAlone' });
    w.alias(142);
    await w.publish([142, 144]);
    await w.publish([143]);
    expect(w.page(142, 'de')).toBe('enReader');
    expect(w.page(143, 'de')).toBe('enOther');
  });

  it('is never mixed where two tooltips import each other', async () => {
    const w = await world();
    const first = (lang: string) =>
      `${lang}First\n${line('Foo', `${lang}Foo`)}\nimport Bar from 141`;
    const second = (lang: string) => `${lang}Second\n${line('Bar', `${lang}Bar`)}\nimport Foo from 140\nimport main from 144`;
    w.save(144, { en: 'enAlone' });
    w.save(140, { en: first('en'), de: first('de') });
    w.save(141, { en: second('en'), de: second('de') });
    w.save(143, { en: 'enReader\nimport main from 140', de: 'deReader\nimport main from 140' });
    await w.done([140, 141, 143, 144]);
    for (const hash of [140, 141, 143]) expect(w.page(hash, 'de')).toMatch(/^en\w+( en\w+)*$/);
  });

  it.each([['also', ' #Beta'], ['does not', '']])(
    'publishes the English of an old translation that uses a shared text, which the translation %s',
    async (_label, use) => {
      const w = await world();
      w.shared(({ definitions }) => {
        definitions.en!.body = 'enBeta';
        definitions.de = { ...definitions.de!, body: 'deBeta', sourceUpdatedAt: definitions.en!.updatedAt };
      });
      w.save(140, { en: 'enFirst #Beta', de: `deFirst${use}` });
      await w.done([140], { globals: true });
      w.pass(day);
      w.save(140, { en: 'enSecond #Beta' });
      await w.done([140]);
      w.pass(translationMaxAge + 1);
      w.save(140, { en: 'enThird #Beta' });
      await w.done([140]);
      expect(w.page(140, 'de')).toBe('enBeta enThird');
    },
  );

  it('shows a shared text that got too old since the last save as the publish will', async () => {
    const w = await world();
    w.shared(({ definitions }) => {
      definitions.en!.body = 'enBeta';
      definitions.de = { ...definitions.de!, body: 'deBeta', sourceUpdatedAt: definitions.en!.updatedAt };
    });
    w.save(142, { en: 'enReader', de: 'deReader #Beta' });
    await w.done([142], { globals: true });
    w.shared(({ definitions: { en } }) => {
      en!.replaced = { [en!.updatedAt]: iso(w.time()) };
      en!.updatedAt = iso(w.time());
      en!.body = 'enBeta2';
    });
    await w.done([], { globals: true });
    w.pass(80 * day);
    w.save(142, { en: 'enReader2' });
    const data = w.editorData();
    const shown = () => w.review(data, 142, 'de', 'next', new Set([142])).join(' ');
    expect(shown()).toBe('deBeta deReader');
    w.pass(10 * day + 1);
    expect(shown()).toBe('enReader2');
    await w.done([142]);
    expect(w.page(142, 'de')).toBe('enReader2');
  });

  it('judges a shared text by the same clock', async () => {
    const w = await world();
    w.save(142, { en: 'enReader #Beta', de: 'deReader #Beta' });
    await w.done([142]);
    w.shared((entry) => {
      const { en } = entry.definitions;
      entry.definitions.de!.sourceUpdatedAt = '2026-01-01T00:00:00Z';
      entry.definitions.en = { ...en!, body: 'enBeta', updatedAt: iso(w.time()), replaced: { '2026-01-01T00:00:00Z': iso(w.time()) } };
      entry.definitions.de!.body = 'deBeta';
    });
    await w.done([], { globals: true });
    expect(w.page(142, 'de')).toBe('deBeta deReader');
    w.pass(translationMaxAge);
    w.save(142, { en: 'enReader2 #Beta', de: 'deReader2 #Beta' });
    await w.done([142]);
    expect(w.page(142, 'de')).toBe('deBeta deReader2');
    w.pass(1);
    w.save(142, { en: 'enReader3 #Beta', de: 'deReader3 #Beta' });
    await w.done([142]);
    expect(w.page(142, 'de')).toBe('enBeta enReader3');
  });
});

describe('the removed-line table', () => {
  it('row 1: refuses an English removal while English still uses the line', async () => {
    const w = await world();
    w.save(140, { en: `enSource\n${line('Info', 'enLine')}` });
    w.save(142, { en: 'enReader\nimport Info from 140' });
    await w.done([140, 142]);
    w.save(140, { en: 'enSource2' });
    await w.refused('Tooltip T142 still uses Info of tooltip T140.', [140]);
  });

  it('row 1: names a shared text that still uses it', async () => {
    const w = await world();
    w.save(142, { en: 'enReader #Beta' });
    await w.done([142]);
    w.shared((entry) => { entry.tombstone = { at: iso(w.time()), by: 'alice' }; });
    await w.refused(/still uses Beta/, [], { globals: true });
  });

  it('rows 2 and 3: keeps a used translation from the publish on, and drops an unused one', async () => {
    const w = await removed();
    expect(w.kept()).toEqual({ Info: 'de,fr' });
    expect(w.page(142, 'de')).toBe('deLine deReader');
    expect(w.page(143, 'fr')).toBe('frLine frOther');
    const alone = await removed({ fr: false });
    expect(alone.kept()).toEqual({ Info: 'de' });
  });

  it('row 2: removes the English line together with its last English use', async () => {
    const w = await world();
    w.save(140, { en: `enSource\n${line('Info', 'enLine')}`, de: `deSource\n${line('Info', 'deLine')}` });
    w.save(142, { en: 'enReader\nimport Info from 140', de: 'deReader\nimport Info from 140' });
    await w.done([140, 142]);
    w.save(140, { en: 'enSource2' });
    w.save(142, { en: 'enReader2' });
    await w.done([140, 142]);
    expect(w.kept()).toEqual({ Info: 'de' });
    expect(w.page(142, 'de')).toBe('deLine deReader');
  });

  it('rows 4 and 5: refuses a translated removal until its last use is gone', async () => {
    const w = await world();
    w.save(140, { en: `enSource\n${line('Info', 'enLine')}`, de: `deSource\n${line('Info', 'deLine')}` });
    w.save(142, { en: 'enReader', de: 'deReader\nimport Info from 140' });
    await w.done([140, 142]);
    w.save(140, { de: 'deSource2' });
    await w.refused('Tooltip T142 still uses Info of tooltip T140 in de.', [140]);
    w.save(142, { de: 'deReader2' });
    await w.done([140, 142]);
    expect(w.kept()).toEqual({});
    expect(w.page(140, 'de')).toBe('deSource2');
  });

  it.each([
    ['source', 140, 'enSource3'],
    ['direct reader', 142, 'enReader2'],
  ])('row 6: keeps the line and its date at the deadline when its %s publishes', async (_label, hash, en) => {
    const w = await removed();
    const before = w.read(removedLinesPath);
    w.pass(deadline);
    // Its own translation is renewed, so that only the line is old.
    w.save(hash, { en, ...(hash === 142 ? { de: 'deReader2\nimport Info from 140' } : { de: 'deSource3' }) });
    await w.done([hash]);
    expect(w.read(removedLinesPath)).toEqual(before);
    expect(w.page(142, 'de')).toContain('deLine');
  });

  it('row 7: takes the line away at once with its last use', async () => {
    const w = await removed();
    w.save(142, { de: 'deReader2' });
    await w.done([142]);
    expect(w.kept()).toEqual({ Info: 'fr' });
    expect(w.page(142, 'de')).toBe('deReader2');
  });

  it('row 7: takes it away when the last alias use moves, and not when another reader stays', async () => {
    for (const shared of [false, true]) {
      const w = await removed({ fr: false, from: 999, second: shared });
      w.save(141, { en: `enOuter2\n${line('Info', 'enNew')}`, de: `deOuter2\n${line('Info', 'deNew')}` });
      w.alias(141);
      await w.done([141]);
      expect(w.kept()).toEqual({ Info: shared ? 'de' : '' });
      expect(w.page(142, 'de')).toBe('deNew deReader');
      if (shared) expect(w.page(145, 'de')).toBe('deLine deSecond');
    }
  });

  it.each([
    ['source', 140],
    ['direct reader', 142],
  ])('row 8: ends the line after the deadline when its %s publishes', async (_label, hash) => {
    const w = await removed({ fr: false });
    w.pass(deadline + 1);
    w.save(hash, hash === 140 ? { en: 'enSource3', de: 'deSource3' } : { en: 'enReader2', de: 'deReader2\nimport Info from 140' });
    await w.done([hash]);
    expect(w.kept()).toEqual({ Info: '' });
    expect(w.page(142, 'de')).toBe(hash === 140 ? 'enReader' : 'enReader2');
  });

  it('row 8: also replaces older secondary text in that language', async () => {
    const w = await removed({ fr: false });
    const input = w.live();
    const row = input.perks[142];
    if (!('editor' in row)) throw new Error('Expected a tooltip');
    row.editor.en!.secondary = 'enOld';
    row.editor.de!.secondary = 'deOld\nimport Info from 140';
    const parent = w.git.head(L)!;
    w.git.cas(L, parent, w.git.commit(parent, { ...w.git.tree(parent), 'liveDescriptions.json': w.git.writeBlob(encode(input)) }));
    w.pass(deadline + 1);
    w.save(140, { en: 'enSource3', de: 'deSource3' });
    await w.done([140]);
    const after = w.live().perks[142];
    expect('editor' in after && after.editor.de).toEqual({ main: 'enReader', secondary: 'enOld', englishFallback: true });
  });

  it('row 9: decides per language, name, and source', async () => {
    const w = await removed();
    w.pass(deadline + 1);
    w.save(142, { en: 'enReader2', de: 'deReader2\nimport Info from 140' });
    await w.done([142]);
    expect(w.kept()).toEqual({ Info: 'fr' });
    expect(w.page(143, 'fr')).toBe('frLine frOther');
  });

  it('row 10: an unrelated tooltip or alias changes nothing, also past the deadline', async () => {
    const w = await removed();
    const before = w.read(removedLinesPath);
    w.pass(deadline + 1);
    w.save(144, { en: 'enAlone2' });
    w.alias(144);
    await w.done([144]);
    expect(w.read(removedLinesPath)).toEqual(before);
    expect(w.page(142, 'de')).toBe('deLine deReader');
  });

  it('row 11: a saved, unpublished use changes no published reader', async () => {
    const w = await removed();
    const before = w.read(removedLinesPath);
    w.save(141, { de: 'deOuter2\nimport Info from 140' });
    w.save(144, { en: 'enAlone2' });
    await w.done([144]);
    expect(w.read(removedLinesPath)).toEqual(before);
  });

  it.each([
    ['a German import', { de: 'deOuter2\nimport Info from 140' }],
    ['an English import', { en: 'enOuter2\nimport Info from 140' }],
    ['a nested import', { de: 'deOuter2\nimport main from 142' }],
    ['a French import, where French has no other text', { fr: 'frOuter\nimport Info from 140' }],
  ])('row 12: refuses %s as a new use', async (_label, texts) => {
    const w = await removed();
    w.save(141, texts);
    await w.refused(/Tooltip T141( \(\w+\))? uses Info, which was removed in English/, [141]);
  });

  it('row 12: refuses a new use through an unchanged alias, and an alias moved onto one', async () => {
    const unchanged = await removed({ from: 999 });
    unchanged.save(141, { de: 'deOuter2\nimport Info from 999' });
    await unchanged.refused(/T141 \(de\) uses Info/, [141]);
    const moved = await world();
    moved.save(140, { en: `enSource\n${line('Info', 'enLine')}`, de: `deSource\n${line('Info', 'deLine')}` });
    moved.save(142, { en: 'enReader', de: 'deReader\nimport Info from 140' });
    moved.save(141, { en: 'enOuter', de: 'deOuter\nimport main from 999' });
    moved.save(144, { en: 'enAlone', de: 'deAlone' });
    moved.alias(144);
    await moved.done([140, 141, 142, 144]);
    moved.save(140, { en: 'enSource2' });
    await moved.done([140]);
    moved.save(142, { en: 'enReader2' });
    moved.alias(142);
    await moved.refused(/T141 \(de\) uses Info/, [142]);
  });

  it('row 13: a reader through an alias moved away in the same publish is no new use', async () => {
    const w = await removed({ fr: false, from: 140 });
    w.alias(142);
    w.save(142, { en: 'enReader2' });
    await w.done([142]);
    w.save(141, { en: 'enOuter2', de: 'deOuter2\nimport main from 999' });
    w.save(144, { en: 'enAlone2', de: 'deAlone2' });
    w.alias(144);
    await w.done([141, 144]);
    expect(w.kept()).toEqual({ Info: 'de' });
    expect(w.page(141, 'de')).toBe('deAlone2 deOuter2');
    expect(w.page(142, 'de')).toBe('deLine deReader');
  });

  it('row 14: an outdated draft with a new use is refused, and an old use follows rows 6 to 8', async () => {
    const w = await removed({ fr: false });
    const old = w.stored(141)!.text.en!.updatedAt;
    w.save(141, { en: 'enOuter2' });
    w.pass(translationMaxAge + 1);
    w.save(141, { de: 'deOuter2\nimport Info from 140' }, { source: old });
    await w.refused(/T141 \(de\) uses Info/, [141]);
    w.save(142, { en: 'enReader2' });
    await w.done([142]);
    expect(w.kept()).toEqual({ Info: '' });
    expect(w.page(142, 'de')).toBe('enReader2');
    // The same draft again: it used the line before, so it is no new use.
    w.save(142, { en: 'enReader3' });
    await w.done([142]);
    expect(w.page(142, 'de')).toBe('enReader3');
  });

  it('row 15: moves an old reader to a new target, and judges the old line by who was published', async () => {
    const w = await removed({ fr: false, from: 999 });
    w.pass(deadline + 1);
    w.save(141, { en: `enOuter2\n${line('Info', 'enNew')}`, de: `deOuter2\n${line('Info', 'deNew')}` });
    w.save(142, { en: 'enReader2', de: 'deReader2\nimport Info from 999' });
    w.alias(141);
    await w.done([141, 142]);
    expect(w.kept()).toEqual({ Info: '' });
    expect(w.page(142, 'de')).toBe('deNew deReader2');
  });

  it('row 16: moves a reader onto a line that English removes in the same publish', async () => {
    const w = await world();
    const source = (text: string) => ({ en: `en${text}\n${line('Info', `en${text}Line`)}`, de: `de${text}\n${line('Info', `de${text}Line`)}` });
    w.save(140, source('Source'));
    w.save(141, source('Outer'));
    w.save(142, { en: 'enReader', de: 'deReader\nimport Info from 999' });
    w.alias(140);
    await w.done([140, 141, 142]);
    w.save(141, { en: 'enOuter2' });
    w.alias(141);
    await w.done([141]);
    expect(w.kept()).toEqual({ Info: 'de' });
    expect(w.page(142, 'de')).toBe('deOuterLine deReader');
  });

  it('publishes one language by the same rows, and leaves the others alone', async () => {
    const w = await removed();
    await w.pub.publishBundle();
    w.save(140, { de: 'deSource3' });
    await w.translate([140], 'de');
    expect(w.kept()).toEqual({ Info: 'de,fr' });
    expect(w.page(142, 'de')).toBe('deLine deReader');
    w.save(141, { de: 'deOuter2\nimport Info from 140' });
    await expect(w.translate([141], 'de')).rejects.toThrow(/T141 \(de\) uses Info/);
    w.save(141, { de: 'deOuter2' });
    w.pass(deadline + 1);
    w.save(140, { de: 'deSource4' });
    await w.translate([140], 'de');
    expect(w.kept()).toEqual({ Info: 'fr' });
    expect(w.page(142, 'de')).toBe('enReader');
    expect(w.page(143, 'fr')).toBe('frLine frOther');
  });

  it('refuses a translator who removes a line that their language still uses', async () => {
    const w = await world();
    w.save(140, { en: `enSource\n${line('Info', 'enLine')}`, de: `deSource\n${line('Info', 'deLine')}` });
    w.save(142, { en: 'enReader', de: 'deReader\nimport Info from 140 ' });
    await w.done([140, 142]);
    await w.pub.publishBundle();
    w.save(140, { de: 'deSource2' });
    await expect(w.translate([140], 'de')).rejects.toThrow('Tooltip T142 still uses Info of tooltip T140 in de.');
    w.save(142, { de: 'deReader2' });
    await w.translate([142], 'de');
    await w.translate([140], 'de');
    expect(w.page(140, 'de')).toBe('deSource2');
  });

  it('row 17: restored English ends the removal, and a later one starts a new clock', async () => {
    const w = await removed({ fr: false });
    w.pass(80 * day);
    w.save(140, { en: `enSource3\n${line('Info', 'enLine3')}`, de: `deSource3\n${line('Info', 'deLine3')}` });
    await w.done([140]);
    expect(w.kept()).toEqual({});
    w.pass(20 * day);
    w.save(140, { en: 'enSource4' });
    await w.done([140]);
    w.pass(80 * day);
    w.save(142, { en: 'enReader2', de: 'deReader2\nimport Info from 140' });
    await w.done([142]);
    expect(w.kept()).toEqual({ Info: 'de' });
    expect(w.page(142, 'de')).toBe('deLine3 deReader2');
  });

  it('row 17: restored English serves a new reader in the same publish', async () => {
    const w = await removed({ fr: false });
    w.save(142, { de: 'deReader2' });
    await w.done([142]);
    expect(w.kept()).toEqual({ Info: '' });
    w.save(140, { en: `enSource3\n${line('Info', 'enLine3')}`, de: `deSource3\n${line('Info', 'deLine3')}` });
    w.save(142, { de: 'deReader3\nimport Info from 140' });
    await w.done([140, 142]);
    expect(w.kept()).toEqual({});
    expect(w.page(142, 'de')).toBe('deLine3 deReader3');
  });

  it('row 17: restored English keeps a reader whose source had the line only as a removed one', async () => {
    const w = await removed({ fr: false });
    w.save(140, { de: 'deSource2' });
    await w.done([140]);
    expect(w.page(142, 'de')).toBe('deLine deReader');
    w.save(140, { en: `enSource3\n${line('Info', 'enLine3')}`, de: `deSource3\n${line('Info', 'deLine3')}` });
    await w.done([140]);
    expect(w.kept()).toEqual({});
    expect(w.page(142, 'de')).toBe('deLine3 deReader');
  });

  it('keeps a removed line in and out of a tooltip that another publish changes', async () => {
    const w = await world();
    const { definitions } = w.read(w.entryPath) as GlobalRecord;
    w.shared((entry) => {
      entry.definitions.en!.body = 'enBeta';
      entry.definitions.de = { ...definitions.de!, body: 'deBeta', sourceUpdatedAt: definitions.en!.updatedAt };
    });
    w.save(140, { en: `enSource #Beta\n${line('Info', 'enLine')}\n${line('Rest', 'enRest')}`, de: `deSource #Beta\n${line('Info', 'deLine')}\n${line('Rest', 'deRest')}` });
    w.save(142, { en: 'enReader', de: 'deReader\nimport Info from 140' });
    w.save(143, { en: 'enOther', de: 'deOther\nimport main from 140' });
    await w.done([140, 142, 143], { globals: true });
    w.pass(day);
    // Info keeps its reader. Nobody reads Rest, so it goes at once, though the saved text has it.
    w.save(140, { en: 'enSource2 #Beta', de: `deSource2 #Beta\n${line('Rest', 'deRest')}` });
    await w.done([140]);
    expect(w.kept()).toEqual({ Info: 'de', Rest: '' });
    // A changed shared text writes 140 again without selecting it.
    w.shared(({ definitions: { de } }) => { de!.body = 'deBeta2'; });
    await w.done([], { globals: true });
    expect(w.page(140, 'de')).toBe('deBeta2 deSource2');
    expect(w.page(142, 'de')).toBe('deLine deReader');
    expect(w.page(143, 'de')).toBe('deBeta2 deOther deSource2');
    const row = w.live().perks[140]!;
    const { main } = 'editor' in row ? row.editor.de! : { main: '' };
    expect(Object.keys(exportsOf(main))).toEqual(['Info']);
  });

  it('moves a number only together with the tooltip that it moves to', async () => {
    const w = await removed({ fr: false, from: 999 });
    w.save(141, { en: `enOuter2\n${line('Info', 'enNew')}`, de: `deOuter2\n${line('Info', 'deNew')}` });
    w.alias(141);
    w.save(140, { de: 'deSource3' });
    await w.done([140]);
    expect(w.kept()).toEqual({ Info: 'de' });
    expect(w.page(142, 'de')).toBe('deLine deReader');
    await w.done([141]);
    expect(w.kept()).toEqual({ Info: '' });
    expect(w.page(142, 'de')).toBe('deNew deReader');
  });

  /** 142 reads Info of 140 in German, and has a line of its own that 143 reads. 145 reads 143. */
  const chain = async (name: string, remove = true) => {
    const w = await world();
    w.save(140, { en: `enSource\n${line('Info', 'enLine')}`, de: `deSource\n${line('Info', 'deLine')}` });
    w.save(142, { en: `enReader\n${line('Own', 'enOwn')}`, de: `deReader\nimport Info from 140\n${line('Own', 'deOwn')}` });
    w.save(143, { en: `enOther\nimport ${name} from 142`, de: `deOther\nimport ${name} from 142` });
    w.save(145, { en: 'enLast\nimport main from 143', de: 'deLast\nimport main from 143' });
    await w.done([140, 142, 143, 145]);
    if (!remove) return w;
    w.pass(day);
    w.save(140, { en: 'enSource2', de: `deSource2\n${line('Info', 'deLine')}` });
    await w.done([140]);
    return w;
  };
  const english = (w: Awaited<ReturnType<typeof world>>, ...hashes: number[]) => {
    for (const hash of hashes) expect(w.page(hash, 'de')).toMatch(/^en\w+( en\w+)*$/);
  };
  const german = (w: Awaited<ReturnType<typeof world>>, ...hashes: number[]) => {
    for (const hash of hashes) expect(w.page(hash, 'de')).toMatch(/^de\w+( de\w+)*$/);
  };

  it.each([
    ['main', 'reader', 142], ['main', 'source', 140],
    ['Own', 'reader', 142], ['Own', 'source', 140],
  ])('row 8: takes along who imports %s of a reader when the %s publishes', async (name, _label, hash) => {
    const w = await chain(name);
    w.pass(deadline + 1);
    w.save(hash, hash === 140 ? { en: 'enSource3', de: 'deSource3' } : { en: `enReader2\n${line('Own', 'enOwn')}` });
    await w.done([hash]);
    expect(w.kept()).toEqual({ Info: '' });
    english(w, 142, 143, 145);
  });

  it.each(['main', 'Own'])('row 7: leaves who imports %s of a reader that drops its use', async (name) => {
    const later = await chain(name);
    later.save(142, { de: `deReader2\n${line('Own', 'deOwn2')}` });
    await later.done([142]);
    expect(later.kept()).toEqual({ Info: '' });
    german(later, 142, 143, 145);
    // The same in the publish that removes the line.
    const together = await chain(name, false);
    together.save(140, { en: 'enSource2' });
    together.save(142, { de: `deReader2\n${line('Own', 'deOwn2')}` });
    await together.done([140, 142]);
    expect(together.kept()).toEqual({ Info: '' });
    german(together, 142, 143, 145);
  });

  it('row 3: removes a line whose translated source is too old, with its readers', async () => {
    const w = await chain('Own', false);
    w.pass(day);
    w.save(140, { en: `enSource2\n${line('Info', 'enLine')}` });
    await w.done([140]);
    w.pass(deadline + 1);
    w.save(140, { en: 'enSource3' });
    await w.done([140]);
    expect(w.kept()).toEqual({ Info: '' });
    english(w, 140, 142, 143, 145);
  });

  it('takes a line only from the language that drops it', async () => {
    const w = await world();
    w.save(140, { en: `enSource\n${line('Info', 'enLine')}`, fr: `frSource\n${line('Info', 'frLine')}` });
    w.save(143, {
      en: `enOther\n${line('Info', 'enInfo')}`, de: `deOther\n${line('Info', 'deInfo')}`,
      fr: `frOther\n${line('Info', 'frInfo')}`,
    });
    await w.done([140, 143]);
    w.save(140, { en: 'enSource2' });
    w.save(143, { de: 'deOther2' });
    w.save(144, { en: 'enReader', fr: 'frReader\nimport Info from 140\nimport Info from 143' });
    await w.done([140, 143, 144]);
    expect(w.kept()).toEqual({ Info: 'fr' });
    expect(w.page(144, 'fr')).toBe('frInfo frLine frReader');
    expect(w.page(143, 'de')).toBe('deOther2');
  });

  it('shows a new reader of a moved number with the target that is out', async () => {
    const w = await removed({ fr: false, from: 999 });
    w.save(141, { en: 'enOuter2', de: 'deOuter2' });
    w.alias(141);
    w.save(145, { en: 'enLast', de: 'deLast\nimport main from 999' });
    w.save(140, { de: 'deSource3' });
    await w.done([140, 145]);
    expect(w.page(145, 'de')).toBe('deLast deSource3');
  });

  it('shows what an import publishes with, also where only its published text names it', async () => {
    const w = await world();
    w.save(140, { en: 'enSource', de: 'deSource' });
    w.save(144, { en: 'enAlone' });
    w.save(142, { en: 'enReader', de: 'deReader\nimport main from 140\nimport main from 144' });
    await w.done([140, 142, 144]);
    expect(w.page(142, 'de')).toBe('enReader');
    w.save(142, { de: 'deReader2' });
    w.save(144, { de: 'deAlone' });
    w.save(143, { en: 'enOther', de: 'deOther\nimport main from 142' });
    await w.done([143, 144]);
    expect(w.page(143, 'de')).toBe('deAlone deOther deReader deSource');
  });

  it('row 10: shows that a new reader of another line leaves an old removal alone', async () => {
    const w = await chain('Own');
    w.pass(deadline + 1);
    w.save(144, { en: 'enNew', de: 'deNew\nimport Own from 142' });
    await w.done([144]);
    expect(w.kept()).toEqual({ Info: 'de' });
    german(w, 142, 143, 144, 145);
  });

  it('takes a reader to English when its number moves to a tooltip without that language', async () => {
    const w = await removed({ fr: false, from: 999 });
    w.save(146, { en: `enPlain\n${line('Info', 'enPlainLine')}` });
    w.alias(146);
    await w.done([146]);
    expect(w.page(142, 'de')).toBe('enReader');
  });

  it('refuses a removed shared text once the switch is off, and never shows its name', async () => {
    const w = await world();
    w.save(140, { en: 'enPlain', de: 'dePlain' });
    w.save(141, { en: 'enPlain41', de: 'dePlain41' });
    w.save(142, { en: 'enReader', de: 'deReader #Beta' });
    w.shared(({ definitions }) => {
      definitions.de = { ...definitions.de!, body: 'deBeta', sourceUpdatedAt: definitions.en!.updatedAt };
    });
    await w.done([140, 141, 142], { globals: true });
    w.shared((entry) => { entry.tombstone = { at: iso(w.time()), by: 'alice' }; });
    await w.done([], { globals: true });
    const fence = w.read(globalsInPlacePath);
    delete fence.translationAge;
    w.change({ [globalsInPlacePath]: fence });
    w.save(142, { en: 'enReader2' });
    await w.refused('Beta was removed in English. Remove it from the text.', [142]);
    expect(w.page(142, 'de')).toBe('deBeta deReader');
    w.save(142, { de: 'deReader2' });
    expect((await w.publish([142])).status).toBe('done');
    expect(w.page(142, 'de')).toBe('deReader2');
  });

  it('row 18: without the switch, the older rules decide and nothing is recorded', async () => {
    const w = await world({ on: false });
    w.save(140, { en: 'enFirst', de: 'deText' });
    await w.done([140]);
    w.pass(translationMaxAge + 1);
    w.save(140, { en: 'enSecond' });
    await w.done([140]);
    expect(w.page(140, 'de')).toBe('enSecond');
    expect(w.kept()).toEqual({});
    expect(w.current()[removedLinesPath]).toBeUndefined();
  });

  it('keeps and ends a removed shared text the same way', async () => {
    const w = await world();
    w.save(140, { en: 'enPlain', de: 'dePlain' });
    w.save(141, { en: 'enPlain41', de: 'dePlain41' });
    w.save(142, { en: 'enReader', de: 'deReader #Beta' });
    w.shared((entry) => {
      entry.definitions.de!.body = 'deBeta';
      entry.definitions.de!.sourceUpdatedAt = entry.definitions.en!.updatedAt;
    });
    await w.done([140, 141, 142], { globals: true });
    expect(w.page(142, 'de')).toBe('deBeta deReader');
    w.shared((entry) => { entry.tombstone = { at: iso(w.time()), by: 'alice' }; });
    await w.done([], { globals: true });
    expect(w.kept()).toEqual({ Beta: 'de' });
    w.pass(deadline);
    w.save(142, { en: 'enReader2', de: 'deReader2 #Beta' });
    await w.done([142]);
    expect(w.page(142, 'de')).toBe('deBeta deReader2');
    w.save(140, { de: 'dePlain2 #Beta' });
    await w.refused(/T140 \(de\) uses Beta/, [140]);
    w.pass(1);
    w.save(142, { en: 'enReader3', de: 'deReader3 #Beta' });
    await w.done([142]);
    expect(w.kept()).toEqual({ Beta: '' });
    expect(w.page(142, 'de')).toBe('enReader3');
  });
});
