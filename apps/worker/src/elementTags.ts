import {
  enhancedArrowMarkup,
  findElementTags,
  hasDelimitedMarkup,
  hasExoticMarkup,
  reservedNameMessage,
  reservedNames,
  validateNumberTooltip,
  pinVersion,
  projectShowcase,
  showcaseTooltipHash,
  type Lang,
  type Tooltip,
} from '@clarity/core';
import publisherConfig from '../../../config/publisher.json';
import { HttpError } from './http.js';

const reservedMarker = /[\uE000\uE001]/;

/** The data-head file that names the installed publisher build and its version. */
export const publisherPinPath = '.publisher/PIN';
/** Why a request waits for the installed publisher: its PIN is older than `version`. */
export const olderPublisher = (version: number) =>
  `${publisherPinPath} is older than publisher version ${version}`;

function hasExoticText(tooltip: Tooltip): boolean {
  return Object.values(tooltip.text).some((entry) => entry && hasExoticMarkup(entry.text));
}

function hasNumberTokens(tooltip: Tooltip): boolean {
  return Object.values(tooltip.text).some((entry) => entry?.text.includes('#{='));
}

function hasArrowSymbol(tooltip: Tooltip): boolean {
  return Object.values(tooltip.text).some((entry) => entry?.text.includes('<arrow/>'));
}

/**
 * Which exporter is live. While the publisher switch is off, the live export is this Worker's own
 * push-live, built from the same core as these guards, so it lowers element-tagged text. Once it is
 * on, the publisher installed in the data branch exports, and only a build of publisher version 1
 * or later lowers. A getter, so the Worker tests can turn the switch on.
 */
export const exporter = {
  publisherEnabled: (): boolean => publisherConfig.enabled,
};

/** The first language of `tooltip` holding `#{name}` or `<enhanced/>`. */
function firstDelimited(tooltip: Tooltip) {
  for (const [lang, entry] of Object.entries(tooltip.text) as [Lang, { text: string }][]) {
    if (!hasDelimitedMarkup(entry.text)) continue;
    const text = /#\{[a-zA-Z0-9]+\}/.exec(entry.text)?.[0] ?? enhancedArrowMarkup;
    return { lang, text };
  }
  return undefined;
}

export function hasDelimitedText(tooltip: Tooltip): boolean {
  return firstDelimited(tooltip) !== undefined;
}

/** Whether the tooltip holds an authoring form an exporter has to lower (tags, `#{d}`, `<enhanced/>`). */
export function needsLowering(tooltip: Tooltip): boolean {
  return (
    hasTaggedText(tooltip) ||
    hasDelimitedText(tooltip) ||
    hasArrowSymbol(tooltip) ||
    hasNumberTokens(tooltip) ||
    hasExoticText(tooltip)
  );
}

/**
 * Server guard for `#{name}` and `<enhanced/>`: accepted whenever the ACTIVE exporter lowers them
 * (always while push-live exports; once the publisher is on, only publisher version 1 or later).
 * Unlowered, today's apps would print `#{d}` and drop the arrow.
 */
export function refuseUnlowerableDelimited(
  tooltip: Tooltip,
  lowers: boolean,
  action: string,
): void {
  refuseReservedNames(tooltip);
  if (lowers) return;
  const found = firstDelimited(tooltip);
  if (!found) return;
  throw new HttpError(
    422,
    `Tooltip ${tooltip.hash} (${found.lang}) contains "${found.text}", which can't be ${action}: the publisher installed in the data branch does not lower it yet (${olderPublisher(1)}). Write #name or #e for now.`,
  );
}

/**
 * Variable names starting like a brace holder (`Zb1w…`, core braces.ts) are refused whatever the
 * exporter: one would take a holder's place in every tooltip that writes `#{d}x`.
 */
export function refuseReservedNames(tooltip: Tooltip): void {
  for (const [lang, entry] of Object.entries(tooltip.text) as [Lang, { text: string }][]) {
    const [found] = reservedNames(entry.text);
    if (found)
      throw new HttpError(
        422,
        `Tooltip ${tooltip.hash} (${lang}): ${reservedNameMessage(found.name)}`,
      );
  }
}

/**
 * Consumer guards against one PIN value. The legacy path lowers tags and braces, but refuses arrows.
 */
