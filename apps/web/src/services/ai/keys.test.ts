import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listAiModels, type AiKey } from './keys';

const apiRequest = vi.hoisted(() =>
  vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
);
vi.mock('../api', () => ({ apiRequest }));

const key: AiKey = {
  id: 'k1',
  kind: 'anthropic',
  label: 'Mine',
  baseUrl: 'https://api.anthropic.com/v1/',
  last4: '1234',
  defaultModel: '',
  defaultEffort: '',
  createdAt: '2026-12-01T00:00:00Z',
};

beforeEach(() => apiRequest.mockReset());

describe('listAiModels', () => {
  it('reads the Anthropic per-level effort flags from a raw model list', async () => {
    apiRequest.mockResolvedValue(
      Response.json({
        data: [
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
            id: 'claude-old',
            display_name: 'Claude Old',
            capabilities: {
              thinking: { types: { adaptive: { supported: false } } },
              effort: { supported: false },
            },
          },
        ],
      }),
    );
    expect(await listAiModels(key)).toEqual([
      {
        id: 'claude-opus-4-6',
        label: 'Claude Opus 4.6',
        efforts: ['low', 'medium', 'high', 'max'],
      },
    ]);
  });

  it('reads OpenRouter reasoning levels and its default', async () => {
    apiRequest.mockResolvedValue(
      Response.json({
        data: [
          {
            id: 'vendor/model',
            reasoning: { supported_efforts: ['high', 'low'], default_effort: 'low' },
          },
        ],
      }),
    );
    expect(await listAiModels({ ...key, kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1/' }))
      .toEqual([
        {
          id: 'vendor/model',
          label: 'vendor/model',
          efforts: ['high', 'low'],
          defaultEffort: 'low',
        },
      ]);
  });
});
