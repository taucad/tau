import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { ThumbnailEvent, ThumbnailInput } from '#machines/thumbnail.machine.js';
import type { HeadlessImageJob } from '#services/headless-image.service.js';
import { buildViewerCaptureImageOptions } from '@taucad/agent-tools/capture';

let thumbnailInput: ThumbnailInput | undefined;
const send = vi.fn<(event: ThumbnailEvent) => void>();

vi.mock('@xstate/react', () => ({
  useActorRef: (_machine: unknown, options: { input: ThumbnailInput }) => {
    thumbnailInput = options.input;
    return { send };
  },
}));

const sourceEntryPath = 'src/main.ts';
const geometryContent = new Uint8Array([0x67, 0x6c, 0x54, 0x46]);
let geometryFormat: 'gltf' | 'svg' | 'field' | 'brep-table' = 'gltf';
/* A version 0 sphere with no slots, with its own content hashes (field-core's parse recomputes them). */
const fieldEnvelope = JSON.stringify({
  version: 0,
  requires: [],
  module: {
    code: 'fn m_field(p: vec3f) -> f32 { return length(p) - 10.0; }',
    entries: { field: 'm_field' },
    hash: 'sha256:23c64f286c83e135ae7b3045d6dbcf7840f9fa5bb0e61030039fb0e7f3b52d51',
  },
  uniforms: {
    members: [],
    byteLength: 0,
    values: {},
    hash: 'sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a',
  },
  frame: { length: 'mm', up: '+z' },
  bounds: { min: [-10, -10, -10], max: [10, 10, 10], quality: 'proven' },
  distance: { quality: 'bound', stepScale: 1 },
  parts: [{ id: 'part', name: 'Part' }],
});
let snapshotEntryPath: string | undefined = sourceEntryPath;
const getSnapshot = vi.fn(() => ({
  context: {
    entryPath: snapshotEntryPath,
    openAttempt: 0,
    rendering: {
      success: true,
      requestId: 'request-1',
      evaluationId: 'evaluation-1',
      transient: false,
      view: 'model',
      artifact:
        geometryFormat === 'gltf'
          ? { mimeType: 'model/gltf-binary', content: geometryContent }
          : geometryFormat === 'field'
            ? { mimeType: 'model/vnd.tau.field+json', content: fieldEnvelope }
            : geometryFormat === 'brep-table'
              ? {
                  mimeType: 'model/vnd.tau.brep-table',
                  content: new Uint8Array([0x54, 0x46, 0x54, 0x31, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
                }
              : { mimeType: 'image/svg+xml', content: '<svg xmlns="http://www.w3.org/2000/svg"/>' },
      hash: 'geometry-hash',
      issues: [],
    },
    evaluation: undefined,
  },
  matches: () => false,
}));
type RenderEvent = {
  rendering: {
    success: true;
    transient: false;
    hash: string;
    evaluationId: string;
    artifact: ReturnType<typeof getSnapshot>['context']['rendering']['artifact'];
  };
};
let renderingListener: ((event: RenderEvent) => void) | undefined;
const unsubscribe = vi.fn();
const unsubscribeSnapshots = vi.fn();
const subscribe = vi.fn(() => ({ unsubscribe: unsubscribeSnapshots }));
const on = vi.fn((_event: string, listener: (event: RenderEvent) => void) => {
  renderingListener = listener;
  return { unsubscribe };
});

vi.mock('#hooks/use-project.js', () => ({
  useMainGraphics: () => undefined,
  useProject: () => ({
    geometryUnits: new Map([['src/main.ts', { getSnapshot, on, subscribe }]]),
    mainEntryPath: 'src/main.ts',
    routeKey: 'proj_aaaaaaaaaaaaaaaaaaaaa',
  }),
}));

const writeFile = vi.fn(async () => undefined);
const deleteFile = vi.fn(async () => undefined);
vi.mock('#hooks/use-file-manager.js', () => ({
  useFileManager: () => ({ writeFile, deleteFile }),
}));

const webpBytes = (marker = 0): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(13);
  bytes.set(new TextEncoder().encode('RIFF'), 0);
  bytes.set(new TextEncoder().encode('WEBP'), 8);
  bytes[12] = marker;
  return bytes;
};
const webpFile = (marker = 0) => [{ name: 'render.webp', mimeType: 'image/webp', bytes: webpBytes(marker) }];
const exportImage = vi.fn(async (_job: HeadlessImageJob) => webpFile(1));
vi.mock('#providers/headless-image-provider.js', () => ({
  useHeadlessImageService: () => ({ export: exportImage }),
}));

const getProjectFileSystemConfig = vi.fn();
vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({
  getProjectFileSystemConfig,
}));

