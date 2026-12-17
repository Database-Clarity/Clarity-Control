import { draftedGlobals, listedGlobals } from '../services/globalDrafts';
import { useAuthStore } from './auth';
import { useDataStore } from './data';
import { useDraftStore } from './drafts';
import { useGlobalIdentities } from './globalIdentities';

const unavailable = 'The globals catalogue is unavailable. Refresh to try again.';
let shown: { bundle: unknown; key: string } | undefined;

/** Lists the saved globals of the loaded data, under the names this account's drafts give them. */
function list(): void {
  if (!useAuthStore.getState().user?.role) return;
  const { data, status, error, refreshing } = useDataStore.getState();
  if (!data?.bundle.globals) {
    shown = undefined;
    const failed = !refreshing && (status === 'error' || !!data);
    useGlobalIdentities.setState(
      failed
        ? { status: 'failed', error: data ? unavailable : (error ?? unavailable) }
        : { status: 'loading', error: '' },
    );
    return;
  }
  const globals = listedGlobals(data.bundle, useDraftStore.getState().drafts);
  // Typing in a global changes neither its name nor the list, so the finder stays as it is.
  const key = JSON.stringify(globals.map(({ id, name }) => [id, name]));
  if (
    shown?.bundle === data.bundle &&
    shown.key === key &&
    useGlobalIdentities.getState().status === 'ready'
  )
    return;
  shown = { bundle: data.bundle, key };
  useGlobalIdentities.setState({
    identities: Object.fromEntries(globals.map(({ id, ...identity }) => [id, identity])),
    status: 'ready',
    error: '',
  });
}

let watching = false;
/**
 * Loads the index of globals for the finder, and keeps it on the loaded data, the drafts, and the
 * signed-in role from then on. `force` reloads the data when it has no catalogue (Retry).
 */
export async function loadGlobalIdentities(force = false): Promise<void> {
  if (!useAuthStore.getState().user?.role) return;
  if (!watching) {
    watching = true;
    useDataStore.subscribe(list);
    useAuthStore.subscribe(list);
    useDraftStore.subscribe((state, previous) => {
      // Ordinary tooltip typing never reaches the list.
      if (draftedGlobals(state.drafts).length || draftedGlobals(previous.drafts).length) list();
    });
  }
  const { data, status, refreshing, load } = useDataStore.getState();
  const reload = force && !data?.bundle.globals && !refreshing;
  if (status !== 'loading' && (!data || reload)) await load({ background: !!data });
  list();
}
