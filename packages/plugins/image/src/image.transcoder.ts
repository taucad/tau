/**
 * Image Transcoder
 *
 * Wraps nanoraster's timed `renderImages` plan (Rust/wgpu wasm+napi core) as a
 * transcoder plugin: kernel GLB → PBR PNG/WebP/JPEG thumbnail, including embedded maps and
 * standard physical materials supported by nanoraster, via the
 * runtime route planner. The renderer module is loaded once during capability
 * initialization and retained in context; its free functions serialize onto one
 * lazily created renderer per process, so every render after the first reuses a
 * warm GPU device. Rendering never throws through the façade —
 * a malformed GLB, missing adapter, or lost device is contained by the façade
 * and returned as a structured issue, leaving the caller to keep the last
 * thumbnail.
 *
 * Blueprints:
 * - docs/research/headless-thumbnail-rendering-architecture-v4.md
 * - docs/research/render-capture-overlay-annotations.md
 */

import type * as Nanoraster from 'nanoraster';
import type { z } from 'zod';
import { createCameraView, frameCameraBounds, perspectiveVerticalSpan, resolveCameraState } from '@taucad/camera';
import type { CameraBounds, CameraVector } from '@taucad/camera';
import { defineTranscoder } from '@taucad/runtime/transcoder';
import type { ExportFile } from '@taucad/runtime/types';
import { readGltfSceneBounds } from '#gltf-scene-bounds.js';
import { loadImageBackend } from '#image-backend.js';
import { imageEdgeSchemas } from '#image-export-options.js';
import { toNanorasterCamera } from '#nanoraster-camera.js';

/**
 * Static edges declared as a `readonly` tuple so each element keeps its literal
 * `to` type for {@link TranscodeInput} narrowing. Every edge carries an
 * `optionsSchema` from {@link imageEdgeSchemas}; a drift-guard test asserts the
 * tuple and that map stay in sync.
 */
const edges = [
  {
    from: 'glb',
    to: 'png',
    optionsSchema: imageEdgeSchemas.png,
    content: ['includeEdges'],
  },
  {
    from: 'glb',
    to: 'webp',
    optionsSchema: imageEdgeSchemas.webp,
    content: ['includeEdges'],
  },
  {
    from: 'glb',
    to: 'jpeg',
    optionsSchema: imageEdgeSchemas.jpeg,
    content: ['includeEdges'],
  },
] as const;

type ImageExportOptions = z.output<(typeof imageEdgeSchemas)[keyof typeof imageEdgeSchemas]>;

const toExportFile = ({ name, bytes, mimeType }: Nanoraster.RenderedImageFile, outputName = name): ExportFile => ({
  name: outputName,
  bytes,
  mimeType,
});

const asRenderSections = (
  sections:
    | {
        readonly planes: readonly Nanoraster.RenderSectionPlane[];
        readonly clipSurfaces: boolean;
        readonly clipLines: boolean;
      }
    | undefined,
): Nanoraster.RenderSections | undefined =>
  sections ? { ...sections, planes: sections.planes as Nanoraster.RenderSections['planes'] } : undefined;

type BoundsCamera = Readonly<{
  framing: 'bounds';
  direction: CameraVector;
  up: CameraVector;
  margin: number;
  projection: Readonly<{ kind: 'orthographic' }> | Readonly<{ kind: 'perspective'; verticalFieldOfView: number }>;
}>;
type WorldAxis = `${'+' | '-'}${'x' | 'y' | 'z'}`;

const isBoundsCamera = (camera: { readonly framing: string }): camera is BoundsCamera => camera.framing === 'bounds';

type FixedCamera = Extract<Nanoraster.RenderCamera, { framing: 'fixed' }>;
type UnclippedPerspectiveCamera = FixedCamera & {
  readonly projection: Extract<NonNullable<FixedCamera['projection']>, { kind: 'perspective' }>;
};

/**
 * A fixed perspective camera without clip planes: a saved workbench pose. It takes the viewer's planes, so a pose
 * inside the model keeps the geometry the viewer keeps.
 *
 * @param camera - An image camera.
 * @returns Whether the camera is fixed, perspective and without `clipping`.
 */
