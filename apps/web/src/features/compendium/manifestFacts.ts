import { manifestFactsSchema, type ManifestFacts } from './manifestFactsSchema';

export { manifestFactsSchema, type ManifestFacts } from './manifestFactsSchema';

// This checked-in asset is validated by Vite before a build is emitted. Its module is
// shared by every consumer; do not repeatedly validate and clone it on page startup.
const bundledFacts = {} as ManifestFacts;
export const manifestFactsReady = import('./manifest-facts.json').then(({ default: facts }) => {
  Object.assign(bundledFacts, facts);
});
// The page shows its frame meanwhile, and its data waits for the facts (stores/data.ts).
if (typeof document === 'undefined' || import.meta.env.MODE === 'test') await manifestFactsReady;
export function loadManifestFacts(input?: unknown): ManifestFacts {
  return input === undefined ? bundledFacts : manifestFactsSchema.parse(input);
}
