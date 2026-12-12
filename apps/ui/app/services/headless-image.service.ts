import type { RuntimeClient } from '@taucad/runtime/client';
import type { TelemetryBatch, TelemetryEntry } from '@taucad/runtime';
import type { ExportFile } from '@taucad/types';
import type { SvgPngOptions, SvgWebpOptions } from '@taucad/image/svg';
import { canonicalJson } from '@taucad/utils/hash';
import { assertRootedPath } from '@taucad/utils/path';
import { z } from 'zod';
import type { imageRuntime } from '#runtime/image-runtime.definition.js';
import type { runtime } from '#runtime/ui-runtime.definition.js';
import { recordHeadlessImageTiming } from '#services/headless-image-debug.js';
import { headlessImageBackend } from '#services/headless-image-backend.js';
import { isDesktopTarget } from '#lib/build-target.js';

type GlbTranscodeInput = Parameters<RuntimeClient<typeof imageRuntime>['transcode']>[0];
type SvgTranscodeInput = Extract<Parameters<RuntimeClient<typeof runtime>['transcode']>[0], { readonly from: 'svg' }>;
type ImageTranscodeInput = GlbTranscodeInput | SvgTranscodeInput;
type ImageFormat = GlbTranscodeInput['to'];
type ImageExportOptions<Format extends ImageFormat> = Extract<
  GlbTranscodeInput,
  { readonly from: 'glb'; readonly to: Format }
>['options'];
type ImageClient = Pick<RuntimeClient, 'connect' | 'terminate'> & {
  transcode(input: ImageTranscodeInput): ReturnType<RuntimeClient<typeof imageRuntime>['transcode']>;
  on(event: 'telemetry', handler: (batch: TelemetryBatch) => void): () => void;
};

type HeadlessImageJobBase = {
  readonly kind: 'automatic-thumbnail' | 'manual-thumbnail' | 'capture';
  readonly identity: string;
  readonly projectId?: string;
  /** Ephemeral caller cancellation; never serialized or included in cache identity. */
  readonly signal?: AbortSignal;
};

type HeadlessGlbImageJob = {
  [Format in ImageFormat]: HeadlessImageJobBase & {
    readonly sourceFormat: 'glb';
    readonly sourcePath: string;
    readonly geometryHash: string;
    readonly content: Uint8Array<ArrayBuffer>;
    readonly format: Format;
    readonly exportOptions: ImageExportOptions<Format>;
  };
}[ImageFormat];

type HeadlessSvgImageJob = {
  [Format in 'png' | 'webp']: HeadlessImageJobBase & {
    readonly sourceFormat: 'svg';
    readonly sourcePath: string;
    readonly content: string;
    readonly format: Format;
    readonly exportOptions?: Format extends 'png' ? SvgPngOptions : SvgWebpOptions;
  };
}['png' | 'webp'];

export type HeadlessImageJob = HeadlessGlbImageJob | HeadlessSvgImageJob;

/** Host-selected execution, separate from the shared image queue and lifecycle. */
export type HeadlessImageBackend = {
  readonly createImageClient: () => Promise<ImageClient>;
  readonly isGpuAvailable?: () => boolean | Promise<boolean>;
  /** Automatic previews may be deferred on a software adapter that stalls the viewport. */
  readonly isAutomaticGpuAvailable?: () => boolean | Promise<boolean>;
  readonly renderSvg?: (
    content: string,
    format: 'png' | 'webp',
    options?: SvgPngOptions | SvgWebpOptions,
  ) => Promise<ExportFile>;
};

export type HeadlessImageServiceDependencies = Partial<HeadlessImageBackend> & {
  readonly debug?: boolean;
};

type QueuedJob = {
  readonly job: HeadlessImageJob;
  readonly resolve: (files: ExportFile[] | undefined) => void;
  readonly reject: (error: unknown) => void;
  readonly enqueuedAt: number;
  readonly queueDepth: number;
  active: boolean;
  settled: boolean;
  readonly cleanupAbort: () => void;
};

export const headlessImageFailureCodeSchema = z.enum([
  'adapter-unavailable',
  'cold-start-deferred',
  'device-lost',
  'driver-unsupported',
  'gpu',
  'parse',
  'encode',
  'unknown',
]);
export type HeadlessImageFailureCode = z.infer<typeof headlessImageFailureCodeSchema>;

