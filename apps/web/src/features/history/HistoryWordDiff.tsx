import { RawBody } from './DiffView';

/** The raw (source) diff of one text, for surfaces that own their Raw switch. */
export function HistoryWordDiff({ before, after }: { before: string; after: string }) {
  return <RawBody before={before} after={after} />;
}
