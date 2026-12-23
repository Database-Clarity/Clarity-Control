import { attr, type HtmlElement } from './html.js';
import type { CompendiumStyle } from './types.js';

type Declarations = Record<string, string>;
/** One part of a selector, such as `td.s1`. */
interface SimpleSelector {
  tag?: string;
  ids: string[];
  classes: string[];
}
interface Rule {
  /** The selector's parts, ancestors first; undefined for a kind that never matches. */
  parts: (SimpleSelector | undefined)[];
  declarations: Declarations;
  weight: number;
}
export function declarations(css: string): Declarations {
  return Object.fromEntries(
    css.split(';').flatMap((declaration) => {
      const separator = declaration.indexOf(':');
      return separator < 0
        ? []
        : [
            [
              declaration.slice(0, separator).trim().toLowerCase(),
              declaration
                .slice(separator + 1)
                .trim()
                .toLowerCase(),
            ],
          ];
    }),
  );
}
export function cssRules(css: string): Rule[] {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .flatMap(([, selectors, body]) =>
      selectors.split(',').map((selector) => ({
        parts: selector.trim().split(/\s+/).map(simpleSelector),
        declarations: declarations(body),
        weight:
          (selector.match(/#/g)?.length ?? 0) * 100 +
          (selector.match(/\./g)?.length ?? 0) * 10 +
          (selector.match(/(?:^|\s)[a-z]+/gi)?.length ?? 0),
      })),
    )
    .sort((a, b) => a.weight - b.weight);
}
function simpleSelector(selector: string): SimpleSelector | undefined {
  if (!/^(?:[a-z][\w-]*|\*)?(?:[.#][\w-]+)*$/i.test(selector)) return undefined;
  const names = [...selector.matchAll(/([.#])([\w-]+)/g)];
  return {
    tag: /^[a-z][\w-]*/i.exec(selector)?.[0].toLowerCase(),
    ids: names.filter(([, kind]) => kind === '#').map(([, , value]) => value),
    classes: names.filter(([, kind]) => kind === '.').map(([, , value]) => value),
  };
}
const classNames = (node: HtmlElement) => attr(node, 'class').split(/\s+/);
function simpleMatch(node: HtmlElement, classes: string[], part?: SimpleSelector): boolean {
  return (
    !!part &&
    (!part.tag || node.tagName === part.tag) &&
    part.ids.every((id) => attr(node, 'id') === id) &&
    part.classes.every((name) => classes.includes(name))
  );
}
function ancestorsMatch(node: HtmlElement, parts: Rule['parts']): boolean {
  let left = parts.length - 1;
  let parent = node.parentNode;
  while (left && parent) {
    if ('tagName' in parent && simpleMatch(parent, classNames(parent), parts[left - 1])) left--;
    parent = 'parentNode' in parent ? parent.parentNode : null;
  }
  return !left;
}
function matchingRules(node: HtmlElement, rules: Rule[]): Rule[] {
  const classes = classNames(node);
  return rules.filter(
    ({ parts }) => simpleMatch(node, classes, parts.at(-1)) && ancestorsMatch(node, parts),
  );
}
export function colour(value: string): string | undefined {
  const variable = /^var\(--[^,]+,\s*(.+)\)$/.exec(value);
  if (variable) return colour(variable[1].trim());
  const short = /^#([\da-f])([\da-f])([\da-f])([\da-f])?$/i.exec(value);
  if (short)
    return `#${short
      .slice(1)
      .filter(Boolean)
      .map((part) => part + part)
      .join('')}`.toLowerCase();
  if (/^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(value))
    return value.toLowerCase().replace(/^(.{7})ff$/, '$1');
  const rgb = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(value);
  if (rgb && rgb.slice(1).every((part) => Number(part) <= 255)) {
    return (
      '#' +
      rgb
        .slice(1)
        .map((part) => Number(part).toString(16).padStart(2, '0'))
        .join('')
    );
  }
  return (
    {
      black: '#000000',
      white: '#ffffff',
      red: '#ff0000',
      blue: '#0000ff',
      green: '#008000',
      yellow: '#ffff00',
      gray: '#808080',
    } as Record<string, string>
  )[value];
}
function apply(style: CompendiumStyle, css: Declarations): CompendiumStyle {
  const next = { ...style };
  const alignment = css['text-align'];
  if (['left', 'center', 'right', 'justify', 'start', 'end'].includes(alignment))
    next.textAlign = alignment as CompendiumStyle['textAlign'];
  else if (alignment === 'initial') delete next.textAlign;
  if (css.color && css.color !== 'inherit') {
    const color = colour(css.color);
    if (!color) throw new Error(`Unsupported Compendium text colour: ${css.color}`);
    next.color = color;
  }
  for (const [property, field, enabled] of [
    ['font-weight', 'bold', /^(bold|bolder|[6-9]00)$/],
    ['font-style', 'italic', /^(italic|oblique)$/],
  ] as const) {
    const value = css[property];
    if (value && value !== 'inherit') {
      if (enabled.test(value)) next[field] = true;
      else delete next[field];
    }
  }
  const decoration = css['text-decoration'] ?? css['text-decoration-line'];
  if (decoration && decoration !== 'inherit') {
    if (decoration.includes('underline')) next.underline = true;
    else delete next.underline;
    if (decoration.includes('line-through')) next.strike = true;
    else delete next.strike;
  }
  const size = /^([\d.]+)(pt|px|em|%)$/.exec(css['font-size'] ?? '');
  if (size) {
    const value = Number(size[1]);
    next.sizePt =
      Math.round(
        (size[2] === 'px'
          ? value * 0.75
          : size[2] === 'em'
            ? value * (style.sizePt ?? 10)
            : size[2] === '%'
              ? (value / 100) * (style.sizePt ?? 10)
              : value) * 1000,
      ) / 1000;
  }
  return next;
}
export function resolveStyle(
  node: HtmlElement,
  parent: CompendiumStyle,
  rules: Rule[],
): CompendiumStyle {
  let style = { ...parent };
  if (['b', 'strong'].includes(node.tagName)) style.bold = true;
  if (['i', 'em'].includes(node.tagName)) style.italic = true;
  if (node.tagName === 'u') style.underline = true;
  if (['s', 'strike', 'del'].includes(node.tagName)) style.strike = true;
  for (const rule of matchingRules(node, rules)) style = apply(style, rule.declarations);
  return apply(style, declarations(attr(node, 'style')));
}

/**
 * A cell's own background colour (opaque hex), from the sheet's classes and inline style.
 * Unsupported or transparent values mean "none"; unlike text colours this never throws, because a
 * background is decoration the Compendium still reads fine without.
 */
export function resolveBackground(node: HtmlElement, rules: Rule[]): string | undefined {
  let background: string | undefined;
  const take = (css: Declarations) => {
    const value = css['background-color'] ?? css.background;
    if (!value) return;
    const resolved = colour(value);
    // colour() drops a fully opaque alpha, so an 8-digit result is translucent: not a sheet colour.
    background = resolved?.length === 7 ? resolved : undefined;
  };
  for (const rule of matchingRules(node, rules)) take(rule.declarations);
  take(declarations(attr(node, 'style')));
  return background;
}

export function safeHref(value: string): string | undefined {
  if (!value) return undefined;
  try {
    let url = new URL(value, 'https://docs.google.com/');
    if (url.hostname === 'www.google.com' && url.pathname === '/url' && url.searchParams.has('q')) {
      url = new URL(url.searchParams.get('q')!);
    }
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}
