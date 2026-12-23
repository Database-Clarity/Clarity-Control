import { describe, expect, it } from 'vitest';
import { removedLinesPath, type RemovedLines } from '@clarity/core';
import { day, line, world, type Texts } from './testTranslationWorld';

/**
 * Cases that a review or the random histories (translationHistories.test.ts) found. `done` compares
 * both files with what Review showed before the publish and shows after it.
 */
const plain = (name: string, text: string) => `export ${name} (\n${text}\n)`;
const beta = { globals: true, names: ['Beta'] };
const barrier = { globals: true, names: ['Barrier'] };
const both = { globals: true, names: ['Beta', 'Barrier'] };
type World = Awaited<ReturnType<typeof world>>;
/** Which languages keep a removed line. */
const kept = (w: World, name: string) =>
  Object.keys((w.read(removedLinesPath) as RemovedLines).lines.find((entry) => entry.name === name)!.kept);
async function start(texts: Record<number, Texts | undefined>, shared: Record<string, Texts> = {}, options?: Parameters<typeof world>[0]) {
  const w = await world(options);
  w.save(141, { en: 'enP', de: 'deP' });
  w.save(140, { en: 'enSource', de: 'deSource' });
  for (const [name, text] of Object.entries(shared)) w.text(name, text);
  for (const [hash, text] of Object.entries(texts)) if (text) w.save(Number(hash), text);
  await w.done([...new Set([140, 141, ...Object.keys(texts).map(Number)])], Object.keys(shared).length ? { globals: true, names: Object.keys(shared) } : undefined);
  return w;
}

describe('a tooltip that the publish does not select', () => {
  const info = { en: `enS\n${line('Info', 'enLine')}`, de: `deS\n${line('Info', 'deLine')}` };
  it.each([
    ['its own text is old', { old: true }],
    ['its own text is current', { old: false }],
    ['English removes the line in the same publish', { old: true, same: true }],
    ['a translator publishes', { old: true, translator: true }],
  ])('keeps its translation when what it imports drops a removed line: %s', async (_name, { old, same = false, translator = false }: { old: boolean; same?: boolean; translator?: boolean }) => {
    const w = await start({
      140: info,
      142: { en: 'enM', de: 'deM\nimport Info from 140' },
      145: { en: 'enR', de: 'deR\nimport main from 142' },
    });
    w.pass(day);
    if (old) {
      w.save(145, { en: 'enR2' });
      await w.done([145]);
    }
    w.pass(day);
    if (!same) {
      w.save(140, { en: 'enS2' });
      await w.done([140]);
    }
    w.pass(89 * day + 5000);
    if (same) w.save(140, { en: 'enS2' });
    w.save(142, { de: 'deM2' });
    if (translator) await w.translate([142], 'de');
    else await w.done(same ? [140, 142] : [142]);
    expect(w.page(145, 'de')).toBe('deM2 deR');
  });
});

it('a translator can publish a tooltip that shows the kept line of another one', async () => {
  const w = await start({
    140: { en: `enS\n${line('Info', 'enLine')}`, de: `deS\n${line('Info', 'deLine')}` },
    142: { en: 'enM', de: 'deM\nimport main from 140' },
    145: { en: 'enR', de: 'deR\nimport Info from 140' },
  });
  w.save(140, { en: 'enS2' });
  await w.done([140]);
  expect(kept(w, 'Info')).toEqual(['de']);
  w.save(142, { de: 'deM2\nimport main from 140' });
  await w.translate([142], 'de');
  expect(w.page(142, 'de')).toBe('deM2 deS');
});

