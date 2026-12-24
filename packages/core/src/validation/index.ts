import { resolveAlias, type Aliases } from '../aliases.js';
import { languages, type Lang } from '../languages.js';
import {
  baseEnhancedMessage,
  unfinishedBaseEnhanced,
  markupCommentContext,
  describeGlobalClash,
  findGlobalNameClashes,
  globalTitlesHash,
  globalVariablesHash,
  markupDefinitions,
  parseMarkup,
  showcaseTooltipHash,
} from '../markup/index.js';
import {
  markupVariableReferences,
  prepareMarkup,
  removeMarkupComments,
} from '../markup/prepare.js';
import {
  enhancedArrowMarkup,
  isHolderName,
  lowerDelimitedMarkup,
  mergedVariable,
  reservedNameMessage,
  reservedNames,
  variableReferences,
} from '../markup/braces.js';
import { extractVariables } from '../markup/syntax.js';
import type { MarkupGlobals } from '../markup/types.js';
import type { Tooltip } from '../schemas.js';
import { glyphWarnings } from './glyphs.js';
import { retiredWarnings } from './retired.js';
import { gluedNumberIssues, numberTokenIssues, validateNumberTooltip } from './numbers.js';

export interface ValidationIssue {
  severity: 'error' | 'warning';
  message: string;
  from: number;
  to: number;
  /**
   * Set for issues the editor draws or fixes in its own way: retired markup, a plain variable
   * that merges with the text after it (`#dx` with only `var d`; the fix is `fix`), and a
   * variable whose value also replaces the start of a longer name used after it. Structural
   * glued-number errors block saves even in unchanged languages.
   */
  code?: 'retired' | 'merged-variable' | 'variable-prefix' | 'glued-number';
  /** The one-click replacement for `from`..`to` (merged variables). */
  fix?: string;
}

export interface TooltipValidationIssue extends ValidationIssue {
  hash: number;
  lang: Lang;
}

export const emptyEnglishMessage = 'English text must not be empty.';
export const clearedEnglishMessage =
  'Saving this clears the tooltip. Publishing it removes it from the published files.';
/** `clears`: emptying this English is allowed, with a warning. */
export type RequireEnglish = boolean | 'clears';

export interface ValidationReads {
  lang: Lang;
  /** Actual catalogue keys, including missing targets, with aliases resolved. */
  imports: ReadonlyMap<string, number>;
  /** Actual variable lookups, including missing names and local/global clash checks. */
  variables: ReadonlySet<string>;
}

/** The import catalogue, and what is read from it. */
function observeImports(globals: MarkupGlobals, aliases: Aliases) {
  const reads = new Map<string, number>();
  const catalog = new Proxy(globals.imports ?? {}, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof key === 'string') {
        const hash = key === 'global' ? 1 : Number(key);
        if (Number.isInteger(hash)) reads.set(key, resolveAlias(hash, aliases));
      }
      return value;
    },
  });
  return { catalog, reads };
}

/** The imports `validateTextWithReads` reads, from the same two steps, without its warnings. */
export function markupImportReads(
  text: string,
  globals: MarkupGlobals,
  aliases: Aliases,
): ValidationReads['imports'] {
  const { catalog, reads } = observeImports(globals, aliases);
  const observed = { ...globals, imports: catalog };
  parseMarkup(text, observed);
  prepareMarkup(text, observed, []);
  return reads;
}

/** Observe the real validator, including title preparation and mid-line import splices. */
export function validateTextWithReads(
  text: string,
  lang: Lang,
  globals: MarkupGlobals,
  requireEnglish: boolean,
  selfHash: number,
  aliases: Aliases,
): { issues: ValidationIssue[]; reads: ValidationReads } {
  const variables = new Set<string>();
  const { catalog, reads: imports } = observeImports(globals, aliases);
  const issues = validateText(
    text,
    lang,
    { ...globals, imports: catalog, onVariable: (name) => variables.add(name) },
    requireEnglish,
    selfHash,
  );
  return { issues, reads: { lang, imports, variables } };
}

