import { describe, expect, it } from 'vitest';
import { newLineUses, type RemovedLine } from '../src/index.js';

const at = '2026-11-01T00:00:00.000Z';
const shared = (kind: 'exports' | 'variables' | 'titles', name: string): RemovedLine => ({
  kind,
  id: `g_${kind}_${name.replace(/ /g, '')}`,
  name,
  removedAt: at,
  kept: {},
});
const exported: RemovedLine = { kind: 'tooltip', hash: 200, name: 'Big Info', removedAt: at, kept: {} };
const lines = [
  ...Array.from({ length: 500 }, (_, index) => shared('variables', `Other${index}`)),
  shared('titles', 'Dragon Form'),
  shared('exports', 'Dragon Line'),
  shared('variables', 'Gone'),
  exported,
];
const uses = (after: string, before = '', hash = 123) =>
  newLineUses(
    { hash, before: { de: { text: before } }, after: { de: { text: after } } },
    lines,
    (value) => (value === 789 ? 200 : value),
  ).map(({ line }) => line.name);

describe('new uses of removed lines', () => {
  it.each([
    ['#{Gone} und #Gone', ['Gone']],
    ['import Dragon Line from global', ['Dragon Line']],
    ['<title Siehe [Dragon Form] />', ['Dragon Form']],
    ['import Big Info from 789\r\nText', ['Big Info']],
    ['import Big Info from 200\n#Gone <title Siehe [Dragon Form] />', ['Dragon Form', 'Gone', 'Big Info']],
    // The name is only a word of the text, or of another name.
    ['Gone, Dragon Form, #{Goner}', []],
    ['var Gone = 5\n#{Gone}', []],
    // A name put together from parts.
    ['var part = Dragon\n<title Siehe [#{part} Form] />', ['Dragon Form']],
    ['var part = gon\n<title Siehe [Dra#{part} Form] />', ['Dragon Form']],
    ['var part = gon\n<title Siehe > hier [Dra#{part} Form] />', ['Dragon Form']],
    ['var part = gon\n<title Siehe /*\n*/[Dra#{part} Form] />', ['Dragon Form']],
    ['var tag = title\nvar part = gon\n<#{tag} Siehe [Dra#{part} Form] />', ['Dragon Form']],
    ['var part = [Dra\n<title Siehe #{part}gon Form] />', ['Dragon Form']],
    ['<title Siehe [Dra[gon Form] />', ['Dragon Form']],
    ['<title Siehe [Dra]gon Form] />', ['Dragon Form']],
    ['<title Siehe [Dra][gon Form] />', ['Dragon Form']],
    ['var Other1 = #Go\n#{Other1}ne', ['Gone']],
    ['var Other1 = import B\n#{Other1}ig Info from 200', ['Big Info']],
    ['#Gone_', ['Gone']],
  ])('%s', (text, names) => {
    expect(uses(text)).toEqual(names);
    expect(uses(`${text}\nMehr`, text)).toEqual([]);
  });

  it('are found in time that grows only with the length of the text', () => {
    const started = performance.now();
    for (const part of ['<title [', '#{a', 'import a', '/*', 'var a = '])
      expect(uses(part.repeat(20_000))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('are none for the own lines of a tooltip', () => {
    expect(uses('import Big Info from 200', '', 200)).toEqual([]);
  });
});