export function refuseUnlowerable(
  tooltip: Tooltip,
  pin: { value: unknown } | undefined,
  action: string,
  head?: Tooltip | null,
): void {
  if (tooltip.hash === showcaseTooltipHash) {
    if (pinVersion(pin?.value) < 1)
      throw new HttpError(
        409,
        'Update the installed publisher before changing the Feature showcase.',
      );
    refuseReservedMarkers(tooltip);
    refuseReservedNames(tooltip);
    try {
      projectShowcase(tooltip);
    } catch (error) {
      throw new HttpError(422, error instanceof Error ? error.message : String(error));
    }
    return;
  }
  const issue = validateNumberTooltip(tooltip, head)[0];
  if (issue) throw new HttpError(422, `Tooltip ${tooltip.hash} (${issue.lang}): ${issue.message}`);
  const current = pinVersion(pin?.value) >= 1;
  if (exporter.publisherEnabled() && hasExoticText(tooltip) && !current)
    throw new HttpError(
      422,
      `Tooltip ${tooltip.hash} contains <exotic … />, which can't be ${action}: the publisher installed in the data branch does not lower it yet (${olderPublisher(1)}). Update the installed publisher first.`,
    );
  if (hasNumberTokens(tooltip) && (!exporter.publisherEnabled() || !current))
    throw new HttpError(
      422,
      `Tooltip ${tooltip.hash} contains number tokens, which can't be ${action}: an enabled publisher of version 1 or later is required.`,
    );
  if (hasArrowSymbol(tooltip) && (!exporter.publisherEnabled() || !current))
    throw new HttpError(
      422,
      `Tooltip ${tooltip.hash} contains <arrow/>, which can't be ${action}: an enabled publisher of version 1 or later is required.`,
    );
  refuseUnlowerableTags(tooltip, pin === undefined || current, action);
  refuseUnlowerableDelimited(tooltip, pin === undefined || current, action);
}

/**
 * After a merge, the translations of this save whose number tokens the newer English no longer has.
 * Their editor still sees the older English, so a refusal would name an error they cannot see: it
 * is a conflict, which brings them the newer English.
 */
export function replacedNumberFields(merged: Tooltip, head: Tooltip): string[] {
  if (merged.hash === showcaseTooltipHash) return [];
  const langs = validateNumberTooltip(merged, head)
    .map(({ lang }) => lang)
    .filter((lang) => lang !== 'en' && merged.text[lang]?.text !== head.text[lang]?.text);
  return [...new Set(langs)].map((lang) => `text.${lang}`);
}

/** The first language of `tooltip` holding a tagged span, with it. */
function firstTag(tooltip: Tooltip) {
  for (const [lang, entry] of Object.entries(tooltip.text) as [Lang, { text: string }][]) {
    const [tag] = findElementTags(entry.text);
    if (tag) return { lang, tag, text: entry.text.slice(tag.from, tag.to) };
  }
  return undefined;
}

export function hasTaggedText(tooltip: Tooltip): boolean {
  return firstTag(tooltip) !== undefined;
}

/** Authored U+E000/U+E001 are always refused: the preview reserves them for tagged text. */
export function refuseReservedMarkers(tooltip: Tooltip): void {
  for (const [lang, entry] of Object.entries(tooltip.text) as [Lang, { text: string }][]) {
    if (reservedMarker.test(entry.text))
      throw new HttpError(
        422,
        `Tooltip ${tooltip.hash} (${lang}) contains the private-use character U+E000 or U+E001, which the preview reserves for element-tagged text; remove it.`,
      );
  }
}

/**
 * Server guard (concept B): element-tagged text (`<solar Scorch />`) is refused only while the
 * ACTIVE exporter cannot lower it to today's `<solar/>Scorch`; unlowered, today's apps would show
 * only the icon and drop the text. `lowers` is that exporter's answer (see `exporter`). Checked on
 * the merged tooltip, so a tag in any language counts, including one already at the head.
 */
export function refuseUnlowerableTags(tooltip: Tooltip, lowers: boolean, action: string): void {
  refuseReservedMarkers(tooltip);
  if (lowers) return;
  const found = firstTag(tooltip);
  if (!found) return;
  throw new HttpError(
    422,
    `Tooltip ${tooltip.hash} (${found.lang}) contains element-tagged text "${found.text}", which can't be ${action}: the publisher installed in the data branch does not lower it yet (${olderPublisher(1)}). Write "<${found.tag.element}/>${found.tag.text}" for now.`,
  );
}

/**
 * Refuse unsupported syntax in the direct export. The LIVE write separately checks the engine
 * capability for native enhanced symbols.
 */
export function refuseTaggedEntries(entries: Record<string, unknown>): void {
  const strings = (value: unknown): string[] =>
    typeof value === 'string'
      ? [value]
      : value && typeof value === 'object'
        ? Object.values(value).flatMap(strings)
        : [];
  for (const [hash, entry] of Object.entries(entries)) {
    if (strings(entry).some((text) => reservedMarker.test(text) || findElementTags(text).length))
      throw new HttpError(422, `The export of tooltip ${hash} still holds element-tagged text`);
    if (strings(entry).some((text) => text.includes('<arrow/>')))
      throw new HttpError(
        422,
        `The legacy export of tooltip ${hash} still holds <arrow/>; use the enabled publisher`,
      );
    if (strings(entry).some((text) => /#\{[a-zA-Z0-9]+\}/.test(text)))
      throw new HttpError(422, `The export of tooltip ${hash} still holds #{name}`);
  }
}
