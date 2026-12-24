import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { LocalRepository, RefRace, type Repository } from './git.js';
import { RemoteRepository, TransportUnresolved } from './remote.js';
vi.setConfig({ testTimeout: 60_000 });
const roots: string[] = [];
function bare() {
  const dir = mkdtempSync(join(tmpdir(), 'remote-contract-'));
  roots.push(dir);
  execFileSync('git', ['init', '--bare', dir], { stdio: 'pipe' });
  execFileSync('git', ['--git-dir', dir, 'config', 'publisher.simulator', 'true']);
  return dir;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of roots.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});
const data = 'refs/heads/editor-data';
const candidate = 'refs/heads/publish-candidate/01K95H00000000000000000001';
const live = 'refs/heads/converter-v2-test';
/**
 * Two runs of the publisher (or a run and a save) on one remote, each with its own copy. The clock
 * stands still, so an answer only gets newer when the code asks again.
 */
function twoRuns() {
  vi.spyOn(performance, 'now').mockReturnValue(0);
  const url = pathToFileURL(bare()).href;
  const [ours, theirs] = [1, 2].map(() => new RemoteRepository(bare(), { fileUrl: url }));
  const base = ours.commit(undefined, { file: ours.writeBlob('base') }, 'Base');
  ours.cas(data, undefined, base);
  ours.cas(live, undefined, base);
  const save = (repo: RemoteRepository, text: string, on = repo.head(data)!) =>
    repo.commit(on, { file: repo.writeBlob(text) }, text);
  return { ours, theirs, base, save };
}
const kinds = (repo: RemoteRepository) =>
  vi.spyOn(repo, 'remoteGit').mock.calls.map(([args]) => args[0]);
