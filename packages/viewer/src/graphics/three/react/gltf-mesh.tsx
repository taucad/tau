import { installSectionClip, transferSectionClip } from '#graphics/three/materials/section-clip.js';
import {
  createGltfSurfaceBatches,
  disposeGltfSurfaceBatches,
  qualifyGltfSurfaceMaterial,
  sealGltfSurfaceMaterial,
  gltfSurfacePresentationTag,
} from '#graphics/three/utils/gltf-surface-batches.js';
import type { GltfSurfaceBatches } from '#graphics/three/utils/gltf-surface-batches.js';
import { separateGltfNodeChildren } from '#graphics/three/utils/gltf-node-groups.js';
import { onMatcapLoaded } from '#graphics/three/materials/matcap-material.js';
import { geometryReceiptAt, recordRendererSpan } from '#lib/renderer-telemetry.js';
import { viewerUploadStarted } from '#lib/viewer-events.js';
import { invalidateSceneTransparency } from '#graphics/three/utils/scene-transparency-revision.js';
import { holdGeometryPresentation } from '#graphics/three/utils/geometry-presentation-admission.js';
import { useState, useEffect, useRef, useCallback, useMemo, useLayoutEffect } from 'react';
import { createCallbackLogic } from 'xstate';
import { applyGltfVertexRoughnessMetallic } from '#graphics/three/materials/gltf-vertex-surface.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import type {
  Group,
  Object3D,
  Material,
  Texture,
  Intersection,
  Raycaster,
  BufferGeometry,
  Mesh,
  MeshPhysicalMaterial,
  InstancedMesh,
} from 'three';
import { Vector2, Box3 } from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import type { ThreeEvent } from '@react-three/fiber';
import { applyMatcap } from '#graphics/three/materials/gltf-matcap.js';
import {
  applyModelMaterialAppearance,
  getOrCaptureModelMaterialAppearance,
  updateCapturedModelMaterialBaseColor,
} from '#graphics/three/materials/model-component-appearance.js';
import type { ModelComponentEmphasis } from '#graphics/three/materials/model-component-appearance.js';
import { emptyModelEmphasisSet, setModelEmphasisSet } from '#graphics/three/materials/model-emphasis-registry.js';
import type { ModelEmphasisSet } from '#graphics/three/materials/model-emphasis-registry.js';
import {
  applyFatLineSegments,
  collectGltfFatLineMaterials,
  setGltfFatLineEmphasis,
  updateGltfEdgeColor,
  updateLineMaterialResolution,
} from '#graphics/three/materials/gltf-edges.js';
import { applyGltfSurfaceDepthBiasToScene } from '#graphics/three/materials/gltf-surface-depth-bias.js';
import { useSectionClip } from '#graphics/three/react/section-clipping-group.jsx';
import { installSectionClipUnder } from '#graphics/three/react/section-view.utils.js';
import { gltfEdgeColorDarkMode, gltfEdgeColorLightMode } from '#graphics/three/overlay-colors.constants.js';
import { darkModeIntensityScale } from '#graphics/three/utils/lights.utils.js';
import { useThreeGraphicsBackend } from '#graphics/three/three-graphics-backend-context.jsx';
import { prepareGltfMetadata, gltfPrimitiveOccurrenceKey } from '#graphics/metadata/gltf-component-manifest.js';
import type { GltfMeasurementFeatures } from '#graphics/metadata/gltf-component-manifest.js';
import {
  createGltfComponentOwnership,
  getComponentAncestorIds,
  getGltfPrimitiveComponentId,
  hasComponentOrAncestor,
  hasComponentOrDescendant,
  resolvePickableComponentId,
} from '#graphics/metadata/gltf-component-visibility.js';
import {
  applyInPlaceGeometryUpdate,
  captureInPlaceGeometryTargets,
} from '#graphics/three/utils/in-place-geometry-update.js';
import type { InPlaceGeometryTargets } from '#graphics/three/utils/in-place-geometry-update.js';
import {
  commitGltfGeometryReuse,
  loadGltfWithReuse,
  planGltfGeometryReuse,
} from '#graphics/three/utils/gltf-geometry-reuse.js';
import type { GltfGeometryReuse } from '#graphics/three/utils/gltf-geometry-reuse.js';
import { releaseGeometry } from '#graphics/three/utils/shared-geometry.js';
import { hasSceneTagInHierarchy, sceneTag } from '#graphics/three/utils/scene-tags.js';
import type { SceneTagKey } from '#graphics/three/utils/scene-tags.js';
import {
  getModelComponentId,
  getModelComponentIdInHierarchy,
  setModelComponentOwner,
} from '#graphics/three/utils/model-component-owner.js';
import {
  useGraphics,
  useGraphicsSelector,
  useKinematicsSelector,
  useModelInteractionSelector,
  useRenderFrame,
  useRenderFrameRetarget,
} from '#hooks/use-graphics.jsx';
import type { RenderFrame } from '@taucad/spatial';
import { deriveModelInteractionUnitId, getModelInteractionUnitState } from '#machines/model-interaction.machine.js';
import type {
  PresentationHostCommand,
  PresentationHostLogic,
  PresentationRequest,
} from '#machines/presentation.machine.js';
import { getKinematicsUnitState } from '#machines/kinematics.machine.js';
import type { ModelInteractionUnitState } from '#machines/model-interaction.machine.js';
import { resolveSectionViewRaycastClip } from '#graphics/three/use-section-view.js';
import { raycastFirstVisibleMeshHit } from '#graphics/three/utils/bvh-raycast.js';
import type { RaycastClipState } from '#graphics/three/utils/bvh-raycast.js';
import { useModelGpuPick } from '#graphics/three/react/use-model-gpu-pick.js';
import { useElectricalBoardPick } from '#graphics/three/react/use-electrical-board-pick.js';
import { ElectricalEmphasisOverlay } from '#graphics/three/react/electrical-emphasis-overlay.jsx';
import type { ElectricalPickCandidate } from '#graphics/three/electrical-board-frame.js';
import { electricalDocument as readElectricalDocument } from '#graphics/metadata/electrical-manifest.js';
import type { GeometryComponentManifest, GeometryComponentNode, GeometryComponentPrimitiveRef } from '@taucad/types';
import { createThreeResourceDisposer } from '@taucad/three/resources';
import { createCanonicalGltfToTauMatrix } from '#graphics/three/gltf-world.js';
import {
  registerGltfSectionSurfaceSources,
  setGltfSectionSurfaceRegistrationState,
} from '#graphics/three/utils/section-surface-topology.js';
import type {
  GltfSectionTopologyTiming,
  SectionTopologyGltfParser,
} from '#graphics/three/utils/section-surface-topology.js';
import { releaseGltfBinaryChunk } from '#graphics/three/utils/gltf-binary-chunk.js';
import { createSectionTopologyScheduler } from '#graphics/three/utils/section-topology-scheduler.js';
import { releaseSectionTopologyWorker } from '#graphics/three/utils/section-surface-topology-worker-client.js';
import { useKinematicsViewer } from '#graphics/three/react/kinematics-viewer.js';
import type {
  GltfPresentationBarrier,
  GltfPresentationTelemetry,
  GraphicsCameraRef,
  GraphicsContext,
} from '#machines/graphics.machine.js';
import { useViewerEnvironment } from '#environment/viewer-environment.jsx';
import { attachEmitterLights } from '#graphics/three/emitter-lights.js';
import { hasVisibleEmissiveSource } from '#graphics/three/emissive-sources.js';

// Module-scoped GLTFLoader instance. GLTFLoader is stateless and fully reusable,
// so creating a fresh instance per parse wastes initialization overhead and GC pressure.
const gltfLoader = new GLTFLoader();
const modelHitBlockingSceneTags = new Set<SceneTagKey>([sceneTag.sectionViewHelper, sceneTag.measurementUi]);

function isFatLineSegmentsMesh(child: Object3D): boolean {
  return child.type === 'LineSegments2';
}

function isLineObject(object: Object3D): boolean {
  return object.type === 'LineSegments' || isFatLineSegmentsMesh(object);
}

function isSurfaceObject(object: Object3D): object is Mesh {
  const maybeMesh = object as Object3D & { isMesh?: unknown };
  return maybeMesh.isMesh === true && !isFatLineSegmentsMesh(object) && !object.userData[gltfSurfacePresentationTag];
}

function isModelRenderableObject(object: Object3D): boolean {
  return isSurfaceObject(object) || isLineObject(object);
}

/**
 * Snapshot of the three OCJS rendering smoke-trail probe values:
 *   1. byteLength of the GLB Uint8Array fed to GLTFLoader
 *   2. childrenCount on the parsed `gltf.scene`
 *   3. world-space bbox of `gltf.scene` after parse
 *
 * The flat shape (no nesting beyond `bbox.min`/`bbox.max`) is intentional so
 * that Safari's console payload formatter shows every value without truncation
 * — Safari collapses deeply nested objects in WebInspector by default.
 */
type GltfSceneProbe = {
  readonly byteLength: number;
  readonly childrenCount: number;
  readonly bbox: {
    readonly min: {
      readonly x: number;
      readonly y: number;
      readonly z: number;
    };
    readonly max: {
      readonly x: number;
      readonly y: number;
      readonly z: number;
    };
    readonly finite: boolean;
  };
};

/**
 * Build a flat probe snapshot from a parsed GLTF scene.
 *
 * `bbox.finite` is true iff every component of `min` and `max` is a finite
 * number. `Box3#isEmpty()` (min.x > max.x after `setFromObject` on an empty
 * group) coerces to `±Infinity` for every coordinate, so `finite === false`
 * uniformly catches both the empty-children case AND the coordinate-transform
 * regression case (NaN/Infinity positions on otherwise-populated meshes).
 */
function buildGltfSceneProbe(gltf: GLTF, byteLength: number): GltfSceneProbe {
  const bbox = new Box3().setFromObject(gltf.scene);
  const finite =
    Number.isFinite(bbox.min.x) &&
    Number.isFinite(bbox.min.y) &&
    Number.isFinite(bbox.min.z) &&
    Number.isFinite(bbox.max.x) &&
    Number.isFinite(bbox.max.y) &&
    Number.isFinite(bbox.max.z);

  return {
    byteLength,
    childrenCount: gltf.scene.children.length,
    bbox: {
      min: { x: bbox.min.x, y: bbox.min.y, z: bbox.min.z },
      max: { x: bbox.max.x, y: bbox.max.y, z: bbox.max.z },
      finite,
    },
  };
}

/**
 * Downstream half of the OCJS-rendering smoke trail.
 *
 * Pairs with the kernel-side `convertReplicadGeometriesToGltf` debug log to
 * triangulate "geometry compute completed but nothing rendered" reports from
 * the browser console alone, with no debugger attach required:
 *
 *   1. kernel `byteLength == 0`                                  → upstream produced an empty GLB
 *      (SLProps-normal pipeline regression)
 *   2. kernel `byteLength > 0` + UI `childrenCount == 0`         → GLTFLoader silently dropped nodes
 *      (glTF binary malformed for Safari — accessor / extension Safari rejects)
 *   3. UI `childrenCount > 0` + UI `bbox.finite === false`       → coordinate transform regression
 *      (NaN/Infinity positions reaching the GPU)
 *
 * Silent on the happy path (≥1 child AND finite bbox); never logs anything for
 * a successful render to keep the console quiet across project hot-reloads.
 *
 * Exported only so each gate can be unit-tested without bootstrapping a
 * React-Three-Fiber renderer for the parent component; not part of the public
 * `GltfMesh` API.
 * @public
 */
export function probeGltfScene(gltf: GLTF, byteLength: number): void {
  const probe = buildGltfSceneProbe(gltf, byteLength);

  if (probe.childrenCount === 0) {
    console.warn('GLTFLoader produced a scene with zero children', probe);
    return;
  }

  if (!probe.bbox.finite) {
    console.warn('GLTFLoader produced a scene with a non-finite bounding box', probe);
  }
}

const collectMaterialTextures = (material: Material, resources: Set<{ dispose: () => void }>): void => {
  for (const value of Object.values(material)) {
    if (value && typeof value === 'object' && 'isTexture' in value) {
      resources.add(value as Texture);
    }
  }
};

/** Captures the resources owned by one parsed glTF presentation. */
function createGltfResourceDisposer(
  scene: Group,
  originalMaterials: ReadonlyMap<number, Material | Material[]> = new Map(),
  includeSceneTextures = false,
): () => void {
  let disposed = false;
  return () => {
    if (disposed) {
      return;
    }
    disposed = true;
    const resources = new Set<{ dispose: () => void }>();
    const geometries = new Set<BufferGeometry>();
    const objects: Object3D[] = [];
    scene.traverse((child) => {
      objects.push(child);
      if ('geometry' in child) {
        const { geometry } = child as { geometry?: BufferGeometry };
        if (geometry) {
          geometries.add(geometry);
        }
      }
      for (const material of [...getObjectMaterials(child), ...collectGltfFatLineMaterials(child)]) {
        resources.add(material);
        if (includeSceneTextures) {
          collectMaterialTextures(material, resources);
        }
      }
    });
    for (const saved of originalMaterials.values()) {
      for (const material of Array.isArray(saved) ? saved : [saved]) {
        resources.add(material);
        // Original-material snapshots retain the parsed GLTF textures. Current scene
        // materials may instead reference the shared matcap singleton, which this
        // presentation does not own and therefore must not dispose.
        collectMaterialTextures(material, resources);
      }
    }
    // Another scene may still draw some of these; the last one to let go disposes them.
    const outlived: BufferGeometry[] = [];
    for (const geometry of geometries) {
      resources.add({
        dispose() {
          if (!releaseGeometry(geometry)) {
            outlived.push(geometry);
          }
        },
      });
    }
    createThreeResourceDisposer(resources)();
    // The node renderer keeps the object a geometry was first drawn with for that geometry's life. Taken apart, the
    // object no longer reaches the rest of a scene its geometry outlives.
    if (outlived.length > 0) {
      for (const object of objects) {
        object.clear();
      }
    }
  };
}