const isUnclippedPerspectiveCamera = (camera: { readonly framing: string }): camera is UnclippedPerspectiveCamera => {
  if (camera.framing !== 'fixed') {
    return false;
  }
  const fixed = camera as FixedCamera;
  return fixed.clipping === undefined && fixed.projection?.kind === 'perspective';
};

/**
 * Whether a camera is resolved against the scene bounds: a bounds-framed camera (unless it frames a selection, which
 * nanoraster fits itself) or a fixed perspective camera that takes the viewer's clip planes.
 *
 * @param camera - An image camera.
 * @param selected - Whether the view frames selected primitives.
 * @returns Whether the transcoder must read the scene bounds for it.
 */
const cameraNeedsSceneBounds = (camera: { readonly framing: string }, selected: boolean): boolean =>
  (isBoundsCamera(camera) && !selected) || isUnclippedPerspectiveCamera(camera);

const callerWorldConvention = (world: {
  readonly up: WorldAxis;
  readonly forward: WorldAxis;
  readonly unit: 'meter' | 'millimeter';
}) => ({
  up: world.up,
  forward: world.forward,
  metersPerUnit: world.unit === 'meter' ? 1 : 0.001,
});

const resolveBoundsCamera = ({
  camera,
  bounds,
  width,
  height,
}: {
  camera: BoundsCamera;
  bounds: CameraBounds;
  width: number;
  height: number;
}): Nanoraster.RenderCamera => {
  const diagonal = Math.hypot(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
  );
  const view = frameCameraBounds({
    view: createCameraView({
      frameId: 'tau:root',
      requestedVerticalFieldOfView:
        camera.projection.kind === 'perspective' ? camera.projection.verticalFieldOfView : 0,
      perspectiveZoom: 1,
      target: [
        (bounds.min[0] + bounds.max[0]) / 2,
        (bounds.min[1] + bounds.max[1]) / 2,
        (bounds.min[2] + bounds.max[2]) / 2,
      ],
      direction: camera.direction,
      up: camera.up,
      verticalSpan: diagonal > 0 ? diagonal : 1,
      viewport: { width, height, pixelRatio: 1 },
      bounds,
    }),
    bounds,
    margin: camera.margin,
  });
  return toNanorasterCamera({ cameraState: resolveCameraState({ view }) });
};

/**
 * A fixed perspective pose with the viewer's clip planes for the scene bounds (`clipPlanesForCameraBounds` through
 * `resolveCameraState`): near a margin in front of the nearest bounds corner, never under 1% of the target distance.
 * The pose is kept exactly; only `clipping` is added.
 *
 * @param options - The camera, the scene bounds in its world and the output size.
 * @returns The same camera with the viewer's `clipping`.
 */
const withViewerClipping = ({
  camera,
  bounds,
  width,
  height,
}: {
  camera: UnclippedPerspectiveCamera;
  bounds: CameraBounds;
  width: number;
  height: number;
}): Nanoraster.RenderCamera => {
  const offset: CameraVector = [
    camera.position[0] - camera.target[0],
    camera.position[1] - camera.target[1],
    camera.position[2] - camera.target[2],
  ];
  const verticalFieldOfView = camera.projection.verticalFieldOfView ?? 45;
  const zoom = camera.projection.zoom ?? 1;
  const view = createCameraView({
    frameId: 'tau:root',
    requestedVerticalFieldOfView: verticalFieldOfView,
    perspectiveZoom: zoom,
    target: camera.target,
    direction: offset,
    up: camera.up,
    verticalSpan: perspectiveVerticalSpan({ distance: Math.hypot(...offset), verticalFieldOfView, zoom }),
    viewport: { width, height, pixelRatio: 1 },
    bounds,
  });
  return { ...camera, clipping: { ...resolveCameraState({ view }).clipping } };
};

