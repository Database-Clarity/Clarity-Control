import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import {
  aliasGroupFactsDigest,
  aliasGroupsPath,
  aliasJoinPreviewSchema,
  composeAliases,
  resolveAlias,
  type SandboxPointers,
  emptyAliasGroups,
  migrateLegacy,
  parseMarkup,
  type AliasGroups,
  type AliasGroupsResponse,
  type AliasItems,
  type AliasGroupOperation,
} from '@clarity/core';
import { aliasGroupsRoute } from '../src/aliasGroups.js';
import { GitHub, RefRace, blobContent, blobSha, type RepoFile } from '../src/github.js';
import { exporter } from '../src/elementTags.js';
import { config, sha, tooltip } from './fixture.js';
import { database } from '../../../packages/core/test/helpers.js';

const actor = { id: 1, login: 'alice' };
const item = (hash: number) => ({
  hash,
  name: 'Perk',
  categoryId: 'weapon-trait',
  plugCategoryHash: 20,
  inGameDescription: 'Same text',
});
let items: Record<string, AliasItems[string]>;
let repo: GitHub;
let head: string;
let files: Map<string, string>;
let blobs: Map<string, string>;
let writes: MockInstance<GitHub['commit']>;
let generated: unknown;
let conflicts: unknown;
let generatorUrls: string[];

async function put(path: string, value: unknown, raw = blobContent(value)) {
  const oid = await blobSha(raw);
  blobs.set(oid, raw);
  files.set(path, oid);
}
function read(path: string): RepoFile | null {
  const oid = files.get(path);
  return oid ? { sha: oid, value: JSON.parse(blobs.get(oid)!) as unknown } : null;
}
const document = (hash: number, text = 'Body') => ({ ...tooltip(text), hash });
const groups = () => read(aliasGroupsPath)?.value as AliasGroups;
async function intent(
  op: 'accept' | 'split' | 'reject' = 'accept',
  members = [42, 43],
  canonical = members[0]!,
) {
  return {
    op,
    ...(op === 'reject' ? {} : { canonical }),
    members,
    factsDigest: await aliasGroupFactsDigest(members, items),
  } as AliasGroupOperation;
}
async function run(ops?: AliasGroupOperation[], user = actor, expectedHead = head) {
  const response = await aliasGroupsRoute(
    new Request('https://api.example/alias-groups', {
      method: ops ? 'POST' : 'GET',
      ...(ops ? { body: JSON.stringify({ expectedHead, ops }) } : {}),
    }),
    repo,
    user,
  );
  return (await response.json()) as AliasGroupsResponse;
}
beforeEach(async () => {
  head = sha(10);
  items = Object.fromEntries([42, 43, 44, 45, 46].map((hash) => [hash, item(hash)]));
  generated = {};
  conflicts = {};
  generatorUrls = [];
  files = new Map();
  blobs = new Map();
  repo = new GitHub({
    GENERATOR_OWNER: 'org',
    GENERATOR_REPO: 'gen',
    GENERATOR_BRANCH: 'v2',
  } as GitHub['env']);
  vi.spyOn(repo, 'head').mockImplementation(async () => head);
  vi.spyOn(repo, 'generatorRevision').mockResolvedValue(sha(100));
  vi.spyOn(repo, 'file').mockImplementation(async (path) => read(path));
  vi.spyOn(repo, 'files').mockImplementation(async (paths) => paths.map(read));
  vi.spyOn(repo, 'publishSnapshot').mockImplementation(async () => ({
    head,
    tree: head,
    files: [],
    trees: [
      [...files.keys()]
        .filter((path) => /^tooltips\/[0-9]+\.json$/.test(path))
        .map((path) => ({ name: path.slice('tooltips/'.length) })),
    ],
  }));
  writes = vi
    .spyOn(repo, 'commit')
    .mockImplementation(async (expected, changes, _message, _user, options = {}) => {
      expect(expected).toBe(head);
      for (const [path, value] of Object.entries(changes)) await put(path, value);
      for (const path of options.deletions ?? []) {
        if (!files.has(path)) throw new Error(`Cannot delete absent path: ${path}`);
        files.delete(path);
      }
      for (const [path, oid] of Object.entries(options.blobRefs ?? {})) {
        expect(blobs.has(oid)).toBe(true);
        files.set(path, oid);
      }
      head = sha(Number.parseInt(head, 16) + 1);
      return head;
    });
  vi.spyOn(exporter, 'publisherEnabled').mockReturnValue(true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      generatorUrls.push(url);
      if (url.endsWith('/commits/v2')) return Response.json({ sha: sha(100) });
      if (!url.includes(`/${sha(100)}/templates/v2/`))
        throw new Error(`Unpinned generator fetch: ${url}`);
      if (url.endsWith('/items.json')) return Response.json(items);
      if (url.endsWith('/aliases.json')) return Response.json(generated);
      if (url.endsWith('/sandboxConflicts.json')) return Response.json(conflicts);
      if (url.endsWith('/categories.json'))
        return Response.json([{ id: 'weapon-trait', legacyType: 'Weapon Trait' }]);
      throw new Error(url);
    }),
  );
  await put('config/permissions.json', config);
  await put('.publisher/PIN', { publisherVersion: 1 });
  await put('tooltips/42.json', document(42));
  await put('tooltips/43.json', document(43));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('returns an empty snapshot and reads all generator facts at one immutable revision', async () => {
  expect(await run()).toEqual({
    head,
    config: emptyAliasGroups(),
    issues: [],
    affectedCanonicals: [],
  });
  expect(generatorUrls).toHaveLength(5);
  expect(writes).not.toHaveBeenCalled();
});

it.each([2, 3, 4, 5, 7])('refuses GET and POST for role %s before facts or writes', async (id) => {
  for (const ops of [undefined, [await intent()]]) {
    await expect(run(ops, { id, login: 'other' })).rejects.toMatchObject({ status: 403 });
  }
  expect(generatorUrls).toEqual([]);
  expect(writes).not.toHaveBeenCalled();
});

it('atomically archives exact CRLF/non-ASCII blobs, absence, and removes only noncanonical tooltips', async () => {
  const raw =
    JSON.stringify(document(43, 'Café — Ελληνικά'), null, 4).replaceAll('\n', '\r\n') + '\r\n';
  await put('tooltips/43.json', null, raw);
  const before = new Map(files);
  const result = await run([
    {
      ...(await intent('accept', [42, 43, 44])),
      acknowledgeConflicts: true,
    } as AliasGroupOperation,
  ]);
  expect(result.affectedCanonicals).toEqual([42, 43, 44]);
  expect(read('tooltips/43.json')).toBeNull();
  expect(writes.mock.calls[0]![4]?.deletions).not.toContain('tooltips/44.json');
  const archive = result.config.archives![0]!;
  expect(archive.files).toEqual({
    42: before.get('tooltips/42.json'),
    43: before.get('tooltips/43.json'),
    44: null,
  });
  expect(blobs.get(files.get(`${archive.path.slice(0, -5)}/43.json`)!)).toBe(raw);
  expect(result.config.groups[42]).toMatchObject({ by: { id: '1', login: 'alice' } });
  const restored = await run([{ op: 'ungroup', canonical: 42 }]);
  expect(restored.config.groups).toEqual({});
  expect(restored.config.archives).toEqual(result.config.archives);
  expect(files.get('tooltips/42.json')).toBe(before.get('tooltips/42.json'));
  expect(blobs.get(files.get('tooltips/43.json')!)).toBe(raw);
  expect(read('tooltips/44.json')).toBeNull();
  expect(writes.mock.calls[1]![4]?.deletions).not.toContain('tooltips/44.json');
  expect(writes).toHaveBeenCalledTimes(2);
});

it('requires explicit conflict acknowledgement and refuses a missing locale even with acknowledgement', async () => {
  await put('tooltips/43.json', document(43, 'Different'));
  await expect(run([await intent()])).rejects.toMatchObject({
    status: 422,
    message: expect.stringContaining('acknowledge'),
  });
  const translated = document(43);
  Object.assign(translated.text, { de: { ...translated.text.en, text: 'Deutsch' } });
  await put('tooltips/43.json', translated);
  await expect(
    run([{ ...(await intent()), acknowledgeConflicts: true } as AliasGroupOperation]),
  ).rejects.toMatchObject({ status: 422, message: expect.stringContaining('lacks de') });
  expect(writes).not.toHaveBeenCalled();
});

