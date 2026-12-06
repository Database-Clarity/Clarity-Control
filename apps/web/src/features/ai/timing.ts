import { apiRequest } from '../../services/apiAuth';
import { aiPresetOf, type AiKey } from '../../services/ai/keys';
import type { ReplyTiming, Usage } from './adapters';
import type { DraftResult } from './run';

/**
 * The timing line a finished draft already shows, as the fields the Worker logs (AI draft timing
 * brief). It carries the provider, model, outcome, and each call's marks and token counts, and
 * never the draft text, the prompts, the key, or the entry's text.
 */
export interface DraftTimingReport {
  provider: AiKey['kind'];
  /** The Add form's provider preset name, or "Custom" for another OpenAI-style host. */
  preset: string;
  model: string;
  effort: string;
  /** "ok", or the failure's kind ("cut", "rate", "invalid", …). */
  outcome: string;
  repaired: boolean;
  /** The entry's hash when the run already has it as a number. */
  hash?: number;
  calls: readonly DraftTimingCall[];
}

export interface DraftTimingCall {
  firstByteMs: number | null;
  thinkingMs: number | null;
  writingMs: number | null;
  totalMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
}

export interface DraftTimingInput {
  key: Pick<AiKey, 'kind' | 'baseUrl'>;
  model: string;
  effort: string;
  hash: number;
  result: Exclude<DraftResult, { kind: 'cancelled' }>;
}

/** The marks as whole milliseconds, the way DraftTiming subtracts them (absent stays null). */
const span = (from?: number, to?: number): number | null =>
  from === undefined || to === undefined ? null : Math.max(0, Math.round(to - from));
const count = (value: number | undefined): number | null => value ?? null;

/**
 * Some providers (Claude 5, gpt-6-luna) think without streaming reasoning text. A long silence
 * between the first byte and the first answer is then that thinking; a short one is ordinary
 * first-token latency and stays unreported. Two seconds is the point where the pause is visible.
 */
export const implicitThinkingAfterMs = 2_000;

export interface ThinkingMeasure {
  milliseconds: number | null;
  /** The provider's output count includes thinking when it did not report a split. */
  tokens: number | null;
  includesThinking: boolean;
}

/** The thinking phase for a call, from its own marks: streamed reasoning, or a long silent wait. */
export function thinkingMeasure(
  timing: ReplyTiming,
  usage: Pick<Usage, 'output' | 'reasoning'> | undefined,
): ThinkingMeasure {
  const output = usage?.output;
  if (timing.firstReasoning !== undefined) {
    const reasoning = usage?.reasoning;
    return {
      milliseconds: span(timing.firstReasoning, timing.firstAnswer ?? timing.end),
      tokens: reasoning ?? output ?? null,
      includesThinking: reasoning === undefined && output !== undefined,
    };
  }
  const start = timing.headers;
  if (
    start !== undefined &&
    timing.firstAnswer !== undefined &&
    timing.firstAnswer - start >= implicitThinkingAfterMs
  )
    return {
      milliseconds: span(start, timing.firstAnswer),
      tokens: output ?? null,
      includesThinking: output !== undefined,
    };
  return { milliseconds: null, tokens: null, includesThinking: false };
}

export function draftTimingReport(input: DraftTimingInput): DraftTimingReport {
  const { key, model, effort, hash, result } = input;
  return {
    provider: key.kind,
    preset: aiPresetOf(key)?.label ?? 'Custom',
    model,
    effort,
    outcome: result.kind === 'ok' ? 'ok' : result.failure.kind,
    repaired: result.timings.length > 1,
    ...(Number.isFinite(hash) ? { hash } : {}),
    calls: result.timings.map((timing, index) => {
      const usage = result.usage[index];
      return {
        firstByteMs: span(timing.requestStart, timing.headers),
        // The same marks the line shows: streamed reasoning, or a long silent wait after the
        // first byte when the provider hides its thinking.
        thinkingMs: thinkingMeasure(timing, usage).milliseconds,
        writingMs: span(timing.firstAnswer, timing.end),
        totalMs: span(timing.requestStart, timing.end),
        inputTokens: count(usage?.input),
        outputTokens: count(usage?.output),
        cacheReadTokens: count(usage?.cacheRead),
        cacheWriteTokens: count(usage?.cacheWrite),
        reasoningTokens: count(usage?.reasoning),
      };
    }),
  };
}

/**
 * Fire-and-forget: one report per finished run, never awaited by the editor, no retry, and no
 * error ever surfaces. A cancelled run has no timing to send.
 */
export function postDraftTiming(input: DraftTimingInput): void {
  void (async () => {
    try {
      await apiRequest('/ai/timing', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(draftTimingReport(input)),
        keepalive: true,
      });
    } catch {
      // Diagnostics only; a failed post never delays or fails the draft.
    }
  })();
}
