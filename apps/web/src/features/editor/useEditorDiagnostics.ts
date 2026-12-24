import { startTransition, useEffect, useMemo, useRef, useState } from 'react';
import { findRetiredMarkup, glyphWarnings, maskConflicts } from '@clarity/core';
import {
  computeDiagnostics,
  computeMissingTerms,
  type DiagnosticInput,
  type DiagnosticResult,
} from './diagnosticRequest';
import { hasDiagnosticWorker, requestDiagnostics } from './diagnosticWorker';
import { validateEditorText } from './diagnostics';
import { translationParity } from './parity';
import { blockEndIssues } from './blockEnd';
import { linkIssues } from './links';
import { numberVariableIssues } from './numbers/diagnostics';
import { restAfterTyping } from '../tooltip/typedDrafts';

const empty: DiagnosticResult = { issues: [], glyphs: [], retired: [], parity: [] };

export function useEditorDiagnostics(input: DiagnosticInput, active = true) {
  const { text, lang, globals, requireEnglish, selfHash, sourceText, sourceNumbers, termCheck } =
    input;
  const supported = hasDiagnosticWorker();
  const fallback = useMemo(
    () =>
      supported
        ? undefined
        : {
            issues: [
              ...validateEditorText(text, lang, globals, requireEnglish, selfHash),
              ...numberVariableIssues(text, sourceText, sourceNumbers, lang),
              ...linkIssues(maskConflicts(text), globals),
              ...blockEndIssues(maskConflicts(text)),
            ],
            glyphs: glyphWarnings(text),
            retired: findRetiredMarkup(maskConflicts(text)),
            parity:
              sourceText === undefined ? [] : translationParity(sourceText, maskConflicts(text)),
            missingTerms: computeMissingTerms({
              text,
              lang,
              globals,
              requireEnglish,
              selfHash,
              sourceText,
              termCheck,
            }),
          },
    [
      supported,
      text,
      lang,
      globals,
      requireEnglish,
      selfHash,
      sourceText,
      sourceNumbers,
      termCheck,
    ],
  );
  const [completed, setCompleted] = useState<{
    input: DiagnosticInput;
    result: DiagnosticResult;
  }>();
  const requestedDocument = useRef<{ lang: typeof lang; selfHash: typeof selfHash }>(undefined);
  useEffect(() => {
    if (!supported || !active) return;
    let current = true;
    const captured = {
      text,
      lang,
      globals,
      requireEnglish,
      selfHash,
      sourceText,
      sourceNumbers,
      termCheck,
    };
    const sameDocument =
      requestedDocument.current?.lang === lang && requestedDocument.current.selfHash === selfHash;
    // Snapshotting reachable imports parses markup too. Keep it out of render and
    // skip intermediate typing snapshots, while new documents start immediately.
    const timer = setTimeout(
      () => {
        requestedDocument.current = { lang, selfHash };
        void requestDiagnostics(captured).then(
          (result) => current && startTransition(() => setCompleted({ input: captured, result })),
          () =>
            current &&
            startTransition(() =>
              setCompleted({ input: captured, result: computeDiagnostics(captured) }),
            ),
        );
      },
      sameDocument ? restAfterTyping() : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [
    active,
    supported,
    text,
    lang,
    globals,
    requireEnglish,
    selfHash,
    sourceText,
    sourceNumbers,
    termCheck,
  ]);
  const pending =
    active &&
    supported &&
    (!completed ||
      completed.input.text !== text ||
      completed.input.lang !== lang ||
      completed.input.globals !== globals ||
      completed.input.requireEnglish !== requireEnglish ||
      completed.input.selfHash !== selfHash ||
      completed.input.sourceText !== sourceText ||
      completed.input.sourceNumbers !== sourceNumbers ||
      completed.input.termCheck !== termCheck);
  const sameDocument = completed?.input.lang === lang && completed?.input.selfHash === selfHash;
  return { ...(fallback ?? (sameDocument ? completed?.result : undefined) ?? empty), pending };
}
