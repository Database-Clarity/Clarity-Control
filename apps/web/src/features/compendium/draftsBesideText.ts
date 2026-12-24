import { useState } from 'react';
import { useDraftStore } from '../../stores/drafts';
import type { Drafts } from '../../services/draftStorage';

type Entry = Drafts[string];

/** The same fields by identity, except the named ones. An edit spreads the draft it changes. */
function sameFields<T extends object>(a: T, b: T, except: (keyof T)[]) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof T)[]);
  for (const key of keys) if (a[key] !== b[key] && !except.includes(key)) return false;
  return true;
}
const sameEntry = (a: Entry | undefined, b: Entry) =>
  a === b ||
  (!!a && sameFields(a, b, ['next', 'changedAt']) && sameFields(a.next, b.next, ['text']));

/** Whether two states of the drafts differ in nothing but the texts being typed. */
export function sameBesideText(a: Drafts, b: Drafts) {
  if (a === b) return true;
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((key) => sameEntry(a[key], b[key]!));
}

/**
 * The drafts for work that reads no text (links, matches): the same object until something else
 * changes, so typing does not render it. Never read a draft's text or time from it.
 */
export function useDraftsBesideText(): Drafts {
  const [select] = useState(() => {
    let last: Drafts | undefined;
    return ({ drafts }: { drafts: Drafts }) =>
      (last = last && sameBesideText(last, drafts) ? last : drafts);
  });
  return useDraftStore(select);
}
