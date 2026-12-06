import { useEffect, useState } from 'react';
import type { ReplyTiming, Usage } from './adapters';
import type { DraftProgress } from './run';
import { thinkingMeasure } from './timing';
import styles from './DraftTiming.module.scss';

/** What the one-line timing report after a run needs (the selected model, and the run's calls). */
export interface DraftTimingInfo {
  /** The model's list label, as the picker showed it. */
  model: string;
  /** The level's label, as the picker showed it ('' = provider default, left out). */
  effort: string;
  calls: readonly ReplyTiming[];
  usage: readonly Usage[];
}

const seconds = (from?: number, to?: number) =>
  from === undefined || to === undefined ? null : Math.max(0, (to - from) / 1000);
const duration = (value: number) => `${value.toFixed(1)} s`;
const numbers = new Intl.NumberFormat('en-US');
const tokens = (value: number) => numbers.format(value);

/**
 * The quiet one-line breakdown of a finished run: the provider's first byte, thinking (with its
 * token count when the provider reports one), writing, the call's total, and the repair call when
 * one ran. Null when no mark was taken (a run cancelled before its first event).
 */
export function timingLine(info: DraftTimingInfo): string | null {
  const first = info.calls[0];
  const last = info.calls[info.calls.length - 1];
  if (!first || !last) return null;
  const parts: string[] = [];
  const firstByte = seconds(first.requestStart, first.headers);
  if (firstByte !== null) parts.push(`first byte ${duration(firstByte)}`);
  const thought = thinkingMeasure(first, info.usage[0]);
  if (thought.milliseconds === null) parts.push('thinking —');
  else {
    const figure =
      thought.tokens === null
        ? ''
        : ` (${tokens(thought.tokens)} tokens${thought.includesThinking ? ', includes thinking' : ''})`;
    parts.push(`thinking ${duration(thought.milliseconds / 1000)}${figure}`);
  }
  if (first.firstAnswer === undefined) parts.push('writing —');
  else {
    const writing = seconds(first.firstAnswer, first.end);
    const output = info.usage[0]?.output ?? 0;
    const written = thought.includesThinking
      ? 0
      : Math.max(0, output - (info.usage[0]?.reasoning ?? 0));
    if (writing !== null)
      parts.push(`writing ${duration(writing)}${written ? ` (${tokens(written)} tokens)` : ''}`);
  }
  const total = seconds(first.requestStart, first.end);
  if (total !== null) parts.push(`total ${duration(total)}`);
  const repair = last === first ? null : seconds(last.requestStart, last.end);
  if (repair !== null) parts.push(`+ markup fix ${duration(repair)}`);
  if (!parts.length) return null;
  const level = info.effort.toLowerCase();
  return `${info.model}${level ? `, ${level}` : ''}: ${parts.join(', ')}`;
}

/** The last run's line, quiet under the result; nothing while no run has finished. */
export function DraftTiming({ info }: { info: DraftTimingInfo | null }) {
  const line = info && timingLine(info);
  if (!line) return null;
  return <p className={styles.line}>{line}</p>;
}

/** How many words the answer has so far (whitespace-separated), singular included. */
const words = (count: number) => `${count} ${count === 1 ? 'word' : 'words'}`;

/**
 * The live phase and elapsed seconds while a draft runs. The run mutates `progress` in place; a
 * twice-a-second tick re-renders this one line, never per token. The live region carries only the
 * phase name, so a screen reader is not read the ticking timer and word count.
 */
export function DraftStatus({
  progress,
  startedAt,
}: {
  progress: DraftProgress;
  startedAt: number;
}) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 500);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, Math.floor((performance.now() - startedAt) / 1000));
  const name = progress.repair
    ? 'Fixing markup (second call)'
    : progress.phase === 'thinking'
      ? 'Thinking'
      : progress.phase === 'writing'
        ? 'Writing'
        : 'Waiting for the provider';
  const detail =
    !progress.repair && progress.phase === 'writing' ? ` (${words(progress.words)})` : '';
  return (
    <span className={styles.status}>
      <span role="status">{name}</span>
      <span aria-hidden="true">
        {detail} · {elapsed} s
      </span>
    </span>
  );
}
