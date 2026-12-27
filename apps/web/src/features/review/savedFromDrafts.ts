import { create } from 'zustand';
import { useAuthStore } from '../../stores/auth';
import type { PendingTooltip } from './model';

/**
 * The texts accepted in Drafts, per tooltip: Saved offers to include exactly the ones that were
 * saved. Kept in this tab for this account, also over a reload.
 */
const key = 'clarity-review-accepted:v1';
type Accepted = Readonly<Record<string, string>>;

function read(account: string): Accepted {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (stored?.account === account && typeof stored.texts === 'object') return stored.texts;
  } catch {
    // Unreadable or blocked storage: Saved then only lists them.
  }
  return {};
}

const accountId = () => String(useAuthStore.getState().user?.id ?? 'anonymous');
const useAccepted = create<{ account?: string; texts: Accepted }>(() => ({ texts: {} }));
function accepted(): Accepted {
  const account = accountId();
  if (useAccepted.getState().account !== account)
    useAccepted.setState({ account, texts: read(account) });
  return useAccepted.getState().texts;
}

/** Remembers accepted texts; `undefined` forgets one that was taken back. */
export function rememberAccepted(texts: Iterable<readonly [hash: number, text?: string]>): void {
  const next = { ...accepted() };
  for (const [hash, text] of texts)
    if (text === undefined) delete next[hash];
    else next[hash] = text;
  const account = accountId();
  useAccepted.setState({ account, texts: next });
  try {
    if (Object.keys(next).length)
      sessionStorage.setItem(key, JSON.stringify({ account, texts: next }));
    else sessionStorage.removeItem(key);
  } catch {
    // This tab still knows them until it is reloaded.
  }
}

/** The waiting changes whose saved English is the text accepted in Drafts. */
export function useSavedFromDrafts(entries: readonly PendingTooltip[]): readonly PendingTooltip[] {
  const account = useAuthStore((state) => state.user?.id);
  const texts = useAccepted((state) =>
    state.account === String(account ?? 'anonymous') ? state.texts : undefined,
  );
  const known = texts ?? accepted();
  return Object.keys(known).length
    ? entries.filter(
        ({ tooltip, part, lane }) =>
          !part && !lane && known[tooltip.hash] === tooltip.text.en?.text && known[tooltip.hash],
      )
    : [];
}
