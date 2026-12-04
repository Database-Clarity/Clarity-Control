// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as keysApi from '../../services/ai/keys';
import type { User } from '../../services/api';
import { useAuthStore } from '../../stores/auth';
import { AiKeys } from './AiKeys';
import { SettingsContent } from './SettingsContent';

vi.mock('../../services/ai/keys', async (original) => ({
  ...(await original<typeof keysApi>()),
  listAiKeys: vi.fn(),
  addAiKey: vi.fn(),
  updateAiKey: vi.fn(),
  deleteAiKey: vi.fn(),
  listAiModels: vi.fn(),
}));

const stored: keysApi.AiKey = {
  id: 'a'.repeat(32),
  kind: 'anthropic',
  label: 'Mine',
  baseUrl: 'https://api.anthropic.com/v1/',
  last4: '1234',
  defaultModel: '',
  defaultEffort: '',
  createdAt: '2026-12-03T00:00:00Z',
};
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(keysApi.listAiKeys).mockResolvedValue([stored]);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const button = (text: string) =>
  [...host.querySelectorAll('button')].find(
    (element) => element.textContent === text || element.getAttribute('aria-label') === text,
  );
const click = (text: string) =>
  act(async () => {
    const element = button(text);
    if (!element) throw new Error(`No button ${text}`);
    element.click();
  });
const field = (label: string) =>
  [...host.querySelectorAll('label')]
    .find((element) => element.textContent?.startsWith(label))!
    .querySelector<HTMLInputElement | HTMLSelectElement>('input, select')!;
const baseUrlField = () =>
  [...host.querySelectorAll('label')].some((element) => element.textContent?.startsWith('Base URL'));
async function type(element: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    const prototype =
      element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    );
  });
}