/**
 * Retain parsed materials as immutable snapshots and give each surface its own
 * clone, so initial PBR component opacity cannot mutate a sibling's material.
 */
function saveOriginalMaterials(scene: Group): Map<number, Material | Material[]> {
  const saved = new Map<number, Material | Material[]>();
  scene.traverse((child) => {
    if ('isMesh' in child && child.isMesh && !isFatLineSegmentsMesh(child)) {
      const mesh = child as Mesh;
      for (const material of getMaterials(mesh.material)) {
        // A glTF material that neither blends nor masks ignores its alpha, but the loader keeps it as `opacity`, which
        // the matcap would blend and the depth bias would read as see-through.
        if (!material.transparent && material.alphaTest === 0) {
          material.opacity = 1;
        }
      }
      saved.set(mesh.id, mesh.material);
      mesh.material = Array.isArray(mesh.material)
        ? mesh.material.map((material) => material.clone())
        : mesh.material.clone();
      for (const material of getMaterials(mesh.material)) {
        applyGltfVertexRoughnessMetallic(material, mesh.geometry);
        qualifyGltfSurfaceMaterial(material);
      }
    }
  });
  return saved;
}

/**
 * Restore clones of saved original materials onto a scene.
 * The saved map remains an immutable ownership inventory for final disposal.
 * @public
 */
export function restoreOriginalMaterials(scene: Group, saved: Map<number, Material | Material[]>): void {
  scene.traverse((child) => {
    if ('isMesh' in child && child.isMesh && !isFatLineSegmentsMesh(child)) {
      const mesh = child as Mesh;
      const original = saved.get(mesh.id);
      if (!original) {
        return;
      }

      // The section clip carries over to the restored materials.
      const currentMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const replacement = Array.isArray(original) ? original.map((material) => material.clone()) : original.clone();
      const restoredMats = Array.isArray(replacement) ? replacement : [replacement];
      for (const material of restoredMats) {
        applyGltfVertexRoughnessMetallic(material, mesh.geometry);
        qualifyGltfSurfaceMaterial(material);
      }
      for (const [index, restoredMat] of restoredMats.entries()) {
        const currentMat = currentMats[index] ?? currentMats[0];
        if (currentMat) {
          transferSectionClip(currentMat, restoredMat);
        }
      }

      // Dispose current material if it was replaced (e.g. matcap)
      if (mesh.material !== original) {
        for (const mat of currentMats) {
          mat.dispose();
        }
      }

      mesh.material = replacement;
    }
  });
}

type GltfMeshDisplayProperties = {
  /** The source file of the GLB graphics presents, naming its model unit until a presentation commits. */
  readonly sourceFile?: string;
  readonly geometryHash?: string;
  /**
   * Whether to enable matcap material.
   */
  readonly enableMatcap: boolean;
  /**
   * Whether to enable surfaces.
   */
  readonly enableSurfaces?: boolean;
  /**
   * Whether to enable lines.
   */
  readonly enableLines?: boolean;
  readonly onModelComponentSecondaryPointerCandidate?: (
    target: ModelComponentSecondaryPointerTarget | undefined,
  ) => void;
};

type GltfPresentationTimings = Partial<Record<keyof GltfPresentationTelemetry['durations'], number>>;

type PreparedGltfPresentation = {
  readonly revision: number;
  readonly key: string;
  readonly unitId: string;
  readonly scene: Group;
  readonly manifest: GeometryComponentManifest;
  readonly ownershipSignature: string;
  readonly getMeasurementFeatures: ReturnType<typeof prepareGltfMetadata>['getMeasurementFeatures'];
  readonly parser: SectionTopologyGltfParser;
  readonly originalMaterials: Map<number, Material | Material[]>;
  surfaceBatches: GltfSurfaceBatches;
  /** D22: the buffers a same-topology result may be written into, absent when the scene cannot take one. */
  inPlace?: InPlaceGeometryTargets;
  readonly sourceBytes: Uint8Array<ArrayBuffer>;
  /** `sourceBytes` split into its chunks, to compare the next file with. */
  readonly parsed: ReturnType<typeof prepareGltfMetadata>['parsed'];
  /** False once an in-place update has moved the drawn edges on from their loader geometry. */
  readonly linesReusable: boolean;
  readonly presentationAdmission: ReturnType<typeof holdGeometryPresentation>;
  readonly receivedAt: number;
  readonly timings: GltfPresentationTimings;
  barrier: GltfPresentationBarrier;
  sectionStatus: 'pending' | 'ready' | 'unsupported' | 'cancelled';
  analysisPromise?: Promise<'completed' | 'discarded' | 'failed'>;
  committedAt?: number;
  firstFrameAt?: number;
  modelEmptyFrames: number;
  telemetrySent: boolean;
  disposed: boolean;
  dispose: () => void;
  disposeResources: () => void;
};

/*
 * Presentation disposers are built here, at module scope, never inside the component. A closure
 * created inside the component keeps that render's whole scope alive, and that scope holds the
 * presentation then on screen: a live bundle's disposer would retain its predecessor, whose own
 * disposer retained the one before it, so every superseded scene, parser and GLB stayed reachable
 * for as long as the viewer was mounted.
 */
const disposeNothing = (): void => undefined;

/** Surface batches keep this for the presentation's lifetime, so it must not close over a render. */
function createSectionClipInstaller(clip: ReturnType<typeof useSectionClip>): (material: Material) => void {
  return (material) => {
    installSectionClip(material, clip);
  };
}

/**
 * Dispose every bundle the viewer still owns when it unmounts. This lives outside the component so
 * its mount-long cleanup holds only these refs, not the first render's scope and that render's GLB.
 */
function useDisposePresentationsOnUnmount(
  topologyScheduler: ReturnType<typeof createSectionTopologyScheduler>,
  [candidate, committed, retired]: readonly [
    { readonly current: PreparedGltfPresentation | undefined },
    { readonly current: PreparedGltfPresentation | undefined },
    { readonly current: PreparedGltfPresentation[] },
  ],
): void {
  useEffect(
    () => () => {
      topologyScheduler.dispose();
      releaseSectionTopologyWorker();
      candidate.current?.dispose();
      committed.current?.dispose();
      for (const bundle of retired.current.splice(0)) {
        bundle.dispose();
      }
    },
    [candidate, committed, retired, topologyScheduler],
  );
}

/** Disposes a fully prepared bundle once, cancelling its section analysis first. */
function createPresentationDispose(bundle: PreparedGltfPresentation): () => void {
  return () => {
    if (bundle.disposed) {
      return;
    }
    bundle.disposed = true;
    bundle.sectionStatus = 'cancelled';
    setGltfSectionSurfaceRegistrationState(bundle.scene, 'cancelled');
    bundle.disposeResources();
  };
}

/** Releases the surface batches and the loader-owned resources of one presented scene. */
function createPresentationResourceDispose(
  scene: Group,
  originalMaterials: Map<number, Material | Material[]>,
): () => void {
  const disposeCanonicalResources = createGltfResourceDisposer(scene, originalMaterials);
  return () => {
    disposeGltfSurfaceBatches(scene);
    disposeCanonicalResources();
  };
}

/** An in-place bundle takes over the scene, and the duty to free it, from the bundle it replaces. */
function createInPlaceDispose(bundle: PreparedGltfPresentation, disposeResources: () => void): () => void {
  return () => {
    bundle.disposed = true;
    disposeResources();
  };
}

type GltfPreparationStats = {
  activeParses: number;
  activeParseHighWaterMark: number;
  parsesStarted: number;
  parsesDiscarded: number;
  committedBundleHighWaterMark: number;
  candidateBundleHighWaterMark: number;
};

type PresentationTelemetryOptions = Readonly<{
  graphicsActor: ReturnType<typeof useGraphics>;
  backend: ReturnType<typeof useThreeGraphicsBackend>;
  topologyScheduler: ReturnType<typeof createSectionTopologyScheduler>;
  frameProbe: {
    readonly current: { revision: number; modelEmptyFrames: number } | undefined;
  };
  preparationStats: { readonly current: GltfPreparationStats };
}>;

/*
 * The viewer's long-lived callbacks are built at module scope too: a callback memoised on stable
 * inputs would otherwise keep its first render's scope, and with it the first GLB, for the viewer's
 * whole lifetime.
 */
function createPresentationTelemetry({
  graphicsActor,
  backend,
  topologyScheduler,
  frameProbe,
  preparationStats,
}: PresentationTelemetryOptions): (
  bundle: PreparedGltfPresentation,
  outcome: GltfPresentationTelemetry['outcome'],
) => void {
  return (bundle: PreparedGltfPresentation, outcome: GltfPresentationTelemetry['outcome']): void => {
    if (bundle.telemetrySent || (outcome === 'presented' && bundle.firstFrameAt === undefined)) {
      return;
    }
    bundle.telemetrySent = true;
    const schedulerStats = topologyScheduler.stats();
    graphicsActor.send({
      type: 'gltfPresentationMeasured',
      telemetry: {
        revision: bundle.revision,
        key: bundle.key,
        backend,
        barrier: bundle.barrier,
        outcome,
        glbBytes: bundle.sourceBytes.byteLength,
        renderBoundary: 'submitted',
        ...countGltfPresentation(bundle.scene),
        durations: bundle.timings,
        modelEmptyFrames:
          frameProbe.current?.revision === bundle.revision
            ? frameProbe.current.modelEmptyFrames
            : bundle.modelEmptyFrames,
        ...preparationStats.current,
        topologyJobsStarted: schedulerStats.started,
        topologyJobsDiscarded: schedulerStats.discarded,
      },
    });
  };
}

type SectionAnalysisOptions = Readonly<{
  graphicsActor: ReturnType<typeof useGraphics>;
  backend: ReturnType<typeof useThreeGraphicsBackend>;
  topologyScheduler: ReturnType<typeof createSectionTopologyScheduler>;
  committed: { readonly current: PreparedGltfPresentation | undefined };
  invalidate: () => void;
  emitTelemetry: ReturnType<typeof createPresentationTelemetry>;
}>;

function createSectionAnalysis({
  graphicsActor,
  backend,
  topologyScheduler,
  committed,
  invalidate,
  emitTelemetry,
}: SectionAnalysisOptions): (bundle: PreparedGltfPresentation) => Promise<'completed' | 'discarded' | 'failed'> {
  return async (bundle: PreparedGltfPresentation): Promise<'completed' | 'discarded' | 'failed'> => {
    if (bundle.sectionStatus === 'ready') {
      return 'completed';
    }
    if (bundle.sectionStatus === 'cancelled') {
      return 'discarded';
    }
    if (bundle.sectionStatus === 'unsupported') {
      return 'failed';
    }
    if (bundle.analysisPromise) {
      return bundle.analysisPromise;
    }
    const analyze = async (): Promise<'completed' | 'discarded' | 'failed'> => {
      const outcome = await topologyScheduler.submit({
        generation: bundle.revision,
        run: async () => {
          const analysisStartedAt = performance.now();
          await registerGltfSectionSurfaceSources({
            scene: bundle.scene,
            manifest: bundle.manifest,
            unitId: bundle.unitId,
            parser: bundle.parser,
            isCancelled: () => bundle.disposed,
            onTiming: (timing: GltfSectionTopologyTiming) => {
              bundle.timings.topologySubmit = timing.submitMilliseconds;
              bundle.timings.topologyWorker = timing.workerMilliseconds;
              bundle.timings.topologyPack = timing.packMilliseconds;
              bundle.timings.topologyHydrate = timing.hydrateMilliseconds;
              bundle.timings.topologyResolve = timing.resolveMilliseconds;
              recordRendererSpan('renderer.section-topology', {
                startTime: analysisStartedAt,
                duration: performance.now() - analysisStartedAt,
                attributes: {
                  key: bundle.key,
                  revision: bundle.revision,
                  backend,
                  ...timing,
                },
              });
            },
          });
        },
      });
      const completedWhileDisplayed = outcome === 'discarded' && committed.current === bundle;
      if ((outcome === 'completed' || completedWhileDisplayed) && !bundle.disposed) {
        bundle.sectionStatus = 'ready';
        graphicsActor.send({
          type: 'gltfAnalysisReady',
          revision: bundle.revision,
          key: bundle.key,
        });
        invalidate();
      } else {
        bundle.sectionStatus = outcome === 'failed' ? 'unsupported' : 'cancelled';
        setGltfSectionSurfaceRegistrationState(bundle.scene, bundle.sectionStatus);
      }
      if (bundle.firstFrameAt !== undefined) {
        emitTelemetry(bundle, 'presented');
      }
      return outcome;
    };
    bundle.analysisPromise = analyze();
    return bundle.analysisPromise;
  };
}

/**
 * The barrier a request is prepared to, read from graphics as the host prepares it: a section view armed in the same
 * macrostep as the request holds the scene for its section topology, before React has rendered the arm.
 */
const selectSectionBarrier = (graphicsActor: ReturnType<typeof useGraphics>): GltfPresentationBarrier =>
  graphicsActor.getSnapshot().context.isSectionViewActive ? 'analysis-ready' : 'display-ready';

type PresentationHostOptions = Readonly<{
  activePreparationRef: { current: Promise<void> | undefined };
  candidatePresentationRef: { current: PreparedGltfPresentation | undefined };
  colorSchemeRef: { readonly current: ReturnType<typeof useViewerEnvironment>['colorScheme'] };
  committedPresentationRef: { current: PreparedGltfPresentation | undefined };
  emitTelemetry: ReturnType<typeof createPresentationTelemetry>;
  ensureSectionAnalysis: ReturnType<typeof createSectionAnalysis>;
  frameProbeRef: {
    current: { revision: number; modelEmptyFrames: number } | undefined;
  };
  graphicsActor: ReturnType<typeof useGraphics>;
  graphicsBackendThree: ReturnType<typeof useThreeGraphicsBackend>;
  invalidate: () => void;
  materialOptionsRef: {
    readonly current: {
      enableMatcap: boolean;
      matcapTint: number;
      enableLines: boolean | undefined;
    };
  };
  materialSignaturesRef: {
    readonly current: WeakMap<PreparedGltfPresentation, string>;
  };
  measurementDemandRef: { readonly current: boolean };
  preparationStats: { readonly current: GltfPreparationStats };
  resolutionRef: { readonly current: Vector2 };
  retiredPresentationsRef: { readonly current: PreparedGltfPresentation[] };
  sectionClip: ReturnType<typeof useSectionClip>;
  setPresentation: (presentation: PreparedGltfPresentation) => void;
  topologyScheduler: ReturnType<typeof createSectionTopologyScheduler>;
}>;