const renderIssueDetailsSchema = z.object({ type: z.literal('render'), code: headlessImageFailureCodeSchema });
const svgIssueSchema = z.object({ code: z.enum(['parse', 'encode']) });

/** Stable image-render failure preserved from the runtime issue details. */
export class HeadlessImageError extends Error {
  public readonly code: HeadlessImageFailureCode;
  public get type(): 'render' {
    return 'render';
  }

  public constructor(code: HeadlessImageFailureCode, message: string) {
    super(message);
    this.name = 'HeadlessImageError';
    this.code = code;
  }

  public get isGpuFault(): boolean {
    return this.code === 'adapter-unavailable' || this.code === 'device-lost' || this.code === 'gpu';
  }
}

const issueToError = (
  issue: { readonly message: string; readonly details?: unknown } | undefined,
): HeadlessImageError => {
  const details = renderIssueDetailsSchema.safeParse(issue?.details);
  if (details.success) {
    return new HeadlessImageError(details.data.code, issue?.message ?? 'Image render failed');
  }
  return new HeadlessImageError('unknown', issue?.message ?? 'Image render failed');
};

const svgIssueToError = (error: unknown): HeadlessImageError => {
  const issue = svgIssueSchema.safeParse(error);
  if (issue.success) {
    return new HeadlessImageError(issue.data.code, error instanceof Error ? error.message : 'SVG render failed');
  }
  return new HeadlessImageError('unknown', error instanceof Error ? error.message : String(error));
};

const cloneFiles = (files: readonly ExportFile[]): ExportFile[] =>
  files.map((file) => ({ ...file, bytes: new Uint8Array(file.bytes) }));

const captureCacheKey = (job: HeadlessImageJob): string | undefined =>
  job.kind === 'capture' && job.sourceFormat === 'glb'
    ? `${job.geometryHash}\0${job.format}\0${canonicalJson(job.exportOptions)}`
    : undefined;

const failedAutomaticIdentityLimit = 100;
/**
 * The image worker holds a WebGPU device, its render targets and a wasm heap that never shrinks,
 * so it is released once nothing has asked for an image for this long.
 */
export const imageWorkerIdleMilliseconds = 30_000;
const maxQueuedExplicitJobs = 16;
const maxQueuedExplicitBytes = 64 * 1024 * 1024;
const maxQueuedAutomaticJobs = 8;
const maxQueuedAutomaticBytes = 64 * 1024 * 1024;

const hasExplicitQueueCapacity = (
  queue: readonly QueuedJob[],
  incoming: HeadlessImageJob,
  active: QueuedJob | undefined,
): boolean => {
  const buffers = new Set<ArrayBuffer>();
  if (active?.job.sourceFormat === 'glb') {
    buffers.add(active.job.content.buffer);
  }
  let jobs = 0;
  let bytes = 0;
  for (const job of [...queue.map((entry) => entry.job), incoming]) {
    if (job.kind === 'automatic-thumbnail') {
      continue;
    }
    jobs += 1;
    if (job.sourceFormat === 'svg') {
      bytes += job.content.length * 2;
    } else if (!buffers.has(job.content.buffer)) {
      buffers.add(job.content.buffer);
      bytes += job.content.buffer.byteLength;
    }
  }
  return jobs <= maxQueuedExplicitJobs && bytes <= maxQueuedExplicitBytes;
};

const hasAutomaticQueueCapacity = (queue: readonly QueuedJob[], incoming: HeadlessImageJob): boolean => {
  const buffers = new Set<ArrayBuffer>();
  let jobs = 0;
  let bytes = 0;
  for (const job of [...queue.map((entry) => entry.job), incoming]) {
    if (job.kind !== 'automatic-thumbnail') {
      continue;
    }
    jobs += 1;
    if (job.sourceFormat === 'svg') {
      bytes += job.content.length * 2;
    } else if (!buffers.has(job.content.buffer)) {
      buffers.add(job.content.buffer);
      bytes += job.content.buffer.byteLength;
    }
  }
  return jobs <= maxQueuedAutomaticJobs && bytes <= maxQueuedAutomaticBytes;
};

/**
 * App-owned, lazy image export client shared by thumbnails and agent captures.
 * It serializes GPU work, bounds queued automatic and explicit jobs, coalesces
 * automatic jobs by project, and releases its image worker after
 * {@link imageWorkerIdleMilliseconds} without work.
 */
