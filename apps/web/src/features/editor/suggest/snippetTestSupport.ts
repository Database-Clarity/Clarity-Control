import { markupSnippetExamples } from '@clarity/core';
import type { ScopedMarkupGlobals } from '../markupScope';
import { markupEntries as liveMarkupEntries } from '../markupRow/entries';
import { emptyCatalogue, snippetScope, useSnippetCatalogue } from './custom';

export const migratedRows = markupSnippetExamples.map(({ id, label, template, keywords }) => ({
  id: `team:${id}`,
  label,
  template,
  keywords,
}));

export function seedMigratedSnippets() {
  useSnippetCatalogue.setState({
    account: null,
    byLang: {
      en: {
        ...emptyCatalogue,
        team: markupSnippetExamples.map((snippet) => {
          const { enhanced, link } = snippetScope({ ...snippet, id: `team:${snippet.id}` });
          return { snippet, enhanced, link, source: 'team', established: true, english: false };
        }),
      },
    },
  });
}

export function markupEntries(globals: ScopedMarkupGlobals, text?: string) {
  return liveMarkupEntries(globals, text, markupSnippetExamples);
}
