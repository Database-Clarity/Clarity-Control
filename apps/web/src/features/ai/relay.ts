import { apiRequest } from '../../services/apiAuth';
import {
  effortLevelsOf,
  listAiKeys as listStoredKeys,
  reasoningOf,
  structuredOf,
  type AiKey,
} from '../../services/ai/keys';
import { thisPcCode, thisPcKey, thisPcRequest } from '../../services/ai/thisPc';
import { useAuthStore } from '../../stores/auth';
import { plainError } from '../../services/httpError';
import type { Op } from './adapters';

export type { AiKey };

/**
 * The browser side of the S1 relay contract (spec 4 and 5): the key list (S1's services/ai client),
 * a key's model list, and one relayed provider call. The key itself never reaches the browser.
 * The model list is read here rather than with S1's listAiModels: Draft also needs whether an
 * OpenAI-style model takes `response_format` (N18).
 */

export interface ModelOption {
  id: string;
  label: string;
  /** OpenAI-style: the provider lists `response_format` or OpenCode's `structured_output` (N18). */
  structured: boolean;
  /** The effort levels this model's list reports, when it reports any (item 5). */
  efforts?: string[];
  /** The level the list names as this model's own default, when it does. */
  defaultEffort?: string;
}

export type RelayFailure =
  | { kind: 'no-key' }
  | { kind: 'access' }
  | { kind: 'rejected'; provider: string }
  | { kind: 'refused'; provider: string; message: string }
  | { kind: 'rate'; provider: string; retryAfter: number | null }
  | { kind: 'limit' }
  | { kind: 'too-long' }
  | { kind: 'failed'; message: string };

export class RelayError extends Error {
  constructor(readonly failure: RelayFailure) {
    super(failure.kind);
    this.name = 'RelayError';
  }
}

export function providerName(key: Pick<AiKey, 'kind' | 'baseUrl'>): string {
  if (key.kind === 'anthropic') return 'Anthropic';
  try {
    return key.baseUrl ? new URL(key.baseUrl).hostname : 'The provider';
  } catch {
    return 'The provider';
  }
}

const string = (value: unknown) => (typeof value === 'string' ? value : undefined);

/** The provider's error text, as plain text (never markup), or a generic one. */
async function errorText(response: Response): Promise<string> {
  const body = await response.text().catch(() => '');
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: unknown } | string;
      message?: unknown;
    };
    const message =
      typeof parsed.error === 'string'
        ? parsed.error
        : (string(parsed.error?.message) ?? string(parsed.message));
    if (message) return message.slice(0, 500);
  } catch {
    // Not JSON: fall through.
  }
  return `HTTP ${response.status}`;
}

/** Maps a non-OK relay answer to the spec 10 states. */
export async function failureOf(
  response: Response,
  key: Pick<AiKey, 'kind' | 'baseUrl'>,
): Promise<RelayFailure> {
  const provider = providerName(key);
  const upstream = response.headers.get('x-ai-relay') === 'upstream';
  const status = response.status;
  if (upstream) {
    if (status === 401) return { kind: 'rejected', provider };
    if (status === 429) {
      const after = Number(response.headers.get('retry-after'));
      return {
        kind: 'rate',
        provider,
        retryAfter: Number.isFinite(after) && after > 0 ? after : null,
      };
    }
    if (status === 413) return { kind: 'too-long' };
    // A 403 is not always the key: the account may not be allowed to use this model.
    if (status === 400 || status === 403)
      return { kind: 'refused', provider, message: await errorText(response) };
    return { kind: 'failed', message: `${provider}: ${await errorText(response)}` };
  }
  if (status === 403) return { kind: 'access' };
  if (status === 404) return { kind: 'no-key' };
  if (status === 429) return { kind: 'limit' };
  if (status === 411 || status === 413) return { kind: 'too-long' };
  if (status === 503) return { kind: 'failed', message: 'AI is not available right now.' };
  return { kind: 'failed', message: await errorText(response) };
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await apiRequest(path, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new RelayError({
      kind: 'failed',
      message: 'Network error: the request did not reach the server.',
    });
  }
}

/** A call to the helper on this PC: the same answers as the relay, without the Worker. */
async function askThisPc(...call: Parameters<typeof thisPcRequest>): Promise<Response> {
  try {
    return await thisPcRequest(...call);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new RelayError({ kind: 'failed', message: plainError(error) });
  }
}

/** The person's usable keys; a row the Worker can no longer decrypt is left out (Settings shows it). */
export async function listAiKeys(): Promise<AiKey[]> {
  try {
    const entries = await listStoredKeys();
    const keys = entries.flatMap((entry) => ('unreadable' in entry ? [] : [entry]));
    // Only the owner has "This PC" for now. It is last, so that nobody reaches it by default.
    const owner = useAuthStore.getState().user?.aiArchive === true;
    return owner && thisPcCode() ? [...keys, thisPcKey] : keys;
  } catch (error) {
    throw new RelayError({ kind: 'failed', message: plainError(error) });
  }
}

/**
 * The models a key offers. Anthropic: only models whose capabilities report adaptive thinking and
 * effort (older ones reject the request shape, S13). OpenAI-style: as listed; an empty list
 * means the person types the model name.
 */
export async function listModels(key: AiKey): Promise<ModelOption[]> {
  const response =
    key.id === thisPcKey.id
      ? await askThisPc('/models')
      : await request(`/ai/relay/${encodeURIComponent(key.id)}/models`);
  if (!response.ok) throw new RelayError(await failureOf(response, key));
  const body = (await response.json()) as { data?: unknown };
  const rows = Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : [];
  return rows.flatMap((row): ModelOption[] => {
    const id = string(row.id);
    if (!id) return [];
    if (key.kind === 'anthropic') {
      const capabilities = row.capabilities as
        | {
            thinking?: { types?: { adaptive?: { supported?: boolean } } };
            effort?: { supported?: boolean } & Record<string, unknown>;
          }
        | undefined;
      if (
        capabilities &&
        (!capabilities.thinking?.types?.adaptive?.supported || !capabilities.effort?.supported)
      )
        return [];
      const efforts = effortLevelsOf(capabilities?.effort);
      return [
        {
          id,
          label: string(row.display_name) ?? id,
          structured: true,
          ...(efforts ? { efforts } : {}),
        },
      ];
    }
    const reasoning = reasoningOf(row);
    return [
      {
        id,
        label: string(row.name) ?? id,
        structured: structuredOf(row),
        ...reasoning,
      },
    ];
  });
}

/**
 * One relayed provider call; the body is streamed back. Aborting ends the upstream call (the
 * Worker passes the request signal on; S1 turned on `enable_request_signal` for it). The run's
 * session id travels in the query, so no CORS change is needed; OpenCode Go needs it.
 */
export async function relayCall(
  key: AiKey,
  op: Op,
  body: unknown,
  signal: AbortSignal,
  session: string,
): Promise<ReadableStream<Uint8Array>> {
  const init: RequestInit = {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal,
  };
  const response =
    key.id === thisPcKey.id
      ? await askThisPc('/chat/completions', init)
      : await request(
          `/ai/relay/${encodeURIComponent(key.id)}/${op}?session=${encodeURIComponent(session)}`,
          init,
        );
  if (!response.ok) throw new RelayError(await failureOf(response, key));
  if (!response.body) throw new RelayError({ kind: 'failed', message: 'The reply was empty.' });
  return response.body;
}
