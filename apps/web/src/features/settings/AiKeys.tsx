import { Fragment, useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  addAiKey,
  aiKeyLimit,
  aiKindLabels,
  aiPresetOf,
  aiPresets,
  anthropicEffortOf,
  anthropicEfforts,
  deleteAiKey,
  effortLabels,
  listAiKeys,
  listAiModels,
  updateAiKey,
  type AiKey,
  type AiKeyEntry,
  type AiKind,
  type AiModel,
} from '../../services/ai/keys';
import { errorMessage } from '../../services/http';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';
import styles from '../snippets/Snippets.module.scss';
import own from './AiKeys.module.scss';

const readable = (entry: AiKeyEntry): entry is AiKey => !('unreadable' in entry);

/**
 * Settings → AI drafting (AI spec section 4): the person's own provider keys. A key is sent once,
 * stored encrypted with the account, and never shown again (only its last four characters).
 * Saving needs the confirmation that a monthly spend limit is set at the provider. Each key has
 * a label and a default model; the key and its host never change (delete and add again).
 */
export function AiKeys() {
  const [keys, setKeys] = useState<AiKeyEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<'new' | string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => {
    const controller = new AbortController();
    setLoadError(null);
    listAiKeys(controller.signal).then(setKeys, (cause: unknown) => {
      if (!controller.signal.aborted)
        setLoadError(`AI keys could not load: ${errorMessage(cause)}`);
    });
    return () => controller.abort();
  }, []);
  useEffect(reload, [reload]);

  async function run(action: () => Promise<void>, done: string) {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      await action();
      setNotice(done);
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const list = keys ?? [];
  const full = list.length >= aiKeyLimit;
  return (
    <div className={styles.manager}>
      <div className={styles.toolbar}>
        <span className={styles.count}>
          {keys ? `${list.length} of ${aiKeyLimit}${full ? ' · limit reached' : ''}` : ''}
        </span>
        <button
          type="button"
          disabled={busy || full || !keys || editing === 'new'}
          onClick={() => {
            setEditing('new');
            setNotice(null);
            setError(null);
          }}
        >
          Add key
        </button>
      </div>
      {notice && (
        <p className={styles.notice} role="status">
          {notice}
        </p>
      )}
      {error && <InlineAlert>{plainError(error)}</InlineAlert>}
      {editing === 'new' && (
        <NewKeyForm
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={async (input) => {
            const ok = await run(async () => {
              const key = await addAiKey(input);
              setKeys((current) => [...(current ?? []), key]);
            }, `Saved “${input.label}”.`);
            if (ok) setEditing(null);
          }}
        />
      )}
      {loadError ? (
        <InlineAlert onRetry={reload}>{plainError(loadError)}</InlineAlert>
      ) : !keys ? (
        <p className={styles.muted} role="status">
          Loading AI keys…
        </p>
      ) : !list.length ? (
        editing !== 'new' && <p className={styles.muted}>No AI keys yet. Add one with Add key.</p>
      ) : (
        <ul className={styles.list} aria-label="Your AI keys">
          {list.map((entry) => (
            <li key={entry.id} className={styles.row}>
              {readable(entry) && editing === entry.id ? (
                <EditKeyForm
                  entry={entry}
                  busy={busy}
                  onCancel={() => setEditing(null)}
                  onSave={async (change) => {
                    const ok = await run(async () => {
                      const key = await updateAiKey(entry.id, change);
                      setKeys((current) =>
                        (current ?? []).map((item) => (item.id === key.id ? key : item)),
                      );
                    }, `Updated “${change.label}”.`);
                    if (ok) setEditing(null);
                  }}
                />
              ) : (
                <>
                  <div className={styles.summary}>
                    <span className={styles.label}>
                      {readable(entry) ? entry.label : 'Unreadable key'}
                    </span>
                    <span className={`${styles.text} ${own.detail}`}>
                      {readable(entry)
                        ? [
                            aiKindLabels[entry.kind],
                            `…${entry.last4}`,
                            entry.kind === 'openai'
                              ? (aiPresetOf(entry)?.label ?? entry.baseUrl)
                              : '',
                            entry.defaultModel
                              ? `default ${entry.defaultModel}`
                              : 'no default model',
                          ]
                            .filter(Boolean)
                            .map((part, index) => (
                              <Fragment key={index}>
                                {index > 0 && ' · '}
                                <span className={index < 2 ? own.part : own.long}>{part}</span>
                              </Fragment>
                            ))
                        : 'Delete it and add the key again'}
                    </span>
                  </div>
                  {deleting === entry.id ? (
                    <div className={styles.rowActions} role="group" aria-label="Confirm delete">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await deleteAiKey(entry.id);
                            setKeys((current) =>
                              (current ?? []).filter((item) => item.id !== entry.id),
                            );
                            setDeleting(null);
                          }, 'Key deleted.')
                        }
                      >
                        Delete
                      </button>
                      <button type="button" disabled={busy} onClick={() => setDeleting(null)}>
                        Keep
                      </button>
                    </div>
                  ) : (
                    <div className={styles.rowActions}>
                      {readable(entry) && (
                        <button
                          type="button"
                          aria-label={`Edit ${entry.label}`}
                          disabled={busy || editing !== null}
                          onClick={() => {
                            setEditing(entry.id);
                            setNotice(null);
                            setError(null);
                          }}
                        >
                          Edit
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`Delete ${readable(entry) ? entry.label : 'unreadable key'}`}
                        disabled={busy}
                        onClick={() => {
                          setDeleting(entry.id);
                          setNotice(null);
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NewKeyForm({
  busy,
  onSave,
  onCancel,
}: {
  busy: boolean;
  onSave(input: {
    kind: AiKind;
    label: string;
    baseUrl?: string;
    key: string;
    defaultModel: string;
  }): Promise<void>;
  onCancel(): void;
}) {
  const [presetId, setPresetId] = useState(aiPresets[0]!.id);
  const preset = aiPresets.find((item) => item.id === presetId) ?? aiPresets[0]!;
  const custom = preset.id === 'custom';
  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [key, setKey] = useState('');
  const [limit, setLimit] = useState(false);
  const ready =
    label.trim() !== '' && key.trim() !== '' && limit && (!custom || baseUrl.trim() !== '');
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    void onSave({
      kind: preset.kind,
      label: label.trim(),
      ...(preset.kind === 'openai' ? { baseUrl: preset.baseUrl ?? baseUrl.trim() } : {}),
      key: key.trim(),
      defaultModel: '',
    });
  }
  return (
    <form className={`${styles.form} ${own.form}`} onSubmit={submit} aria-label="Add an AI key">
      <div className={styles.fields}>
        <label className={styles.field}>
          Provider
          <select value={presetId} onChange={(event) => setPresetId(event.target.value)}>
            {aiPresets.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          Label
          <input
            autoFocus
            maxLength={40}
            autoComplete="off"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
        </label>
        {custom && (
          <label className={styles.field}>
            Base URL
            <input
              type="url"
              maxLength={200}
              autoComplete="off"
              placeholder="https://openrouter.ai/api/v1"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </label>
        )}
        <label className={styles.field}>
          Key
          <input
            type="password"
            maxLength={512}
            autoComplete="off"
            spellCheck={false}
            value={key}
            onChange={(event) => setKey(event.target.value)}
          />
        </label>
      </div>
      <label className={own.tick}>
        <input
          type="checkbox"
          checked={limit}
          onChange={(event) => setLimit(event.target.checked)}
        />
        I set a monthly spend limit for this key at the provider.
      </label>
      <p className={styles.muted}>
        {preset.kind === 'openai' &&
          'OpenAI-style covers OpenAI, OpenRouter, OpenCode, and other hosts with the same chat API. '}
        The key is stored encrypted with your account and never shown again. To change its host,
        delete it and add it again.
      </p>
      <div className={styles.actions}>
        <button type="submit" data-primary disabled={busy || !ready}>
          {busy ? 'Saving…' : 'Save key'}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function EditKeyForm({
  entry,
  busy,
  onSave,
  onCancel,
}: {
  entry: AiKey;
  busy: boolean;
  onSave(change: { label: string; defaultModel: string; defaultEffort: string }): Promise<void>;
  onCancel(): void;
}) {
  const [label, setLabel] = useState(entry.label);
  const [model, setModel] = useState(entry.defaultModel);
  const [effort, setEffort] = useState(
    entry.kind === 'anthropic' ? anthropicEffortOf(entry.defaultEffort) : entry.defaultEffort,
  );
  const [models, setModels] = useState<AiModel[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    listAiModels(entry, controller.signal).then(setModels, (cause: unknown) => {
      if (!controller.signal.aborted) {
        setModels([]);
        setModelsError(errorMessage(cause));
      }
    });
    return () => controller.abort();
  }, [entry]);
  // A provider with no list (or a failed one) takes a typed model id.
  const typed = models !== null && models.length === 0;
  const listed = models?.some((item) => item.id === model) ?? false;
  const selected = models?.find((item) => item.id === model.trim());
  // Anthropic keeps its fixed set unless its model list names levels; an OpenAI-style model
  // offers only what its list reports.
  const efforts: readonly string[] | null =
    entry.kind === 'anthropic'
      ? models === null
        ? anthropicEfforts
        : selected?.efforts?.length
          ? selected.efforts
          : anthropicEfforts
      : models === null
        ? null
        : (selected?.efforts ?? []);
  const chosen =
    efforts === null || efforts.includes(effort)
      ? effort
      : entry.kind === 'anthropic'
        ? efforts.includes('medium')
          ? 'medium'
          : (efforts[0] ?? '')
        : '';
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!label.trim() || busy) return;
    void onSave({
      label: label.trim(),
      defaultModel: model.trim(),
      // A hidden effort control (no reported levels) leaves the stored value alone.
      defaultEffort: efforts?.length ? chosen : entry.defaultEffort,
    });
  }
  return (
    <form className={styles.form} onSubmit={submit} aria-label={`Edit ${entry.label}`}>
      <div className={styles.fields}>
        <label className={styles.field}>
          Label
          <input
            autoFocus
            maxLength={40}
            autoComplete="off"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
        </label>
        <label className={styles.field}>
          Default model
          {typed ? (
            <input
              maxLength={100}
              autoComplete="off"
              spellCheck={false}
              placeholder="Model id"
              value={model}
              onChange={(event) => setModel(event.target.value)}
            />
          ) : (
            <select
              value={model}
              disabled={models === null}
              onChange={(event) => setModel(event.target.value)}
            >
              <option value="">{models === null ? 'Loading models…' : 'No default'}</option>
              {model && !listed && models !== null && <option value={model}>{model}</option>}
              {models?.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          )}
        </label>
        {efforts && efforts.length > 0 && (
          <label className={styles.field}>
            Default effort
            <select
              value={chosen}
              disabled={busy}
              onChange={(event) => setEffort(event.target.value)}
            >
              {entry.kind === 'openai' && <option value="">{effortLabels['']}</option>}
              {efforts.map((level) => (
                <option key={level} value={level}>
                  {effortLabels[level] ?? level}
                </option>
              ))}
            </select>
          </label>
        )}
        {modelsError && (
          <p className={styles.muted}>The model list could not load: {plainError(modelsError)}</p>
        )}
      </div>
      <div className={styles.actions}>
        <button type="submit" data-primary disabled={busy || !label.trim()}>
          {busy ? 'Saving…' : 'Save changes'}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
