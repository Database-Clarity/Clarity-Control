// @vitest-environment jsdom
import { beforeAll, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement, type ComponentType } from 'react';
import { elementTagNames, parseMarkup, type MarkupLine } from '@clarity/core';
import { showcaseGlobals, showcaseText } from '@clarity/core/markup/showcase';
import { compile, exportLanguages, symbolIds } from '../../src/index.js';
import { configSchema } from '../../src/config.js';
import { referenceProject } from '../../src/site/reference/project.js';
import { rendererSource } from '../../src/site/reference/renderer.js';
import { features, featureTable } from '../../src/site/reference/features.js';
import { referenceSite } from '../../src/site/reference/site.js';
import { safeSitePath } from '../../src/site/build-site.js';
import { behaviorSource } from '../../src/site/reference/behaviors.js';
import { readReferenceInventory } from '../../src/site/reference/manifest.js';
import { themeTokens } from '../../src/site/reference/styles.js';

// Import the exact downloadable ES module, including its unchanged exports.
const renderer = await import(
  `data:text/javascript;base64,${Buffer.from(rendererSource).toString('base64')}`
);
const input = JSON.parse(readFileSync('packages/export/test/fixtures/legacy-input.json', 'utf8'));
const file = referenceProject.files[0];
const plan = compile(input, file, { catalog: { items: {}, categories: [] } });
const lines = plan.expanded!['-1'].descriptions.en!;

test('reference is reserved for partners; the fixed project compiles both shapes and every language', () => {
  expect(configSchema.safeParse(referenceProject).success).toBe(false);
  for (const file of referenceProject.files) {
    const result = compile(input, file, { catalog: { items: {}, categories: [] } });
    expect(result.outputs).toHaveLength(exportLanguages.length);
    expect(result.outputs!.every((output) => '-1' in output.file.perks)).toBe(true);
    expect(result.outputs![0].file.shape).toBe(file.id);
  }
});

test('the generated feature table covers vocabulary and rejects a new undocumented symbol', () => {
  expect(featureTable().symbols.map((symbol) => symbol.id)).toEqual([...symbolIds]);
  expect(() => featureTable([...symbolIds, 'undocumented'])).toThrow('Undocumented symbol');
});

test.each(['dark', 'light'] as const)(
  'matches element tag and bundled icon fills in %s',
  (theme) => {
    const artifacts = referenceSite(() => undefined);
    const css = Buffer.from(artifacts.get('reference/clarity-tooltip.css')!).toString();
    for (const element of elementTagNames) {
      const color = themeTokens[theme][`el-${element}`];
      const output: HTMLElement = renderer.renderDom([
        { parts: [{ symbol: element }, { text: element, element }] },
      ]);
      const image = output.querySelector<HTMLImageElement>(`.clarity-art-${theme}`)!;
      const svg = decodeURIComponent(image.src.slice(image.src.indexOf(',') + 1));
      const kitIcon = artifacts.get(`reference/kit/symbols/${theme}/${element}.svg`)!;
      expect(svg).toBe(Buffer.from(kitIcon).toString());
      expect(
        new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement.getAttribute('fill'),
      ).toBe(color);
      const tags = output.querySelectorAll(`.clarity-element-${element}`);
      expect(Array.from(tags, (tag) => tag.textContent).join('')).toBe(element);
      expect(css).toContain(`.clarity-element-${element}{color:var(--el-${element})}`);
    }
  },
);

test.each(['constructor', 'toString', '__proto__'])(
  'inherited name %s is not a documented symbol or a bundled icon',
  (name) => {
    expect(() => featureTable([name])).toThrow('Undocumented symbol');
    const lines = [{ parts: [{ symbol: name, text: 'FALLBACK' }, { text: ' next word' }] }];
    const content = renderer.renderDom(lines);
    expect(content.textContent).toBe('FALLBACK next word');
    expect(content.querySelector('img,[role="img"]')).toBeNull();
    expect(renderer.renderText(lines)).toBe('FALLBACK next word');
  },
);

test('details reuse a reading-order number for repeated note bodies and link addresses', () => {
  const note = [{ parts: [{ text: 'From reserves.' }] }];
  const input = [
    {
      parts: [
        { text: 'refills', note },
        { text: 'Wiki', link: 'https://example.com' },
        { text: 'refills again', note },
        { text: 'Same page', link: 'https://example.com' },
      ],
    },
  ];
  expect(renderer.details(input).map((d: { n: number; kind: string }) => [d.n, d.kind])).toEqual([
    [1, 'note'],
    [2, 'link'],
  ]);
  const output = renderer.renderDom(input, { notes: 'numbered', interactive: false });
  expect(
    [...output.querySelectorAll('sup')].map((element) => (element as Element).textContent),
  ).toEqual(['[1]', '[2]', '[1]', '[2]']);
  expect(output.querySelector('a,button,[tabindex]')).toBeNull();
  expect(
    renderer.renderDetails(input, { interactive: false }).querySelector('a,button,[tabindex]'),
  ).toBeNull();
});

test('untrusted data stays text, unsafe links never navigate, and unknown values retain fallback text', () => {
  const content = [
    {
      parts: [
        { text: '<img src=x onerror=alert(1)>', style: ['unknown'], element: 'unknown' },
        { text: 'fallback', symbol: 'unknown' },
        { text: 'bad', link: 'javascript:alert(1)' },
      ],
    },
  ];
  const output = renderer.renderDom(content);
  expect(output.querySelector('img,a,script')).toBeNull();
  expect(output.textContent).toBe('<img src=x onerror=alert(1)>fallbackbad');
  expect(renderer.renderText(content)).toContain('Unsafe link omitted');
});

test('DOM symbol runs keep their touching words and leave spaced words outside', () => {
  const content = [
    {
      parts: [
        { text: 'Value 50%' },
        { symbol: 'arrow' },
        { text: '40% and ' },
        { symbol: 'arc' },
        { text: 'Ionic', style: ['bold'] },
        { text: 'Traces ' },
        { symbol: 'enhancedArrow' },
        { text: '10%' },
        { symbol: 'solar' },
        { text: ' Scorch' },
      ],
    },
  ];
  const output = renderer.renderDom(content);
  expect([...output.querySelectorAll('.clarity-glue')].map((run) => run.textContent)).toEqual([
    '50%40%',
    'IonicTraces',
    '10%',
  ]);
  expect(output.textContent).toBe('Value 50%40% and IonicTraces 10% Scorch');
});

