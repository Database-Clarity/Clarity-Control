import { apiRequest } from '../../services/apiAuth';
import type { Op } from './adapters';

/**
 * The browser side of the S1 relay contract (spec 4 and 5): the key list, a key's model list, and
 * one relayed provider call. The key itself never reaches the browser. A thin call on purpose:
 * S1's services/ai client replaces listAiKeys at rebase.
 */
export interface AiKey {
  id: string;
  kind: 'anthropic' | 'openai';
  label: string;
  baseUrl?: string;
  defaultModel?: string;
}

export interface ModelOption {
  id: string;
  label: string;
  /** OpenAI-style: the provider lists `response_format` for this model (N18). */
  structured: boolean;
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

function keyFrom(value: unknown): AiKey | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const id = string(row.id);
  const kind = row.kind === 'anthropic' || row.kind === 'openai' ? row.kind : null;
  if (!id || !kind) return null;
  return {
    id,
    kind,
    label: string(row.label) ?? (kind === 'anthropic' ? 'Anthropic' : 'Key'),
    baseUrl: string(row.baseUrl),
    defaultModel: string(row.defaultModel),
  };
}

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
    if (status === 401 || status === 403) return { kind: 'rejected', provider };
    if (status === 429) {
      const after = Number(response.headers.get('retry-after'));
      return {
        kind: 'rate',
        provider,
        retryAfter: Number.isFinite(after) && after > 0 ? after : null,
      };
    }
    if (status === 413) return { kind: 'too-long' };
    if (status === 400) return { kind: 'refused', provider, message: await errorText(response) };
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

export async function listAiKeys(): Promise<AiKey[]> {
  const response = await request('/ai/keys');
  if (!response.ok) throw new RelayError(await failureOf(response, { kind: 'anthropic' }));
  const body = (await response.json()) as unknown;
  const rows = Array.isArray(body) ? body : (body as { keys?: unknown } | null)?.keys;
  return Array.isArray(rows) ? rows.flatMap((row) => keyFrom(row) ?? []) : [];
}

/**
 * The models a key offers. Anthropic: only models whose capabilities report adaptive thinking and
 * effort (older ones reject the request shape, S13). OpenAI-style: as listed; an empty list
 * means the person types the model name.
 */
export async function listModels(key: AiKey): Promise<ModelOption[]> {
  const response = await request(`/ai/relay/${encodeURIComponent(key.id)}/models`);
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
            effort?: { supported?: boolean };
          }
        | undefined;
      if (
        capabilities &&
        (!capabilities.thinking?.types?.adaptive?.supported || !capabilities.effort?.supported)
      )
        return [];
      return [{ id, label: string(row.display_name) ?? id, structured: true }];
    }
    const parameters = Array.isArray(row.supported_parameters) ? row.supported_parameters : [];
    return [
      {
        id,
        label: string(row.name) ?? id,
        structured:
          parameters.includes('response_format') || parameters.includes('structured_outputs'),
      },
    ];
  });
}

/** One relayed provider call; the body is streamed back. Aborting ends the upstream call. */
export async function relayCall(
  key: AiKey,
  op: Op,
  body: unknown,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array>> {
  const response = await request(`/ai/relay/${encodeURIComponent(key.id)}/${op}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw new RelayError(await failureOf(response, key));
  if (!response.body) throw new RelayError({ kind: 'failed', message: 'The reply was empty.' });
  return response.body;
}
