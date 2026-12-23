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