test('spaced value arrows keep their adjacent words and punctuation', () => {
  const output: HTMLElement = renderer.renderDom([
    {
      parts: [
        { text: 'Small Shards: 10%' },
        { text: ' ', style: ['bold'] },
        { symbol: 'arrow' },
        { text: ' 17.5%.' },
      ],
    },
  ]);
  expect(output.querySelector('.clarity-glue')?.textContent).toBe('10%  17.5%.');
  expect(output.querySelector('.clarity-join')?.textContent).toBe('%  1');
  expect(output.textContent).toBe('Small Shards: 10%  17.5%.');
});

test('right words only stay in regular arrow groups within the wrap limit', () => {
  const output: HTMLElement = renderer.renderDom([
    {
      parts: [
        { text: '12345' },
        { symbol: 'arrow' },
        { text: '123', style: ['bold'] },
        { text: '456 and 12345' },
        { symbol: 'arrow' },
        { text: '123', style: ['bold'] },
        { text: '4567 then 25%' },
        { symbol: 'arrow' },
        { symbol: 'solar' },
        { text: 'Healing or 25%' },
        { symbol: 'arrow' },
        { symbol: 'solar' },
        { text: 'Restoration or x5' },
        { symbol: 'arrow' },
        { text: 'One for All', link: 'https://example.com/' },
      ],
    },
  ]);
  expect(Array.from(output.querySelectorAll('.clarity-glue'), (run) => run.textContent)).toEqual([
    '12345123456',
    '12345',
    '25%Healing',
    '25%',
    'Restoration',
    'x5',
  ]);
  expect(output.querySelectorAll('a[href="https://example.com/"]')).toHaveLength(1);
  expect(output.textContent).toBe(
    '12345123456 and 123451234567 then 25%Healing or 25%Restoration or x5One for All',
  );
});

test('short value chains expose fallback breaks between arrows', () => {
  const parts = [
    { text: '0' },
    ...Array.from({ length: 9 }, (_, i) => [
      { text: ' ' },
      { symbol: 'arrow' },
      { text: ` ${i + 1}` },
    ]).flat(),
  ];
  const output: HTMLElement = renderer.renderDom([{ parts }]);
  const run = output.querySelector('.clarity-glue')!;
  const joins = Array.from(run.querySelectorAll('.clarity-join'));
  expect(joins).toHaveLength(9);
  for (const [i, join] of joins.entries()) {
    expect(join.querySelectorAll('.clarity-icon-arrow')).toHaveLength(1);
    expect(join.textContent?.trim()).toMatch(new RegExp(`^${i}(?:\\s|$)`));
  }
  expect(joins.at(-1)?.textContent?.trimEnd()).toMatch(/ 9$/);
  expect(output.textContent).toBe(parts.map(({ text }) => text ?? '').join(''));

  const pair: HTMLElement = renderer.renderDom([
    {
      parts: [
        { text: '0 ' },
        { symbol: 'arrow' },
        { text: ' 11 ' },
        { symbol: 'arrow' },
        { text: ' 2' },
      ],
    },
  ]);
  expect(Array.from(pair.querySelectorAll('.clarity-join'), (join) => join.textContent)).toEqual([
    '0  1',
    '1  2',
  ]);
});

test('protects the styled value edges across standalone word joiners', () => {
  const output: HTMLElement = renderer.renderDom([
    {
      parts: [
        { text: '25%', style: ['pve'] },
        { text: '\u2060' },
        { symbol: 'arrow' },
        { text: '\u2060' },
        { text: '16.75%', style: ['pvp'] },
      ],
    },
  ]);
  const join = output.querySelector('.clarity-join')!;
  expect(join.textContent).toBe('%\u2060\u20601');
  expect(join.querySelector('.clarity-pve')?.textContent).toBe('%');
  expect(join.querySelector('.clarity-pvp')?.textContent).toBe('1');
  expect(output.textContent).toBe('25%\u2060\u206016.75%');

  const spaced = renderer.renderDom([
    {
      parts: [
        { text: '25% ', style: ['pve'] },
        { text: '\u2060' },
        { symbol: 'arrow' },
        { text: '\u2060' },
        { text: ' 16.75%', style: ['pvp'] },
      ],
    },
  ]);
  expect(spaced.querySelector('.clarity-join')?.textContent).toBe('% \u2060\u2060 1');
});

test('line-wrap docs render the published showcase line in the narrow example', () => {
  const path = 'reference/v2/lines/en.json';
  const output = plan.outputs!.find(({ languages }) => languages.includes('en'))!;
  const artifacts = referenceSite((name) => (name === path ? output.bytes : undefined));
  const page = new DOMParser().parseFromString(
    Buffer.from(artifacts.get('reference/index.html')!).toString(),
    'text/html',
  );
  const narrow = page.querySelector('#parts .wrap-example');
  expect(narrow?.getAttribute('data-feature')).toBe('part-symbol-arrow');
  expect(narrow?.nextElementSibling?.textContent).toContain('Feature showcase');
  const sample = JSON.parse(page.querySelector('[data-example="part-symbol-arrow"]')!.textContent!);
  expect(sample).toEqual([lines[5]]);
  const markdown = Buffer.from(artifacts.get('reference/reference.md')!).toString();
  expect(markdown).toContain('[See the narrow example](./#line-wrap)');
  const arrowHeading = page.querySelector('#parts #arrow-alignment');
  expect(arrowHeading?.nextElementSibling?.textContent).toContain('plain →');
  expect(arrowHeading?.nextElementSibling?.nextElementSibling?.textContent).toBe(
    'position: relative; top: -0.08em;',
  );
  expect(markdown).toContain('### Plain arrow alignment');
  expect(markdown).toContain('position: relative; top: -0.08em;');
  const llms = Buffer.from(artifacts.get('llms.txt')!).toString();
  expect(llms).toContain('plain →');
  expect(llms).toContain('position: relative; top: -0.08em;');
});

test('nested notes render inline, strings pass through, and icon overrides work', () => {
  const nested = [
    {
      parts: [
        {
          text: 'Outer',
          note: [{ parts: [{ text: 'Inner', note: [{ parts: [{ text: 'Body' }] }] }] }],
        },
      ],
    },
  ];
  const output = renderer.renderDom(nested, { notes: 'expand' });
  expect(output.querySelectorAll('button')).toHaveLength(1);
  expect(output.textContent).toBe('OuterInner (Body)');
  output.querySelector('button').click();
  expect(output.querySelector('button').getAttribute('aria-expanded')).toBe('true');
  expect(renderer.renderText('plain <text>')).toBe('plain <text>');
  expect(renderer.renderDom('plain <text>').textContent).toBe('plain <text>');
  const override = renderer.renderDom([{ parts: [{ symbol: 'solar' }] }], {
    icon: () => document.createElement('svg'),
  });
  expect(override.querySelector('svg')).not.toBeNull();
  expect(override.querySelector('img')).toBeNull();
});