describe('a text with two shared texts', () => {
  /** German of 144 uses Beta and Barrier. English removes Beta on day 96. */
  const uses = async (old: boolean) => {
    const w = await start(
      { 143: { en: 'enM', de: 'deM #Beta' }, 144: { en: 'enQ', de: 'deQ #Beta\nimport Barrier from global' } },
      { Beta: { en: 'enBeta', de: 'deBeta' }, Barrier: { en: 'enBar', de: 'deBar' } },
    );
    w.pass(95 * day);
    if (old) {
      w.text('Barrier', { en: 'enBarTwo' });
      await w.done([], barrier);
    }
    w.pass(day);
    w.text('Beta', null);
    await w.done([], beta);
    expect(kept(w, 'Beta')).toEqual(['de']);
    return w;
  };
  describe.each([['older than its English', true], ['current', false]])('one is %s', (_name, old) => {
    it('row 8: goes to English with the other line after its 90 days', async () => {
      const w = await uses(old);
      w.pass(90 * day + 1);
      w.save(143, { de: 'deM2' });
      await w.done([143]);
      expect(kept(w, 'Beta')).toEqual([]);
      expect(w.page(144, 'de')).toBe('enQ');
    });
    it('is an old user when the other shared text is published', async () => {
      const w = await uses(old);
      w.pass(day);
      w.text('Barrier', { de: 'deBarTwo' });
      await w.done([], barrier);
      expect(w.page(144, 'de')).toBe('deBarTwo deBeta deQ');
    });
    it('row 6: is an old user when it drops the other shared text', async () => {
      const w = await uses(old);
      w.pass(day);
      w.save(144, { de: 'deQ2 #Beta' });
      await w.done([144]);
      expect(w.page(144, 'de')).toBe('deBeta deQ2');
    });
    it('row 6: keeps its line when another reader drops it', async () => {
      const w = await uses(old);
      w.pass(day);
      w.save(143, { de: 'deM2' });
      await w.done([143]);
      expect(w.page(144, 'de')).toBe('deBar deBeta deQ');
    });
  });
  it.each([
    ['alone, still kept', [], false],
    ['alone, ended', [], true],
    ['beside another tooltip, ended', [140], true],
  ])('is an old user when one of two removed texts comes back: %s', async (_name, others, ended) => {
    const w = await uses(false);
    w.pass(day);
    w.text('Barrier', null);
    await w.done([], barrier);
    if (ended) {
      w.pass(91 * day);
      w.save(143, { de: 'deM3' });
      w.save(144, { en: 'enQ2' });
      await w.done([143, 144]);
      expect(w.page(144, 'de')).toBe('enQ2');
    }
    w.pass(day);
    w.text('Barrier', { en: 'enBarNew', de: 'deBarNew' });
    if (others.length) w.save(140, { en: 'enSource2' });
    await w.done(others, barrier);
    expect(w.page(144, 'de')).toBe(ended ? 'enQ2' : 'deBarNew deBeta deQ');
  });
  it('ends the line that a removed shared text uses', async () => {
    const w = await start(
      { 143: { en: 'enM', de: 'deM\nimport Barrier from global' } },
      { Beta: { en: 'enBeta', de: 'deBeta' }, Barrier: { en: 'enBar', de: 'deBar #Beta' } },
    );
    w.text('Beta', null);
    await w.done([], beta);
    w.pass(90 * day + 1);
    w.text('Barrier', null);
    await w.done([], barrier);
    expect(kept(w, 'Beta')).toEqual([]);
    expect(w.page(143, 'de')).toBe('enM');
  });
});

describe('an export whose words show on the page', () => {
  describe.each([
    ['takes off the wrapper', 'enS\nenPart', 'enPart enS'],
    ['renames it', `enS\n${plain('Other', 'enPart')}`, 'enPart enS'],
    ['removes it', 'enS2', 'enS2'],
  ])('English %s', (_name, en, page) => {
    it.each([true, false])('keeps the translated words, with the rule: %s', async (on) => {
      const w = await start({ 140: { en: `enS\n${plain('Info', 'enPart')}`, de: `deS\n${plain('Info', 'dePart')}` }, 144: { en: 'enQ', de: 'deQ\nimport main from 140' } }, {}, { on });
      w.pass(day);
      w.save(140, { en });
      await w.done([140]);
      expect(w.page(140, 'en')).toBe(page);
      expect(w.page(140, 'de')).toBe('dePart deS');
      expect(w.page(144, 'de')).toBe('dePart deQ deS');
      // The same block saved again in the translation stays as well.
      w.pass(day);
      w.save(140, { de: `deS2\n${plain('Info', 'dePart2')}` });
      await w.done([140]);
      expect(w.page(140, 'de')).toBe('dePart2 deS2');
    });
  });
  it('removes a hidden one as a whole', async () => {
    const w = await start({ 140: { en: `enS\n${line('Info', 'enPart')}`, de: `deS\n${line('Info', 'dePart')}` }, 144: { en: 'enQ', de: 'deQ\nimport main from 140' } });
    w.save(140, { en: 'enS2' });
    await w.done([140]);
    expect(JSON.stringify(w.live().perks[140])).not.toContain('dePart');
    expect(w.page(144, 'de')).toBe('deQ deS');
  });
});

