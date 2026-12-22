import {
  enhancedArrowMarkup,
  markupCommentContext,
  markupTargetAndLabel,
  parseMarkup,
  type MarkupGlobals,
  type ValidationIssue,
} from '@clarity/core';

/**
 * Links (`<link Text [address] />`) and titles (`<title Text [Name] />`) as the editor shows them:
 * their text alone. Nothing here touches CodeMirror, so the diagnostics worker can read it too.
 */

/** A paired colour tag: `from…openTo` is the opening markup, `closeFrom…to` the closing one. */
export interface TagRange {
  from: number;
  openTo: number;
  closeFrom: number;
  to: number;
  /** The colour name (`yellow`, `pve`, `bold`, …), or the element of element-tagged text. */
  name: string;
  /** Element-tagged text (`<solar Scorch />`): drawn as the icon, then the text in its tint. */
  element?: boolean;
  /** A link or title (`name`): its address or title name, between the brackets of the closing markup. */
  target?: { from: number; to: number };
}

/** A link or title: a tag whose closing markup holds an address or a title's name. */
export type LinkRange = TagRange & Required<Pick<TagRange, 'target'>>;
export const isLink = (tag: TagRange): tag is LinkRange => tag.target !== undefined;

/**
 * The converter's own tokenizer (`<.+?\/>`, per line): a token runs from a `<` to the FIRST `/>`
 * after it, so colour tags do not nest. `<yellow a <blue b />` is one yellow token whose text is
 * `a <blue b`, and the ` c />` after it is plain text. The preview renders exactly this, so the
 * editor tints exactly this (UI-FIXES-2B 7). Icons are separate: they stay symbols wherever they
 * sit (PRODUCT.md "icons stay symbols"), so they are found on their own, not through these tokens.
 */
const converterToken =
  /<(?:blue|green|purple|yellow|exotic|center|bold|pve|pvp|background) (?:(?:<arrow\/>)|[^<>])*? \/>|<.+?\/>/g;

export function* lineTokens(text: string, offset: number) {
  let lineFrom = offset;
  for (const line of text.split('\n')) {
    for (const match of line.matchAll(converterToken))
      yield { text: match[0], from: lineFrom + (match.index ?? 0) };
    lineFrom += line.length + 1;
  }
}

/**
 * Finds the links and titles whose text the editor can show alone. The parser reads `<link … />` up
 * to the first `/>` and drops it whole without a text and an address; one it reads differently from
 * the plain `text [address]` (another tag in the text, brackets inside the address) stays as code.
 */
