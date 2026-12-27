import { redirect, type LoaderFunctionArgs } from 'react-router-dom';
import { useDataStore } from '../../stores/data';
import { canPublishTranslations, publishLanguages } from '../auth/permissions';
import { isFolded, routedRow, rowKey } from './globalRows';
import { filteredLanguage, inLanguage, laneEntries } from './lanes';
import { preparedPending, type PendingTooltip } from './model';
import { acknowledgedGlobals, acknowledgedMarkers, acknowledgedTranslations } from './session';
import { useAuthStore } from '../../stores/auth';
import { apiUrl } from '../../services/api';
import { loadPublished, publishedRows } from './published';
import { reviewSubview } from './subview';

export function initialReviewParams(
  params: URLSearchParams,
  entries: PendingTooltip[],
): URLSearchParams {
  const query = (params.get('query') ?? '').toLowerCase();
  // The list opens on the changes people made; a leftover opens only when the route names it.
  const pool = entries.filter((entry) => !isFolded(entry));
  const visible = query
    ? pool.filter((entry) =>
        `${entry.name} ${entry.category} ${entry.categoryId} ${entry.lane?.identity ?? entry.tooltip.hash}`
          .toLowerCase()
          .includes(query),
      )
    : pool;
  const requestedHash = params.get('hash');
  const requested =
    requestedHash === null
      ? undefined
      : (routedRow(visible, requestedHash) ?? routedRow(entries.filter(isFolded), requestedHash));
  // A kind filter is applied by the page once the words are known; keep a named change meanwhile.
  const selected = requested ?? (params.get('kind') && requestedHash ? undefined : visible[0]);
  const next = new URLSearchParams(params);
  if (selected) next.set('hash', String(rowKey(selected)));
  else if (!params.get('kind')) next.delete('hash');
  return next;
}

/**
 * Whether the browser is at this address already: it was typed, or Back or Forward led to it. A
 * link is still on its way here, and the old address shows.
 */
function arrived({ pathname, search }: URL): boolean {
  if (typeof window === 'undefined') return false;
  const shown = new URL(window.location.hash.replace(/^#\/*/, '/'), window.location.origin);
  return shown.pathname === pathname && shown.search === search;
}

/** Normalize prepared selection, then start loading the published text of every waiting change. */
export function reviewRoute({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const params = url.searchParams;
  // The other views carry the Saved filters for later. Canonicalizing the Saved hash here would
  // redirect their navigation and discard its history state.
  const { user } = useAuthStore.getState();
  if (params.get('view') === 'batches' || reviewSubview(params, user) !== 'saved') return null;
  const data = useDataStore.getState().data;
  if (!data) return null;
  const languages = publishLanguages(user);
  // A bundle without the lanes is still being checked: the page settles the route later.
  const translator = canPublishTranslations(user);
  if (translator && !data.bundle.translationPublish) return null;
  const entries = translator
    ? inLanguage(
        laneEntries(data, languages, acknowledgedTranslations(data)),
        filteredLanguage(params, languages),
      )
    : preparedPending(data, acknowledgedMarkers(data), acknowledgedGlobals(data));
  if (!entries) return null;
  const next = initialReviewParams(params, entries);
  // Finish canonical routing before mounting: a post-mount history replacement
  // flushes the newly inserted workspace layout and renders its parent again.
  // An entry that exists already is left to the page, which corrects it in place: a redirect would
  // add a second one, and Back to the first would lead forward again.
  if (next.toString() !== params.toString() && !arrived(url))
    return redirect(`/review${next.size ? `?${next}` : ''}`);
  if (apiUrl && user?.role)
    // Background only: the route commits at once, and rows never wait for these requests.
    void loadPublished(publishedRows(entries));
  return null;
}