describe('Review and the publish', () => {
  it.each([
    ['published', false, 'enM'],
    ['saved', true, 'deBeta deM2'],
  ])('judge a removed shared text by its published dates: new English was only %s', async (_name, later, page) => {
    const w = await start({ 142: { en: 'enM', de: 'deM #Beta' } }, { Beta: { en: 'enBeta', de: 'deBeta' } });
    w.pass(day);
    w.text('Beta', { en: 'enBeta2' });
    if (!later) await w.done([], beta);
    w.pass(85 * day);
    // Saved, but never published.
    w.text('Beta', { en: 'enBeta3', ...(!later && { de: 'deBeta3' }) });
    w.pass(6 * day);
    w.text('Beta', null);
    w.save(142, { de: 'deM2 #Beta' });
    await w.done([142], beta);
    expect(w.page(142, 'de')).toBe(page);
  });
  /** German of 142 is in English by its own age while a removed line of it is still kept for 144. */
  const old = async (use: string, shared: boolean) => {
    const w = await start(
      {
        ...(!shared && { 140: { en: `enS\n${line('Info', 'enLine')}`, de: `deS\n${line('Info', 'deLine')}` } }),
        142: { en: 'enM', de: `deM${use}` },
        144: { en: 'enQ', de: `deQ${use}` },
      },
      { Beta: { en: 'enBeta', de: 'deBeta' } },
    );
    w.pass(day);
    w.save(142, { en: 'enM2' });
    await w.done([142]);
    w.pass(20 * day);
    if (shared) w.text('Beta', null);
    else w.save(140, { en: 'enS2' });
    await w.done(shared ? [] : [140], shared ? beta : undefined);
    w.pass(75 * day);
    w.save(142, { en: 'enM3' });
    await w.done([142]);
    expect(w.page(142, 'de')).toBe('enM3');
    return w;
  };
  it.each([['a shared text', ' #Beta', true], ['a named import', '\nimport Info from 140', false]])(
    'give a page in English no line back after 90 days: %s',
    async (_name, use, shared) => {
      const w = await old(use, shared);
      w.pass(16 * day);
      w.save(142, { de: `deM3${use}` });
      await w.done([142]);
      expect(w.page(142, 'de')).toBe('enM3');
      expect(w.page(144, 'de')).toContain('deQ');
      // Without the line it is back.
      w.save(142, { de: 'deM4' });
      await w.done([142]);
      expect(w.page(142, 'de')).toBe('deM4');
    },
  );
  it.each([['a shared text', ' #Beta', true], ['a named import', '\nimport Info from 140', false]])(
    'give it back within the 90 days: %s',
    async (_name, use, shared) => {
      const w = await old(use, shared);
      w.pass(14 * day);
      w.save(142, { de: `deM3${use}` });
      await w.done([142]);
      expect(w.page(142, 'de')).toContain('deM3');
    },
  );
  it.each(['main', 'Info'])('end a line with who reads it now, also when the new text takes %s of another reader', async (name) => {
    const w = await start(
      { 142: { en: 'enM', de: 'deM #Beta' }, 144: { en: `enQ\n${line('Info', 'enPart')}`, de: `deQ #Beta\n${line('Info', 'dePart')}` } },
      { Beta: { en: 'enBeta', de: 'deBeta' } },
    );
    w.text('Beta', null);
    await w.done([], beta);
    w.pass(90 * day + 1);
    w.save(142, { de: `deM2\nimport ${name} from 144` });
    await w.done([142]);
    expect(w.page(144, 'de')).toBe('enQ');
    expect(w.page(142, 'de')).toBe('enM');
  });
  it.each([['imported by another tooltip', true], ['imported by nobody', false]])(
    'drop a hidden block with a missing part when English drops it: %s',
    async (_name, imported) => {
      const w = await start({
        142: { en: `enM\n${line('Info', 'enLine')}`, fr: `frM\n${line('Info', 'frLine\nimport main from 140')}` },
        ...(imported && { 144: { en: 'enQ', fr: 'frQ\nimport main from 142' } }),
      });
      // 140 has no French, so the whole tooltip was in English.
      expect(w.page(142, 'fr')).toBe('enM');
      w.save(142, { en: 'enM2' });
      await w.done([142]);
      expect(w.page(142, 'fr')).toBe('frM');
      if (imported) expect(w.page(144, 'fr')).toBe('frM frQ');
    },
  );
  it('drop a block that cannot be complete before the line that its tooltip needs', async () => {
    // German of 142 needs Info of 140. Its old block Own needs what German lacks, and English drops both.
    const w = await start({
      140: { en: `enS\n${line('Info', 'enLine')}`, de: `deS\n${line('Info', 'deLine')}` },
      142: { en: `enM\n${line('Own', 'enOwn')}`, de: `deM\nimport Info from 140\n${line('Own', 'deOwn\nimport main from 143')}` },
      143: { en: 'enR' },
    });
    expect(w.page(142, 'de')).toBe('enM');
    w.save(140, { en: 'enS2' });
    w.save(142, { en: 'enM2' });
    await w.done([140, 142]);
    expect(kept(w, 'Info')).toEqual(['de']);
    expect(w.page(142, 'de')).toBe('deLine deM');
  });
  it('keep what a moved number shows, also when its own age is over', async () => {
    const w = await start({ 142: { en: 'enM', de: 'deM' }, 143: { en: 'enR', de: 'deR' } });
    w.alias(142);
    w.save(142, { en: 'enM', de: 'deM' });
    w.save(143, { de: 'deR2\nimport main from 999' });
    await w.done([142, 143]);
    w.save(142, { en: 'enM2' });
    await w.done([142]);
    w.pass(91 * day);
    w.save(140, { en: 'enSource2' });
    await w.done([140]);
    expect(w.page(143, 'de')).toBe('deM deR2');
  });
});

