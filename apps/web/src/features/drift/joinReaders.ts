import { extractBlocks, markupImports, type AliasJoinPreview, type Tooltip } from '@clarity/core';
import type { EditorData } from '../../stores/data';

const exported = (tooltip: Tooltip | null, lang: string) => {
  const cell = tooltip?.text[lang as keyof Tooltip['text']] ?? tooltip?.text.en;
  return extractBlocks(cell?.text ?? '', 'export');
};

/** A tooltip that imports a part of a perk's text which the entry it joins does not have. */
export interface BrokenReader {
  hash: number;
  part: string;
  from: number;
}

/**
 * The tooltips a join would break, from the loaded texts. These can be minutes old, so the
 * publisher checks the same again and holds such a publish (retainedReaders in selection.ts).
 */
export function brokenReaders(
  pairs: AliasJoinPreview['pairs'],
  tooltips: EditorData['bundle']['tooltips'],
): BrokenReader[] {
  const joining = new Map(pairs.map((pair) => [pair.member, pair]));
  return Object.values(tooltips).flatMap((reader) => {
    if (joining.has(reader.hash)) return [];
    const found = new Map<string, BrokenReader>();
    for (const [lang, cell] of Object.entries(reader.text))
      for (const line of markupImports(cell?.text ?? '')) {
        const [, names, hash] = /^import ([A-z0-9 ]+?) from (\d+) *$/.exec(line) ?? [];
        const pair = joining.get(Number(hash));
        if (!pair || !names) continue;
        const had = exported(pair.before, lang);
        const has = exported(pair.after, lang);
        for (const part of names.split(' '))
          if (Object.hasOwn(had, part) && !Object.hasOwn(has, part))
            found.set(`${part} ${hash}`, { hash: reader.hash, part, from: pair.member });
      }
    return [...found.values()];
  });
}
