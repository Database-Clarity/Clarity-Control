import { describe, expect, it, test } from 'vitest';
import { type MarkupGlobals, type MarkupLine, parseMarkup } from '@clarity/core';
import { markupIcons } from '../../../../../packages/core/src/markup/syntax';
import { compareRenders } from './compare';
import { existsSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TooltipPreview } from './TooltipPreview';
import { defaultMode, effectiveMode } from './previewMode';

describe('compare', () => {
  // Kinetic Tremors' stored text (the base perk); the enhanced version is derived from it.
  const KINETIC_TREMORS = `Scoring multiple Direct Hits against a target within 3 seconds of each emits 3 damaging shockwaves from its location at the time of activation. Hit counter persists through stow.

Each shockwave deals up to <pve 90 /> <pvp [20] /> damage in a 6 meter radius. Shockwaves deal 33.33% more damage when activated on <link Miniboss or higher tier [#CombatantClassifications] /> PvE Combatants.

Shockwaves inherit Weapon Damage Buffs, the weapon's passive Kinetic Damage Bonus in PVE (10% on <primary/>Primary, 15% on <special/>Special). They also count as non-direct Hits with the weapon for other interactions.

Hits required for Activation:
• Submachine Guns: #e\${14-#d}
• Auto Rifles: #e\${12-#d}
• Pulse Rifles: #e\${11-#d}
• Sidearms: #e\${8-#d}
• Hand Cannons or Scout Rifles (Rapid-Fire and Precision-Frame): #e\${6-#d}
• All other Hand Cannons and Scout Rifles: #e\${5-#d}
• Rocket Sidearms: #e\${4-#d}
• Bows, Sniper Rifles: #e\${3-#d}

var d = 0

enhanced (
var d = 1
#e Hit Requirements are decreased by 1.
)`;

  const globals = (type: string): MarkupGlobals => ({
    variables: 'var e = 🡅',
    titles: '',
    type,
  });

  const render = (text: string, type: string): MarkupLine[] =>
    parseMarkup(text, globals(type)).lines;

  const flat = (line: MarkupLine) =>
    (line.linesContent ?? []).map((span) => span.text ?? '').join('');

  describe('compareRenders', () => {
    const base = render(KINETIC_TREMORS, 'Weapon Trait');
    const enhanced = render(KINETIC_TREMORS, 'Weapon Trait Enhanced');

    it('finds the nine changes in Kinetic Tremors: eight values and one enhanced-only line', () => {
      const { lines, changes } = compareRenders(base, enhanced);
      expect(changes).toBe(9);
      expect(lines.filter((line) => line.kind === 'changed')).toHaveLength(8);
      const added = lines.filter((line) => line.kind === 'added');
      expect(added).toHaveLength(1);
      expect(flat(added[0].line)).toContain('Hit Requirements are decreased by 1.');
      expect(lines.filter((line) => line.kind === 'removed')).toHaveLength(0);
    });

    it('shows a changed value as the struck base value and the enhanced value', () => {
      const { lines } = compareRenders(base, enhanced);
      const changed = lines.find((line) => flat(line.line).includes('Submachine'))!;
      expect(changed.kind).toBe('changed');
      const change = changed.segments!.find((segment) => segment.kind === 'change');
      expect(change).toMatchObject({ kind: 'change' });
      if (change?.kind !== 'change') throw new Error('no change');
      expect(change.was.map((span) => span.text?.trim())).toEqual(['14']);
      expect(change.now.map((span) => span.text?.trim())).toEqual(['🡅', '13']);
      // The words around it stay as they are.
      const first = changed.segments![0];
      expect(first.kind).toBe('same');
    });

    it('reports no changes for identical renders and keeps every line', () => {
      const { lines, changes } = compareRenders(base, base);
      expect(changes).toBe(0);
      expect(lines).toHaveLength(base.length);
      expect(lines.every((line) => line.kind === 'same')).toBe(true);
    });

    it('marks a line only the base has as removed, in order', () => {
      const before = render('Alpha\n\nBeta line\n\nGamma', 'Weapon Trait');
      const after = render('Alpha\n\nGamma', 'Weapon Trait');
      const { lines, changes } = compareRenders(before, after);
      expect(
        lines.filter((line) => line.kind === 'removed').map((line) => flat(line.line)),
      ).toEqual(['Beta line']);
      expect(changes).toBeGreaterThanOrEqual(1);
      expect(lines.filter((line) => line.kind !== 'removed')).toHaveLength(after.length);
    });

    it('does not pair unrelated lines', () => {
      const { lines } = compareRenders(render('One apple', 'x'), render('Two oranges', 'x'));
      expect(lines.map((line) => line.kind).sort()).toEqual(['added', 'removed']);
    });
  });
});

