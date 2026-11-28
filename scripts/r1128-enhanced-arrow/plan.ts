// Read-only planner for the remaining authored #e spellings. The original
// migration's hand edits are historical and must never be replayed.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  globalRecordSchema,
  markupCommentContext,
  tooltipSchema,
  variableReferences,
} from '../../packages/core/src/index.js';
import { readTooltipFiles } from '../enhanced-arrow/exportAll.js';
import { rewriteLegacyArrow } from '../enhanced-arrow/rewrite.js';
import { sha256 } from '../mult-write/rewrite.js';

function requireCensusedSpelling(location: string, source: string, globalBody = false) {
  const { text } = markupCommentContext(source);
  for (const ref of variableReferences(text)) {
    if (/^e\d+$/.test(ref.name) || (ref.name === 'e' && (ref.braced || globalBody)))
      throw new Error(
        `${location} needs a fresh resolver census for ${text.slice(ref.from, ref.to)}`,
      );
  }
}

const [data, output] = process.argv.slice(2);
if (!data || !output) throw new Error('Usage: plan.ts <editor-data archive> <new plan.json>');
const globals = join(data, 'globals/entries');
for (const name of readdirSync(globals)) {
  const entry = globalRecordSchema.parse(JSON.parse(readFileSync(join(globals, name), 'utf8')));
  if (entry.tombstone) continue;
  for (const [lang, definition] of Object.entries(entry.definitions))
    if (definition) requireCensusedSpelling(`${entry.id}/${lang}`, definition.body, true);
}

const changes = [];
for (const [path, before] of Object.entries(readTooltipFiles(data))) {
  const stored = JSON.parse(before);
  const tooltip = tooltipSchema.parse(stored);
  if (path !== `tooltips/${tooltip.hash}.json`) throw new Error(`${path}: hash mismatch`);
  const expected = structuredClone(stored);
  const texts = [];
  let after = before;
  for (const [lang, entry] of Object.entries(tooltip.text)) {
    if (!entry) continue;
    requireCensusedSpelling(`${path}/${lang}`, entry.text);
    const result = rewriteLegacyArrow(entry.text);
    if (result.text === entry.text) continue;
    // Files can have hand-authored formatting or no final newline. Replace just
    // the serialized string, and verify that it was the intended JSON field.
    const literal = JSON.stringify(entry.text);
    const at = after.indexOf(literal);
    if (at < 0 || at !== after.lastIndexOf(literal))
      throw new Error(`${path}/${lang}: no unique encoded source string`);
    after = after.slice(0, at) + JSON.stringify(result.text) + after.slice(at + literal.length);
    expected.text[lang].text = result.text;
    texts.push({ lang, arrows: result.rewritten.length });
  }
  if (!texts.length) continue;
  const parsed = JSON.parse(after);
  tooltipSchema.parse(parsed);
  if (!isDeepStrictEqual(parsed, expected)) throw new Error(`${path}: unintended JSON change`);
  changes.push({
    path,
    before,
    after,
    beforeSha256: sha256(before),
    afterSha256: sha256(after),
    texts,
  });
}

const bytes = `${JSON.stringify({ changes }, null, 1)}\n`;
writeFileSync(output, bytes, { flag: 'wx' });
console.log(
  JSON.stringify(
    {
      planSha256: sha256(bytes),
      files: changes.length,
      arrows: changes
        .flatMap((change) => change.texts)
        .reduce((total, text) => total + text.arrows, 0),
    },
    null,
    2,
  ),
);