test('inline notes contain no block rows, and expansion bodies follow the intact source line', () => {
  const content = [
    {
      parts: [
        { text: 'This ' },
        { text: 'refills', note: [{ parts: [{ text: 'From reserves.' }] }] },
        { text: ' the magazine.' },
      ],
    },
  ];
  const inline = renderer.renderDom(content, { notes: 'inline' });
  expect(inline.textContent).toBe('This refills (From reserves.) the magazine.');
  expect(inline.querySelector('.clarity-line .clarity-line')?.tagName).toBe('SPAN');
  const expand = renderer.renderDom(content, { notes: 'expand' });
  const button = expand.querySelector('button');
  button.click();
  expect(expand.firstElementChild.textContent).toBe('This refills the magazine.');
  expect(expand.lastElementChild.classList.contains('clarity-expansion')).toBe(true);
  expect(expand.lastElementChild.hidden).toBe(false);
});

test('references retain authored order and names and render just one level', () => {
  const targetLines = [
    {
      parts: [
        { text: 'Source', link: 'https://example.com' },
        { text: ' refills', note: [{ parts: [{ text: 'From reserves.' }] }] },
      ],
    },
  ];
  const perks = {
    1: { name: 'Parent', references: [4, 3, 9, 2, 1] },
    2: { descriptions: { en: targetLines } },
    3: { name: 'Third', descriptions: { en: targetLines } },
    4: { name: 'Fourth', descriptions: { en: targetLines }, references: [3] },
  };
  const entries = renderer.references(perks, '1', 'de', {
    nameForHash: (hash: number) => (hash === 2 ? 'Local name' : 'Other name'),
  });
  expect(entries.map((entry: { name: string }) => entry.name)).toEqual([
    'Fourth',
    'Third',
    'Local name',
  ]);
  const list = renderer.renderReferences(entries, { label: 'Verweise:' });
  expect(list.querySelector('.clarity-references-label').textContent).toBe('Verweise:');
  expect(list.querySelector('button,a')).toBeNull();
  const content = renderer.renderReference(entries[0], { interactive: false });
  expect(content.textContent).toBe('FourthSource refills (From reserves.)');
  expect(content.querySelector('button,a,.clarity-references')).toBeNull();
  expect(renderer.renderReference(entries[0]).querySelector('a')?.href).toBe(
    'https://example.com/',
  );
});

test('reference groups retain paired-list semantics and historical related entries', () => {
  const lines = [{ parts: [{ text: 'Body' }] }];
  const perks = {
    1: { references: [3, 2, 9, 1] },
    2: { name: 'Second', descriptions: { en: lines }, references: [3] },
    3: { name: 'Third', descriptions: { en: lines } },
    4: { buildsOn: [2, 9] },
    5: { references: [3, 2, 9] },
    6: { buildsOn: [3], references: [2] },
    7: {},
    8: {},
    9: { name: 'Empty', descriptions: { en: [{ spacer: true }, { parts: [{ text: ' ' }] }] } },
  };
  const groups = (hash: number) => {
    const { buildsOn, references } = renderer.referenceGroups(perks, hash, 'en');
    return [
      buildsOn.map((entry: { hash: number }) => entry.hash),
      references.map((entry: { hash: number }) => entry.hash),
    ];
  };
  expect(groups(1)).toEqual([[], [3, 2]]);
  expect(groups(4)).toEqual([[2], []]);
  expect(groups(5)).toEqual([[], [3, 2]]);
  expect(groups(6)).toEqual([[3], [2]]);
  expect(groups(7)).toEqual([[], []]);
  expect(groups(8)).toEqual([[], []]);
  expect(renderer.references(perks, 1, 'en').map((entry: { hash: number }) => entry.hash)).toEqual([
    3, 2,
  ]);
});

test('reference tags carry their hash, an optional icon, and buttons only when interactive', () => {
  const entries = [
    { hash: 10, name: 'Reconstruction', lines: [] },
    { hash: 11, name: 'Reversal of Fortune', lines: [] },
  ];
  const manifestForHash = (hash: number) =>
    hash === 10 ? { icon: '/common/destiny2_content/icons/reconstruction.png' } : undefined;
  const tags = renderer.renderReferences(entries, {
    label: 'Builds on:',
    interactive: true,
    manifestForHash,
  });
  expect(tags.querySelector('.clarity-references-label').textContent).toBe('Builds on:');
  const buttons = [...tags.querySelectorAll('button.clarity-reference-name')];
  expect(buttons.map((button) => button.getAttribute('data-reference-hash'))).toEqual(['10', '11']);
  expect(
    buttons.map((button) => button.querySelector('.clarity-reference-label').textContent),
  ).toEqual(['Reconstruction', 'Reversal of Fortune']);
  expect(buttons[0]!.querySelector('img')?.getAttribute('alt')).toBe('');
  expect(buttons[1]!.querySelector('img')).toBeNull();
  const quiet = renderer.renderReferences(entries, { label: 'References:' });
  expect(quiet.querySelector('button')).toBeNull();
  expect(quiet.querySelectorAll('.clarity-reference-name')).toHaveLength(2);
});

test('tooltip bands show same-hash manifest icon and localized type when supplied', () => {
  const control = document.createElement('button');
  const header = renderer.renderHeader('Incandescent', 'Enhanced Trait', {
    main: true,
    controls: [control],
    iconPath: '/common/destiny2_content/icons/incandescent.png',
  });
  expect(header.classList.contains('clarity-header-main')).toBe(true);
  expect(header.querySelector('strong').textContent).toBe('Incandescent');
  expect(header.querySelector('.clarity-header-type').textContent).toBe('Enhanced Trait');
  const image = header.querySelector('img');
  expect(image.getAttribute('alt')).toBe('');
  expect(image.src).toBe('https://www.bungie.net/common/destiny2_content/icons/incandescent.png');
  image.dispatchEvent(new Event('error'));
  expect(header.querySelector('img')).toBeNull();
  expect(header.querySelector('strong').textContent).toBe('Incandescent');
  expect(header.lastChild).toBe(control);
  const local = renderer.renderReference(
    { hash: 10, name: 'Ember of Char', lines: [] },
    {
      manifestForHash: (hash: number) =>
        hash === 10 ? { itemTypeDisplayName: 'Fragmento' } : undefined,
    },
  );
  expect(local.querySelector('.clarity-header-type').textContent).toBe('Fragmento');
  expect(renderer.renderHeader('Feature showcase', undefined).querySelector('span')).toBeNull();
  expect(renderer.renderPerkIcon('//example.org/perk.png')).toBeNull();
});

