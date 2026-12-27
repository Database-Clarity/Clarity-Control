import { useEffect, useState } from 'react';
import type { CompendiumData } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import type { ReviewProposal } from './rapidReview';
import { matchingSession, peekMatchingSession } from './matchingSession';
const emptyProposals = new Map<number, ReviewProposal>();
// Matching runs off the UI thread; drafts and local decisions do not restart it.
export function useProposals(editor: EditorData, source: CompendiumData) {
  const [result, setResult] = useState<{
    editor: EditorData;
    source: CompendiumData;
    proposals: Map<number, ReviewProposal>;
    error?: string;
  }>();
  const cached = peekMatchingSession(editor, source)?.currentProposals;
  // The session gets its proposals between renders, and React must hear of it: it drops a render
  // in which no state changed but keeps its effect dependencies, and the effect below finds an
  // answer there that its own render has not seen.
  const [heard, setHeard] = useState(cached);
  if (heard !== cached) setHeard(cached);
  useEffect(() => {
    const ready = peekMatchingSession(editor, source)?.currentProposals;
    if (ready) {
      setHeard(ready);
      return;
    }
    let cancelled = false;
    void matchingSession(editor, source)
      .proposals.then((proposals) => {
        if (!cancelled) setResult({ editor, source, proposals });
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setResult({
            editor,
            source,
            proposals: new Map(),
            error: error instanceof Error ? error.message : String(error),
          });
      });
    return () => {
      cancelled = true;
    };
  }, [editor, source]);
  const current = result?.editor === editor && result?.source === source ? result : undefined;
  return {
    proposals: current?.proposals ?? cached ?? emptyProposals,
    loading: !current && !cached,
    error: current?.error,
  };
}