// M8DIAG: capture-time diagnostic, removed before merge.
const m8diagRecords = (): Array<Record<string, unknown>> => {
  const state = globalThis as typeof globalThis & { __m8diag?: Array<Record<string, unknown>> };
  state.__m8diag ??= [];
  return state.__m8diag;
};
const m8diagInfo = (issues: ReadonlyArray<{ readonly message: string; readonly details?: unknown }>): unknown =>
  issues.find((issue) => issue.message === 'm8diag')?.details;

export class HeadlessImageService {
  // oxlint-disable-next-line typescript/parameter-properties -- UI uses erasableSyntaxOnly, which forbids TypeScript parameter properties.
  private readonly dependencies: HeadlessImageServiceDependencies;
  private readonly backend: HeadlessImageBackend;
  private imageClient: ImageClient | undefined;
  private successfulGlbRender = false;
  private queue: QueuedJob[] = [];
  private activeJob: QueuedJob | undefined;
  private running = false;
  private disposed = false;
  private readonly failedAutomaticIdentities = new Set<string>();
  private activeTelemetry: TelemetryEntry[] | undefined;
  private unsubscribeTelemetry: (() => void) | undefined;
  private generation = 0;
  private lastSuccessfulCapture: { readonly key: string; readonly files: ExportFile[] } | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  public constructor(dependencies: HeadlessImageServiceDependencies = {}) {
    this.dependencies = dependencies;
    this.backend = {
      createImageClient: dependencies.createImageClient ?? headlessImageBackend.createImageClient,
      isGpuAvailable:
        'isGpuAvailable' in dependencies ? dependencies.isGpuAvailable : headlessImageBackend.isGpuAvailable,
      isAutomaticGpuAvailable:
        'isAutomaticGpuAvailable' in dependencies
          ? dependencies.isAutomaticGpuAvailable
          : headlessImageBackend.isAutomaticGpuAvailable,
      renderSvg: 'renderSvg' in dependencies ? dependencies.renderSvg : headlessImageBackend.renderSvg,
    };
  }