describe('a shared text and the rest of a publish', () => {
  it('comes back for its old readers more than 90 days after its removal', async () => {
    const w = await start({ 142: { en: 'enM', de: 'deM #Beta' } }, { Beta: { en: 'enBeta', de: 'deBeta' } });
    w.text('Beta', null);
    await w.done([], beta);
    w.pass(90 * day + 1);
    w.save(142, { en: 'enM2' });
    await w.done([142]);
    expect(w.page(142, 'de')).toBe('enM2');
    w.pass(day);
    w.text('Beta', { en: 'enBetaNew', de: 'deBetaNew' });
    await w.done([], beta);
    expect(w.page(142, 'de')).toBe('deBetaNew deM');
  });
  it('that has to stay out does not hold back a tooltip with another one', async () => {
    const w = await start(
      { 142: { en: 'enM', de: 'deM' }, 143: { en: 'enR #Beta', de: 'deR' } },
      { Beta: { en: 'enBeta', de: 'deBeta' }, Barrier: { en: 'enBar', de: 'deBar' } },
    );
    w.text('Barrier', null);
    await w.done([], barrier);
    // English of 143 still uses Beta, so only its removal waits.
    w.text('Beta', null);
    w.text('Barrier', { en: 'enBarNew', de: 'deBarNew' });
    w.save(142, { en: 'enM2\nimport Barrier from global', de: 'deM2\nimport Barrier from global' });
    const result = await w.publish([142], both);
    expect(result).toMatchObject({ status: 'done', globalRefusals: [{ error: 'Tooltip 143 still uses Beta.' }] });
    expect([w.page(142, 'en'), w.page(142, 'de')]).toEqual(['enBarNew enM2', 'deBarNew deM2']);
  });
});

