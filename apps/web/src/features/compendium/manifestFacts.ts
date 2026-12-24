import { manifestFactsSchema, type ManifestFacts } from './manifestFactsSchema';

export { manifestFactsSchema, type ManifestFacts } from './manifestFactsSchema';

// This checked-in asset is validated by Vite before a build is emitted. Its module is
// shared by every consumer; do not repeatedly validate and clone it on page startup.
let loaded: ManifestFacts | undefined;
function facts(): ManifestFacts {
  if (!loaded) throw new Error('The item facts were read before they were loaded.');
  return loaded;
}
const bundledFacts: ManifestFacts = {
  get source() {
    return facts().source;
  },
  get items() {
    return facts().items;
  },
};

let loading: Promise<void> | undefined;
/**
 * The page shows its frame without the facts. Whatever shows data waits here first (stores/data.ts,
 * and the UI gallery in App.tsx).
 */
export function manifestFactsLoaded(): Promise<void> {
  loading ??= import('./manifest-facts.json').then(
    (module) => void (loaded = module.default as ManifestFacts),
    (cause: unknown) => {
      loading = undefined; // Retry asks again.
      // Browsers word this in their own ways; `errorMessage` knows this one.
      throw new TypeError('Failed to fetch', { cause });
    },
  );
  return loading;
}
const started = manifestFactsLoaded();
// Workers and tests have no frame to show: their modules find the facts here.
if (typeof document === 'undefined' || import.meta.env.MODE === 'test') await started;
else started.catch(() => {}); // The data load reports it.

export function loadManifestFacts(input?: unknown): ManifestFacts {
  return input === undefined ? bundledFacts : manifestFactsSchema.parse(input);
}
