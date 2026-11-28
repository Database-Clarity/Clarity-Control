import { useContext, useMemo } from 'react';
import { UNSAFE_LocationContext } from 'react-router-dom';
import type { Lang } from '@clarity/core';
import type { Marks, MarkType } from '@clarity/core/marks';
import type { User } from '../../services/api';
import { useAuthStore } from '../../stores/auth';
import { defaultLanguage } from '../tooltip/language';
import { WorkspaceLanguageContext } from '../tooltip/WorkspaceLanguage';
import type { MarksIndex } from './finder';
import { noEntryMarks, useMarksStore } from './store';

export function useMarkView(search?: string) {
  const user = useAuthStore((state) => state.user);
  const route = useContext(UNSAFE_LocationContext)?.location.search;
  const remembered = useContext(WorkspaceLanguageContext)?.[0];
  return {
    role: user?.role,
    lang: defaultLanguage(user, new URLSearchParams(search ?? route), remembered),
  };
}

export function markTypeVisible(type: MarkType, role: User['role'] | undefined, lang: Lang) {
  return (
    (!type.scope?.roles || (!!role && type.scope.roles.includes(role))) &&
    (!type.scope?.languages || type.scope.languages.includes(lang))
  );
}

export function scopedMarks(
  marks: Marks,
  index: MarksIndex,
  role: User['role'] | undefined,
  lang: Lang,
) {
  const types = marks.types.filter((type) => markTypeVisible(type, role, lang));
  if (types.length === marks.types.length) return { marks, index };
  const ids = new Set(types.map((type) => type.id));
  const scopedIndex = new Map(
    [...index].flatMap(([hash, rows]) => {
      const visible = rows.filter((row) => ids.has(row.type));
      return visible.length ? [[hash, visible] as const] : [];
    }),
  );
  const entries = Object.fromEntries(
    Array.from(scopedIndex.keys(), (hash) => [
      hash,
      marks.entries[hash].filter((entry) => ids.has(entry.type)),
    ]),
  );
  return { marks: { ...marks, types, entries }, index: scopedIndex };
}

export function useVisibleEntryMarks(hash: number | undefined, language?: Lang) {
  const { role, lang } = useMarkView();
  const types = useMarksStore((state) => state.marks.types);
  const entries = useMarksStore((state) =>
    hash === undefined ? noEntryMarks : (state.index.get(hash) ?? noEntryMarks),
  );
  return useMemo(() => {
    if (!entries.length || !types.some((type) => type.scope)) return entries;
    const shown = new Set(
      types.filter((type) => markTypeVisible(type, role, language ?? lang)).map((type) => type.id),
    );
    return entries.filter((entry) => shown.has(entry.type));
  }, [types, entries, role, language, lang]);
}