describe('a shared text gets a new name while a kept line uses it', () => {
  const gamma = { globals: true, names: ['Gamma'] };
  const shared = { Beta: { en: 'enBeta', de: 'deBeta' }, Barrier: { en: 'enBar', de: 'deBar #Beta' } };
  const reader = { 143: { en: 'enM', de: 'deM\nimport Barrier from global' } };
  it('in the publish of the removal', async () => {
    const w = await start(reader, shared);
    w.rename('Beta', 'Gamma');
    w.text('Barrier', null);
    await w.done([], { globals: true, names: ['Gamma', 'Barrier'] });
    expect(w.page(143, 'de')).toBe('deBar deBeta deM');
  });
  it('after the removal, before a reader is published', async () => {
    const w = await start(reader, shared);
    w.text('Barrier', null);
    await w.done([], barrier);
    w.rename('Beta', 'Gamma');
    await w.done([], gamma);
    w.save(143, { de: 'deM2\nimport Barrier from global' });
    await w.done([143]);
    expect(w.page(143, 'de')).toBe('deBar deBeta deM2');
  });
  it('together with a reader', async () => {
    const w = await start(reader, shared);
    w.text('Barrier', null);
    await w.done([], barrier);
    w.rename('Beta', 'Gamma');
    w.save(143, { de: 'deM2\nimport Barrier from global' });
    await w.done([143], gamma);
    expect(w.page(143, 'de')).toBe('deBar deBeta deM2');
  });
  it('and the line is the block of a tooltip', async () => {
    const w = await start({
      140: { en: `enS\n${plain('Info', 'enLine')}`, de: `deS\n${plain('Info', 'deLine #Beta')}` },
      142: { en: 'enM', de: 'deM\nimport Info from 140' },
    }, { Beta: shared.Beta });
    w.save(140, { en: 'enS2', de: 'deS2' });
    await w.done([140]);
    w.rename('Beta', 'Gamma');
    await w.done([], gamma);
    w.save(140, { de: 'deS3' });
    await w.done([140]);
    expect(w.page(142, 'de')).toBe('deBeta deLine deM');
  });
  it('and the block imports the text', async () => {
    const w = await start({
      142: { en: `enS\n${plain('Info', 'enLine')}`, de: `deS\n${plain('Info', 'deLine\nimport Barrier from global')}` },
      143: { en: 'enM', de: 'deM\nimport Info from 142' },
    }, { Barrier: { en: 'enBar', de: 'deBar' } });
    w.save(142, { en: 'enS2', de: 'deS2' });
    await w.done([142]);
    w.rename('Barrier', 'Wall');
    await w.done([], { globals: true, names: ['Wall'] });
    expect(w.page(143, 'de')).toBe('deBar deLine deM');
  });
});