/**
 * Parse and present one request while the committed scene stays visible. Module scope, so nothing here closes over a
 * render: a callback the component memoises keeps the render that created it, and its GLB with it.
 *
 * @returns The request's cancellation: it releases the request's admission, disposes its unattached candidate and
 *   clears the hover of its unit.
 */
function startPreparation(options: PresentationHostOptions, request: PresentationRequest): () => void {
  const {
    activePreparationRef,
    candidatePresentationRef,
    colorSchemeRef,
    committedPresentationRef,
    emitTelemetry,
    ensureSectionAnalysis,
    frameProbeRef,
    graphicsActor,
    graphicsBackendThree,
    invalidate,
    materialOptionsRef,
    materialSignaturesRef,
    measurementDemandRef,
    preparationStats,
    resolutionRef,
    retiredPresentationsRef,
    sectionClip,
    setPresentation,
    topologyScheduler,
  } = options;
  const { bytes: gltfFile, revision: presentationRevision, key, unitId: requestedUnitId, sourceFile } = request;
  // The cancellation may land across any awaited loader, task yield or analysis.
  const cancellation = { cancelled: false };
  const isCancelled = (): boolean => cancellation.cancelled;

  /* Before any GPU work: a host records the step a phone may not survive (crash capture blueprint). */
  viewerUploadStarted();
  const preparationAt = performance.now();
  const presentationAdmission = holdGeometryPresentation(gltfFile);
  const receivedAt = geometryReceiptAt(gltfFile) ?? preparationAt;
  const timings: GltfPresentationTimings = {
    receiptToPreparation: preparationAt - receivedAt,
  };
  frameProbeRef.current = {
    revision: presentationRevision,
    modelEmptyFrames: 0,
  };
  graphicsActor.send({
    type: 'gltfPreparationStarted',
    revision: presentationRevision,
    key,
  });

  let candidateMetadata: ReturnType<typeof prepareGltfMetadata> | undefined;
  const prepareMetadata = (): ReturnType<typeof prepareGltfMetadata> => {
    if (candidateMetadata) {
      return candidateMetadata;
    }
    const startedAt = performance.now();
    candidateMetadata = prepareGltfMetadata(gltfFile, {
      sourceFile,
      // An empty key is a request without a hash: its manifest carries none, so the model interaction never takes two
      // hashless GLBs of one source for the same geometry.
      geometryHash: key === '' ? undefined : key,
    });
    timings.manifest = performance.now() - startedAt;
    return candidateMetadata;
  };

  /* D22: a result whose topology, accessor layout and materials are unchanged is written straight into
   * the presented buffers — no reparse, no fat-line rebuild, no material recompile, no new scene graph.
   * It is refused while a section view is armed or while the presented scene carries section topology
   * (I11: exact-section semantics on updated buffers are unproven), and whenever any primitive fails to
   * validate, in which case nothing has been mutated and the full path below presents the result. */
  const presentInPlace = (): boolean => {
    const committed = committedPresentationRef.current;
    if (
      !committed ||
      committed.disposed ||
      candidatePresentationRef.current !== undefined ||
      committed.sectionStatus !== 'pending' ||
      selectSectionBarrier(graphicsActor) !== 'display-ready'
    ) {
      return false;
    }

    // Validate component and mechanism metadata before touching any live buffer.
    const { manifest, getMeasurementFeatures, parsed } = prepareMetadata();
    if (ownershipSignature(manifest) !== committed.ownershipSignature) {
      return false;
    }
    const measurementFeatures = measurementDemandRef.current ? getMeasurementFeatures() : undefined;
    const inPlaceStartedAt = performance.now();
    committed.inPlace ??= captureInPlaceGeometryTargets({
      scene: committed.scene,
      associations: committed.parser.associations,
      bytes: committed.sourceBytes,
    });
    if (!committed.inPlace) {
      return false;
    }
    if (!applyInPlaceGeometryUpdate(committed.inPlace, gltfFile, parsed)) {
      return false;
    }
    committed.surfaceBatches.sync();
    // Updated prototype bounds affect every placed instance, even when its matrix is unchanged.
    for (const object of committed.surfaceBatches.group.children) {
      if ('isInstancedMesh' in object && object.isInstancedMesh) {
        const batch = object as InstancedMesh;
        batch.computeBoundingBox();
        batch.computeBoundingSphere();
      }
    }
    timings.inPlace = performance.now() - inPlaceStartedAt;

    const annotationStartedAt = performance.now();
    // Component ids are unchanged with the topology, so this only re-keys them to the new unit.
    annotateSceneComponents(committed.scene, manifest, {
      unitId: requestedUnitId,
      preserveInventory: true,
      measurementFeatures,
    });
    timings.annotation = performance.now() - annotationStartedAt;

    const bundle: PreparedGltfPresentation = {
      ...committed,
      revision: presentationRevision,
      key,
      unitId: requestedUnitId,
      manifest,
      getMeasurementFeatures,
      sourceBytes: gltfFile,
      parsed,
      linesReusable: false,
      presentationAdmission,
      receivedAt,
      timings,
      barrier: 'display-ready',
      sectionStatus: 'pending',
      analysisPromise: undefined,
      committedAt: performance.now(),
      firstFrameAt: undefined,
      modelEmptyFrames: 0,
      telemetrySent: false,
    };
    // Both bundles describe one scene: ownership of its resources moves to the live bundle so the
    // retirement effect cannot dispose the geometry that is still on screen.
    committed.dispose = disposeNothing;
    bundle.dispose = createInPlaceDispose(bundle, committed.disposeResources);
    materialSignaturesRef.current.set(bundle, materialSignaturesRef.current.get(committed) ?? '');
    committedPresentationRef.current = bundle;
    preparationStats.current.committedBundleHighWaterMark = 1;
    graphicsActor.send({
      type: 'gltfDisplayReady',
      revision: bundle.revision,
      key: bundle.key,
      barrier: bundle.barrier,
    });
    setPresentation(bundle);
    invalidate();
    return true;
  };

  /* A result that changes the scene still keeps the geometry of every primitive it leaves alone: the new scene is
   * loaded as any other, around the buffers the presented one already uploaded. Refused under the same section view
   * rule as an in-place update, and whenever a file cannot be compared; the full load then owns the result. */
  const planReuse = (): GltfGeometryReuse | undefined => {
    const committed = committedPresentationRef.current;
    if (
      !committed ||
      committed.disposed ||
      committed.sectionStatus !== 'pending' ||
      selectSectionBarrier(graphicsActor) !== 'display-ready'
    ) {
      return undefined;
    }
    const startedAt = performance.now();
    const reuse = planGltfGeometryReuse(
      {
        scene: committed.scene,
        associations: committed.parser.associations,
        parsed: committed.parsed,
        linesReusable: committed.linesReusable,
      },
      prepareMetadata().parsed,
    );
    if (reuse) {
      timings.reuse = performance.now() - startedAt;
    }
    return reuse;
  };

  const loadGltf = async (): Promise<void> => {
    let unpreparedDispose: (() => void) | undefined;
    try {
      if (presentInPlace()) {
        return;
      }
      const reuse = planReuse();
      const parseStartedAt = performance.now();
      const stats = preparationStats.current;
      stats.parsesStarted += 1;
      stats.activeParses += 1;
      stats.activeParseHighWaterMark = Math.max(stats.activeParseHighWaterMark, stats.activeParses);
      let gltf: GLTF;
      try {
        gltf = reuse
          ? await loadGltfWithReuse(gltfLoader, reuse)
          : await gltfLoader.parseAsync(
              gltfFile.byteOffset === 0 && gltfFile.byteLength === gltfFile.buffer.byteLength
                ? gltfFile.buffer
                : new Uint8Array(gltfFile).buffer,
              '',
            );
      } finally {
        stats.activeParses -= 1;
      }
      timings.parse = performance.now() - parseStartedAt;
      // A primitive's visibility must not decide its node's child nodes (OpenRSCAD module edges above its solids).
      separateGltfNodeChildren(gltf.scene, gltf.parser.associations as Map<Object3D, GltfLoaderAssociation>);
      // The presentation keeps the parser for section topology and keeps `gltfFile`; one copy of the
      // binary data is enough.
      releaseGltfBinaryChunk(gltf.parser, gltfFile);
      unpreparedDispose = createGltfResourceDisposer(gltf.scene, undefined, true);

      if (timings.parse >= 50) {
        // A real task boundary lets input and the prior scene paint after a large loader job.
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
      }
      if (isCancelled()) {
        stats.parsesDiscarded += 1;
        unpreparedDispose();
        return;
      }

      if (gltf.scene.children.length === 0) {
        probeGltfScene(gltf, gltfFile.byteLength);
      }
      // The bounds owner measures/validates the complete committed scene once, after its saved pose.

      const { manifest, getMeasurementFeatures, parsed } = prepareMetadata();
      const annotationStartedAt = performance.now();
      annotateSceneComponents(gltf.scene, manifest, {
        unitId: requestedUnitId,
        associations: gltf.parser.associations as ReadonlyMap<Object3D, GltfLoaderAssociation>,
        measurementFeatures: measurementDemandRef.current ? getMeasurementFeatures() : undefined,
      });
      timings.annotation = performance.now() - annotationStartedAt;
      setGltfSectionSurfaceRegistrationState(gltf.scene, 'pending');

      // Convert LineSegments to LineSegments2 for fat line rendering
      const fatLinesStartedAt = performance.now();
      const edgeColor = colorSchemeRef.current === 'dark' ? gltfEdgeColorDarkMode : gltfEdgeColorLightMode;
      if (materialOptionsRef.current.enableLines) {
        applyFatLineSegments(gltf, {
          resolution: resolutionRef.current,
          backend: graphicsBackendThree,
          edgeColor,
          heldFatLines: reuse?.fatLines,
        });
      }
      if (materialOptionsRef.current.enableLines) {
        expandedEdgeScenes.add(gltf.scene);
      }
      timings.fatLines = performance.now() - fatLinesStartedAt;

      if (performance.now() - annotationStartedAt >= 16) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        if (isCancelled()) {
          unpreparedDispose();
          return;
        }
      }
      const originalMaterials = saveOriginalMaterials(gltf.scene);
      unpreparedDispose = createGltfResourceDisposer(gltf.scene, originalMaterials);
      const materialsStartedAt = performance.now();
      const materialOptions = materialOptionsRef.current;
      if (materialOptions.enableMatcap) {
        await applyMatcap({ scene: gltf.scene }, materialOptions.matcapTint, graphicsBackendThree);
      }
      applyGltfSurfaceDepthBiasToScene(gltf.scene, graphicsBackendThree);
      // Install the committed clip before the first draw.
      installSectionClipUnder(gltf.scene, sectionClip);
      seedSceneMaterialAppearances(gltf.scene);
      timings.materials = performance.now() - materialsStartedAt;
      // Prime the canonical inventory before adding the private presentation subtree.
      const surfaces = getComponentInventory(gltf.scene).filter((object) => isSurfaceObject(object));
      const surfaceBatches = createGltfSurfaceBatches(gltf.scene, surfaces, {
        sources: getComponentInventory(gltf.scene).filter((object): object is Mesh => isFatLineSegmentsMesh(object)),
        backend: graphicsBackendThree,
        resolution: resolutionRef.current,
        prepareMaterial: createSectionClipInstaller(sectionClip),
        held: reuse ? committedPresentationRef.current?.surfaceBatches.edges : undefined,
      });
      const bundle: PreparedGltfPresentation = {
        revision: presentationRevision,
        key,
        unitId: requestedUnitId,
        scene: gltf.scene,
        manifest,
        ownershipSignature: ownershipSignature(manifest),
        getMeasurementFeatures,
        parser: gltf.parser as unknown as SectionTopologyGltfParser,
        originalMaterials,
        surfaceBatches,
        sourceBytes: gltfFile,
        parsed,
        linesReusable: true,
        presentationAdmission,
        receivedAt,
        timings,
        barrier: selectSectionBarrier(graphicsActor),
        sectionStatus: 'pending',
        modelEmptyFrames: 0,
        telemetrySent: false,
        disposed: false,
        dispose: disposeNothing,
        disposeResources: disposeNothing,
      };
      materialSignaturesRef.current.set(
        bundle,
        `${materialOptions.enableMatcap}:${materialOptions.matcapTint}:${graphicsBackendThree}`,
      );
      bundle.disposeResources = createPresentationResourceDispose(bundle.scene, bundle.originalMaterials);
      bundle.dispose = createPresentationDispose(bundle);
      candidatePresentationRef.current = bundle;
      stats.candidateBundleHighWaterMark = Math.max(stats.candidateBundleHighWaterMark, 1);
      unpreparedDispose = undefined;

      graphicsActor.send({
        type: 'gltfDisplayReady',
        revision: bundle.revision,
        key: bundle.key,
        barrier: bundle.barrier,
      });
      if (bundle.barrier === 'analysis-ready') {
        const outcome = await ensureSectionAnalysis(bundle);
        if (outcome !== 'completed' || isCancelled()) {
          bundle.dispose();
          presentationAdmission.release();
          if (candidatePresentationRef.current === bundle) {
            candidatePresentationRef.current = undefined;
          }
          if (!isCancelled()) {
            graphicsActor.send({
              type: 'gltfPresentationFailed',
              revision: bundle.revision,
              key: bundle.key,
            });
            emitTelemetry(bundle, outcome === 'discarded' ? 'stale' : 'failed');
          }
          return;
        }
      }

      // Compile through the actual active render context after layout applies pose, visibility,
      // bounds and camera. Detached compileAsync rebuilt programs for an incomplete context.
      if (isCancelled()) {
        bundle.dispose();
        if (candidatePresentationRef.current === bundle) {
          candidatePresentationRef.current = undefined;
        }
        return;
      }

      const previous = committedPresentationRef.current;
      bundle.modelEmptyFrames =
        frameProbeRef.current?.revision === bundle.revision ? frameProbeRef.current.modelEmptyFrames : 0;
      bundle.committedAt = performance.now();
      if (reuse) {
        commitGltfGeometryReuse(reuse);
      }
      committedPresentationRef.current = bundle;
      stats.committedBundleHighWaterMark = Math.max(stats.committedBundleHighWaterMark, 1);
      if (candidatePresentationRef.current === bundle) {
        candidatePresentationRef.current = undefined;
      }
      if (previous) {
        retiredPresentationsRef.current.push(previous);
      }
      setPresentation(bundle);
      invalidate();
    } catch (error) {
      presentationAdmission.release();
      if (!isCancelled()) {
        console.error('Failed to load GLTF:', error);
        graphicsActor.send({
          type: 'gltfPresentationFailed',
          revision: presentationRevision,
          key,
        });
        graphicsActor.send({
          type: 'gltfPresentationMeasured',
          telemetry: {
            revision: presentationRevision,
            key,
            backend: graphicsBackendThree,
            barrier: selectSectionBarrier(graphicsActor),
            outcome: 'failed',
            glbBytes: gltfFile.byteLength,
            meshCount: 0,
            triangleCount: 0,
            sourceLineCount: 0,
            lineSegmentCount: 0,
            durations: timings,
            modelEmptyFrames:
              frameProbeRef.current?.revision === presentationRevision ? frameProbeRef.current.modelEmptyFrames : 0,
            ...preparationStats.current,
            topologyJobsStarted: topologyScheduler.stats().started,
            topologyJobsDiscarded: topologyScheduler.stats().discarded,
          },
        });
      }
      unpreparedDispose?.();
    }
  };

  const prepareLatest = async (): Promise<void> => {
    // One active preparation; superseded waiters drop their bytes before doing any loader work.
    while (activePreparationRef.current) {
      // oxlint-disable-next-line no-await-in-loop -- A new loader job waits for the sole active preparation and drops stale revisions.
      await activePreparationRef.current;
      if (isCancelled()) {
        return;
      }
    }
    if (isCancelled()) {
      return;
    }
    const preparation = loadGltf();
    activePreparationRef.current = preparation;
    await preparation;
    if (activePreparationRef.current === preparation) {
      activePreparationRef.current = undefined;
    }
  };
  void prepareLatest();

  return () => {
    cancellation.cancelled = true;
    presentationAdmission.release();
    const candidate = candidatePresentationRef.current;
    if (candidate?.revision === presentationRevision) {
      candidate.dispose();
      candidatePresentationRef.current = undefined;
      emitTelemetry(candidate, 'cancelled');
    }
    graphicsActor.send({
      type: 'setHoveredModelComponent',
      unitId: requestedUnitId,
      componentId: undefined,
      source: 'viewer',
    });
  };
}