it('checks metadata conflicts and never synthesizes a document', async () => {
  await put('tooltips/43.json', { ...document(43), associated: [55] });
  await expect(run([await intent()])).rejects.toMatchObject({ status: 422 });
  const selected = files.get('tooltips/43.json');
  await run([
    {
      ...(await intent('accept', [42, 43], 43)),
      acknowledgeConflicts: true,
    } as AliasGroupOperation,
  ]);
  expect(files.get('tooltips/43.json')).toBe(selected);
});

it('accepts split subsets, stamps rejections, and invalidates stale membership/facts digests', async () => {
  const reject = await intent('reject');
  const result = await run([reject]);
  expect(Object.values(result.config.rejected)[0]).toMatchObject({
    by: { id: '1', login: 'alice' },
  });
  items[43] = { ...items[43]!, inGameDescription: 'New facts' };
  await expect(run([reject])).rejects.toMatchObject({ status: 409 });
  const accepted = await run([await intent('split', [42, 44])]);
  expect(accepted.config.groups[42]!.members).toEqual([42, 44]);
  expect(read('tooltips/43.json')).not.toBeNull();
});

it('allows manual acceptance of a rejected digest and preserves its rejection history', async () => {
  const reject = { ...(await intent('reject')), reason: 'Previously declined' };
  const rejected = (await run([reject])).config.rejected;
  const accepted = await run([await intent()]);
  expect(accepted.config.groups[42]!.members).toEqual([42, 43]);
  expect(accepted.config.rejected).toEqual(rejected);
});

it('bounds member counts, notes, and rejection reasons before reading facts or writing', async () => {
  const accept = (await intent()) as Extract<AliasGroupOperation, { op: 'accept' }>;
  const reject = (await intent('reject')) as Extract<AliasGroupOperation, { op: 'reject' }>;
  for (const op of [
    { ...accept, members: Array.from({ length: 257 }, (_, i) => 42 + i) },
    { ...reject, members: Array.from({ length: 257 }, (_, i) => 42 + i) },
    { ...accept, note: 'x'.repeat(501) },
    { ...reject, reason: 'x'.repeat(501) },
  ]) {
    await expect(run([op])).rejects.toMatchObject({ status: 400 });
  }
  expect(generatorUrls).toEqual([]);
  expect(writes).not.toHaveBeenCalled();
  await run([{ ...reject, reason: 'x'.repeat(500) }]);
  expect((await run([{ ...accept, note: 'x'.repeat(500) }])).config.groups[42]!.note).toHaveLength(
    500,
  );
});

it('rejects stale heads and ref races without a rebase or retry', async () => {
  const accept = await intent();
  await expect(run([accept], actor, sha(1))).rejects.toMatchObject({ status: 409 });
  expect(generatorUrls).toEqual([]);
  writes.mockRejectedValue(new RefRace());
  await expect(run([accept])).rejects.toMatchObject({ status: 409 });
  expect(writes).toHaveBeenCalledTimes(1);
});

it.each(['no capability', 'publisher disabled'])(
  'holds mutations when %s, while allowing rejections',
  async (mode) => {
    if (mode === 'no capability') await put('.publisher/PIN', { capabilities: [] });
    else vi.mocked(exporter.publisherEnabled).mockReturnValue(false);
    await expect(run([await intent()])).rejects.toMatchObject({ status: 409 });
    expect(writes).not.toHaveBeenCalled();
    await run([await intent('reject')]);
  },
);

it('allows clean multi-group acceptance and refuses bulk wording/text conflicts, even acknowledged', async () => {
  const a = await intent(),
    b = await intent('accept', [44, 45]);
  await put('tooltips/44.json', document(44));
  await put('tooltips/45.json', document(45, 'Different'));
  await expect(
    run([a, { ...b, acknowledgeConflicts: true } as AliasGroupOperation]),
  ).rejects.toMatchObject({ status: 422 });
  await put('tooltips/45.json', document(45));
  items[45] = { ...items[45]!, inGameDescription: 'Different in-game wording' };
  await expect(run([a, await intent('accept', [44, 45])])).rejects.toMatchObject({ status: 422 });
  items[45] = item(45);
  expect(Object.keys((await run([a, await intent('accept', [44, 45])])).config.groups)).toEqual([
    '42',
    '44',
  ]);
  expect(writes).toHaveBeenCalledTimes(1);
});

it.each([
  { categoryId: 'armor-mod' },
  { name: 'Different' },
  { plugCategoryHash: undefined },
  { isEnhanced: true },
  { exotic: true },
])('re-derives eligibility from facts: %j', async (patch) => {
  items[43] = { ...items[43]!, ...patch };
  await expect(run([await intent()])).rejects.toMatchObject({ status: 422 });
  expect(writes).not.toHaveBeenCalled();
});

it('requires identical subclass wording and common exotic ownership', async () => {
  for (const hash of [42, 43]) items[hash] = { ...item(hash), categoryId: 'subclass-grenade' };
  items[43]!.inGameDescription = 'Other';
  await expect(run([await intent()])).rejects.toMatchObject({ status: 422 });
  for (const hash of [42, 43])
    items[hash] = {
      ...item(hash),
      categoryId: 'weapon-trait-exotic',
      exotic: true,
      owners: [hash],
    };
  await expect(run([await intent()])).rejects.toMatchObject({ status: 422 });
  for (const hash of [42, 43]) items[hash]!.owners = [100];
  expect((await run([await intent()])).issues).toEqual([]);
});

it('keeps all earlier archives through canonical changes, and restores authored text archived at the change', async () => {
  await run([await intent()]);
  const first = groups().archives![0]!;
  const edited = document(42, 'Later authored canonical');
  await put('tooltips/42.json', edited);
  const current = files.get('tooltips/42.json');
  await expect(run([{ op: 'setCanonical', canonical: 42, to: 43 }])).rejects.toMatchObject({
    status: 422,
  });
  await run([{ op: 'setCanonical', canonical: 42, to: 43, acknowledgeConflicts: true }]);
  expect(groups().archives).toHaveLength(2);
  expect(groups().archives![0]).toEqual(first);
  expect(read('tooltips/42.json')).toBeNull();
  expect(read('tooltips/43.json')!.value).toEqual(document(43));
  await run([{ op: 'ungroup', canonical: 43 }]);
  expect(files.get('tooltips/42.json')).toBe(current);
  expect(read('tooltips/42.json')!.value).toEqual(edited);
});

it.each([42, 43, 44])(
  'refuses to overwrite a later authored member %s on ungroup',
  async (hash) => {
    await run([await intent('accept', [42, 43, 44])]);
    await put(`tooltips/${hash}.json`, document(hash, 'Later'));
    await expect(run([{ op: 'ungroup', canonical: 42 }])).rejects.toMatchObject({ status: 409 });
    expect(writes).toHaveBeenCalledTimes(1);
  },
);

it('retains archived absence and prior archives through ungroup, reaccept, and split', async () => {
  files.delete('tooltips/43.json');
  await run([await intent()]);
  await run([{ op: 'ungroup', canonical: 42 }]);
  expect(read('tooltips/43.json')).toBeNull();
  await run([await intent('split')]);
  expect(groups().archives).toHaveLength(2);
  await run([{ op: 'ungroup', canonical: 42 }]);
  expect(read('tooltips/43.json')).toBeNull();
});

it('fails closed for corrupt config, missing archives, overlapping operations, and generated aliases', async () => {
  await put(aliasGroupsPath, { version: 2 });
  await expect(run()).rejects.toMatchObject({ status: 502 });
  files.delete(aliasGroupsPath);
  await expect(run([await intent(), await intent('split', [43, 44])])).rejects.toMatchObject({
    status: 422,
  });
  generated = { 43: { to: 42, kind: 'frame' } };
  await expect(run([await intent()])).rejects.toMatchObject({ status: 422 });
  generated = {};
  await run([await intent()]);
  const archive = groups().archives![0]!;
  files.delete(`${archive.path.slice(0, -5)}/43.json`);
  await expect(run([{ op: 'ungroup', canonical: 42 }])).rejects.toMatchObject({ status: 409 });
});

