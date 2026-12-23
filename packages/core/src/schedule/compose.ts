import { ignoreCopyTimes } from '../compendium/copyTime.js';
import { merge3 } from '../merge3.js';
import { reconcileScheduledNumbers } from './activate.js';
import { validateNumberTooltip } from '../validation/numbers.js';
import { tooltipSchema, type Tooltip } from '../schemas.js';
import { boundTranslationSources } from './stamps.js';
import { changedFields, fieldValue, sameFieldValue, withField } from './fields.js';

export interface ComposeInput {
  hash: number;
  /** The member's base (null: the batch creates the tooltip). */
  base: Tooltip | null;
  proposed: Tooltip;
  /** live/tooltips/<hash>.json at S, if present; ignored without a pushed entry. */
  snapshot: Tooltip | null;
  /** Whether pushed.json has an entry for the hash at S. */
  pushed: boolean;
}

export type ComposeResult =
  /**
   * C1-C2: the published snapshot with every batch-changed field taken from the proposal, except
   * `associated` (non-null base), which merges the batch's association edits into the snapshot
   * the same way activation merges them into current.
   * `unpublished`: changed fields whose base (current saved at add or rebase) differed from the
   * snapshot, so the batch value also carries saved-but-unpublished work on that field, or
   * reverts a field live moved past base. P3 shows them to the approver; whether P4 refuses
   * them is root's call (see README). `associated` appears only with a null base.
   */
  | { status: 'overlay'; tooltip: Tooltip; changed: string[]; unpublished: string[] }
  /** C4: not published (no pushed entry): the whole proposal publishes. */
  | { status: 'whole'; tooltip: Tooltip; changed: string[] }
  /** C3: pushed without a snapshot, or the proposal conflicts with the published snapshot. */
  | { status: 'stale'; reason: string };

/** Merge base → proposed onto the published snapshot, preserving independent changes. */
function mergeAssociations(base: Tooltip, onto: Tooltip, proposed: Tooltip) {
  const only = (tooltip: Tooltip): Tooltip => ({
    hash: tooltip.hash,
    text: {},
    associated: tooltip.associated,
  });
  return merge3(only(base), only(onto), only(proposed));
}

export const missingSnapshotReason = 'No published snapshot; publish it manually first or rebase';

/**
 * What a batch publishes for one member (spec "Composition", I3). Never reads current saved
 * data: unrelated saved-but-unpublished work on the tooltip stays out of live.
 * The publisher defers source bounding until it has selected the final English stamps.
 */
export function compose(input: ComposeInput, boundSources = true): ComposeResult {
  return composeParsed(
    {
      ...input,
      base: input.base && tooltipSchema.parse(input.base),
      proposed: tooltipSchema.parse(input.proposed),
      snapshot: input.snapshot && tooltipSchema.parse(input.snapshot),
    },
    boundSources,
  );
}

/** Same composition for inputs already checked by tooltipSchema at the request's head. */
export function composeParsed(input: ComposeInput, boundSources = true): ComposeResult {
  const { hash, base, proposed, pushed } = input;
  // Without a publish marker the file is no published text: a member removed from an alias group
  // loses its marker, and its old snapshot still holds the text from before the grouping.
  const snapshot = pushed ? input.snapshot : null;
  for (const tooltip of [base, proposed, input.snapshot])
    if (tooltip && tooltip.hash !== hash)
      throw new Error(`Tooltip does not belong to member ${hash}`);
  const changed = changedFields(base, proposed);
  let tooltip = proposed;
  let unpublished: string[] = [];
  if (snapshot) {
    tooltip = snapshot;
    // As in activation: a Compendium copy that is new only in its time is no change, so it never
    // replaces a link published since and is not unpublished work.
    const sides = base ? ignoreCopyTimes(base, snapshot, proposed) : { base, next: proposed };
    const written = changedFields(sides.base, sides.next);
    for (const field of written) {
      if (field === 'associated' && base) {
        const result = mergeAssociations(base, snapshot, proposed);
        if (!result.ok)
          return {
            status: 'stale',
            reason: `Tooltip ${hash} has conflicting association edits. Rebase the batch.`,
          };
        tooltip = { ...tooltip, associated: result.merged.associated };
      } else tooltip = withField(tooltip, sides.next, field);
    }
    unpublished = written.filter(
      (field) =>
        !(field === 'associated' && base) &&
        !sameFieldValue(
          field,
          sides.base ? fieldValue(sides.base, field) : undefined,
          fieldValue(snapshot, field),
        ),
    );
  } else if (pushed) return { status: 'stale', reason: missingSnapshotReason };
  // Composition uses the published source; activation separately reconciles against current.
  // Never let a proposal's cached map renumber the snapshot's translations.
  const head = snapshot ?? base;
  const transfer = reconcileScheduledNumbers(base, head, proposed, tooltip);
  if (!transfer.ok) return { status: 'stale', reason: transfer.reason };
  tooltip = transfer.tooltip;
  const issue = validateNumberTooltip(tooltip, head)[0];
  if (issue)
    return { status: 'stale', reason: `Tooltip ${hash} (${issue.lang}): ${issue.message}` };
  tooltip = boundSources
    ? boundTranslationSources(tooltipSchema.parse(tooltip))
    : tooltipSchema.parse(tooltip);
  if (snapshot) return { status: 'overlay', tooltip, changed, unpublished };
  return {
    status: 'whole',
    tooltip,
    changed,
  };
}
