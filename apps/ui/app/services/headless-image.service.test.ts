import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockRuntimeClient } from '@taucad/runtime-testing';
import type { ExportFile } from '@taucad/types';
import type { imageRuntime } from '#runtime/image-runtime.definition.js';
import {
  fieldImageDeadlineMilliseconds,
  HeadlessImageError,
  HeadlessImageService,
} from '#services/headless-image.service.js';
import type { HeadlessImageJob, HeadlessImageServiceDependencies } from '#services/headless-image.service.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const project1 = routeKeyFixture('project-1');
const otherProject = routeKeyFixture('other-project');

const activeServices = new Set<HeadlessImageService>();
const glb = new Uint8Array([0x67, 0x6c, 0x54, 0x46]);
const files = (bytes = new Uint8Array([1, 2, 3])): ExportFile[] => [
  { name: 'thumbnail.webp', mimeType: 'image/webp', bytes },
];
const thumbnailJob = (identity: string): WebpGlbJob => ({
  kind: 'automatic-thumbnail',
  identity,
  projectId: project1,
  sourceFormat: 'glb',
  sourcePath: 'main.ts',
  geometryHash: 'geometry-hash',
  content: glb,
  format: 'webp',
  exportOptions: { width: 16, height: 16 },
});
type WebpGlbJob = Extract<HeadlessImageJob, { readonly sourceFormat: 'glb'; readonly format: 'webp' }>;
const captureJob = (identity: string, overrides: Partial<WebpGlbJob> = {}): WebpGlbJob => ({
  kind: 'capture',
  identity,
  sourceFormat: 'glb',
  sourcePath: 'main.ts',
  geometryHash: 'geometry-hash',
  content: glb,
  format: 'webp',
  exportOptions: { width: 16, height: 16 },
  ...overrides,
});

type WebpFieldJob = Extract<HeadlessImageJob, { readonly sourceFormat: 'field'; readonly format: 'webp' }>;
const fieldEnvelope = '{"version":0}';
const fieldJob = (identity: string, geometryHash = 'field-hash'): WebpFieldJob => ({
  kind: 'capture',
  identity,
  sourceFormat: 'field',
  sourcePath: 'main.wgsl',
  geometryHash,
  content: fieldEnvelope,
  format: 'webp',
  exportOptions: { width: 16, height: 16, route: 'auto' },
});

const createFixture = (dependencies: HeadlessImageServiceDependencies = {}) => {
  const imageClient = createMockRuntimeClient<typeof imageRuntime>();
  vi.mocked(imageClient.transcode).mockResolvedValue({ success: true, data: files(), issues: [] });
  const service = new HeadlessImageService({
    createImageClient: vi.fn().mockResolvedValue(imageClient),
    isGpuAvailable: () => true,
    isAutomaticGpuAvailable: () => true,
    ...dependencies,
  });
  activeServices.add(service);
  return { imageClient, service };
};