export function validateText(
  text: string,
  lang: Lang,
  globals: MarkupGlobals = { variables: '', titles: '' },
  requireEnglish: RequireEnglish = true,
  /** The tooltip being validated: the global documents themselves define the globals. */
  selfHash?: number,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  issues.push(...gluedNumberIssues(text));
  issues.push(...numberTokenIssues(text, lang, selfHash));
  function add(severity: ValidationIssue['severity'], message: string, token?: string) {
    const from = token ? Math.max(0, text.indexOf(token)) : 0;
    const to = Math.min(text.length, from + (token?.length ?? text.length));
    if (!issues.some((issue) => issue.message === message)) {
      issues.push({ severity, message, from, to });
    }
  }
  if (requireEnglish && lang === 'en' && !text.trim()) {
    if (requireEnglish === 'clears') add('warning', clearedEnglishMessage);
    else add('error', emptyEnglishMessage);
  }
  let names: Record<string, string> | undefined;
  /** Names a reference can resolve to here: this text's own and the global variables. */
  const defined = (name: string) => {
    names ??= { ...extractVariables(text), ...extractVariables(globals.variables) };
    return Object.hasOwn(names, name);
  };
  for (const diagnostic of parseMarkup(text, globals).diagnostics) {
    if (diagnostic.message === baseEnhancedMessage && text.includes('{{')) {
      if (issues.some((issue) => issue.message === baseEnhancedMessage)) continue;
      const context = markupCommentContext(text);
      const unfinished = unfinishedBaseEnhanced(context.text);
      if (unfinished.length) {
        for (const issue of unfinished)
          issues.push({
            severity: 'error',
            message: baseEnhancedMessage,
            from: context.offsets[issue.from],
            to: context.offsets[issue.to - 1] + 1,
          });
        continue;
      }
    }
    const unknown = diagnostic.message.match(/^Unknown variable #([a-zA-Z0-9]+)\.$/)?.[1];
    if (unknown !== undefined) {
      // Generated by lowering (braces.ts); its own reference is the one reported.
      if (isHolderName(unknown)) continue;
      const references = variableReferences(text);
      // `#{q}x` with q undefined reads as `#qx` once its letters are back (braces.ts): the
      // braced reference is the one to report.
      const braced = references.find(
        (ref) =>
          ref.braced &&
          unknown.startsWith(ref.name) &&
          text.startsWith(unknown.slice(ref.name.length), ref.to),
      );
      const reference =
        references.find((ref) => ref.name === unknown && !ref.braced) ??
        references.find((ref) => ref.name === unknown) ??
        braced;
      if (reference?.braced && reference.name !== unknown) {
        const message = `Unknown variable #${reference.name}.`;
        if (!issues.some((issue) => issue.message === message))
          issues.push({
            severity: diagnostic.severity,
            message,
            from: reference.from,
            to: reference.to,
          });
        continue;
      }
      // A plain reference with a defined prefix is the merge warning, added below for every such
      // reference (the converter does not report it once the prefix is used elsewhere).
      if (reference && !reference.braced && mergedVariable(unknown, defined)) continue;
      if (reference) {
        if (!issues.some((issue) => issue.message === diagnostic.message))
          issues.push({
            severity: diagnostic.severity,
            message: diagnostic.message,
            from: reference.from,
            to: reference.to,
          });
        continue;
      }
    }
    add(diagnostic.severity, diagnostic.message, unknown === undefined ? undefined : `#${unknown}`);
  }
  issues.push(
    ...variableNameIssues(
      text,
      defined,
      [text, globals.variables, globals.titles].some((source) => source.includes('{{')),
    ),
  );
  for (const reserved of reservedNames(text)) {
    const message = reservedNameMessage(reserved.name);
    if (!issues.some((issue) => issue.message === message))
      issues.push({ severity: 'error', message, from: reserved.from, to: reserved.to });
  }
  if (selfHash !== globalVariablesHash && selfHash !== globalTitlesHash) {
    // The exporter lets a global silently win over a local definition of the same name.
    for (const clash of findGlobalNameClashes(text, globals)) {
      issues.push({
        severity: 'error',
        message: describeGlobalClash(clash),
        from: clash.from,
        to: clash.to,
      });
    }
  }
  const prepared = prepareMarkup(text, globals, []);
  for (const match of prepared.text.matchAll(/<title [^>\n]*?\[([^\]\n]+)\] \/>/g)) {
    if (!(match[1] in prepared.titles)) {
      add('warning', `Unknown title "${match[1]}".`, match[0]);
    }
  }
  return [
    ...issues,
    ...glyphWarnings(text).map(({ from, to, message }) => ({
      severity: 'warning' as const,
      from,
      to,
      message,
    })),
    // Retired markup still renders; the warning asks the author to fix it (blocks saving later).
    ...retiredWarnings(text).map(({ from, to, message }) => ({
      severity: 'warning' as const,
      from,
      to,
      message,
      code: 'retired' as const,
    })),
  ];
}