describe('AI keys in Settings', () => {
  it('shows the section only to people with AI access', async () => {
    for (const [user, shown] of [
      [{ id: 1, login: 'a', role: 'maintainer', ai: 'own-key' }, true],
      [{ id: 2, login: 'b', role: 'editor', ai: 'own-key' }, true],
      [{ id: 3, login: 'c', role: 'editor', ai: null }, false],
      [{ id: 4, login: 'd', role: 'editor' }, false],
      [null, false],
    ] as const) {
      useAuthStore.setState({ user: user as User | null, loading: false });
      await act(async () => root.render(<SettingsContent />));
      expect(host.textContent?.includes('AI drafting')).toBe(shown);
    }
  });

  it('lists keys without the key itself and adds one only after the spend-limit confirmation', async () => {
    const added = {
      ...stored,
      id: 'b'.repeat(32),
      label: 'Router',
      kind: 'openai' as const,
      baseUrl: 'https://openrouter.ai/api/v1/',
    };
    vi.mocked(keysApi.addAiKey).mockResolvedValue(added);
    await act(async () => root.render(<AiKeys />));
    expect(host.textContent).toContain('Mine');
    expect(host.textContent).toContain('Anthropic · …1234 · no default model');
    expect(host.textContent).toContain('1 of 10');
    await click('Add key');
    expect(baseUrlField()).toBe(false);
    await type(field('Provider'), 'openrouter');
    await type(field('Label'), 'Router');
    await type(field('Key'), 'sk-or-test-key-9999');
    expect(field('Key').type).toBe('password');
    expect(button('Save key')!.disabled).toBe(true);
    await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
    expect(button('Save key')!.disabled).toBe(false);
    await act(async () => host.querySelector('form')!.requestSubmit());
    expect(keysApi.addAiKey).toHaveBeenCalledWith({
      kind: 'openai',
      label: 'Router',
      baseUrl: 'https://openrouter.ai/api/v1',
      key: 'sk-or-test-key-9999',
      defaultModel: '',
    });
    expect(host.querySelector('form')).toBeNull();
    expect(host.textContent).toContain('Saved “Router”.');
    expect(host.textContent).toContain('2 of 10');
  });

  it('types the Base URL only for a Custom preset', async () => {
    const added = {
      ...stored,
      id: 'c'.repeat(32),
      kind: 'openai' as const,
      baseUrl: 'https://ai.example.com/v1/',
    };
    vi.mocked(keysApi.addAiKey).mockResolvedValue(added);
    await act(async () => root.render(<AiKeys />));
    await click('Add key');
    await type(field('Provider'), 'custom');
    expect(baseUrlField()).toBe(true);
    await type(field('Label'), 'Mine host');
    await type(field('Base URL'), 'https://ai.example.com/v1');
    await type(field('Key'), 'sk-custom-test-0000');
    await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
    await act(async () => host.querySelector('form')!.requestSubmit());
    expect(keysApi.addAiKey).toHaveBeenCalledWith({
      kind: 'openai',
      label: 'Mine host',
      baseUrl: 'https://ai.example.com/v1',
      key: 'sk-custom-test-0000',
      defaultModel: '',
    });
  });

  it('keeps the form and shows the refusal when a save fails', async () => {
    vi.mocked(keysApi.addAiKey).mockRejectedValue(new Error('AI keys: Invalid base URL'));
    await act(async () => root.render(<AiKeys />));
    await click('Add key');
    await type(field('Label'), 'Mine 2');
    await type(field('Key'), 'sk-ant-test-0000');
    await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
    await act(async () => host.querySelector('form')!.requestSubmit());
    expect(host.querySelector('form')).not.toBeNull();
    expect(host.textContent).toContain('Invalid base URL');
  });

  it('picks the default model from the provider list, or takes a typed id when there is none', async () => {
    vi.mocked(keysApi.listAiModels).mockResolvedValue([{ id: 'claude-stub-5', label: 'Stub 5' }]);
    vi.mocked(keysApi.updateAiKey).mockImplementation(async (id, change) => ({
      ...stored,
      ...change,
    }));
    await act(async () => root.render(<AiKeys />));
    await click('Edit Mine');
    await type(field('Default model'), 'claude-stub-5');
    await act(async () => host.querySelector('form')!.requestSubmit());
    expect(keysApi.updateAiKey).toHaveBeenCalledWith(stored.id, {
      label: 'Mine',
      defaultModel: 'claude-stub-5',
      defaultEffort: 'medium',
    });
    expect(host.textContent).toContain('default claude-stub-5');
    vi.mocked(keysApi.listAiModels).mockRejectedValue(new Error('AI model list: refused'));
    await click('Edit Mine');
    expect(field('Default model')).toBeInstanceOf(HTMLInputElement);
    expect(host.textContent).toContain('The model list could not load');
    await click('Cancel');
    expect(host.querySelector('form')).toBeNull();
  });

  it('offers only the Anthropic effort levels the model list names', async () => {
    vi.mocked(keysApi.listAiModels).mockResolvedValue([
      { id: 'claude-stub-5', label: 'Stub 5', efforts: ['low', 'high'] },
    ]);
    await act(async () => root.render(<AiKeys />));
    await click('Edit Mine');
    await act(async () => {});
    await type(field('Default model'), 'claude-stub-5');
    const effort = field('Default effort');
    expect([...effort.querySelectorAll('option')].map((option) => option.textContent)).toEqual([
      'Low',
      'High',
    ]);
    expect(effort.value).toBe('low');
  });

  it('keeps a saved effort when the model list reports no levels', async () => {
    const openKey: keysApi.AiKey = {
      ...stored,
      kind: 'openai',
      baseUrl: 'https://openrouter.ai/api/v1/',
      defaultModel: 'gone',
      defaultEffort: 'high',
    };
    vi.mocked(keysApi.listAiKeys).mockResolvedValue([openKey]);
    vi.mocked(keysApi.listAiModels).mockResolvedValue([{ id: 'other', label: 'Other' }]);
    vi.mocked(keysApi.updateAiKey).mockImplementation(async (id, change) => ({
      ...openKey,
      ...change,
    }));
    await act(async () => root.render(<AiKeys />));
    await click('Edit Mine');
    await act(async () => {});
    expect(
      [...host.querySelectorAll('form label')].some((element) =>
        element.textContent?.startsWith('Default effort'),
      ),
    ).toBe(false);
    await act(async () => host.querySelector('form')!.requestSubmit());
    expect(keysApi.updateAiKey).toHaveBeenCalledWith(openKey.id, {
      label: 'Mine',
      defaultModel: 'gone',
      defaultEffort: 'high',
    });
  });

  it('deletes only after a second confirmation', async () => {
    vi.mocked(keysApi.deleteAiKey).mockResolvedValue();
    await act(async () => root.render(<AiKeys />));
    await click('Delete Mine');
    await click('Keep');
    expect(keysApi.deleteAiKey).not.toHaveBeenCalled();
    await click('Delete Mine');
    await click('Delete');
    expect(keysApi.deleteAiKey).toHaveBeenCalledWith(stored.id);
    expect(host.textContent).toContain('No AI keys yet');
  });
});
