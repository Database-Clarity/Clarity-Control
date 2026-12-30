import { z } from 'zod';
import { apiRequest } from '../apiAuth';
import type { DraftKey } from '../draftKeys';
import { browserId, useLateSaves } from './lateSaves';

/**
 * A save the Worker keeps a note about (apps/worker/src/saveNotes.ts), so that the page may close
 * once `onSafe(true)` came: its outcome then waits for the next visit, on any device.
 */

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
  const browser = browserId(true);
  return new URLSearchParams({
    note: id,
    keys: listed.join(','),
    ...(listed.length < keys.length ? { more: String(keys.length - listed.length) } : {}),
    ...(browser ? { browser } : {}),
  });
}

const lineSchema = z.union([
  z.object({ safe: z.literal(true) }),
  z.object({ status: z.number(), date: z.string() }),
]);

/**
 * Posts a save and gives back its answer as any other request does. `onSafe(false)` takes the
 * words back: the save was refused or its answer was lost, and the page has to say so or send it
 * again.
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
      onSafe(false);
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
  if (!answer) {
    onSafe(false);
    throw new TypeError('Failed to fetch');
  }
  if (answer.status >= 400) {
    onSafe(false);
    // The open page tells the person: the next visit does not repeat it.
    useLateSaves.getState().seen([id]);
  }
  return new Response(text, {
    status: answer.status,
    headers: { 'Content-Type': 'application/json', Date: answer.date },
  });
}