/**
 * The presentation's host for one renderer: callback logic that prepares each request it is sent, superseding the one
 * in hand, and cancels the request in hand on `cancel` or when it stops. On `analyse` (a section view armed after the
 * scene was presented) it starts the presented scene's section analysis, which reports `gltfAnalysisReady` (D27:
 * section topology is built only for an armed section tool, never after every presentation). While it
 * runs, a matcap texture that finishes loading redraws the view. Built at module scope, around the renderer's refs
 * only.
 *
 * @param options - The renderer's refs and the functions its preparation reports through.
 * @returns Logic the presentation spawns when the mesh hands it over.
 */
function createPresentationHostLogic(options: PresentationHostOptions): PresentationHostLogic {
  return createCallbackLogic<PresentationHostCommand, undefined>(({ receive }) => {
    const active: { cancel: (() => void) | undefined } = { cancel: undefined };
    const cancel = (): void => {
      active.cancel?.();
      active.cancel = undefined;
    };
    const unsubscribeMatcap = onMatcapLoaded(() => {
      if (options.materialOptionsRef.current.enableMatcap && options.committedPresentationRef.current) {
        options.invalidate();
      }
    });
    receive((command) => {
      if (command.type === 'analyse') {
        const committed = options.committedPresentationRef.current;
        if (committed?.sectionStatus === 'pending') {
          void options.ensureSectionAnalysis(committed);
        }
        return;
      }
      cancel();
      if (command.type === 'prepare') {
        active.cancel = startPreparation(options, command.request);
      }
    });
    return () => {
      cancel();
      unsubscribeMatcap();
    };
  });
}

let nextPresentationHostId = 0;

/**
 * The asset group's ref callback, which hands the mesh's host to graphics while the group is mounted and takes it back
 * when the group leaves or the host is replaced. A ref callback that only sends attach and detach with the element,
 * the sanctioned way to hand a host to an actor.
 *
 * @public
 */
export function createPresentationHostAttach(
  graphicsActor: Readonly<{ send: ReturnType<typeof useGraphics>['send'] }>,
  host: Readonly<{ hostId: string; logic: PresentationHostLogic }>,
): (group: unknown) => (() => void) | undefined {
  return (group) => {
    if (!group) {
      return undefined;
    }
    graphicsActor.send({ type: 'presentationHostAttached', hostId: host.hostId, host: host.logic });
    return () => {
      graphicsActor.send({ type: 'presentationHostDetached', hostId: host.hostId });
    };
  };
}

type GltfPresentationCounts = {
  meshCount: number;
  triangleCount: number;
  sourceLineCount: number;
  lineSegmentCount: number;
};
const presentationCounts = new WeakMap<Group, GltfPresentationCounts>();
const countGltfPresentation = (scene: Group): GltfPresentationCounts => {
  getComponentInventory(scene);
  return presentationCounts.get(scene)!;
};

type ComponentVisualStateOptions = {
  readonly componentId: string;
  readonly hiddenComponentIds: ReadonlySet<string>;
  readonly isolatedComponentIds: ReadonlySet<string>;
  readonly focusedComponentId?: string;
  readonly explicitOpacity?: number;
};

// Binary topology can change ownership without changing glTF's JSON node layout.
function ownershipSignature(manifest: GeometryComponentManifest): string {
  return JSON.stringify([
    manifest.rootId,
    manifest.nodeOrder,
    manifest.nodeOrder.map((id) => {
      const node = manifest.nodesById[id];
      return node
        ? {
            ...node,
            bounds: undefined,
            reference: undefined,
            appearance: undefined,
            capabilities: undefined,
          }
        : undefined;
    }),
  ]);
}

type ComponentVisualStateWithManifestOptions = Omit<
  ComponentVisualStateOptions,
  'focusedComponentId' | 'explicitOpacity'
> & {
  readonly manifest: GeometryComponentManifest;
  readonly focusedComponentIds: ReadonlySet<string>;
  readonly opacityByComponentId: Readonly<Record<string, number>> | undefined;
};

/**
 * The result of resolving a viewer hover change: the component ID to cache and whether to send a hover update.
 *
 * @public
 */
export type ViewerHoverUpdate = {
  readonly nextCachedComponentId: string | undefined;
  readonly shouldSend: boolean;
  readonly componentId: string | undefined;
};

/**
 * Decide whether a hover change in the viewer should be sent. Nothing is sent while viewer hover is suppressed or when
 * the hovered component is unchanged.
 *
 * @param options - Whether viewer hover is suppressed, and the previous and next hovered component IDs.
 * @returns The component ID to cache and the update to send, if any.
 * @public
 */
export function resolveViewerHoverUpdate({
  isViewerHoverSuppressed,
  previousComponentId,
  nextComponentId,
}: {
  readonly isViewerHoverSuppressed: boolean;
  readonly previousComponentId: string | undefined;
  readonly nextComponentId: string | undefined;
}): ViewerHoverUpdate {
  if (isViewerHoverSuppressed) {
    return {
      nextCachedComponentId: undefined,
      shouldSend: false,
      componentId: undefined,
    };
  }

  if (nextComponentId === previousComponentId) {
    return {
      nextCachedComponentId: previousComponentId,
      shouldSend: false,
      componentId: undefined,
    };
  }

  return {
    nextCachedComponentId: nextComponentId,
    shouldSend: true,
    componentId: nextComponentId,
  };
}

/**
 * Check whether a model pointer click should be swallowed by the click guard.
 *
 * @param options - Whether the next click is suppressed once and whether clicks are suppressed now.
 * @returns `true` when the click should be consumed.
 * @public
 */
export function shouldConsumeGuardedModelPointerClick({
  suppressNextModelPointerClick,
  isModelPointerClickSuppressed,
}: {
  readonly suppressNextModelPointerClick: boolean;
  readonly isModelPointerClickSuppressed: boolean;
}): boolean {
  return suppressNextModelPointerClick || isModelPointerClickSuppressed;
}

/**
 * What a primary click on the model does.
 *
 * @public
 */
export type ModelPointerClickAction =
  | { readonly type: 'allowSceneUi' }
  | { readonly type: 'consumeModelPointerGuard' }
  | { readonly type: 'toggleComponentSelection'; readonly componentId: string }
  | { readonly type: 'clearFocusAndSelection' };

/**
 * An event the viewer sends in response to a model pointer click.
 *
 * @public
 */
export type ModelPointerClickDispatch =
  | { readonly type: 'clearModelPointerClickGuard' }
  | {
      readonly type: 'toggleModelComponentSelection';
      readonly unitId: string;
      readonly componentId: string;
      readonly source: 'viewer';
    }
  | {
      readonly type: 'clearModelComponentFocus';
      readonly unitId: string;
      readonly source: 'viewer';
    }
  | {
      readonly type: 'clearModelComponentSelection';
      readonly unitId: string;
      readonly source: 'viewer';
    };

/**
 * The unit and component under a secondary pointer press on the model.
 *
 * @public
 */
export type ModelComponentSecondaryPointerTarget = {
  readonly unitId: string;
  readonly componentId: string;
};

/**
 * The unit and component a model context menu opens for.
 *
 * @public
 */
export type ModelComponentContextMenuTarget = ModelComponentSecondaryPointerTarget;

/**
 * What a context-menu press on the model does.
 *
 * @public
 */
export type ModelContextMenuAction =
  | { readonly type: 'allowSceneUi' }
  | { readonly type: 'consumeModelPointerGuard' }
  | { readonly type: 'ignore' }
  | { readonly type: 'openComponentMenu'; readonly componentId: string };

/**
 * Decide what a primary click on the model does. A scene UI hit takes precedence, then the click guard, then toggling
 * the clicked component's selection; a click on empty space clears focus and selection.
 *
 * @param options - The ray intersections, the clicked component ID and the click guard flags.
 * @returns Whether to defer to scene UI, consume the click guard, toggle a selection or clear focus and selection.
 * @public
 */
export function resolveModelPointerClickAction({
  intersections,
  modelComponentId,
  suppressNextModelPointerClick,
  isModelPointerClickSuppressed,
}: {
  readonly intersections: ReadonlyArray<Pick<Intersection, 'distance' | 'object'>>;
  readonly modelComponentId: string | undefined;
  readonly suppressNextModelPointerClick: boolean;
  readonly isModelPointerClickSuppressed: boolean;
}): ModelPointerClickAction {
  if (hasModelHitBlockingSceneUiHit(intersections)) {
    return { type: 'allowSceneUi' };
  }

  if (
    shouldConsumeGuardedModelPointerClick({
      suppressNextModelPointerClick,
      isModelPointerClickSuppressed,
    })
  ) {
    return { type: 'consumeModelPointerGuard' };
  }

  return modelComponentId
    ? { type: 'toggleComponentSelection', componentId: modelComponentId }
    : { type: 'clearFocusAndSelection' };
}

/**
 * Decide what a context-menu press on the model does. A scene UI hit takes precedence, then the one-shot click guard; a
 * component under the pointer opens its menu.
 *
 * @param options - The ray intersections, the component ID under the pointer and the click guard flags.
 * @returns Whether to defer to scene UI, consume the click guard, ignore the press or open a component menu.
 * @public
 */
export function resolveModelContextMenuAction({
  intersections,
  modelComponentId,
  suppressNextModelPointerClick,
  isModelPointerClickSuppressed,
}: {
  readonly intersections: ReadonlyArray<Pick<Intersection, 'distance' | 'object'>>;
  readonly modelComponentId: string | undefined;
  readonly suppressNextModelPointerClick: boolean;
  readonly isModelPointerClickSuppressed: boolean;
}): ModelContextMenuAction {
  if (hasModelHitBlockingSceneUiHit(intersections)) {
    return { type: 'allowSceneUi' };
  }

  if (suppressNextModelPointerClick) {
    return { type: 'consumeModelPointerGuard' };
  }

  if (isModelPointerClickSuppressed) {
    return { type: 'ignore' };
  }

  return modelComponentId ? { type: 'openComponentMenu', componentId: modelComponentId } : { type: 'ignore' };
}

/**
 * Decide what a click that misses the model does: consume the click guard, or clear focus and selection.
 *
 * @param options - The click guard flags.
 * @returns Whether to defer to scene UI, consume the click guard, toggle a selection or clear focus and selection.
 * @public
 */
export function resolveModelPointerMissedAction({
  suppressNextModelPointerClick,
  isModelPointerClickSuppressed,
}: {
  readonly suppressNextModelPointerClick: boolean;
  readonly isModelPointerClickSuppressed: boolean;
}): ModelPointerClickAction {
  return shouldConsumeGuardedModelPointerClick({
    suppressNextModelPointerClick,
    isModelPointerClickSuppressed,
  })
    ? { type: 'consumeModelPointerGuard' }
    : { type: 'clearFocusAndSelection' };
}

/**
 * Translate a model click action into the events the viewer sends.
 *
 * @param options - The click action and the unit it applies to.
 * @returns The events to send, in order.
 * @public
 */