/** GLB-to-image transcoder with strict single and ordered batch modes. @public */
export const renderTranscoder = defineTranscoder({
  id: 'render',
  name: 'RenderTranscoder',
  // Bump whenever the renderer's output bytes change for identical input, or
  // persisted export caches keep serving images from the previous renderer.
  // 12.0.0 = scale-independent ambient occlusion normals.
  // 13.0.0 = nanoraster 0.7: sections are never refused; open cut outlines are drawn in red.
  // 13.0.1 = nanoraster 0.7.1: hidden edges ending on a face boundary no longer show past it.
  // 14.0.0 = nanoraster 0.8: ambient occlusion is on unless `ao.intensity` is 0.
  // 15.0.0 = viewer render profile: Tau captures pass the viewer's lights, AO and one-CSS-pixel edges; nanoraster 0.8
  //          renders them without the options it predates.
  // 16.0.0 = nanoraster 0.9: `lineColor`, `toneMapping`, the GTAO controls, `lighting.headlamp` and the environment
  //          object reach the backend.
  // 17.0.0 = nanoraster 0.10: AO profile H2, the viewer's smooth GTAO distance falloff and untrimmed denoise.
  // 18.0.0 = nanoraster 0.11: light sources keep their emission under AO; the analytic environment, `emitters`,
  //          `bloom`, `ground` and gradient `background` reach the backend, so Tau captures draw the viewer's scene.
  version: '18.0.0',
  edges,

  async initialize() {
    const renderer = await loadImageBackend();
    return { renderer, adapter: await renderer.describeAdapter() };
  },

  async transcode(
    input,
    services,
    context: { renderer: typeof Nanoraster; adapter: Nanoraster.AdapterInfo | undefined },
  ) {
    if (input.files.length !== 1) {
      return {
        success: false,
        issues: [
          {
            message: `Image transcoding expected exactly one GLB source artifact, received ${input.files.length}`,
            code: 'RUNTIME',
            type: 'runtime',
            severity: 'error',
          },
        ],
      };
    }

    const glb = input.files[0]!.bytes;
    let renderSpan: ReturnType<typeof services.tracer.startSpan> | undefined;
    try {
      // The runtime validates each edge payload before invoking its transcoder.
      const options = input.options as ImageExportOptions;
      const { renderImages } = context.renderer;
      renderSpan = services.tracer.startSpan('image.render', {
        mode: options.mode,
        format: input.to,
        width: options.width,
        height: options.height,
        ...(context.adapter
          ? {
              adapterBackend: context.adapter.backend,
              adapterName: context.adapter.name,
              adapterDeviceType: context.adapter.deviceType,
            }
          : {}),
      });
      services.logger.log(`Rendering GLB → ${input.to}`);
      const needsSceneBounds =
        options.mode === 'batch'
          ? options.views.some((view) => cameraNeedsSceneBounds(view.camera, view.visiblePrimitives !== undefined))
          : cameraNeedsSceneBounds(options.camera, false);
      const boundsFitStartedAt = needsSceneBounds ? performance.now() : undefined;
      const boundsParseStartedAt = boundsFitStartedAt === undefined ? undefined : performance.now();
      const cameraBounds =
        boundsFitStartedAt === undefined
          ? undefined
          : await readGltfSceneBounds({ bytes: glb, targetWorld: callerWorldConvention(options.world) });
      const boundsParseDuration =
        boundsParseStartedAt === undefined ? undefined : performance.now() - boundsParseStartedAt;
      const cameraSolveStartedAt = cameraBounds ? performance.now() : undefined;
      const resolveImageCamera = ({
        camera,
        width,
        height,
        selected = false,
      }: {
        readonly camera: { readonly framing: string };
        readonly width: number;
        readonly height: number;
        readonly selected?: boolean;
      }): Nanoraster.RenderCamera => {
        if (isUnclippedPerspectiveCamera(camera)) {
          if (!cameraBounds) {
            throw new Error('Viewer clip planes require finite scene bounds.');
          }
          return withViewerClipping({ camera, bounds: cameraBounds, width, height });
        }
        if (!isBoundsCamera(camera)) {
          return camera as Nanoraster.RenderCamera;
        }
        if (selected) {
          return { ...camera, framing: 'fit' };
        }
        if (!cameraBounds) {
          throw new Error('Bounds camera resolution requires finite scene bounds.');
        }
        return resolveBoundsCamera({ camera, bounds: cameraBounds, width, height });
      };
      let images: ReadonlyArray<Nanoraster.RenderedImage<string, typeof input.to>> & {
        readonly timings: Nanoraster.RenderTimings;
      };
      let boundsFitDuration: number | undefined;
      let cameraSolveDuration: number | undefined;
      if (options.mode === 'batch') {
        const { mode: _, views, sections, ...renderOptions } = options;
        const resolvedViews = views.map((view) => ({
          ...view,
          camera: resolveImageCamera({
            camera: view.camera,
            width: view.width ?? options.width,
            height: view.height ?? options.height,
            selected: view.visiblePrimitives !== undefined,
          }),
        }));
        cameraSolveDuration = cameraSolveStartedAt === undefined ? undefined : performance.now() - cameraSolveStartedAt;
        boundsFitDuration = boundsFitStartedAt === undefined ? undefined : performance.now() - boundsFitStartedAt;
        images = await renderImages(glb, {
          format: input.to,
          ...renderOptions,
          sections: asRenderSections(sections),
          views: resolvedViews,
          timings: true,
        });
      } else {
        const { mode: _, camera, label, sections, ...renderOptions } = options;
        const resolvedCamera = resolveImageCamera({ camera, width: options.width, height: options.height });
        cameraSolveDuration = cameraSolveStartedAt === undefined ? undefined : performance.now() - cameraSolveStartedAt;
        boundsFitDuration = boundsFitStartedAt === undefined ? undefined : performance.now() - boundsFitStartedAt;
        images = await renderImages(glb, {
          format: input.to,
          ...renderOptions,
          sections: asRenderSections(sections),
          views: [{ id: 'single', camera: resolvedCamera, label }],
          timings: true,
        });
      }
      const { timings } = images;
      const outputBytes = images.reduce((total, { file }) => total + file.bytes.byteLength, 0);
      /* oxlint-disable tau-lint/no-time-unit-suffix -- Public telemetry keys state the nanoraster native duration unit. */
      renderSpan.end({
        success: true,
        outputCount: images.length,
        outputBytes,
        ...(boundsFitDuration === undefined ? {} : { boundsFitMs: boundsFitDuration }),
        ...(boundsParseDuration === undefined ? {} : { boundsParseMs: boundsParseDuration }),
        ...(cameraSolveDuration === undefined ? {} : { cameraSolveMs: cameraSolveDuration }),
        parseMs: timings.parse,
        setupMs: timings.setup,
        capBuildMs: timings.capBuild,
        uploadMs: timings.upload,
        renderMs: timings.views.reduce((total, view) => total + view.render, 0),
        overlayMs: timings.views.reduce((total, view) => total + view.overlay, 0),
        encodeMs: timings.views.reduce((total, view) => total + view.encode, 0),
        peakReadbackBytes: timings.peakReadbackBytes,
        glbParses: timings.glbParses,
        adapterDeviceRequests: timings.adapterDeviceRequests,
        pipelineSets: timings.pipelineSets,
        presentationBuilds: timings.presentationBuilds,
        sceneUploads: timings.sceneUploads,
        targetAllocations: timings.targetAllocations,
        sectionSourceCount: timings.sections.length,
        sectionUncertifiedSourceCount: timings.sections.filter(({ certified }) => !certified).length,
        sectionClosedLoopCount: timings.sections.reduce((total, { closedLoops }) => total + closedLoops, 0),
        sectionOpenChainCount: timings.sections.reduce((total, { openChains }) => total + openChains, 0),
      });
      /* oxlint-enable tau-lint/no-time-unit-suffix */
      const data = images.map(({ file }) => toExportFile(file));
      if (options.mode === 'single') {
        data[0] = toExportFile(images[0]!.file, `render.${input.to}`);
      }
      return { success: true, data, issues: [] };
    } catch (error) {
      const renderError = context.renderer.RenderError.from(error);
      renderSpan?.end({ success: false, errorCode: renderError.code });
      return {
        success: false,
        issues: [
          {
            message: renderError.message,
            code: 'RUNTIME',
            type: 'runtime',
            severity: 'error',
            details: { type: 'render', code: renderError.code },
          },
        ],
      };
    }
  },

  async onDispose() {
    // Nothing to release here. nanoraster's free functions share one lazy
    // renderer per process, so the GPU device stays resident for the worker's
    // lifetime (warm after the first render) and is reclaimed when the worker
    // exits; oversized render targets are evicted by the library itself.
  },
});
