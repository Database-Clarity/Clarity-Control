import type { EditorData } from '../../stores/data';
import { pickerIdleScheduler } from '../compendium/pickerRows';
import { settleFolds } from './folds';
import { publishedOf } from './globalRows';
import { classifyRows } from './kinds';
import type { PendingTooltip } from './model';
import { loadPublished, usePublished } from './published';
import { neededTexts, reviewPairCandidates } from './publishPairs';

/** Rows per idle turn: a person who starts something waits for at most this many. */
const rowsPerTurn = 8;

/**
 * Loads the published texts and checks the rows while nobody does anything, so that the first
 * opening of Review has nothing left to wait for. It fills the page's own stores with the page's
 * own functions: whatever is not ready, or no longer current, the page asks for as before.
 */
export function readAhead(entries: PendingTooltip[], data: EditorData, signal: AbortSignal) {
  if (signal.aborted) return;
  const pairs = reviewPairCandidates(entries, data);
  const waiting = entries.filter(({ markerOnly }) => !markerOnly);
  let next = 0;
  const idle = pickerIdleScheduler(() => void turn().catch(() => idle.cancel()));
  signal.addEventListener('abort', idle.cancel);
  idle.schedule();

  async function turn() {
    const rows = waiting.slice(next, next + rowsPerTurn);
    const texts = neededTexts(rows, next ? [] : pairs);
    next += rowsPerTurn;
    await loadPublished(texts);
    await answered(texts.map(({ hash }) => hash));
    if (signal.aborted) return;
    const { byHash } = usePublished.getState();
    classifyRows(
      rows.map((entry) => ({ entry, published: publishedOf(entry, byHash) })),
      data,
    );
    await settleFolds(entries, byHash);
    // Offline, or the server is busy: the page asks again when it opens.
    const failed = texts.some(({ hash }) => byHash[hash]?.status === 'error');
    if (next < waiting.length && !failed) idle.schedule();
    else idle.cancel();
  }
}

/** How long the page must have stayed the same: the site has opened, and nobody works in it. */
const restMs = 2000;

/** Resolves once the page rests, or its snapshot is outdated. */
export function pageRests(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    let changed = performance.now();
    const seen = new MutationObserver(() => {
      changed = performance.now();
    });
    seen.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    const look = () => {
      const left = changed + restMs - performance.now();
      if (left > 0 && !signal.aborted) return void setTimeout(look, left);
      seen.disconnect();
      resolve();
    };
    look();
  });
}

/** Resolves once none of these texts is on its way any more. */
function answered(hashes: readonly number[]): Promise<void> {
  const done = () => {
    const { byHash } = usePublished.getState();
    return hashes.every((hash) => byHash[hash]?.status !== 'loading');
  };
  if (done()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = usePublished.subscribe(() => {
      if (!done()) return;
      stop();
      resolve();
    });
  });
}
