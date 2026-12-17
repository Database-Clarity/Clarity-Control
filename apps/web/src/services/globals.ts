import type { GlobalRecord, Lang } from '@clarity/core';

export type GlobalActor = {
  role: 'trial' | 'translator' | 'editor' | 'maintainer';
  languages: Lang[];
} | null;
export type GlobalEntry = GlobalRecord;
export type GlobalResult<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'conflict' | 'retry' | 'invalid' | 'forbidden'; message: string };
