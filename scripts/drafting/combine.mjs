// Usage: node scripts/drafting/combine.mjs <checkout of editor-drafts>
// Packs every single draft into all.json, which Review's Drafts view reads, and writes the date of
// each first draft into index.json. The single files stay the source: run this after each change of
// them, in the same or the next commit. Never commits or pushes.
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const blobSha = (text) => {
  const bytes = Buffer.from(text, 'utf8');
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
};

/** The two files for an index and its drafts by hash; fails when they do not belong together. */
export function combineDrafts(index, drafts) {
  const updates = new Map((index.updates ?? []).map((update) => [update.hash, update]));
  const listed = [...index.hashes, ...updates.keys()];
  const problems = [];
  for (const hash of listed) {
    const draft = drafts.get(hash);
    const update = updates.get(hash);
    if (draft?.hash !== hash) problems.push(`${hash}: no draft`);
    else if (!update && draft.basedOn !== undefined)
      problems.push(`${hash}: listed as first draft`);
    else if (
      update &&
      (update.createdAt !== draft.createdAt || update.basedOnSha !== blobSha(draft.basedOn ?? ''))
    )
      problems.push(`${hash}: createdAt or basedOnSha differs from index.json`);
  }
  if (new Set(listed).size !== listed.length) problems.push('A hash is listed twice');
  for (const hash of drafts.keys())
    if (!listed.includes(hash)) problems.push(`${hash}: not listed in index.json`);
  if (problems.length) throw new Error(problems.join('\n'));
  // One draft per line, in the order of the index: a changed draft is one changed line.
  const lines = listed.map((hash) => JSON.stringify(drafts.get(hash)));
  const { schemaVersion, hashes, dates: _dates, ...rest } = index;
  return {
    all: `{"schemaVersion":1,"drafts":[\n${lines.join(',\n')}\n]}\n`,
    index:
      JSON.stringify(
        {
          schemaVersion,
          hashes,
          dates: Object.fromEntries(hashes.map((hash) => [hash, drafts.get(hash).createdAt])),
          ...rest,
        },
        null,
        2,
      ) + '\n',
  };
}

async function main(directory) {
  if (!directory) throw new Error('Usage: combine.mjs <checkout of editor-drafts>');
  const read = async (file) => JSON.parse(await readFile(path.join(directory, file), 'utf8'));
  const drafts = new Map();
  for (const file of await readdir(path.join(directory, 'drafts')))
    drafts.set(Number(path.basename(file, '.json')), await read(`drafts/${file}`));
  const { all, index } = combineDrafts(await read('index.json'), drafts);
  await writeFile(path.join(directory, 'all.json'), all);
  await writeFile(path.join(directory, 'index.json'), index);
  console.log(`${drafts.size} drafts, ${Buffer.byteLength(all)} bytes`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv[2]);