describe('HeadlessImageService', () => {
  afterEach(() => {
    for (const service of activeServices) {
      service.dispose();
    }
    activeServices.clear();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('transcodes the settled thumbnail GLB without a kernel render or filesystem', async () => {
    const { imageClient, service } = createFixture();
    await expect(service.export(thumbnailJob('thumb'))).resolves.toEqual(files());
    expect(imageClient.transcode).toHaveBeenCalledWith({
      from: 'glb',
      to: 'webp',
      files: [{ name: 'render.glb', bytes: glb, mimeType: 'model/gltf-binary' }],
      options: { width: 16, height: 16 },
    });
  });

  it('defers only cold automatic part batches and lets one explicit retry warm the shared worker', async () => {
    vi.stubEnv('TAU_TARGET', 'web');
    const { imageClient, service } = createFixture();
    vi.mocked(imageClient.transcode).mockRejectedValueOnce(new Error('Invalid GLB'));
    const partBatch: WebpGlbJob = {
      ...thumbnailJob('cold-part'),
      exportOptions: { mode: 'batch', width: 256, height: 256, views: [] },
    };
    await expect(service.export(partBatch)).rejects.toMatchObject({ code: 'cold-start-deferred' });
    expect(imageClient.connect).not.toHaveBeenCalled();
    expect(imageClient.transcode).not.toHaveBeenCalled();

    await expect(service.export({ ...partBatch, kind: 'manual-thumbnail' })).rejects.toThrow('Invalid GLB');
    expect(imageClient.connect).toHaveBeenCalledOnce();
    await expect(service.export(partBatch)).rejects.toMatchObject({ code: 'cold-start-deferred' });
    expect(imageClient.transcode).toHaveBeenCalledOnce();

    await expect(service.export({ ...partBatch, kind: 'manual-thumbnail' })).resolves.toEqual(files());
    await expect(service.export({ ...partBatch, identity: 'warm-part' })).resolves.toEqual(files());
    expect(imageClient.transcode).toHaveBeenCalledTimes(3);
  });

  it('should render cold desktop part previews through the native worker without a prior capture', async () => {
    vi.stubEnv('TAU_TARGET', 'desktop');
    const { imageClient, service } = createFixture();
    const partBatch: WebpGlbJob = {
      ...thumbnailJob('cold-native-part'),
      exportOptions: { mode: 'batch', width: 256, height: 256, views: [] },
    };
    await expect(service.export(partBatch)).resolves.toEqual(files());
    expect(imageClient.connect).toHaveBeenCalledOnce();
    expect(imageClient.transcode).toHaveBeenCalledWith({
      from: 'glb',
      to: 'webp',
      files: [{ name: 'render.glb', bytes: glb, mimeType: 'model/gltf-binary' }],
      options: partBatch.exportOptions,
    });
  });

  it('transcodes settled GLB bytes without a kernel render or filesystem', async () => {
    const { imageClient, service } = createFixture();
    const job = captureJob('capture');
    await expect(service.export(job)).resolves.toEqual(files());
    expect(imageClient.transcode).toHaveBeenCalledWith({
      from: 'glb',
      to: 'webp',
      files: [{ name: 'render.glb', bytes: job.content, mimeType: 'model/gltf-binary' }],
      options: { width: 16, height: 16 },
    });
  });

  it('serializes jobs and runs explicit work before queued automatic work without terminating the client', async () => {
    const { imageClient, service } = createFixture();
    let release: (() => void) | undefined;
    const completionOrder: string[] = [];
    vi.mocked(imageClient.transcode).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { success: true, data: files(), issues: [] };
    });
    const automatic = service.export(thumbnailJob('automatic'));
    await vi.waitFor(() => {
      expect(imageClient.transcode).toHaveBeenCalledOnce();
    });
    const queuedAutomatic = (async () => {
      await service.export(thumbnailJob('automatic-next'));
      completionOrder.push('automatic');
    })();
    const capture = (async () => {
      await service.export(captureJob('capture'));
      completionOrder.push('capture');
    })();
    expect(imageClient.terminate).not.toHaveBeenCalled();
    release?.();
    await expect(Promise.all([automatic, queuedAutomatic, capture])).resolves.toHaveLength(3);
    expect(completionOrder).toEqual(['capture', 'automatic']);
  });

  it('should bound queued capture bytes while counting shared buffers once and releasing aborted work', async () => {
    const { imageClient, service } = createFixture();
    const gate = Promise.withResolvers<void>();
    vi.mocked(imageClient.transcode).mockImplementationOnce(async () => {
      await gate.promise;
      return { success: true, data: files(), issues: [] };
    });
    const active = service.export(captureJob('active'));
    await vi.waitFor(() => {
      expect(imageClient.transcode).toHaveBeenCalledOnce();
    });

    const sharedBytes = new Uint8Array(33 * 1024 * 1024);
    const firstAbort = new AbortController();
    const sharedAbort = new AbortController();
    const first = service.export(captureJob('first', { content: sharedBytes, signal: firstAbort.signal }));
    const shared = service.export(
      captureJob('shared', { content: sharedBytes.subarray(0), signal: sharedAbort.signal }),
    );
    const distinctBytes = new Uint8Array(33 * 1024 * 1024);
    const overflow = service.export(captureJob('overflow', { content: distinctBytes }));
    await expect(overflow).rejects.toBeInstanceOf(RangeError);
    await expect(overflow).rejects.toThrow('Headless image queue is full');
    expect(imageClient.transcode).toHaveBeenCalledOnce();

    firstAbort.abort();
    sharedAbort.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await expect(shared).rejects.toMatchObject({ name: 'AbortError' });
    const admitted = service.export(captureJob('admitted', { content: distinctBytes }));
    gate.resolve();
    await expect(Promise.all([active, admitted])).resolves.toHaveLength(2);
    expect(imageClient.transcode).toHaveBeenCalledTimes(2);
  });

  it('should bound the number of queued explicit exports even when they share one payload', async () => {
    const { imageClient, service } = createFixture();
    const gate = Promise.withResolvers<void>();
    vi.mocked(imageClient.transcode).mockImplementationOnce(async () => {
      await gate.promise;
      return { success: true, data: files(), issues: [] };
    });
    const active = service.export(captureJob('active'));
    await vi.waitFor(() => {
      expect(imageClient.transcode).toHaveBeenCalledOnce();
    });
    const accepted: Array<Promise<ExportFile[] | undefined>> = [];
    for (let index = 0; index < 16; index += 1) {
      accepted.push(service.export(captureJob(`queued-${index}`)));
    }
    const overflow = service.export(captureJob('seventeenth'));
    await expect(overflow).rejects.toBeInstanceOf(RangeError);
    await expect(overflow).rejects.toThrow('Headless image queue is full');
    gate.resolve();
    await expect(Promise.all([active, ...accepted])).resolves.toHaveLength(17);
    expect(imageClient.transcode).toHaveBeenCalledTimes(17);
  });

  it('should bound automatic queued source bytes while allowing same-project replacement', async () => {
    const { imageClient, service } = createFixture();
    const gate = Promise.withResolvers<void>();
    vi.mocked(imageClient.transcode).mockImplementationOnce(async () => {
      await gate.promise;
      return { success: true, data: files(), issues: [] };
    });
    const active = service.export(captureJob('active'));
    await vi.waitFor(() => {
      expect(imageClient.transcode).toHaveBeenCalledOnce();
    });
    const first = service.export({
      ...thumbnailJob('first'),
      content: new Uint8Array(33 * 1024 * 1024),
    });
    const overflow = service.export({
      ...thumbnailJob('overflow'),
      projectId: otherProject,
      content: new Uint8Array(33 * 1024 * 1024),
    });
    await expect(overflow).resolves.toBeUndefined();
    const replacement = service.export({
      ...thumbnailJob('replacement'),
      content: new Uint8Array(32 * 1024 * 1024),
    });
    await expect(first).resolves.toBeUndefined();
    gate.resolve();
    await expect(Promise.all([active, replacement])).resolves.toHaveLength(2);
    expect(imageClient.transcode).toHaveBeenCalledTimes(2);
  });

  it('rejects pre-aborted and queued work without starting or poisoning sibling jobs', async () => {
    const { imageClient, service } = createFixture();
    const preAborted = new AbortController();
    preAborted.abort(new DOMException('pre-aborted', 'AbortError'));
    await expect(service.export(captureJob('pre', { signal: preAborted.signal }))).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(imageClient.transcode).not.toHaveBeenCalled();

    const gate = Promise.withResolvers<void>();
    vi.mocked(imageClient.transcode).mockImplementationOnce(async () => {
      await gate.promise;
      return { success: true, data: files(), issues: [] };
    });
    const active = service.export(captureJob('active'));
    await vi.waitFor(() => {
      expect(imageClient.transcode).toHaveBeenCalledOnce();
    });
    const queuedAbort = new AbortController();
    const cancelled = service.export(captureJob('cancelled', { signal: queuedAbort.signal }));
    const sibling = service.export(captureJob('sibling', { geometryHash: 'sibling' }));
    queuedAbort.abort(new DOMException('queued-abort', 'AbortError'));
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    expect(imageClient.transcode).toHaveBeenCalledOnce();

    gate.resolve();
    await expect(Promise.all([active, sibling])).resolves.toHaveLength(2);
    expect(imageClient.transcode).toHaveBeenCalledTimes(2);
  });

  it('settles active cancellation promptly but joins non-cooperative work before starting its sibling', async () => {
    const { imageClient, service } = createFixture();
    const gate = Promise.withResolvers<void>();
    vi.mocked(imageClient.transcode).mockImplementationOnce(async () => {
      await gate.promise;
      return { success: true, data: files(), issues: [] };
    });
    const controller = new AbortController();
    const cancelled = service.export(captureJob('active-cancel', { signal: controller.signal }));
    await vi.waitFor(() => {
      expect(imageClient.transcode).toHaveBeenCalledOnce();
    });
    expect(vi.mocked(imageClient.transcode).mock.calls[0]?.[0]).toMatchObject({ signal: controller.signal });
    const sibling = service.export(captureJob('after-cancel', { geometryHash: 'after-cancel' }));
    controller.abort(new DOMException('active-abort', 'AbortError'));
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    expect(imageClient.transcode).toHaveBeenCalledOnce();

    gate.resolve();
    await expect(sibling).resolves.toEqual(files());
    expect(imageClient.transcode).toHaveBeenCalledTimes(2);
  });

  it('does not start an aborted operation after shared client initialization and detaches its listener', async () => {
    const imageClient = createMockRuntimeClient<typeof imageRuntime>();
    vi.mocked(imageClient.transcode).mockResolvedValue({ success: true, data: files(), issues: [] });
    const connected = Promise.withResolvers<void>();
    vi.mocked(imageClient.connect).mockImplementation(async () => connected.promise);
    const service = new HeadlessImageService({
      createImageClient: vi.fn().mockResolvedValue(imageClient),
      isGpuAvailable: () => true,
    });
    activeServices.add(service);
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
    const cancelled = service.export(captureJob('during-init', { signal: controller.signal }));
    await vi.waitFor(() => {
      expect(imageClient.connect).toHaveBeenCalledOnce();
    });
    controller.abort(new DOMException('init-abort', 'AbortError'));
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    connected.resolve();

    await expect(service.export(captureJob('init-sibling', { geometryHash: 'init-sibling' }))).resolves.toEqual(
      files(),
    );
    expect(imageClient.transcode).toHaveBeenCalledOnce();
    expect(imageClient.terminate).not.toHaveBeenCalled();
    expect(removeListener).toHaveBeenCalled();
  });

  it('joins an aborted non-cooperative SVG render and ignores its result before continuing', async () => {
    const gate = Promise.withResolvers<void>();
    const renderSvg = vi.fn(async (): Promise<ExportFile> => {
      await gate.promise;
      return { name: 'drawing.png', mimeType: 'image/png', bytes: new Uint8Array([1]) };
    });
    const { imageClient, service } = createFixture({ renderSvg });
    const controller = new AbortController();
    const svgJob = {
      kind: 'capture',
      identity: 'svg',
      sourceFormat: 'svg',
      sourcePath: 'drawing.svg',
      content: '<svg/>',
      format: 'png',
      signal: controller.signal,
    } as const satisfies HeadlessImageJob;
    const cancelled = service.export(svgJob);
    await vi.waitFor(() => {
      expect(renderSvg).toHaveBeenCalledOnce();
    });
    const sibling = service.export(captureJob('after-svg', { geometryHash: 'after-svg' }));
    controller.abort(new DOMException('svg-abort', 'AbortError'));
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    expect(imageClient.transcode).not.toHaveBeenCalled();

    gate.resolve();
    await expect(sibling).resolves.toEqual(files());
    expect(imageClient.transcode).toHaveBeenCalledOnce();
  });

  it('should keep the image worker warm across back-to-back jobs and terminate it on owner disposal', async () => {
    const { imageClient, service } = createFixture();
    await service.export(thumbnailJob('thumb'));
    await service.export(captureJob('capture'));
    expect(imageClient.terminate).not.toHaveBeenCalled();
    service.dispose();
    expect(imageClient.terminate).toHaveBeenCalledOnce();
  });

  it('should terminate the idle image worker after 30 s and start a fresh one for the next job', async () => {
    // The worker holds a WebGPU device, its render targets and a wasm heap that never shrinks.
    vi.useFakeTimers();
    try {
      const clients: Array<ReturnType<typeof createMockRuntimeClient<typeof imageRuntime>>> = [];
      const createImageClient = vi.fn(async () => {
        const client = createMockRuntimeClient<typeof imageRuntime>();
        vi.mocked(client.transcode).mockResolvedValue({
          success: true,
          data: files(),
          issues: [],
        });
        clients.push(client);
        return client;
      });
      const { service } = createFixture({ createImageClient });
      await service.export(thumbnailJob('thumb'));
      const [first] = clients;

      await vi.advanceTimersByTimeAsync(29_000);
      expect(first?.terminate).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(first?.terminate).toHaveBeenCalledOnce();

      await expect(service.export(captureJob('capture'))).resolves.toEqual(files());
      expect(createImageClient).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('should not count idle time while a job is running', async () => {
    vi.useFakeTimers();
    try {
      const { imageClient, service } = createFixture();
      await service.export(thumbnailJob('warm'));
      const gate = Promise.withResolvers<void>();
      vi.mocked(imageClient.transcode).mockImplementationOnce(async () => {
        await gate.promise;
        return { success: true, data: files(), issues: [] };
      });
      const slow = service.export(captureJob('slow'));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(imageClient.terminate).not.toHaveBeenCalled();
      gate.resolve();
      await expect(slow).resolves.toEqual(files());
      expect(imageClient.terminate).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a field envelope through the field edge and reads a cost refusal as the code that asks for the mesh', async () => {
    const { imageClient, service } = createFixture();
    await expect(service.export(fieldJob('field'))).resolves.toEqual(files());
    expect(imageClient.transcode).toHaveBeenCalledWith({
      from: 'field',
      to: 'webp',
      files: [
        { name: 'field.json', bytes: new TextEncoder().encode(fieldEnvelope), mimeType: 'model/vnd.tau.field+json' },
      ],
      options: { width: 16, height: 16, route: 'auto' },
    });

    vi.mocked(imageClient.transcode).mockResolvedValueOnce({
      success: false,
      issues: [
        {
          message: 'This field is estimated to take 45 s to draw as a field',
          code: 'RESOURCE_LIMIT',
          type: 'runtime',
          severity: 'error',
          details: { type: 'render', code: 'cost' },
        },
      ],
    });
    const refusal = service.export(fieldJob('costly', 'costly-hash'));
    await expect(refusal).rejects.toBeInstanceOf(HeadlessImageError);
    await expect(refusal).rejects.toMatchObject({ code: 'cost' });
  });

  it('stops a field picture past its deadline by terminating the image worker, and the next job gets a fresh one', async () => {
    vi.useFakeTimers();
    try {
      const clients: Array<ReturnType<typeof createMockRuntimeClient<typeof imageRuntime>>> = [];
      const createImageClient = vi.fn(async () => {
        const client = createMockRuntimeClient<typeof imageRuntime>();
        /* The first worker's shader never returns. */
        vi.mocked(client.transcode).mockImplementation(
          clients.length === 0
            ? async () => Promise.withResolvers<never>().promise
            : async () => ({ success: true, data: files(), issues: [] }),
        );
        clients.push(client);
        return client;
      });
      const { service } = createFixture({ createImageClient });
      const hung = service.export(fieldJob('hung'));
      const outcome = expect(hung).rejects.toMatchObject({ code: 'timeout' });
      await vi.advanceTimersByTimeAsync(fieldImageDeadlineMilliseconds);
      await outcome;
      expect(clients[0]?.terminate).toHaveBeenCalled();

      await expect(service.export(fieldJob('next', 'next-hash'))).resolves.toEqual(files());
      expect(createImageClient).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('terminates a client whose connection fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { imageClient, service } = createFixture();
    vi.mocked(imageClient.connect).mockRejectedValueOnce(new Error('worker handshake failed'));

    await expect(service.export(captureJob('failed-connect'))).rejects.toThrow('worker handshake failed');

    expect(imageClient.terminate).toHaveBeenCalledOnce();
  });

  it('rejects a queued job when the drain fails before the export runs', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const service = new HeadlessImageService({
      createImageClient: vi.fn(),
      isGpuAvailable: () => true,
      /*
       * The drain reads this between dequeue and execute. Anything raised in
       * that region used to reject `drain()` — whose only caller discards the
       * rejection — leaving `export()` pending forever, which is how a
       * `screenshot` in the agent-host worker stalled for 900 s with no error.
       */
      get debug(): boolean {
        throw new Error('drain failed before execute');
      },
    });
    activeServices.add(service);

    await expect(service.export(captureJob('drain-failure'))).rejects.toThrow('drain failed before execute');
  });

  it('owns and terminates a connection that is still in progress during disposal', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { imageClient, service } = createFixture();
    let finishConnect!: () => void;
    vi.mocked(imageClient.connect).mockImplementationOnce(
      async () =>
        new Promise<void>((resolve) => {
          finishConnect = resolve;
        }),
    );

    const pending = service.export(captureJob('pending-connect'));
    await vi.waitFor(() => {
      expect(imageClient.connect).toHaveBeenCalledOnce();
    });
    service.dispose();

    expect(imageClient.terminate).toHaveBeenCalledOnce();
    finishConnect();
    await expect(pending).rejects.toThrow('HeadlessImageService was disposed');
    expect(imageClient.terminate).toHaveBeenCalledOnce();
  });

  it('settles an active caller when a non-cooperative SVG renderer never returns', async () => {
    const entered = Promise.withResolvers<void>();
    const renderSvg = vi.fn(async (): Promise<ExportFile> => {
      entered.resolve();
      return new Promise<never>(() => {
        // This backend deliberately ignores disposal and never settles.
      });
    });
    const { service } = createFixture({ renderSvg });
    const pending = service.export({
      kind: 'capture',
      identity: 'stalled-svg',
      sourceFormat: 'svg',
      sourcePath: 'drawing.svg',
      content: '<svg/>',
      format: 'png',
    });
    await entered.promise;

    service.dispose();

    await expect(pending).rejects.toThrow('HeadlessImageService was disposed');
    expect(renderSvg).toHaveBeenCalledOnce();
  });

  it('reuses one immutable capture result for the same geometry and normalized options', async () => {
    const { imageClient, service } = createFixture();
    const first = await service.export(captureJob('first'));
    first![0]!.bytes[0] = 255;

    const repeated = await service.export(captureJob('repeat', { exportOptions: { height: 16, width: 16 } }));

    expect(repeated).toEqual(files());
    expect(repeated).not.toBe(first);
    expect(imageClient.transcode).toHaveBeenCalledOnce();
  });

  it('misses the capture cache when geometry or render options change', async () => {
    const { imageClient, service } = createFixture();
    await service.export(captureJob('initial'));
    await service.export(captureJob('geometry', { geometryHash: 'changed-geometry' }));
    await service.export(captureJob('dimensions', { exportOptions: { width: 32, height: 16 } }));
    await service.export(
      captureJob('camera', {
        exportOptions: {
          width: 16,
          height: 16,
          camera: { framing: 'fit', direction: [1, 1, 1], up: [0, 0, 1], margin: 0.05 },
        },
      }),
    );
    await service.export(
      captureJob('visibility', {
        exportOptions: {
          width: 16,
          height: 16,
          visiblePrimitives: [{ nodeIndex: 0, meshIndex: 0, primitiveIndex: 0 }],
        },
      }),
    );

    expect(imageClient.transcode).toHaveBeenCalledTimes(5);
  });

  it('does not cache failed captures', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { imageClient, service } = createFixture();
    vi.mocked(imageClient.transcode)
      .mockResolvedValueOnce({
        success: false,
        issues: [
          {
            message: 'encode failed',
            code: 'RUNTIME',
            type: 'runtime',
            severity: 'error',
            details: { type: 'render', code: 'encode' },
          },
        ],
      })
      .mockResolvedValueOnce({ success: true, data: files(), issues: [] });

    await expect(service.export(captureJob('failed'))).rejects.toMatchObject({ code: 'encode' });
    await expect(service.export(captureJob('retry'))).resolves.toEqual(files());
    expect(imageClient.transcode).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith('Headless image job failed (capture/encode): encode failed');
  });

  it('suppresses repeated automatic failures for one immutable identity', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { imageClient, service } = createFixture();
    vi.mocked(imageClient.transcode).mockResolvedValue({
      success: false,
      issues: [
        {
          message: 'encode failed',
          code: 'RUNTIME',
          type: 'runtime',
          severity: 'error',
          details: { type: 'render', code: 'encode' },
        },
      ],
    });
    await expect(service.export(thumbnailJob('broken'))).rejects.toMatchObject({ code: 'encode' });
    await expect(service.export(thumbnailJob('broken'))).resolves.toBeUndefined();
    expect(imageClient.transcode).toHaveBeenCalledOnce();
  });

  it('lets an automatic thumbnail fall back to the mesh under the identity a cost refusal left', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { imageClient, service } = createFixture();
    vi.mocked(imageClient.transcode).mockResolvedValueOnce({
      success: false,
      issues: [
        {
          message: 'This field is estimated to take 45 s to draw as a field',
          code: 'RESOURCE_LIMIT',
          type: 'runtime',
          severity: 'error',
          details: { type: 'render', code: 'cost' },
        },
      ],
    });
    await expect(
      service.export({ ...fieldJob('costly-thumbnail'), kind: 'automatic-thumbnail', projectId: project1 }),
    ).rejects.toMatchObject({ code: 'cost' });
    await expect(service.export(thumbnailJob('costly-thumbnail'))).resolves.toEqual(files());
    expect(imageClient.transcode).toHaveBeenCalledTimes(2);
  });

  it('evicts the oldest automatic failure identity after the bounded history fills', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { imageClient, service } = createFixture();
    vi.mocked(imageClient.transcode).mockResolvedValue({
      success: false,
      issues: [
        {
          message: 'encode failed',
          code: 'RUNTIME',
          type: 'runtime',
          severity: 'error',
          details: { type: 'render', code: 'encode' },
        },
      ],
    });

    for (let index = 0; index <= 100; index++) {
      // oxlint-disable-next-line no-await-in-loop -- Fill the sequential service history deterministically.
      await expect(service.export(thumbnailJob(`broken-${index}`))).rejects.toMatchObject({ code: 'encode' });
    }

    await expect(service.export(thumbnailJob('broken-100'))).resolves.toBeUndefined();
    await expect(service.export(thumbnailJob('broken-0'))).rejects.toMatchObject({ code: 'encode' });
    expect(imageClient.transcode).toHaveBeenCalledTimes(102);
  });

  it('renders SVG without probing GPU or creating the image runtime client', async () => {
    const createImageClient = vi.fn();
    const service = new HeadlessImageService({
      createImageClient,
      isGpuAvailable: () => false,
    });
    activeServices.add(service);
    const result = await service.export({
      kind: 'capture',
      identity: 'svg',
      sourceFormat: 'svg',
      sourcePath: 'drawing.svg',
      content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0H10V10H0Z"/></svg>',
      format: 'png',
      exportOptions: { width: 32, height: 32 },
    });
    expect(result?.[0]?.mimeType).toBe('image/png');
    expect(createImageClient).not.toHaveBeenCalled();
  });

  it('selects direct SVG WebP rendering with the exact thumbnail options', async () => {
    const webp: ExportFile = { name: 'render.webp', mimeType: 'image/webp', bytes: new Uint8Array([1, 2, 3]) };
    const renderSvg = vi.fn(async () => webp);
    const automaticGpuProbe = vi.fn(() => false);
    const { imageClient, service } = createFixture({ renderSvg, isAutomaticGpuAvailable: automaticGpuProbe });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32"/>';
    const exportOptions = { width: 768, height: 576, quality: 0.9 };

    await expect(
      service.export({
        kind: 'automatic-thumbnail',
        identity: 'svg-webp',
        projectId: project1,
        sourceFormat: 'svg',
        sourcePath: 'drawing.svg',
        content: svg,
        format: 'webp',
        exportOptions,
      }),
    ).resolves.toEqual([webp]);
    expect(renderSvg).toHaveBeenCalledWith(svg, 'webp', exportOptions);
    expect(automaticGpuProbe).not.toHaveBeenCalled();
    expect(imageClient.transcode).not.toHaveBeenCalled();
  });

  it('routes SVG through the host client when the selected backend has no direct SVG renderer', async () => {
    const { imageClient, service } = createFixture({ renderSvg: undefined, isGpuAvailable: undefined });
    const png: ExportFile[] = [{ name: 'render.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }];
    vi.mocked(imageClient.transcode).mockResolvedValueOnce({ success: true, data: png, issues: [] });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32"/>';
    const options = { width: 128, height: 64, background: '#FFFFFF00', label: 'Part', margin: 0.15 };
    await expect(
      service.export({
        kind: 'capture',
        identity: 'desktop-svg',
        sourceFormat: 'svg',
        sourcePath: 'drawing.svg',
        content: svg,
        format: 'png',
        exportOptions: options,
      }),
    ).resolves.toEqual(png);
    expect(imageClient.transcode).toHaveBeenCalledWith({
      from: 'svg',
      to: 'png',
      files: [{ name: 'render.svg', bytes: new TextEncoder().encode(svg), mimeType: 'image/svg+xml' }],
      options,
    });
    expect(imageClient.open).not.toHaveBeenCalled();
  });

  it('does not probe renderer GPU when the selected execution host does not require it', async () => {
    const requestAdapter = vi.fn().mockResolvedValue(null);
    vi.stubGlobal('navigator', { gpu: { requestAdapter } });
    try {
      const { imageClient, service } = createFixture({ isGpuAvailable: undefined });
      await expect(service.export(captureJob('desktop-no-gpu'))).resolves.toEqual(files());
      expect(imageClient.transcode).toHaveBeenCalledOnce();
      expect(requestAdapter).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reports a stable no-GPU failure before creating the image worker', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const service = new HeadlessImageService({
      isGpuAvailable: () => false,
    });
    activeServices.add(service);
    const result = service.export(captureJob('missing-gpu'));
    await expect(result).rejects.toBeInstanceOf(HeadlessImageError);
    await expect(result).rejects.toMatchObject({ code: 'adapter-unavailable' });
  });

  it('defers automatic previews on a software adapter without starting native rendering, while manual retry remains available', async () => {
    const { imageClient, service } = createFixture({ isAutomaticGpuAvailable: () => false });
    await expect(service.export(captureJob('software-preview', { kind: 'automatic-thumbnail' }))).rejects.toMatchObject(
      {
        code: 'driver-unsupported',
      },
    );
    expect(imageClient.transcode).not.toHaveBeenCalled();
    await expect(service.export(captureJob('software-retry', { kind: 'manual-thumbnail' }))).resolves.toEqual(files());
    expect(imageClient.transcode).toHaveBeenCalledOnce();
  });

  it('does not enqueue an automatic preview when disposal wins during adapter admission', async () => {
    const probe = Promise.withResolvers<boolean>();
    const createImageClient = vi.fn();
    const service = new HeadlessImageService({ createImageClient, isAutomaticGpuAvailable: async () => probe.promise });
    const pending = service.export(captureJob('late-adapter', { kind: 'automatic-thumbnail' }));
    service.dispose();
    probe.resolve(true);
    await expect(pending).rejects.toThrow('disposed');
    expect(createImageClient).not.toHaveBeenCalled();
  });

  it.each([
    { adapter: null, label: 'answers null' },
    { adapter: undefined, label: 'rejects', reject: true },
  ])('reports the same failure when navigator.gpu $label to requestAdapter', async ({ adapter, reject }) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    /*
     * Playwright's Firefox and WebKit builds expose `navigator.gpu` and hand
     * back no adapter. Without this probe the image worker spawns, the raster
     * backend dereferences the null, and the `TypeError` escapes as an uncaught
     * worker error instead of a tool result.
     */
    const createImageClient = vi.fn();
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: async () => {
          if (reject) {
            throw new Error('WebGPU is disabled');
          }
          return adapter;
        },
      },
    });
    const service = new HeadlessImageService({ createImageClient });
    activeServices.add(service);

    await expect(service.export(captureJob('null-adapter'))).rejects.toMatchObject({
      code: 'adapter-unavailable',
    });
    expect(createImageClient).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it.each([{ pointer: 'coarse' }, { pointer: 'fine' }])(
    'should admit automatic GPU previews on a $pointer-pointer device',
    async ({ pointer }) => {
      // Phones capture thumbnails too; the idle-terminated image worker bounds what they hold.
      vi.stubGlobal('navigator', {
        gpu: {
          requestAdapter: async () => ({
            isFallbackAdapter: false,
            info: { vendor: 'apple', architecture: 'gpu' },
          }),
        },
      });
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: pointer === 'coarse' && query === '(pointer: coarse)',
      }));
      try {
        const { headlessImageBackend } = await import('#services/headless-image-backend.js');
        await expect(headlessImageBackend.isAutomaticGpuAvailable?.()).resolves.toBe(true);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
});

