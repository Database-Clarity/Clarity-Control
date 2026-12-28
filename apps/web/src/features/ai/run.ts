import {
  anthropicBody,
  chatBody,
  finished,
  parseProposal,
  readAnthropicStream,
  readChatStream,
  StreamError,
  type ModelReply,
  type Proposal,
  type ReplyTiming,
  type Usage,
} from './adapters';
import { anthropicEffortOf } from '../../services/ai/keys';
import { repairPack, type ContextPack } from './contextPack';
import { relayCall, RelayError, type AiKey, type RelayFailure } from './relay';

export type DraftFailure =
  | RelayFailure
  | { kind: 'refusal'; category: string | null }
  | { kind: 'cut' }
  | { kind: 'invalid'; text: string; issues: readonly string[] };

export type DraftResult =
  | {
      kind: 'ok';
      proposal: Proposal;
      usage: readonly Usage[];
      repaired: boolean;
      timings: readonly ReplyTiming[];
    }
  | {
      kind: 'failed';
      failure: DraftFailure;
      usage: readonly Usage[];
      timings: readonly ReplyTiming[];
    }
  | { kind: 'cancelled' };

/** What the popover shows while a run is in flight; run.ts mutates it, the UI polls it. */
export interface DraftProgress {
  /** The one repair call (the popover names it instead of the phase). */
  repair: boolean;
  phase: 'waiting' | 'thinking' | 'writing';
  /** Words of the answer so far, counted as deltas arrive (never per-token renders). */
  words: number;
}

export interface DraftRun {
  key: AiKey;
  model: { id: string; structured: boolean };
  pack: ContextPack;
  /** The chosen reasoning level; Anthropic names, OpenAI-style levels, '' = provider default. */
  effort: string;
  /** The editor's own markup check: the blocking issues of a text, as plain sentences. */
  validate(text: string): readonly string[];
  signal: AbortSignal;
  /** Tests: the clock the timings are taken from (default `performance.now`). */
  clock?: () => number;
  /** The live object the UI reads while the run works. */
  progress?: DraftProgress;
}

async function call(
  run: DraftRun,
  pack: ContextPack,
  session: string,
  timings: ReplyTiming[],
): Promise<ModelReply> {
  const clock = run.clock ?? (() => performance.now());
  const anthropic = run.key.kind === 'anthropic';
  const body = anthropic
    ? anthropicBody(pack, run.model.id, anthropicEffortOf(run.effort))
    : chatBody(pack, run.model.id, run.model.structured, run.effort || undefined);
  const progress = run.progress;
  if (progress) {
    progress.phase = 'waiting';
    progress.words = 0;
  }
  const timing: ReplyTiming = { requestStart: clock() };
  timings.push(timing);
  try {
    const stream = await relayCall(
      run.key,
      anthropic ? 'messages' : 'chat',
      body,
      run.signal,
      session,
    );
    timing.headers = clock();
    // One word count for this call, updated from the deltas; no React state changes here.
    let words = 0;
    let inWord = false;
    const reader = anthropic ? readAnthropicStream : readChatStream;
    return await reader(stream, {
      clock,
      timing,
      onDelta: (kind, text) => {
        if (!progress) return;
        if (kind === 'reasoning') {
          if (progress.phase === 'waiting') progress.phase = 'thinking';
          return;
        }
        progress.phase = 'writing';
        for (const char of text) {
          if (/\s/.test(char)) inWord = false;
          else if (!inWord) {
            inWord = true;
            words++;
          }
        }
        progress.words = words;
      },
    });
  } catch (error) {
    timing.end ??= clock();
    throw error;
  }
}

const unreadable =
  'The reply was not the agreed JSON object {"english": …, "reasons": …, "doubts": …, "comment": …}.';

/**
 * One Draft: the call, the end-of-stream check, the JSON, and the editor's markup validation, with
 * at most ONE repair call when the text fails (spec 10). A reply that was cut off or refused is
 * discarded and never sent to repair. Nothing here touches the editor.
 */
export async function runDraft(run: DraftRun): Promise<DraftResult> {
  const usage: Usage[] = [];
  const timings: ReplyTiming[] = [];
  // One id for the whole run, so both the call and its repair share a provider conversation.
  const session = crypto.randomUUID();
  try {
    let pack = run.pack;
    for (let attempt = 0; ; attempt++) {
      if (run.progress) run.progress.repair = attempt > 0;
      const reply = await call(run, pack, session, timings);
      usage.push(reply.usage);
      const end = finished(reply);
      if (end === 'refusal')
        return {
          kind: 'failed',
          failure: { kind: 'refusal', category: reply.refusal?.category ?? null },
          usage,
          timings,
        };
      if (end === 'cut') return { kind: 'failed', failure: { kind: 'cut' }, usage, timings };
      const proposal = parseProposal(reply.text);
      const issues = proposal ? run.validate(proposal.english) : [unreadable];
      if (proposal && !issues.length)
        return { kind: 'ok', proposal, usage, repaired: attempt > 0, timings };
      if (attempt > 0)
        return {
          kind: 'failed',
          failure: { kind: 'invalid', text: proposal?.english ?? reply.text, issues },
          usage,
          timings,
        };
      pack = repairPack(run.pack, proposal?.english ?? reply.text, issues);
    }
  } catch (error) {
    if (run.signal.aborted || (error instanceof DOMException && error.name === 'AbortError'))
      return { kind: 'cancelled' };
    if (error instanceof RelayError)
      return { kind: 'failed', failure: error.failure, usage, timings };
    if (error instanceof StreamError)
      return {
        kind: 'failed',
        failure: { kind: 'failed', message: error.message },
        usage,
        timings,
      };
    // A dropped connection mid-stream: what arrived is discarded.
    return { kind: 'failed', failure: { kind: 'cut' }, usage, timings };
  }
}

/** The popover's words for a failure (spec 10); provider text is shown as plain text. */
export function failureMessage(failure: DraftFailure): string {
  switch (failure.kind) {
    case 'no-key':
      return 'No AI key saved.';
    case 'access':
      return 'AI access was removed.';
    case 'rejected':
      return `${failure.provider} rejected the key.`;
    case 'refused':
      return `${failure.provider} refused the request: ${failure.message}`;
    case 'rate':
      return failure.retryAfter
        ? `${failure.provider} rate limit; try again in ${failure.retryAfter} s.`
        : `${failure.provider} rate limit; try again shortly.`;
    case 'limit':
      return 'AI limit reached.';
    case 'too-long':
      return 'The request is too long for this model.';
    case 'refusal':
      return failure.category
        ? `The model declined this request (${failure.category}).`
        : 'The model declined this request.';
    case 'cut':
      return 'The reply was cut off.';
    case 'invalid':
      return "The model's text failed markup checks.";
    case 'failed':
      return failure.message;
  }
}

/** Failures that a plain Retry may fix. */
export function retryable(failure: DraftFailure): boolean {
  return failure.kind === 'cut' || failure.kind === 'failed' || failure.kind === 'too-long';
}

/** Failures whose fix is in Settings (the key). */
export function needsSettings(failure: DraftFailure): boolean {
  return failure.kind === 'no-key' || failure.kind === 'rejected';
}