it('retargets existing sandbox picks and refuses both sandbox identity collisions', async () => {
  conflicts = { 90: [43, 99] };
  await put('config/sandbox-pointers.json', {
    version: 1,
    pointers: { 90: { to: 43, candidates: [43, 99], by: 1, at: '2026-11-15T00:00:00Z' } },
  });
  expect((await run([await intent()])).affectedCanonicals).toEqual([42, 43]);
  await run([{ op: 'ungroup', canonical: 42 }]);
  for (const hash of [42, 43]) {
    conflicts = { [hash]: [44, 45] };
    await expect(run([await intent()])).rejects.toMatchObject({ status: 422 });
  }
});

it.each([
  'import main from 43',
  'import main from 60',
  'import main from global',
  'import missing from 61',
])('uses the real resolver to refuse broken canonical imports: %s', async (text) => {
  await put('tooltips/42.json', document(42, text));
  await put('tooltips/60.json', document(60, 'import main from 43'));
  await put('tooltips/1.json', document(1, 'import main from 43'));
  await put('tooltips/61.json', document(61, 'No named export'));
  await expect(
    run([{ ...(await intent()), acknowledgeConflicts: true } as AliasGroupOperation]),
  ).rejects.toMatchObject({ status: 422, message: expect.stringContaining('invalid markup') });
  expect(writes).not.toHaveBeenCalled();
});

it('preserves nested imports and shared titles/variables through the real resolver', async () => {
  await put('tooltips/42.json', document(42, 'import main from 60'));
  await put('tooltips/60.json', document(60, '#hit <title Info [tip] />'));
  await put('tooltips/2.json', document(2, '#hit = 12'));
  await put('tooltips/3.json', document(3, 'title [tip] = Shared title'));
  await run([{ ...(await intent()), acknowledgeConflicts: true } as AliasGroupOperation]);
  const parsed = parseMarkup('import main from 43', {
    imports: { 43: 'import main from 60', 60: '#hit <title Info [tip] />' },
    variables: '#hit = 12',
    titles: 'title [tip] = Shared title',
  });
  expect(parsed.diagnostics.filter((issue) => issue.severity === 'error')).toEqual([]);
});

it('rejects spoofed authority and oversized operation batches', async () => {
  for (const ops of [
    [{ ...(await intent()), bulkEligible: true }],
    Array(101).fill(await intent()),
  ]) {
    await expect(run(ops as AliasGroupOperation[])).rejects.toMatchObject({ status: 400 });
  }
  expect(writes).not.toHaveBeenCalled();
});

it('accepts 100 clean disjoint groups with batched archive reads', async () => {
  const ops: AliasGroupOperation[] = [];
  for (let i = 1000; i < 1200; i += 2) {
    items[i] = item(i);
    items[i + 1] = item(i + 1);
    ops.push(await intent('accept', [i, i + 1]));
  }
  expect(Object.keys((await run(ops)).config.groups)).toHaveLength(100);
  expect(vi.mocked(repo.files).mock.calls.length).toBeLessThan(10);
  expect(writes).toHaveBeenCalledTimes(1);
});

it('keeps the real 2,761-tooltip fixture byte census unchanged across accept and undo', async () => {
  const census = migrateLegacy(database('intermediate'));
  expect(census).toHaveLength(2761);
  for (const entry of census) await put(`tooltips/${entry.hash}.json`, entry);
  const before = new Map([...files].filter(([path]) => path.startsWith('tooltips/')));
  await run([await intent()]);
  await run([{ op: 'ungroup', canonical: 42 }]);
  expect(new Map([...files].filter(([path]) => path.startsWith('tooltips/')))).toEqual(before);
});

it('allows numbered exotic frames only within one proven exotic owner', async () => {
  items[42] = { ...item(42), name: 'Frame', categoryId: 'weapon-frame-exotic', itemHash: 500 };
  items[43] = { ...item(43), name: 'Frame II', categoryId: 'weapon-frame-exotic', itemHash: 501 };
  await expect(run([await intent()])).rejects.toMatchObject({ status: 422 });
  items[43]!.itemHash = 500;
  expect((await run([await intent()])).issues).toEqual([]);
});

it('requires real enhanced base identity and refuses undo that would break enhanced groups', async () => {
  for (const hash of [44, 45])
    items[hash] = {
      ...item(hash),
      categoryId: 'weapon-trait-enhanced',
      isEnhanced: true,
      baseHash: hash - 2,
    };
  await expect(run([await intent('accept', [44, 45])])).rejects.toMatchObject({ status: 422 });
  await run([await intent(), await intent('accept', [44, 45])]);
  await expect(run([{ op: 'ungroup', canonical: 42 }])).rejects.toMatchObject({ status: 422 });
  expect(writes).toHaveBeenCalledTimes(1);
});

it.each(['direct', 'nested', 'title'])(
  'refuses to break an existing %s reader of a removed named export',
  async (kind) => {
    await put('tooltips/43.json', document(43, 'export x (\nExported\n)'));
    await put(
      'tooltips/60.json',
      document(
        60,
        kind === 'direct'
          ? 'import x from 43'
          : kind === 'nested'
            ? 'import main from 61'
            : '<title See [T] />',
      ),
    );
    await put('tooltips/61.json', document(61, 'import x from 43'));
    if (kind === 'title')
      await put('tooltips/3.json', document(3, 'title T (\nimport x from 43\n)'));
    await expect(
      run([{ ...(await intent()), acknowledgeConflicts: true } as AliasGroupOperation]),
    ).rejects.toMatchObject({ status: 422 });
    expect(writes).not.toHaveBeenCalled();
  },
);

it('allows unchanged pre-existing reader diagnostics and keeps named exports when canonical provides them', async () => {
  await put('tooltips/60.json', document(60, 'import missing from 99\nimport main from 43'));
  await run([await intent()]);
  await run([{ op: 'ungroup', canonical: 42 }]);
  const source = 'export x (\nExported\n)';
  await put('tooltips/42.json', document(42, source));
  await put('tooltips/43.json', document(43, source));
  await put('tooltips/60.json', document(60, 'import x from 43'));
  expect((await run([await intent()])).issues).toEqual([]);
});

it('refuses a restoration that creates a cycle with another group', async () => {
  await put('tooltips/43.json', document(43, 'import main from 44'));
  await run([{ ...(await intent()), acknowledgeConflicts: true } as AliasGroupOperation]);
  await put('tooltips/44.json', document(44, 'import main from 43'));
  await run([await intent('accept', [44, 45])]);
  await expect(run([{ op: 'ungroup', canonical: 42 }])).rejects.toMatchObject({ status: 422 });
  expect(read('tooltips/43.json')).toBeNull();
  expect(writes).toHaveBeenCalledTimes(2);
});

it.each([false, true])(
  'validates the final restored snapshot in a disjoint batch, accept first: %s',
  async (acceptFirst) => {
    await put('tooltips/43.json', document(43, 'export x (\nExported\n)'));
    await run([{ ...(await intent()), acknowledgeConflicts: true } as AliasGroupOperation]);
    await put('tooltips/44.json', document(44, 'import x from 43'));
    const undo: AliasGroupOperation = { op: 'ungroup', canonical: 42 };
    const accept = await intent('accept', [44, 45]);
    const result = await run(acceptFirst ? [accept, undo] : [undo, accept]);
    expect(result.config.groups[42]).toBeUndefined();
    expect(result.config.groups[44]).toBeDefined();
    expect(read('tooltips/43.json')).not.toBeNull();
  },
);

it('reads synthesized title imports through the existing resolver instrumentation', async () => {
  await put(
    'tooltips/42.json',
    document(42, 'title T (\n#foimport x from 5\nimport x from 5\n)\n<title See [T] />'),
  );
  await put('tooltips/2.json', document(2, 'var foo = import y from 9'));
  await put('tooltips/5.json', document(5, 'export hidden x (\no\n)'));
  await put('tooltips/9.json', document(9, 'export hidden y (\nNine\n)'));
  expect(
    (await run([{ ...(await intent()), acknowledgeConflicts: true } as AliasGroupOperation]))
      .issues,
  ).toEqual([]);
  const source = read('tooltips/42.json')!.value as ReturnType<typeof document>;
  expect(
    parseMarkup(source.text.en!.text, {
      variables: 'var foo = import y from 9',
      titles: '',
      imports: { 5: 'export hidden x (\no\n)', 9: 'export hidden y (\nNine\n)' },
    }).diagnostics.filter((issue) => issue.severity === 'error'),
  ).toEqual([]);
});

