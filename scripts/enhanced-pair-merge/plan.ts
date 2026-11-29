import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { enhancedPublishPairs, tooltipSchema } from '@clarity/core';

export const read = (file: string) => readFileSync(file, 'utf8');
export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
export const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
export const exclusive = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { flag: 'wx' });
};
export const paths = enhancedPublishPairs
  .flatMap(({ base, enhanced }) => [base, enhanced])
  .map((hash) => `tooltips/${hash}.json`);

export interface Plan {
  head: string;
  changes: { path: string; before: string; after: string }[];
}

export function approvedPlan(file: string, digest: string): Plan {
  const bytes = read(file);
  if (sha256(bytes) !== digest) throw new Error('The plan does not match its approved SHA-256');
  const plan = JSON.parse(bytes) as Plan;
  if (
    !/^[a-f0-9]{40}$/.test(plan.head) ||
    plan.changes.map((change) => change.path).join() !== paths.join()
  )
    throw new Error('Unexpected editor-data head or paths in the plan');
  return plan;
}

export function planMerge(
  data: string,
  head: string,
  census: {
    rows: {
      base: number;
      variant: number;
      baseTexts: { en: string };
      enhancedTexts: { en: string };
    }[];
  },
  proposals: { base: number; proposal: string }[],
): Plan {
  if (!/^[a-f0-9]{40}$/.test(head)) throw new Error('Use a full editor-data commit SHA');
  const changes = enhancedPublishPairs.flatMap(({ base, enhanced, name, movedBlock }) => {
    const censusPair = census.rows.find(
      ({ base: hash, variant }) => hash === base && variant === enhanced,
    );
    const merged = proposals.find(({ base: hash }) => hash === base)?.proposal;
    if (!censusPair || !merged?.endsWith(movedBlock))
      throw new Error(`Missing approved source for ${name}`);
    return [
      { hash: base, from: censusPair.baseTexts.en, to: merged },
      { hash: enhanced, from: censusPair.enhancedTexts.en, to: `import main from ${base}` },
    ].map(({ hash, from, to }) => {
      const path = `tooltips/${hash}.json`;
      const before = read(join(data, path));
      const raw = JSON.parse(before);
      const tooltip = tooltipSchema.parse(raw);
      if (tooltip.hash !== hash || tooltip.text.en?.text !== from || from === to)
        throw new Error(`Saved English changed since the approved census in ${path}; re-plan it`);
      // Keep authored stamps, translations, and metadata. Replace only the English JSON string.
      const text = `"text": ${JSON.stringify(from)}`;
      const edits = before.split(text);
      if (edits.length !== 2) throw new Error(`English text is not a unique byte match in ${path}`);
      const after = edits.join(`"text": ${JSON.stringify(to)}`);
      raw.text.en.text = to;
      if (json(JSON.parse(after)) !== json(raw)) throw new Error(`Non-English change in ${path}`);
      return { path, before, after };
    });
  });
  return { head, changes };
}
