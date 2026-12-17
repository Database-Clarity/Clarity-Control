import type { GlobalDefinition, GlobalRecord } from '@clarity/core';

export const fixtureHead = (value: number) => value.toString(16).padStart(40, '0');
const stamp = '2026-01-01T00:00:00Z';
function definition(
  body: string,
  lang: 'en' | 'fr',
  hash: 1 | 2 | 3,
  revision = 'r1',
): GlobalDefinition {
  return {
    body,
    revision,
    updatedAt: stamp,
    updatedBy: 'fixture',
    provenance: {
      repository: 'fixture',
      revision: 'source1',
      path: `tooltips/${hash}.json`,
      selector: ['text', lang, 'text'],
      spanConvention: 'decoded-utf16',
      hash,
      lang,
      from: 0,
      to: 1,
    },
  };
}
export const globalFixtureSnapshot: { head: string; entries: GlobalRecord[] } = {
  head: fixtureHead(1),
  entries: [
    {
      version: 1,
      id: 'g_damage0001',
      kind: 'variables',
      name: 'Damage',
      revision: 'r1',
      nameHistory: [],
      definitions: {
        en: definition('15%', 'en', 2, 'en1'),
        fr: { ...definition('15 %', 'fr', 2, 'fr1'), sourceRevision: 'en0' },
      },
    },
    {
      version: 1,
      id: 'g_title00001',
      kind: 'titles',
      name: 'Reload',
      revision: 'r1',
      nameHistory: [],
      definitions: {
        en: definition('Reloads the weapon.', 'en', 3, 'en1'),
      },
    },
  ],
};