describe('HeadlessImageService debug telemetry', () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock('#services/headless-image-debug.js');
  });

  it('keeps worker spans flushed after the transcode reply in that transcode record', async () => {
    const records: Array<{ name: string; detail: Readonly<Record<string, unknown>> }> = [];
    vi.resetModules();
    vi.doMock('#services/headless-image-debug.js', () => ({
      recordHeadlessImageTiming: (name: string, _startTime: number, detail: Readonly<Record<string, unknown>> = {}) => {
        records.push({ name, detail });
      },
    }));
    const isolated = await import('#services/headless-image.service.js');
    const imageClient = createMockRuntimeClient<typeof imageRuntime>();
    let emitTelemetry: ((batch: { entries: unknown[] }) => void) | undefined;
    vi.mocked(imageClient.on).mockImplementation(((event: string, handler: (batch: { entries: unknown[] }) => void) => {
      if (event === 'telemetry') {
        emitTelemetry = handler;
      }
      return () => undefined;
    }) as unknown as typeof imageClient.on);
    vi.mocked(imageClient.transcode).mockResolvedValue({ success: true, data: files(), issues: [] });
    const service = new isolated.HeadlessImageService({
      debug: true,
      createImageClient: vi.fn().mockResolvedValue(imageClient),
      isGpuAvailable: () => true,
      isAutomaticGpuAvailable: () => true,
    });
    try {
      await service.export(captureJob('capture'));
      // The worker flushes an operation's spans after its terminal reply.
      emitTelemetry?.({ entries: [{ name: 'kernel.transcode' }] });

      const transcode = records.find(({ name }) => name === 'runtime.transcode');
      expect(transcode?.detail['telemetry']).toEqual([{ name: 'kernel.transcode' }]);
    } finally {
      service.dispose();
    }
  });
});