describe('a new name and a removal of the same shared text', () => {
  const reader = { 143: { en: 'enM', de: 'deM #Beta' } };
  const shared = { Beta: { en: 'enBeta', de: 'deBeta' } };
  const gamma = { globals: true, names: ['Gamma'] };
  it('a text that comes back under another name keeps its readers', async () => {
    const w = await start(reader, shared);
    w.text('Beta', null);
    await w.done([], beta);
    w.text('Beta', { en: 'enBeta2', de: 'deBeta2' });
    w.rename('Beta', 'Gamma');
    await w.done([], gamma);
    expect(w.page(143, 'de')).toBe('deBeta2 deM');
  });
  it('a removed text with a new name that was never published keeps its readers', async () => {
    const w = await start(reader, shared);
    w.rename('Beta', 'Gamma');
    w.text('Gamma', null);
    await w.done([], gamma);
    expect(w.page(143, 'de')).toBe('deBeta deM');
    w.save(143, { de: 'deM2 #Gamma' });
    await w.done([143]);
    expect(w.page(143, 'de')).toBe('deBeta deM2');
  });
  it.each([['de', 'deM2 deNew'], ['only English', 'enM']])('a new text with the name of a removed one ends the old one (%s)', async (lang, page) => {
    const w = await start(reader, shared);
    w.text('Beta', null);
    await w.done([], beta);
    w.pass(day);
    w.fresh('Beta', 'g_fixture9000', { en: 'enNew', ...(lang === 'de' && { de: 'deNew' }) });
    w.save(143, { de: 'deM2 #Beta' });
    await w.done([143], beta);
    expect(w.page(143, 'de')).toBe(page);
  });
  it('Review does not take a saved text of a removed one for what is out', async () => {
    const w = await start({ 143: { en: 'enM', de: 'deM' } }, { Barrier: { en: 'enBar' } });
    w.text('Barrier', { de: 'deBar' });
    w.text('Barrier', null);
    w.save(143, { de: 'deM2\nimport Barrier from global' });
    await w.done([143]);
    expect(w.page(143, 'de')).toBe('enM');
  });
  it('a page never shows the name of a removed text that is still out under its old one', async () => {
    const w = await start(reader, shared);
    w.rename('Beta', 'Gamma');
    w.text('Gamma', null);
    w.save(143, { en: 'enM2 #Gamma' });
    const result = await w.publish([143]);
    expect(JSON.stringify(result)).toContain('Gamma was removed in English. Remove it from the text.');
    expect(w.page(143, 'en')).toBe('enM');
  });
  it('nor the name that a removed text only had between two saves', async () => {
    const w = await start(reader, shared);
    w.text('Beta', null);
    await w.done([], beta);
    w.text('Beta', { en: 'enBeta2' });
    w.rename('Beta', 'Gamma');
    w.text('Gamma', null);
    w.save(143, { de: 'deM2 #Gamma' });
    const result = await w.publish([143]);
    expect(JSON.stringify(result)).toContain('Gamma was removed in English. Remove it from the text.');
    expect(w.page(143, 'de')).toBe('deBeta deM');
  });
});

describe('a title and an export with the same name', () => {
  const clash = async (name: string, readsBeta: boolean) => {
    const w = await start(
      { ...(readsBeta && { 143: { en: 'enM', de: 'deM #Beta' } }), 144: { en: 'enQ', de: 'deQ <title see [Note] />' } },
      { Beta: { en: 'enBeta', de: 'deBeta' }, Note: { en: 'enNote', de: 'deNote #Beta' }, Barrier: { en: 'enBar', de: 'deBar' } },
      { note: true },
    );
    w.rename('Barrier', name);
    await w.publish([], { globals: true, names: [name] });
    w.text('Beta', null);
    await w.done([], beta);
    return w;
  };
  it.each(['Other', 'Note'])('row 10: export %s leaves a line alone that it does not use', async (name) => {
    const w = await clash(name, true);
    w.pass(90 * day + 1);
    w.text(name, { de: 'deBarTwo' }, { kind: 'exports' });
    await w.done([], { globals: true, names: [name] });
    expect(w.page(143, 'de')).toBe('deBeta deM');
  });
  it.each(['Other', 'Note'])('row 12: export %s cannot start to use the line', async (name) => {
    const w = await clash(name, false);
    w.text(name, { de: 'deBarTwo #Beta' }, { kind: 'exports' });
    expect(await w.publish([], { globals: true, names: [name] })).toMatchObject({ status: 'rejected', error: expect.stringContaining(`${name} (de) uses Beta, which was removed in English.`) });
  });
});

it.each(['an editor', 'a translator'])('row 6: a kept block stays as it is out, not as it was at the removal (%s)', async (who) => {
  const w = await start({
    140: { en: `enS\n${plain('Info', 'enLine')}`, de: `deS\n${plain('Info', 'deOld')}` },
    142: { en: 'enM', de: 'deM\nimport Info from 140' },
  });
  w.save(140, { en: 'enS2' });
  await w.done([140]);
  w.save(140, { de: `deS2\n${plain('Info', 'deNew')}` });
  if (who === 'an editor') await w.done([140]);
  else await w.translate([140], 'de');
  expect(w.page(142, 'de')).toBe('deM deNew');
  w.save(140, { de: 'deS3' });
  if (who === 'an editor') await w.done([140]);
  else await w.translate([140], 'de');
  expect(w.page(142, 'de')).toBe('deM deNew');
});