test('anchored details show the tapped note or an explicit link action and restore focus', async () => {
  const { anchoredDetails } = await import(
    `data:text/javascript;base64,${Buffer.from(behaviorSource).toString('base64')}`
  );
  const content = [
    {
      parts: [
        { text: 'refills', note: [{ parts: [{ text: 'From reserves.' }] }] },
        { text: 'Clarity', link: 'https://d2clarity.com' },
      ],
    },
  ];
  const host = renderer.renderDom(content, { notes: 'trigger' });
  host.id = 'touch-example';
  const panel = renderer.renderDetails(content);
  host.getBoundingClientRect = () => ({
    top: 60,
    bottom: 80,
    left: 10,
    right: 380,
    width: 370,
    height: 20,
  });
  document.body.append(host);
  const viewport = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(390);
  const cleanup = anchoredDetails(host, panel, { touchDemo: true });
  const note = host.querySelector('.clarity-note');
  note.getBoundingClientRect = host.getBoundingClientRect;
  note.getClientRects = () => [note.getBoundingClientRect()];
  note.click();
  expect(host.querySelector('.reference-overlay-content')!.textContent).toBe('From reserves.');
  expect(host.querySelector('.reference-overlay-header strong')!.textContent).toBe('refills');
  const link = host.querySelector('a');
  link.getBoundingClientRect = host.getBoundingClientRect;
  link.getClientRects = () => [link.getBoundingClientRect()];
  link.click();
  expect(host.querySelector('.reference-overlay-content')!.textContent).not.toContain(
    'From reserves.',
  );
  expect(host.querySelector('.reference-overlay-content a')?.textContent).toMatch(/^Open link/);
  host.querySelector('[aria-label="Close details"]').click();
  expect(document.activeElement).toBe(link);
  expect(host.querySelector('.reference-overlay').hidden).toBe(true);
  // A reference panel opening in the same tooltip closes the note.
  note.click();
  expect(host.querySelector('.reference-overlay').hidden).toBe(false);
  host.dispatchEvent(new Event('reference-overlay-open'));
  expect(host.querySelector('.reference-overlay').hidden).toBe(true);
  viewport.mockRestore();
  cleanup();
  host.remove();
});

const behaviors = async () =>
  import(`data:text/javascript;base64,${Buffer.from(behaviorSource).toString('base64')}`);

test('a touch hold never shows the menu on a perk, and each input keeps its own rules', async () => {
  const { perkTooltip } = await behaviors();
  const area = document.createElement('div');
  const trigger = document.createElement('button');
  const tip = document.createElement('div');
  tip.id = 'hold-tip';
  tip.append(
    Object.assign(document.createElement('div'), { className: 'clarity-header' }),
    Object.assign(document.createElement('div'), { className: 'tip-content' }),
  );
  area.append(trigger, tip);
  document.body.append(area);
  trigger.getBoundingClientRect = () =>
    ({ top: 100, bottom: 140, left: 20, right: 60, width: 40, height: 40 }) as DOMRect;
  const pointer = (type: string, pointerType: string, target: EventTarget = trigger) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    target.dispatchEvent(event);
    return event;
  };
  const cleanup = perkTooltip(trigger, tip);
  pointer('pointerdown', 'touch');
  expect(pointer('contextmenu', 'touch').defaultPrevented).toBe(true);
  pointer('pointerdown', 'pen');
  expect(pointer('contextmenu', '').defaultPrevented).toBe(true);
  pointer('pointerdown', 'mouse');
  expect(pointer('contextmenu', 'mouse').defaultPrevented).toBe(false);
  const press = (pointerType: string) => {
    pointer('pointerdown', pointerType);
    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  };
  // Opened by a tap; focus returning to the perk (as after the full readout) keeps the outside tap.
  press('touch');
  expect(tip.hidden).toBe(false);
  trigger.focus();
  pointer('pointerdown', 'touch', document.body);
  expect(tip.hidden).toBe(true);
  // A tap on the open perk closes it.
  press('touch');
  press('touch');
  expect(tip.hidden).toBe(true);
  // A click opens at once, a click on the open perk never closes it, and a click outside does.
  press('mouse');
  expect(tip.hidden).toBe(false);
  press('mouse');
  expect(tip.hidden).toBe(false);
  pointer('pointerdown', 'mouse', document.body);
  expect(tip.hidden).toBe(true);
  const readout = document.createElement('dialog');
  readout.className = 'reference-full';
  readout.dataset.perkReadout = tip.id;
  document.body.append(readout);
  vi.useFakeTimers();
  try {
    press('mouse');
    area.dispatchEvent(new Event('pointerleave'));
    readout.open = true;
    vi.advanceTimersByTime(400);
    expect(tip.hidden).toBe(false);
    area.dispatchEvent(new Event('pointerleave'));
    readout.open = false;
    vi.advanceTimersByTime(400);
    expect(tip.hidden).toBe(false);
    area.dispatchEvent(new Event('pointerleave'));
    vi.advanceTimersByTime(400);
    expect(tip.hidden).toBe(true);
  } finally {
    readout.remove();
    vi.useRealTimers();
  }
  // A tap inside a mouse-opened tooltip puts it under touch rules: leaving no longer closes it.
  vi.useFakeTimers();
  try {
    press('mouse');
    pointer('pointerdown', 'touch', tip);
    area.dispatchEvent(new Event('pointerleave'));
    vi.advanceTimersByTime(400);
    expect(tip.hidden).toBe(false);
  } finally {
    vi.useRealTimers();
  }
  // Enter opens it from the keyboard.
  pointer('pointerdown', 'touch', document.body);
  trigger.click();
  expect(tip.hidden).toBe(false);
  cleanup();
  area.remove();
});

test('closing a full readout keeps its perk open until the mouse moves', async () => {
  const { perkTooltip, touchReadout } = await behaviors();
  const fixture = (id: string) => {
    const area = document.createElement('div');
    area.innerHTML = `<button>Perk</button><div id="${id}"><div class="clarity-header">
      <strong>Perk</strong></div><div class="tip-content"><div id="${id}-details"></div></div></div>`;
    document.body.append(area);
    const trigger = area.querySelector('button')!;
    const tip = area.querySelector<HTMLElement>('#' + id)!;
    trigger.getBoundingClientRect = () =>
      ({ top: 100, bottom: 140, left: 20, right: 60, width: 40, height: 40 }) as DOMRect;
    return { area, trigger, tip, cleanup: perkTooltip(trigger, tip) };
  };
  const first = fixture('readout-tip');
  const other = fixture('underlying-tip');
  const cleanup = touchReadout(first.trigger, first.tip, first.tip.querySelector('#readout-tip-details'), {
    managed: true,
  });
  const dialog = document.querySelector<HTMLDialogElement>('.reference-full')!;
  first.trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  dialog.open = true;
  dialog.close = () => {
    dialog.open = false;
    other.trigger.dispatchEvent(new Event('pointerenter'));
  };
  try {
    dialog.querySelector('button')!.click();
    expect(dialog.open).toBe(false);
    expect(first.tip.hidden).toBe(false);
    expect(other.tip.hidden).toBe(true);
    other.trigger.dispatchEvent(new Event('pointermove', { bubbles: true }));
    expect(other.tip.hidden).toBe(false);
    expect(first.tip.hidden).toBe(true);
  } finally {
    cleanup();
    first.cleanup();
    other.cleanup();
    first.area.remove();
    other.area.remove();
  }
});

