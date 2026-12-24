import { useId, useLayoutEffect, useRef } from 'react';
import { snippetContentSchema } from '../../../../../packages/core/src/customSnippets';
import { focusOnOpen } from '../../ui/focus';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';
import styles from './Snippets.module.scss';

// The character count reads the same in every browser locale ("1,234 of 2,000").
const count = new Intl.NumberFormat('en');

export interface SnippetDraft {
  label: string;
  keywords: string;
  template: string;
}

export type SnippetErrors = Partial<Record<keyof SnippetDraft | 'form', string>>;

export const blankSnippet: SnippetDraft = { label: '', keywords: '', template: '' };
export const draftOf = (snippet: {
  label: string;
  keywords?: string;
  template: string;
}): SnippetDraft => ({
  label: snippet.label,
  keywords: snippet.keywords ?? '',
  template: snippet.template,
});
export const sameDraft = (a: SnippetDraft, b: SnippetDraft) =>
  a.label === b.label && a.keywords === b.keywords && a.template === b.template;

const changedMessage =
  'This snippet changed somewhere else. Your words are still in the form, and Save puts them in place of the current version:';
export const deletedMessage =
  'This snippet was deleted somewhere else. Your words are still in the form. Copy what you need before you close it.';

export interface SnippetNotice {
  text: string;
  kind: 'done' | 'conflict' | 'error';
  /** Refused from the open form: it shows there, by its buttons, instead of above the list. */
  inForm?: boolean;
}

/** What Reload found out about the open form: `current` is the version saved somewhere else. */
export interface ChangedSnippet {
  text: string;
  current?: SnippetDraft;
}

/**
 * An open form after Reload: `opened` is what it was filled in from, `current` the version saved
 * now. Typed words stay, so that only another press on Save replaces `current`; an untouched form
 * shows `current`. `changed` is what an earlier Reload found: it stays while that is still true.
 */
export function afterReload(
  opened: SnippetDraft,
  draft: SnippetDraft,
  current: SnippetDraft,
  changed: ChangedSnippet | null,
): { draft: SnippetDraft; changed: ChangedSnippet | null } {
  if (sameDraft(draft, opened)) return { draft: current, changed: null };
  return {
    draft,
    changed: sameDraft(current, draft)
      ? null
      : sameDraft(current, opened)
        ? changed
        : { text: changedMessage, current },
  };
}

/** What came of the last request; a conflict offers Reload. */
export function NoticeLine({ notice, onReload }: { notice: SnippetNotice; onReload(): void }) {
  return notice.kind === 'done' ? (
    <p className={styles.notice} role="status">
      {notice.text}
    </p>
  ) : (
    <InlineAlert retryLabel="Reload" onRetry={notice.kind === 'conflict' ? onReload : undefined}>
      {plainError(notice.text)}
    </InlineAlert>
  );
}

/** Beside the words of the open form, where the person decides between the two. */
export function ChangedNotice({ changed }: { changed: ChangedSnippet | null }) {
  if (!changed) return null;
  const { label, keywords, template } = changed.current ?? blankSnippet;
  return (
    <InlineAlert>
      {changed.text}
      <span className={styles.current}>
        {[label, keywords, template].filter(Boolean).map((text, index) => (
          <code key={index} className={styles.english}>
            {text}
          </code>
        ))}
      </span>
    </InlineAlert>
  );
}

/** An open form's edits in words, for the question before they are dropped; null: none. */
export function unsavedSnippet(
  editing: { label: string; keywords?: string; template: string } | 'new' | null,
  draft: SnippetDraft,
): string | null {
  if (!editing) return null;
  if (sameDraft(draft, editing === 'new' ? blankSnippet : draftOf(editing))) return null;
  return editing === 'new'
    ? 'unsaved changes to a new snippet'
    : `unsaved changes to the snippet “${editing.label}”`;
}

