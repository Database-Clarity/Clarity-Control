import { InlineAlert } from '../../ui/InlineAlert';
import { plainError } from '../../services/httpError';
import { useMarksStore } from './store';

export function MarkSyncFailure() {
  const failure = useMarksStore((state) => state.syncFailure);
  if (!failure) return null;
  return (
    <InlineAlert
      retryLabel="Retry mark changes"
      onRetry={() => useMarksStore.getState().retry()}
      action={
        <button type="button" onClick={() => useMarksStore.getState().discard()}>
          Discard changes
        </button>
      }
    >
      {failure.edits.length === 1 ? 'A mark change' : `${failure.edits.length} mark changes`} could
      not sync. {plainError(failure.message)}
    </InlineAlert>
  );
}