test('Hold E shows both groups once: a column with filled tags, or written inline without tags', async () => {
  const { holdReferences } = await behaviors();
  const host = document.createElement('div');
  host.innerHTML = `<button>Perk</button><div data-perk-anchored data-column="right">
    <div class="tip-content"><div id="details" hidden><ol class="clarity-details"><li>Note</li></ol>
      <div class="reference-written">
        <div class="clarity-references"><strong class="clarity-references-label">Builds on:</strong>
          <div class="clarity-reference">First</div><div class="clarity-reference">Second</div></div>
        <div class="clarity-references"><strong class="clarity-references-label">References:</strong>
          <div class="clarity-reference">Third</div></div>
      </div></div></div>
    <div class="reference-footer"><span class="clarity-reference-name">First</span>
      <span class="clarity-reference-name">Second</span><span class="clarity-reference-name">Third</span>
      <span class="reference-hint">Hold E for details</span></div>
  </div>`;
  document.body.append(host);
  const tip = host.querySelector<HTMLElement>('[data-perk-anchored]')!;
  vi.spyOn(tip, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 40, 100, 100));
  const panel = host.querySelector<HTMLElement>('#details')!;
  const written = host.querySelector<HTMLElement>('.reference-written')!;
  const footer = host.querySelector<HTMLElement>('.reference-footer')!;
  const cleanup = holdReferences(host, tip, panel, written);
  const column = tip.querySelector<HTMLElement>('.reference-static-flyout')!;
  const filled = () => tip.querySelectorAll('.reference-footer .reference-open').length;
  host.querySelector('button')!.focus();
  // D no longer holds; E does.
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
  expect(panel.hidden).toBe(true);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e' }));
  expect([panel.hidden, column.hidden, written.hidden, footer.hidden]).toEqual([
    false,
    false,
    true,
    false,
  ]);
  expect(
    Array.from(column.querySelectorAll('.reference-panel'), (node) => node.textContent),
  ).toEqual(['First', 'Second', 'Third']);
  expect(filled()).toBe(3);
  // Too tall for a column: written out inline once, and the tags step aside.
  const height = vi.spyOn(column, 'scrollHeight', 'get').mockReturnValue(innerHeight);
  tip.dispatchEvent(new Event('perk-position'));
  expect([column.hidden, written.hidden, footer.hidden, filled()]).toEqual([true, false, true, 0]);
  height.mockRestore();
  // No side room at all: inline too.
  tip.dataset.column = '';
  tip.dispatchEvent(new Event('perk-position'));
  expect([column.hidden, written.hidden, footer.hidden]).toEqual([true, false, true]);
  document.dispatchEvent(new KeyboardEvent('keyup', { key: 'e' }));
  expect([panel.hidden, column.hidden, footer.hidden, filled()]).toEqual([true, true, false, 0]);
  cleanup();
  host.remove();
});