it.each(['an editor', 'a translator'])('row 4: the German of a shared text stays while a published German text uses it (%s)', async (who) => {
  const w = await start({ 143: { en: 'enM', de: 'deM #Beta' } }, { Beta: { en: 'enBeta', de: 'deBeta' } });
  // Saved without it, so the save of the removal passes, but not published.
  w.save(143, { de: 'deM2' });
  w.drop('Beta', 'de');
  const said = who === 'an editor'
    ? JSON.stringify(await w.publish([], beta))
    : await w.translate([], 'de', { shared: true }).then(() => 'published', (error: Error) => error.message);
  expect(said).toContain('Tooltip T143 still uses Beta in de.');
  expect(w.page(143, 'de')).toBe('deBeta deM');
  if (who === 'an editor') {
    await w.done([143], beta);
    expect(w.page(143, 'de')).toBe('deM2');
  }
});

describe('another shared text with the name of a removed one', () => {
  const uses = { Beta: ' #Beta', Barrier: '\nimport Barrier from global', Note: ' <title see [Note] />' };
  const kinds = ['Beta', 'Barrier', 'Note'] as const;
  type Kind = (typeof kinds)[number];
  const other = 'g_fixture9000';
  const alone = { globals: true, names: [other] };
  const message = (reader: string, name: string) =>
    `${reader} (de) still uses ${name}, which was removed in English. Choose a different name, or publish that translation without it.`;
  /** English of `name` is removed. Wall has the same kind, and German of 143 can keep the removed text. */
  const removed = async (name: Kind, german: string, wall = true) => {
    const w = await start({ 143: { en: 'enM', de: german } }, { [name]: { en: 'enOld', de: 'deOld' } }, { note: name === 'Note' });
    if (wall) {
      w.fresh(name, other, { en: 'enWall', de: 'deWall' }, 'Wall');
      await w.done([], alone);
    }
    w.text(name, null);
    await w.done([], { globals: true, names: [name] });
    w.pass(day);
    return w;
  };

  it.each(kinds)('a renamed one is refused while a published text keeps the removed one (%s)', async (name) => {
    const w = await removed(name, `deM${uses[name]}`);
    w.rename(other, name);
    await w.refused(name === 'Barrier' ? message('Tooltip T143', name) : `already uses or declares ${name}. Choose a different name.`, [], alone);
    expect(w.page(143, 'de')).toBe('deM deOld');
    expect(kept(w, name)).toEqual(['de']);
    w.save(143, { de: 'deM2' });
    await w.done([143]);
    await w.done([], alone);
    expect(w.page(143, 'de')).toBe('deM2');
  });
  it('a renamed export can go out with the last text that kept the removed one', async () => {
    const w = await removed('Barrier', `deM${uses.Barrier}`);
    w.rename(other, 'Barrier');
    w.save(143, { de: 'deM2' });
    await w.done([143], alone);
    expect(w.page(143, 'de')).toBe('deM2');
    expect(w.kept()).toEqual({});
  });
  it('but not when that text still uses it', async () => {
    const w = await removed('Barrier', `deM${uses.Barrier}`);
    w.rename(other, 'Barrier');
    w.save(143, { de: `deM2${uses.Barrier}` });
    const { globalRefusals } = await w.publish([143], alone);
    expect(globalRefusals).toEqual([{ id: other, error: message('Tooltip T143', 'Barrier') }]);
    expect(w.page(143, 'de')).toBe('deM2 deOld');
    expect(kept(w, 'Barrier')).toEqual(['de']);
  });
  it('a renamed export can go out with a text that used it under its old name', async () => {
    const w = await removed('Barrier', `deM${uses.Barrier}`);
    w.save(144, { en: 'enR', de: 'deR\nimport Wall from global' });
    await w.done([144]);
    w.rename(other, 'Barrier');
    w.save(143, { de: 'deM2' });
    w.save(144, { de: `deR2${uses.Barrier}` });
    // Review offers this name only after 143 is out, so there is no "Next" to compare.
    expect(await w.publish([143, 144], alone)).toMatchObject({ status: 'done' });
    expect(w.page(143, 'de')).toBe('deM2');
    expect(w.page(144, 'de')).toBe('deR2 deWall');
  });
  it.each(kinds)('a renamed one can go out when nobody keeps the removed one (%s)', async (name) => {
    const w = await removed(name, 'deM');
    w.rename(other, name);
    await w.done([], alone);
    expect(w.page(143, 'de')).toBe('deM');
    expect(w.kept()).toEqual({});
  });
  it.each((['Beta', 'Barrier'] as const).flatMap((name) => ['a shared text', 'a block'].flatMap((by) => [false, true].map((same) => [name, by, same] as const))))(
    'a renamed one is refused when only a kept text uses the removed one (%s, %s, removed in the same publish: %s)',
    async (name, by, same) => {
      const block = by === 'a block';
      const w = await start(
        { 140: { en: `enS\n${line('Info', 'enInfo')}`, de: `deS\n${line('Info', `deInfo${block ? uses[name] : ''}`)}` } },
        { [name]: { en: 'enOld', de: 'deOld' } },
      );
      const via = 'g_fixture8000';
      w.fresh(name, other, { en: 'enWall', de: 'deWall' }, 'Wall');
      w.fresh('Barrier', via, { en: 'enVia', de: `deVia${block ? '' : uses[name]}` }, 'Via');
      w.save(143, { en: 'enM', de: `deM\nimport ${block ? 'Info from 140' : 'Via from global'}` });
      await w.done([143], { globals: true, names: [other, via] });
      const page = w.page(143, 'de');
      expect(page).toContain('deOld');
      const drop = () => {
        w.save(140, { en: 'enS2' });
        w.save(140, { de: 'deS2' });
        w.text(via, null);
      };
      if (!same) drop();
      w.text(name, null);
      await w.done(same ? [] : [140], { globals: true, names: same ? [name] : [name, via] });
      w.pass(day);
      if (same) drop();
      w.rename(other, name);
      const { status, error, globalRefusals } = await w.publish(same ? [140] : [], { globals: true, names: same ? [other, via] : [other] });
      const reader = block ? 'Tooltip T140' : 'Via';
      if (!same) expect(error).toContain(message(reader, name));
      else {
        expect(status).toBe('done');
        // Before the removal, the older check of a variable sees the published text itself.
        expect(globalRefusals).toEqual([{ id: other, error: expect.stringMatching(/Choose a different name/) }]);
        if (name === 'Barrier') expect(globalRefusals![0]!.error).toBe(message(reader, name));
      }
      expect(w.page(143, 'de')).toBe(page);
      expect(kept(w, name)).toEqual(['de']);
    },
  );
  it('a renamed export can go out with the removal of the last text that uses it, when nobody reads that one', async () => {
    const via = 'g_fixture8000';
    const w = await start({}, { Barrier: { en: 'enOld', de: 'deOld' } });
    w.fresh('Barrier', other, { en: 'enWall', de: 'deWall' }, 'Wall');
    w.fresh('Barrier', via, { en: 'enVia', de: `deVia${uses.Barrier}` }, 'Via');
    await w.done([], { globals: true, names: [other, via] });
    w.text('Barrier', null);
    await w.done([], barrier);
    expect(w.kept()).toEqual({ Barrier: 'de' });
    w.text(via, null);
    w.rename(other, 'Barrier');
    await w.done([], { globals: true, names: [other, via] });
    expect(w.kept()).toEqual({ Via: '' });
  });
  it.each(kinds.flatMap((name) => ([['de', 'deM deNew'], ['only English', 'enM']] as const).map(([lang, page]) => [name, lang, page] as const)))(
    'a new one ends the removed one, and every page follows it (%s, %s)',
    async (name, lang, page) => {
      const w = await removed(name, `deM${uses[name]}`, false);
      w.fresh(name, other, { en: 'enNew', ...(lang === 'de' && { de: 'deNew' }) });
      await w.done([], alone);
      expect(w.page(143, 'de')).toBe(page);
      expect(w.kept()).toEqual({});
    },
  );
});
