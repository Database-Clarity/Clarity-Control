// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  exportLegacy,
  numberSlots,
  parseMarkup,
  type Lang,
  type MarkupLine,
  type MarkupSpan,
  type Tooltip,
} from '@clarity/core';
import { buildLegacy, type LegacyInput } from '@clarity/export';
import { importGlobals, previewNumberGlobals } from '../../services/tooltipImports';
import { type EditorData, useDataStore } from '../../stores/data';
import { diagnosticGlobals } from '../editor/diagnosticWorker';
import { diffGlobals } from '../history/DiffView';
import { ReadingTooltip } from './ReadingTooltip';
import { MarkupSnippet, TooltipPreview } from './TooltipPreview';

const at = '2026-12-01T00:00:00.000Z';
const cell = (text: string) => ({ text, updatedAt: at, updatedBy: 'editor' });
const tooltip = (hash: number, en: string, lang: Lang, text: string, source = at): Tooltip => ({
  hash,
  associated: [],
  text: { en: cell(en), [lang]: { ...cell(text), sourceUpdatedAt: source } },
});
const library = (lang: Lang): Tooltip[] => [
  tooltip(1, '', lang, ''),
  tooltip(2, 'var Share = 3.5 seconds', lang, 'var Share = 3.5 Einheiten'),
  tooltip(3, 'title Tip (\nTip 0.25\n)', lang, 'title Tip (\nHinweis 0.25 und ${0.5*3}\n)'),
];
const dataOf = (tooltips: Tooltip[]) =>
  ({
    items: {},
    aliases: {},
    categories: [],
    bundle: { tooltips: Object.fromEntries(tooltips.map((entry) => [entry.hash, entry])) },
  }) as unknown as EditorData;

/** Every text a render or a published description holds, titles and tables included, in order. */
function texts(value: unknown): string {
  if (Array.isArray(value)) return value.map(texts).join('');
  if (typeof value !== 'object' || value === null) return '';
  const part = value as Partial<
    MarkupLine & MarkupSpan & { rowContent: unknown; cellContent: unknown }
  >;
  return [
    part.text ?? '',
    part.link ?? '',
    part.title,
    part.linesContent,
    part.table,
    part.rowContent,
    part.cellContent,
  ]
    .map((entry) => (typeof entry === 'string' ? entry : texts(entry)))
    .join('');
}

function published(tooltips: Tooltip[], lang: Lang) {
  const facts = Object.fromEntries(
    tooltips.map(({ hash }) => [hash, { name: 'Test', type: 'Weapon Perk' }]),
  );
  const input = JSON.parse(
    JSON.stringify({ perks: exportLegacy(tooltips, Date.parse(at), facts) }),
  ) as LegacyInput;
  const file = JSON.parse(new TextDecoder().decode(buildLegacy(input, 'clarity')));
  return texts(file[100].descriptions[lang]);
}
function preview(tooltips: Tooltip[], lang: Lang) {
  const open = tooltips.at(-1)!;
  const globals = previewNumberGlobals(open, lang, importGlobals(dataOf(tooltips), {}, lang));
  return texts(parseMarkup(open.text[lang]!.text, globals).lines);
}

const english =
  'Damage 4.5% for 1,234.5 of ${1.5*3} seconds, 6|9|12 and 1.5|2.5|3.5 stacks.\nLonger 0.125.';
const german = english.replace('Damage', 'Schaden').replace('Longer', 'Länger');
function tokenized(text: string) {
  for (const [index, slot] of [...numberSlots(text).entries()].reverse())
    text = `${text.slice(0, slot.from)}#{=${index + 1}}${text.slice(slot.to)}`;
  return text;
}
const cases: [name: string, text: string][] = [
  ['no token', german],
  ['tokens', tokenized(german)],
  ['a token beside typed numbers', 'Schaden #{=1} und 7.25.'],
  ['a maths block', 'Schaden ${4.5+#d}.\nvar d = 1.25'],
  ['stacked values', 'Stapel 6|9|12 und 0.5|0.75|1.'],
  ['a shared text', 'Hält #Share und <title Mehr 1.5 [Tip] />.'],
  [
    'a link, a name, and a table',
    '<link Seite 1.5 [https://a.example/1.5] />\nvar v2 = 2.5\n#v2\n< table wide >\n|2 4.5 |b-2 1.5\n<$>',
  ],
];