/** The shared validator's verdict on a draft, one message per field, by the field's name. */
export function snippetErrors(draft: SnippetDraft, takenLabels: readonly string[] = []) {
  const errors: SnippetErrors = {};
  const parsed = snippetContentSchema.safeParse({
    label: draft.label,
    template: draft.template,
    ...(draft.keywords.trim() ? { keywords: draft.keywords } : {}),
  });
  if (!parsed.success)
    for (const issue of parsed.error.issues) {
      const field = issue.path[0] as keyof SnippetDraft;
      errors[field] ??= issue.message;
    }
  const label = draft.label.trim().toLowerCase();
  if (!errors.label && takenLabels.some((taken) => taken.toLowerCase() === label))
    errors.label = 'Another snippet here already has this label';
  return errors;
}

/** A refused save, worded for the form: the Worker's own message, without the HTTP prefix. */
export function saveError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const body = /^API HTTP \d+: ([\s\S]*)$/.exec(message)?.[1] ?? message;
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === 'object' && 'error' in parsed)
      return String((parsed as { error: unknown }).error);
  } catch {
    // Plain text.
  }
  return body || 'The snippet could not be saved.';
}

/**
 * Label, keywords, and text of one snippet, each with its validation message under it. The text
 * is markup with optional fields written {{1:default}}.
 */
export function SnippetFields({
  draft,
  errors,
  onChange,
  disabled = false,
  textReadOnly = false,
  autoFocus = false,
  english,
}: {
  draft: SnippetDraft;
  errors: SnippetErrors;
  onChange(draft: SnippetDraft): void;
  disabled?: boolean;
  /** Save as snippet: the selected text is shown, not edited here. */
  textReadOnly?: boolean;
  /** Focus the label field when the form appears (Edit, New, the save dialog). */
  autoFocus?: boolean;
  /** Translating: the English beside each field. */
  english?: SnippetDraft;
}) {
  const id = useId();
  const labelField = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (autoFocus) focusOnOpen(labelField.current, labelField.current?.form);
    // Once, as the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const field = (
    name: keyof SnippetDraft,
    label: string,
    control: React.ReactNode,
    hint?: string,
  ) => (
    <div className={styles.field}>
      <label id={`${id}-${name}-name`} htmlFor={`${id}-${name}`}>
        {label}
      </label>
      {english && <code className={styles.english}>{english[name] || '—'}</code>}
      {control}
      {errors[name] ? (
        <p id={`${id}-${name}-error`} className={styles.error} role="alert">
          {errors[name]}
        </p>
      ) : (
        hint && <p className={styles.hintText}>{hint}</p>
      )}
    </div>
  );
  const described = (name: keyof SnippetDraft) =>
    errors[name]
      ? { 'aria-invalid': true, 'aria-describedby': `${id}-${name}-error` }
      : { 'aria-invalid': false };
  return (
    <div className={styles.fields}>
      {field(
        'label',
        'Label',
        <input
          id={`${id}-label`}
          value={draft.label}
          maxLength={40}
          disabled={disabled}
          ref={labelField}
          autoComplete="off"
          {...described('label')}
          onChange={(event) => onChange({ ...draft, label: event.target.value })}
        />,
      )}
      {field(
        'keywords',
        'Keywords',
        <input
          id={`${id}-keywords`}
          value={draft.keywords}
          maxLength={2000}
          disabled={disabled}
          autoComplete="off"
          placeholder="Optional words the menu filter also matches"
          {...described('keywords')}
          onChange={(event) => onChange({ ...draft, keywords: event.target.value })}
        />,
      )}
      {field(
        'template',
        'Text',
        textReadOnly ? (
          // The selected text, shown as it will be saved (it is edited later in Settings).
          <pre className={styles.selected} aria-labelledby={`${id}-template-name`}>
            {draft.template}
          </pre>
        ) : (
          <textarea
            id={`${id}-template`}
            className={styles.template}
            value={draft.template}
            maxLength={2000}
            disabled={disabled}
            spellCheck={false}
            {...described('template')}
            onChange={(event) => onChange({ ...draft, template: event.target.value })}
          />
        ),
        textReadOnly
          ? undefined
          : `${count.format(draft.template.length)} of 2,000 characters. Fields: {{1:default}}, caret end: {{0}}.`,
      )}
    </div>
  );
}
