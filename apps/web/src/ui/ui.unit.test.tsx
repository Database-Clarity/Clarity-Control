import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog';
import { placeAnchored, placeAtPointer, type PlacementArea, placeRowAnchored, POINTER_CLEARANCE, POINTER_OFFSET, pointerDrop, TEXT_POINTER_DROP, viewportWidth, visibleArea } from './anchorPlacement';
import { readFileSync } from 'node:fs';
import { contrastRatio } from '../features/compendium/sheetSurface';

describe("Dialog", () => {
function render(props: { footer?: ReactNode; busy?: boolean }) {
  return renderToStaticMarkup(
    createElement(Dialog, {
      title: 'Review',
      onClose: () => undefined,
      ...props,
      children: createElement('p', null, 'Body text'),
    }),
  );
}


describe('Dialog', () => {
  it('renders header, body and the footer slot in that order', () => {
    const html = render({ footer: createElement('button', { type: 'button' }, 'Save') });
    expect(html).toMatch(
      /<header[^>]*><h2[^>]*>Review<\/h2><button[^>]*><span[^>]*>Close<\/span><span[^>]*aria-hidden="true">×<\/span><\/button><\/header>/,
    );
    const header = html.indexOf('<header');
    const body = html.indexOf('Body text');
    const footer = html.indexOf('<footer');
    expect(header).toBeLessThan(body);
    expect(body).toBeLessThan(footer);
    expect(html).toMatch(/<footer[^>]*><button type="button">Save<\/button><\/footer>/);
    expect(html.endsWith('</footer></dialog>')).toBe(true);
  });

  it('omits the footer when no slot content is given', () => {
    const html = render({});
    expect(html).toContain('Body text');
    expect(html).not.toContain('<footer');
  });

  it('keeps the close button and aria-label for existing consumers', () => {
    const html = render({ busy: true });
    expect(html).toContain('aria-label="Review"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Close dialog"/);
  });
});
});

describe("anchorPlacement", () => {
// A 390x772 phone, 8px edges.
const area: PlacementArea = { top: 8, bottom: 764, width: 390, layoutHeight: 772, edge: 8 };

const rect = (top: number, height = 36, left = 340, width = 36) => ({
  top,
  bottom: top + height,
  left,
  right: left + width,
});


describe('placeAtPointer', () => {
  const desk: PlacementArea = { top: 8, bottom: 792, width: 1265, layoutHeight: 800, edge: 8 };
  // The drawn pointer: down and right of the hotspot, POINTER_OFFSET.y tall.
  const underPointer = (p: ReturnType<typeof placeAtPointer>, x: number, y: number, h: number) => {
    const top = p.top === 'auto' ? desk.layoutHeight - (p.bottom as number) - h : p.top;
    return x + 12 > p.left && x < p.left + p.width && y + POINTER_OFFSET.y > top && y < top + h;
  };

  it('puts its top-left at the hotspot x, just below the arrow', () => {
    const p = placeAtPointer({ pointer: { x: 300, y: 200 }, area: desk, width: 240, height: 40 });
    expect([p.side, p.left, p.top]).toEqual(['below', 300, 220]);
    expect(p.maxHeight).toBe(792 - 220);
  });

  it('sits just below the I-beam over text, which reaches less far below its hotspot', () => {
    // The element under the pointer: its cursor, and whether it holds text of its own.
    const shown = (cursor: string, text = '') => {
      vi.stubGlobal('getComputedStyle', () => ({ cursor }));
      const childNodes = text ? [{ nodeType: 3, textContent: text }] : [{ nodeType: 1 }];
      return pointerDrop({ childNodes } as unknown as Element);
    };
    expect([
      shown('auto', 'Weapon Perks'),
      shown('text'),
      // An arrow over wrapped content: a default-cursor button, or an icon (auto, no text).
      shown('default', 'Compare'),
      shown('auto'),
      shown('pointer', 'Jolt'),
    ]).toEqual([
      TEXT_POINTER_DROP,
      TEXT_POINTER_DROP,
      POINTER_OFFSET.y,
      POINTER_OFFSET.y,
      POINTER_OFFSET.y,
    ]);
    vi.unstubAllGlobals();
    expect(pointerDrop(null)).toBe(POINTER_OFFSET.y);
    // At the bottom edge the box flips above, clear of the I-beam's upper half too.
    const low = placeAtPointer({
      pointer: { x: 300, y: 770 },
      area: desk,
      width: 240,
      height: 60,
      drop: TEXT_POINTER_DROP,
    });
    expect([low.side, low.bottom]).toEqual(['above', 800 - (770 - TEXT_POINTER_DROP)]);
    const p = placeAtPointer({
      pointer: { x: 300, y: 200 },
      area: desk,
      width: 240,
      drop: TEXT_POINTER_DROP,
    });
    expect([p.left, p.top]).toEqual([300, 210]);
  });

  it('goes left of the pointer at the right edge, above it at the bottom edge', () => {
    const right = placeAtPointer({ pointer: { x: 1200, y: 200 }, area: desk, width: 240 });
    expect(right.left).toBe(1200 - 240);
    const low = placeAtPointer({ pointer: { x: 300, y: 770 }, area: desk, width: 240, height: 60 });
    expect([low.side, low.bottom]).toEqual(['above', 800 - 762]);
  });

  it('clamps inside the edges when neither side fits, and caps the larger side', () => {
    const phone = placeAtPointer({ pointer: { x: 200, y: 300 }, area, width: Infinity });
    expect([phone.left, phone.width]).toEqual([8, 374]);
    const tall = placeAtPointer({
      pointer: { x: 300, y: 500 },
      area: desk,
      width: 200,
      height: 2000,
    });
    expect([tall.side, tall.maxHeight]).toEqual(['above', 492 - 8]);
  });

  it('never sits under the pointer, anywhere on the screen', () => {
    for (const x of [8, 300, 1100, 1257])
      for (const y of [8, 400, 760, 792])
        for (const h of [24, 120]) {
          const p = placeAtPointer({ pointer: { x, y }, area: desk, width: 240, height: h });
          const shown = Math.min(h, p.maxHeight);
          expect(underPointer(p, x, y, shown), `${x},${y} h${h}`).toBe(false);
          expect(p.left).toBeGreaterThanOrEqual(8);
          expect(p.left + p.width).toBeLessThanOrEqual(1265 - 8);
        }
  });
});


describe('placeAnchored', () => {
  it('opens below a trigger near the top, the page width less both edges', () => {
    const placed = placeAnchored({ trigger: rect(44), area, width: Infinity, height: 300 });
    expect(placed).toEqual({
      side: 'below',
      left: 8,
      width: 374,
      top: 84,
      bottom: 'auto',
      maxHeight: 764 - 84,
    });
  });

  it('opens above a trigger near the bottom when the content does not fit below', () => {
    const placed = placeAnchored({ trigger: rect(600), area, width: Infinity, height: 300 });
    expect(placed.side).toBe('above');
    // Held by its bottom edge 4px over the trigger, so content that grows grows upward.
    expect(placed.top).toBe('auto');
    expect(placed.bottom).toBe(772 - 596);
    expect(placed.maxHeight).toBe(596 - 8);
  });

  it('keeps a hover popup clear of the pointer below its trigger, and only below', () => {
    const below = placeAnchored({ trigger: rect(44), area, width: 200, height: 100, hover: true });
    // The pointer's hotspot is inside the trigger (bottom 80); its drawing ends 22px under it.
    expect(below.top).toBe(80 + POINTER_CLEARANCE);
    const above = placeAnchored({ trigger: rect(600), area, width: 200, height: 300, hover: true });
    expect(above.side).toBe('above');
    expect(above.bottom).toBe(772 - 596);
    const desktop = placeAnchored({
      trigger: rect(44),
      area,
      width: 200,
      hover: true,
      desktop: true,
    });
    expect(desktop.top).toBe(80 + POINTER_CLEARANCE);
  });

  it('stays below when the content fits there, even with more room above', () => {
    const placed = placeAnchored({ trigger: rect(500), area, width: Infinity, height: 100 });
    expect(placed.side).toBe('below');
    expect(placed.top).toBe(540);
  });

  it('keeps the side with more room when neither fits, and scrolls inside', () => {
    const below = placeAnchored({ trigger: rect(300), area, width: Infinity, height: 2000 });
    expect(below.side).toBe('below');
    expect(below.maxHeight).toBe(764 - 340);
    const above = placeAnchored({ trigger: rect(420), area, width: Infinity, height: 2000 });
    expect(above.side).toBe('above');
    expect(above.maxHeight).toBe(416 - 8);
  });

  it('respects the keyboard: a smaller visible bottom sends it above', () => {
    const keyboard = { ...area, bottom: 480 - 52 - 8 };
    const placed = placeAnchored({
      trigger: rect(380),
      area: keyboard,
      width: Infinity,
      height: 200,
    });
    expect(placed.side).toBe('above');
    expect(placed.maxHeight).toBe(376 - 8);
  });

  it('opens above a trigger on the docked bar, flush with gap 0', () => {
    const docked = { ...area, top: 124, bottom: 772 - 52 - 8, reach: 772 };
    const placed = placeAnchored({
      trigger: rect(720, 52),
      area: docked,
      width: Infinity,
      gap: 0,
    });
    expect(placed).toMatchObject({ side: 'above', bottom: 52, maxHeight: 720 - 124 });
  });

  it('keeps its own width when smaller, lined up with the trigger and clamped to the edges', () => {
    const end = placeAnchored({ trigger: rect(44, 36, 300, 60), area, width: 320 });
    expect(end).toMatchObject({ left: 40, width: 320 });
    const start = placeAnchored({
      trigger: rect(44, 36, 100, 36),
      area,
      width: 320,
      align: 'start',
    });
    expect(start).toMatchObject({ left: 390 - 320 - 8, width: 320 });
    const left = placeAnchored({ trigger: rect(44, 36, 4, 36), area, width: 320, align: 'start' });
    expect(left.left).toBe(8);
  });

  it('matches the desktop placement: 560 wide, right-aligned, below with the room left', () => {
    const desktop = { top: 8, bottom: 792, width: 1280, layoutHeight: 800, edge: 8 };
    const placed = placeAnchored({
      trigger: { top: 60, bottom: 88, left: 900, right: 980 },
      area: desktop,
      width: 560,
      desktop: true,
    });
    expect(placed).toEqual({
      side: 'below',
      left: 420,
      width: 560,
      top: 92,
      bottom: 'auto',
      maxHeight: 800 - 88 - 4 - 8,
    });
  });

  it('keeps the old desktop path near the bottom: below, at least 160 tall, no flip', () => {
    const desktop = { top: 8, bottom: 792, width: 1280, layoutHeight: 800, edge: 8 };
    const placed = placeAnchored({
      trigger: { top: 600, bottom: 636, left: 900, right: 980 },
      area: desktop,
      width: 560,
      height: 300,
      desktop: true,
    });
    expect(placed).toMatchObject({ side: 'below', top: 640, bottom: 'auto', maxHeight: 160 });
  });

  it('clamps a trigger under the keyboard: the popover stays in the visible area', () => {
    const keyboard = { ...area, bottom: 420 };
    const placed = placeAnchored({
      trigger: rect(600),
      area: keyboard,
      width: Infinity,
      height: 200,
    });
    expect(placed.side).toBe('above');
    // Its bottom edge sits on the visible bottom, not behind the keyboard.
    expect(772 - (placed.bottom as number)).toBe(420);
    expect(placed.maxHeight).toBe(420 - 8);
  });

  it('clamps a trigger scrolled off the top', () => {
    const placed = placeAnchored({ trigger: rect(-100), area, width: Infinity, height: 200 });
    expect(placed).toMatchObject({ side: 'below', top: 8, maxHeight: 764 - 8 });
  });
});


describe('visibleArea', () => {
  const fakeWindow = (
    viewport: { offsetTop: number; height: number } | null,
    dock = '',
    phone = true,
  ) =>
    ({
      innerWidth: 390,
      innerHeight: 772,
      visualViewport: viewport,
      matchMedia: () => ({ matches: phone }),
      document: { documentElement: {} },
      getComputedStyle: () => ({
        getPropertyValue: () => dock,
        fontSize: '16px',
      }),
    }) as unknown as Window;

  it('uses the visual viewport (iOS keyboard) less the docked bar', () => {
    const result = visibleArea(fakeWindow({ offsetTop: 0, height: 436 }, '52px'));
    expect(result.bottom).toBe(436 - 52 - result.edge);
    expect(result.layoutHeight).toBe(772);
  });

  it('follows a panned visual viewport', () => {
    const result = visibleArea(fakeWindow({ offsetTop: 120, height: 436 }));
    expect(result.top).toBe(120 + result.edge);
    expect(result.bottom).toBe(556 - result.edge);
  });

  it('takes a raised top as given (no edge gap)', () => {
    expect(visibleArea(fakeWindow({ offsetTop: 0, height: 772 }), 124).top).toBe(124);
  });

  it('ignores the dock on desktop', () => {
    const result = visibleArea(fakeWindow({ offsetTop: 0, height: 772 }, '52px', false));
    expect(result).toMatchObject({ top: 8, bottom: 764, edge: 8 });
  });
});


describe('placeAnchored with the real visible area', () => {
  const phoneWindow = (height: number, dock: number) =>
    ({
      innerWidth: 390,
      innerHeight: 772,
      visualViewport: { offsetTop: 0, height },
      matchMedia: () => ({ matches: true }),
      document: { documentElement: {} },
      getComputedStyle: () => ({ getPropertyValue: () => `${dock}px`, fontSize: '16px' }),
    }) as unknown as Window;

  it('keeps a popover off the docked bar when its trigger is under the keyboard', () => {
    const area = visibleArea(phoneWindow(480, 52));
    const placed = placeAnchored({ trigger: rect(600), area, width: Infinity, height: 200 });
    // The bar covers 428-480: the popover's bottom edge stays above it.
    expect(772 - (placed.bottom as number)).toBeLessThanOrEqual(480 - 52);
  });

  it('still stands flush on a trigger that is on the docked bar', () => {
    const area = visibleArea(phoneWindow(480, 52));
    const placed = placeAnchored({ trigger: rect(437, 43), area, width: Infinity, gap: 0 });
    expect(placed).toMatchObject({ side: 'above', bottom: 772 - 437 });
  });
});


describe('the scrollbar gutter', () => {
  // global.scss reserves `scrollbar-gutter: stable` on the root: with a classic 15px scrollbar the
  // root box is 375 wide in a 390 window, and clientWidth may still report 390.
  const gutterWindow = (
    root: { clientWidth?: number; offsetWidth?: number },
    phone = true,
    innerWidth = 390,
  ) =>
    ({
      innerWidth,
      innerHeight: 772,
      visualViewport: { offsetTop: 0, height: 772 },
      matchMedia: () => ({ matches: phone }),
      document: { documentElement: root },
      getComputedStyle: () => ({ getPropertyValue: () => '', fontSize: '16px' }),
    }) as unknown as Window;

  it('uses the root box width, not the window width that counts the gutter', () => {
    expect(viewportWidth(gutterWindow({ clientWidth: 390, offsetWidth: 375 }))).toBe(375);
    expect(viewportWidth(gutterWindow({ clientWidth: 375, offsetWidth: 375 }))).toBe(375);
  });

  it('falls back to the window width when the root has no layout', () => {
    expect(viewportWidth(gutterWindow({}))).toBe(390);
    expect(viewportWidth(gutterWindow({ clientWidth: 0, offsetWidth: 0 }))).toBe(390);
  });

  it('keeps a full-width popover its edge inset left of the gutter', () => {
    const area = visibleArea(gutterWindow({ clientWidth: 390, offsetWidth: 375 }));
    const placed = placeAnchored({ trigger: rect(100), area, width: Infinity });
    expect(placed.left).toBe(area.edge);
    expect(placed.left + placed.width).toBe(375 - area.edge);
  });

  it('clamps a right-aligned desktop popover left of the gutter', () => {
    const area = visibleArea(gutterWindow({ clientWidth: 1280, offsetWidth: 1265 }, false, 1280));
    const placed = placeAnchored({
      trigger: { top: 0, bottom: 40, left: 1240, right: 1300 },
      area,
      width: 560,
      desktop: true,
    });
    expect(placed.left + placed.width).toBe(1265 - 8);
  });
});


describe('placeRowAnchored (opt-in row editor)', () => {
  // A phone list row under a 60px header.
  const header = { ...area, top: 60 };
  const row = (top: number) => ({ top, bottom: top + 52, left: 8, right: 382 });

  it('opens under the row, at its width, while the minimum fits below', () => {
    expect(placeRowAnchored({ trigger: row(400), area: header, minBelow: 272 })).toEqual({
      side: 'below',
      left: 8,
      width: 374,
      maxHeight: 764 - 456,
      top: 456,
      bottom: 'auto',
    });
  });

  it('opens above a low row, below the header, with the room above as max-height', () => {
    expect(placeRowAnchored({ trigger: row(640), area: header, minBelow: 272 })).toEqual({
      side: 'above',
      left: 8,
      width: 374,
      maxHeight: 636 - 60,
      top: 'auto',
      bottom: 772 - 636,
    });
  });

  it('stays below when neither side has the minimum but below has more room', () => {
    const short = { ...header, bottom: 400 };
    expect(placeRowAnchored({ trigger: row(120), area: short, minBelow: 300 }).side).toBe('below');
  });
});
});

describe("tokens.contrast", () => {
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
});

describe("touchSizes", () => {
// The phone UI is compact by default (owner 2026-11-10): every touch size on these screens reads
// the tokens (--tap 36px, --tap-sm 28px, both 44px with Large), so no 44px literal or text floor
// may come back. A desktop default keeps 44px only as the token's fallback, var(--tap, ...).
const files = [
  '../features/editor/markupRow/MarkupRow.module.scss',
  '../features/editor/markupRow/SuggestChip.module.scss',
  '../features/editor/StatusBar.module.scss',
  '../features/editor/help/MarkupHelp.module.scss',
  '../features/editor/ClarityEditor.module.scss',
  '../features/editor/RetiredPanel.module.scss',
  '../features/editor/suggest/SuggestMenu.module.scss',
  '../features/compendium/Compendium.module.scss',
  '../features/compendium/CompendiumTab.module.scss',
  '../features/compendium/CompendiumQueue.module.scss',
  '../features/compendium/MatchReview.module.scss',
  '../features/compendium/PickerStage.module.scss',
  '../features/lost-text/LostText.module.scss',
  '../features/drift/Status.module.scss',
  '../features/archive/ArchivePage.module.scss',
  '../features/history/History.module.scss',
  '../features/conflicts/CompareView.module.scss',
  '../features/tooltip/EditorMore.module.scss',
  './Dialog.module.scss',
];

const code = (file: string) =>
  readFileSync(new URL(file, import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, ''))
    // The desktop fallback of a token is allowed: var(--tap, max(44px, 2.75rem)).
    .map((line) => line.replace(/var\(--tap(-sm)?, max\(44px, 2\.75rem\)\)/g, 'var(--tap)'));


/** The lines inside a touch block (mobile, coarse pointer, or both), outside the iOS-only query. */
function touchLines(file: string) {
  const stack: string[] = [];
  const lines: string[] = [];
  for (const line of code(file)) {
    const touch = stack.some((open) => /mobile|coarse|max-width: 700px/.test(open));
    const ios = stack.some((open) => open.includes('-webkit-touch-callout'));
    if (touch && !ios) lines.push(line);
    for (const [index, char] of [...line].entries()) {
      if (char === '{') stack.push(line.slice(0, index));
      else if (char === '}') stack.pop();
    }
  }
  return lines;
}


describe('touch sizes read the tokens', () => {
  it.each(files)('%s has no 44px size and no 16px text floor in touch blocks', (file) => {
    const offending = touchLines(file).filter(
      (line) =>
        /\b44px\b|(?:height|width):\s*2\.75rem/.test(line) ||
        /font-size:\s*(max\(1[4-6]px|1[4-6]px)/.test(line),
    );
    expect(offending).toEqual([]);
  });

  it('keeps the iOS 16px floor only behind the iOS feature query', () => {
    const editor = code('../features/editor/ClarityEditor.module.scss').join('\n');
    const floors = [...editor.matchAll(/max\(16px/g)].map((match) => match.index!);
    expect(floors.length).toBeGreaterThan(0);
    for (const at of floors)
      expect(editor.lastIndexOf('@supports (-webkit-touch-callout: none)', at)).toBeGreaterThan(
        editor.lastIndexOf('}', at - 200),
      );
  });

  it('compact follows the interface scale; Large keeps its 44px floor', () => {
    const tokens = code('./tokens.scss').join('\n');
    expect(tokens).toMatch(/--tap: 2\.25rem;/);
    expect(tokens).toMatch(/--tap-sm: 1\.75rem;/);
    expect(tokens).toMatch(/\[data-touch='large'\] \{\s*--tap: max\(44px, 2\.75rem\);/);
  });
});
});
