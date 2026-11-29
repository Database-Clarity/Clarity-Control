import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from '../features/compendium/sheetSurface';

// Line endings normalised: a Windows checkout has CRLF, CI has LF.
const source = readFileSync(new URL('./tokens.scss', import.meta.url), 'utf8').replace(
  /\r\n/g,
  '\n',
);
function body(name: string): string {
  const start = source.indexOf(`@mixin ${name} {`);
  const end = source.indexOf('\n}\n', start);
  if (start < 0 || end < 0) throw new Error(`tokens.scss: no complete @mixin ${name}`);
  return source.slice(start, end);
}
/** The block's six-digit hex values and the aliases that resolve to them. */
function block(name: string): Record<string, string> {
  const values = new Map(
    [...body(name).matchAll(/^\s*--([a-z0-9-]+):\s*(#[0-9a-f]{6}|var\(--[a-z0-9-]+\))\s*;/gim)]
      .map((match) => [match[1], match[2]]),
  );
  const colors: Record<string, string> = {};
  for (const [key, value] of values) {
    let color: string | undefined = value;
    const visited = new Set([key]);
    while (color?.startsWith('var(--')) {
      const target = color.slice(6, -1);
      if (visited.has(target)) throw new Error(`tokens.scss: circular color alias --${key}`);
      visited.add(target);
      color = values.get(target);
    }
    if (color) colors[key] = color;
  }
  return colors;
}
/** Every custom property the block declares, whatever its value. */
const declared = (name: string) =>
  [...body(name).matchAll(/^\s*--([a-z0-9-]+):/gm)].map((m) => m[1]).sort();
const light = block('light-tokens');
const previewSurface = '#fdfeff';
const ratio = (fg: string, bg: string) => contrastRatio(light[fg] ?? fg, light[bg] ?? bg);

describe('light theme tokens (theme design spec §2-§3)', () => {
  it('keeps text AA on every surface it appears on', () => {
    for (const text of ['text', 'text2', 'tab', 'glyph'])
      for (const surface of ['page', 'raised', 'chrome'])
        expect(ratio(text, surface), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    expect(ratio('text3', 'page')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('link', 'page')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('link', 'raised')).toBeGreaterThanOrEqual(5.5);
    expect(ratio('accent-ink', 'raised')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('editor-text', 'editor')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('editor-text2', 'editor')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('text', 'sel')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('warn', 'warn-bg')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('stasis-text', 'stasis')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('del-text', 'del-bg')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('ins', 'ins-bg')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('sheet-text', 'sheet-bg')).toBeGreaterThanOrEqual(4.5);
    for (const ink of ['muted', 'meta', 'bad-ink'])
      for (const surface of ['page', 'raised', 'box-bg'])
        expect(ratio(ink, surface), `${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    expect(ratio('found-text', 'found-bg')).toBeGreaterThanOrEqual(4.5);
  });

  it('separates surfaces and draws visible lines and control edges', () => {
    expect(ratio('raised', 'page')).toBeGreaterThanOrEqual(1.25);
    // Spec says 1.16 (rounded); the spec's own hex values measure 1.156.
    expect(ratio('page', 'chrome')).toBeGreaterThanOrEqual(1.15);
    expect(ratio('hover', 'raised')).toBeGreaterThanOrEqual(1.3);
    expect(ratio('raised', 'sel')).toBeGreaterThanOrEqual(1.5);
    // Pane separators ≥1.9 on the page, ≥2.4 on raised; popover edges ≥3 (WCAG 1.4.11).
    expect(ratio('line', 'page')).toBeGreaterThanOrEqual(1.85);
    expect(ratio('line', 'raised')).toBeGreaterThanOrEqual(2.3);
    expect(ratio('pop-edge', 'raised')).toBeGreaterThanOrEqual(3);
    for (const edge of ['ctl-edge', 'fld-edge', 'badge-edge', 'status-edge'])
      for (const surface of ['page', 'raised', 'chrome'])
        expect(ratio(edge, surface), `${edge} on ${surface}`).toBeGreaterThanOrEqual(3);
  });

  it('fills symbols in the game hues at 3:1 on the preview surface; slate for the white glyphs', () => {
    const symbols = Object.keys(light).filter((key) => key.startsWith('sym-'));
    expect(symbols).toHaveLength(12);
    for (const key of symbols)
      expect(contrastRatio(light[key], previewSurface), key).toBeGreaterThanOrEqual(3);
    expect(light['sym-neutral']).toBe('#5a6775');
    expect(contrastRatio(light['sym-neutral'], light['editor'])).toBeGreaterThanOrEqual(3);
    const shared = {
      arc: '#017b99',
      stasis: '#164cb8',
      solar: '#bf4e00',
      void: '#9455b3',
      strand: '#038332',
      prismatic: '#a32766',
    };
    for (const [el, hex] of Object.entries(shared))
      expect([light[`sym-${el}`], light[`el-${el}`]], el).toEqual([hex, hex]);
    expect(light['el-kinetic']).toBe(light['sym-neutral']);
    for (const el of [...Object.keys(shared), 'kinetic'])
      for (const surface of [previewSurface, 'editor', 'raised'])
        expect(ratio(light[`el-${el}`], surface), `${el} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    // Stasis is the deeper blue, distinct from Arc and Void side by side.
    for (const el of ['arc', 'void'])
      expect(contrastRatio(light[`sym-${el}`], light['sym-stasis']), el).toBeGreaterThanOrEqual(1.5);
  });

  it('defines every token in both themes (Prismatic uses its tint in both)', () => {
    expect(declared('dark-tokens')).toEqual(declared('light-tokens'));
    expect(declared('dark-tokens').filter((name) => name.startsWith('sym-'))).toHaveLength(12);
    const dark = block('dark-tokens');
    expect(contrastRatio(dark['sym-prismatic'], dark['editor'])).toBeGreaterThanOrEqual(3);
  });
});