export function findLinks(text: string, offset = 0): LinkRange[] {
  if (!/<(?:link|title) /.test(text)) return [];
  const found: LinkRange[] = [];
  // The parser lowers the arrow `<enhanced/>` first, so its `/>` never ends a link.
  const lowered = text.replaceAll(enhancedArrowMarkup, 'e'.repeat(enhancedArrowMarkup.length));
  for (const token of lineTokens(lowered, offset)) {
    const open = /^<(link|title) /.exec(token.text);
    const at = token.text.indexOf(' [');
    if (!open || at <= open[0].length || !token.text.endsWith('] />')) continue;
    const words = token.text.slice(open[0].length, at);
    const target = token.text.slice(at + ' ['.length, -'] />'.length);
    const read = markupTargetAndLabel(token.text);
    if (
      !words.trim() ||
      !target.trim() ||
      /<|\[|\/\/|\/\*/.test(words) ||
      /\/\*|(?:^|\s)\/\//.test(target) ||
      read.target !== target ||
      read.label !== token.text.slice(0, at)
    )
      continue;
    const targetFrom = token.from + at + ' ['.length;
    found.push({
      from: token.from,
      openTo: token.from + open[0].length,
      closeFrom: token.from + at,
      to: token.from + token.text.length,
      name: open[1],
      target: { from: targetFrom, to: targetFrom + target.length },
    });
  }
  return found;
}

/** The address and title name an insertion writes until the author fills them in. */
export const placeholderAddress = 'https://example.com';

/** The address as a web address, or null: only http and https links open. */
export function webAddress(address: string): string | null {
  if (!/^https?:\/\//i.test(address)) return null;
  try {
    return new URL(address).href;
  } catch {
    return null;
  }
}

/**
 * The address the preview links to for what stands between a link's brackets: a variable or a
 * formula in it replaced, as the parser does. `globals` holds the document's own variables too.
 */
export function resolveAddress(target: string, globals: MarkupGlobals): string {
  if (!/[#$]/.test(target)) return target.trim();
  try {
    const parsed = parseMarkup(`<link x [${target}] />`, { ...globals, titles: '' });
    return (parsed.lines[0]?.linesContent?.[0]?.link ?? target).trim();
  } catch {
    return target.trim();
  }
}

const unknownVariable = (address: string) => /^#\{?([a-zA-Z0-9]+)\}?$/.exec(address)?.[1];

/** Why a link's address does not work, or null. */
export function addressProblem(target: string, globals: MarkupGlobals): string | null {
  if (target.trim() === placeholderAddress) return 'This link has no address yet.';
  const address = resolveAddress(target, globals);
  if (webAddress(address)) return null;
  const variable = unknownVariable(address);
  return variable
    ? `There is no variable named ${variable}.`
    : 'This link needs a web address that starts with https://.';
}

/**
 * What a working address holds that validation warns about: a `#name` no variable has, which stays
 * as it is written (the `#gid=0` of a sheet's address). Null when there is none.
 */
export function addressNote(target: string, globals: MarkupGlobals): string | null {
  const address = resolveAddress(target, globals);
  for (const [, name] of target.matchAll(/#\{?([a-zA-Z0-9]+)\}?/g))
    if (new RegExp(`#\\{?${name}\\b`).test(address))
      return `There is no variable named ${name}, so #${name} stays in the address.`;
  return null;
}

/**
 * Links whose address opens nothing. Their address is hidden, so the editor says it on the text
 * (`onLinkText`); a missing title or variable is already a validation warning.
 */
export function linkIssues(text: string, globals: MarkupGlobals): ValidationIssue[] {
  if (!text.includes('<link ')) return [];
  let known: MarkupGlobals | undefined;
  const { comments } = markupCommentContext(text);
  return findLinks(text).flatMap(({ name, from, target }) => {
    if (name !== 'link' || comments.some((part) => part.from <= from && from < part.to)) return [];
    const own = text.match(/^var .+$/gm);
    known ??= own
      ? { ...globals, variables: [...own, globals.variables].filter(Boolean).join('\n') }
      : globals;
    const address = text.slice(target.from, target.to);
    const message = addressProblem(address, known);
    return message && !unknownVariable(resolveAddress(address, known))
      ? [{ severity: 'warning' as const, message, ...target }]
      : [];
  });
}

/**
 * Whether two versions of a text both have links or titles but not the same addresses and names. A
 * review of the change then shows their code: with the text alone both would look the same.
 */
export function linkTargetsDiffer(before: string, after: string): boolean {
  const [was, is] = [before, after].map((text) =>
    findLinks(text).map(({ name, target }) => `${name} ${text.slice(target.from, target.to)}`),
  );
  return was.length > 0 && is.length > 0 && was.join('\n') !== is.join('\n');
}

/**
 * Where issues are marked. One about a link or title, or inside its hidden address, is also marked
 * on the text (`mark: 'text'`), where the author sees it; the code keeps its own mark for the views
 * that show it (`mark: 'code'`).
 */
export function markedIssues<T extends { from: number; to: number }>(
  text: string,
  issues: readonly T[],
): (T & { mark?: 'text' | 'code' })[] {
  if (!issues.length || !/<(?:link|title) /.test(text)) return [...issues];
  const links = findLinks(text);
  return issues.flatMap((issue) => {
    const link = links.find(
      ({ from, closeFrom, to }) =>
        issue.to <= to && (issue.from > closeFrom || (issue.from === from && issue.to === to)),
    );
    return link
      ? [
          { ...issue, mark: 'code' as const },
          { ...issue, mark: 'text' as const, from: link.openTo, to: link.closeFrom },
        ]
      : [issue];
  });
}
