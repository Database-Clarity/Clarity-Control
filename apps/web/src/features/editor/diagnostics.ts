import {
  maskConflicts,
  validateText,
  type Lang,
  type MarkupGlobals,
  type NumberMap,
  type RequireEnglish,
  type ValidationIssue,
} from '@clarity/core';
import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { hasDiagnosticWorker, requestDiagnostics } from './diagnosticWorker';
import { numberVariableIssues } from './numbers/diagnostics';

const validation = new WeakMap<MarkupGlobals, Map<string, ReturnType<typeof validateText>>>();
const importFreeValidation = new Map<string, ReturnType<typeof validateText>>();
let scannedDefinitions: { variables: string; titles: string; hasImports: boolean } | undefined;

export function hasImportDependencies(text: string, globals: MarkupGlobals): boolean {
  if (text.includes('import ')) return true;
  const { variables, titles } = globals;
  // A new draft creates a new import catalogue, but usually keeps the shared definitions.
  if (
    !scannedDefinitions ||
    scannedDefinitions.variables !== variables ||
    scannedDefinitions.titles !== titles
  ) {
    scannedDefinitions = {
      variables,
      titles,
      hasImports: variables.includes('import ') || titles.includes('import '),
    };
  }
  return scannedDefinitions.hasImports;
}
/** Status and decorations validate the same immutable globals snapshot during a render. */
export function validateEditorText(
  text: string,
  lang: Lang,
  globals: MarkupGlobals,
  requireEnglish: RequireEnglish = true,
  selfHash?: number,
) {
  const importFree = !hasImportDependencies(text, globals);
  let results = importFree ? importFreeValidation : validation.get(globals);
  if (!results) validation.set(globals, (results = new Map()));
  const key = JSON.stringify([
    lang,
    requireEnglish,
    selfHash,
    text,
    importFree ? [globals.variables, globals.titles, globals.type] : undefined,
  ]);
  let result = results.get(key);
  if (!result) {
    result = validateText(maskConflicts(text), lang, globals, requireEnglish, selfHash);
    if (results.size >= 16) results.delete(results.keys().next().value!);
    results.set(key, result);
  }
  return result;
}

const setDiagnostics = StateEffect.define<readonly ValidationIssue[]>();
const decorationsFor = (issues: readonly ValidationIssue[]) =>
  Decoration.set(
    issues
      .filter((issue) => issue.to > issue.from)
      .sort((a, b) => a.from - b.from || a.to - b.to)
      .map((issue) =>
        Decoration.mark({
          class: `clarity-validation-${issue.severity}${issue.code === 'retired' ? ' clarity-validation-retired' : ''}`,
          attributes: { title: `${issue.severity}: ${issue.message}` },
        }).range(issue.from, issue.to),
      ),
  );
const asyncDiagnostics = StateField.define({
  create: () => Decoration.none,
  update(value, transaction) {
    const mapped = value.map(transaction.changes);
    for (const effect of transaction.effects)
      if (effect.is(setDiagnostics)) return decorationsFor(effect.value);
    return mapped;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function validationDiagnostics(
  lang: Lang,
  globals: MarkupGlobals,
  requireEnglish: RequireEnglish = true,
  selfHash: () => number | undefined = () => undefined,
  sourceText: () => string | undefined = () => undefined,
  sourceNumbers: () => NumberMap | undefined = () => undefined,
) {
  if (!hasDiagnosticWorker())
    return EditorView.decorations.compute(['doc'], (state) =>
      decorationsFor([
        ...validateEditorText(state.doc.toString(), lang, globals, requireEnglish, selfHash()),
        ...numberVariableIssues(state.doc.toString(), sourceText(), sourceNumbers(), lang),
      ]),
    );
  return [
    asyncDiagnostics,
    ViewPlugin.fromClass(
      class {
        private alive = true;
        private revision = 0;
        private detachedResult = false;
        private timer: ReturnType<typeof setTimeout> | undefined;
        constructor(view: EditorView) {
          this.check(view, 0);
        }
        update(update: ViewUpdate) {
          if (
            update.docChanged ||
            update.transactions.some((tr) => tr.reconfigured) ||
            (this.detachedResult && update.view.dom.isConnected)
          )
            this.check(update.view);
        }
        check(view: EditorView, delay = 40) {
          clearTimeout(this.timer);
          const doc = view.state.doc;
          const revision = ++this.revision;
          const input = {
            text: doc.toString(),
            lang,
            globals,
            requireEnglish,
            selfHash: selfHash(),
            // The same input as the status bar's request (useEditorDiagnostics), so both share
            // one worker job per text.
            sourceText: sourceText(),
            sourceNumbers: sourceNumbers(),
          };
          const apply = (issues: readonly ValidationIssue[]) => {
            if (!this.alive || this.revision !== revision || view.state.doc !== doc) return;
            this.detachedResult = !view.dom.isConnected;
            if (!this.detachedResult) view.dispatch({ effects: setDiagnostics.of(issues) });
          };
          // Preparing the worker snapshot must not run inside CodeMirror's input
          // transaction. Cancel skipped edits before inspecting their imports.
          this.timer = setTimeout(() => {
            void requestDiagnostics(input).then(
              (result) => apply(result.issues),
              () => {
                if (this.alive && this.revision === revision && view.state.doc === doc)
                  apply(
                    validateEditorText(input.text, lang, globals, requireEnglish, input.selfHash),
                  );
              },
            );
          }, delay);
        }
        destroy() {
          this.alive = false;
          clearTimeout(this.timer);
        }
      },
    ),
  ];
}
