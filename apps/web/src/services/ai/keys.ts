import { z } from 'zod';
import { apiRequest } from '../api';
import { requestError } from '../httpError';

/**
 * The Worker's AI key routes (AI spec section 4): a person's own provider keys, stored encrypted
 * with their account. The Worker never returns a key; only its last four characters.
 */
export const aiKeyLimit = 10;
export type AiKind = 'anthropic' | 'openai';
export const aiKindLabels: Record<AiKind, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI-style',
};

const aiKeySchema = z.object({
  id: z.string(),
  kind: z.enum(['anthropic', 'openai']),
  label: z.string(),
  baseUrl: z.string(),
  last4: z.string(),
  defaultModel: z.string(),
  createdAt: z.string(),
});
export type AiKey = z.infer<typeof aiKeySchema>;
const unreadableSchema = z.object({ id: z.string(), unreadable: z.literal(true) });
export type AiKeyEntry = AiKey | z.infer<typeof unreadableSchema>;
const listSchema = z.object({ keys: z.array(z.union([aiKeySchema, unreadableSchema])) });
const oneSchema = z.object({ key: aiKeySchema });

async function checked(response: Response): Promise<unknown> {
  if (!response.ok) throw requestError('AI keys', response.status, await response.text());
  return response.json();
}
const jsonInit = (method: string, value: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(value),
});

export async function listAiKeys(signal?: AbortSignal): Promise<AiKeyEntry[]> {
  return listSchema.parse(await checked(await apiRequest('/ai/keys', { signal }))).keys;
}

export interface NewAiKey {
  kind: AiKind;
  label: string;
  /** OpenAI-style hosts only. */
  baseUrl?: string;
  key: string;
  defaultModel: string;
}

/** Saving requires the person's confirmation that they set a monthly spend limit at the provider. */
export async function addAiKey(input: NewAiKey): Promise<AiKey> {
  return oneSchema.parse(
    await checked(await apiRequest('/ai/keys', jsonInit('POST', { ...input, spendLimit: true }))),
  ).key;
}

/** Only the label and the default model change; a key and its host stay bound together. */
export async function updateAiKey(
  id: string,
  change: { label: string; defaultModel: string },
): Promise<AiKey> {
  return oneSchema.parse(
    await checked(await apiRequest(`/ai/keys/${encodeURIComponent(id)}`, jsonInit('PUT', change))),
  ).key;
}

export async function deleteAiKey(id: string): Promise<void> {
  await checked(await apiRequest(`/ai/keys/${encodeURIComponent(id)}`, { method: 'DELETE' }));
}

export interface AiModel {
  id: string;
  label: string;
}
const anthropicModels = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      display_name: z.string().optional(),
      capabilities: z
        .object({
          thinking: z
            .object({
              types: z
                .object({ adaptive: z.object({ supported: z.boolean() }).optional() })
                .optional(),
            })
            .optional(),
          effort: z.object({ supported: z.boolean() }).optional(),
        })
        .nullish(),
    }),
  ),
});
const openAiModels = z.object({ data: z.array(z.object({ id: z.string() })) });

/**
 * The provider's model list through the relay. Anthropic: only models that take adaptive thinking
 * and effort (older ones reject the request shape, spec S13). OpenAI-style: as the host lists them.
 * Names from a custom host are shown as plain text only.
 */
export async function listAiModels(key: AiKey, signal?: AbortSignal): Promise<AiModel[]> {
  const response = await apiRequest(`/ai/relay/${encodeURIComponent(key.id)}/models`, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    const provider = response.headers.get('X-AI-Relay') === 'upstream';
    throw requestError(
      provider ? `${aiKindLabels[key.kind]} model list` : 'AI model list',
      response.status,
      await response.text(),
    );
  }
  const value: unknown = await response.json();
  if (key.kind === 'anthropic')
    return anthropicModels
      .parse(value)
      .data.filter(
        (model) =>
          model.capabilities?.thinking?.types?.adaptive?.supported &&
          model.capabilities.effort?.supported,
      )
      .map((model) => ({ id: model.id, label: model.display_name || model.id }));
  return openAiModels
    .parse(value)
    .data.map((model) => ({ id: model.id, label: model.id }))
    .sort((a, b) => a.id.localeCompare(b.id));
}
