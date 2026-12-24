import { manifestFactsSchema, type ManifestFacts } from './manifestFactsSchema';

export { manifestFactsSchema, type ManifestFacts } from './manifestFactsSchema';

// This checked-in asset is validated by Vite before a build is emitted. Its module is
// shared by every consumer; do not repeatedly validate and clone it on page startup.
const bundledFacts = {} as ManifestFacts;
let loading: Promise<void> | undefined;

/**
 * Fills the facts in. The page shows its frame without them; whatever shows data waits here first
 * (stores/data.ts, and the UI gallery in App.tsx).
 */
export function manifestFactsLoaded(): Promise<void> {
  loading ??= import('./manifest-facts.json').then(
    ({ default: facts }) => void Object.assign(bundledFacts, facts),
    (error: unknown) => {
      loading = undefined; // The next load of the data asks again.
      throw error;
    },
  );
  return loading;
}
// A worker or a test shows no frame: its modules find the facts ready.
if (typeof document === 'undefined' || import.meta.env.MODE === 'test') await manifestFactsLoaded();

export function loadManifestFacts(input?: unknown): ManifestFacts {
  return input === undefined ? bundledFacts : manifestFactsSchema.parse(input);
}