it('refuses a branch move during the reader census without retrying the approval', async () => {
  vi.mocked(repo.publishSnapshot).mockImplementation(async () => ({
    head: sha(99),
    tree: sha(99),
    files: [],
    trees: [[]],
  }));
  await expect(run([await intent()])).rejects.toMatchObject({ status: 409 });
  expect(writes).not.toHaveBeenCalled();
});

it.each([45, 90])(
  'checks reader %s when base acceptance recovers an enhanced alias outside the batch',
  async (source) => {
    if (source === 90) generated = { 90: { to: 45, kind: 'sandbox' } };
    for (const hash of [44, 45])
      items[hash] = {
        ...item(hash),
        categoryId: 'weapon-trait-enhanced',
        isEnhanced: true,
        baseHash: 42,
      };
    const exported = 'export x (\nExported\n)';
    await put('tooltips/44.json', document(44));
    await put('tooltips/45.json', document(45, exported));
    await run([
      { ...(await intent('accept', [44, 45])), acknowledgeConflicts: true } as AliasGroupOperation,
    ]);
    expect(read('tooltips/45.json')).toBeNull();

    items[45] = { ...items[45]!, baseHash: 43 };
    await put('tooltips/45.json', document(45, exported));
    await put('tooltips/60.json', document(60, `import x from ${source}`));
    expect((await run()).issues).toContainEqual(
      expect.objectContaining({
        member: 45,
        reason: 'Enhanced member no longer shares the canonical base group',
      }),
    );
    expect(
      parseMarkup(`import x from ${source}`, {
        variables: '',
        titles: '',
        imports: { [source]: exported },
      }).diagnostics,
    ).toEqual([]);
    await expect(run([await intent()])).rejects.toMatchObject({
      status: 422,
      message: 'Tooltip 60 (en) has invalid markup after grouping',
    });
    expect(writes).toHaveBeenCalledTimes(1);
    expect(groups().groups[42]).toBeUndefined();
    expect(read('tooltips/45.json')!.value).toEqual(document(45, exported));
  },
);

it('removes one member: copies the current document with stamps, keeps a restorable archive, and remembers it', async () => {
  await put('.publisher/PIN', { publisherVersion: 1 });
  const translated = document(42, 'Group text');
  Object.assign(translated.text, {
    de: { ...translated.text.en, text: 'Gruppe', sourceUpdatedAt: translated.text.en!.updatedAt },
  });
  await put('tooltips/42.json', translated);
  await put('tooltips/43.json', document(43, 'Group text'));
  const before = new Map(files);
  items[43] = { ...items[43]!, sandboxPerkHashes: [900] };
  generated = { 900: { to: 43, kind: 'sandbox' } };
  await run([
    {
      ...(await intent('accept', [42, 43, 44])),
      acknowledgeConflicts: true,
    } as AliasGroupOperation,
  ]);
  const result = await run([{ op: 'removeMember', canonical: 42, member: 43 }]);
  expect(result.config.groups[42]!.members).toEqual([42, 44]);
  expect(result.config.removed).toEqual({
    43: { canonical: 42, by: { id: '1', login: 'alice' }, at: expect.any(String) },
  });
  // Same text in every language, stamps unchanged: no translation turns outdated.
  expect(read('tooltips/43.json')!.value).toEqual({ ...translated, hash: 43 });
  expect(result.affectedCanonicals).toEqual(expect.arrayContaining([42, 43]));
  // The reduced archive keeps the remaining members' original blobs, so ungroup still restores.
  const archive = result.config.archives!.at(-1)!;
  expect(archive.files).toEqual({ 42: before.get('tooltips/42.json'), 44: null });
  const restored = await run([{ op: 'ungroup', canonical: 42 }]);
  expect(restored.config.groups).toEqual({});
  expect(restored.config.removed).toEqual(result.config.removed);
  expect(files.get('tooltips/42.json')).toBe(before.get('tooltips/42.json'));
  // A manual accept regroups it explicitly and clears the memory.
  const regrouped = await run([await intent('accept', [42, 43])]);
  expect(regrouped.config.removed).toBeUndefined();
});

it('dissolves a two-member group into the canonical alone', async () => {
  await put('.publisher/PIN', { publisherVersion: 1 });
  await put('tooltips/43.json', document(43));
  await run([await intent()]);
  const result = await run([{ op: 'removeMember', canonical: 42, member: 43 }]);
  expect(result.config.groups).toEqual({});
  expect(read('tooltips/43.json')!.value).toEqual(document(43));
  expect(read('tooltips/42.json')!.value).toEqual(document(42));
});

it('refuses removal for a shared sandbox perk, the main entry, an old publisher, and non-maintainers', async () => {
  await run([await intent()]);
  const op = { op: 'removeMember', canonical: 42, member: 43 } as AliasGroupOperation;
  // A names-only PIN from before aliasGroupRemovals reads as version 0.
  await put('.publisher/PIN', { capabilities: ['aliasGroups'] });
  await expect(run([op])).rejects.toMatchObject({
    status: 409,
    message: 'Removing a group member needs the updated publisher',
  });
  await put('.publisher/PIN', { publisherVersion: 1 });
  items[43] = { ...items[43]!, sandboxPerkHashes: [900, 901] };
  for (const shared of [
    { conflicts: { 900: [42, 43] }, generated: {} },
    { conflicts: {}, generated: { 900: { to: 42, kind: 'sandbox' } } },
  ]) {
    ({ conflicts, generated } = shared);
    await expect(run([op])).rejects.toMatchObject({
      status: 422,
      message: 'Sandbox perk 900 is shared with another inventory item; 43 stays grouped',
    });
  }
  await expect(
    run([{ op: 'removeMember', canonical: 42, member: 42 } as AliasGroupOperation]),
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    run([{ op: 'removeMember', canonical: 42, member: 45 } as AliasGroupOperation]),
  ).rejects.toMatchObject({ status: 422 });
  await expect(run([op], { id: 2, login: 'other' })).rejects.toMatchObject({ status: 403 });
  // One removal per request: it runs on the scoped path, outside the batch.
  generated = {};
  await expect(run([op, await intent('reject', [44, 45])])).rejects.toMatchObject({ status: 422 });
  await expect(run([op], actor, sha(1))).rejects.toMatchObject({ status: 409 });
  expect(writes).toHaveBeenCalledTimes(1);
});

it('refuses removing a base member that would disable an accepted enhanced group', async () => {
  await put('.publisher/PIN', { publisherVersion: 1 });
  for (const [hash, baseHash] of [
    [52, 42],
    [53, 43],
  ] as const)
    items[hash] = {
      ...item(hash),
      name: 'Enhanced name',
      categoryId: 'weapon-trait-enhanced',
      isEnhanced: true,
      baseHash,
    };
  await run([await intent()]);
  await run([await intent('accept', [52, 53])]);
  const op = { op: 'removeMember', canonical: 42, member: 43 } as const;
  await expect(run([op])).rejects.toMatchObject({
    status: 422,
    message:
      '43 is the base of a grouped enhanced version; remove that enhanced version from its group first',
  });
  expect(writes).toHaveBeenCalledTimes(2);
  await run([{ op: 'removeMember', canonical: 52, member: 53 }]);
  expect((await run([op])).config.groups).toEqual({});
});

it('also protects enhanced groups whose bases reach the group through generated aliases', async () => {
  await put('.publisher/PIN', { publisherVersion: 1 });
  for (const [hash, baseHash] of [
    [52, 62],
    [53, 63],
  ] as const) {
    items[baseHash] = { ...item(baseHash), name: 'Other base' };
    items[hash] = {
      ...item(hash),
      name: 'Enhanced name',
      categoryId: 'weapon-trait-enhanced',
      isEnhanced: true,
      baseHash,
    };
  }
  generated = { 62: { to: 42, kind: 'frame' }, 63: { to: 43, kind: 'frame' } };
  await run([await intent()]);
  await run([await intent('accept', [52, 53])]);
  await expect(run([{ op: 'removeMember', canonical: 42, member: 43 }])).rejects.toMatchObject({
    status: 422,
  });
  expect((await run()).issues).toEqual([]);
  expect(writes).toHaveBeenCalledTimes(2);
});

