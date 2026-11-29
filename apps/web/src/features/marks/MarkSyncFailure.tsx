import { InlineAlert } from '../../ui/InlineAlert';
import { plainError } from '../../services/httpError';
import { useMarksStore } from './store';
import type { Lang } from '@clarity/core';
import type { User } from '../../services/api';
import { markTarget } from './optimistic';
import { describeMarkScope, markTypeVisible } from './scope';

export function MarkSyncFailure({
  entry,
}: {
  entry?: { hash: number; role?: User['role']; lang: Lang };
}) {
  const failure = useMarksStore((state) => state.syncFailure);
  const marks = useMarksStore((state) => state.marks);
  const ready = useMarksStore((state) => state.ready);
  const head = failure?.edits[0];
  if (!failure || !head) return null;
  const { change } = head;
  const target = marks.types.find(
    (type) => type.id === ('hash' in change ? change.type : change.id),
  );
  const canReview =
    !!target &&
    ('hash' in change
      ? entry?.hash === change.hash && markTypeVisible(target, entry.role, entry.lang)
      : !entry);
  const reviewed =
    head.needsReview && canReview && ready && markTarget(marks, change) === head.expected;
  return (
    <InlineAlert
      retryLabel="Retry mark changes"
      onRetry={
        head.needsReview && !reviewed ? undefined : () => useMarksStore.getState().retry(head)
      }
      action={
        <button type="button" onClick={() => useMarksStore.getState().discard()}>
          Discard changes
        </button>
      }
    >
      {failure.edits.length === 1 ? 'A mark change' : `${failure.edits.length} mark changes`} could
      not sync. {plainError(failure.message)}
      {head.needsReview &&
        !canReview &&
        ('hash' in change
          ? ` Open entry ${change.hash} in a view that shows this mark to review the change.`
          : ' Review the change under Mark types in Management.')}
      {head.needsReview && canReview && !reviewed && ' Reload marks to see the latest value.'}
      {head.needsReview &&
        reviewed &&
        !entry &&
        target &&
        ` Current type: ${target.label} (${target.colour}). ${describeMarkScope(target.scope)}`}
    </InlineAlert>
  );
}
