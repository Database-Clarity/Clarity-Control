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
    [...body(name).matchAll(/^\s*--([a-z0-9-]+):\s*(#[0-9a-f]{6}|var\(--[a-z0-9-]+\))\s*;/gim)].map(
      (match) => [match[1], match[2]],
    ),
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
// The well: editor, preview, fields, and diff boxes share one near-white (R1128 theme spec §3).
const previewSurface = '#fbfdfe';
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
    expect(ratio('page', 'chrome')).toBeGreaterThanOrEqual(1.25);
    expect(ratio('hover', 'raised')).toBeGreaterThanOrEqual(1.3);
    expect(ratio('raised', 'sel')).toBeGreaterThanOrEqual(1.5);
    // Pane separators ≥2.5 on the page; popover edges ≥3 (WCAG 1.4.11).
    expect(ratio('line', 'page')).toBeGreaterThanOrEqual(2.5);
    expect(ratio('line', 'raised')).toBeGreaterThanOrEqual(2.5);
    expect(ratio('pop-edge', 'raised')).toBeGreaterThanOrEqual(3);
    for (const edge of ['ctl-edge', 'fld-edge', 'badge-edge', 'status-edge'])
      for (const surface of ['page', 'raised', 'chrome'])
        expect(ratio(edge, surface), `${edge} on ${surface}`).toBeGreaterThanOrEqual(3);
  });

  // R1128 theme spec §3: every changed row at its "Need" on the surfaces it sits on.
  it('holds every R1128 light row at its need', () => {
    const well = 'editor';
    const rows: [string, string[], number][] = [
      ['text', ['page', 'chrome', well, 'sel'], 4.5],
      ['text2', ['page', 'chrome', 'raised', 'sel'], 4.5],
      ['text3', ['page', 'chrome', 'raised', 'sel'], 4.5],
      ['tab', ['chrome'], 4.5],
      ['glyph', ['page', 'raised'], 3],
      ['muted', ['page', 'raised'], 4.5],
      ['meta', ['page', 'raised'], 4.5],
      ['link', ['page', 'raised', well, 'sel'], 4.5],
      ['line', ['page', 'raised'], 2.5],
      ['ghost-edge', ['page'], 2.5],
      ['editor-edge', ['page'], 2.5],
      ['hair', ['page', 'raised'], 1.5],
      ['pop-edge', ['raised', 'page'], 3],
      ['ctl-edge', ['page', 'chrome', 'raised', well], 3],
      ['fld-edge', ['page', 'chrome', well], 3],
      ['ctl-hover-edge', ['page', 'chrome'], 3],
      ['badge-edge', ['page'], 3],
      ['status-edge', ['page'], 3],
      ['accent-ink', ['page', 'raised', well], 4.5],
      ['warn', ['page', 'raised', well, 'warn-bg'], 4.5],
      ['warn-edge', ['page', 'raised', 'warn-bg'], 3],
      ['danger', ['page', 'raised', well, 'alert-bg'], 4.5],
      ['alert-edge', ['page', 'raised', 'alert-bg'], 3],
      ['stasis-text', ['stasis'], 4.5],
      ['stasis-edge', ['page', 'raised', 'stasis'], 3],
      ['diag-warn', [well], 3],
      ['editor-text2', [well], 4.5],
      ['gutter', [well], 4.5],
      ['gutter-tint', [well], 4.5],
      ['sym-special', ['raised', well], 3],
      ['icon-tile', ['page', 'chrome', well], 3],
      // §5, measured and kept: tags and syntax inks on the well.
      ['tag-pve', [well], 4.5],
      ['tag-pvp', [well], 4.5],
      ['tag-yellow', [well], 4.5],
      ['syn-comment', [well], 4.5],
      ['syn-keyword', [well], 4.5],
      ['var', [well], 4.5],
      ['diag-error', [well], 3],
    ];
    for (const [ink, surfaces, need] of rows)
      for (const surface of surfaces)
        expect(ratio(ink, surface), `${ink} on ${surface}`).toBeGreaterThanOrEqual(need);
    // Surface steps: chrome band, strip, row hover, wells.
    expect(ratio('chrome', 'page')).toBeGreaterThanOrEqual(1.25);
    expect(ratio('strip', 'page')).toBeGreaterThanOrEqual(1.1);
    expect(ratio('hover', 'page')).toBeGreaterThanOrEqual(1.14);
    expect(ratio('raised-hover', 'raised')).toBeGreaterThanOrEqual(1.3);
    expect(ratio('sel', 'page')).toBeGreaterThanOrEqual(1.2);
    expect(ratio('fld', 'page')).toBeGreaterThanOrEqual(1.25);
    // One pane tone (#51) and one well value.
    expect(light['col']).toBe(light['page']);
    for (const wellToken of ['fld', 'diff-bg']) expect(light[wellToken]).toBe(light['editor']);
    // The selected row keeps every element symbol at 3:1 (Arc is the tightest).
    for (const el of ['arc', 'solar', 'strand', 'void', 'stasis', 'prismatic'])
      expect(ratio(`sym-${el}`, 'sel'), el).toBeGreaterThanOrEqual(3);
    expect(ratio('sym-neutral', 'sel')).toBeGreaterThanOrEqual(3);
  });

  // Owner 2026-11-30: the enhanced colour is the game's in both themes; light outlines it.
  it('keeps the game gold in light and makes it readable', () => {
    const dark = block('dark-tokens');
    // The spec's game gold, one value in both themes (root 2026-11-30).
    expect([light['enhanced'], dark['enhanced']]).toEqual(['#f2b90c', '#f2b90c']);
    // Selected enhanced text takes the editor selection and its ink (AA), not gold on the backing.
    expect(light['enhanced-sel-bg']).toBe(light['editor-sel']);
    expect(ratio('enhanced-sel-ink', 'enhanced-sel-bg')).toBeGreaterThanOrEqual(4.5);
    // Gold text sits on the icon tile; the arrow's and bar's dark edge holds on gold and on every surface.
    expect(light['enhanced-bg']).toBe(light['icon-tile']);
    expect(ratio('enhanced', 'enhanced-bg')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('enhanced-edge', 'enhanced')).toBeGreaterThanOrEqual(4.5);
    for (const surface of ['page', 'raised', 'chrome', 'editor', 'sel'])
      expect(ratio('enhanced-edge', surface), surface).toBeGreaterThanOrEqual(4.5);
    // The baked light arrow image carries exactly these two colours.
    const art = body('light-tokens').match(/--enhanced-arrow-paint: (url\("[^"]+"\))/)?.[1] ?? '';
    expect(art).toContain(`fill='%23${light['enhanced'].slice(1)}'`);
    expect(art).toContain(`stroke='%23${light['enhanced-edge'].slice(1)}'`);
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
        expect(ratio(light[`el-${el}`], surface), `${el} on ${surface}`).toBeGreaterThanOrEqual(
          4.5,
        );
    // Stasis is the deeper blue, distinct from Arc and Void side by side.
    for (const el of ['arc', 'void'])
      expect(contrastRatio(light[`sym-${el}`], light['sym-stasis']), el).toBeGreaterThanOrEqual(
        1.5,
      );
  });

  it('defines every token in both themes (Prismatic uses its tint in both)', () => {
    expect(declared('dark-tokens')).toEqual(declared('light-tokens'));
    expect(declared('dark-tokens').filter((name) => name.startsWith('sym-'))).toHaveLength(12);
    const dark = block('dark-tokens');
    expect(contrastRatio(dark['sym-prismatic'], dark['editor'])).toBeGreaterThanOrEqual(3);
  });
});
