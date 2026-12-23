import type { Tooltip } from '@clarity/core';
import type { SaveConflict } from '../../services/api';
import { getHistory, getVersion } from '../../services/history';
import { fieldLanguage, isTextField } from './rebase';

const linesOf = (tooltip: Tooltip, field: string) =>
  new Set(tooltip.text[fieldLanguage(field)]?.text.split(/\r?\n/).filter((line) => line.trim()));

/**
 * Names the texts where my new lines were saved before and somebody removed them since. A save
 * that still starts from before that (a Retry after a lost answer, or drafts of a tab left open)
 * would bring them back as if they were new. Only the history knows, so a conflict asks it. When
 * it cannot be read, the conflict stays as it is.
 */
export async function withReturning(
  conflict: SaveConflict,
): Promise<SaveConflict & { returning?: string[] }> {
  const { hash, global, base, head, next } = conflict;
  if (global || !base || !head) return conflict;
  const added = conflict.fields.filter(isTextField).flatMap((field) => {
    const [before, now] = [linesOf(base, field), linesOf(head, field)];
    const lines = [...linesOf(next, field)].filter((line) => !before.has(line) && !now.has(line));
    return lines.length ? [{ field, lines }] : [];
  });
  if (!added.length) return conflict;
  try {
    // A text can be stamped up to five minutes ahead of its commit.
    const since =
      Math.max(...Object.values(base.text).map((entry) => Date.parse(entry.updatedAt))) -
      5 * 60_000;
    // The question must not wait for a read that hangs.
    const signal = AbortSignal.timeout(10_000);
    const commits = (await getHistory(hash, 1, signal)).commits.filter(
      ({ date }) => !date || Date.parse(date) >= since,
    );
    const saved = await Promise.all(
      commits.map(({ commit }) => getVersion(hash, commit, signal).catch(() => null)),
    );
    const returning = added
      .filter(({ field, lines }) =>
        saved.some(
          (version) => version && lines.some((line) => linesOf(version.tooltip, field).has(line)),
        ),
      )
      .map(({ field }) => field);
    return returning.length ? { ...conflict, returning } : conflict;
  } catch {
    return conflict;
  }
}