/**
 * Variable names the converter reads differently from what the author wrote:
 * - a plain `#dx` where only `d` is defined merges with the text after it (fix: `#{d}x`);
 * - the converter replaces each referenced name everywhere, in first-use order (prepare.ts), so a
 *   defined `#d` used before `#dx` also replaces the start of `#dx` ("1x"), and a defined name
 *   starting a holder that braces generate (braces.ts) garbles that holder. Documents with
 *   `{{base}{enhanced}}` pairs (`native`) resolve each reference on its own, without that.
 */
function variableNameIssues(
  text: string,
  defined: (name: string) => boolean,
  native: boolean,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const push = (issue: ValidationIssue) => {
    if (!issues.some((other) => other.message === issue.message)) issues.push(issue);
  };
  const { comments } = markupCommentContext(text);
  const references = variableReferences(text).filter(
    (ref) => !comments.some((range) => ref.from >= range.from && ref.from < range.to),
  );
  for (const ref of references) {
    if (ref.braced || defined(ref.name) || isHolderName(ref.name)) continue;
    const merged = mergedVariable(ref.name, defined);
    if (merged === undefined) continue;
    const rest = ref.name.slice(merged.length);
    const fix = merged === 'e' ? `${enhancedArrowMarkup}${rest}` : `#{${merged}}${rest}`;
    push({
      severity: 'warning',
      message:
        merged === 'e'
          ? `The enhanced arrow #e merges with the text after it: write ${fix}.`
          : `Variable #${merged} merges with the text after it: write ${fix}.`,
      from: ref.from,
      to: ref.to,
      code: 'merged-variable',
      fix,
    });
  }
  if (native) return issues;
  const order = [
    ...new Set(
      markupVariableReferences(removeMarkupComments(lowerDelimitedMarkup(text))).map((name) =>
        name.slice(1),
      ),
    ),
  ];
  const at = (name: string) => references.find((ref) => ref.name === name);
  for (const [index, earlier] of order.entries()) {
    if (!defined(earlier)) continue;
    for (const later of order.slice(index + 1)) {
      if (later.length <= earlier.length || !later.startsWith(earlier)) continue;
      const holder = isHolderName(later);
      if (!holder && !defined(later)) continue; // the merge warning above
      const range = (holder ? at(earlier) : at(later)) ?? { from: 0, to: 0 };
      push({
        severity: 'warning',
        message: holder
          ? `Variable #${earlier} clashes with the names braces generate (Zb…): rename #${earlier}.`
          : `#${earlier} is used before #${later}, so its value also replaces the start of #${later}: rename one of them.`,
        from: range.from,
        to: range.to,
        code: 'variable-prefix',
      });
    }
  }
  return issues;
}

/**
 * Validates every language of a tooltip. With `base` (the saved tooltip this one replaces, or
 * null for a new tooltip), an error in a language whose text this change does not edit is listed
 * as a warning, and an empty unwritten English text is not reported at all (a link-only or
 * metadata-only change leaves it alone). The optional save context records the real validator's
 * reads and says which inputs this save changes: such an error stays an error, with the
 * reason added to its message, because the save may have caused it. Without `base`, every
 * language counts as edited. Structural glued-number errors always remain errors.
 */
