import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listModels, type AiKey } from './relay';

const apiRequest = vi.hoisted(() =>
  vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
);
vi.mock('../../services/apiAuth', () => ({ apiRequest }));

const key: AiKey = {
  id: 'k1',
  kind: 'openai',
  label: 'Go',
  baseUrl: 'https://opencode.ai/inference/go/v1/',
  last4: '1234',
  defaultModel: '',
  defaultEffort: '',
  createdAt: '2026-12-01T00:00:00Z',
};
const anthropicKey: AiKey = { ...key, kind: 'anthropic', baseUrl: '' };

const rows = (data: readonly Record<string, unknown>[]) =>
  apiRequest.mockResolvedValue(Response.json({ data }));

beforeEach(() => apiRequest.mockReset());

describe('listModels', () => {
  it('reads OpenCode reasoning, its default, and structured_output', async () => {
    rows([
      {
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash',
        capabilities: {
          reasoning: {
            supported: true,
            effort: ['low', 'high', 'max'],
            default: { type: 'effort', value: 'high' },
          },
          structured_output: true,
        },
      },
      { id: 'plain-model' },
    ]);
    expect(await listModels(key)).toEqual([
      {
        id: 'deepseek-v4.1-flash',
        label: 'DeepSeek V4.1 Flash',
        structured: true,
        efforts: ['low', 'high', 'max'],
        defaultEffort: 'high',
      },
      { id: 'plain-model', label: 'plain-model', structured: false },
    ]);
  });

  it('reads OpenRouter supported_efforts and default_effort', async () => {
    rows([
      {
        id: 'vendor/model',
        reasoning: {
          mandatory: false,
          supported_efforts: ['max', 'high', 'medium', 'low', 'none'],
          default_effort: 'medium',
        },
      },
    ]);
    expect(await listModels(key)).toEqual([
      {
        id: 'vendor/model',
        label: 'vendor/model',
        structured: false,
        efforts: ['max', 'high', 'medium', 'low', 'none'],
        defaultEffort: 'medium',
      },
    ]);
  });

  it('reads the Anthropic per-level effort flags', async () => {
    rows([
      {
        id: 'claude-opus-4-6',
        display_name: 'Claude Opus 4.6',
        capabilities: {
          thinking: { types: { adaptive: { supported: true } } },
          effort: {
            supported: true,
            low: { supported: true },
            medium: { supported: true },
            high: { supported: true },
            xhigh: { supported: false },
            max: { supported: true },
          },
        },
      },
      {
        id: 'claude-sonnet-4-6',
        display_name: 'Claude Sonnet 4.6',
        capabilities: {
          thinking: { types: { adaptive: { supported: true } } },
          effort: { supported: true },
        },
      },
    ]);
    expect(await listModels(anthropicKey)).toEqual([
      {
        id: 'claude-opus-4-6',
        label: 'Claude Opus 4.6',
        structured: true,
        efforts: ['low', 'medium', 'high', 'max'],
      },
      { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', structured: true },
    ]);
  });

  it('offers no levels when the provider does not report any', async () => {
    rows([
      { id: 'off', capabilities: { reasoning: { supported: false, effort: ['high'] } } },
      { id: 'empty', capabilities: { reasoning: { supported: true, effort: [] } } },
    ]);
    expect(await listModels(key)).toEqual([
      { id: 'off', label: 'off', structured: false },
      { id: 'empty', label: 'empty', structured: false },
    ]);
  });
});
