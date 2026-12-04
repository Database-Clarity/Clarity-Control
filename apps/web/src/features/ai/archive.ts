import { apiRequest } from '../../services/apiAuth';
import { useAuthStore } from '../../stores/auth';

/**
 * One stored draft/final pair (AI spec 13 Q2, S6): the owner's AI proposal, the English actually
 * saved beside it, each change's fate and notes, and one note on the whole draft. Plain text (it
 * is public-data-derived); the Worker accepts it only from the owner and only with an AI grant.
 */
export interface ArchivedProposal {
  hash: number;
  model: string;
  /** Git blob SHA-1 of the style guide the run read. */
  guideSha: string;
  proposed: string;
  saved: string;
  changes: readonly {
    old: string;
    new: string;
    decision: 'kept' | 'undone';
    note: string;
  }[];
  note: string;
}

async function send(row: ArchivedProposal): Promise<boolean> {
  const response = await apiRequest('/ai/proposals', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(row),
  });
  return response.ok;
}

/**
 * Fire-and-forget, one retry: a failed post never blocks, delays, or fails Save. Only the owner's
 * browser posts (the `/me` flag); the Worker refuses everyone else anyway.
 */
export function postArchivedProposal(row: ArchivedProposal): void {
  if (useAuthStore.getState().user?.aiArchive !== true) return;
  void (async () => {
    try {
      if (await send(row)) return;
    } catch {
      // Retried once below.
    }
    try {
      await send(row);
    } catch {
      // Dropped: the archive is best effort and must never surface in the editor.
    }
  })();
}
