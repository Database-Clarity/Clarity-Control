import { useEffect } from 'react';
import { create } from 'zustand';
import { apiUrl } from '../../services/api';
import { getOutputFailures, type OutputFailure } from '../../services/outputFailures';
import { useAuthStore } from '../../stores/auth';

/** While a failure shows, how often it is read again, so it goes once the files are built. */
const rereadMs = 300_000;
/** While a retry runs. */
const runningMs = 60_000;

/** Kept between visits, so a failure that lasts is there at once. */
const useStore = create<{ failures: OutputFailure[] }>(() => ({ failures: [] }));
const none: OutputFailure[] = [];

/** The newest question; a late answer to an earlier one, or to another account, is dropped. */
let request = 0;

async function load() {
  const own = ++request;
  // An unreadable answer is not a failed build: what was known stays.
  const failures = await getOutputFailures().catch(() => undefined);
  if (failures && own === request) useStore.setState({ failures });
}

// Whoever comes next starts without it.
useAuthStore.subscribe(({ user }, { user: before }) => {
  if (user?.id === before?.id && user?.role === before?.role) return;
  request++;
  useStore.setState({ failures: [] });
});

/** The app files that did not build (maintainers; everyone else asks nothing and sees nothing). */
export function useOutputFailures(): OutputFailure[] {
  const account = useAuthStore(({ user }) => (user?.role === 'maintainer' ? user.id : null));
  const maintainer = account !== null && !!apiUrl;
  const failures = useStore((state) => state.failures);
  const failing = failures.length > 0;
  const wait = failures.some(({ retry }) => retry === 'running') ? runningMs : rereadMs;
  useEffect(() => {
    if (maintainer) void load();
  }, [maintainer, account]);
  useEffect(() => {
    if (!maintainer || !failing) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, wait);
    return () => clearInterval(timer);
  }, [maintainer, failing, wait]);
  return maintainer ? failures : none;
}

const retries: Record<OutputFailure['retry'], string> = {
  hourly: 'It is tried again every hour.',
  running: 'It is being tried again now.',
  stopped: 'Automatic retries stopped. It needs a fix.',
  missing: 'Automatic retries are not installed in the data repository yet.',
  never: 'Retrying would not help. It needs a fix.',
};

export function describeFailure(
  { scope, files, since, reason, retry }: OutputFailure,
  /** The exact time: "since 2 hours ago" reads badly. */
  exact: (ms: number) => string,
) {
  const lead =
    scope === 'all'
      ? 'App files are not up to date'
      : scope === 'v2'
        ? 'The v2 app files are not up to date'
        : `${files.length} app ${files.length === 1 ? 'file' : 'files'} did not build`;
  const which = scope === 'all' ? 'All 7 old files and the v2 files' : files.join(', ');
  const time = since && `${which ? 'since' : 'Since'} ${exact(Date.parse(since))}`;
  const facts = [which, time].filter(Boolean).join(', ');
  // The reason first: a closed line may cut off the rest.
  return { lead, detail: `· ${reason} ${retries[retry]}${facts ? ` ${facts}.` : ''}` };
}
