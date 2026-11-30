import { markupSnippetExamples } from '@clarity/core';
import { customSnippetScope } from '../../../../../../packages/core/src/customSnippets';
import type { ScopedMarkupGlobals } from '../markupScope';
import { markupEntries as liveMarkupEntries } from '../markupRow/entries';
import { emptyCatalogue, useSnippetCatalogue } from './custom';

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
          const { enhanced, link } = customSnippetScope(snippet.template);
          return { snippet, enhanced, link, source: 'team', established: true, english: false };
        }),
      },
    },
  });
}

export function markupEntries(globals: ScopedMarkupGlobals, text?: string) {
  return liveMarkupEntries(globals, text, markupSnippetExamples);
}