describe('the preview writes the numbers of the published file', () => {
  for (const lang of ['de', 'ja'] as const)
    it.each(cases)(`${lang}: %s`, (_name, text) => {
      const tooltips = [...library(lang), tooltip(100, english, lang, text)];
      const shown = preview(tooltips, lang);
      expect(shown).toBe(published(tooltips, lang));
      expect(shown).toMatch(/\d/);
      expect(shown).not.toContain('#{=');
      if (lang === 'de')
        expect(shown.replaceAll('https://a.example/1.5', '')).not.toMatch(/\d\.\d/);
      else expect(shown).not.toMatch(/\d,\d(?!\d\d)/);
    });

  it('keeps English numbers in English, and in a translation published as its English', () => {
    const source = [...library('de'), tooltip(100, english, 'de', german)];
    expect(preview(source, 'en')).toBe(published(source, 'en'));
    expect(preview(source, 'en')).toContain('4.5% for 1,234.5 of 4.5 seconds');
    const old = '2026-01-01T00:00:00.000Z';
    for (const text of [german, tokenized(german)]) {
      const stale = [...library('de'), tooltip(100, english, 'de', text, old)];
      expect(published(stale, 'de')).toContain('Damage 4.5% for 1,234.5');
      expect(preview(stale, 'de')).toContain('4.5% for 1,234.5');
    }
  });
});

describe('other places that show a translation', () => {
  const original = useDataStore.getState();
  let host: HTMLElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    host = document.createElement('div');
    root = createRoot(host);
    useDataStore.setState({
      data: dataOf([...library('de'), tooltip(100, 'Damage 9.5.', 'de', 'Schaden #{=1} und 4.5.')]),
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    useDataStore.setState(original, true);
  });
  const shown = async (element: ReactElement) => {
    await act(async () => root.render(element));
    return host.textContent!;
  };

  it('formats reading text and comparisons in their language, and English in neither', async () => {
    expect(await shown(<ReadingTooltip text="Wert 4.5." lang="de" />)).toContain('Wert 4,5.');
    expect(await shown(<ReadingTooltip text="Value 4.5." />)).toContain('Value 4.5.');
    const { data } = useDataStore.getState();
    // Comparisons render from this snapshot; English and German must not share one.
    const diff = (lang: Lang) =>
      texts(parseMarkup('4.5', diagnosticGlobals('4.5', diffGlobals(data, {}, lang, 100))).lines);
    expect(diff('de')).toBe('4,5');
    expect(diff('en')).toBe('4.5');
  });

  it('keeps English numbers in a shared text shown in English beside a translation', async () => {
    const globals = { variables: '', titles: '', lang: 'de' as const };
    expect(await shown(<MarkupSnippet text="4.5" lang="en" globals={globals} />)).toBe('4.5');
    expect(await shown(<MarkupSnippet text="4.5" lang="de" globals={globals} />)).toBe('4,5');
  });

  it('gives an associated tooltip its own numbers', async () => {
    const open: Tooltip = {
      ...tooltip(200, 'Damage 1.5.', 'de', 'Schaden #{=1}.'),
      associated: [{ hash: 100, kind: 'related' }],
    };
    const data = dataOf([...Object.values(useDataStore.getState().data!.bundle.tooltips), open]);
    useDataStore.setState({ data });
    const globals = previewNumberGlobals(open, 'de', importGlobals(data, {}, 'de'));
    await shown(
      <MemoryRouter>
        <TooltipPreview
          text="Schaden #{=1}."
          lang="de"
          name="Open"
          globals={globals}
          tooltipHash={200}
        />
      </MemoryRouter>,
    );
    expect(host.textContent).toContain('Schaden 1,5.');
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click(),
    );
    expect(host.textContent).toContain('Schaden 9,5 und 4,5.');
  });
});