  public async export(job: HeadlessImageJob): Promise<ExportFile[] | undefined> {
    assertRootedPath(job.sourcePath);
    job.signal?.throwIfAborted();
    if (this.disposed) {
      throw new Error('HeadlessImageService is disposed');
    }
    const automaticGpuAvailable =
      job.kind === 'automatic-thumbnail' && job.sourceFormat === 'glb' && this.backend.isAutomaticGpuAvailable
        ? await this.backend.isAutomaticGpuAvailable()
        : true;
    job.signal?.throwIfAborted();
    // oxlint-disable-next-line @typescript-eslint/no-unnecessary-condition -- dispose() can run while adapter admission awaits.
    if (this.disposed) {
      throw new Error('HeadlessImageService is disposed');
    }
    if (!automaticGpuAvailable) {
      throw new HeadlessImageError(
        'driver-unsupported',
        'Automatic previews are deferred on this software WebGPU adapter.',
      );
    }
    // Desktop renders in its native utility process; only browser batches need
    // a prior successful render to avoid cold WebGPU startup in the viewport.
    if (
      job.kind === 'automatic-thumbnail' &&
      job.sourceFormat === 'glb' &&
      job.exportOptions.mode === 'batch' &&
      !isDesktopTarget() &&
      !this.successfulGlbRender
    ) {
      throw new HeadlessImageError(
        'cold-start-deferred',
        'Automatic part previews are deferred until the image worker is ready. Retry a part to render it now.',
      );
    }
    if (job.kind === 'automatic-thumbnail' && this.failedAutomaticIdentities.has(job.identity)) {
      return undefined;
    }
    const cacheKey = captureCacheKey(job);
    if (cacheKey && this.lastSuccessfulCapture?.key === cacheKey) {
      const files = cloneFiles(this.lastSuccessfulCapture.files);
      recordHeadlessImageTiming('cache.hit', performance.now(), {
        identity: job.identity,
        geometryHash: job.sourceFormat === 'glb' ? job.geometryHash : job.identity,
        outputCount: files.length,
        outputBytes: files.reduce((total, file) => total + file.bytes.byteLength, 0),
      });
      return files;
    }
    if (
      job.kind !== 'automatic-thumbnail' &&
      (this.running || this.queue.length > 0) &&
      !hasExplicitQueueCapacity(this.queue, job, this.activeJob)
    ) {
      throw new RangeError('Headless image queue is full (16 explicit jobs or 64 MiB of queued source data)');
    }
    const queueForAutomaticAdmission =
      job.kind === 'automatic-thumbnail' && job.projectId
        ? this.queue.filter(
            (entry) => entry.job.kind !== 'automatic-thumbnail' || entry.job.projectId !== job.projectId,
          )
        : this.queue;
    if (
      job.kind === 'automatic-thumbnail' &&
      (this.running || this.queue.length > 0) &&
      !hasAutomaticQueueCapacity(queueForAutomaticAdmission, job)
    ) {
      return undefined;
    }
    return new Promise((resolve, reject) => {
      const settleResolve = (queued: QueuedJob, files: ExportFile[] | undefined): void => {
        if (!queued.settled) {
          queued.settled = true;
          queued.cleanupAbort();
          queued.resolve(files);
        }
      };
      const settleReject = (queued: QueuedJob, error: unknown): void => {
        if (!queued.settled) {
          queued.settled = true;
          queued.cleanupAbort();
          queued.reject(error);
        }
      };
      const abort = (): void => {
        const index = this.queue.indexOf(queued);
        if (index !== -1 && !queued.active) {
          this.queue.splice(index, 1);
        }
        settleReject(queued, job.signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
      };
      const cleanupAbort = (): void => job.signal?.removeEventListener('abort', abort);
      const queued: QueuedJob = {
        job,
        resolve,
        reject,
        enqueuedAt: performance.now(),
        queueDepth: this.queue.length + (this.running ? 1 : 0),
        active: false,
        settled: false,
        cleanupAbort,
      };
      job.signal?.addEventListener('abort', abort, { once: true });
      if (job.signal?.aborted === true) {
        abort();
        return;
      }
      if (job.kind === 'automatic-thumbnail' && job.projectId) {
        const existingIndex = this.queue.findIndex(
          (entry) => entry.job.kind === 'automatic-thumbnail' && entry.job.projectId === job.projectId,
        );
        if (existingIndex === -1) {
          this.queue.push(queued);
        } else {
          settleResolve(this.queue[existingIndex]!, undefined);
          this.queue[existingIndex] = queued;
        }
      } else {
        this.queue.push(queued);
      }
      this.queue.sort(
        (left, right) =>
          Number(left.job.kind === 'automatic-thumbnail') - Number(right.job.kind === 'automatic-thumbnail'),
      );
      void this.drain();
    });
  }

  public dispose(): void {
    this.disposed = true;
    this.cancelIdleRelease();
    this.lastSuccessfulCapture = undefined;
    this.terminateClients();
    if (this.activeJob && !this.activeJob.settled) {
      this.activeJob.settled = true;
      this.activeJob.reject(new Error('HeadlessImageService was disposed'));
    }
    this.activeJob?.cleanupAbort();
    for (const queued of this.queue.splice(0)) {
      queued.cleanupAbort();
      if (!queued.settled) {
        queued.settled = true;
        queued.reject(new Error('HeadlessImageService was disposed'));
      }
    }
  }

  private async drain(): Promise<void> {
    if (this.running || this.disposed) {
      return;
    }
    this.cancelIdleRelease();
    this.running = true;
    try {
      /* oxlint-disable no-await-in-loop -- A single GPU queue must execute image exports serially. */
      while (this.queue.length > 0) {
        const queued = this.queue.shift()!;
        queued.active = true;
        this.activeJob = queued;
        const startedAt = performance.now();
        // M8DIAG
        const m8record: Record<string, unknown> = {
          kind: queued.job.kind,
          id: queued.job.identity.slice(0, 48),
          wait: Math.round(startedAt - queued.enqueuedAt),
          at: Math.round(startedAt),
          depth: queued.queueDepth,
        };
        m8diagRecords().push(m8record);
        /* Every statement that touches a dequeued job lives inside this
         * try/catch: anything raised out here would reject `drain()` — whose
         * only caller discards it — and leave `export()` pending forever. */
        try {
          this.activeTelemetry = this.dependencies.debug ? [] : undefined;
          recordHeadlessImageTiming('queue.wait', queued.enqueuedAt, {
            kind: queued.job.kind,
            identity: queued.job.identity,
            queueDepth: queued.queueDepth,
          });
          const files = await this.execute(queued.job, m8record);
          m8record['ms'] = Math.round(performance.now() - startedAt);
          if (queued.settled) {
            continue;
          }
          const cacheKey = captureCacheKey(queued.job);
          if (cacheKey) {
            this.lastSuccessfulCapture = { key: cacheKey, files: cloneFiles(files) };
          }
          this.failedAutomaticIdentities.delete(queued.job.identity);
          recordHeadlessImageTiming('job.complete', startedAt, {
            kind: queued.job.kind,
            identity: queued.job.identity,
            geometryHash: queued.job.sourceFormat === 'glb' ? queued.job.geometryHash : queued.job.identity,
            outputCount: files.length,
            outputBytes: files.reduce((total, file) => total + file.bytes.byteLength, 0),
            success: true,
          });
          queued.settled = true;
          queued.cleanupAbort();
          queued.resolve(files);
        } catch (error) {
          if (queued.settled) {
            continue;
          }
          // Settle first: the bookkeeping below must not be able to strand the caller.
          queued.settled = true;
          queued.cleanupAbort();
          queued.reject(error);
          const code = error instanceof HeadlessImageError ? error.code : 'unknown';
          m8record['ms'] = Math.round(performance.now() - startedAt);
          m8record['error'] = error instanceof Error ? error.message : String(error);
          console.warn(
            `Headless image job failed (${queued.job.kind}/${code}): ${error instanceof Error ? error.message : String(error)}`,
          );
          if (error instanceof HeadlessImageError && error.isGpuFault) {
            this.terminateClients();
          }
          if (queued.job.kind === 'automatic-thumbnail') {
            this.failedAutomaticIdentities.add(queued.job.identity);
            if (this.failedAutomaticIdentities.size > failedAutomaticIdentityLimit) {
              this.failedAutomaticIdentities.delete(this.failedAutomaticIdentities.values().next().value!);
            }
          }
          recordHeadlessImageTiming('job.complete', startedAt, {
            kind: queued.job.kind,
            identity: queued.job.identity,
            success: false,
            errorCode: code,
          });
        } finally {
          queued.cleanupAbort();
          if (this.activeJob === queued) {
            this.activeJob = undefined;
          }
          /* `activeTelemetry` stays this job's until the next job starts: the worker flushes an operation's spans after
           * its terminal reply, so they arrive once the transcode has resolved and land in the array the job's
           * `runtime.transcode` record holds. */
        }
      }
      /* oxlint-enable no-await-in-loop */
    } finally {
      this.running = false;
      // oxlint-disable-next-line @typescript-eslint/no-unnecessary-condition -- dispose() can run while execute() awaits.
      if (!this.disposed && this.queue.length > 0) {
        void this.drain();
        // oxlint-disable-next-line @typescript-eslint/no-unnecessary-condition -- dispose() can run while execute() awaits.
      } else if (!this.disposed) {
        this.scheduleIdleRelease();
      }
    }
  }

  private async execute(job: HeadlessImageJob, m8record: Record<string, unknown> = {}): Promise<ExportFile[]> {
    job.signal?.throwIfAborted();
    if (job.sourceFormat === 'svg' && this.backend.renderSvg) {
      const { generation } = this;
      try {
        const file = await this.backend.renderSvg(job.content, job.format, job.exportOptions);
        if (this.disposed || generation !== this.generation) {
          throw new Error('Headless image result arrived after its service was disposed');
        }
        return [file];
      } catch (error) {
        throw svgIssueToError(error);
      }
    }

    const client = await this.getImageClient();
    job.signal?.throwIfAborted();
    const { generation } = this;
    const transcodeStartedAt = performance.now();
    const source: ExportFile =
      job.sourceFormat === 'svg'
        ? { name: 'render.svg', bytes: new TextEncoder().encode(job.content), mimeType: 'image/svg+xml' }
        : { name: 'render.glb', bytes: job.content, mimeType: 'model/gltf-binary' };
    const inputBytes = source.bytes.byteLength;
    const result =
      job.sourceFormat === 'svg'
        ? await client.transcode({
            from: 'svg',
            to: job.format,
            files: [source],
            options: job.exportOptions ?? {},
            ...(job.signal === undefined ? {} : { signal: job.signal }),
          })
        : await client.transcode({
            from: 'glb',
            to: job.format,
            files: [source],
            options: job.exportOptions,
            ...(job.signal === undefined ? {} : { signal: job.signal }),
          });
    recordHeadlessImageTiming('runtime.transcode', transcodeStartedAt, {
      kind: job.kind,
      identity: job.identity,
      geometryHash: job.sourceFormat === 'glb' ? job.geometryHash : job.identity,
      inputBytes,
      telemetry: this.activeTelemetry ?? [],
    });
    if (this.disposed || generation !== this.generation) {
      throw new Error('Headless image result arrived after its client was disposed');
    }
    m8record['transcode'] = Math.round(performance.now() - transcodeStartedAt);
    if (!result.success) {
      throw issueToError(result.issues[0]);
    }
    m8record['info'] = m8diagInfo(result.issues);
    if (job.sourceFormat === 'glb') {
      this.successfulGlbRender = true;
      // M8DIAG: the same job without the ground, and without any 0.11 scene presentation, timed back to back.
      const options = job.exportOptions as Record<string, unknown>;
      if (job.kind === 'capture' && options['ground'] !== undefined) {
        const { ground: _ground, ...noGround } = options;
        const { bloom: _bloom, emitters: _emitters, ...plain } = noGround;
        const variants: Array<[string, Record<string, unknown>]> = [
          ['same', options],
          ['noGround', noGround],
          ['plain', { ...plain, background: '#242424' }],
        ];
        for (const [name, variantOptions] of variants) {
          const variantStartedAt = performance.now();
          try {
            // oxlint-disable-next-line no-await-in-loop -- diagnostic
            const variant = await client.transcode({
              from: 'glb',
              to: job.format,
              files: [source],
              options: variantOptions as typeof job.exportOptions,
            } as Parameters<ImageClient['transcode']>[0]);
            m8record[name] = {
              ms: Math.round(performance.now() - variantStartedAt),
              info: variant.success ? m8diagInfo(variant.issues) : variant.issues[0]?.message,
            };
          } catch (error) {
            m8record[name] = {
              ms: Math.round(performance.now() - variantStartedAt),
              error: error instanceof Error ? error.message : String(error),
            };
          }
        }
      }
    }
    return result.data;
  }

  private async getImageClient(): Promise<ImageClient> {
    if (this.imageClient) {
      recordHeadlessImageTiming('worker.ready', performance.now(), { cold: false });
      return this.imageClient;
    }
    if (this.backend.isGpuAvailable && !(await this.backend.isGpuAvailable())) {
      throw new HeadlessImageError(
        'adapter-unavailable',
        isDesktopTarget()
          ? 'WebGPU is unavailable on this computer; use the Tau CLI for image exports.'
          : 'WebGPU is unavailable; update your browser or use the Tau CLI for image exports.',
      );
    }
    const { generation } = this;
    const startedAt = performance.now();
    const client = await this.backend.createImageClient();
    if (this.disposed || generation !== this.generation) {
      client.terminate();
      throw new Error('Headless image client creation was superseded');
    }
    this.imageClient = client;
    if (this.dependencies.debug) {
      this.unsubscribeTelemetry = client.on('telemetry', (batch) => this.activeTelemetry?.push(...batch.entries));
    }
    try {
      await client.connect();
    } catch (error) {
      if (this.imageClient === client) {
        this.terminateClients();
      }
      throw error;
    }
    // oxlint-disable-next-line @typescript-eslint/no-unnecessary-condition -- dispose() can run while connect() awaits.
    if (this.disposed || generation !== this.generation) {
      if (this.imageClient === client) {
        this.terminateClients();
      }
      throw new Error('Headless image client connection was superseded');
    }
    recordHeadlessImageTiming('worker.ready', startedAt, { cold: true });
    return client;
  }

  private scheduleIdleRelease(): void {
    if (!this.imageClient || this.idleTimer) {
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (!this.running && this.queue.length === 0) {
        // The worker already proved it can render, so a later part batch need not defer as cold.
        const { successfulGlbRender } = this;
        this.terminateClients();
        this.successfulGlbRender = successfulGlbRender;
      }
    }, imageWorkerIdleMilliseconds);
  }

  private cancelIdleRelease(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private terminateClients(): void {
    this.generation += 1;
    this.unsubscribeTelemetry?.();
    this.unsubscribeTelemetry = undefined;
    this.imageClient?.terminate();
    this.imageClient = undefined;
    this.successfulGlbRender = false;
  }
}
