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

/**
 * Reasoning levels (AI brief item 5). Anthropic has a fixed set and defaults to medium.
 * OpenAI-style levels come only from the provider's own model list, so there is no fixed list;
 * the empty string means "Provider default" (send nothing, also what an old key stores).
 */
export const anthropicEfforts = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type AnthropicEffort = (typeof anthropicEfforts)[number];
/** The value as a level Anthropic accepts; anything else keeps today's medium. */
export function anthropicEffortOf(value: string): AnthropicEffort {
  return (anthropicEfforts as readonly string[]).includes(value)
    ? (value as AnthropicEffort)
    : 'medium';
}
/**
 * The levels an Anthropic model marks supported under `capabilities.effort` (the live Models API
 * names one `{supported}` entry per level, not an array). None named means the fixed set stands.
 */
export function effortLevelsOf(value: unknown): AnthropicEffort[] | undefined {
  const effort = value as Record<string, { supported?: unknown } | null> | undefined;
  const levels = anthropicEfforts.filter((level) => effort?.[level]?.supported === true);
  return levels.length ? levels : undefined;
}
/** Display names for the levels; anything unreported is shown as its raw value. */
export const effortLabels: Record<string, string> = {
  '': 'Provider default',
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

const levelList = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const levels = value.filter((level): level is string => typeof level === 'string');
  return levels.length ? levels : undefined;
};

/**
 * The reasoning levels a model lists (item 5). OpenCode Zen/Go: `capabilities.reasoning.effort`,
 * with `default: {type: "effort", value}`; OpenRouter: top-level `reasoning.supported_efforts`,
 * with `default_effort`. No reported list means no levels, never a guess.
 */
export function reasoningOf(row: Record<string, unknown>): {
  efforts?: string[];
  defaultEffort?: string;
} {
  const capabilities = row.capabilities as
    | {
        reasoning?: {
          supported?: boolean;
          effort?: unknown;
          default?: { type?: string; value?: unknown };
        };
      }
    | undefined;
  const reasoning = row.reasoning as
    { supported_efforts?: unknown; default_effort?: unknown } | undefined;
  const openCode = capabilities?.reasoning;
  const efforts =
    openCode?.supported === false
      ? undefined
      : (levelList(openCode?.effort) ?? levelList(reasoning?.supported_efforts));
  const ownDefault = openCode?.default;
  const defaultEffort =
    (ownDefault?.type === 'effort' && typeof ownDefault.value === 'string'
      ? ownDefault.value
      : undefined) ??
    (typeof reasoning?.default_effort === 'string' ? reasoning.default_effort : undefined);
  return {
    ...(efforts ? { efforts } : {}),
    ...(defaultEffort ? { defaultEffort } : {}),
  };
}

/** Whether a model takes the JSON-schema reply: OpenRouter's list, or OpenCode's own flag. */
export function structuredOf(row: Record<string, unknown>): boolean {
  const capabilities = row.capabilities as { structured_output?: unknown } | undefined;
  const parameters = Array.isArray(row.supported_parameters) ? row.supported_parameters : [];
  return (
    capabilities?.structured_output === true ||
    parameters.includes('response_format') ||
    parameters.includes('structured_outputs')
  );
}

/** The Add form's provider presets: each fills the stored kind and (for OpenAI-style) base URL. */
export interface AiPreset {
  id: string;
  label: string;
  kind: AiKind;
  /** The host the preset saves; Custom has none and takes a typed URL. */
  baseUrl?: string;
}
export const aiPresets: readonly AiPreset[] = [
  { id: 'anthropic', label: 'Anthropic', kind: 'anthropic' },
  { id: 'openai', label: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1' },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    kind: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
  },
  {
    id: 'opencode-zen',
    label: 'OpenCode Zen',
    kind: 'openai',
    baseUrl: 'https://opencode.ai/zen/v1',
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    kind: 'openai',
    baseUrl: 'https://opencode.ai/inference/go/v1',
  },
  { id: 'custom', label: 'Custom', kind: 'openai' },
];

/** The preset a stored key was added with, matching its base URL without the trailing slash. */
export function aiPresetOf(key: Pick<AiKey, 'kind' | 'baseUrl'>): AiPreset | undefined {
  if (key.kind === 'anthropic') return aiPresets[0];
  const base = key.baseUrl.replace(/\/+$/, '').toLowerCase();
  return aiPresets.find(
    (preset) =>
      preset.kind === 'openai' && preset.baseUrl?.replace(/\/+$/, '').toLowerCase() === base,
  );
}

const aiKeySchema = z.object({
  id: z.string(),
  kind: z.enum(['anthropic', 'openai']),
  label: z.string(),
  baseUrl: z.string(),
  last4: z.string(),
  defaultModel: z.string(),
  /** The per-run default level (item 5); an old row has ''. */
  defaultEffort: z.string().optional().default(''),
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

/** Only the label, the default model, and the default effort change; a key and its host stay bound. */
export async function updateAiKey(
  id: string,
  change: { label: string; defaultModel: string; defaultEffort?: string },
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
  /** The reasoning levels the model's list reports, and the model's own default (item 5). */
  efforts?: string[];
  defaultEffort?: string;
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
          effort: z.object({ supported: z.boolean() }).passthrough().optional(),
        })
        .nullish(),
    }),
  ),
});
const openAiModels = z.object({ data: z.array(z.object({ id: z.string() }).passthrough()) });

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
      .map((model) => {
        const efforts = effortLevelsOf(model.capabilities?.effort);
        return {
          id: model.id,
          label: model.display_name || model.id,
          ...(efforts ? { efforts } : {}),
        };
      });
  return openAiModels
    .parse(value)
    .data.map((model) => ({ id: model.id, label: model.id, ...reasoningOf(model) }))
    .sort((a, b) => a.id.localeCompare(b.id));
}