export function resolveModelPointerClickDispatches({
  clickAction,
  unitId,
}: {
  readonly clickAction: Exclude<ModelPointerClickAction, { readonly type: 'allowSceneUi' }>;
  readonly unitId: string;
}): readonly ModelPointerClickDispatch[] {
  if (clickAction.type === 'consumeModelPointerGuard') {
    return [{ type: 'clearModelPointerClickGuard' }];
  }

  if (clickAction.type === 'toggleComponentSelection') {
    return [
      {
        type: 'toggleModelComponentSelection',
        unitId,
        componentId: clickAction.componentId,
        source: 'viewer',
      },
    ];
  }

  return [
    { type: 'clearModelComponentFocus', unitId, source: 'viewer' },
    { type: 'clearModelComponentSelection', unitId, source: 'viewer' },
  ];
}

/**
 * Resolve a component's visibility and opacity from the hidden, isolated and focused components. Components outside an
 * isolation or focus are dimmed to half opacity unless an explicit opacity is given.
 *
 * @param options - The component, the hidden and isolated component IDs, the focused component and any explicit
 *    opacity.
 * @returns Whether the component is visible and its opacity.
 * @public
 */
export function resolveComponentVisualState({
  componentId,
  hiddenComponentIds,
  isolatedComponentIds,
  focusedComponentId,
  explicitOpacity,
}: ComponentVisualStateOptions): {
  readonly visible: boolean;
  readonly opacity: number;
} {
  const isDimmedByIsolation = isolatedComponentIds.size > 0 && !isolatedComponentIds.has(componentId);
  const isDimmedByFocus = focusedComponentId !== undefined && focusedComponentId !== componentId;

  return {
    visible: !hiddenComponentIds.has(componentId),
    opacity: explicitOpacity ?? (isDimmedByIsolation || isDimmedByFocus ? 0.5 : 1),
  };
}

function resolveInheritedOpacity({
  manifest,
  componentId,
  opacityByComponentId,
}: {
  readonly manifest: GeometryComponentManifest;
  readonly componentId: string;
  readonly opacityByComponentId: Readonly<Record<string, number>>;
}): number | undefined {
  if (opacityByComponentId[componentId] !== undefined) {
    return opacityByComponentId[componentId];
  }
  for (const ancestorId of getComponentAncestorIds(manifest, componentId)) {
    if (opacityByComponentId[ancestorId] !== undefined) {
      return opacityByComponentId[ancestorId];
    }
  }
  return undefined;
}

/**
 * Whether a component is shown, and how opaque: its own state or that of a component above it, and half of it outside
 * the focused component, unless the person gave it an opacity.
 *
 * @param options - The component, its manifest and the unit's hidden, isolated and focused components and opacities.
 * @returns Whether the component is visible, and its opacity.
 * @public
 */
export function resolveComponentVisualStateWithManifest({
  componentId,
  manifest,
  hiddenComponentIds,
  isolatedComponentIds,
  focusedComponentIds,
  opacityByComponentId,
}: ComponentVisualStateWithManifestOptions): {
  readonly visible: boolean;
  readonly opacity: number;
} {
  const isIncludedByIsolation =
    isolatedComponentIds.size === 0 ||
    hasComponentOrAncestor(manifest, componentId, isolatedComponentIds) ||
    hasComponentOrDescendant(manifest, componentId, isolatedComponentIds);
  const isDimmedByFocus =
    focusedComponentIds.size > 0 &&
    !hasComponentOrAncestor(manifest, componentId, focusedComponentIds) &&
    !hasComponentOrDescendant(manifest, componentId, focusedComponentIds);
  const explicitOpacity = opacityByComponentId
    ? resolveInheritedOpacity({ manifest, componentId, opacityByComponentId })
    : undefined;

  return {
    visible:
      isIncludedByIsolation &&
      (hiddenComponentIds.size === 0 || !hasComponentOrAncestor(manifest, componentId, hiddenComponentIds)),
    opacity: explicitOpacity ?? (!isIncludedByIsolation || isDimmedByFocus ? 0.5 : 1),
  };
}

/**
 * The emphasis a component shows: its own, or that of a component above or below it. Focus wins over selection, and
 * selection over hover.
 *
 * @param componentSets - The focused, selected and hovered components.
 * @param manifest - The components' manifest.
 * @param componentId - The component.
 * @returns The emphasis.
 * @public
 */
export function resolveModelComponentEmphasisWithManifest(
  componentSets: {
    readonly focused: ReadonlySet<string>;
    readonly selected: ReadonlySet<string>;
    readonly hovered: ReadonlySet<string>;
  },
  manifest: GeometryComponentManifest,
  componentId: string,
): ModelComponentEmphasis {
  if (
    componentSets.focused.size > 0 &&
    (hasComponentOrAncestor(manifest, componentId, componentSets.focused) ||
      hasComponentOrDescendant(manifest, componentId, componentSets.focused))
  ) {
    return 'focused';
  }

  if (
    componentSets.selected.size > 0 &&
    (hasComponentOrAncestor(manifest, componentId, componentSets.selected) ||
      hasComponentOrDescendant(manifest, componentId, componentSets.selected))
  ) {
    return 'selected';
  }

  if (
    componentSets.hovered.size > 0 &&
    (hasComponentOrAncestor(manifest, componentId, componentSets.hovered) ||
      hasComponentOrDescendant(manifest, componentId, componentSets.hovered))
  ) {
    return 'hover';
  }

  return 'none';
}

function getObjectComponentId(object: Object3D | undefined): string | undefined {
  return getModelComponentIdInHierarchy(object);
}

function getPickedComponentId(
  object: Object3D | undefined,
  manifest: GeometryComponentManifest | undefined,
): string | undefined {
  const componentId = getObjectComponentId(object);
  return componentId && manifest ? resolvePickableComponentId(manifest, componentId) : componentId;
}

/**
 * Collect the surface meshes under a root that belong to a model component and are not tagged as scene UI.
 *
 * @param root - The scene subtree to search.
 * @returns The surface meshes a pointer ray may pick.
 * @public
 */
export function collectModelPickableSurfaceMeshes(root: Object3D): Mesh[] {
  const meshes: Mesh[] = [];

  root.traverse((object) => {
    if (!isSurfaceObject(object)) {
      return;
    }

    if (!getObjectComponentId(object)) {
      return;
    }

    if (hasSceneTagInHierarchy(object, modelHitBlockingSceneTags)) {
      return;
    }

    meshes.push(object);
  });

  return meshes;
}

function getPrimitiveReferences(node: GeometryComponentNode): readonly GeometryComponentPrimitiveRef[] {
  return Array.isArray(node.primitiveRefs) ? (node.primitiveRefs as readonly GeometryComponentPrimitiveRef[]) : [];
}

type GltfLoaderAssociation = {
  readonly nodes?: number;
  readonly meshes?: number;
  readonly primitives?: number;
};

function isWorldVisible(object: Object3D): boolean {
  let current: Object3D | undefined = object;
  while (current !== undefined) {
    if (!current.visible) {
      return false;
    }
    current = current.parent ?? undefined;
  }
  return true;
}

/**
 * Check whether a ray hit a visible scene UI object that takes clicks ahead of the model.
 *
 * @param intersections - The ray intersections to check.
 * @returns `true` when a visible hit is tagged as model-hit-blocking scene UI.
 * @public
 */
export function hasModelHitBlockingSceneUiHit(
  intersections: ReadonlyArray<Pick<Intersection, 'distance' | 'object'>>,
): boolean {
  for (const intersection of intersections) {
    if (!Number.isFinite(intersection.distance) || !isWorldVisible(intersection.object)) {
      continue;
    }

    if (hasSceneTagInHierarchy(intersection.object, modelHitBlockingSceneTags)) {
      return true;
    }
  }

  return false;
}

/** A model intersection that stands for a pick not answered yet: neither a hit to act on nor a miss. */
type PendingModelPick = Intersection & { readonly tauPickPending: true };

/**
 * The intersection the model reports while its pick is pending. It names the object the pointer was last over, so R3F
 * keeps that hover, and lies past everything else, so scene UI in front still takes the event; a click on it is not a
 * miss, so `onPointerMissed` cannot clear the selection.
 *
 * @param object - The object the pointer was last over.
 * @param raycaster - The pending ray.
 * @returns The pending intersection.
 * @public
 */
export const createPendingModelPick = (object: Object3D, raycaster: Raycaster): Intersection => {
  const pending: PendingModelPick = {
    distance: Number.POSITIVE_INFINITY,
    point: raycaster.ray.origin.clone(),
    object,
    tauPickPending: true,
  };
  return pending;
};

/**
 * Whether an R3F event came from a pending model pick, which handlers leave alone.
 *
 * @param event - The R3F event or intersection.
 * @returns `true` while the model's pick is not answered yet.
 * @public
 */
export function isPendingModelPick(event: Intersection): boolean {
  return 'tauPickPending' in event && event.tauPickPending === true;
}

/**
 * Find the model component under a ray, taking the first visible mesh hit that clipping does not remove.
 *
 * @param options - The raycaster, the meshes to test and the optional clipping state.
 * @returns The hit component ID, or `undefined` when nothing is hit.
 * @public
 */
export function resolveModelComponentHitFromRay({
  raycaster,
  meshes,
  clipping,
}: {
  readonly raycaster: Raycaster;
  readonly meshes: readonly Mesh[];
  readonly clipping?: RaycastClipState;
}): string | undefined {
  const { hit } = raycastFirstVisibleMeshHit({ raycaster, meshes, clipping });
  return getObjectComponentId(hit?.object);
}

/**
 * Tag each object in a loaded glTF scene with the unit and component that owns it, and attach its measurement features.
 * Objects without explicit ownership inherit it from their parents or fall back to manifest order.
 *
 * @param scene - The loaded glTF scene.
 * @param manifest - The component manifest for the scene.
 * @param options - The unit ID, loader associations, measurement features and whether to keep the cached inventory.
 * @public
 */
export function annotateSceneComponents(
  scene: Group,
  manifest: GeometryComponentManifest,
  options: {
    readonly unitId: string;
    readonly associations?: ReadonlyMap<Object3D, GltfLoaderAssociation>;
    readonly measurementFeatures?: ReadonlyMap<string, GltfMeasurementFeatures>;
    readonly preserveInventory?: boolean;
  },
): void {
  if (!options.preserveInventory) {
    componentInventories.delete(scene);
  }
  appliedAppearance.delete(scene);
  const childComponentIds = manifest.nodesById[manifest.rootId]?.childIds ?? [];
  const primitiveComponentNodes: GeometryComponentNode[] = [];
  const ownership = createGltfComponentOwnership(manifest);
  for (const componentId of manifest.nodeOrder) {
    const node = manifest.nodesById[componentId];
    if (!node) {
      continue;
    }

    const primitiveReferences = getPrimitiveReferences(node);
    if (primitiveReferences.length > 0 && node.childIds.length === 0) {
      primitiveComponentNodes.push(node);
    }
  }

  const primitiveComponentIds = primitiveComponentNodes
    .sort((a, b) => {
      const aRef = getPrimitiveReferences(a)[0];
      const bRef = getPrimitiveReferences(b)[0];
      if (!aRef || !bRef) {
        return 0;
      }
      return (
        aRef.nodeIndex - bRef.nodeIndex || aRef.meshIndex - bRef.meshIndex || aRef.primitiveIndex - bRef.primitiveIndex
      );
    })
    .map((node) => node.id);
  let fallbackIndex = 0;
  let primitiveFallbackIndex = 0;

  const setMeasurementFeatures = (
    object: Object3D,
    componentId: string,
    reference: GeometryComponentPrimitiveRef | undefined,
  ): void => {
    const key = reference
      ? gltfPrimitiveOccurrenceKey(reference)
      : (object.userData['measurementPrimitiveKey'] as string | undefined);
    if (key) {
      object.userData['measurementPrimitiveKey'] = key;
    }
    const features = key ? options.measurementFeatures?.get(key) : undefined;
    if (features?.componentId === componentId) {
      object.userData['measurementFeatures'] = features;
    } else {
      delete object.userData['measurementFeatures'];
    }
  };

  const annotateObject = ({
    object,
    inheritedComponentId,
    previousSiblingRenderableComponentId,
    inheritedNodeIndex,
  }: {
    object: Object3D;
    inheritedComponentId: string | undefined;
    previousSiblingRenderableComponentId: string | undefined;
    inheritedNodeIndex: number | undefined;
  }): string | undefined => {
    const association = options.associations?.get(object);
    const nodeIndex = association?.nodes ?? inheritedNodeIndex;
    const primitiveReference =
      nodeIndex !== undefined && association?.meshes !== undefined && association.primitives !== undefined
        ? {
            nodeIndex,
            meshIndex: association.meshes,
            primitiveIndex: association.primitives,
          }
        : undefined;
    const existingComponentId = getModelComponentId(object);
    if (typeof existingComponentId === 'string') {
      setModelComponentOwner(object, {
        unitId: options.unitId,
        componentId: existingComponentId,
      });
      const previousFeatures = object.userData['measurementFeatures'] as GltfMeasurementFeatures | undefined;
      setMeasurementFeatures(object, existingComponentId, primitiveReference ?? previousFeatures?.primitive);
      for (const child of object.children) {
        annotateObject({
          object: child,
          inheritedComponentId: existingComponentId,
          previousSiblingRenderableComponentId: undefined,
          inheritedNodeIndex: nodeIndex,
        });
      }
      return existingComponentId;
    }

    const primitiveComponentId = primitiveReference
      ? getGltfPrimitiveComponentId(ownership, primitiveReference)
      : undefined;
    const associatedComponentId = primitiveComponentId ?? ownership.componentIdByNodeIndex.get(nodeIndex ?? -1);
    let componentId = associatedComponentId ?? inheritedComponentId;

    if (isModelRenderableObject(object)) {
      const fallbackPrimitiveComponentId =
        !associatedComponentId && !isLineObject(object) && primitiveComponentIds.length > 0
          ? primitiveComponentIds[primitiveFallbackIndex]
          : undefined;
      if (fallbackPrimitiveComponentId) {
        primitiveFallbackIndex += 1;
        componentId = fallbackPrimitiveComponentId;
      }

      if (!componentId) {
        componentId = isLineObject(object) ? previousSiblingRenderableComponentId : undefined;
        if (!componentId) {
          componentId = childComponentIds[fallbackIndex];
          fallbackIndex += componentId ? 1 : 0;
        }
      }

      if (componentId) {
        setModelComponentOwner(object, { unitId: options.unitId, componentId });
        setMeasurementFeatures(object, componentId, primitiveReference);
      }
    }

    let previousChildRenderableComponentId: string | undefined;
    for (const child of object.children) {
      if (child.userData[gltfSurfacePresentationTag]) {
        continue;
      }
      const childComponentId = annotateObject({
        object: child,
        inheritedComponentId: componentId,
        previousSiblingRenderableComponentId: previousChildRenderableComponentId,
        inheritedNodeIndex: nodeIndex,
      });
      if (childComponentId && isModelRenderableObject(child)) {
        previousChildRenderableComponentId = childComponentId;
      }
    }

    return componentId;
  };

  for (const child of scene.children) {
    if (child.userData[gltfSurfacePresentationTag]) {
      continue;
    }
    annotateObject({
      object: child,
      inheritedComponentId: undefined,
      previousSiblingRenderableComponentId: undefined,
      inheritedNodeIndex: undefined,
    });
  }
}