const { useThumbnailGenerator } = await import('#hooks/use-thumbnail-generator.js');

const locator = (providerBasePath: string) =>
  ({
    projectId: 'proj_aaaaaaaaaaaaaaaaaaaaa',
    backend: 'indexeddb',
    providerBasePath,
  }) as const;

const deferred = <T>() => {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
};

const renderArtifact = async () => {
  const result = await thumbnailInput!.render({ kind: 'manual-thumbnail', signal: new AbortController().signal });
  if ('status' in result) {
    throw new Error('Expected a rendered thumbnail artifact');
  }
  return result;
};

/** The light scheme's softbox environment as captures send it. */
const softboxStudio = buildViewerCaptureImageOptions({ width: 768, height: 576, colorScheme: 'light' }).lighting
  .environment;

describe('useThumbnailGenerator', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    thumbnailInput = undefined;
    renderingListener = undefined;
    snapshotEntryPath = sourceEntryPath;
    geometryFormat = 'gltf';
    getProjectFileSystemConfig.mockResolvedValue(locator('/projects/one'));
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 1536, height: 1152, close: vi.fn() }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('should not publish a fresh preview when the source is disposed during the local write', async () => {
    const onStored = vi.fn();
    const written = deferred<undefined>();
    writeFile.mockImplementationOnce(async () => written.promise);
    const { unmount } = renderHook(() => useThumbnailGenerator({ onStored }));
    const artifact = await renderArtifact();
    const storing = thumbnailInput!.store(artifact);
    await vi.waitFor(() => {
      expect(writeFile).toHaveBeenCalled();
    });
    unmount();
    written.resolve(undefined);
    await storing;
    expect(onStored).not.toHaveBeenCalled();
  });

  it('should forward the settled nested entry path unchanged and commit bytes', async () => {
    const onStored = vi.fn();
    renderHook(() => useThumbnailGenerator({ onStored }));
    const artifact = await renderArtifact();

    await expect(thumbnailInput!.store(artifact)).resolves.toEqual({ status: 'stored' });

    expect(writeFile).toHaveBeenCalledWith('thumbnail.webp', webpBytes(1), { source: 'machine' });
    expect(onStored).toHaveBeenCalledExactlyOnceWith(webpBytes(1));
    expect(exportImage).toHaveBeenCalledWith({
      kind: 'manual-thumbnail',
      identity: 'proj_aaaaaaaaaaaaaaaaaaaaa:unsettled',
      projectId: 'proj_aaaaaaaaaaaaaaaaaaaaa',
      signal: exportImage.mock.calls[0]![0].signal,
      sourceFormat: 'glb',
      sourcePath: sourceEntryPath,
      geometryHash: 'geometry-hash',
      content: geometryContent,
      format: 'webp',
      exportOptions: {
        mode: 'single',
        width: 1536,
        height: 1152,
        // The light-scheme viewer at twice the 768×576 reference frame: black edges, no dark ambient boost.
        lineWidth: 2,
        lineColor: '#000000',
        ao: {
          radiusPixels: 960 * 0.01 * 2,
          intensity: 0.75,
          distanceFalloff: 0.5,
          falloffEndRatio: 22,
          falloffRange: 0.8,
          denoiseDepthTolerance: 0.1,
          samples: 16,
          resolutionScale: 0.5,
        },
        toneMapping: 'neutral',
        lighting: {
          headlamp: { intensity: 1.5, rightOffset: 2, upOffset: 2 },
          lights: [],
          ambient: (0.1 * 1 * 1) / Math.PI,
          // The viewer's softbox studio at intensity 1, as `viewer-capture-options.test.ts` pins it card for card.
          environment: softboxStudio,
          space: 'view',
          exposure: 1,
        },
        emitters: { threshold: 0.6, lights: { gain: 30, maxLights: 4, patchDirectionality: 0.35 } },
        bloom: { strength: 0.8, radius: 0.4 },
        // The viewer's Shadows default: the light scheme's ground, on a transparent card.
        ground: {
          color: '#1b2230',
          shadow: { opacity: 0.5, gamma: 1 },
          contact: { opacity: 0.55 },
          light: false,
          occlusion: { strength: 0.3, falloff: 0.05, upward: 0.45 },
          pool: false,
          grounded: 0.002,
          floating: 0.5,
          horizonFade: 4,
        },
        camera: {
          framing: 'bounds',
          direction: [0.6123724357, -0.6123724357, 0.5],
          up: [0, 0, 1],
          margin: 0.1,
          projection: { kind: 'perspective', verticalFieldOfView: 45 },
        },
        quality: 0.95,
      },
    });
    const job = exportImage.mock.calls[0]![0];
    if (job.sourceFormat !== 'glb' || job.kind === 'capture') {
      throw new Error('Expected a GLB thumbnail job');
    }
    expect(job.sourcePath).toBe(sourceEntryPath);
    expect(job.content).toBe(geometryContent);
  });

  it('should reject a missing settled source without enqueueing an image export', async () => {
    snapshotEntryPath = undefined;
    renderHook(() => useThumbnailGenerator());

    try {
      await thumbnailInput!.render({ kind: 'manual-thumbnail', signal: new AbortController().signal });
      expect.fail('render should reject without a settled entry path');
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('source-unavailable: committed rendering not ready');
    }
    expect(exportImage).not.toHaveBeenCalled();
  });

  it('should refuse a BRep table as not ready rather than export its bytes as a GLB', async () => {
    geometryFormat = 'brep-table';
    renderHook(() => useThumbnailGenerator());

    await expect(
      thumbnailInput!.render({ kind: 'manual-thumbnail', signal: new AbortController().signal }),
    ).rejects.toThrow('source-unavailable: committed rendering not ready');
    expect(exportImage).not.toHaveBeenCalled();
  });

  it('should reject a malformed thumbnail result', async () => {
    exportImage.mockResolvedValueOnce([]);
    renderHook(() => useThumbnailGenerator());

    await expect(
      thumbnailInput!.render({ kind: 'manual-thumbnail', signal: new AbortController().signal }),
    ).rejects.toThrow('Thumbnail export expected exactly one non-empty image/webp artifact, received 0:');

    exportImage.mockResolvedValueOnce([
      { name: 'render.webp', mimeType: 'image/webp', bytes: webpBytes(1) },
      { name: 'render.png', mimeType: 'image/png', bytes: new Uint8Array() },
    ]);
    await expect(
      thumbnailInput!.render({ kind: 'manual-thumbnail', signal: new AbortController().signal }),
    ).rejects.toThrow(
      'Thumbnail export expected exactly one non-empty image/webp artifact, received 2: image/webp 13B, image/png 0B',
    );
    exportImage.mockResolvedValueOnce([
      { name: 'render.webp', mimeType: 'image/webp', bytes: new Uint8Array([1, 2, 3]) },
    ]);
    await expect(
      thumbnailInput!.render({ kind: 'manual-thumbnail', signal: new AbortController().signal }),
    ).rejects.toThrow('without a WebP signature');
    vi.mocked(createImageBitmap).mockResolvedValueOnce({
      width: 640,
      height: 480,
      close: vi.fn(),
    } as unknown as ImageBitmap);
    exportImage.mockResolvedValueOnce(webpFile(2));
    await expect(
      thumbnailInput!.render({ kind: 'manual-thumbnail', signal: new AbortController().signal }),
    ).rejects.toThrow('expected 1536×1152 pixels, received 640×480');
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('should render automatic and manual SVG thumbnails as canonical WebP artifacts', async () => {
    geometryFormat = 'svg';
    renderHook(() => useThumbnailGenerator());

    const automatic = await thumbnailInput!.render({
      kind: 'automatic-thumbnail',
      identity: 'svg-identity',
      signal: new AbortController().signal,
    });
    expect(automatic).toMatchObject({ identity: 'svg-identity' });
    await expect(
      thumbnailInput!.render({ kind: 'manual-thumbnail', signal: new AbortController().signal }),
    ).resolves.toMatchObject({
      identity: 'proj_aaaaaaaaaaaaaaaaaaaaa:unsettled',
    });
    expect(exportImage).toHaveBeenCalledTimes(2);
    expect(exportImage).toHaveBeenCalledWith({
      kind: 'automatic-thumbnail',
      identity: 'svg-identity',
      projectId: 'proj_aaaaaaaaaaaaaaaaaaaaa',
      signal: exportImage.mock.calls[0]![0].signal,
      sourceFormat: 'svg',
      sourcePath: sourceEntryPath,
      content: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      format: 'webp',
      exportOptions: { width: 1536, height: 1152, quality: 0.95 },
    });
  });

  it('should draw a field thumbnail through the field edge at its default clock, without edges', async () => {
    geometryFormat = 'field';
    renderHook(() => useThumbnailGenerator());

    await expect(renderArtifact()).resolves.toMatchObject({ identity: 'proj_aaaaaaaaaaaaaaaaaaaaa:unsettled' });

    expect(exportImage).toHaveBeenCalledOnce();
    const job = exportImage.mock.calls[0]![0];
    expect(job).toMatchObject({
      kind: 'manual-thumbnail',
      sourceFormat: 'field',
      sourcePath: sourceEntryPath,
      geometryHash: 'geometry-hash',
      content: fieldEnvelope,
      format: 'webp',
      exportOptions: { mode: 'single', width: 1536, height: 1152, lines: false, route: 'auto' },
    });
    expect(job.exportOptions).not.toHaveProperty('time');
  });

  it('should include the render recipe in the settled thumbnail identity', () => {
    renderHook(() => useThumbnailGenerator());

    renderingListener?.({
      rendering: {
        success: true,
        transient: false,
        hash: 'geometry-hash',
        evaluationId: 'evaluation-1',
        artifact: getSnapshot().context.rendering.artifact,
      },
    });

    const event = send.mock.calls.at(-1)?.[0];
    expect(event?.type).toBe('settled');
    if (event?.type === 'settled') {
      expect(event.hash).toBe(
        'proj_aaaaaaaaaaaaaaaaaaaaa:src/main.ts:geometry-hash:webp:q0.95:1536x1152:m0.1:lw2:camera-bounds-v1:edges:viewer-profile-v3',
      );
    }
  });

  it('should discard bytes when the project locator changes during rendering', async () => {
    getProjectFileSystemConfig
      .mockResolvedValueOnce(locator('/projects/one'))
      .mockResolvedValueOnce(locator('/projects/two'));
    renderHook(() => useThumbnailGenerator());
    const artifact = await renderArtifact();

    await expect(thumbnailInput!.store(artifact)).resolves.toEqual({
      status: 'skipped',
      reason: 'locator-changed',
    });

    expect(writeFile).not.toHaveBeenCalled();
  });

  it('should report a thumbnail write failure once and rethrow it', async () => {
    const failure = new TypeError('project storage is unavailable');
    writeFile.mockRejectedValueOnce(failure);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    renderHook(() => useThumbnailGenerator());
    const artifact = await renderArtifact();

    await expect(thumbnailInput!.store(artifact)).rejects.toBe(failure);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith('Thumbnail write failed', {
      projectId: 'proj_aaaaaaaaaaaaaaaaaaaaa',
      identity: 'proj_aaaaaaaaaaaaaaaaaaaaa:unsettled',
      path: 'thumbnail.webp',
      message: 'project storage is unavailable',
    });
  });

  it('should unsubscribe from geometry events and render requests on unmount', () => {
    const { unmount } = renderHook(() => useThumbnailGenerator());

    unmount();

    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(unsubscribeSnapshots).toHaveBeenCalledOnce();
  });

  it('should resolve regenerate with the machine-reported outcome', async () => {
    const hook = renderHook(() => useThumbnailGenerator());
    const outcome = hook.result.current.regenerate();
    expect(send).toHaveBeenLastCalledWith({ type: 'regenerate' });

    thumbnailInput!.onManualResult?.({
      status: 'stored',
      kind: 'manual-thumbnail',
      identity: 'manual-identity',
    });

    await expect(outcome).resolves.toEqual({
      status: 'stored',
      kind: 'manual-thumbnail',
      identity: 'manual-identity',
    });
  });

  it('should settle pending manual regeneration when the hook unmounts', async () => {
    const hook = renderHook(() => useThumbnailGenerator());
    const outcome = hook.result.current.regenerate();

    hook.unmount();

    await expect(outcome).resolves.toMatchObject({
      status: 'failed',
      kind: 'manual-thumbnail',
      error: { name: 'AbortError' },
    });
  });

  it('should recheck generation after an awaited locator lookup before writing', async () => {
    const lookup = deferred<ReturnType<typeof locator>>();
    getProjectFileSystemConfig
      .mockResolvedValueOnce(locator('/projects/one'))
      .mockImplementationOnce(async () => lookup.promise);
    const hook = renderHook(() => useThumbnailGenerator());
    const artifact = await renderArtifact();
    const storage = thumbnailInput!.store(artifact);

    hook.unmount();
    lookup.resolve(locator('/projects/one'));

    await expect(storage).resolves.toEqual({ status: 'skipped', reason: 'superseded' });
    expect(writeFile).not.toHaveBeenCalled();
  });
});
