/// <reference lib="webworker" />
// The export preview's Web Worker (spec section 3, "Pinned engine and inputs"): it fetches the
// snapshot's engine.mjs as text, verifies its sha256, and imports it from a blob: URL, so every
// build here uses exactly the engine the data site was built with. Samples coalesce: only the
// newest sample request is answered (older ones are superseded on the page).
import type { CategoryAvailability, ExportFile } from '@clarity/export';
import {
  entriesOf,
  loadSnapshot,
  Preview,
  SnapshotMismatch,
  type Engine,
  type LiveRef,
  type PreviewIo,
} from './previewCore';
import type { BuildStatus } from './site';

export type PreviewRequest =
  | { type: 'init'; site: string; liveRaw: string; status: BuildStatus }
  | {
      type: 'sample';
      id: number;
      file: ExportFile;
      hash: string;
      live: LiveRef | null;
      withLive: boolean;
      /** The language shown: a file split per language samples that language's URL. */
      language: string | null;
      sandboxTarget?: number;
    }
  | { type: 'numbers'; id: number; file: ExportFile; live: LiveRef | null; language: string | null }
  | { type: 'bytes'; id: number; file: ExportFile }
  | {
      type: 'fileTooltips';
      id: number;
      file: ExportFile;
      live: LiveRef | null;
      language: string | null;
    }
  | { type: 'sandboxNames'; id: number }
  | { type: 'published'; id: number; language: string };

export type PreviewReply =
  | { type: 'ready'; buildId: string; options: CategoryAvailability[] | null }
  | { type: 'init-error'; message: string; mismatch: boolean }
  | { type: 'result'; id: number; result: unknown; ms: number }
  | { type: 'error'; id: number; message: string };

export interface FileTooltip {
  hash: string;
  name?: string;
  sandbox?: true;
}

/** Search candidates come from the same output the preview shows, including pinned legacy files. */
async function fileTooltips(
  preview: Preview,
  { file, live, language }: Extract<PreviewRequest, { type: 'fileTooltips' }>,
): Promise<FileTooltip[]> {
  const { engine, input } = preview.snapshot;
  const entries =
    live?.kind === 'legacy'
      ? await preview.liveEntries(live)
      : await preview.build(file).then((plan) => {
          const output = plan.outputs?.find((option) =>
            option.languages.some((lang) => lang === language),
          );
          return (
            output?.expanded ?? plan.expanded ?? entriesOf(engine, output?.bytes ?? plan.bytes)
          );
        });
  return Object.entries(entries).map(([hash, entry]) => {
    const perk = input.perks[hash];
    const alias = perk && 'aliasOf' in perk ? perk : undefined;
    const source = alias ? input.perks[alias.aliasOf] : perk;
    const exportedName = (entry as { name?: unknown } | null)?.name;
    const name = typeof exportedName === 'string' ? exportedName : perk?.name ?? source?.name;
    return {
      hash,
      ...(name ? { name } : {}),
      ...(alias?.aliasKind === 'sandbox' ? { sandbox: true } : {}),
    };
  });
}

const scope = self as unknown as DedicatedWorkerGlobalScope;

const io: PreviewIo = {
  fetch: (url, init) => fetch(url, init),
  async importEngine(source) {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    try {
      return (await import(/* @vite-ignore */ url)) as Engine;
    } finally {
      URL.revokeObjectURL(url);
    }
  },
  async sha256(bytes) {
    const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  },
  async gzipSize(bytes) {
    if (typeof CompressionStream === 'undefined') return null;
    const stream = new Blob([bytes as BlobPart])
      .stream()
      .pipeThrough(new CompressionStream('gzip'));
    return (await new Response(stream).arrayBuffer()).byteLength;
  },
};

let preview: Promise<Preview> | null = null;
let latestSample: Extract<PreviewRequest, { type: 'sample' }> | null = null;
let sampling = false;

const post = (reply: PreviewReply) => scope.postMessage(reply);

async function answer(id: number, work: () => Promise<unknown>) {
  const started = performance.now();
  try {
    const result = await work();
    post({ type: 'result', id, result, ms: performance.now() - started });
  } catch (error) {
    post({ type: 'error', id, message: error instanceof Error ? error.message : String(error) });
  }
}

async function drainSamples() {
  if (sampling) return;
  sampling = true;
  try {
    while (latestSample) {
      const request = latestSample;
      latestSample = null;
      const ready = await preview!;
      await answer(request.id, async () => ({
        preview: await ready.sample(
          request.file,
          request.hash,
          request.live,
          request.language,
          request.sandboxTarget,
        ),
        live:
          request.withLive && request.live
            ? await ready.liveSample(request.live, request.hash)
            : null,
      }));
    }
  } finally {
    sampling = false;
  }
}

scope.onmessage = (event: MessageEvent<PreviewRequest>) => {
  const request = event.data;
  if (request.type === 'init') {
    preview = loadSnapshot(io, request.site, request.status).then(
      (snapshot) => new Preview(io, snapshot, { site: request.site, liveRaw: request.liveRaw }),
    );
    preview
      .then((loaded) =>
        post({ type: 'ready', buildId: request.status.buildId, options: loaded.options() }),
      )
      .catch((error: unknown) =>
        post({
          type: 'init-error',
          message: error instanceof Error ? error.message : String(error),
          mismatch: error instanceof SnapshotMismatch,
        }),
      );
    return;
  }
  if (!preview) {
    post({ type: 'error', id: request.id, message: 'The preview is not loaded' });
    return;
  }
  if (request.type === 'sample') {
    latestSample = request;
    void drainSamples();
    return;
  }
  const ready = preview;
  if (request.type === 'numbers')
    void answer(request.id, async () =>
      (await ready).numbers(request.file, request.live, request.language),
    );
  else if (request.type === 'bytes')
    void answer(request.id, async () => {
      const bytes = await (await ready).bytes(request.file);
      return { sha256: await io.sha256(bytes), bytes: bytes.byteLength };
    });
  else if (request.type === 'fileTooltips')
    void answer(request.id, async () => fileTooltips(await ready, request));
  else if (request.type === 'sandboxNames')
    void answer(request.id, async () => (await ready).sandboxNames());
  else if (request.type === 'published')
    void answer(request.id, async () => (await ready).published(request.language));
};