test('summoned references: one tag opens one panel, E or Show all opens all, Esc closes panels first', async () => {
  const { interactiveReferences } = await behaviors();
  const tip = document.createElement('div');
  tip.id = 'tip';
  tip.tabIndex = -1;
  const group = renderer.renderReferences(
    [
      { hash: 1, name: 'First', lines: [] },
      { hash: 2, name: 'Second', lines: [] },
    ],
    { label: 'Builds on:', interactive: true },
  );
  tip.append(group);
  document.body.append(tip);
  vi.spyOn(tip, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 40, 300, 200));
  const bodies = ['First', 'Second'].map((name) =>
    renderer.renderReference({ hash: 0, name, lines: [{ parts: [{ text: name + ' body' }] }] }),
  );
  const cleanup = interactiveReferences(tip, group, bodies);
  const tags: HTMLButtonElement[] = Array.from(
    group.querySelectorAll('button.clarity-reference-name'),
  );
  const panels = Array.from(tip.querySelectorAll<HTMLElement>('.reference-panel'));
  const all: HTMLButtonElement = group.querySelector('.reference-all');
  const shown = () => panels.map((panel) => !panel.hidden);
  // Nothing opens by itself.
  expect(shown()).toEqual([false, false]);
  expect(all.textContent).toBe('Show allE');
  // It ends the first tag list instead of reserving a column beside every row.
  expect(group.querySelector('ul > li:last-child > .reference-all')).toBe(all);
  // Pointing at a tag marks only that tag.
  tags[1]!.dispatchEvent(new Event('pointerenter'));
  expect(tags.map((tag) => tag.classList.contains('reference-current'))).toEqual([false, true]);
  tags[1]!.dispatchEvent(new Event('pointerleave'));
  tags[1]!.click();
  expect(shown()).toEqual([false, true]);
  expect(tags.map((tag) => tag.getAttribute('aria-expanded'))).toEqual(['false', 'true']);
  // E toggles every panel while the tooltip has focus.
  tags[1]!.focus();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e' }));
  expect(shown()).toEqual([true, true]);
  expect(all.getAttribute('aria-pressed')).toBe('true');
  // A panel's close button restores focus to its tag.
  panels[0]!.querySelector<HTMLButtonElement>('button.reference-icon-button')!.click();
  expect(shown()).toEqual([false, true]);
  expect(document.activeElement).toBe(tags[0]);
  // Esc closes the panels and is consumed; the next Esc reaches the host.
  const outer = vi.fn();
  document.addEventListener('keydown', outer);
  tags[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(shown()).toEqual([false, false]);
  expect(outer).not.toHaveBeenCalled();
  tags[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(outer).toHaveBeenCalledTimes(1);
  document.removeEventListener('keydown', outer);
  all.click();
  expect(shown()).toEqual([true, true]);
  all.click();
  expect(shown()).toEqual([false, false]);
  cleanup();
  expect(tip.querySelector('.reference-panel,.reference-all')).toBeNull();
  tip.remove();
});

test('a footnote marker and its footnote mark each other, within one tooltip or reference', async () => {
  const { markFootnotes } = await behaviors();
  const content = [
    { parts: [{ text: 'refills', note: [{ parts: [{ text: 'From reserves.' }] }] }] },
  ];
  const tip = document.createElement('div');
  tip.className = 'tip';
  const body = renderer.renderDom(content, { notes: 'numbered', interactive: false });
  const footnotes = renderer.renderDetails(content, { interactive: false });
  const reference = renderer.renderReference(
    { hash: 2, name: 'Other', lines: content },
    { interactive: false },
  );
  tip.append(body, footnotes, reference);
  document.body.append(tip);
  const cleanup = markFootnotes(tip);
  const marker = body.querySelector('sup.clarity-marker')!;
  expect(marker.textContent).toBe('[1]');
  marker.dispatchEvent(new Event('pointerover', { bubbles: true }));
  const marked = () => Array.from(tip.querySelectorAll('.clarity-marked'));
  expect(marked()).toHaveLength(2);
  expect(marked().every((node) => !node.closest('.clarity-reference'))).toBe(true);
  footnotes.querySelector('li')!.dispatchEvent(new Event('pointerover', { bubbles: true }));
  expect(marked()).toHaveLength(2);
  marker.dispatchEvent(new Event('pointerout', { bubbles: true }));
  // Keyboard: the marked term and its footnote both take focus, and either focus marks both.
  const term: HTMLElement = marker.closest('[data-clarity-detail]');
  const item = footnotes.querySelector('li')!;
  expect([term.tabIndex, item.tabIndex]).toEqual([0, 0]);
  expect(reference.querySelector('[tabindex]')).toBeNull();
  term.focus();
  expect(document.activeElement).toBe(term);
  expect(marked()).toEqual([term, item]);
  item.focus();
  expect(document.activeElement).toBe(item);
  expect(marked()).toEqual([term, item]);
  item.blur();
  expect(marked()).toHaveLength(0);
  cleanup();
  expect(marked()).toHaveLength(0);
  expect([term.hasAttribute('tabindex'), item.hasAttribute('tabindex')]).toEqual([false, false]);
  tip.remove();
});

test('a note sits beside its term, level with its line, and moves past an open column', async () => {
  const { anchoredDetails } = await behaviors();
  const content = [
    { parts: [{ text: 'refills', note: [{ parts: [{ text: 'From reserves.' }] }] }] },
  ];
  const host = renderer.renderDom(content, { notes: 'trigger' });
  host.id = 'note-host';
  document.body.append(host);
  const viewport = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1400);
  host.getBoundingClientRect = () => new DOMRect(300, 100, 340, 300);
  const cleanup = anchoredDetails(host, renderer.renderDetails(content), { touchDemo: true });
  const term: HTMLElement = host.querySelector('.clarity-note');
  term.getBoundingClientRect = () => new DOMRect(580, 200, 32, 18);
  term.getClientRects = () => [term.getBoundingClientRect()] as unknown as DOMRectList;
  const note: HTMLElement = host.querySelector('.reference-detail');
  term.click();
  // Right of the tooltip (the nearer side), level with the term, with a tie on the facing edge.
  expect([note.style.left, note.style.top, note.dataset.tie]).toEqual(['648px', '193px', 'right']);
  term.click();
  // An open reference column on the right: the note goes past it, still level with the term.
  const column = document.createElement('div');
  column.className = 'reference-overlay';
  column.getBoundingClientRect = () => new DOMRect(648, 100, 320, 500);
  column.getClientRects = () => [column.getBoundingClientRect()] as unknown as DOMRectList;
  host.append(column);
  term.click();
  expect([note.style.left, note.style.top, note.dataset.tie]).toEqual(['976px', '193px', 'right']);
  term.click();
  column.remove();
  // A phone: no side room, so the note goes outside the tooltip (above it, nearer the term), never
  // over the tooltip text.
  viewport.mockReturnValue(390);
  host.getBoundingClientRect = () => new DOMRect(10, 100, 370, 300);
  term.getBoundingClientRect = () => new DOMRect(20, 200, 32, 18);
  term.click();
  expect([note.style.left, note.style.top, note.dataset.tie]).toEqual(['20px', '92px', 'bottom']);
  viewport.mockRestore();
  cleanup();
  host.remove();
});

let preview: ComponentType<{ lines: MarkupLine[] }>;
beforeAll(async () => {
  // Use the real editor renderer; dynamic path avoids imposing its JSX build on export's tsc.
  const module = '../../../../apps/web/src/features/preview/MarkupRenderer.tsx';
  preview = (await import(module)).Lines;
});
test('the showcase matches the editor preview text, styles, icon sequence, and note bodies', () => {
  const editor = document.createElement('div');
  editor.innerHTML = renderToStaticMarkup(
    createElement(preview, { lines: parseMarkup(showcaseText, showcaseGlobals).lines }),
  );
  // The editor retains the enhanced glyph under its CSS mask (font-size: 0).
  editor.querySelectorAll('[class*="enhancedArrow"]').forEach((icon) => {
    icon.textContent = '';
  });
  const actual = renderer.renderDom(lines, { notes: 'inline', interactive: false });
  // The reference's inline note delimiters are the only textual addition to the editor output.
  const text = (value: string) => value.replace(/[()\u2060\s]/g, '');
  expect(text(actual.textContent)).toBe(text(editor.textContent || ''));
  const iconOrder = [...actual.querySelectorAll('[role=img]')].map((element) =>
    (element as Element).getAttribute('aria-label'),
  );
  expect(iconOrder).toEqual([
    'arrow',
    'kinetic',
    'arc',
    'solar',
    'void',
    'stasis',
    'strand',
    'prismatic',
    'primary',
    'special',
    'heavy',
    'barrier',
    'overload',
    'unstoppable',
    'hunter',
    'titan',
    'warlock',
    'kinetic',
    'arc',
    'solar',
    'void',
    'stasis',
    'strand',
    'prismatic',
    'enhancedArrow',
  ]);
  for (const style of ['bold', 'exotic', 'pve', 'pvp'])
    expect(actual.querySelector('.clarity-' + style)).not.toBeNull();
});

test('the showcase renders enhanced arrows inside colour tags with the standalone artwork', () => {
  const source =
    showcaseText +
    '\n\n<enhanced/> <pve <enhanced/>31% /> <pvp [<enhanced/>17%] /> <exotic <enhanced/>Name />';
  const local = compile({ ...input, showcase: { name: 'Feature showcase', text: source } }, file, {
    catalog: { items: {}, categories: [] },
  });
  const wire = local.expanded!['-1'].descriptions.en!;
  const actual: HTMLElement = renderer.renderDom(wire, { notes: 'inline', interactive: false });
  const icons = Array.from(
    actual.lastElementChild!.querySelectorAll('.clarity-icon-enhancedArrow'),
  );
  expect(icons).toHaveLength(4);
  const art = (icon: Element) => Array.from(icon.querySelectorAll('img'), (img) => img.src);
  for (const icon of icons) {
    expect(art(icon)).toEqual(art(icons[0]));
    expect(icon.matches('.clarity-pve, .clarity-pvp, .clarity-exotic')).toBe(false);
  }
  const editor = document.createElement('div');
  editor.innerHTML = renderToStaticMarkup(
    createElement(preview, { lines: parseMarkup(source, showcaseGlobals).lines }),
  );
  const last = editor.lastElementChild!;
  expect(last.querySelectorAll('[class*="_enhancedArrow"]')).toHaveLength(4);
  // Each arrow is its own element (it keeps its span's class); the styled text holds no glyph.
  const text = ':not([class*="_enhancedArrow"])';
  for (const style of ['_pve', '_pvp', '_yellow'])
    expect(last.querySelector(`[class*="${style}"]${text}`)?.textContent).not.toContain('🡅');
});