function getMaterials(material: Material | Material[]): Material[] {
  return Array.isArray(material) ? material : [material];
}

function getObjectMaterials(object: Object3D): Material[] {
  if (!('material' in object)) {
    return [];
  }

  const { material } = object as Object3D & {
    material?: Material | Material[];
  };
  return material ? getMaterials(material) : [];
}

function seedSceneMaterialAppearances(scene: Group): void {
  scene.traverse((object) => {
    for (const material of getObjectMaterials(object)) {
      getOrCaptureModelMaterialAppearance(material);
      sealGltfSurfaceMaterial(material);
    }
  });
}

/**
 * Options for `applyModelComponentVisualStateToScene`: the scene, its component manifest, the model visual state and
 * which object types are shown.
 *
 * @public
 */
export type ApplyModelComponentVisualStateToSceneOptions = Readonly<{
  scene: Group;
  /** Stable inventory supplied only by the presentation owner. Other callers collect current membership. */
  inventory?: readonly Object3D[];
  componentManifest: GeometryComponentManifest;
  modelVisualState: Pick<
    ModelInteractionUnitState,
    | 'hiddenComponentIds'
    | 'isolatedComponentIds'
    | 'focusedComponentId'
    | 'opacityByComponentId'
    | 'hoveredComponentId'
    | 'selectedComponentIds'
  > & {
    /** Parts the Motion pane points at; they light as a hovered part does. */
    readonly kinematicsHoveredComponentIds?: readonly string[];
  };
  enableSurfaces: boolean;
  enableLines: boolean;
}>;

const componentInventories = new WeakMap<Group, readonly Object3D[]>();
const expandedEdgeScenes = new WeakSet<Group>();
const appliedAppearance = new WeakMap<Group, ApplyModelComponentVisualStateToSceneOptions>();

const getComponentInventory = (scene: Group): readonly Object3D[] => {
  let objects = componentInventories.get(scene);
  if (!objects) {
    const collected: Object3D[] = [];
    const counts: GltfPresentationCounts = {
      meshCount: 0,
      triangleCount: 0,
      sourceLineCount: 0,
      lineSegmentCount: 0,
    };
    scene.traverse((object) => {
      if (object.userData[gltfSurfacePresentationTag]) {
        return;
      }
      if (Boolean(getObjectComponentId(object)) || isSurfaceObject(object) || isLineObject(object)) {
        collected.push(object);
      }
      if (isSurfaceObject(object)) {
        counts.meshCount += 1;
        counts.triangleCount += Math.floor(
          (object.geometry.getIndex()?.count ?? object.geometry.getAttribute('position').count) / 3,
        );
      } else if (isLineObject(object) && !object.userData['fatLineSource']) {
        counts.sourceLineCount += 1;
        const { geometry } = object as Object3D & { geometry: BufferGeometry };
        counts.lineSegmentCount +=
          geometry.attributes['instanceStart']?.count ?? Math.floor(geometry.getAttribute('position').count / 2);
      }
    });
    presentationCounts.set(scene, counts);
    objects = collected;
    componentInventories.set(scene, objects);
  }
  return objects;
};

/**
 * Apply visibility, dimming and emphasis to every component object. Returns the emphasised
 * surface meshes so the owner can publish them to the silhouette/wash overlay; edges receive
 * their emphasis material here because they are the only per-component objects the overlay
 * does not proxy.
 * @public
 */
export function applyModelComponentVisualStateToScene({
  scene,
  componentManifest,
  modelVisualState,
  enableSurfaces,
  enableLines,
  inventory,
}: ApplyModelComponentVisualStateToSceneOptions): ModelEmphasisSet {
  const previous = appliedAppearance.get(scene);
  const applyAppearance =
    !inventory ||
    !previous ||
    previous.componentManifest !== componentManifest ||
    previous.enableSurfaces !== enableSurfaces ||
    previous.enableLines !== enableLines ||
    previous.modelVisualState.hiddenComponentIds !== modelVisualState.hiddenComponentIds ||
    previous.modelVisualState.isolatedComponentIds !== modelVisualState.isolatedComponentIds ||
    previous.modelVisualState.focusedComponentId !== modelVisualState.focusedComponentId ||
    previous.modelVisualState.opacityByComponentId !== modelVisualState.opacityByComponentId;
  appliedAppearance.set(scene, {
    scene,
    componentManifest,
    modelVisualState,
    enableSurfaces,
    enableLines,
  });
  const hidden = new Set(modelVisualState.hiddenComponentIds);
  const isolated = new Set(modelVisualState.isolatedComponentIds);
  const emphasisComponents = {
    focused: new Set(modelVisualState.focusedComponentId ? [modelVisualState.focusedComponentId] : []),
    selected: new Set(modelVisualState.selectedComponentIds),
    hovered: new Set([
      ...(modelVisualState.hoveredComponentId ? [modelVisualState.hoveredComponentId] : []),
      ...(modelVisualState.kinematicsHoveredComponentIds ?? []),
    ]),
  };
  const opacityByComponentId =
    Object.keys(modelVisualState.opacityByComponentId).length > 0 ? modelVisualState.opacityByComponentId : undefined;
  const hover: Mesh[] = [];
  const selected: Mesh[] = [];

  const currentObjects: Object3D[] = [];
  if (applyAppearance) {
    invalidateSceneTransparency(scene);
  }
  if (!inventory) {
    scene.traverse((object) => {
      if (!object.userData[gltfSurfacePresentationTag]) {
        currentObjects.push(object);
      }
    });
  }
  for (const object of inventory ?? currentObjects) {
    const isLine = isLineObject(object);
    const isSurface = isSurfaceObject(object);
    const globallyVisible = isLine ? enableLines : isSurface ? enableSurfaces : true;
    const componentId = getObjectComponentId(object);
    if (!componentId) {
      if (applyAppearance && (isLine || isSurface)) {
        object.visible = globallyVisible;
      }
      continue;
    }
    const visualState = applyAppearance
      ? resolveComponentVisualStateWithManifest({
          componentId,
          manifest: componentManifest,
          hiddenComponentIds: hidden,
          isolatedComponentIds: isolated,
          focusedComponentIds: emphasisComponents.focused,
          opacityByComponentId,
        })
      : undefined;
    if (visualState) {
      object.visible = globallyVisible && visualState.visible;
    }

    const emphasis = resolveModelComponentEmphasisWithManifest(emphasisComponents, componentManifest, componentId);
    if (isLine) {
      // Edges share one base material per presentation, so emphasis is a per-object material
      // swap rather than a tint on the shared material (which would let the last-visited
      // component win). Edge opacity is not per-component; see the edge emphasis blueprint.
      const [worn] = getObjectMaterials(object);
      setGltfFatLineEmphasis(object, emphasis);
      const [next] = getObjectMaterials(object);
      if (worn && next) {
        transferSectionClip(worn, next);
      }
      continue;
    }

    if (isSurface && object.visible && emphasis !== 'none') {
      (emphasis === 'hover' ? hover : selected).push(object);
    }

    for (const material of visualState ? getObjectMaterials(object) : []) {
      const snapshot = getOrCaptureModelMaterialAppearance(material);
      applyModelMaterialAppearance(material, snapshot, visualState!.opacity);
    }
  }

  return { hover, selected };
}

/**
 * Set the colour of a glTF scene's edge lines and update their captured base colour to match.
 *
 * @param scene - The glTF scene.
 * @param edgeColor - The edge colour as a hex number.
 * @public
 */
export function applyGltfEdgeThemeColor(scene: Group, edgeColor: number): void {
  const updatedMaterials = updateGltfEdgeColor(scene, edgeColor);
  for (const material of updatedMaterials) {
    updateCapturedModelMaterialBaseColor(material, edgeColor);
  }
}

/** Whether a ref's object is attached: a Three.js object with a parent, or any other host node React attached. */
const isAttachedHost = (object: unknown): boolean =>
  typeof object === 'object' && object !== null && (!('isObject3D' in object) || (object as Object3D).parent !== null);

/**
 * The scene's ref callback, which commits a presentation once React has attached its scene. One callback per
 * presentation, so an in-place update, which keeps its scene, attaches again and commits too. R3F sets a rebuilt
 * primitive's refs (this callback and the one before it) before it adds the new scene to its parent, and React
 * attaches the ref again once it has: only an attached scene commits, and graphics ignores a repeated commit. Built
 * at module scope, so the callback holds its presentation and not a render's scope.
 *
 * @public
 */
export function createPresentationAttach(
  graphicsActor: Readonly<{ send: ReturnType<typeof useGraphics>['send'] }>,
  presentation: Readonly<Pick<PreparedGltfPresentation, 'revision' | 'key' | 'unitId' | 'manifest'>> | undefined,
): (object: unknown) => void {
  return (object) => {
    if (!presentation || !isAttachedHost(object)) {
      return;
    }
    graphicsActor.send({
      type: 'gltfPresentationCommitted',
      revision: presentation.revision,
      key: presentation.key,
      unitId: presentation.unitId,
      manifest: presentation.manifest,
      hasLightSources:
        typeof object === 'object' && object !== null && 'isObject3D' in object
          ? hasVisibleEmissiveSource(object as Object3D)
          : false,
    });
  };
}

/**
 * Whether the person is dragging the view's camera, read at the moment a query needs it.
 *
 * @param cameraRef - The view's camera actor.
 * @returns `true` while the camera is dragged.
 * @public
 */
export const selectCameraDragging = (cameraRef: GraphicsCameraRef): boolean =>
  cameraRef.getSnapshot().matches({ input: 'dragging' });

/**
 * The graphics facts a pointer on the model reads: the camera, the hover and click guards, and the section clip.
 *
 * @public
 */
export type PointerContext = Pick<
  GraphicsContext,
  | 'cameraRef'
  | 'viewerHoverSuppressionReasons'
  | 'suppressNextModelPointerClick'
  | 'modelPointerClickSuppressionReasons'
  | 'isSectionViewActive'
  | 'committedSectionCuts'
>;

/**
 * The graphics state a pointer handler reads when the pointer moves, not when it renders: a selected value would
 * re-render the model on every section drag step and click guard.
 *
 * @param graphicsActor - The view's graphics actor.
 * @returns The camera, the hover and click guards and the section state.
 * @public
 */
export const selectPointerContext = (graphicsActor: ReturnType<typeof useGraphics>): PointerContext => {
  const {
    cameraRef,
    viewerHoverSuppressionReasons,
    suppressNextModelPointerClick,
    modelPointerClickSuppressionReasons,
    isSectionViewActive,
    committedSectionCuts,
  } = graphicsActor.getSnapshot().context;
  return {
    cameraRef,
    viewerHoverSuppressionReasons,
    suppressNextModelPointerClick,
    modelPointerClickSuppressionReasons,
    isSectionViewActive,
    committedSectionCuts,
  };
};

/**
 * This component renders a GLTF mesh.
 *
 * Rather than using Drei's `Gltf` component, this component is optimized for performance
 * and caters to the needs of a CAD application.
 *
 * It does the following:
 * - Supports toggling visibility of surfaces and lines via object type
 * - Supports matcap material (applied to all Mesh objects)
 * - Converts LineSegments to LineSegments2 for fat line rendering with constant screen-space width
 * - Edges are rendered as LineSegments from the GLTF (processed by edge detection middleware)
 * - Detects and prioritizes vertex colors over material colors
 *   - When vertex colors (COLOR_0 attribute) are present: uses vertex colors exclusively
 *   - When no vertex colors are present: falls back to material colors and opacity
 *
 * @param props - The GLTF mesh display properties
 * @param props.sourceFile - The source file of the GLB, naming its model unit until a presentation commits
 * @param props.geometryHash - The GLB's hash, naming its model unit with the source file
 * @param props.enableMatcap - Whether to enable matcap material
 * @param props.enableSurfaces - Whether to enable surfaces
 * @param props.enableLines - Whether to enable lines
 * @returns A React component with Three.js primitives that renders the GLTF mesh
 * @public
 */
