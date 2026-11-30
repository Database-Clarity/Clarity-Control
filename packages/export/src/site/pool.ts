// Per-file isolation (spec section 3, "Workload bounds" and "build-site steps"): every file builds
// in a killable child process with a time limit, in a pool of two. A child parses the input once
// and then builds files one at a time; a child that times out or crashes is killed and replaced.
// Output validation (JSON, size, references, path) runs inside the child, so a file that breaks
// validation can never take the parent or another project down.
import { fork, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type * as Engine from '../index.js';
import type { ExportFile } from '../v2/config.js';
import { markerSet } from '../v2/markers.js';
import { sha256 } from './util.js';

export type ChildInit = {
  engineDir: string;
  inputPath: string;
  catalogPath: string;
  identicalPath: string;
};

export type BuildJob = {
  key: string;
  projectId: string;
  /** The file's URLs (engine fileUrls): one, or one per language. */
  urls: { path: string; languages: string[] }[];
  file: ExportFile;
  /** Retained URLs whose previous deployment used the historical selection. */
  historicalUrls: string[];
  /** Output `i` (URL `urls[i]`) is written to `<outPath>.<i>`. */
  outPath: string;
  /** Limit per URL. */
  maxBytes: number;
};

/** One built URL. */
export type BuiltOutput = {
  path: string;
  outPath: string;
  sha256: string;
  bytes: number;
  markers: string[];
  languages: string[];
};

export type BuildResult =
  | { key: string; ok: true; outputs: BuiltOutput[]; notices: unknown[] }
  | { key: string; ok: false; error: string; reason: 'failed' | 'invalid' | 'timeout' | 'crashed' };

// --- child side -------------------------------------------------------------------------------

/** Entry of the child process (`build-site.mjs child`). */
export async function childMain() {
  let engine: typeof Engine | undefined;
  let input: Engine.LegacyInput | undefined;
  let options: Engine.CompileOptions | undefined;
  const send = (message: unknown) => process.send!(message);
  process.on('message', async (message: { type: string; init?: ChildInit; job?: BuildJob }) => {
    if (message.type === 'init' && message.init) {
      const init = message.init;
      engine = (await import(pathToFileURL(`${init.engineDir}/engine.mjs`).href)) as typeof Engine;
      input = JSON.parse(readFileSync(init.inputPath, 'utf8')) as Engine.LegacyInput;
      options = {
        catalog: JSON.parse(readFileSync(init.catalogPath, 'utf8')) as Engine.Catalog,
        identical: JSON.parse(readFileSync(init.identicalPath, 'utf8')) as number[],
      };
      send({ type: 'ready' });
      return;
    }
    if (message.type === 'build' && message.job)
      send({ type: 'done', result: buildOne(message.job) });
  });

  function buildOne(job: BuildJob): BuildResult {
    let outputs: { languages?: readonly string[]; bytes: Uint8Array }[];
    let notices: unknown[];
    try {
      const historical = new Set(job.historicalUrls);
      const plan = engine!.compile(input!, job.file, {
        ...options!,
        retained: historical.size === job.urls.length ? true : undefined,
      });
      outputs = plan.outputs ?? [{ bytes: plan.bytes }];
      notices = plan.notices;
      if (historical.size > 0 && historical.size < job.urls.length) {
        const retained = engine!.compile(input!, job.file, { ...options!, retained: true });
        if (retained.outputs?.length !== job.urls.length)
          throw new Error('Retained language outputs do not match their URLs');
        const retainedOutputs = retained.outputs;
        outputs = outputs.map((output, index) =>
          historical.has(job.urls[index]?.path ?? '') ? retainedOutputs[index]! : output,
        );
        notices = retained.notices;
      }
    } catch (error) {
      return { key: job.key, ok: false, reason: 'failed', error: messageOf(error) };
    }
    // Output validation, inside the isolation (spec section 3, re-check F1).
    try {
      if (outputs.length !== job.urls.length)
        throw new Error(`${outputs.length} outputs for ${job.urls.length} URLs`);
      const built = job.urls.map((url, index) => {
        const { languages, bytes } = outputs[index]!;
        if (languages && languages.join() !== url.languages.join())
          throw new Error(`Output ${index} holds ${languages.join()}, not ${url.languages.join()}`);
        if (
          !url.path.startsWith(`${job.projectId}/`) ||
          url.path.split('/').some((part) => part === '..' || part === '' || part === '.')
        )
          throw new Error(`Path ${url.path} is outside project ${job.projectId}`);
        if (bytes.byteLength > job.maxBytes)
          throw new Error(
            `${url.path}: ${bytes.byteLength} bytes is over the ${job.maxBytes}-byte limit`,
          );
        const parsed = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(bytes),
        ) as unknown;
        if (!engine!.isLegacyFile(job.file)) engine!.validateV2(parsed as Engine.FormatV2File);
        return {
          path: url.path,
          languages: url.languages,
          outPath: `${job.outPath}.${index}`,
          bytes,
          markers: markerSet(parsed, engine!.outputTokens(job.file)),
        };
      });
      for (const output of built) writeFileSync(output.outPath, output.bytes);
      return {
        key: job.key,
        ok: true,
        outputs: built.map(({ bytes, ...output }) => ({
          ...output,
          sha256: sha256(bytes),
          bytes: bytes.byteLength,
        })),
        notices,
      };
    } catch (error) {
      return { key: job.key, ok: false, reason: 'invalid', error: messageOf(error) };
    }
  }
}

