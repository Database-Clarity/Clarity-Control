import { useState, type FormEvent } from 'react';
import { saveThisPcCode, thisPcCode, thisPcRequest } from '../../services/ai/thisPc';
import { errorMessage } from '../../services/http';
import { InlineAlert } from '../../ui/InlineAlert';
import styles from '../snippets/Snippets.module.scss';
import own from './AiKeys.module.scss';

/** An open editor keeps its list of keys; this makes it read the list again. */
const forgetKeyList = () =>
  import('../ai/AiDraft').then(
    (module) => module.resetAiDraftSession(),
    () => undefined,
  );

/**
 * Settings → AI drafting → This PC: drafts with the Claude Code on the person's own computer,
 * through the helper in tools/local-ai. The pairing code is kept in this browser only.
 */
export function ThisPc() {
  const [paired, setPaired] = useState(() => thisPcCode() !== '');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** Asks the helper with this code; a good answer saves it. */
  async function connect(candidate: string) {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      await thisPcRequest('/models', {}, candidate);
      saveThisPcCode(candidate);
      await forgetKeyList();
      setPaired(true);
      setCode('');
      setNotice('Connected. Choose “This PC” in Draft with AI.');
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (code.trim() && !busy) void connect(code.trim());
  }

  return (
    <div className={styles.manager}>
      {notice && (
        <p className={styles.notice} role="status">
          {notice}
        </p>
      )}
      {error && <InlineAlert>{error}</InlineAlert>}
      {paired ? (
        <ul className={styles.list} aria-label="This PC">
          <li className={styles.row}>
            <div className={styles.summary}>
              <span className={styles.label}>This PC</span>
              <span className={`${styles.text} ${own.detail}`}>
                Claude Code with your subscription · only in this browser
              </span>
            </div>
            <div className={styles.rowActions}>
              <button type="button" disabled={busy} onClick={() => void connect(thisPcCode())}>
                {busy ? 'Checking…' : 'Check'}
              </button>
              <button
                type="button"
                aria-label="Remove This PC"
                disabled={busy}
                onClick={() => {
                  saveThisPcCode('');
                  void forgetKeyList();
                  setPaired(false);
                  setError(null);
                  setNotice('Removed from this browser.');
                }}
              >
                Remove
              </button>
            </div>
          </li>
        </ul>
      ) : (
        <form className={`${styles.form} ${own.form}`} onSubmit={submit} aria-label="Add This PC">
          <div className={styles.fields}>
            <label className={styles.field}>
              This PC: pairing code
              <input
                type="password"
                maxLength={100}
                autoComplete="off"
                spellCheck={false}
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            </label>
          </div>
          <p className={styles.muted}>
            Drafts with the Claude Code on this PC and your subscription. Start the helper with
            “node tools/local-ai/helper.mjs”. It shows the code. Your browser may ask whether this
            site can reach your PC.
          </p>
          <div className={styles.actions}>
            <button type="submit" data-primary disabled={busy || !code.trim()}>
              {busy ? 'Connecting…' : 'Connect'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
