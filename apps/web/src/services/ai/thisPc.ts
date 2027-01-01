import type { AiKey } from './keys';

/**
 * "This PC": the helper in tools/local-ai, which drafts with the Claude Code on the person's own
 * computer. The browser calls it directly. The pairing code stays in this browser.
 */
const base = 'http://127.0.0.1:47811/v1';
const storageName = 'clarity-this-pc-code';

export const thisPcCode = (): string => {
  try {
    return localStorage.getItem(storageName) ?? '';
  } catch {
    return '';
  }
};
export function saveThisPcCode(code: string) {
  if (code) localStorage.setItem(storageName, code);
  else localStorage.removeItem(storageName);
}

/** It stands in the key list like a stored key; its id never reaches the Worker. */
export const thisPcKey: AiKey = {
  id: 'this-pc',
  kind: 'openai',
  label: 'This PC',
  baseUrl: base,
  last4: '',
  defaultModel: 'opus',
  defaultEffort: 'medium',
  createdAt: '',
};

export const notRunning =
  'The helper on this PC does not answer. Start it with “node tools/local-ai/helper.mjs”, and choose Allow if the browser asks.';
export const notAllowed =
  'The browser does not let this site reach your PC. Allow it in the site settings, left of the address, and try again.';

/** Whether the person told the browser No. Chrome, Edge, and Firefox ask once, and remember it. */
async function refused(): Promise<boolean> {
  for (const name of ['loopback-network', 'local-network-access'])
    try {
      const { state } = await navigator.permissions.query({ name: name as PermissionName });
      return state === 'denied';
    } catch {
      // This browser does not know the name.
    }
  return false;
}

/** One call to the helper. Any problem is an Error with a sentence for the person. */
export async function thisPcRequest(
  path: '/models' | '/chat/completions',
  init: RequestInit = {},
  code = thisPcCode(),
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(base + path, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${code}` },
      credentials: 'omit',
      // The browser asks the person before a site may reach their own computer.
      targetAddressSpace: 'loopback',
    } as RequestInit);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new Error((await refused()) ? notAllowed : notRunning);
  }
  if (response.ok) return response;
  const body = (await response.json().catch(() => null)) as {
    error?: { message?: string };
  } | null;
  throw new Error(body?.error?.message ?? `The helper answered with HTTP ${response.status}.`);
}