export function GltfMesh({
  sourceFile,
  geometryHash,
  enableMatcap = false,
  enableSurfaces = true,
  enableLines = true,
  onModelComponentSecondaryPointerCandidate,
}: GltfMeshDisplayProperties): React.JSX.Element {
  const graphicsActor = useGraphics();
  const graphicsBackendThree = useThreeGraphicsBackend();
  const sectionClip = useSectionClip();
  const renderFrame = useRenderFrame();
  const assetMatrix = useMemo(() => createCanonicalGltfToTauMatrix(), []);
  const [presentation, setPresentation] = useState<PreparedGltfPresentation | undefined>();
  const committedPresentationRef = useRef<PreparedGltfPresentation | undefined>(undefined);
  const activePreparationRef = useRef<Promise<void> | undefined>(undefined);
  const preparationStats = useRef<GltfPreparationStats>({
    activeParses: 0,
    activeParseHighWaterMark: 0,
    parsesStarted: 0,
    parsesDiscarded: 0,
    committedBundleHighWaterMark: 0,
    candidateBundleHighWaterMark: 0,
  });
  const candidatePresentationRef = useRef<PreparedGltfPresentation | undefined>(undefined);
  const retiredPresentationsRef = useRef<PreparedGltfPresentation[]>([]);
  const frameProbeRef = useRef<{ revision: number; modelEmptyFrames: number } | undefined>(undefined);
  const [topologyScheduler] = useState(createSectionTopologyScheduler);
  const { size, invalidate, scene: rootScene } = useThree();
  const { colorScheme } = useViewerEnvironment();
  const colorSchemeRef = useRef(colorScheme);
  const activeEdgeColor = colorScheme === 'dark' ? gltfEdgeColorDarkMode : gltfEdgeColorLightMode;
  const matcapTint = colorScheme === 'dark' ? darkModeIntensityScale : 1;
  const requestedUnitId = deriveModelInteractionUnitId({
    sourceFile,
    geometryHash,
  });
  const scene = presentation?.scene;
  const componentManifest = presentation?.manifest;
  const unitId = presentation?.unitId ?? requestedUnitId;
  const materialOptionsRef = useRef({ enableMatcap, matcapTint, enableLines });
  const needsMeasurementFeatures = useGraphicsSelector(
    (state) => state.context.isMeasureActive || state.context.measurements.some((measurement) => measurement.isPinned),
  );
  const measurementDemandRef = useRef(needsMeasurementFeatures);
  useLayoutEffect(() => {
    measurementDemandRef.current = needsMeasurementFeatures;
  }, [needsMeasurementFeatures]);
  const materialSignaturesRef = useRef(new WeakMap<PreparedGltfPresentation, string>());

  // Light sources light the rest of the model: derived per presented revision, under the parts that own them. Their
  // intensity is in world units, so a render frame change (which rescales the stage) derives them again.
  useLayoutEffect(() => {
    if (!presentation) {
      return;
    }
    const detach = attachEmitterLights(presentation.scene);
    invalidate();
    return () => {
      detach();
      invalidate();
    };
  }, [invalidate, presentation, renderFrame]);

  useEffect(() => {
    materialOptionsRef.current = { enableMatcap, matcapTint, enableLines };
    colorSchemeRef.current = colorScheme;
  }, [enableMatcap, matcapTint, enableLines, colorScheme]);

  // Memoize resolution vector to avoid creating new objects on each render
  const resolutionRef = useRef(new Vector2(size.width, size.height));

  const lastHoveredComponentIdRef = useRef<string | undefined>(undefined);
  const lastHoveredFeatureIdRef = useRef<ElectricalPickCandidate['featureId']>(undefined);
  const modelPickableMeshesSceneRef = useRef<Group | undefined>(undefined);
  const modelPickableMeshesRef = useRef<readonly Mesh[]>([]);
  const modelUnitState = useModelInteractionSelector((state) => getModelInteractionUnitState(state.context, unitId));
  const isViewerHoverSuppressed = useGraphicsSelector(
    (state) => state.context.viewerHoverSuppressionReasons.length > 0,
  );
  const kinematicsHoveredComponentIds = useKinematicsSelector(
    (state) => getKinematicsUnitState(state.context, unitId).hoveredComponentIds,
  );
  const modelVisualState = useMemo(
    () => ({
      ...modelUnitState,
      isViewerHoverSuppressed,
      kinematicsHoveredComponentIds,
    }),
    [isViewerHoverSuppressed, kinematicsHoveredComponentIds, modelUnitState],
  );
  const getModelPickableMeshes = useCallback((): readonly Mesh[] => {
    if (!scene) {
      modelPickableMeshesSceneRef.current = undefined;
      modelPickableMeshesRef.current = [];
      return [];
    }

    if (modelPickableMeshesSceneRef.current === scene) {
      return modelPickableMeshesRef.current;
    }

    const meshes = collectModelPickableSurfaceMeshes(scene);
    modelPickableMeshesSceneRef.current = scene;
    modelPickableMeshesRef.current = meshes;
    return meshes;
  }, [scene]);

  const modelPick = useModelGpuPick({ getMeshes: getModelPickableMeshes, sectionClip });
  // A board's copper resolves through its electrical document (charter W7); parts stay their own meshes.
  const boardDocument = useMemo(() => readElectricalDocument(componentManifest), [componentManifest]);
  const boardPick = useElectricalBoardPick({
    scene,
    associations: presentation?.parser.associations,
    document: boardDocument,
    viewportHeight: size.height,
  });

  useLayoutEffect(() => {
    if (!scene) {
      return undefined;
    }
    const previousRaycast = scene.raycast;
    let lastPickedObject: Object3D | undefined;
    let isReplayArmed = false;
    // R3F recursively raycasts the event root before dispatching handlers. Return
    // false to stop Three's descendant walk after the model pick.
    // oxlint-disable-next-line react/immutability -- This presentation owns the external Three.js scene and restores its imperative raycast hook on teardown.
    scene.raycast = (raycaster, intersections): false => {
      const context = selectPointerContext(graphicsActor);
      // A press can reach camera controls before R3F: only movement gives the camera ownership.
      // Queries resume immediately on release, without waiting for a React render.
      if (
        selectCameraDragging(context.cameraRef) ||
        context.viewerHoverSuppressionReasons.includes('sectionViewTransform')
      ) {
        return false;
      }

      // The GPU pick answers a pointer ray; another ray, or a renderer that cannot pick, asks the trees.
      const gpu = modelPick.pick(raycaster);
      let hit: Intersection<Mesh> | undefined;
      let pending: boolean;
      if (gpu.status === 'unavailable') {
        const cpu = raycastFirstVisibleMeshHit({
          raycaster,
          meshes: getModelPickableMeshes(),
          // Read here, not selected: a section drag step must not re-render the model.
          clipping: resolveSectionViewRaycastClip(context, renderFrame),
        });
        ({ hit, pending } = cpu);
        const { whenReady } = cpu;
        if (whenReady && !isReplayArmed) {
          isReplayArmed = true;
          // async-iife: bootstrap -- A synchronous raycast cannot await a tree building in the worker.
          void (async () => {
            await whenReady;
            isReplayArmed = false;
            modelPick.replay();
          })();
        }
      } else {
        hit = gpu.status === 'hit' ? gpu.intersection : undefined;
        pending = gpu.status === 'pending';
      }
      if (pending) {
        intersections.push(createPendingModelPick(lastPickedObject ?? scene, raycaster));
        return false;
      }
      lastPickedObject = hit?.object;
      if (hit) {
        intersections.push(hit);
      }
      return false;
    };
    return () => {
      scene.raycast = previousRaycast;
    };
  }, [getModelPickableMeshes, graphicsActor, modelPick, renderFrame, scene]);

  const { attachScene: attachKinematicsScene, onPointerDown: handleKinematicsPointerDown } = useKinematicsViewer({
    unitId,
    scene,
    getPickableMeshes: getModelPickableMeshes,
  });

  // R3F already invalidates on resize. Update line uniforms before that frame,
  // without a second RAF/traversal after the resized canvas has been presented.
  useLayoutEffect(() => {
    resolutionRef.current.set(size.width, size.height);
    if (scene) {
      updateLineMaterialResolution(scene, resolutionRef.current);
    }
  }, [size.width, size.height, scene]);

  const emitTelemetry = useMemo(
    () =>
      createPresentationTelemetry({
        graphicsActor,
        backend: graphicsBackendThree,
        topologyScheduler,
        frameProbe: frameProbeRef,
        preparationStats,
      }),
    [graphicsActor, graphicsBackendThree, topologyScheduler],
  );

  const ensureSectionAnalysis = useMemo(
    () =>
      createSectionAnalysis({
        graphicsActor,
        backend: graphicsBackendThree,
        topologyScheduler,
        committed: committedPresentationRef,
        invalidate,
        emitTelemetry,
      }),
    [emitTelemetry, graphicsActor, graphicsBackendThree, invalidate, topologyScheduler],
  );

  // A new host (another backend, clip, or invalidate) prepares the request in hand again, as a remount did.
  const presentationHost = useMemo(() => {
    nextPresentationHostId += 1;
    return {
      hostId: `gltf-mesh-host-${nextPresentationHostId}`,
      logic: createPresentationHostLogic({
        activePreparationRef,
        candidatePresentationRef,
        colorSchemeRef,
        committedPresentationRef,
        emitTelemetry,
        ensureSectionAnalysis,
        frameProbeRef,
        graphicsActor,
        graphicsBackendThree,
        invalidate,
        materialOptionsRef,
        materialSignaturesRef,
        measurementDemandRef,
        preparationStats,
        resolutionRef,
        retiredPresentationsRef,
        sectionClip,
        setPresentation,
        topologyScheduler,
      }),
    };
  }, [
    emitTelemetry,
    ensureSectionAnalysis,
    graphicsActor,
    graphicsBackendThree,
    invalidate,
    sectionClip,
    topologyScheduler,
  ]);
  const attachPresentationHost = useMemo(
    () => createPresentationHostAttach(graphicsActor, presentationHost),
    [graphicsActor, presentationHost],
  );

  // Theme-aware edge tint without re-parsing the GLTF binary.
  useEffect(() => {
    if (!scene) {
      return;
    }

    applyGltfEdgeThemeColor(scene, activeEdgeColor);
    invalidate();
  }, [scene, activeEdgeColor, invalidate]);

  // The scene's ref callback commits the presentation, then hands graphics the scene's kinematics adapter.
  const attachPresentation = useMemo(() => {
    const commit = createPresentationAttach(graphicsActor, presentation);
    return (object: unknown): void => {
      commit(object);
      attachKinematicsScene(object);
    };
  }, [attachKinematicsScene, graphicsActor, presentation]);

  useLayoutEffect(() => {
    if (!presentation || !needsMeasurementFeatures) {
      return;
    }
    const features = presentation.getMeasurementFeatures();
    for (const object of getComponentInventory(presentation.scene)) {
      const key = object.userData['measurementPrimitiveKey'] as string | undefined;
      const feature = key ? features.get(key) : undefined;
      if (feature?.componentId === getObjectComponentId(object)) {
        object.userData['measurementFeatures'] = feature;
      }
    }
  }, [presentation, needsMeasurementFeatures]);

  // Retire the previous bundle only after React has detached its primitive.
  useEffect(() => {
    for (const retired of retiredPresentationsRef.current.splice(0)) {
      if (retired !== presentation) {
        retired.dispose();
      }
    }
  }, [presentation]);

  useFrame(() => {
    if (!scene && frameProbeRef.current) {
      frameProbeRef.current.modelEmptyFrames += 1;
    }
    const committed = committedPresentationRef.current;
    if (
      !committed ||
      scene !== committed.scene ||
      committed.firstFrameAt !== undefined ||
      committed.committedAt === undefined
    ) {
      return;
    }
    committed.firstFrameAt = performance.now();
    /* STO-25 E4f: the open's *model rendered* is the first frame that draws geometry; an empty result draws none. */
    const counts = countGltfPresentation(committed.scene);
    if (counts.meshCount > 0 || counts.sourceLineCount > 0) {
      graphicsActor.send({ type: 'gltfFirstFrame', at: committed.firstFrameAt });
    }
    committed.timings.commitToFirstFrame = committed.firstFrameAt - committed.committedAt;
    committed.timings.receiptToFirstFrame = committed.firstFrameAt - committed.receivedAt;
    // A presentation that never needed section topology is complete at its first frame (D27).
    if (committed.sectionStatus !== 'pending' || committed.barrier === 'display-ready') {
      emitTelemetry(committed, 'presented');
    }
    const submittedAt = committed.firstFrameAt;
    requestAnimationFrame(() => {
      if (committedPresentationRef.current !== committed || committed.disposed) {
        return;
      }
      recordRendererSpan('renderer.presentation-opportunity', {
        startTime: submittedAt,
        duration: performance.now() - submittedAt,
        attributes: {
          key: committed.key,
          revision: committed.revision,
          backend: graphicsBackendThree,
        },
      });
      committed.presentationAdmission.presented();
    });
  }, 1.1);

  useDisposePresentationsOnUnmount(topologyScheduler, [
    candidatePresentationRef,
    committedPresentationRef,
    retiredPresentationsRef,
  ]);

  // Thickness is object-space and Three scales its transmission ray with modelMatrix.
  // Absorption distance is world-space: convert only that value to this viewport's
  // render units, from immutable loader materials on every atomic frame retarget.
  const retargetMaterialDistances = useCallback(
    (nextFrame: RenderFrame): void => {
      if (!presentation) {
        return;
      }
      presentation.scene.traverse((object) => {
        const original = presentation.originalMaterials.get(object.id);
        if (!original) {
          return;
        }
        const originals = getMaterials(original);
        for (const [index, material] of getObjectMaterials(object).entries()) {
          const source = originals[index];
          if (source && 'attenuationDistance' in source && 'attenuationDistance' in material) {
            (material as MeshPhysicalMaterial).attenuationDistance =
              (source as MeshPhysicalMaterial).attenuationDistance / nextFrame.metersPerRenderUnit;
          }
        }
      });
      presentation.surfaceBatches.sync();
    },
    [presentation],
  );
  useRenderFrameRetarget(retargetMaterialDistances);

  // Material-mode and visual-state changes commit through one presentation owner.
  useLayoutEffect(() => {
    if (!presentation || !scene || !componentManifest) {
      return;
    }
    const materialSignature = `${enableMatcap}:${matcapTint}:${graphicsBackendThree}`;
    if (materialSignaturesRef.current.get(presentation) !== materialSignature) {
      if (enableMatcap) {
        void applyMatcap({ scene: presentation.scene }, matcapTint, graphicsBackendThree);
      } else {
        restoreOriginalMaterials(presentation.scene, presentation.originalMaterials);
      }
      retargetMaterialDistances(renderFrame);
      applyGltfSurfaceDepthBiasToScene(presentation.scene, graphicsBackendThree);
      seedSceneMaterialAppearances(presentation.scene);
      invalidateSceneTransparency(presentation.scene);
      appliedAppearance.delete(presentation.scene);
      materialSignaturesRef.current.set(presentation, materialSignature);
    }

    if (enableLines && !expandedEdgeScenes.has(scene)) {
      const bundle = committedPresentationRef.current;
      applyFatLineSegments(
        { scene, parser: bundle?.parser },
        {
          resolution: resolutionRef.current,
          backend: graphicsBackendThree,
          edgeColor: activeEdgeColor,
          preserveSourceNodes: true,
        },
      );
      expandedEdgeScenes.add(scene);
      if (bundle?.scene === scene) {
        bundle.inPlace = undefined;
      }
      componentInventories.delete(scene);
      appliedAppearance.delete(scene);
      installSectionClipUnder(scene, sectionClip);
      seedSceneMaterialAppearances(scene);
      if (bundle?.scene === scene) {
        bundle.surfaceBatches.dispose();
        const inventory = getComponentInventory(scene);
        bundle.surfaceBatches = createGltfSurfaceBatches(
          scene,
          inventory.filter((object) => isSurfaceObject(object)),
          {
            sources: inventory.filter((object): object is Mesh => isFatLineSegmentsMesh(object)),
            backend: graphicsBackendThree,
            resolution: resolutionRef.current,
            prepareMaterial: createSectionClipInstaller(sectionClip),
          },
        );
      }
    }

    const emphasised = applyModelComponentVisualStateToScene({
      scene,
      componentManifest,
      inventory: getComponentInventory(scene),
      modelVisualState,
      enableSurfaces,
      enableLines,
    });
    presentation.surfaceBatches.sync();
    setModelEmphasisSet(rootScene, emphasised);
    invalidate();
  }, [
    activeEdgeColor,
    componentManifest,
    enableLines,
    enableMatcap,
    enableSurfaces,
    graphicsBackendThree,
    invalidate,
    matcapTint,
    modelVisualState,
    presentation,
    renderFrame,
    retargetMaterialDistances,
    rootScene,
    scene,
    sectionClip,
  ]);

  useLayoutEffect(() => {
    if (!scene) {
      return undefined;
    }
    return () => {
      setModelEmphasisSet(rootScene, emptyModelEmphasisSet);
      invalidateSceneTransparency(rootScene);
    };
  }, [rootScene, scene]);

  useEffect(() => {
    lastHoveredComponentIdRef.current = modelVisualState.isViewerHoverSuppressed
      ? undefined
      : modelVisualState.hoveredComponentId;
    lastHoveredFeatureIdRef.current = modelVisualState.isViewerHoverSuppressed
      ? undefined
      : modelVisualState.hoveredFeatureId;
  }, [
    modelVisualState.hoveredComponentId,
    modelVisualState.hoveredFeatureId,
    modelVisualState.isViewerHoverSuppressed,
  ]);

  /** Hands graphics the part, and on a board the pad, trace, via or pour, under the pointer, when either changed. */
  const sendHover = useCallback(
    (target: Readonly<{ componentId?: string; featureId?: ElectricalPickCandidate['featureId'] }>) => {
      const { componentId, featureId } = target;
      const hoverUpdate = resolveViewerHoverUpdate({
        isViewerHoverSuppressed: modelVisualState.isViewerHoverSuppressed,
        previousComponentId: lastHoveredComponentIdRef.current,
        nextComponentId: componentId,
      });
      const featureChanged = !modelVisualState.isViewerHoverSuppressed && featureId !== lastHoveredFeatureIdRef.current;
      lastHoveredComponentIdRef.current = hoverUpdate.nextCachedComponentId;
      lastHoveredFeatureIdRef.current = modelVisualState.isViewerHoverSuppressed ? undefined : featureId;
      if (hoverUpdate.shouldSend || featureChanged) {
        graphicsActor.send({
          type: 'setHoveredModelComponent',
          unitId,
          componentId,
          ...(featureId === undefined ? {} : { featureId }),
          source: 'viewer',
        });
      }
    },
    [graphicsActor, modelVisualState.isViewerHoverSuppressed, unitId],
  );

  /**
   * What a model pointer event is over: the picked part, or on a board's face the copper there as the PCB view names
   * it (a pad with its part, a trace alone), with every copper candidate under the point for click stepping.
   */
  const resolvePointerTarget = useCallback(
    (
      event: ThreeEvent<PointerEvent | MouseEvent>,
    ): Readonly<{
      componentId?: string;
      featureId?: ElectricalPickCandidate['featureId'];
      copper: readonly ElectricalPickCandidate[];
    }> => {
      const componentId = getPickedComponentId(event.object, componentManifest);
      const copper = boardPick.pickAt(event)?.candidates ?? [];
      const [first] = copper;
      return first === undefined
        ? { componentId, copper }
        : {
            ...(first.componentId === undefined ? {} : { componentId: first.componentId }),
            ...(first.featureId === undefined ? {} : { featureId: first.featureId }),
            copper,
          };
    },
    [boardPick, componentManifest],
  );

  const handlePointerMove = useCallback(
    (event: ThreeEvent<PointerEvent>) => {
      if (hasModelHitBlockingSceneUiHit(event.intersections)) {
        sendHover({});
        return;
      }

      if (modelVisualState.isViewerHoverSuppressed) {
        lastHoveredComponentIdRef.current = undefined;
        lastHoveredFeatureIdRef.current = undefined;
        return;
      }

      // Not answered yet: the hover stays as it is until the pick lands and the pointer is resolved again.
      if (isPendingModelPick(event)) {
        return;
      }

      if (selectPointerContext(graphicsActor).suppressNextModelPointerClick) {
        graphicsActor.send({ type: 'clearModelPointerClickGuard' });
      }

      event.stopPropagation();
      // The scene's raycast owner already resolved the nearest visible, unclipped surface.
      const { componentId, featureId } = resolvePointerTarget(event);
      sendHover({
        ...(componentId === undefined ? {} : { componentId }),
        ...(featureId === undefined ? {} : { featureId }),
      });
    },
    [graphicsActor, modelVisualState.isViewerHoverSuppressed, resolvePointerTarget, sendHover],
  );

  const handlePointerOut = useCallback(() => {
    sendHover({});
  }, [sendHover]);

  const handleClick = useCallback(
    (event: ThreeEvent<MouseEvent>) => {
      // A click on a pick not answered yet is ignored, neither a selection nor a miss.
      if (isPendingModelPick(event)) {
        event.stopPropagation();
        return;
      }
      const graphicsContext = selectPointerContext(graphicsActor);
      const target = resolvePointerTarget(event);
      const clickAction = resolveModelPointerClickAction({
        intersections: event.intersections,
        // Copper is on the board, so a click on it is a click on a part of the model, whatever it selects.
        modelComponentId:
          target.copper.length > 0 ? getPickedComponentId(event.object, componentManifest) : target.componentId,
        suppressNextModelPointerClick: graphicsContext.suppressNextModelPointerClick,
        isModelPointerClickSuppressed: graphicsContext.modelPointerClickSuppressionReasons.length > 0,
      });

      if (clickAction.type === 'allowSceneUi') {
        return;
      }

      event.stopPropagation();
      if (clickAction.type === 'toggleComponentSelection' && target.copper.length > 0) {
        // Copper selects as in the PCB view: its part (or nothing, for a trace) and the feature itself.
        // A click on the selected copper, with nothing under it left to step to, clears the selection.
        const [componentId] = modelVisualState.selectedComponentIds;
        const chosen = boardPick.stepClick(target.copper, {
          componentId,
          featureId: modelVisualState.selectedFeatureId,
        });
        graphicsActor.send(
          chosen?.componentId === undefined
            ? { type: 'clearModelComponentSelection', unitId, source: 'viewer' }
            : { type: 'selectModelComponent', unitId, componentId: chosen.componentId, source: 'viewer' },
        );
        graphicsActor.send({ type: 'selectModelFeature', unitId, featureId: chosen?.featureId, source: 'viewer' });
        return;
      }
      for (const dispatchEvent of resolveModelPointerClickDispatches({
        clickAction,
        unitId,
      })) {
        graphicsActor.send(dispatchEvent);
      }
      // A part or the bare board takes the selection from any board feature.
      if (clickAction.type === 'toggleComponentSelection' && modelVisualState.selectedFeatureId !== undefined) {
        graphicsActor.send({ type: 'selectModelFeature', unitId, featureId: undefined, source: 'viewer' });
      }
    },
    [
      boardPick,
      componentManifest,
      graphicsActor,
      modelVisualState.selectedComponentIds,
      modelVisualState.selectedFeatureId,
      resolvePointerTarget,
      unitId,
    ],
  );

  const resolveContextMenuActionFromEvent = useCallback(
    (event: ThreeEvent<MouseEvent | PointerEvent>): ModelContextMenuAction => {
      const graphicsContext = selectPointerContext(graphicsActor);
      const target = resolvePointerTarget(event);
      return resolveModelContextMenuAction({
        intersections: event.intersections,
        // A pad opens its part's menu; a trace, via or pour has no part, and the board's menu opens.
        modelComponentId: target.componentId ?? getPickedComponentId(event.object, componentManifest),
        suppressNextModelPointerClick: graphicsContext.suppressNextModelPointerClick,
        isModelPointerClickSuppressed: graphicsContext.modelPointerClickSuppressionReasons.length > 0,
      });
    },
    [componentManifest, graphicsActor, resolvePointerTarget],
  );

  const publishSecondaryPointerAction = useCallback(
    (contextMenuAction: ModelContextMenuAction): void => {
      if (!onModelComponentSecondaryPointerCandidate) {
        return;
      }

      if (contextMenuAction.type === 'consumeModelPointerGuard') {
        graphicsActor.send({ type: 'clearModelPointerClickGuard' });
      }
      onModelComponentSecondaryPointerCandidate(
        contextMenuAction.type === 'openComponentMenu'
          ? { unitId, componentId: contextMenuAction.componentId }
          : undefined,
      );
    },
    [graphicsActor, onModelComponentSecondaryPointerCandidate, unitId],
  );

  const handlePointerDown = useCallback(
    (event: ThreeEvent<PointerEvent>) => {
      // A press on a pick not answered yet neither starts a drag nor opens a menu.
      if (isPendingModelPick(event)) {
        return;
      }
      if (event.nativeEvent.button === 0) {
        if (!hasModelHitBlockingSceneUiHit(event.intersections)) {
          handleKinematicsPointerDown(event);
        }
        return;
      }

      if (!onModelComponentSecondaryPointerCandidate || event.nativeEvent.button !== 2) {
        return;
      }

      const contextMenuAction = resolveContextMenuActionFromEvent(event);

      if (contextMenuAction.type === 'allowSceneUi') {
        return;
      }

      event.stopPropagation();
      publishSecondaryPointerAction(contextMenuAction);
    },
    [
      handleKinematicsPointerDown,
      onModelComponentSecondaryPointerCandidate,
      publishSecondaryPointerAction,
      resolveContextMenuActionFromEvent,
    ],
  );

  const handlePointerMissed = useCallback(() => {
    lastHoveredComponentIdRef.current = undefined;
    lastHoveredFeatureIdRef.current = undefined;
    if (!modelVisualState.isViewerHoverSuppressed) {
      graphicsActor.send({
        type: 'setHoveredModelComponent',
        unitId,
        componentId: undefined,
        source: 'viewer',
      });
    }

    const pointerContext = selectPointerContext(graphicsActor);
    const missedAction = resolveModelPointerMissedAction({
      suppressNextModelPointerClick: pointerContext.suppressNextModelPointerClick,
      isModelPointerClickSuppressed: pointerContext.modelPointerClickSuppressionReasons.length > 0,
    });
    if (missedAction.type === 'consumeModelPointerGuard') {
      graphicsActor.send({ type: 'clearModelPointerClickGuard' });
      return;
    }

    graphicsActor.send({
      type: 'clearModelComponentFocus',
      unitId,
      source: 'viewer',
    });
    graphicsActor.send({
      type: 'clearModelComponentSelection',
      unitId,
      source: 'viewer',
    });
  }, [graphicsActor, modelVisualState.isViewerHoverSuppressed, unitId]);

  // The board's inspect state, shared with the unit's other views: a net or feature picked in the PCB view shows here.
  const boardEmphasisState = useMemo(
    () => ({
      highlightedNetIds: modelUnitState.highlightedNetIds ?? [],
      selectedFeatureId: modelUnitState.selectedFeatureId,
      hoveredFeatureId: isViewerHoverSuppressed ? undefined : modelUnitState.hoveredFeatureId,
    }),
    [
      isViewerHoverSuppressed,
      modelUnitState.highlightedNetIds,
      modelUnitState.hoveredFeatureId,
      modelUnitState.selectedFeatureId,
    ],
  );
  const boardComponentId = boardPick.frame ? getObjectComponentId(boardPick.frame.node) : undefined;
  const boardVisible =
    boardComponentId === undefined ||
    resolveComponentVisualState({
      componentId: boardComponentId,
      hiddenComponentIds: new Set(modelUnitState.hiddenComponentIds),
      isolatedComponentIds: new Set(modelUnitState.isolatedComponentIds),
    }).visible;

  // The group mounts with the mesh, before any scene: it hands the host over, and the host prepares the scene.
  return (
    <group ref={attachPresentationHost} matrix={assetMatrix} matrixAutoUpdate={false}>
      {scene ? (
        <primitive
          ref={attachPresentation}
          object={scene}
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onPointerOut={handlePointerOut}
          onClick={handleClick}
          onPointerMissed={handlePointerMissed}
        />
      ) : undefined}
      {boardPick.frame && boardDocument ? (
        <ElectricalEmphasisOverlay
          document={boardDocument}
          frame={boardPick.frame}
          state={boardEmphasisState}
          visible={boardVisible}
        />
      ) : undefined}
    </group>
  );
}