describe('a member the game data now points at another entry', () => {
  beforeEach(async () => {
    await put('tooltips/44.json', document(44, 'Other entry'));
    await put('live/pushed.json', { 42: 'a'.repeat(64), 43: 'b'.repeat(64) });
    await run([await intent()]);
    await fillGroups();
    generated = { 43: { to: 44, kind: 'frame' } };
    writes.mockClear();
  });
  it('leaves without a text of its own', async () => {
    // What else uses its sandbox perk does not matter once it left.
    items[43]!.sandboxPerkHashes = [900];
    conflicts = { 900: [43, 44] };
    const result = await run([{ op: 'removeMember', canonical: 42, member: 43 }]);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(result.tooltip).toBeUndefined();
    expect(read('tooltips/43.json')).toBeNull();
    expect(read('live/pushed.json')!.value).not.toHaveProperty('43');
    expect(result.config.removed).toHaveProperty('43');
    expect(result.config.groups).not.toHaveProperty('42');
    expect((await run()).issues).toEqual([]);
  });
  it('keeps ungrouping and another main entry refused until then', async () => {
    for (const op of [
      { op: 'ungroup', canonical: 42 },
      { op: 'setCanonical', canonical: 42, to: 43 },
    ] as const)
      await expect(run([op])).rejects.toMatchObject({
        status: 422,
        message: 'Some perks no longer fit this group. Take these perks out of it first: Perk (43)',
      });
    expect(writes).not.toHaveBeenCalled();
  });
});

describe('a changed perk and its sandbox perks', () => {
  const leave = () => run([{ op: 'removeMember', canonical: 42, member: 43 }]);
  const perks = (lists: Record<number, number[]>) => {
    for (const [hash, list] of Object.entries(lists)) items[hash]!.sandboxPerkHashes = list;
    conflicts = { 900: [42, 43, 46] };
  };
  beforeEach(async () => {
    perks({ 42: [900, 901], 43: [901, 900] });
    await run([await intent()]);
    await fillGroups();
  });
  it.each([
    ['the perk', () => (items[43]!.name = 'New name')],
    ['the main entry', () => (items[42]!.name = 'New name')],
  ])(
    '%s was renamed, with the same sandbox perks: it still fits and stays',
    async (_name, rename) => {
      rename();
      expect((await run()).issues).toEqual([]);
      await expect(leave()).rejects.toMatchObject({
        status: 422,
        message: 'Sandbox perk 900 is shared with another inventory item; 43 stays grouped',
      });
    },
  );
  it.each<[string, () => unknown]>([
    ['another list', () => ((items[43]!.name = 'New name'), perks({ 43: [900, 902] }))],
    ['only a part of the list', () => ((items[43]!.name = 'New name'), perks({ 43: [900] }))],
    [
      'a renamed main entry with another list',
      () => ((items[42]!.name = 'New name'), perks({ 42: [902] })),
    ],
    ['the same list in another category', () => (items[43]!.plugCategoryHash = 21)],
  ])('%s: it no longer fits and can leave, whoever else shares the perk', async (_name, change) => {
    change();
    expect((await run()).issues).toHaveLength(1);
    expect((await leave()).config.groups).not.toHaveProperty('42');
  });
  it('another list alone changes nothing for a perk that matches', async () => {
    perks({ 43: [902] });
    expect((await run()).issues).toEqual([]);
  });
  it('the same sandbox perks never admit a perk with another name', async () => {
    items[44] = { ...item(44), name: 'New name', sandboxPerkHashes: [900] };
    items[46] = { ...item(46), sandboxPerkHashes: [900] };
    await expect(run([await intent('accept', [46, 44])])).rejects.toMatchObject({ status: 422 });
  });
});

it('removes a member the generator now aliases the main entry to', async () => {
  await run([await intent()]);
  await fillGroups();
  generated = { 42: { to: 43, kind: 'name' } };
  writes.mockClear();
  const result = await run([{ op: 'removeMember', canonical: 42, member: 43 }]);
  expect(result.config.groups).not.toHaveProperty('42');
  expect(result.tooltip).toEqual(document(43));
  // The main entry already resolved to the member, so no editor entry changes its owner.
  expect(result.affectedCanonicals).toEqual([]);
  expect(writes).toHaveBeenCalledTimes(1);
});

it.each([false, true])(
  'is safe to retry after a cut-off (ref update landed=%s)',
  async (landed) => {
    await put('.publisher/PIN', { publisherVersion: 1 });
    await run([await intent()]);
    const before = new Map(files);
    const op = { op: 'removeMember', canonical: 42, member: 43 } as const;
    const commit = writes.getMockImplementation()!;
    writes.mockImplementationOnce(async (...args) => {
      if (landed) await commit(...args);
      throw new Error('cut off');
    });
    await expect(run([op])).rejects.toThrow('cut off');
    if (!landed) expect(files).toEqual(before);
    const cut = new Map(files);
    const retry = await run([op]);
    expect(retry.config.removed).toHaveProperty('43');
    expect(retry.tooltip).toEqual(document(43));
    expect(read('tooltips/43.json')!.value).toEqual(document(43));
    if (landed) expect(files).toEqual(cut);
  },
);

it('drops the publish marker from before the grouping, so Review lists the member as new', async () => {
  await put('.publisher/PIN', { publisherVersion: 1 });
  const markers = { 42: 'a'.repeat(64), 43: 'b'.repeat(64) };
  await put('live/pushed.json', markers);
  await run([await intent()]);
  expect(read('live/pushed.json')!.value).toEqual(markers);
  await run([{ op: 'removeMember', canonical: 42, member: 43 }]);
  expect(read('live/pushed.json')!.value).toEqual({ 42: markers[42] });
});

it('copies the Bungie snapshot only to a member with the same in-game text', async () => {
  await put('.publisher/PIN', { publisherVersion: 1 });
  const bungieSnapshot = { description: 'Same text', snapshotAt: '2026-11-01T00:00:00Z' };
  await put('tooltips/42.json', { ...document(42), bungieSnapshot });
  items[44] = { ...item(44), inGameDescription: 'Other text' };
  await run([
    {
      ...(await intent('accept', [42, 43, 44])),
      acknowledgeConflicts: true,
    } as AliasGroupOperation,
  ]);
  const other = await run([{ op: 'removeMember', canonical: 42, member: 44 }]);
  expect(other.tooltip).toEqual(document(44));
  const same = await run([{ op: 'removeMember', canonical: 42, member: 43 }]);
  expect(same.tooltip).toEqual({ ...document(43), bungieSnapshot });
});

it('answers the confirm with the CAS head alone, for maintainers only', async () => {
  const request = new Request('https://api.example/alias-groups?head=1');
  expect(await (await aliasGroupsRoute(request, repo, actor)).json()).toEqual({ head });
  expect(generatorUrls).toEqual([]);
  await expect(aliasGroupsRoute(request, repo, { id: 2, login: 'o' })).rejects.toMatchObject({
    status: 403,
  });
});

