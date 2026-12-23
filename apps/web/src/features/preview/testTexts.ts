import type { MarkupLine, MarkupSpan } from '@clarity/core';

/** Every text a render or a published description holds, titles and tables included, in order. */
export function texts(value: unknown): string {
  if (Array.isArray(value)) return value.map(texts).join('');
  if (typeof value !== 'object' || value === null) return '';
  const part = value as Partial<
    MarkupLine & MarkupSpan & { rowContent: unknown; cellContent: unknown }
  >;
  return [
    part.text ?? '',
    part.link ?? '',
    part.title,
    part.linesContent,
    part.table,
    part.rowContent,
    part.cellContent,
  ]
    .map((entry) => (typeof entry === 'string' ? entry : texts(entry)))
    .join('');
}
