import type { Tooltip } from './schemas.js';

/** Record the first accepted replacement of an English source in this timeline. */
export function appendEnglishSuccessor(
  successors: Record<string, string> | undefined,
  before: string | undefined,
  after: string | undefined,
  at: string | undefined,
): Record<string, string> | undefined {
  if (!at || !before || before === after || (successors && Object.hasOwn(successors, before)))
    return successors;
  return { ...successors, [before]: at };
}

/** Only the server's winning head can supply the ledger for an ordinary save. */
export function stampTooltipSuccessors(
  head: Tooltip | null,
  next: Tooltip,
  at?: string,
): Tooltip {
  const { englishSuccessors: _submitted, ...tooltip } = next;
  void _submitted;
  const englishSuccessors = appendEnglishSuccessor(
    head?.englishSuccessors,
    head?.text.en?.updatedAt,
    tooltip.text.en?.updatedAt,
    at,
  );
  return englishSuccessors ? { ...tooltip, englishSuccessors } : tooltip;
}