/** Two groups that stay unchanged, so one missing perk is drift rather than a short item list. */
async function fillGroups() {
  const config = groups();
  for (let hash = 1000; hash < 1040; hash += 2) {
    for (const member of [hash, hash + 1])
      items[member] = { ...item(member), name: `Filler ${hash}` };
    config.groups[hash] = {
      ...config.groups[42]!,
      members: [hash, hash + 1],
      basis: { name: `Filler ${hash}`, categoryId: item(hash).categoryId },
    };
  }
  await put('config/alias-groups.json', config);
}
const drifts = {
  'member renamed': () => void (items[43] = { ...items[43]!, name: 'Renamed' }),
  'member missing': () => void delete items[43],
  'main entry renamed': () => void (items[42] = { ...items[42]!, name: 'Renamed' }),
  'main entry missing': () => void delete items[42],
};
describe.each(Object.keys(drifts) as (keyof typeof drifts)[])(
  'a maintainer clears a group after: %s',
  (drift) => {
    beforeEach(async () => {
      await put('tooltips/44.json', document(44));
      await run([await intent('accept', [42, 43, 44])]);
      await fillGroups();
      drifts[drift]();
      expect((await run()).issues).not.toEqual([]);
    });
    it('by removing its members', async () => {
      const first = await run([{ op: 'removeMember', canonical: 42, member: 43 }]);
      expect(first.tooltip).toMatchObject({ hash: 43, text: document(42).text });
      const last = await run([{ op: 'removeMember', canonical: 42, member: 44 }]);
      expect(last.config.groups).not.toHaveProperty('42');
      expect(Object.keys(last.config.removed!)).toEqual(['43', '44']);
      expect((await run()).issues).toEqual([]);
    });
    it('only that way: ungrouping and another main entry name the perks to take out', async () => {
      const main = drift.startsWith('main');
      const message = {
        'member renamed':
          'Some perks no longer fit this group. Take these perks out of it first: Renamed (43)',
        'member missing':
          'Some perks no longer fit this group. Take these perks out of it first: Perk (43)',
        'main entry renamed':
          'The main entry Renamed (42) no longer fits this group. Take these perks out of it first: Perk (43), Perk (44)',
        'main entry missing':
          'The main entry Perk (42) no longer fits this group. Take these perks out of it first: Perk (43), Perk (44)',
      }[drift];
      const ops: AliasGroupOperation[] = [
        { op: 'ungroup', canonical: 42 },
        { op: 'setCanonical', canonical: 42, to: 44 },
      ];
      for (const op of ops) await expect(run([op])).rejects.toMatchObject({ status: 422, message });
      // Once they are out, what is left of the group keeps both operations.
      if (main) return;
      await run([{ op: 'removeMember', canonical: 42, member: 43 }]);
      const moved = await run([{ op: 'setCanonical', canonical: 42, to: 44 }]);
      expect(moved.config.groups[44]!.members).toEqual([42, 44]);
    });
    it.each([false, true])(
      "keeps a member's own saved text exactly as it is (change reverted: %s)",
      async (reverted) => {
        const own = document(43, 'Own text');
        await put('tooltips/43.json', own);
        await put('tooltips/42.json', document(42, 'Edited since'));
        await put('live/pushed.json', { 42: 'a'.repeat(64), 43: 'b'.repeat(64) });
        const bytes = files.get('tooltips/43.json');
        if (reverted) for (const hash of [42, 43]) items[hash] = item(hash);
        const result = await run([{ op: 'removeMember', canonical: 42, member: 43 }]);
        expect(files.get('tooltips/43.json')).toBe(bytes);
        expect(result.tooltip).toEqual(own);
        expect(result.config.groups[42]!.members).toEqual([42, 44]);
        expect(read('live/pushed.json')!.value).toHaveProperty('43');
      },
    );
    it('copies the published text only when the main entry changed', async () => {
      await put('live/tooltips/42.json', document(42, 'Published'));
      await put('tooltips/42.json', document(42, 'Saved since'));
      const remove = () => run([{ op: 'removeMember', canonical: 42, member: 43 }]);
      // Without a publish marker the snapshot is no published text.
      const state = { files: new Map(files), head };
      expect((await remove()).tooltip).toEqual(document(43, 'Saved since'));
      ({ files, head } = state);
      await put('live/pushed.json', { 42: 'a'.repeat(64) });
      const text = drift.startsWith('main') ? 'Published' : 'Saved since';
      expect((await remove()).tooltip).toEqual(document(43, text));
    });
  },
);

it.each([
  ['the same name and description', 'Perk', 'Same text', true],
  ['another name', 'Other name', 'Same text', false],
  ['another description', 'Perk', 'Other text', false],
])('copies a published Bungie snapshot to a member with %s', async (_label, name, text, kept) => {
  await run([await intent('accept', [42, 43])]);
  await fillGroups();
  const bungieSnapshot = { name, description: text, snapshotAt: '2026-11-01T00:00:00Z' };
  await put('live/tooltips/42.json', { ...document(42), bungieSnapshot });
  await put('live/pushed.json', { 42: 'a'.repeat(64) });
  items[42] = { ...item(42), name: 'Renamed' };
  const { tooltip } = await run([{ op: 'removeMember', canonical: 42, member: 43 }]);
  expect(tooltip).toEqual(kept ? { ...document(43), bungieSnapshot } : document(43));
});

it('never copies the Bungie snapshot to a member with another name', async () => {
  for (const [hash, name] of [
    [42, 'Frame'],
    [43, 'Frame II'],
  ] as const)
    items[hash] = { ...item(hash), name, categoryId: 'weapon-frame-exotic', itemHash: 9 };
  const bungieSnapshot = {
    name: 'Frame',
    description: 'Same text',
    snapshotAt: '2026-11-01T00:00:00Z',
  };
  await put('tooltips/42.json', { ...document(42), bungieSnapshot });
  await run([{ ...(await intent()), acknowledgeConflicts: true } as AliasGroupOperation]);
  const { tooltip } = await run([{ op: 'removeMember', canonical: 42, member: 43 }]);
  expect(tooltip).toEqual(document(43));
});

it('refuses a new main entry that itself no longer fits', async () => {
  await put('tooltips/44.json', document(44));
  await run([await intent('accept', [42, 43, 44])]);
  items[43] = { ...items[43]!, name: 'Renamed' };
  await expect(run([{ op: 'setCanonical', canonical: 42, to: 43 }])).rejects.toMatchObject({
    status: 422,
  });
});