const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 500);

// --- parent side ------------------------------------------------------------------------------

type Worker = { child: ChildProcess; ready: Promise<void>; busy: boolean };

/** Environment a child gets: no tokens or secrets, only what Node needs. */
function childEnv(): NodeJS.ProcessEnv {
  const keep = [
    'PATH',
    'Path',
    'SYSTEMROOT',
    'SystemRoot',
    'TEMP',
    'TMP',
    'TMPDIR',
    'HOME',
    'USERPROFILE',
  ];
  return Object.fromEntries(
    keep.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
  );
}

export class BuildPool {
  private workers: Worker[] = [];
  private closed = false;

  constructor(
    private readonly script: string,
    private readonly init: ChildInit,
    private readonly size: number,
    private readonly timeoutMs: number,
  ) {}

  private spawn(): Worker {
    const child = fork(this.script, ['child'], {
      env: childEnv(),
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      serialization: 'json',
    });
    const ready = new Promise<void>((resolve, reject) => {
      const onMessage = (message: { type: string }) => {
        if (message.type === 'ready') {
          child.off('message', onMessage);
          child.off('exit', onExit);
          resolve();
        }
      };
      const onExit = (code: number | null) =>
        reject(new Error(`Build child exited during start (${code})`));
      child.on('message', onMessage);
      child.once('exit', onExit);
    });
    child.send({ type: 'init', init: this.init });
    return { child, ready, busy: false };
  }

  private take(): Worker {
    let worker = this.workers.find(
      (candidate) =>
        !candidate.busy && candidate.child.exitCode === null && !candidate.child.killed,
    );
    if (!worker) {
      if (this.workers.length >= this.size) throw new Error('Pool is full');
      worker = this.spawn();
      this.workers.push(worker);
    }
    worker.busy = true;
    return worker;
  }

  private retire(worker: Worker) {
    worker.child.kill('SIGKILL');
    this.workers = this.workers.filter((candidate) => candidate !== worker);
  }

  get idle() {
    return this.size - this.workers.filter((worker) => worker.busy).length;
  }

  /** Builds one file; never rejects (a failure, timeout, or crash is a result). */
  async run(job: BuildJob): Promise<BuildResult> {
    if (this.closed) return { key: job.key, ok: false, reason: 'crashed', error: 'Pool closed' };
    const worker = this.take();
    try {
      await worker.ready;
    } catch (error) {
      this.retire(worker);
      return { key: job.key, ok: false, reason: 'crashed', error: messageOf(error) };
    }
    return new Promise<BuildResult>((resolve) => {
      const { child } = worker;
      const finish = (result: BuildResult, kill: boolean) => {
        clearTimeout(timer);
        child.off('message', onMessage);
        child.off('exit', onExit);
        if (kill) this.retire(worker);
        else worker.busy = false;
        resolve(result);
      };
      const onMessage = (message: { type: string; result?: BuildResult }) => {
        if (message.type === 'done' && message.result?.key === job.key)
          finish(message.result, false);
      };
      const onExit = (code: number | null, signal: string | null) =>
        finish(
          {
            key: job.key,
            ok: false,
            reason: 'crashed',
            error: `Build child exited (${code ?? signal})`,
          },
          true,
        );
      // The limit counts the build only, not the child's start (input parse).
      const timer = setTimeout(
        () =>
          finish(
            { key: job.key, ok: false, reason: 'timeout', error: `Over ${this.timeoutMs} ms` },
            true,
          ),
        this.timeoutMs,
      );
      child.on('message', onMessage);
      child.once('exit', onExit);
      child.send({ type: 'build', job });
    });
  }

  /** Kills every child (used at the end and when the job budget runs out). */
  close() {
    this.closed = true;
    for (const worker of this.workers) worker.child.kill('SIGKILL');
    this.workers = [];
  }
}