it('one request names the data, live, and bundle branches, and serves for two seconds', () => {
  const { ours, base } = twoRuns();
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  ours.cas(candidate, undefined, base);
  expect(kinds(ours)).toEqual([]);
  for (const ref of [data, live, 'refs/heads/editor-data-bundle', data]) ours.head(ref);
  expect(kinds(ours)).toEqual(['ls-remote']);
  now = 2000;
  expect(ours.head(data)).toBe(base);
  expect(kinds(ours)).toHaveLength(1);
  now = 2001;
  expect(ours.head(data)).toBe(base);
  expect(kinds(ours)).toHaveLength(2);
  // A branch outside the answer is asked for, never guessed.
  expect(ours.head(candidate)).toBe(base);
  expect(kinds(ours)).toHaveLength(3);
});
it('our own write is known at once, also a deletion', () => {
  const { ours, save } = twoRuns();
  const next = save(ours, 'ours');
  ours.cas(data, ours.head(data), next);
  expect(ours.head(data)).toBe(next);
  ours.cas(candidate, undefined, next);
  expect(ours.head(candidate)).toBe(next);
  ours.cas(candidate, next, undefined);
  expect(ours.head(candidate)).toBeUndefined();
  const [a, b] = [save(ours, 'data', next), save(ours, 'live', ours.head(live))];
  ours.casMany([
    { ref: data, old: next, next: a },
    { ref: live, old: ours.head(live)!, next: b },
  ]);
  expect([ours.head(data), ours.head(live)]).toEqual([a, b]);
});
it("somebody else's save is never overwritten from an old answer, and is known after the refusal", () => {
  const { ours, theirs, base, save } = twoRuns();
  expect(ours.head(data)).toBe(base);
  const saved = save(theirs, 'their save');
  theirs.cas(data, base, saved);
  // Within the two seconds the answer is old. The write itself asks again.
  expect(ours.head(data)).toBe(base);
  const calls = vi.spyOn(ours, 'remoteGit');
  expect(() => ours.cas(data, base, save(ours, 'ours', base))).toThrow(RefRace);
  expect(calls.mock.calls.filter(([args]) => args[0] === 'push')).toEqual([]);
  expect(ours.head(data)).toBe(saved);
  const next = save(ours, 'ours, on top');
  ours.cas(data, saved, next);
  expect(theirs.head(data)).toBe(next);
});
it('a push between the answer and the fetch does not pair its new data with the old live branch', () => {
  const { ours, theirs, base, save } = twoRuns();
  const first = save(theirs, 'their save');
  theirs.cas(data, base, first);
  const [a, b] = [save(theirs, 'their record', first), save(theirs, 'their live', base)];
  const remoteGit = ours.remoteGit.bind(ours);
  const spy = vi.spyOn(ours, 'remoteGit').mockImplementation((args) => {
    if (args[0] === 'fetch') {
      spy.mockImplementation(remoteGit);
      theirs.casMany([
        { ref: data, old: first, next: a },
        { ref: live, old: base, next: b },
      ]);
    }
    return remoteGit(args);
  });
  expect([ours.head(data), ours.head(live)]).toEqual([a, b]);
});
it.each([data, live])('an old answer about %s cannot publish: neither branch moves', (moved) => {
  const { ours, theirs, base, save } = twoRuns();
  expect([ours.head(data), ours.head(live)]).toEqual([base, base]);
  const other = save(theirs, 'other run', theirs.head(moved)!);
  theirs.cas(moved, base, other);
  const next = save(ours, 'ours', base);
  const before = kinds(ours).filter((kind) => kind === 'push').length;
  expect(() =>
    ours.casMany([
      { ref: data, old: base, next },
      { ref: live, old: base, next },
    ]),
  ).toThrow(RefRace);
  expect(kinds(ours).filter((kind) => kind === 'push')).toHaveLength(before);
  const now = (ref: string) => (ref === moved ? other : base);
  expect([ours.head(data), ours.head(live)]).toEqual([now(data), now(live)]);
});
it('a branch that moves after the last look is stopped by the lease', () => {
  const { ours, theirs, base, save } = twoRuns();
  const next = save(ours, 'ours', base);
  const saved = save(theirs, 'their save');
  const remoteGit = ours.remoteGit.bind(ours);
  let raced = false;
  vi.spyOn(ours, 'remoteGit').mockImplementation((args) => {
    if (args[0] === 'push' && !raced) {
      raced = true;
      theirs.cas(data, base, saved);
    }
    return remoteGit(args);
  });
  expect(() =>
    ours.casMany([
      { ref: data, old: base, next },
      { ref: live, old: base, next },
    ]),
  ).toThrow(RefRace);
  expect(raced).toBe(true);
  expect([ours.head(data), ours.head(live)]).toEqual([saved, base]);
});
it('of two runs at the same time, one publishes and the other is refused', () => {
  const { ours, theirs, base, save } = twoRuns();
  const [a, b] = [save(ours, 'ours'), save(theirs, 'theirs')];
  for (const repo of [ours, theirs]) {
    expect(repo.head(data)).toBe(base);
    expect(repo.head(candidate)).toBeUndefined();
  }
  const updates = (next: string) => [
    { ref: data, old: base, next },
    { ref: live, old: base, next },
  ];
  ours.cas(candidate, undefined, a);
  expect(() => theirs.cas(candidate, undefined, b)).toThrow(RefRace);
  expect(theirs.head(candidate)).toBe(a);
  ours.casMany(updates(a));
  expect(() => theirs.casMany(updates(b))).toThrow(RefRace);
  expect([theirs.head(data), theirs.head(live)]).toEqual([a, a]);
});
it.each(['0123\trefs/heads/editor-data', `${'a'.repeat(40)}\trefs/heads/other`, 'nonsense'])(
  'refuses an invalid answer: %s',
  (answer) => {
    const { ours } = twoRuns();
    vi.spyOn(ours, 'remoteGit').mockReturnValue(answer);
    ours.forget();
    expect(() => ours.head(data)).toThrow(TransportUnresolved);
  },
);
it('fetches only when the asked branch changed', () => {
  const upstream = bare();
  const url = pathToFileURL(upstream).href;
  const writer = new RemoteRepository(bare(), { fileUrl: url });
  const a = writer.commit(undefined, { file: writer.writeBlob('one') }, 'first');
  const b = writer.commit(a, { file: writer.writeBlob('two') }, 'second');
  const reader = new RemoteRepository(bare(), { fileUrl: url });
  const calls = vi.spyOn(reader, 'remoteGit');
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 2001));
  writer.cas(candidate, undefined, a);
  expect(reader.head(candidate)).toBe(a);
  expect(reader.head(candidate)).toBe(a);
  writer.cas(candidate, a, b);
  expect(reader.head(candidate)).toBe(b);
  expect(reader.ancestor(a, b)).toBe(true);
  writer.cas(candidate, b, undefined);
  expect(reader.head(candidate)).toBeUndefined();
  expect(calls.mock.calls.map(([args]) => args[0])).toEqual([
    'ls-remote',
    'fetch',
    'ls-remote',
    'ls-remote',
    'fetch',
    'ls-remote',
  ]);
});
it('allowlisted publication plans grant only their selected target, including atomic writes', () => {
  for (const liveBranch of ['converter-v2-test', 'converter'] as const) {
    const repo = new RemoteRepository(bare(), { fileUrl: pathToFileURL(bare()).href, liveBranch });
    const live = `refs/heads/${liveBranch}`;
    const other = `refs/heads/${liveBranch === 'converter' ? 'converter-v2-test' : 'converter'}`;
    expect(() => repo.head(other)).toThrow('outside publisher scope');
    expect(() => repo.head('refs/heads/live')).toThrow('outside publisher scope');
    const a = repo.commit(undefined, { input: repo.writeBlob('old') }, 'Base');
    const b = repo.commit(a, { input: repo.writeBlob('new') }, 'Advance');
    repo.cas(data, undefined, a);
    repo.cas(live, undefined, a);
    repo.casMany([
      { ref: data, old: a, next: b },
      { ref: live, old: a, next: b },
    ]);
    expect(repo.head(data)).toBe(b);
    expect(repo.head(live)).toBe(b);
    expect(() =>
      repo.casMany([
        { ref: data, old: b, next: a },
        { ref: live, old: b, next: a },
      ]),
    ).toThrow('advance both branches');
  }
});
it('simulator and real file:// Git implement the same publication CAS contract', () => {
  const run = (repo: Repository) => {
    const blob = repo.writeBlob('exact bytes\n');
    const a = repo.commit(undefined, { file: blob }, 'base');
    repo.cas(data, undefined, a);
    const b = repo.commit(a, { file: blob, receipt: repo.writeBlob('receipt') }, 'publish');
    repo.cas(candidate, undefined, b);
    expect(() => repo.cas(candidate, undefined, a)).toThrow(RefRace);
    const c = repo.commit(a, { file: blob, receipt: repo.writeBlob('rebased') }, 'rebase');
    repo.cas(candidate, b, c);
    expect(() => repo.cas(candidate, b, a)).toThrow(RefRace);
    repo.cas(data, a, c);
    expect(() => repo.cas(data, a, b)).toThrow(RefRace);
    repo.cas(candidate, c, undefined);
    return {
      tree: repo.tree(repo.head(data)!),
      bytes: repo.blob(blob),
      candidateDeleted: repo.head(candidate) === undefined,
      ancestor: repo.ancestor(a, repo.head(data)!),
      additions: repo.additions(repo.head(data)!, 'receipt').map((e) => e.path),
    };
  };
  const simulator = new LocalRepository(bare());
  const remote = new RemoteRepository(bare(), { fileUrl: pathToFileURL(bare()).href });
  expect(run(remote)).toEqual(run(simulator));
});
it('preserves complete Git paths and their modes when reading a tree', () => {
  const repo = new RemoteRepository(bare(), { fileUrl: pathToFileURL(bare()).href });
  const oid = repo.git(['hash-object', '-w', '--stdin'], 'test data').trim();
  const filename = 'sample\tfilename';
  const tree = repo.git(['mktree', '-z'], `100755 blob ${oid}\t${filename}\0`).trim();
  const commit = repo.git(['commit-tree', tree], 'Example tree').trim();
  expect(repo.tree(commit)).toEqual({ [filename]: oid });
  expect(repo.treeModes(commit)).toEqual({ [filename]: '100755' });
});
it('local Git reads return real-size output beyond the 1 MiB child-process default', () => {
  // Phase B run 1 hit "spawnSync git ENOBUFS" on the real data repo; fixtures were too small.
  const repo = new LocalRepository(bare());
  const bytes = 'x'.repeat(2 << 20);
  const oid = repo.writeBlob(bytes);
  const tree = Object.fromEntries(
    Array.from({ length: 6000 }, (_, i) => [`items/${'p'.repeat(200)}-${i}.json`, oid]),
  );
  const head = repo.commit(undefined, tree, 'large');
  const fresh = new LocalRepository(repo.path);
  expect(fresh.blob(oid)).toBe(bytes);
  expect(fresh.tree(head)).toEqual(tree);
  expect(fresh.additions(head, 'items')).toHaveLength(6000);
});
/** Every Git command a repository starts, in order. */
class CountingRepository extends LocalRepository {
  commands: string[] = [];
  protected override gitBytes(...args: Parameters<LocalRepository['gitBytes']>) {
    this.commands?.push(args[0][0]);
    return super.gitBytes(...args);
  }
}
const bulk = (count: number, text: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => [`tooltips/${i}.json`, text(i)] as const);
it('bulk documents use one Git process to write and one to read, byte for byte', () => {
  const writer = new CountingRepository(bare());
  const documents = [
    ...bulk(400, (i) => `{"hash":${i}}\n`),
    ['tooltips/empty.json', ''],
    ['tooltips/bytes.json', 'CRLF\r\nNUL\0 \u00e9\u{1f600} \ufeffdone\nblob\ndata 3\n'],
    ['globals/large.json', 'x'.repeat(2 << 20)],
    ['config/plain.json', 'not bulk'],
  ] as const;
  writer.commands = [];
  const tree = Object.fromEntries(documents.map(([path, text]) => [path, writer.writeBlob(text)]));
  const head = writer.commit(undefined, tree, 'bulk');
  expect(writer.commands).toEqual([
    'fast-import',
    'read-tree',
    'update-index',
    'write-tree',
    'commit-tree',
  ]);
  for (const [path, text] of documents.slice(-6))
    expect(writer.git(['hash-object', '--stdin'], text).trim()).toBe(tree[path]);
  writer.commands = [];
  writer.commit(head, { ...tree, again: writer.writeBlob('{"hash":1}\n') }, 'unchanged bytes');
  expect(writer.commands).not.toContain('fast-import');

  const reader = new CountingRepository(writer.path);
  reader.commands = [];
  expect(reader.tree(head)).toEqual(tree);
  expect(documents.map(([path]) => reader.blob(tree[path]))).toEqual(
    documents.map(([, text]) => text),
  );
  expect(reader.commands).toEqual(['ls-tree', 'cat-file', 'cat-file']);
  // A step that needs no bulk document starts no bulk read.
  const metadata = new CountingRepository(writer.path);
  metadata.commands = [];
  expect(metadata.blob(metadata.tree(head)['config/plain.json'])).toBe('not bulk');
  expect(metadata.commands).toEqual(['ls-tree', 'cat-file']);
  expect(writer.git(['fsck', '--strict', '--no-dangling'])).toBe('');
});
it('batched reads decode invalid UTF-8 exactly like a single read', () => {
  const repo = new LocalRepository(bare());
  const oid = execFileSync('git', ['--git-dir', repo.path, 'hash-object', '-w', '--stdin'], {
    input: Buffer.from([0x22, 0xff, 0xc3, 0x28, 0x0a, 0x22]),
  })
    .toString()
    .trim();
  const commit = (path: string) => {
    const env = { GIT_INDEX_FILE: join(bare(), 'index') };
    repo.git(['update-index', '-z', '--index-info'], `100644 ${oid}\t${path}\0`, env);
    return repo
      .git(['commit-tree', repo.git(['write-tree'], undefined, env).trim()], 'bytes')
      .trim();
  };
  const batched = new LocalRepository(repo.path),
    single = new LocalRepository(repo.path);
  batched.tree(commit('tooltips/1.json'));
  single.tree(commit('other/1.json'));
  expect(batched.blob(oid)).toBe(single.blob(oid));
});
it('a missing object or a non-blob fails when it is read, exactly as a single read does', () => {
  const repo = new LocalRepository(bare());
  const head = repo.commit(
    undefined,
    Object.fromEntries(bulk(20, (i) => `doc ${i}`).map(([p, text]) => [p, repo.writeBlob(text)])),
    'base',
  );
  const tree = repo.tree(head);
  const gone = 'f'.repeat(40);
  const subtree = repo.git(['rev-parse', `${head}:tooltips`]).trim();
  const listing = Object.entries(tree).map(([path, oid]) => `100644 blob ${oid}\t${path}\0`);
  for (const bad of [gone, subtree]) {
    class Damaged extends LocalRepository {
      override git(...args: Parameters<LocalRepository['git']>) {
        return args[0][0] === 'ls-tree'
          ? [`100644 blob ${bad}\ttooltips/bad.json\0`, ...listing].join('')
          : super.git(...args);
      }
    }
    const damaged = new Damaged(repo.path);
    expect(damaged.tree(head)['tooltips/bad.json']).toBe(bad);
    expect(damaged.blob(tree['tooltips/7.json'])).toBe('doc 7');
    expect(() => damaged.blob(bad)).toThrow();
  }
});
it.each(['cut', 'renamed', 'extra', 'failed'])('a %s batch read yields no bytes', (kind) => {
  let fault: string | undefined = kind;
  const repo = new LocalRepository(bare());
  const head = repo.commit(
    undefined,
    Object.fromEntries(bulk(3, (i) => `doc ${i}`).map(([p, text]) => [p, repo.writeBlob(text)])),
    'base',
  );
  class Faulty extends LocalRepository {
    protected override gitBytes(...args: Parameters<LocalRepository['gitBytes']>) {
      const output = super.gitBytes(...args);
      if (!fault || !args[0].includes('--batch')) return output;
      if (fault === 'failed') throw new Error('cat-file died');
      if (fault === 'cut') return output.subarray(0, output.length - 4);
      if (fault === 'extra') return Buffer.concat([output, Buffer.from('more\n')]);
      return Buffer.from(output.toString().replace(/^.{40}/, '0'.repeat(40)));
    }
  }
  const faulty = new Faulty(repo.path);
  const tree = faulty.tree(head);
  for (let attempt = 0; attempt < 2; attempt++)
    for (const oid of Object.values(tree))
      expect(() => faulty.blob(oid)).toThrow(
        kind === 'failed' ? 'cat-file died' : 'Unexpected Git batch output',
      );
  fault = undefined;
  expect(Object.values(tree).map((oid) => faulty.blob(oid))).toEqual(['doc 0', 'doc 1', 'doc 2']);
});
it('no Git process inherits the hosted token', () => {
  vi.stubEnv('GITHUB_TOKEN', 'test-secret-token');
  const repo = new LocalRepository(bare());
  expect(repo.git(['-c', 'alias.show-env=!env', 'show-env'])).not.toContain('test-secret-token');
  vi.unstubAllEnvs();
});
it('a failed or partial blob import commits nothing and can be retried', () => {
  let fault: 'dies' | 'skips' | undefined = 'dies';
  class Faulty extends LocalRepository {
    protected override gitBytes(...args: Parameters<LocalRepository['gitBytes']>) {
      if (args[0][0] === 'fast-import' && fault === 'dies') throw new Error('fast-import died');
      if (args[0][0] === 'fast-import' && fault === 'skips') return Buffer.alloc(0);
      return super.gitBytes(...args);
    }
  }
  const repo = new Faulty(bare());
  const tree = { 'tooltips/1.json': repo.writeBlob('one') };
  expect(() => repo.commit(undefined, tree, 'dies')).toThrow('fast-import died');
  expect(repo.git(['count-objects']).trim()).toMatch(/^0 objects/);
  fault = undefined;
  const head = repo.commit(undefined, tree, 'retry');
  expect(new LocalRepository(repo.path).blob(tree['tooltips/1.json'])).toBe('one');
  fault = 'skips';
  const second = { ...tree, 'tooltips/2.json': repo.writeBlob('two') };
  expect(() => repo.commit(head, second, 'skips')).toThrow('Unexpected Git import output');
  expect(repo.git(['for-each-ref'])).toBe('');
  fault = undefined;
  const retried = repo.commit(head, second, 'retry');
  expect(new LocalRepository(repo.path).blob(second['tooltips/2.json'])).toBe('two');
  expect(repo.git(['ls-tree', '-r', '--name-only', retried])).toContain('tooltips/2.json');
});
it('real receive-pack timeout remains unresolved and can reconcile the exact commit', async () => {
  const upstream = bare();
  class PushTimeoutRepository extends RemoteRepository {
    timeoutPush = true;
    override remoteGit(args: string[]) {
      this.commandTimeout = args[0] === 'push' && this.timeoutPush ? 1000 : 120_000;
      try {
        return super.remoteGit(args);
      } finally {
        this.commandTimeout = 120_000;
      }
    }
  }
  const repo = new PushTimeoutRepository(bare(), {
    fileUrl: pathToFileURL(upstream).href,
  });
  const a = repo.commit(undefined, { file: repo.writeBlob('bytes') }, 'base');
  const hook = join(upstream, 'hooks', 'pre-receive');
  const finished = hook + '.finished';
  const accept = hook + '.accept';
  // Keep this script immutable: a shell can read it incrementally after the client is killed.
  // Each invocation chooses its outcome before sleeping, so the first always rejects even
  // if the retry is enabled before that shell actually exits.
  writeFileSync(
    hook,
    '#!/bin/sh\nif [ -f "$0.accept" ]; then\n  exit 0\nfi\nsleep 3\ntouch "$0.finished"\nexit 1\n',
  );
  chmodSync(hook, 0o755);
  expect(() => repo.cas(data, undefined, a)).toThrow(TransportUnresolved);
  // The marker establishes that the old invocation selected rejection; it need not have exited.
  const deadline = Date.now() + 20_000;
  while (!existsSync(finished)) {
    if (Date.now() > deadline) throw new Error('Timed-out receive hook did not finish');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // No success inferred from absent ref; retry uses the exact original commit.
  writeFileSync(accept, '');
  repo.timeoutPush = false;
  repo.cas(data, undefined, a);
  expect(repo.head(data)).toBe(a);
});
it('GitHub credentials travel only through process env and errors are redacted', () => {
  const token = 'test-secret-token';
  const repo = new RemoteRepository(bare(), {
    repo: 'Database-Clarity/Live-Clarity-Database',
    token,
  });
  const git = vi.spyOn(repo, 'git').mockImplementation(() => {
    throw new Error(token);
  });
  expect(() =>
    repo.remoteGit(['ls-remote', 'https://github.com/Database-Clarity/Live-Clarity-Database.git']),
  ).toThrow('Remote Git outcome unresolved');
  const [args, , env] = git.mock.calls[0];
  expect(JSON.stringify(args)).not.toContain(token);
  expect(env).toMatchObject({ GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '2' });
});
it('a missing per-ref acknowledgement cannot be treated as success', () => {
  const repo = new RemoteRepository(bare(), { fileUrl: pathToFileURL(bare()).href });
  const commit = repo.commit(undefined, { file: repo.writeBlob('bytes') }, 'candidate');
  const remoteGit = repo.remoteGit.bind(repo);
  vi.spyOn(repo, 'remoteGit').mockImplementation((args) =>
    args[0] === 'push' ? '' : remoteGit(args),
  );
  expect(() => repo.cas(candidate, undefined, commit)).toThrow(TransportUnresolved);
  expect(repo.head(candidate)).toBeUndefined();
});
