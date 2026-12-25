import { z } from 'zod';
import { apiRequest } from '../apiAuth';
import type { DraftKey } from '../draftKeys';

/**
 * A save the Worker keeps a note about (apps/worker/src/saveNotes.ts), so that the page may close
 * once `onSafe(true)` came: its outcome then waits for the next visit, on any device.
 */

/** A save of this account that did not land, as the next visit reads it. */
export const lateSaveSchema = z.object({
  id: z.string(),
  at: z.number(),
  /** Tooltip hashes and global ids. `more` counts the ones a very large save leaves out. */
  keys: z.array(z.string()),
  more: z.number(),
  browser: z.string().nullable(),
  /** `lost`: it stopped without an outcome, and the data shows no trace of it. */
  ended: z.enum(['changed', 'failed', 'lost']),
  reason: z.string().nullable(),
});
export type LateSave = z.infer<typeof lateSaveSchema>;

const browserKey = 'clarity-save-browser';
/** A random id this browser made for itself: the drafts of a save with this id are here. */
export function browserId(): string | null {
  try {
    const known = localStorage.getItem(browserKey);
    if (known) return known;
    const made = crypto.randomUUID();
    localStorage.setItem(browserKey, made);
    return made;
  } catch {
    return null;
  }
}

/** How much of the address the keys may take. The rest of a larger save is only counted. */
const keysLimit = 6000;

function noteQuery(id: string, keys: readonly DraftKey[]): URLSearchParams {
  const listed: string[] = [];
  let length = 0;
  for (const key of keys) {
    length += String(key).length + 3;
    if (length > keysLimit) break;
    listed.push(String(key));
  }
  const browser = browserId();
  return new URLSearchParams({
    note: id,
    keys: listed.join(','),
    ...(listed.length < keys.length ? { more: String(keys.length - listed.length) } : {}),
    ...(browser ? { browser } : {}),
  });
}

/** The person has seen how these saves ended: no device shows them again. */
export async function saveSeen(ids: readonly string[]): Promise<void> {
  await apiRequest('/save/seen', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
    keepalive: true,
  }).catch(() => undefined);
}

const lineSchema = z.union([
  z.object({ safe: z.literal(true) }),
  z.object({ status: z.number(), date: z.string() }),
]);

/**
 * Posts a save and gives back its answer as any other request does. `onSafe(false)` takes the
 * words back: the save was refused, and the page has to say so or send it again.
 */
export async function postSave(
  path: string,
  body: string,
  keys: readonly DraftKey[],
  onSafe: (safe: boolean) => void,
  id: string = crypto.randomUUID(),
): Promise<Response> {
  const response = await apiRequest(
    `${path}${path.includes('?') ? '&' : '?'}${noteQuery(id, keys)}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body },
  );
  // An older Worker, or a refusal before the save began.
  if (!response.headers.get('Content-Type')?.startsWith('application/x-ndjson')) return response;
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let answer: { status: number; date: string } | undefined;
  for (let done = false; !done;) {
    const chunk = await reader.read().catch(() => {
      // Each browser names a lost connection differently here: errorMessage knows this one.
      throw new TypeError('Failed to fetch');
    });
    done = chunk.done;
    text += decoder.decode(chunk.value, { stream: !done });
    for (let end; !answer && (end = text.indexOf('\n')) >= 0; text = text.slice(end + 1)) {
      const line = lineSchema.parse(JSON.parse(text.slice(0, end)));
      if ('status' in line) answer = line;
      else onSafe(true);
    }
  }
  if (!answer) throw new TypeError('Failed to fetch');
  if (answer.status >= 400) {
    onSafe(false);
    void saveSeen([id]);
  }
  return new Response(text, {
    status: answer.status,
    headers: { 'Content-Type': 'application/json', Date: answer.date },
  });
}