describe('join a renamed perk into the entry that has its name', () => {
  const join = (more: object = {}) =>
    ({ op: 'join', canonical: 42, member: 45, ...more }) as AliasGroupOperation;
  const enhance = (hash: number, baseHash: number, more: object = {}) => {
    items[hash] = {
      ...item(hash),
      categoryId: 'weapon-trait-enhanced',
      isEnhanced: true,
      baseHash,
      ...more,
    };
  };
  async function preview(member = 45, canonical = 42, user = actor) {
    const response = await aliasGroupsRoute(
      new Request(`https://api.example/alias-groups?join=${member}&to=${canonical}`),
      repo,
      user,
    );
    return aliasJoinPreviewSchema.parse(await response.json());
  }
  beforeEach(async () => {
    await put('.publisher/PIN', { publisherVersion: 2 });
    await put('tooltips/42.json', document(42, 'Pulse'));
    await put('tooltips/45.json', document(45, 'Underdog'));
    await put('tooltips/44.json', document(44, 'Old group'));
  });

  it('makes the existing entry the main one, archives the old text, and changes nothing else', async () => {
    // The joined perk has the lower hash: the entry that has the name stays the main entry.
    await put('tooltips/41.json', document(41, 'Underdog'));
    items[41] = item(41);
    const before = new Map(files);
    const shown = await preview(41);
    expect(shown).toMatchObject({ head, missing: [], notes: [] });
    expect(shown.pairs).toEqual([
      { member: 41, canonical: 42, before: document(41, 'Underdog'), after: document(42, 'Pulse') },
    ]);
    expect(writes).not.toHaveBeenCalled();
    const result = await run([join({ member: 41, acknowledgeConflicts: true })]);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(result.config.groups).toMatchObject({
      42: { members: [42, 41], basis: { name: 'Perk' }, by: { login: 'alice' } },
    });
    expect(result.affectedCanonicals).toEqual([41, 42]);
    expect(read('tooltips/41.json')).toBeNull();
    const [archive] = result.config.archives!;
    expect(archive!.files).toEqual({
      41: before.get('tooltips/41.json'),
      42: before.get('tooltips/42.json'),
    });
    expect(files.get(`${archive!.path.slice(0, -5)}/41.json`)).toBe(before.get('tooltips/41.json'));
    for (const [path, oid] of before)
      if (path !== 'tooltips/41.json') expect(files.get(path), path).toBe(oid);
    // Both ways back: the copy with Remove from group, and the old text with ungroup.
    const state = { files: new Map(files), head };
    expect((await run([{ op: 'removeMember', canonical: 42, member: 41 }])).tooltip).toEqual(
      document(41, 'Pulse'),
    );
    ({ files, head } = state);
    await run([{ op: 'ungroup', canonical: 42 }]);
    expect(files.get('tooltips/41.json')).toBe(before.get('tooltips/41.json'));
  });

  it('adds it to the existing group, which stays restorable', async () => {
    await run([{ ...(await intent()), acknowledgeConflicts: true } as AliasGroupOperation]);
    const accepted = groups().archives![0]!;
    const own = files.get('tooltips/45.json')!;
    const result = await run([join({ acknowledgeConflicts: true })]);
    expect(result.config.groups[42]!.members).toEqual([42, 43, 45]);
    expect(result.config.archives!.at(-1)!.files).toEqual({ ...accepted.files, 45: own });
    await run([{ op: 'ungroup', canonical: 42 }]);
    expect(files.get('tooltips/45.json')).toBe(own);
    expect(files.get('tooltips/43.json')).toBe(accepted.files[43]);
  });

  it.each([2, 3])(
    'takes it out of the old group of %s perks it no longer fits first',
    async (size) => {
      const members = [44, 45, 46].slice(0, size);
      for (const hash of members) items[hash] = { ...item(hash), name: 'Old name' };
      await run([{ ...(await intent('accept', members)), acknowledgeConflicts: true } as never]);
      await fillOld();
      // Still in a group that fits, it has no entry of its own.
      await expect(run([join()])).rejects.toMatchObject({
        status: 422,
        message: 'Old name (45) already shows the text of Old name (44). Reload the editor data',
      });
      items[45] = item(45);
      writes.mockClear();
      const { config } = await run([join()]);
      expect(writes).toHaveBeenCalledTimes(1);
      expect(config.groups[42]!.members).toEqual([42, 45]);
      expect(config.groups[44]?.members).toEqual(size === 2 ? undefined : [44, 46]);
      expect(config.archives).toHaveLength(size === 2 ? 2 : 3);
      expect((await run()).issues).toEqual([]);
      if (size === 3) await run([{ op: 'ungroup', canonical: 44 }]);
    },
  );

  it('clears the memory of an earlier removal', async () => {
    await run([{ ...(await intent('accept', [44, 45])), acknowledgeConflicts: true } as never]);
    await run([{ op: 'removeMember', canonical: 44, member: 45 }]);
    const { config } = await run([join({ acknowledgeConflicts: true })]);
    expect(config.removed).toBeUndefined();
  });

  it('names what to do first when it is a main entry, or the entry itself no longer fits', async () => {
    await run([{ ...(await intent('accept', [45, 46])), acknowledgeConflicts: true } as never]);
    await expect(preview()).rejects.toMatchObject({
      status: 422,
      message:
        'Perk (45) is the main entry of its group. Take these perks out of it first: Perk (46)',
    });
    await run([{ op: 'removeMember', canonical: 45, member: 46 }]);
    await run([{ ...(await intent()), acknowledgeConflicts: true } as never]);
    await fillOld();
    for (const hash of [42, 45]) items[hash] = { ...item(hash), name: 'Renamed' };
    await expect(preview()).rejects.toMatchObject({
      status: 422,
      message:
        'Renamed (42) no longer fits its own group. Take these perks out of it first: Perk (43)',
    });
  });

  it('joins enhanced versions that fit in the same commit', async () => {
    enhance(52, 42);
    enhance(55, 45);
    await put('tooltips/52.json', document(52, 'Pulse enhanced'));
    await put('tooltips/55.json', document(55, 'Underdog enhanced'));
    const shown = await preview();
    expect(shown.pairs.map(({ member, canonical }) => [member, canonical])).toEqual([
      [45, 42],
      [55, 52],
    ]);
    // The server saves only what the confirm named.
    await expect(run([join({ acknowledgeConflicts: true })])).rejects.toMatchObject({
      status: 409,
    });
    const enhanced = { canonical: 52, members: [55] };
    writes.mockClear();
    const { config } = await run([join({ acknowledgeConflicts: true, enhanced })]);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(Object.values(config.groups).map(({ members }) => members)).toEqual([
      [42, 45],
      [52, 55],
    ]);
    expect([read('tooltips/45.json'), read('tooltips/55.json')]).toEqual([null, null]);
    expect((await run()).issues).toEqual([]);
  });

  it('keeps the archived original of an enhanced version whose base left and joins again', async () => {
    enhance(52, 42);
    enhance(55, 45);
    await put('tooltips/52.json', document(52, 'Pulse enhanced'));
    await put('tooltips/55.json', document(55, 'Underdog enhanced'));
    const original = files.get('tooltips/55.json')!;
    const enhancedBy = (...members: number[]) =>
      join({ acknowledgeConflicts: true, enhanced: { canonical: 52, members } });
    await run([enhancedBy(55)]);
    // Bungie renames the base, which leaves alone, and then names it back.
    await fillOld();
    items[45] = { ...item(45), name: 'Renamed' };
    await run([{ op: 'removeMember', canonical: 42, member: 45 }]);
    items[45] = item(45);
    enhance(56, 45);
    expect(read('tooltips/55.json')).toBeNull();
    const { config } = await run([enhancedBy(55, 56)]);
    expect(config.groups[52]!.members).toEqual([52, 55, 56]);
    await run([{ op: 'ungroup', canonical: 52 }]);
    expect(files.get('tooltips/55.json')).toBe(original);
  });

  it.each<[string, () => unknown, string]>([
    ['the entry has none', () => enhance(55, 45), 'Perk (42) has no enhanced version'],
    [
      'it does not match',
      () => (enhance(52, 42), enhance(55, 45, { plugCategoryHash: 21 })),
      'it does not match Perk (52) in the game',
    ],
    [
      'the other one has no text',
      async () => {
        enhance(52, 42);
        enhance(55, 45);
        await put('tooltips/55.json', document(55, 'Underdog enhanced'));
      },
      'Perk (52) has no English text',
    ],
  ])('joins only the base, and says so, when %s', async (_name, setup, why) => {
    await setup();
    const shown = await preview();
    expect(shown.pairs).toHaveLength(1);
    expect(shown.notes).toEqual([`The enhanced version Perk (55) keeps its own text: ${why}.`]);
    const { config } = await run([join({ acknowledgeConflicts: true })]);
    expect(Object.keys(config.groups)).toEqual(['42']);
  });

  it('refuses the whole join when its enhanced version leads a group', async () => {
    enhance(52, 42);
    enhance(55, 45);
    enhance(56, 45);
    await run([await intent('accept', [55, 56])]);
    await expect(preview()).rejects.toMatchObject({
      message:
        'Perk (55) is the main entry of its group. Take these perks out of it first: Perk (56)',
    });
  });

  it('names a language the entry lacks, and never takes the English away', async () => {
    const translated = document(45, 'Underdog');
    Object.assign(translated.text, { de: { ...translated.text.en, text: 'Deutsch' } });
    await put('tooltips/45.json', translated);
    expect((await preview()).missing).toEqual(['de']);
    await expect(run([join()])).rejects.toMatchObject({
      status: 422,
      message: 'Another saved text gives way, and the entry has no de text; acknowledge it',
    });
    await put('tooltips/42.json', { ...document(42), text: {} });
    for (const attempt of [preview(), run([join({ acknowledgeConflicts: true })])])
      await expect(attempt).rejects.toMatchObject({
        status: 422,
        message: 'Perk (42) has no English text yet. Write it first, or keep both entries',
      });
    expect(writes).not.toHaveBeenCalled();
  });

  it.each<[string, () => unknown, string | RegExp]>([
    ['another name', () => (items[45]!.name = 'Other'), /does not fit/],
    ['another category', () => (items[45]!.categoryId = 'armor-mod'), /does not fit/],
    ['another kind', () => (items[45]!.plugCategoryHash = 21), /does not fit/],
    ['no game data', () => delete items[45], 'Tooltip 45 is not in the game data'],
    [
      'a shared sandbox identity',
      () => (conflicts = { 45: [42, 43] }),
      'Perk (45) is a shared sandbox perk',
    ],
    [
      'an entry the game data points elsewhere',
      () => (generated = { 42: { to: 44, kind: 'frame' } }),
      'Perk (42) shows the text of Perk (44); join that entry',
    ],
    [
      'an entry in Inactive',
      () => put('config/inactive.json', { 42: { by: 1, at: '2026-12-01T00:00:00Z' } }),
      'Perk (42) is in Inactive. Move it out first',
    ],
    [
      'an entry that imports the perk',
      () => put('tooltips/42.json', document(42, 'import main from 45')),
      'The text of Perk (42) imports Perk (45). Change that text first',
    ],
  ])('refuses %s without writing', async (_name, setup, message) => {
    await setup();
    for (const attempt of [() => preview(), () => run([join({ acknowledgeConflicts: true })])])
      await expect(attempt()).rejects.toMatchObject({
        status: 422,
        message: typeof message === 'string' ? message : expect.stringMatching(message),
      });
    expect(writes).not.toHaveBeenCalled();
  });

  it('is for maintainers, at the reviewed head, with the publisher that keeps the row', async () => {
    const op = join({ acknowledgeConflicts: true });
    for (const id of [2, 3, 4, 5, 7]) {
      const user = { id, login: 'other' };
      await expect(run([op], user)).rejects.toMatchObject({ status: 403 });
      await expect(preview(45, 42, user)).rejects.toMatchObject({ status: 403 });
    }
    await expect(run([op], actor, sha(1))).rejects.toMatchObject({ status: 409 });
    await expect(run([op, join({ member: 46 })])).rejects.toMatchObject({ status: 422 });
    await expect(preview(42)).rejects.toMatchObject({ status: 400 });
    expect(writes).not.toHaveBeenCalled();
    const before = new Map(files);
    writes.mockRejectedValueOnce(new RefRace('moved'));
    await expect(run([op])).rejects.toMatchObject({ status: 409 });
    expect(files).toEqual(before);
    await put('.publisher/PIN', { publisherVersion: 1 });
    await expect(run([op])).rejects.toMatchObject({
      status: 409,
      message: 'Joining perks needs the updated publisher',
    });
  });

  it('keeps the publish marker of a perk whose join is undone before a publish', async () => {
    const markers = { 42: 'a'.repeat(64), 45: 'b'.repeat(64) };
    await put('live/pushed.json', markers);
    const undo = async () => {
      await run([join({ acknowledgeConflicts: true })]);
      if (published) await put('live/pushed.json', { 42: markers[42] });
      await run([{ op: 'removeMember', canonical: 42, member: 45 }]);
      return read('live/pushed.json')!.value;
    };
    let published = false;
    expect(await undo()).toEqual(markers);
    // The publisher clears it once apps show the entry's text for the perk, so it is new then.
    published = true;
    expect(await undo()).toEqual({ 42: markers[42] });
  });

  it('refuses a perk that already joined, whatever else the request names', async () => {
    await run([join({ acknowledgeConflicts: true })]);
    for (const more of [{}, { enhanced: { canonical: 52, members: [55] } }])
      await expect(run([join({ acknowledgeConflicts: true, ...more })])).rejects.toMatchObject({
        status: 422,
        message: 'Perk (45) already shows the text of Perk (42). Reload the editor data',
      });
    expect(writes).toHaveBeenCalledTimes(1);
  });

  it('names what to do first when the entry is a changed member of another group', async () => {
    const members = [44, 42, 45];
    for (const hash of members) items[hash] = { ...item(hash), name: 'Old name' };
    await run([{ ...(await intent('accept', members)), acknowledgeConflicts: true } as never]);
    await fillOld();
    await put('tooltips/42.json', document(42, 'Pulse'));
    for (const hash of [42, 45]) items[hash] = item(hash);
    writes.mockClear();
    for (const attempt of [preview(), run([join({ acknowledgeConflicts: true })])])
      await expect(attempt).rejects.toMatchObject({
        status: 422,
        message:
          'Perk (42) no longer fits the group of Old name (44). Take it out of that group first',
      });
    expect(writes).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a changed member',
      [54, 52],
      'Perk (52) no longer fits the group of Old name (54). Take it out of that group first',
    ],
    [
      'a changed main entry',
      [52, 54],
      'Perk (52) no longer fits its own group. Take these perks out of it first: Old name (54)',
    ],
  ])('names what to do first when the enhanced entry is %s', async (_name, pair, message) => {
    const old = { name: 'Old name' };
    for (const hash of [42, 44]) items[hash] = { ...item(hash), ...old };
    enhance(52, 42, old);
    enhance(54, 44, old);
    await run([{ ...(await intent('accept', [44, 42])), acknowledgeConflicts: true } as never]);
    await run([await intent('accept', pair)]);
    await fillOld();
    // Bungie renames both versions, and only the base leaves its group.
    items[42] = item(42);
    enhance(52, 42);
    enhance(55, 45);
    await run([{ op: 'removeMember', canonical: 44, member: 42 }]);
    await put('tooltips/42.json', document(42, 'Pulse'));
    writes.mockClear();
    await expect(preview()).rejects.toMatchObject({ status: 422, message });
    const enhanced = { canonical: 52, members: [55] };
    await expect(run([join({ acknowledgeConflicts: true, enhanced })])).rejects.toMatchObject({
      status: 422,
      message,
    });
    expect(writes).not.toHaveBeenCalled();
  });

  describe('with a sandbox perk both share', () => {
    const at = '2026-12-01T00:00:00Z';
    const pick = (to: number) =>
      put('config/sandbox-pointers.json', {
        version: 1,
        pointers: { 900: { to, candidates: [42, 45], by: 1, at } },
      });
    const shows = async (hash: number) => {
      const { config } = await run();
      const pointers = read('config/sandbox-pointers.json')?.value as SandboxPointers | undefined;
      const { aliases } = composeAliases({}, config, items, conflicts as never, pointers);
      return resolveAlias(hash, aliases);
    };
    beforeEach(() => {
      for (const hash of [42, 43, 45]) items[hash]!.sandboxPerkHashes = [900];
      conflicts = { 900: [42, 43, 45] };
    });

    it.each([
      ['the entry', 42, 42],
      ['the joined perk', 45, 45],
      ['nothing', undefined, 900],
    ])('a join and its undo leave a pick of %s alone', async (_name, to, alone) => {
      if (to) await pick(to);
      const stored = files.get('config/sandbox-pointers.json');
      expect(await shows(900)).toBe(alone);
      await run([join({ acknowledgeConflicts: true })]);
      expect(files.get('config/sandbox-pointers.json')).toBe(stored);
      expect(await shows(900)).toBe(to ? 42 : 900);
      const undone = await run([{ op: 'removeMember', canonical: 42, member: 45 }]);
      expect(undone.config.joined).toBeUndefined();
      expect(files.get('config/sandbox-pointers.json')).toBe(stored);
      expect(await shows(900)).toBe(alone);
    });

    it('only a perk joined by hand may leave', async () => {
      await run([{ ...(await intent()), acknowledgeConflicts: true } as AliasGroupOperation]);
      await run([join({ acknowledgeConflicts: true })]);
      const leave = (canonical: number, member: number) =>
        run([{ op: 'removeMember', canonical, member }]);
      await expect(leave(42, 43)).rejects.toMatchObject({ status: 422 });
      // Another main entry keeps the record of every perk but itself.
      await run([{ op: 'setCanonical', canonical: 42, to: 43, acknowledgeConflicts: true }]);
      expect(Object.keys(groups().joined!)).toEqual(['45']);
      const moved = { files: new Map(files), head };
      expect((await leave(43, 45)).config.joined).toBeUndefined();
      ({ files, head } = moved);
      await run([{ op: 'setCanonical', canonical: 43, to: 45, acknowledgeConflicts: true }]);
      expect(groups().joined).toBeUndefined();
      ({ files, head } = moved);
      await expect(leave(43, 42)).rejects.toMatchObject({ status: 422 });
    });
  });

  /** Enough unchanged groups for one changed perk to be drift. */
  async function fillOld() {
    const config = groups();
    const template = Object.values(config.groups)[0]!;
    for (let hash = 1000; hash < 1040; hash += 2) {
      for (const member of [hash, hash + 1])
        items[member] = { ...item(member), name: `Filler ${hash}` };
      config.groups[hash] = {
        ...template,
        members: [hash, hash + 1],
        basis: { name: `Filler ${hash}`, categoryId: 'weapon-trait' },
      };
    }
    await put(aliasGroupsPath, config);
  }
});