describe('palette', () => {
  // The preview's colours are tokens per theme (dark is the in-game look, light is its own palette).
  // Every text colour must hold 4.5:1 on the surface of its own theme.
  const css = readFileSync('apps/web/src/features/preview/TooltipPreview.module.scss', 'utf8');

  const themeCss = readFileSync('apps/web/src/ui/tokens.scss', 'utf8');

  function block(name: string, source = css): Record<string, string> {
    const match = new RegExp(`@mixin ${name} \\{([\\s\\S]*?)\\n\\}`).exec(source);
    if (!match) throw new Error(`no ${name}`);
    return Object.fromEntries(
      [...match[1].matchAll(/--(?:tp-)?([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
    );
  }

  function rgb(value: string): [number, number, number] {
    if (value === 'black') return [0, 0, 0];
    if (value === 'white' || value === '#fff') return [255, 255, 255];
    const hex = /^#([0-9a-f]{6})$/i.exec(value);
    if (hex)
      return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) as [number, number, number];
    const hsl = /^hsl\(\s*([\d.]+),\s*([\d.]+)%,\s*([\d.]+)%\s*\)$/.exec(value);
    if (!hsl) throw new Error(`unsupported colour ${value}`);
    const [h, s, l] = [Number(hsl[1]), Number(hsl[2]) / 100, Number(hsl[3]) / 100];
    const a = s * Math.min(l, 1 - l);
    const f = (n: number) => {
      const k = (n + h / 30) % 12;
      return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return [f(0), f(8), f(4)];
  }

  function luminance(color: string) {
    const [r, g, b] = rgb(color).map((c) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function contrast(a: string, b: string) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }

  const onSurface = [
    'text',
    'pvp',
    'pve',
    'green',
    'yellow',
    'blue',
    'purple',
    'was',
    'title',
    'link',
  ];

  describe('tooltip preview palette', () => {
    for (const mixin of ['dark-values', 'light-values']) {
      const tokens = block(mixin);
      it(`${mixin}: text colours hold 4.5:1 on the surface`, () => {
        for (const name of onSurface)
          expect(contrast(tokens[name], tokens.surface), name).toBeGreaterThanOrEqual(4.5);
      });
      it(`${mixin}: header, nested link and pop-up text hold 4.5:1 on their backgrounds`, () => {
        expect(contrast(tokens['head-text'], tokens['head-bg'])).toBeGreaterThanOrEqual(4.5);
        expect(contrast(tokens['assoc-link'], tokens.surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(tokens['pop-text'], tokens['pop-bg'])).toBeGreaterThanOrEqual(4.5);
      });
    }

    it('uses the shared game gold with readable enhanced text backgrounds', () => {
      const dark = block('dark-tokens', themeCss);
      const light = block('light-tokens', themeCss);
      expect(block('dark-values').arrow).toBe('var(--enhanced)');
      expect(block('light-values').arrow).toBe('var(--enhanced)');
      expect(dark.enhanced).toBe('#f2b90c');
      expect(light.enhanced).toBe(dark.enhanced);
      expect(dark['enhanced-bg']).toBe('transparent');
      expect(light['enhanced-bg']).toBe('var(--icon-tile)');
      expect(css).toMatch(/\.now \{[^}]*background-color: var\(--enhanced-bg\);/);
      expect(contrast(dark.enhanced, block('dark-values').surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(light.enhanced, light['icon-tile'])).toBeGreaterThanOrEqual(4.5);
    });

    it('draws the enhanced arrow with a gold mask in dark and a dark outline in light', () => {
      const dark = block('dark-tokens', themeCss);
      const light = block('light-tokens', themeCss);
      expect(dark['enhanced-arrow-paint']).toBe('var(--enhanced)');
      expect(dark['enhanced-arrow-mask']).toMatch(/^url\(/);
      expect(light['enhanced-arrow-paint']).toContain("fill='%23f2b90c' stroke='%235a3a00'");
      expect(light['enhanced-arrow-mask']).toBe('none');
      expect(css).toMatch(
        /\.enhancedArrow > span \{[^}]*font-size: 0;[^}]*\}\s*\.enhancedArrow::before \{[^}]*background: var\(--enhanced-arrow-paint\);[^}]*mask: var\(--enhanced-arrow-mask\);/,
      );
    });

    it('has a picture for every symbol', () => {
      const folder = 'apps/web/src/features/preview/';
      const files = readFileSync(`${folder}symbols.scss`, 'utf8');
      for (const name of markupIcons.filter((name) => name !== 'arrow')) {
        const rule = new RegExp(`^\\.${name} \\{[^}]*?(symbol\\(|url\\('\\./)([^',)]+)`, 'm').exec(
          css,
        );
        expect(rule, name).not.toBeNull();
        const file =
          rule![1] === 'symbol('
            ? new RegExp(`--symbol-${rule![2]}: url\\('\\./([^?']+)\\?inline'\\);`).exec(files)?.[1]
            : rule![2];
        expect(file, name).toContain(name);
        expect(existsSync(`${folder}${file}`), name).toBe(true);
      }
    });

    it('is a separate light palette, not the dark one inverted', () => {
      const dark = block('dark-values');
      const light = block('light-values');
      expect(luminance(light.surface)).toBeGreaterThan(0.9);
      expect(luminance(dark.surface)).toBeLessThan(0.05);
      // Each colour keeps its hue family: red stays red, blue stays blue.
      const [pr, , pb] = rgb(light.pvp);
      expect(pr).toBeGreaterThan(pb * 2);
      const [vr, , vb] = rgb(light.pve);
      expect(vb).toBeGreaterThan(vr * 2);
    });
  });
});

describe('preview', () => {
  test.each(['en', 'de'] as const)(
    'preview shows every section in %s without a weapon picker',
    (lang) => {
      const html = renderToStaticMarkup(
        createElement(TooltipPreview, {
          text: 'Shared\n<weapons Sword>\nBlade\n</weapons>\n<weapons other>\nRest\n</weapons>\n< weapon type (HC) >\nCannon\n< (other) >\nFallback\n<$$>',
          lang,
          name: 'Perk',
          globals: { variables: '', titles: '' },
        }),
      );
      for (const text of [
        'Shared',
        'Sword',
        'Blade',
        'Other weapons',
        'Rest',
        'Hand Cannon',
        'Cannon',
        'Fallback',
      ]) {
        expect(html).toContain(text);
      }
      expect(html).not.toContain('<select');
      expect(html).not.toContain('&lt;weapons');
    },
  );

  test('preview preserves nested titles, tables and safe link behavior', () => {
    const html = renderToStaticMarkup(
      createElement(TooltipPreview, {
        text: 'title Detail (\n<weapons Glaive>\nNested\n< table wide >\n| Cell\n<$>\n</weapons>\n)\n<title Info [Detail] />\n<link Safe [https://example.com] />\n<link Unsafe [javascript:alert(1)] />',
        lang: 'en',
        name: 'Perk',
        globals: { variables: '', titles: '' },
      }),
    );
    expect(html).toContain('Nested');
    expect(html).toContain('<table');
    expect(html).toContain('Cell');
    expect(html).toContain('href="https://example.com"');
    expect(html).not.toContain('href="javascript:');
  });

  test('preview draws element-tagged text as the icon, then the tinted text, with no second icon', () => {
    const render = (text: string) =>
      renderToStaticMarkup(
        createElement(TooltipPreview, {
          text,
          lang: 'en',
          name: 'Perk',
          globals: { variables: '', titles: '' },
        }),
      );
    const tagged = render('Gain <solar Scorch /> stacks.');
    const lowered = render('Gain <solar/>Scorch stacks.');
    const icon = /<span class="([^"]*solar[^"]*)"><span><\/span><\/span>/;
    const text = /<span class="([^"]*)"><span>(S|corch)<\/span><\/span>/g;
    // The icon span is the same as the lowered form's; the text span carries the tint classes.
    expect(tagged.match(icon)?.[1]).toBe(lowered.match(icon)?.[1]);
    expect([...tagged.matchAll(new RegExp(icon.source, 'g'))]).toHaveLength(1);
    const fragments = [...tagged.matchAll(text)];
    expect(fragments.map((match) => match[2]).join('')).toBe('Scorch');
    for (const [, classes] of fragments) {
      expect(classes.split(' ')).toHaveLength(2);
      expect(classes.split(' ')).toContain(lowered.match(icon)?.[1]);
    }
    expect(tagged).not.toContain('&lt;solar');
  });
});

describe('previewMode', () => {
  describe('preview modes', () => {
    it('defaults to Compare on a desktop and Enhanced on a phone', () => {
      expect(defaultMode(false)).toBe('compare');
      expect(defaultMode(true)).toBe('enhanced');
    });

    it('keeps an item with no enhanced version on its Base, whatever was chosen', () => {
      expect(effectiveMode('compare', false, false)).toBe('base');
      expect(effectiveMode(null, true, false)).toBe('base');
      expect(effectiveMode(null, false, true)).toBe('compare');
      expect(effectiveMode('base', true, true)).toBe('base');
    });
  });
});
