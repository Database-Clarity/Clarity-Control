import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { findElementTags, markupCommentContext, resolveAlias, type Tooltip } from '@clarity/core';
import { useDataStore, type EditorData } from '../../stores/data';
import { keywordsNamed } from '../editor/suggest/typedSymbols';
import { whenIdle } from '../editor/WorkingDiffPanel';
import { isActiveTarget } from './associations';

/** The canonical keywords element-tagged in `text`, in text order; ambiguous names are left out. */
export function taggedKeywords(data: EditorData, text: string): number[] {
  const found = new Set<number>();
  for (const tag of findElementTags(markupCommentContext(text).text)) {
    const entries = new Set(
      keywordsNamed(tag.text)
        .map((hash) => resolveAlias(hash, data.aliases))
        .filter((hash) => data.items[hash]?.categoryId === 'verbs' && isActiveTarget(data, hash)),
    );
    if (entries.size === 1) for (const hash of entries) found.add(hash);
  }
  return [...found];
}

/** Dismissed suggestions ("tooltip:keyword"), kept on this device only. */
const storageKey = 'clarity-keyword-dismissals:v1';
const maxDismissals = 2000;

function readDismissals(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(stored)
      ? stored.filter((entry): entry is string => typeof entry === 'string').slice(-maxDismissals)
      : [];
  } catch {
    return [];
  }
}

export const useDismissedKeywords = create<{ dismissed: ReadonlySet<string> }>(() => ({
  dismissed: new Set(readDismissals()),
}));

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === storageKey || event.key === null)
      useDismissedKeywords.setState({ dismissed: new Set(readDismissals()) });
  });
}

const dismissalOf = (data: EditorData, tooltip: number, keyword: number) =>
  `${resolveAlias(tooltip, data.aliases)}:${resolveAlias(keyword, data.aliases)}`;

export function dismissKeyword(data: EditorData, tooltip: number, keyword: number): void {
  const entry = dismissalOf(data, tooltip, keyword);
  // Read again first: another tab may have dismissed something since.
  const merged = new Set([...useDismissedKeywords.getState().dismissed, ...readDismissals()]);
  merged.delete(entry);
  merged.add(entry);
  const kept = [...merged].slice(-maxDismissals);
  useDismissedKeywords.setState({ dismissed: new Set(kept) });
  try {
    localStorage.setItem(storageKey, JSON.stringify(kept));
  } catch {
    // Private mode or a full quota: the dismissal still holds for this visit.
  }
}

const none: number[] = [];

/**
 * The keywords tagged in the tooltip's current English text that it does not list yet. The text is
 * read in idle time after an edit, never inside a keystroke.
 */
export function useKeywordSuggestions(tooltip: Tooltip | undefined, enabled: boolean): number[] {
  const data = useDataStore((state) => state.data);
  const dismissed = useDismissedKeywords((state) => state.dismissed);
  const [tagged, setTagged] = useState({ hash: 0, keywords: none });
  const hash = tooltip?.hash;
  const text = tooltip?.text.en?.text ?? '';
  useEffect(() => {
    if (!enabled || !data || hash === undefined) return;
    let cancelled = false;
    const cancel = whenIdle(() => {
      if (cancelled) return;
      const keywords = taggedKeywords(data, text);
      setTagged((last) =>
        last.hash === hash && last.keywords.join() === keywords.join() ? last : { hash, keywords },
      );
    });
    return () => {
      cancelled = true;
      cancel();
    };
  }, [data, enabled, hash, text]);
  if (!enabled || !data || !tooltip || tagged.hash !== hash || !tagged.keywords.length) return none;
  const listed = new Set(
    [tooltip.hash, ...tooltip.associated.map((entry) => entry.hash)].map((entry) =>
      resolveAlias(entry, data.aliases),
    ),
  );
  return tagged.keywords.filter(
    (keyword) => !listed.has(keyword) && !dismissed.has(dismissalOf(data, tooltip.hash, keyword)),
  );
}
