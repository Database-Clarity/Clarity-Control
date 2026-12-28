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
  ])('%s', (text, names) => {
    expect(uses(text)).toEqual(names);
    expect(uses(`${text}\nMehr`, text)).toEqual([]);
  });

  it('are none for the own lines of a tooltip', () => {
    expect(uses('import Big Info from 200', '', 200)).toEqual([]);
  });
});