test('page type lookup is restricted to published hashes and leaves kit bytes unchanged', () => {
  const published = JSON.parse(Buffer.from(plan.bytes).toString());
  published.perks['1001'] = { name: 'Published', description: 0 };
  published.perks['1002'] = { name: 'Missing type', description: 0 };
  const inputBytes = Buffer.from(JSON.stringify(published));
  const read = (path: string) => (path === 'reference/v2/lines/en.json' ? inputBytes : undefined);
  const without = referenceSite(read);
  const withTypes = referenceSite(
    read,
    {},
    {
      1001: { itemTypeDisplayName: 'Origin Trait' },
      1002: { itemTypeDisplayName: '' },
      2001: { itemTypeDisplayName: 'Unpublished' },
    },
  );
  const page = document.createElement('div');
  page.innerHTML = Buffer.from(withTypes.get('reference/index.html')!).toString();
  expect(JSON.parse(page.querySelector('#reference-manifest-types')!.textContent!)).toEqual({
    1001: 'Origin Trait',
  });
  for (const [path, bytes] of withTypes) {
    if (path !== 'reference/index.html')
      expect(Buffer.from(bytes).equals(Buffer.from(without.get(path)!)), path).toBe(true);
  }
});

test('the page has one searchable tooltip control', () => {
  const read = (path: string) => (path === 'reference/v2/lines/en.json' ? plan.bytes : undefined);
  const page = document.createElement('div');
  page.innerHTML = Buffer.from(referenceSite(read).get('reference/index.html')!).toString();
  const query = page.querySelector('#query')!;
  expect([query.getAttribute('role'), query.getAttribute('aria-controls')]).toEqual([
    'combobox',
    'perk-list',
  ]);
  expect(page.querySelector('#perk-list')?.getAttribute('role')).toBe('listbox');
  expect(page.querySelector('#picker')).toBeNull();
});

test('historical English bytes render a current showcase and current format docs', () => {
  const path = 'reference/v2/lines/en.json';
  const historical = Buffer.from(
    Buffer.from(plan.bytes).toString().replaceAll('"symbol":', '"icon":'),
  );
  const read = (name: string) => (name === path ? historical : undefined);
  const artifacts = referenceSite(read);
  const page = document.createElement('div');
  page.innerHTML = Buffer.from(artifacts.get('reference/index.html')!).toString();
  expect(page.querySelector('#part-symbol-enhanced-arrow')).not.toBeNull();
  expect(page.querySelector('#part-icon-enhanced-arrow')).toBeNull();
  expect(page.querySelector('#perk-references')!.textContent).toContain('"buildsOn"');
  expect(page.querySelector('#perk-references')!.textContent).not.toContain('"related"');
  expect(
    renderer.decode(JSON.parse(page.querySelector('#showcase-data')!.textContent!))['-1']
      .descriptions.en,
  ).toEqual(lines);
  expect(
    renderer.decode(
      JSON.parse(Buffer.from(artifacts.get('reference/showcase/lines.json')!).toString()),
    )['-1'].descriptions.en,
  ).toEqual(lines);
  for (const name of ['reference/reference.md', 'llms.txt']) {
    const docs = Buffer.from(artifacts.get(name)!).toString();
    expect(docs).toContain('buildsOn');
    expect(docs).not.toContain('"related"');
    expect(docs).not.toContain('"icon":');
  }
});

test('Get started shows how to read Chill Clip and lists the Clarity structured file', () => {
  const artifacts = referenceSite(() => undefined);
  const source = (name: string) => Buffer.from(artifacts.get(`reference/${name}`)!).toString();
  const page = document.createElement('div');
  page.innerHTML = source('index.html');
  const htmlExample = page.querySelector('#start-code')!.textContent!;
  const markdownExample = source('reference.md').match(/```\n(\/\/ Chill Clip[^`]+)\n```/)?.[1];
  expect(markdownExample).toBe(htmlExample);
  expect(htmlExample).toBe(`// Chill Clip from the Reference file. Use your project's file and your perk's hash instead.
const url = 'https://data.d2clarity.com/reference/v2/lines/en.json';
const response = await fetch(url);
if (!response.ok) throw new Error('Data unavailable');
const file = await response.json();
const perk = file.perks['2978966579'];
const lines = file.descriptions[perk.description].en;`);
  const start = page.querySelector('#start')!;
  const llms = Buffer.from(artifacts.get('llms.txt')!).toString();
  expect(
    Array.from(start.querySelectorAll<HTMLAnchorElement>('a[href$="/v2/descriptions.json"]')).map(
      (link) => link.href,
    ),
  ).toEqual(['https://data.d2clarity.com/clarity/v2/descriptions.json']);
  expect(start.textContent).toContain('holds every published perk with every available data part');
  expect(start.textContent).not.toContain('categories chosen for its project');
  // The other apps' files stay out of it (owner 2026-12-01).
  expect(llms.match(/https:\S+\/v2\/descriptions\.json/g)).toEqual([
    'https://data.d2clarity.com/clarity/v2/descriptions.json',
  ]);
  expect(start.querySelector('a[href="https://control.d2clarity.com/#/exports"]')).not.toBeNull();
  expect(llms).toContain('https://control.d2clarity.com/#/exports');
  expect(page.querySelectorAll('noscript')).toHaveLength(1);
});

test('the emitted page reads promoted and cached files on language change and Retry', async () => {
  const path = 'reference/v2/lines/en.json';
  const forward = Buffer.from(plan.bytes).toString();
  const historical = forward.replaceAll('"symbol":', '"icon":');
  const artifacts = referenceSite((name) => (name === path ? Buffer.from(historical) : undefined));
  const source = (name: string) => Buffer.from(artifacts.get(`reference/${name}`)!).toString();
  const dataModule = (code: string) =>
    `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  const versioned = (name: string) =>
    `${name}?v=${createHash('sha256').update(source(name)).digest('hex')}`;
  const page = document.createElement('div');
  page.innerHTML = source('index.html');
  document.body.append(page);
  const get = (id: string) => page.querySelector<HTMLElement>(`#${id}`)!;
  const file = (raw: string, language: string, label: string) => {
    const parsed = JSON.parse(raw.replaceAll('"en"', JSON.stringify(language)));
    parsed.perks[Object.keys(parsed.perks)[0]!].name = label;
    return JSON.stringify(parsed);
  };
  const available = new Map([
    ['en', file(historical, 'en', 'Historical English')],
    ['de', file(forward, 'de', 'Forward German')],
  ]);
  const fetch = vi.fn(async (url: string) => {
    const language = url.match(/\/lines\/(\w+)\.json$/)?.[1];
    return language ? new Response(available.get(language)) : new Response(null, { status: 404 });
  });
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('requestAnimationFrame', () => 1);
  const loaded = () => expect(get('load-state').textContent).toMatch(/perks loaded/);
  const select = get('language') as HTMLSelectElement;
  const switchLanguage = (language: string) => {
    select.value = language;
    select.dispatchEvent(new Event('change'));
  };
  try {
    expect(page.querySelector('script[type="module"]')?.getAttribute('src')).toBe(
      versioned('page.js'),
    );
    let pageCode = source('page.js');
    for (const name of ['clarity-tooltip.js', 'display-examples.js']) {
      expect(pageCode).toContain(versioned(name));
      pageCode = pageCode.replace(`./${versioned(name)}`, dataModule(source(name)));
    }
    await import(dataModule(pageCode));
    await vi.waitFor(loaded);
    expect(get('file-json').textContent).toContain('Historical English');
    switchLanguage('de');
    await vi.waitFor(loaded);
    expect(get('file-json').textContent).toContain('Forward German');
    const held = JSON.parse(forward);
    held.perks['-1'].related = [];
    available.set('en', JSON.stringify(held));
    switchLanguage('en');
    await vi.waitFor(() => expect(get('retry').hidden).toBe(false));
    available.set('en', file(forward, 'en', 'Promoted English'));
    get('retry').click();
    await vi.waitFor(loaded);
    expect(get('file-json').textContent).toContain('Promoted English');
    expect(fetch).toHaveBeenCalledWith(
      './v2/lines/en.json',
      expect.objectContaining({ cache: 'reload' }),
    );
    available.set('de', file(historical, 'de', 'Cached German'));
    switchLanguage('de');
    await vi.waitFor(loaded);
    expect(get('file-json').textContent).toContain('Cached German');
  } finally {
    page.remove();
    vi.unstubAllGlobals();
  }
});

