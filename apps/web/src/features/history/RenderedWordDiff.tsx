import type { Lang } from '@clarity/core';
import { DiffView } from './DiffView';

export { Body, diffGlobals } from './DiffView';

/** The rendered diff of one text, for surfaces that own their Raw switch (Archive, Globals). */
export function RenderedWordDiff({
  before,
  after,
  lang,
  hash,
  working = false,
  beforeLabel,
  afterLabel,
}: {
  before: string;
  after: string;
  lang: Lang;
  hash: number;
  working?: boolean;
  /** Kept for callers; wide containers always compare side by side now. */
  responsive?: boolean;
  beforeLabel?: string;
  afterLabel?: string;
}) {
  return (
    <DiffView
      before={before}
      after={after}
      lang={lang}
      hash={hash}
      mode="rendered"
      toggle={false}
      beforeLabel={beforeLabel ?? (working ? 'Saved' : 'Before')}
      afterLabel={afterLabel ?? (working ? 'Your edits, not saved' : 'After')}
    />
  );
}