export function validateTooltip(
  tooltip: Tooltip,
  globalsFor: (lang: Lang) => MarkupGlobals,
  base?: Tooltip | null,
  context?: { aliases: Aliases; affectedBy(reads: ValidationReads): string | undefined },
): TooltipValidationIssue[] {
  const languages = new Set<Lang>(['en', ...(Object.keys(tooltip.text) as Lang[])]);
  // Reserved global documents are declaration libraries, not English descriptions.
  const requireEnglish = tooltip.hash > 3;
  const numberIssues = validateNumberTooltip(tooltip);
  return [...languages].flatMap((lang) => {
    const text = tooltip.text[lang]?.text ?? '';
    const edited = !base || (base.text[lang]?.text ?? '') !== text;
    const globals = globalsFor(lang);
    const recorded = context
      ? validateTextWithReads(
          text,
          lang,
          globals,
          requireEnglish && edited,
          tooltip.hash,
          context.aliases,
        )
      : undefined;
    const textIssues =
      recorded?.issues ?? validateText(text, lang, globals, requireEnglish && edited, tooltip.hash);
    const issues = [
      ...textIssues,
      ...numberIssues
        .filter((issue) => issue.lang === lang)
        .filter(
          (issue) =>
            !textIssues.some(
              (other) => other.message === issue.message && other.from === issue.from,
            ),
        ),
    ];
    const uses =
      !edited && issues.some((issue) => issue.severity === 'error')
        ? recorded && context?.affectedBy(recorded.reads)
        : undefined;
    return issues.map((issue) => {
      const blocked =
        edited ||
        issue.code === 'glued-number' ||
        issue.severity === 'warning' ||
        uses !== undefined;
      return {
        ...issue,
        ...(uses !== undefined && issue.severity === 'error'
          ? {
              message: `${issue.message} This text uses ${uses}, which this save changes. Fix the text or its dependency before saving.`,
            }
          : {}),
        severity: blocked ? issue.severity : ('warning' as const),
        hash: tooltip.hash,
        lang,
      };
    });
  });
}

const maxListedTooltips = 8;

/**
 * Creating or renaming a global is only allowed if no tooltip defines the same name locally in
 * that language. Only names this change adds are checked, so a global that already clashes stays
 * editable. A clashing tooltip is blocked from saving only when its own text is edited or this
 * change causes the clash (see validateTooltip); an untouched clashing tooltip only warns.
 */
export function validateGlobalAdditions(
  change: { base: Tooltip | null; next: Tooltip },
  tooltips: Readonly<Record<string, Tooltip>>,
): TooltipValidationIssue[] {
  const hash = change.next.hash;
  if (hash !== globalVariablesHash && hash !== globalTitlesHash) return [];
  const kind = hash === globalVariablesHash ? 'variable' : 'title';
  const issues: TooltipValidationIssue[] = [];
  for (const lang of languages) {
    const text = change.next.text[lang]?.text;
    if (!text) continue;
    const before = new Set(
      markupDefinitions(change.base?.text[lang]?.text ?? '')
        .filter((definition) => definition.kind === kind)
        .map((definition) => definition.name),
    );
    const added = new Map(
      markupDefinitions(text)
        .filter((definition) => definition.kind === kind && !before.has(definition.name))
        .map((definition) => [definition.name, definition]),
    );
    if (!added.size) continue;
    const users = new Map<string, number[]>();
    for (const tooltip of Object.values(tooltips)) {
      if (
        tooltip.hash === globalVariablesHash ||
        tooltip.hash === globalTitlesHash ||
        tooltip.hash === showcaseTooltipHash
      )
        continue;
      const other = tooltip.text[lang]?.text;
      if (!other) continue;
      for (const definition of markupDefinitions(other)) {
        if (definition.kind !== kind || !added.has(definition.name)) continue;
        const list = users.get(definition.name) ?? [];
        if (!list.includes(tooltip.hash)) list.push(tooltip.hash);
        users.set(definition.name, list);
      }
    }
    for (const [name, hashes] of users) {
      const listed = hashes.slice(0, maxListedTooltips).join(', ');
      const more =
        hashes.length > maxListedTooltips ? ` and ${hashes.length - maxListedTooltips} more` : '';
      const plural = hashes.length === 1 ? '' : 's';
      const target = added.get(name)!;
      issues.push({
        severity: 'error',
        message: `${kind === 'variable' ? `#${name}` : `Title "${name}"`} is already defined locally in tooltip${plural} ${listed}${more} — rename ${plural ? 'them' : 'it'} before adding this global.`,
        from: target.from,
        to: target.to,
        hash,
        lang,
      });
    }
  }
  return issues;
}