test('the reference demo inventory only fetches the English table for a matching manifest pin', async () => {
  const table = { 1001: { itemTypeDisplayName: 'Origin Trait' } };
  const fetch = vi.fn((url: string) =>
    Promise.resolve(
      Response.json(
        url.endsWith('/Manifest/')
          ? {
              Response: {
                version: 'pinned',
                jsonWorldComponentContentPaths: {
                  en: { DestinyInventoryItemDefinition: '/common/english.json' },
                },
              },
            }
          : table,
      ),
    ),
  );
  vi.stubGlobal('fetch', fetch);
  try {
    expect(await readReferenceInventory('old')).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await readReferenceInventory('pinned')).toEqual(table);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://www.bungie.net/Platform/Destiny2/Manifest/',
      'https://www.bungie.net/Platform/Destiny2/Manifest/',
      'https://www.bungie.net/common/english.json',
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('static docs, examples, machine files, and kit stay complete without scripts', () => {
  const outputs = referenceSite((path) => (path.includes('/lines/') ? plan.bytes : undefined));
  for (const path of outputs.keys()) expect(safeSitePath(path), path).toBe(true);
  const page = document.createElement('div');
  page.innerHTML = Buffer.from(outputs.get('reference/index.html')!).toString();
  for (const id of [
    'start',
    'live',
    'file',
    'lines',
    'parts',
    'text',
    'languages',
    'updates',
    'versions',
    'display',
    'renderer',
    'agents',
    'kit',
  ])
    expect(page.querySelector('#' + id)).not.toBeNull();
  for (const feature of features) expect(page.querySelector('#part-' + feature.id)).not.toBeNull();
  expect(page.querySelectorAll('script[data-example]')).toHaveLength(features.length);
  expect(page.querySelectorAll('noscript')).toHaveLength(1);
  expect(page.querySelector('main')!.firstElementChild!.tagName).toBe('NOSCRIPT');
  const markdown = Buffer.from(outputs.get('reference/reference.md')!);
  expect(markdown.byteLength).toBeLessThan(20_000);
  expect(markdown.toString()).toContain('| Part | JSON | Meaning |');
  expect(markdown.toString()).not.toContain('const artwork');
  expect(page.querySelector('#renderer-code')!.textContent).toContain('36 SVGs');
  expect(page.querySelector('#renderer-code')!.textContent).not.toContain('const artwork');
  expect(Buffer.from(outputs.get('reference/clarity-tooltip.js')!).toString()).toBe(rendererSource);
  expect(page.querySelector('[data-copy="renderer-code"]')!.getAttribute('data-source')).toMatch(
    /^clarity-tooltip\.js\?v=[\da-f]{64}$/,
  );
  const llms = Buffer.from(outputs.get('llms.txt')!).toString();
  expect(llms).toContain('/reference/v2/lines/en.json');
  expect(llms).not.toContain('partnerships');
  expect(page.textContent).not.toMatch(/Other display options|data usage requirements/);
  const usage = JSON.parse(Buffer.from(outputs.get('reference/kit/usage.json')!).toString());
  expect(usage['symbols/dark/solar.svg']).toContain('MIT licence');
  expect(
    Buffer.from(outputs.get('reference/kit/CREDITS.txt')!).toString().trim().split('\n'),
  ).toEqual([expect.stringContaining('Bungie')]);
  expect(usage['brand/ClarityCut/ClarityCut-Variable.woff2']).toContain('OFL');
  const contents = JSON.parse(
    Buffer.from(outputs.get('reference/kit/contents.json')!).toString(),
  ) as string[];
  expect(contents).toContain('brand/ClarityCut/OFL.txt');
  expect(contents).toContain('brand/ClarityCut/FONTLOG.md');
  expect(contents).toContain('symbols/LICENSE');
  expect(contents.filter((path) => /^brand\/.*\.svg$/.test(path))).toEqual([
    'brand/clarity-icon.svg',
    'brand/clarity-text-dark.svg',
    'brand/clarity-text-light.svg',
  ]);
  expect(contents.filter((path) => path.endsWith('.svg'))).toHaveLength(39);
  // Bundled font is the actual editor asset, not a substituted web font.
  expect(outputs.get('reference/kit/symbols/DestinySymbols.woff2')).toEqual(
    readFileSync('apps/web/src/assets/DestinySymbols.woff2'),
  );
});
