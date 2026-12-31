/* oxlint-disable complexity -- Label/line sizing and camera-facing math in a single component */
import { useEffect, useRef, useState, useMemo, useCallback, useReducer, useLayoutEffect } from 'react';
import { useActorRef } from '@xstate/react';
import type { ReactNode } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import type { EventManager } from '@react-three/fiber';
import { generateMeasurementId } from '@taucad/project-core/measurement-id';
import type { MeasurementId } from '@taucad/project-core/measurement-id';
import { fromThreeRenderPoint, toThreeRenderPoint } from '@taucad/three/spatial';
import {
  LabelTextGeometry as createLabelTextGeometry,
  LabelBackgroundGeometry as createLabelBackgroundGeometry,
} from '#graphics/three/geometries/label-geometry.js';
import {
  findMeasurementTargets,
  getCachedMeshMeasurementFeatures,
  getMeasurementGraph,
  getMeasurementSource,
  listMeasurementTargets,
  measureFeature,
  measurementSurfacesOf,
  measureTargetPair,
  preferKernelEdge,
} from '#graphics/three/utils/measurement-features.js';
import type {
  FeatureMeasurement,
  MeasurementCarrier,
  MeasurementTarget,
  MeshFeature,
  MeshFeatureGraph,
} from '#graphics/three/utils/measurement-features.js';
import { createMeasurementFeatureWorkerClient } from '#graphics/three/utils/measurement-features-worker-client.js';
import type { MeasurementFeatureWorkerClient } from '#graphics/three/utils/measurement-features-worker-client.js';
import type { MeasurementAnchor, MeasurementRecord } from '#constants/measurement.types.js';
import { computeAxisRotationForCamera } from '#graphics/three/utils/rotation.utils.js';
import { matcapMaterial, subscribeToMatcapLoad } from '#graphics/three/materials/matcap-material.js';
import { sceneTag, sceneTagData, hasSceneTagInHierarchy } from '#graphics/three/utils/scene-tags.js';
import type { SceneTagKey } from '#graphics/three/utils/scene-tags.js';
import { getGltfOccurrenceLayers } from '#graphics/three/utils/gltf-surface-batches.js';
import {
  useGraphics,
  useGraphicsSelector,
  useKinematicsRef,
  useModelInteractionSelector,
  useRenderFrame,
} from '#hooks/use-graphics.jsx';
import { setRaycasterFromCamera } from '#graphics/three/utils/raycaster-from-camera.js';
import {
  createRaycastClipTest,
  isFatLineMesh,
  raycastFirstVisibleMeshHit,
  sectionOpenings,
} from '#graphics/three/utils/bvh-raycast.js';
import type { MeshPick } from '#graphics/three/utils/bvh-raycast.js';
import { resolveSectionViewRaycastClip } from '#graphics/three/use-section-view.js';
import { measureSessionMachine } from '#machines/measure-session.machine.js';
import type { MeasurePointerAt } from '#machines/measure-session.machine.js';
import { selectMeasuredGeometryKey } from '#machines/graphics.machine.js';
import { createMeasureToolAdapters } from '#graphics/three/react/measure-tool.adapter.js';
import type {
  MeasureCommitOutcome,
  MeasurePointerSnapshot,
  MeasureToolAdapters,
  MeasureToolHost,
} from '#graphics/three/react/measure-tool.adapter.js';
import type { GraphicsContext, KinematicsRef } from '#machines/graphics.machine.js';
import { getModelInteractionUnitState } from '#machines/model-interaction.machine.js';
import { getKinematicsUnitState, selectKinematicsPoseMoving } from '#machines/kinematics.machine.js';
import { useExactMeasurement } from '#graphics/three/react/exact-measurement.jsx';
import type {
  ExactOccurrenceDistance,
  ExactOccurrenceDistanceResult,
} from '#graphics/three/react/exact-measurement.jsx';

const measurementPickBlockingSceneTags = new Set<SceneTagKey>([
  sceneTag.measurementUi,
  sceneTag.sectionViewHelper,
  sceneTag.gltfSurfacePresentation,
  sceneTag.brepTablePresentation,
]);
const featureOrdinals = new WeakMap<MeshFeatureGraph, Map<string, number>>();

/** Human-facing target names use build-local feature order while opaque IDs remain the selection values. */
export function describeMeasurementTarget(
  target: MeasurementTarget,
  mesh: MeasurementCarrier,
  manifest?: { nodesById: Record<string, { name?: string }> },
): string {
  const metadata = mesh.userData['measurementFeatures'] as { componentId?: string; kind?: string } | undefined;
  const owner =
    [metadata?.componentId ? manifest?.nodesById[metadata.componentId]?.name : undefined, mesh.name].find(Boolean) ??
    'Model';
  const graph = getMeasurementGraph(mesh);
  const endpoint =
    target.kind === 'endpoint'
      ? target.id.endsWith(':start')
        ? ' · start'
        : target.id.endsWith(':end')
          ? ' · end'
          : ''
      : '';
  if (!graph) {
    return `${owner}: ${target.label} 1${endpoint}`;
  }
  let ordinals = featureOrdinals.get(graph);
  if (!ordinals) {
    ordinals = new Map<string, number>();
    const counts = new Map<MeshFeature['kind'], number>();
    for (const feature of graph.features) {
      const ordinal = (counts.get(feature.kind) ?? 0) + 1;
      counts.set(feature.kind, ordinal);
      ordinals.set(feature.id, ordinal);
    }
    featureOrdinals.set(graph, ordinals);
  }
  const ordinal = ordinals.get(target.featureId) ?? 1;
  return `${owner}: ${target.label} ${ordinal}${endpoint}`;
}

/** A pick of a mesh, or of a face of a table: its `object` is then the instance's stand-in and `faceIndex` the face. */
type MeasurePick = Omit<MeshPick, 'hit'> &
  Readonly<{
    hit: Readonly<{ object: THREE.Object3D; point: THREE.Vector3; distance: number; faceIndex?: number }> | undefined;
    /** How far in front of an edge a face it bounds can be hit; set for a table. */
    tolerance?: number;
  }>;

/**
 * The first thing a ray meets that clipping keeps: a mesh, a face of a table among `features`, or the cap a cut draws on
 * either. A table is asked for nothing past `farthest`.
 */
const pickFirst = ({
  features,
  farthest,
  ...options
}: Parameters<typeof raycastFirstVisibleMeshHit>[0] &
  Readonly<{ features: readonly MeasurementCarrier[]; farthest?: number }>): MeasurePick => {
  const { hit, ...pick } = raycastFirstVisibleMeshHit(options);
  let first: MeasurePick = {
    ...pick,
    hit: hit && { object: hit.object, point: hit.point, distance: hit.distance, faceIndex: hit.faceIndex ?? undefined },
  };
  const isKept = createRaycastClipTest(options.clipping) ?? undefined;
  for (const surface of measurementSurfacesOf(features)) {
    const found = surface.pick(options.raycaster, isKept, farthest);
    if (found && !(first.hit && first.hit.distance <= found.distance)) {
      first = { ...pick, cap: undefined, hit: found, tolerance: surface.tolerance() };
    }
    if (!isKept || !options.clipping || !options.caps) {
      continue;
    }
    const before = Math.min(first.hit?.distance ?? Infinity, options.raycaster.far, farthest ?? Infinity);
    for (const { distance, cutId } of sectionOpenings({
      ...options,
      pieces: options.clipping.pieces,
      isKept,
      before,
    })) {
      const solid = surface.solidAt(options.raycaster, distance);
      if (solid) {
        const { faceIndex, ...hit } = solid;
        first = { ...pick, cap: { cutId, bodyFaceIndex: faceIndex }, hit, tolerance: surface.tolerance() };
        break;
      }
    }
  }
  return first;
};

/** A bound in two digits, never less than it is. */
const roundedUp = (bound: number): string => {
  if (!(bound > 0)) {
    return '0';
  }
  const digit = 10 ** (Math.floor(Math.log10(bound)) - 1);
  return (Math.ceil(bound / digit) * digit).toPrecision(2);
};

/** The metres a table's measurement may be off by, in words. */
export const tableEvidence = (errorMeters: number, isAngle = false): string => {
  const error = isAngle ? `${roundedUp((errorMeters * 180) / Math.PI)}°` : `${roundedUp(errorMeters * 1000)} mm`;
  return `Calculated from the CAD surfaces and curves of the table on screen; estimated to be right within ${error}. Gaps the CAD kernel closed within its own tolerance are not recorded.`;
};

/** Whether nothing the pick answered lies in front of `support`. A pending pick is not an answer: not visible yet. */
function isSupportVisible(pick: MeasurePick, ray: THREE.Ray, support: THREE.Vector3): boolean {
  const { hit } = pick;
  if (pick.pending) {
    return false;
  }
  if (!hit) {
    return true;
  }
  const distance = ray.origin.distanceTo(support);
  /* A point on a cut's outline sits on the cap's own plane: the cap hides only what lies clearly past it. */
  const tolerance = Math.max(
    pick.tolerance ?? 0,
    (pick.cap ? 1e-6 : 1e-9) * Math.max(1, distance, ray.origin.length(), support.length()),
  );
  return hit.distance + tolerance >= distance;
}

const supportSampleCount = 16;

/**
 * The points whose visibility stands for a body's or circle's. Half are the points nearest the camera, which face it
 * when anything does: a stride alone can land every sample in a bore or on the far side of a body whose top is in
 * plain view. The other half keep a stride across the feature for a body seen only through a gap.
 */
function featureSupports(
  feature: MeshFeature,
  world: THREE.Vector3,
  view: Readonly<{ object: MeasurementCarrier; camera: THREE.Camera }>,
): THREE.Vector3[] {
  const { object, camera } = view;
  if (feature.kind === 'body' || feature.kind === 'circle') {
    const { points } = feature;
    if (points.length <= supportSampleCount) {
      return points.map((point) => point.clone().applyMatrix4(object.matrixWorld));
    }
    const toView = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, object.matrixWorld);
    const nearestCount = supportSampleCount / 2;
    // View space looks down -z, so the nearest points have the largest z. Kept sorted, nearest first.
    const nearest: Array<{ index: number; depth: number }> = [];
    const scratch = new THREE.Vector3();
    for (const [index, point] of points.entries()) {
      const depth = scratch.copy(point).applyMatrix4(toView).z;
      if (nearest.length === nearestCount && depth <= nearest.at(-1)!.depth) {
        continue;
      }
      const at = nearest.findIndex((entry) => depth > entry.depth);
      nearest.splice(at === -1 ? nearest.length : at, 0, { index, depth });
      nearest.length = Math.min(nearest.length, nearestCount);
    }
    const chosen = new Set(nearest.map(({ index }) => index));
    const stride = Math.floor(points.length / (supportSampleCount - nearestCount));
    for (let index = 0; index < points.length && chosen.size < supportSampleCount; index += stride) {
      chosen.add(index);
    }
    return [...chosen].map((index) => points[index]!.clone().applyMatrix4(object.matrixWorld));
  }
  const source = getMeasurementSource(object);
  if (feature.kind === 'face' && source) {
    return source.supports(feature, object).map((point) => point.clone().applyMatrix4(object.matrixWorld));
  }
  if (feature.kind === 'face' && !feature.centroidOnSurface) {
    const firstTriangle = feature.triangleIndices[0];
    const position = object.geometry.getAttribute('position');
    const index = object.geometry.getIndex()?.getX((firstTriangle ?? 0) * 3) ?? (firstTriangle ?? 0) * 3;
    return [new THREE.Vector3().fromBufferAttribute(position, index).applyMatrix4(object.matrixWorld)];
  }
  return [world];
}

function calculateScaleFromCamera(position: THREE.Vector3, camera: THREE.Camera): number {
  const distanceToCamera = camera.position.distanceTo(position);

  let factor: number;

  // Handle orthographic camera
  if ('isOrthographicCamera' in camera && camera.isOrthographicCamera) {
    const orthoCamera = camera as THREE.OrthographicCamera;
    factor = (orthoCamera.top - orthoCamera.bottom) / orthoCamera.zoom;
  } else {
    // Handle perspective camera with FOV consideration
    const perspCamera = camera as THREE.PerspectiveCamera;
    factor = distanceToCamera * Math.min((1.9 * Math.tan((Math.PI * perspCamera.fov) / 360)) / perspCamera.zoom, 7);
  }

  const size = 1; // Base size
  return (factor * size) / 4000;
}

// ── Module-scope scratch objects for useFrame callbacks (avoids per-frame GC pressure) ──

// SnapPointIndicator scratch
const _snapDirection = new THREE.Vector3();
const _snapQuaternion = new THREE.Quaternion();
const _snapUp = new THREE.Vector3(0, 1, 0);
const _snapForward = new THREE.Vector3(0, 0, 1);

// MeasurementLine scratch
const _baseQuat = new THREE.Quaternion();
const _currentNormal = new THREE.Vector3();
const _axisRotation = new THREE.Quaternion();
const _finalQuat = new THREE.Quaternion();
const _flipQuat = new THREE.Quaternion();
const _labelNormal = new THREE.Vector3();
const _labelUp = new THREE.Vector3();
const _cameraUp = new THREE.Vector3();
const _cameraUpProjected = new THREE.Vector3();
// oxlint-disable-next-line unicorn-js/prevent-abbreviations -- dir refers to direction vector, not directory
const _lineDir = new THREE.Vector3();
const _coneOffset = new THREE.Vector3();

function raycastVisibleLabel(this: THREE.Mesh, raycaster: THREE.Raycaster, intersections: THREE.Intersection[]): void {
  if (!this.visible) {
    return;
  }
  const { parent } = this;
  for (let ancestor = parent; ancestor; ancestor = ancestor.parent) {
    if (!ancestor.visible) {
      return;
    }
  }
  THREE.Mesh.prototype.raycast.call(this, raycaster, intersections);
}

type MeasureHoverState = {
  hoveredSnapPoints: MeasurementTarget[];
  activeSnapPoint?: MeasurementTarget;
  mousePosition?: THREE.Vector3;
};

type MeasureHoverAction =
  | {
      type: 'set';
      hoveredSnapPoints: MeasurementTarget[];
      activeSnapPoint?: MeasurementTarget;
      mousePosition?: THREE.Vector3;
    }
  | { type: 'clear' };

const measureHoverReducer = (_state: MeasureHoverState, action: MeasureHoverAction): MeasureHoverState => {
  if (action.type === 'clear') {
    return {
      hoveredSnapPoints: [],
      activeSnapPoint: undefined,
      mousePosition: undefined,
    };
  }

  return {
    hoveredSnapPoints: action.hoveredSnapPoints,
    activeSnapPoint: action.activeSnapPoint,
    mousePosition: action.mousePosition,
  };
};

const noMeasureHover: MeasureHoverState = { hoveredSnapPoints: [] };

/** Whether two hovers draw the same marks: the same snaps, the same active snap and the same pointer point. */
const isSameMeasureHover = (a: MeasureHoverState, b: MeasureHoverState): boolean =>
  a.activeSnapPoint === b.activeSnapPoint &&
  a.hoveredSnapPoints.length === b.hoveredSnapPoints.length &&
  a.hoveredSnapPoints.every((snapPoint, index) => snapPoint === b.hoveredSnapPoints[index]) &&
  (a.mousePosition && b.mousePosition ? a.mousePosition.equals(b.mousePosition) : a.mousePosition === b.mousePosition);

type MeasurePointerCoordinates = MeasurePointerAt;

type GraphicsActorRef = ReturnType<typeof useGraphics>;

/** The measure session's facts, and the section clip a pick honours, as the tool's host functions read them. */
type MeasureToolGraphicsContext = Pick<
  GraphicsContext,
  | 'isMeasureActive'
  | 'isBrepTablePreviewing'
  | 'measureMessage'
  | 'measureActiveCandidateId'
  | 'measureCandidates'
  | 'measurePreviewDistance'
  | 'currentMeasurementStart'
  | 'currentMeasurementAnchor'
  | 'currentMeasurementPoseRevision'
  | 'measureChosenCandidateId'
  | 'measureLockedTargetId'
  | 'measureFilter'
  | 'measureMode'
  | 'hoveredMeasurementId'
  | 'isSectionViewActive'
  | 'committedSectionCuts'
  | 'measurements'
>;

/**
 * The measure session's facts and the section clip, read where the tool's host functions run: in the measure
 * session's adapters, from a pointer event, a frame or a report, never while rendering.
 */
const selectGraphicsContext = (graphics: GraphicsActorRef): MeasureToolGraphicsContext => {
  const {
    isMeasureActive,
    isBrepTablePreviewing,
    measureMessage,
    measureActiveCandidateId,
    measureCandidates,
    measurePreviewDistance,
    currentMeasurementStart,
    currentMeasurementAnchor,
    currentMeasurementPoseRevision,
    measureChosenCandidateId,
    measureLockedTargetId,
    measureFilter,
    measureMode,
    hoveredMeasurementId,
    isSectionViewActive,
    committedSectionCuts,
    measurements,
  } = graphics.getSnapshot().context;
  return {
    isMeasureActive,
    isBrepTablePreviewing,
    measureMessage,
    measureActiveCandidateId,
    measureCandidates,
    measurePreviewDistance,
    currentMeasurementStart,
    currentMeasurementAnchor,
    currentMeasurementPoseRevision,
    measureChosenCandidateId,
    measureLockedTargetId,
    measureFilter,
    measureMode,
    hoveredMeasurementId,
    isSectionViewActive,
    committedSectionCuts,
    measurements,
  };
};

/**
 * The pose revision graphics folds when a pose episode begins and rests; it keys work that a pose does not change
 * within an episode, such as which meshes are visible.
 */
const selectEpisodePoseRevision = (graphics: GraphicsActorRef): number => graphics.getSnapshot().context.poseRevision;

/** Whether parts are moving now (playback or a drag), when a pick would describe a pose already gone. */
const selectPoseMoving = (kinematics: KinematicsRef): boolean =>
  selectKinematicsPoseMoving(kinematics.getSnapshot().context);

/** What Measure says when a pick lands while parts move. */
const movingMeasureMessage = 'Measuring waits while parts move. Pause playback or release the part to measure.';

/** What Measure says while a parameter's preview is on screen, which is no build to measure. */
const previewMeasureMessage = 'Measuring waits until the change on screen is built.';

/** The kinematics actor's pose revision now: the pose a picked point stands at, which a measurement is stamped with. */
const selectPoseRevision = (kinematics: KinematicsRef): number => kinematics.getSnapshot().context.revision;

/** Whether a unit stands as built (every joint coordinate zero), read where a commit runs. */
const selectUnitAsBuilt = (kinematics: KinematicsRef, unitId: string): boolean =>
  Object.values(getKinematicsUnitState(kinematics.getSnapshot().context, unitId).coordinates).every(
    (value) => value === 0,
  );

/** The status a target list shows while it waits on a feature graph. */
const catalogPreparingMessage = 'Preparing measurement features…';

/** How many targets one page of the target list adds. */
const catalogPageSize = 100;

/** Gives the main thread back between slices of the target list scan, so input and frames run meanwhile. */
const nextTask = async (): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
};

/**
 * Settles once any of the waits has, however it ends: a press takes its snapshot again at each step of progress, as
 * the target under it may be ready long before a large mesh elsewhere in the scene is.
 *
 * @param waits - The work to wait on.
 * @returns A promise that never rejects.
 */
const settleAny = async (waits: ReadonlyArray<Promise<unknown>>): Promise<void> => {
  await Promise.race(
    waits.map(async (wait) =>
      wait.then(
        () => undefined,
        () => undefined,
      ),
    ),
  );
};

/**
 * Measure's session for one surface: the session machine and the two DOM adapters it invokes.
 *
 * @param props - The adapters, built around the tool's surface, actors and host functions.
 * @returns Nothing: the session renders nothing itself.
 */
function MeasureSession({ adapters }: Readonly<{ adapters: MeasureToolAdapters }>): ReactNode {
  const logic = useMemo(
    () =>
      measureSessionMachine.provide({
        actors: {
          follower: adapters.follower,
          pointer: adapters.pointer,
          exact: adapters.exact,
          catalog: adapters.catalog,
        },
      }),
    [adapters],
  );
  useActorRef(logic);
  return null;
}

export function MeasureTool(): React.JSX.Element {
  const { camera, gl, scene, invalidate, get: getRootState } = useThree();
  // Recorded debt (react-policy 5.5): a subscription behind a helper the counter cannot see.
  useEffect(() => subscribeToMatcapLoad(invalidate), [invalidate]);
  const events = useThree((state) => state.events) as EventManager<HTMLElement>;
  // R3F binds pointer events to `eventSource` (the viewer region div), which covers the canvas.
  // Listening on `gl.domElement` would never fire; `adapters/controls-adapter.ts` (`followSurface`)
  // resolves the surface in the same order.
  const pointerTarget: HTMLElement = events.connected ?? gl.domElement;
  const graphicsActor = useGraphics();
  const measureExact = useExactMeasurement();
  const renderFrame = useRenderFrame();
  const geometryKey = useGraphicsSelector(selectMeasuredGeometryKey);
  const modelInteractionUnitId = useGraphicsSelector((state) => state.context.modelInteractionUnitId);
  const manifest = useModelInteractionSelector((state) =>
    modelInteractionUnitId ? getModelInteractionUnitState(state.context, modelInteractionUnitId).manifest : undefined,
  );
  const pickableMeshesVersion = useGraphicsSelector((state) => state.context.pickableMeshesVersion);
  const modelDisplayRevision = useModelInteractionSelector((state) => state.context.displayRevision);
  // Read when the cache is consulted, so a playing clip does not re-render the tool every frame.
  const kinematicsRef = useKinematicsRef();
  const measurements = useGraphicsSelector((state) => state.context.measurements);
  const currentStart = useGraphicsSelector((state) => state.context.currentMeasurementStart);
  const snapDistance = useGraphicsSelector((state) => state.context.measureSnapDistance);
  const measureMode = useGraphicsSelector((state) => state.context.measureMode);
  const measureSnapEnabled = useGraphicsSelector((state) => state.context.measureSnapEnabled);
  const measureFilter = useGraphicsSelector((state) => state.context.measureFilter);
  const measureOperation = useGraphicsSelector((state) => state.context.measureOperation);
  const measureFrame = useGraphicsSelector((state) => state.context.measureFrame);
  const explicitCandidateId = useGraphicsSelector((state) => state.context.measureChosenCandidateId);
  const lockedTargetId = useGraphicsSelector((state) => state.context.measureLockedTargetId);
  const metersPerDisplayUnit = useGraphicsSelector((state) => state.context.displayUnits.length.metersPerUnit);
  const lengthSymbol = useGraphicsSelector((state) => state.context.displayUnits.length.symbol);
  const hoveredMeasurementId = useGraphicsSelector((state) => state.context.hoveredMeasurementId);
  const isMeasureActive = useGraphicsSelector((state) => state.context.isMeasureActive);

  const [{ hoveredSnapPoints, activeSnapPoint, mousePosition }, dispatchHoverState] = useReducer(measureHoverReducer, {
    hoveredSnapPoints: [],
    activeSnapPoint: undefined,
    mousePosition: undefined,
  });
  // The hover last dispatched: an unchanged one dispatches nothing, so a cut step under a resting pointer renders
  // nothing.
  const hoverRef = useRef(noMeasureHover);

  const currentStartRef = useRef(currentStart);
  const chosenCandidateIdRef = useRef(explicitCandidateId);
  const lockedTargetIdRef = useRef(lockedTargetId);
  const candidateReferences = useRef(new Map<string, { target: MeasurementTarget; mesh: MeasurementCarrier }>());
  const catalogReferences = useRef(new Map<string, { target: MeasurementTarget; mesh: MeasurementCarrier }>());
  const selectedTargetRef = useRef<{ target: MeasurementTarget; mesh: MeasurementCarrier } | undefined>(undefined);
  /** Drops the hint that a pick waits on moving parts, and leaves any other message alone. */
  const clearMovingMessage = useCallback((): void => {
    if (selectGraphicsContext(graphicsActor).measureMessage === movingMeasureMessage) {
      graphicsActor.send({ type: 'setMeasureMessage' });
    }
  }, [graphicsActor]);
  const describeTarget = useCallback(
    (target: MeasurementTarget, mesh: THREE.Object3D): string => {
      return describeMeasurementTarget(target, mesh as MeasurementCarrier, manifest);
    },
    [manifest],
  );
  /** Failures per surface, so an unrelated graph cannot cancel a waiting press. */
  const pointerGraphFailuresRef = useRef(new WeakMap<THREE.Object3D, number>());
  const catalogVersionRef = useRef(0);
  const catalogScanRef = useRef<
    | {
        meshes: MeasurementCarrier[];
        meshIndex: number;
        graph?: MeshFeatureGraph;
        featureIndex: number;
        targets: MeasurementTarget[];
        targetIndex: number;
        catalog: Map<string, { target: MeasurementTarget; mesh: MeasurementCarrier }>;
      }
    | undefined
  >(undefined);
  // What the target list was last taken from, and the geometry the tool last measured on, as the follower reported.
  const catalogSourceRef = useRef<string | undefined>(undefined);
  const presentedGeometryRef = useRef<string | undefined>(undefined);
  const raycasterRef = useRef(new THREE.Raycaster());
  const mouseRef = useRef(new THREE.Vector2());
  // The tool's own work, as last rendered, for the measure session's adapters to call.
  const hostRef = useRef<MeasureToolHost | undefined>(undefined);
  const inputOwnerRef = useRef<symbol | undefined>(undefined);
  const adapters = useMemo(
    () =>
      createMeasureToolAdapters({
        surface: pointerTarget,
        get: getRootState,
        graphics: graphicsActor,
        kinematics: kinematicsRef,
        host: hostRef,
        inputOwner: inputOwnerRef,
      }),
    [getRootState, graphicsActor, kinematicsRef, pointerTarget],
  );
  // The adapters as last rendered: a graph that lands after they were rebuilt around a new surface re-hovers through
  // the current ones, whose session holds the resting pointer.
  const adaptersRef = useRef(adapters);
  // Each mesh's feature graph request from a pointer, while it is in flight.
  const pointerGraphPendingRef = useRef(new WeakMap<THREE.Object3D, Promise<void>>());
  const graphSource = useMemo(
    () => ({
      geometryKey,
      isMeasureActive,
      modelDisplayRevision,
      pickableMeshesVersion,
    }),
    [geometryKey, isMeasureActive, modelDisplayRevision, pickableMeshesVersion],
  );
  const graphSourceRef = useRef<typeof graphSource | undefined>(undefined);
  const graphClientRef = useRef<MeasurementFeatureWorkerClient | undefined>(undefined);
  const graphClient = useCallback(() => {
    graphClientRef.current ??= createMeasurementFeatureWorkerClient();
    return graphClientRef.current;
  }, []);
  /** Prepares the features of an object: a mesh's in the worker, a table's from its records in slices. */
  const prepareGraph = useCallback(
    async (surface: MeasurementCarrier): Promise<MeshFeatureGraph | undefined> =>
      getMeasurementSource(surface)?.prepare(surface) ?? graphClient().prepare(surface as THREE.Mesh),
    [graphClient],
  );
  /**
   * Has the graph of the mesh under a waiting press built next, ahead of the meshes a hover queued before it.
   *
   * @param snapshot - The press's pointer snapshot.
   */
  const prioritizePressSurface = useCallback((snapshot: MeasurePointerSnapshot): void => {
    const { pendingSurface } = snapshot;
    if (pendingSurface) {
      const source = getMeasurementSource(pendingSurface);
      if (source) {
        source.prioritize(pendingSurface);
      } else {
        graphClientRef.current?.prioritize(pendingSurface as THREE.Mesh);
      }
    }
  }, []);
  useEffect(() => {
    graphSourceRef.current = graphSource;
    return () => {
      if (graphSourceRef.current === graphSource) {
        graphSourceRef.current = undefined;
      }
      graphClientRef.current?.dispose();
      graphClientRef.current = undefined;
      pointerGraphPendingRef.current = new WeakMap();
    };
  }, [graphSource]);
  // A pick that waited on a tree still building in the worker asks again from the last pointer once it lands.
  const replayArmedRef = useRef(false);
  const replayWhenReady = useCallback((pick: Pick<MeshPick, 'whenReady'>): void => {
    if (!pick.whenReady || replayArmedRef.current) {
      return;
    }
    replayArmedRef.current = true;
    const { whenReady } = pick;
    // async-iife: bootstrap -- A pointer snapshot cannot await a tree building in the worker.
    void (async () => {
      await whenReady;
      replayArmedRef.current = false;
      adaptersRef.current.rehover();
    })();
  }, []);

  // Cache mesh list to avoid expensive scene.traverse() on every mouse event.
  // Invalidated when geometry, component display or a kinematic pose changes: a pose moves meshes, and the
  // snap points cached under them hold world positions.
  const cachedMeshesRef = useRef<THREE.Mesh[]>([]);
  const cachedLinesRef = useRef<MeasurementCarrier[]>([]);
  const cachedMeshKeyRef = useRef<string | undefined>(undefined);
  // Keep scene ref in sync for getCachedMeshes (stable callback reference)
  const sceneRef = useRef(scene);
  const cameraRef = useRef(camera);
  const geometryKeyRef = useRef(geometryKey);
  const pickableMeshesVersionRef = useRef(pickableMeshesVersion);
  const modelDisplayRevisionRef = useRef(modelDisplayRevision);
  const graphicsActorRef = useRef(graphicsActor);
  useLayoutEffect(() => {
    adaptersRef.current = adapters;
    currentStartRef.current = currentStart;
    chosenCandidateIdRef.current = explicitCandidateId;
    lockedTargetIdRef.current = lockedTargetId;
    sceneRef.current = scene;
    cameraRef.current = camera;
    geometryKeyRef.current = geometryKey;
    pickableMeshesVersionRef.current = pickableMeshesVersion;
    modelDisplayRevisionRef.current = modelDisplayRevision;
    graphicsActorRef.current = graphicsActor;
  }, [
    adapters,
    camera,
    currentStart,
    explicitCandidateId,
    geometryKey,
    graphicsActor,
    lockedTargetId,
    modelDisplayRevision,
    pickableMeshesVersion,
    scene,
  ]);

  const getCachedMeshes = useCallback((): THREE.Mesh[] => {
    const poseRevision = selectEpisodePoseRevision(graphicsActorRef.current);
    const currentKey = `${geometryKeyRef.current}:${pickableMeshesVersionRef.current}:${modelDisplayRevisionRef.current}:${poseRevision}:${cameraRef.current.layers.mask}`;
    if (currentKey === cachedMeshKeyRef.current) {
      return cachedMeshesRef.current;
    }

    const meshes: THREE.Mesh[] = [];
    const lines: MeasurementCarrier[] = [];
    sceneRef.current.traverseVisible((object) => {
      if (
        !getGltfOccurrenceLayers(object).test(cameraRef.current.layers) ||
        hasSceneTagInHierarchy(object, measurementPickBlockingSceneTags)
      ) {
        return;
      }
      if (
        object instanceof THREE.Mesh &&
        object.visible &&
        // Fat edge lines are meshes to the renderer, not surfaces: as one, they occlude every edge target and stop
        // the target catalog at a mesh with no feature graph.
        !isFatLineMesh(object) &&
        object.userData['measurementFeatures']?.kind !== 'line'
      ) {
        meshes.push(object as THREE.Mesh);
      } else if (
        (object.userData['measurementFeatures']?.kind === 'line' || getMeasurementSource(object)) &&
        object.userData['fatLineSource'] !== true &&
        'geometry' in object &&
        object.geometry instanceof THREE.BufferGeometry
      ) {
        lines.push(object as MeasurementCarrier);
      }
    });
    cachedMeshesRef.current = meshes;
    cachedLinesRef.current = lines;
    cachedMeshKeyRef.current = currentKey;
    return meshes;
  }, []);
  const getCachedLines = useCallback(() => {
    getCachedMeshes();
    return cachedLinesRef.current;
  }, [getCachedMeshes]);
  /** Requests a mesh's feature graph for the pointer; settles once that request has, however it ends. */
  const requestPointerGraph = useCallback(
    async (surface: MeasurementCarrier, presentedKey: string | undefined): Promise<void> => {
      if (graphSourceRef.current !== graphSource) {
        return;
      }
      const pending = pointerGraphPendingRef.current;
      const inFlight = pending.get(surface);
      if (inFlight) {
        return inFlight;
      }
      const request = (async (): Promise<void> => {
        try {
          const ready = await prepareGraph(surface);
          if (graphSourceRef.current !== graphSource) {
            return;
          }
          if (
            ready &&
            selectGraphicsContext(graphicsActor).measureMessage ===
              'Measurement features could not be prepared. Move the pointer to retry.'
          ) {
            graphicsActor.send({ type: 'setMeasureMessage' });
          }
          if (ready && presentedKey === geometryKeyRef.current) {
            adaptersRef.current.rehover();
          }
        } catch {
          if (graphSourceRef.current !== graphSource) {
            return;
          }
          const failures = pointerGraphFailuresRef.current;
          failures.set(surface, (failures.get(surface) ?? 0) + 1);
          const context = selectGraphicsContext(graphicsActor);
          if (
            presentedKey === geometryKeyRef.current &&
            context.isMeasureActive &&
            context.measureMessage !== 'Measurement features could not be prepared. Move the pointer to retry.'
          ) {
            graphicsActor.send({
              type: 'setMeasureMessage',
              message: 'Measurement features could not be prepared. Move the pointer to retry.',
            });
          }
        } finally {
          pending.delete(surface);
        }
      })();
      pending.set(surface, request);
      return request;
    },
    [graphSource, graphicsActor, prepareGraph],
  );

  const updatePointerSnapshot = useCallback(
    ({ clientX, clientY }: MeasurePointerCoordinates, coarsePointer = false): MeasurePointerSnapshot => {
      const rect = gl.domElement.getBoundingClientRect();
      mouseRef.current.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      mouseRef.current.y = -((clientY - rect.top) / rect.height) * 2 + 1;

      setRaycasterFromCamera(raycasterRef.current, mouseRef.current, camera);

      // Read here, not selected: a section drag step must not re-render the tool or reset its pointer coalescer.
      const clipping = resolveSectionViewRaycastClip(selectGraphicsContext(graphicsActor), renderFrame);
      /* Caps stop the pointer's ray too, so a point can be placed on a cut face. */
      const firstPick = pickFirst({
        raycaster: raycasterRef.current,
        meshes: getCachedMeshes(),
        features: getCachedLines(),
        clipping,
        caps: true,
      });
      replayWhenReady(firstPick);
      const firstIntersection = firstPick.hit;
      const preparing: Array<Promise<unknown>> = firstPick.whenReady ? [firstPick.whenReady] : [];

      const nextCandidates = new Map<string, { target: MeasurementTarget; mesh: MeasurementCarrier }>();
      const isKept = createRaycastClipTest(clipping);
      for (const mesh of measureSnapEnabled ? [...getCachedMeshes(), ...getCachedLines()] : []) {
        const isVisible = (
          world: THREE.Vector3,
          feature: MeasurementTarget['feature'],
          kind: MeasurementTarget['kind'],
        ): boolean => {
          const supportPoints =
            kind === 'center' || kind === 'centroid' || kind === 'body'
              ? featureSupports(feature, world, { object: mesh, camera })
              : [world];
          return supportPoints.some((support) => {
            if (isKept && !isKept(support)) {
              return false;
            }
            const projected = support.clone().project(camera);
            if (projected.z < -1 || projected.z > 1) {
              return false;
            }
            setRaycasterFromCamera(raycasterRef.current, new THREE.Vector2(projected.x, projected.y), camera);
            const visiblePick = pickFirst({
              raycaster: raycasterRef.current,
              farthest: raycasterRef.current.ray.origin.distanceTo(support),
              meshes: getCachedMeshes(),
              features: getCachedLines(),
              clipping,
              caps: true,
            });
            replayWhenReady(visiblePick);
            if (visiblePick.whenReady) {
              preparing.push(visiblePick.whenReady);
            }
            return isSupportVisible(visiblePick, raycasterRef.current.ray, support);
          });
        };
        const graph = getMeasurementGraph(mesh);
        if (!graph) {
          // Pointer snapshots cannot await an off-thread graph; a press waits on it instead (`whenReady`).
          preparing.push(requestPointerGraph(mesh, geometryKeyRef.current));
          continue;
        }
        const targets = findMeasurementTargets(graph, {
          mesh,
          camera,
          canvas: gl.domElement,
          mousePos: mouseRef.current,
          snapDistancePx: coarsePointer ? Math.max(18, snapDistance) : snapDistance,
          activeId:
            hoverRef.current.activeSnapPoint?.sourceMesh === mesh
              ? hoverRef.current.activeSnapPoint.id.split(':').slice(1).join(':')
              : undefined,
          filter: measureMode === 'point' ? 'point' : measureFilter,
          isKept: isKept ?? undefined,
          surfaceHit: firstIntersection?.object === mesh ? firstIntersection.point : undefined,
          faceIndex: firstIntersection?.object === mesh ? firstIntersection.faceIndex : undefined,
          capBodyFaceIndex: firstIntersection?.object === mesh ? firstPick.cap?.bodyFaceIndex : undefined,
          isVisible,
        });
        for (const target of targets) {
          const id = `${mesh.uuid}:${target.id}`;
          nextCandidates.set(id, { target: { ...target, id }, mesh });
        }
      }
      const allSnapPoints = [...nextCandidates.values()]
        .map(({ target }) => target)
        .toSorted((a, b) => {
          if (Math.abs(a.distancePx - b.distancePx) > 2) {
            return a.distancePx - b.distancePx;
          }
          const priority = {
            endpoint: 0,
            center: 1,
            midpoint: 2,
            edge: 3,
            nearest: 4,
            surface: 5,
            centroid: 6,
            face: 7,
            body: 8,
          };
          return priority[a.kind] - priority[b.kind] || preferKernelEdge(a, b) || a.id.localeCompare(b.id);
        })
        .slice(0, 5);
      candidateReferences.current = new Map([...catalogReferences.current, ...nextCandidates]);
      const preferredId = lockedTargetIdRef.current ?? chosenCandidateIdRef.current;
      const closest = candidateReferences.current.get(preferredId ?? '')?.target ?? allSnapPoints[0];
      const candidateSummaries = [...candidateReferences.current.values()].map(({ target, mesh }) => ({
        id: target.id,
        label: describeTarget(target, mesh),
      }));
      const graphicsContext = selectGraphicsContext(graphicsActor);
      if (
        graphicsContext.measureActiveCandidateId !== closest?.id ||
        graphicsContext.measureCandidates.length !== candidateSummaries.length ||
        candidateSummaries.some((candidate, index) => candidate.id !== graphicsContext.measureCandidates[index]?.id)
      ) {
        graphicsActor.send({ type: 'setMeasureCandidates', candidates: candidateSummaries, activeId: closest?.id });
      }
      const hover = {
        hoveredSnapPoints: allSnapPoints,
        activeSnapPoint: closest,
        mousePosition:
          closest?.position ?? (measureMode === 'point' || !measureSnapEnabled ? firstIntersection?.point : undefined),
      };
      if (!isSameMeasureHover(hoverRef.current, hover)) {
        hoverRef.current = hover;
        dispatchHoverState({ type: 'set', ...hover });
      }
      // Parts have stopped: the hint that a pick waits on them no longer applies.
      if (!selectPoseMoving(kinematicsRef)) {
        clearMovingMessage();
      }
      let previewDistance: number | undefined;
      const { currentMeasurementPoseRevision } = selectGraphicsContext(graphicsActor);
      if (
        currentStartRef.current &&
        currentMeasurementPoseRevision === selectPoseRevision(kinematicsRef) &&
        hover.mousePosition &&
        (measureMode === 'point' || measureOperation === 'point-distance')
      ) {
        const pointMeters = fromThreeRenderPoint({ renderFrame, point: hover.mousePosition });
        previewDistance = new THREE.Vector3(...currentStartRef.current).distanceTo(new THREE.Vector3(...pointMeters));
      }
      if (selectGraphicsContext(graphicsActor).measurePreviewDistance !== previewDistance) {
        graphicsActor.send({ type: 'setMeasurePreviewDistance', distance: previewDistance });
      }
      invalidate();

      const hitObject = firstIntersection?.object as MeasurementCarrier | undefined;
      const pendingSurface = hitObject && !getMeasurementGraph(hitObject) ? hitObject : undefined;
      const surfacePreparing = pendingSurface ? pointerGraphPendingRef.current.get(pendingSurface) : undefined;
      return {
        hasTarget: Boolean(firstIntersection) && (measureMode === 'point' || !measureSnapEnabled),
        hasActiveSnapTarget: Boolean(closest),
        point:
          closest?.position ?? (measureMode === 'point' || !measureSnapEnabled ? firstIntersection?.point : undefined),
        target: closest,
        whenReady: surfacePreparing ?? (preparing.length > 0 ? settleAny(preparing) : undefined),
        pendingSurface,
      };
    },
    [
      camera,
      clearMovingMessage,
      describeTarget,
      getCachedLines,
      getCachedMeshes,
      requestPointerGraph,
      gl.domElement,
      graphicsActor,
      invalidate,
      kinematicsRef,
      measureFilter,
      measureMode,
      measureSnapEnabled,
      renderFrame,
      replayWhenReady,
      snapDistance,
    ],
  );
  /** Two bodies' distance: from the records of the table on screen, or else from the host's CAD source. */
  const measureBodies = useMemo((): ExactOccurrenceDistance => {
    const carrierOf = (componentId: string): MeasurementCarrier | undefined =>
      getCachedLines().find(
        (object) => getMeasurementSource(object) && object.userData['measurementFeatures']?.componentId === componentId,
      );
    const fromTable = async (
      carriers: readonly [MeasurementCarrier, MeasurementCarrier],
      signal?: AbortSignal,
    ): Promise<ExactOccurrenceDistanceResult> => {
      const measured = await getMeasurementSource(carriers[0])!.measureBodies(...carriers, signal);
      if (!measured) {
        return { status: 'unavailable', reason: 'The table on screen has no distance between these bodies.' };
      }
      const [start, end] = measured.witnesses.map((point): [number, number, number] => [
        ...fromThreeRenderPoint({ renderFrame, point }),
      ]) as [[number, number, number], [number, number, number]];
      return {
        status: 'cad-geometry',
        distanceMeters: measured.value * renderFrame.metersPerRenderUnit,
        // eslint-disable-next-line @typescript-eslint/naming-convention -- The answer's own field names.
        pointAMeters: start,
        // eslint-disable-next-line @typescript-eslint/naming-convention -- The answer's own field names.
        pointBMeters: end,
        source: 'brep-table',
        evidenceDetails: tableEvidence(measured.error * renderFrame.metersPerRenderUnit),
      };
    };
    return async (request) => {
      const [first, second] = [carrierOf(request.occurrenceA), carrierOf(request.occurrenceB)];
      if (first && second) {
        return fromTable([first, second], request.signal);
      }
      return measureExact
        ? measureExact(request)
        : { status: 'unavailable', reason: 'No verified CAD occurrence mapping is available.' };
    };
  }, [getCachedLines, measureExact, renderFrame]);
  const commitTarget = useCallback(
    (snapshot: MeasurePointerSnapshot): MeasureCommitOutcome | undefined => {
      const { point } = snapshot;
      if (!point) {
        return undefined;
      }
      // Measuring waits while parts move (playback or a drag): a pick would describe a pose already gone.
      if (selectPoseMoving(kinematicsRef)) {
        graphicsActor.send({ type: 'setMeasureMessage', message: movingMeasureMessage });
        return {};
      }
      clearMovingMessage();
      // Any commit that places a point replaces a running exact query: the session cancels it on `committed`.
      const pointMeters = [...fromThreeRenderPoint({ renderFrame, point })] as [number, number, number];
      const { target } = snapshot;
      const [tableSurface] = measurementSurfacesOf(getCachedLines());
      const surfaceQuality = tableSurface ? 'cad' : 'mesh';
      const source = target ? candidateReferences.current.get(target.id) : undefined;
      const anchor: MeasurementAnchor = {
        point: pointMeters,
        localPoint: target ? [target.localPosition.x, target.localPosition.y, target.localPosition.z] : undefined,
        geometryKey,
        occurrenceId: target?.occurrenceId ?? source?.mesh.uuid,
        featureId: target?.featureId,
        featureKind: target?.feature.kind ?? 'point',
        label: target?.label ?? 'Surface point',
        quality: target?.evidence ?? surfaceQuality,
      };
      const basisMesh = selectedTargetRef.current?.mesh ?? source?.mesh;
      const frameOrigin = fromThreeRenderPoint({ renderFrame, point: new THREE.Vector3() });
      const frameBasis =
        measureFrame === 'selected-local' && basisMesh
          ? ([0, 1, 2].map((axis) => {
              basisMesh.updateWorldMatrix(true, false);
              const worldAxis = new THREE.Vector3().setFromMatrixColumn(basisMesh.matrixWorld, axis).normalize();
              const endpoint = fromThreeRenderPoint({ renderFrame, point: worldAxis });
              const physical = new THREE.Vector3(
                endpoint[0] - frameOrigin[0],
                endpoint[1] - frameOrigin[1],
                endpoint[2] - frameOrigin[2],
              ).normalize();
              return [physical.x, physical.y, physical.z] as [number, number, number];
            }) as MeasurementRecord['frameBasis'])
          : undefined;
      const fitDetails = [selectedTargetRef.current?.target, target].flatMap((candidate) =>
        candidate?.feature.kind === 'circle' && candidate.evidence === 'fitted'
          ? [
              {
                max: candidate.feature.maxResidual,
                rms: candidate.feature.rmsResidual,
                coverage: candidate.feature.angularCoverage,
              },
            ]
          : [],
      );
      const fitEvidence =
        fitDetails.length > 0
          ? `Maximum sampled-vertex residual ${(Math.max(...fitDetails.map((fit) => fit.max)) * renderFrame.metersPerRenderUnit).toPrecision(4)} m; sampled-vertex RMS ${(Math.max(...fitDetails.map((fit) => fit.rms)) * renderFrame.metersPerRenderUnit).toPrecision(4)} m; angular coverage ${((Math.min(...fitDetails.map((fit) => fit.coverage)) * 180) / Math.PI).toFixed(1)}°. Source deviation bound unknown.`
          : 'Fitted to the rendered boundary; source deviation bound unknown.';
      // oxlint-disable-next-line eslint/max-params -- A record keeps the operation, quality, witnesses and two source anchors together.
      const createRecord = (
        value: number,
        operation: MeasurementRecord['operation'],
        quality: MeasurementRecord['quality'],
        start: [number, number, number],
        end: [number, number, number],
        first?: MeasurementAnchor,
        second?: MeasurementAnchor,
        measured?: Pick<FeatureMeasurement, 'error' | 'operation'>,
      ): Omit<MeasurementRecord, 'id' | 'isPinned'> => ({
        frameId: frameBasis ? `feature:${(first ?? anchor).occurrenceId ?? 'local'}` : 'tau:root',
        frameBasis,
        startPoint: start,
        endPoint: end,
        distance: value,
        operation,
        quality,
        evidenceDetails:
          quality === 'cad'
            ? tableSurface
              ? tableEvidence(
                  measured?.operation === 'angle'
                    ? (measured.error ?? 0)
                    : (measured?.error ?? 2 * tableSurface.pointError()) * renderFrame.metersPerRenderUnit,
                  measured?.operation === 'angle',
                )
              : 'AP242 whole-shape minimum; unsigned, no interference classification; numerical tolerance not provided.'
            : quality === 'fitted'
              ? fitEvidence
              : 'Calculated from the rendered mesh; source deviation bound unknown.',
        anchors: [first ?? anchor, second],
        geometryKey,
        poseRevision: selectPoseRevision(kinematicsRef),
        status: 'current',
      });
      if (!currentStartRef.current) {
        if (measureFrame === 'selected-local' && !source) {
          graphicsActor.send({ type: 'setMeasureMessage', message: 'Select a feature to use its local frame.' });
          return {};
        }
        if (
          measureMode === 'auto' &&
          source &&
          ['point-distance', 'edge-length', 'radius', 'diameter', 'extent-x', 'extent-y', 'extent-z'].includes(
            measureOperation,
          )
        ) {
          source.mesh.updateWorldMatrix(true, false);
          const localAxes: [THREE.Vector3, THREE.Vector3, THREE.Vector3] | undefined =
            measureFrame === 'selected-local'
              ? ([0, 1, 2].map((axis) =>
                  new THREE.Vector3().setFromMatrixColumn(source.mesh.matrixWorld, axis).normalize(),
                ) as [THREE.Vector3, THREE.Vector3, THREE.Vector3])
              : undefined;
          const featureTarget: MeasurementTarget =
            source.target.feature.kind === 'edge' && source.target.kind === 'midpoint'
              ? { ...source.target, kind: 'edge' }
              : source.target;
          const available = measureFeature(featureTarget, source.mesh, localAxes);
          const operation =
            measureOperation === 'edge-length'
              ? 'length'
              : measureOperation.startsWith('extent-')
                ? 'extent'
                : measureOperation;
          const result =
            available.find(
              (candidate) =>
                candidate.operation === operation &&
                (!measureOperation.startsWith('extent-') ||
                  candidate.label.toLowerCase().startsWith(measureOperation.slice(-1))),
            ) ??
            (measureOperation === 'point-distance'
              ? available.find((candidate) => candidate.operation === 'length' || candidate.operation === 'diameter')
              : undefined);
          if (result) {
            graphicsActor.send({ type: 'setMeasureMessage' });
            const witnessStart = result.witnesses[0] ?? point;
            const witnessEnd = result.witnesses.at(-1) ?? point;
            graphicsActor.send({
              type: 'completeFeatureMeasurement',
              record: createRecord(
                result.value * renderFrame.metersPerRenderUnit,
                result.operation === 'length'
                  ? 'edge-length'
                  : result.operation === 'extent'
                    ? (`extent-${result.label[0]!.toLowerCase()}` as MeasurementRecord['operation'])
                    : (result.operation as MeasurementRecord['operation']),
                result.evidence,
                [...fromThreeRenderPoint({ renderFrame, point: witnessStart })],
                [...fromThreeRenderPoint({ renderFrame, point: witnessEnd })],
                undefined,
                undefined,
                result,
              ),
            });
            return {};
          }
          if (measureOperation !== 'point-distance') {
            graphicsActor.send({
              type: 'setMeasureMessage',
              message: `${measureOperation} is unavailable for ${anchor.label}. Choose another target or operation.`,
            });
            return {};
          }
        }
        selectedTargetRef.current = source;
        graphicsActor.send({
          type: 'startMeasurement',
          payload: pointMeters,
          anchor,
          poseRevision: selectPoseRevision(kinematicsRef),
        });
        return {};
      }
      const { currentMeasurementAnchor: firstAnchor, currentMeasurementPoseRevision: firstPose } =
        selectGraphicsContext(graphicsActor);
      // Two points picked at different poses (parts moved between the clicks) measure nothing that ever stood.
      if (firstAnchor?.geometryKey !== geometryKey || firstPose !== selectPoseRevision(kinematicsRef)) {
        graphicsActor.send({ type: 'cancelCurrentMeasurement' });
        return {};
      }
      const first = selectedTargetRef.current?.target;
      if (
        measureOperation === 'minimum-distance' &&
        first?.feature.kind === 'body' &&
        source?.target.feature.kind === 'body'
      ) {
        const pose = selectPoseRevision(kinematicsRef);
        const componentA = (
          selectedTargetRef.current?.mesh.userData['measurementFeatures'] as { componentId?: string } | undefined
        )?.componentId;
        const componentB = (source.mesh.userData['measurementFeatures'] as { componentId?: string } | undefined)
          ?.componentId;
        const isWholePrimitive = (
          componentId: string | undefined,
          selected: typeof selectedTargetRef.current,
        ): boolean => {
          if (!componentId || !selected) {
            return false;
          }
          let count = 0;
          scene.traverse((object) => {
            const metadata = object.userData['measurementFeatures'] as
              | { componentId?: string; kind?: string }
              | undefined;
            if (metadata?.kind === 'surface' && metadata.componentId === componentId) {
              count++;
            }
          });
          const graph = getCachedMeshMeasurementFeatures(selected.mesh as THREE.Mesh);
          return count === 1 && graph?.features.filter((feature) => feature.kind === 'body').length === 1;
        };
        // An instance of a table is its whole component, measured where the table on screen places it.
        const isTable = Boolean(getMeasurementSource(source.mesh));
        const isAnswerable = isTable
          ? componentA !== componentB
          : isWholePrimitive(componentA, selectedTargetRef.current) && isWholePrimitive(componentB, source);
        const asBuilt = isTable
          ? true
          : modelInteractionUnitId
            ? selectUnitAsBuilt(kinematicsRef, modelInteractionUnitId)
            : false;
        const id = generateMeasurementId();
        const record: MeasurementRecord = {
          ...createRecord(0, 'minimum-distance', 'cad', currentStartRef.current, pointMeters, firstAnchor, anchor),
          id,
          isPinned: false,
          poseRevision: pose,
          status:
            (isTable || measureExact) && manifest && componentA && componentB && asBuilt && isAnswerable
              ? 'pending'
              : 'unavailable',
          unavailableReason: asBuilt
            ? !(isTable || measureExact) || !manifest || !componentA || !componentB
              ? 'No verified CAD occurrence mapping is available.'
              : isAnswerable
                ? undefined
                : isTable
                  ? 'Choose two different bodies.'
                  : 'The selected body is only part of the CAD occurrence.'
            : 'Exact geometry is unavailable for a moved assembly.',
        };
        graphicsActor.send({ type: 'cancelCurrentMeasurement' });
        graphicsActor.send({ type: 'addMeasurementRecord', record });
        selectedTargetRef.current = undefined;
        if (record.status === 'unavailable' || !manifest || !componentA || !componentB) {
          return {};
        }
        return {
          exact: { id, manifest, geometryKey, occurrenceA: componentA, occurrenceB: componentB, poseRevision: pose },
        };
      }
      const pair = first && source ? measureTargetPair(first, source.target) : [];
      const wanted =
        measureOperation === 'minimum-distance'
          ? 'minimum-distance'
          : measureOperation === 'center-distance'
            ? 'center-distance'
            : measureOperation === 'plane-spacing'
              ? 'plane-spacing'
              : measureOperation === 'angle'
                ? 'angle'
                : 'distance';
      const result = pair.find((candidate) => candidate.operation === wanted);
      if (measureOperation !== 'point-distance' && !result) {
        graphicsActor.send({
          type: 'setMeasureMessage',
          message: `${measureOperation} is unavailable for these targets. Choose another target or operation.`,
        });
        return {};
      }
      const witnessStart =
        result?.witnesses[0] ?? toThreeRenderPoint({ renderFrame, pointMeters: currentStartRef.current });
      const witnessEnd = result?.witnesses[1] ?? point;
      const quality =
        result?.evidence ??
        (anchor.quality === 'fitted' || firstAnchor.quality === 'fitted' ? 'fitted' : surfaceQuality);
      graphicsActor.send({
        type: 'completeFeatureMeasurement',
        record: createRecord(
          result
            ? result.operation === 'angle'
              ? result.value
              : result.value * renderFrame.metersPerRenderUnit
            : new THREE.Vector3(...currentStartRef.current).distanceTo(new THREE.Vector3(...pointMeters)),
          measureOperation,
          quality,
          [...fromThreeRenderPoint({ renderFrame, point: witnessStart })],
          [...fromThreeRenderPoint({ renderFrame, point: witnessEnd })],
          firstAnchor,
          anchor,
          result,
        ),
      });
      graphicsActor.send({ type: 'setMeasureMessage' });
      selectedTargetRef.current = undefined;
      return {};
    },
    [
      clearMovingMessage,
      geometryKey,
      graphicsActor,
      kinematicsRef,
      manifest,
      getCachedLines,
      measureExact,
      measureFrame,
      measureMode,
      measureOperation,
      modelInteractionUnitId,
      renderFrame,
      scene,
    ],
  );

  /** Measure turned off: the candidates and the first target the tool held belong to the measuring that ended. */
  const measureClosed = useCallback((): void => {
    candidateReferences.current.clear();
    catalogReferences.current.clear();
    selectedTargetRef.current = undefined;
  }, []);

  /**
   * The follower reports the presented geometry when it starts and whenever it changes. Only a new one (including the
   * first a newly mounted tool sees) marks what was measured on another out of date and drops the measurement started.
   */
  const presentGeometry = useCallback(
    (presented: string): void => {
      if (presentedGeometryRef.current === presented) {
        return;
      }
      presentedGeometryRef.current = presented;
      graphicsActor.send({ type: 'measurementSourceChanged', geometryKey: presented });
      graphicsActor.send({ type: 'cancelCurrentMeasurement' });
      selectedTargetRef.current = undefined;
      // Use target before the next hover must not place a target of what was on screen.
      candidateReferences.current.clear();
      const { isMeasureActive: isActive, isBrepTablePreviewing, measureMessage } = selectGraphicsContext(graphicsActor);
      if (isActive && isBrepTablePreviewing) {
        graphicsActor.send({ type: 'setMeasureMessage', message: previewMeasureMessage });
      } else if (measureMessage === previewMeasureMessage) {
        graphicsActor.send({ type: 'setMeasureMessage' });
      }
    },
    [graphicsActor],
  );

  /** What a target list is taken from moved: the presented model, its display, pickable meshes, mode or filter. */
  const followCatalogSource = useCallback(
    (key: string, isActive: boolean): void => {
      const previous = catalogSourceRef.current;
      if (previous === key) {
        // A session rebuilt around a new surface reports the source it starts on, which changed nothing here. (Its first
        // presented frame still drops the list, as a new camera does.)
        return;
      }
      catalogSourceRef.current = key;
      catalogVersionRef.current++;
      catalogScanRef.current = undefined;
      if (!isActive) {
        return;
      }
      const context = selectGraphicsContext(graphicsActor);
      if (previous !== undefined && context.measureMessage === catalogPreparingMessage) {
        graphicsActor.send({ type: 'setMeasureMessage' });
      }
      if (catalogReferences.current.size === 0 && !context.measureChosenCandidateId && !context.measureLockedTargetId) {
        return;
      }
      catalogReferences.current.clear();
      candidateReferences.current.clear();
      graphicsActor.send({ type: 'setMeasureCandidates', candidates: [] });
    },
    [graphicsActor],
  );

  /**
   * Lists the targets in view, a page at a time, yielding the main thread between slices of the scan. The measure
   * session runs it as its `catalog` child and aborts `signal` when it stops it; a scan the tool's catalog version
   * moved past (the camera, pose, cuts or source changed) ends at its next slice.
   */
  const scanCatalog = useCallback(
    async ({ append, signal }: Readonly<{ append: boolean; signal: AbortSignal }>): Promise<void> => {
      if (!append || !catalogScanRef.current) {
        catalogScanRef.current = {
          meshes: [...getCachedMeshes(), ...getCachedLines()],
          meshIndex: 0,
          featureIndex: 0,
          targets: [],
          targetIndex: 0,
          catalog: new Map(),
        };
      }
      const scan = catalogScanRef.current;
      const version = catalogVersionRef.current;
      const scanContext = selectGraphicsContext(graphicsActor);
      // Read now, not from the last render: the target row changes the filter or mode and asks for the list in one
      // handler, before the tool renders again.
      const filter = scanContext.measureMode === 'point' ? 'point' : scanContext.measureFilter;
      const clipping = resolveSectionViewRaycastClip(scanContext, renderFrame);
      const isKept = createRaycastClipTest(clipping);
      const catalogRaycaster = new THREE.Raycaster();
      const cameraKeyOf = (): string =>
        `${camera.matrixWorld.elements.join(',')}:${camera.projectionMatrix.elements.join(',')}`;
      const cameraKey = cameraKeyOf();
      const pageEnd = scan.catalog.size + catalogPageSize;
      const featureBatchSize = 32;
      const isLive = (): boolean => !signal.aborted && version === catalogVersionRef.current;
      const publish = (hasMore: boolean): void => {
        catalogReferences.current = new Map(scan.catalog);
        candidateReferences.current = new Map(scan.catalog);
        const candidates = [...scan.catalog.values()].map(({ target, mesh }) => ({
          id: target.id,
          label: describeTarget(target, mesh),
        }));
        graphicsActor.send({ type: 'setMeasureCandidates', candidates, activeId: candidates[0]?.id, hasMore });
      };
      /** Prepares a mesh's graph off the main thread; `true` when the scan goes on with it. */
      const prepareCatalogGraph = async (
        surface: MeasurementCarrier,
        presentedKey: string | undefined,
      ): Promise<boolean> => {
        graphicsActor.send({ type: 'setMeasureMessage', message: catalogPreparingMessage });
        try {
          const ready = await prepareGraph(surface);
          if (!isLive() || graphSourceRef.current !== graphSource || presentedKey !== geometryKeyRef.current) {
            return false;
          }
          if (selectGraphicsContext(graphicsActor).measureMessage === catalogPreparingMessage) {
            graphicsActor.send({ type: 'setMeasureMessage' });
          }
          if (!ready) {
            publish(false);
            return false;
          }
          scan.graph = ready;
          return true;
        } catch {
          if (isLive() && graphSourceRef.current === graphSource) {
            graphicsActor.send({
              type: 'setMeasureMessage',
              message: 'Measurement features could not be prepared. Reopen the target list to retry.',
            });
            publish(false);
          }
          return false;
        }
      };
      type Slice =
        | { type: 'yield' }
        | { type: 'end' }
        | { type: 'graph'; mesh: MeasurementCarrier }
        | { type: 'wait'; ready: Promise<void> };
      /** One slice of the scan, bounded by a time and target budget. */
      const slice = (): Slice => {
        const start = performance.now();
        let checked = 0;
        while (scan.catalog.size < pageEnd && checked < 16 && performance.now() - start < 8) {
          if (scan.targetIndex >= scan.targets.length) {
            if (!scan.graph || scan.featureIndex >= scan.graph.features.length) {
              if (scan.meshIndex >= scan.meshes.length) {
                publish(false);
                return { type: 'end' };
              }
              const mesh = scan.meshes[scan.meshIndex++]!;
              scan.featureIndex = 0;
              scan.graph = getMeasurementGraph(mesh);
              if (!scan.graph) {
                return { type: 'graph', mesh };
              }
            }
            const { graph } = scan;
            const mesh = scan.meshes[scan.meshIndex - 1]!;
            scan.targets = listMeasurementTargets(
              { ...graph, features: graph.features.slice(scan.featureIndex, scan.featureIndex + featureBatchSize) },
              {
                mesh,
                camera,
                canvas: gl.domElement,
                filter,
                isKept: isKept ?? undefined,
              },
            );
            scan.featureIndex += featureBatchSize;
            scan.targetIndex = 0;
            continue;
          }
          const target = scan.targets[scan.targetIndex++]!;
          const mesh = target.sourceMesh as MeasurementCarrier;
          checked++;
          const supportPoints =
            target.kind === 'center' || target.kind === 'centroid' || target.kind === 'body'
              ? featureSupports(target.feature, target.position, { object: mesh, camera })
              : [target.position];
          let waitFor: Promise<void> | undefined;
          const visible = supportPoints.some((support) => {
            if (isKept && !isKept(support)) {
              return false;
            }
            const projected = support.clone().project(camera);
            if (projected.z < -1 || projected.z > 1) {
              return false;
            }
            setRaycasterFromCamera(catalogRaycaster, new THREE.Vector2(projected.x, projected.y), camera);
            const pick = pickFirst({
              raycaster: catalogRaycaster,
              farthest: catalogRaycaster.ray.origin.distanceTo(support),
              meshes: getCachedMeshes(),
              features: getCachedLines(),
              clipping,
              caps: true,
            });
            waitFor ??= pick.whenReady;
            return isSupportVisible(pick, catalogRaycaster.ray, support);
          });
          if (!visible && waitFor) {
            // A tree is still building in the worker: check this target again once it lands, not never.
            scan.targetIndex--;
            return { type: 'wait', ready: waitFor };
          }
          if (visible) {
            const id = `${mesh.uuid}:${target.id}`;
            scan.catalog.set(id, { target: { ...target, id }, mesh });
          }
        }
        if (scan.catalog.size >= pageEnd) {
          publish(
            scan.targetIndex < scan.targets.length ||
              (scan.graph !== undefined && scan.featureIndex < scan.graph.features.length) ||
              scan.meshIndex < scan.meshes.length,
          );
          return { type: 'end' };
        }
        return { type: 'yield' };
      };
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- Each slice yields the main thread before the next one runs.
        await nextTask();
        if (!isLive()) {
          return;
        }
        if (cameraKeyOf() !== cameraKey) {
          catalogScanRef.current = undefined;
          return;
        }
        const next = slice();
        if (next.type === 'end') {
          return;
        }
        if (next.type === 'wait') {
          // oxlint-disable-next-line no-await-in-loop -- The scan waits on the pick tree before checking the target again.
          await next.ready;
        } else if (next.type === 'graph') {
          // oxlint-disable-next-line no-await-in-loop -- The scan waits on this mesh's graph before listing its targets.
          const goesOn = await prepareCatalogGraph(next.mesh, geometryKeyRef.current);
          if (!goesOn) {
            return;
          }
        }
      }
    },
    [
      camera,
      describeTarget,
      getCachedLines,
      getCachedMeshes,
      graphSource,
      gl.domElement,
      graphicsActor,
      prepareGraph,
      renderFrame,
    ],
  );

  /** A target list scan stopped: the status it showed while it waited on a graph is no longer true. */
  const catalogStopped = useCallback((): void => {
    if (selectGraphicsContext(graphicsActor).measureMessage === catalogPreparingMessage) {
      graphicsActor.send({ type: 'setMeasureMessage' });
    }
  }, [graphicsActor]);

  /** Use target: commit the chosen candidate as a release on it would. */
  const commitChosen = useCallback((): MeasureCommitOutcome | undefined => {
    const entry = candidateReferences.current.get(selectGraphicsContext(graphicsActor).measureActiveCandidateId ?? '');
    return entry
      ? commitTarget({ hasTarget: true, hasActiveSnapTarget: true, point: entry.target.position, target: entry.target })
      : undefined;
  }, [commitTarget, graphicsActor]);

  /** The presented camera or the pose changed: the world-space targets the tool holds were taken under the old one. */
  const invalidateCandidates = useCallback((): void => {
    catalogVersionRef.current++;
    catalogScanRef.current = undefined;
    const context = selectGraphicsContext(graphicsActor);
    if (context.measureMessage === catalogPreparingMessage) {
      graphicsActor.send({ type: 'setMeasureMessage' });
    }
    if (catalogReferences.current.size === 0 && !context.measureChosenCandidateId && !context.measureLockedTargetId) {
      return;
    }
    catalogReferences.current.clear();
    candidateReferences.current.clear();
    graphicsActor.send({ type: 'setMeasureCandidates', candidates: [] });
  }, [graphicsActor]);

  // The host functions this render made, for the measure session's adapters to call from their events.
  const host: MeasureToolHost = {
    snapshot: updatePointerSnapshot,
    commit: commitTarget,
    commitChosen,
    measureExact: measureBodies,
    scanCatalog,
    catalogStopped,
    presentGeometry,
    followCatalogSource,
    measureClosed,
    clearHover: () => {
      hoverRef.current = noMeasureHover;
      dispatchHoverState({ type: 'clear' });
    },
    releaseChosenCandidate: () => {
      if (!lockedTargetIdRef.current && chosenCandidateIdRef.current) {
        chosenCandidateIdRef.current = undefined;
        graphicsActor.send({ type: 'clearMeasureChosenCandidate' });
      }
    },
    clearSelection: () => {
      selectedTargetRef.current = undefined;
    },
    prioritize: prioritizePressSurface,
    graphFailures: (surface) => pointerGraphFailuresRef.current.get(surface) ?? 0,
    renderFrame: () => renderFrame,
    currentStart: () => currentStartRef.current,
    invalidateCandidates,
    // Pausing or releasing a part may leave the pose as it was: the hint that a pick waits on motion goes now.
    motionStopped: clearMovingMessage,
    // Graphics hears only when a pose episode begins and rests. Each frame of the episode refreshes what this tool
    // offers under the pointer, and drops a first point picked at an earlier pose, so its preview never spans two
    // poses. That sends Graphics one event, and only while a first point is held.
    poseChanged: (isActive) => {
      if (!isActive) {
        return;
      }
      selectedTargetRef.current = undefined;
      const { currentMeasurementStart, currentMeasurementPoseRevision, measurements } =
        selectGraphicsContext(graphicsActor);
      const livePoseRevision = selectPoseRevision(kinematicsRef);
      if (currentMeasurementStart && currentMeasurementPoseRevision !== livePoseRevision) {
        graphicsActor.send({ type: 'cancelCurrentMeasurement' });
      }
      // Graphics learns of a pose only when an episode begins and rests. A result taken between two steps of one
      // episode would read as current until the rest, so its first stale step is reported now, once.
      if (
        measurements.some(
          (measurement) =>
            measurement.status === 'current' &&
            measurement.poseRevision !== undefined &&
            measurement.poseRevision !== livePoseRevision,
        )
      ) {
        graphicsActor.send({ type: 'poseRevisionObserved', revision: livePoseRevision });
      }
      invalidateCandidates();
    },
    // A committed cut change (S adds a cut, Delete removes one): what was measured against the old cut is stale, and
    // the session raycasts the resting pointer's snaps again.
    cutsChanged: (context) => {
      if (
        context.currentMeasurementStart ??
        context.measurements.some(
          (measurement) =>
            measurement.anchors?.length && (measurement.status === 'current' || measurement.status === 'pending'),
        )
      ) {
        graphicsActor.send({ type: 'measurementCutChanged' });
        graphicsActor.send({ type: 'cancelCurrentMeasurement' });
      }
      selectedTargetRef.current = undefined;
      const hadCatalog = catalogReferences.current.size > 0 || catalogScanRef.current !== undefined;
      catalogReferences.current.clear();
      candidateReferences.current.clear();
      catalogVersionRef.current++;
      catalogScanRef.current = undefined;
      if (hadCatalog || Boolean(context.measureLockedTargetId) || Boolean(context.measureChosenCandidateId)) {
        graphicsActor.send({ type: 'setMeasureCandidates', candidates: [] });
      }
    },
  };
  // Assigned in a layout effect, which runs before the session starts (its actor starts in a passive effect) and before
  // any pointer event reaches it.
  useLayoutEffect(() => {
    hostRef.current = host;
  });

  // The session restarts when the adapters are rebuilt around a new surface or actor: a new generation keys it afresh.
  const [session, setSession] = useState({ adapters, generation: 0 });
  if (session.adapters !== adapters) {
    setSession({ adapters, generation: session.generation + 1 });
  }

  // Choose which measurements to display: all during measure mode, otherwise only pinned
  const visibleMeasurements = (isMeasureActive ? measurements : measurements.filter((m) => m.isPinned)).filter(
    (measurement) =>
      measurement.status !== 'pending' && measurement.status !== 'unavailable' && measurement.status !== 'out-of-date',
  );
  const labeledMeasurementId = visibleMeasurements.some((measurement) => measurement.id === hoveredMeasurementId)
    ? hoveredMeasurementId
    : visibleMeasurements.at(-1)?.id;

  // Memoize currentStart Vector3 to avoid per-render allocation
  const currentStartVec3 = useMemo(
    () => (currentStart ? toThreeRenderPoint({ renderFrame, pointMeters: currentStart }) : undefined),
    [currentStart, renderFrame],
  );
  // The current hit map is maintained by pointer events; these reads intentionally project that external viewer state.
  // oxlint-disable-next-line react/refs -- Candidate identity changes also dispatch hover state or graphics machine events.
  const chosenTarget = candidateReferences.current.get(lockedTargetId ?? explicitCandidateId ?? '')?.target;
  // oxlint-disable-next-line react/refs -- Candidate identity changes also dispatch hover state or graphics machine events.
  const activeSource = candidateReferences.current.get(
    lockedTargetId ?? explicitCandidateId ?? activeSnapPoint?.id ?? '',
  );
  const displayedTargets =
    chosenTarget && !hoveredSnapPoints.some((target) => target.id === chosenTarget.id)
      ? [chosenTarget, ...hoveredSnapPoints].slice(0, 5)
      : hoveredSnapPoints;

  return (
    <group>
      <MeasureSession key={session.generation} adapters={session.adapters} />
      {isMeasureActive && activeSource ? <FeatureHighlight source={activeSource} /> : null}
      {/* Render snap point indicators */}
      {isMeasureActive
        ? displayedTargets.map((snapPoint) => {
            const key = `snap-${snapPoint.id}`;
            return (
              <SnapPointIndicator
                key={key}
                position={snapPoint.position}
                kind={snapPoint.kind}
                isActive={snapPoint.id === (lockedTargetId ?? explicitCandidateId ?? activeSnapPoint?.id)}
                camera={camera}
              />
            );
          })
        : null}

      {/* Persistent indicator for the selected start point */}
      {isMeasureActive && currentStartVec3 ? (
        <SnapPointIndicator isActive kind='endpoint' position={currentStartVec3} camera={camera} />
      ) : null}

      {/* Render preview line */}
      {isMeasureActive && currentStartVec3 && mousePosition ? (
        <MeasurementLine isPreview start={currentStartVec3} end={mousePosition} />
      ) : null}

      {/* Render completed measurements */}
      {visibleMeasurements.map((measurement) => (
        <MeasurementLine
          key={measurement.id}
          id={measurement.id}
          start={toThreeRenderPoint({
            renderFrame,
            pointMeters: measurement.startPoint,
          })}
          end={toThreeRenderPoint({
            renderFrame,
            pointMeters: measurement.endPoint,
          })}
          distance={measurement.distance}
          metersPerDisplayUnit={measurement.operation === 'angle' ? Math.PI / 180 : metersPerDisplayUnit}
          lengthSymbol={measurement.operation === 'angle' ? '°' : lengthSymbol}
          shouldShowLabel={measurement.id === labeledMeasurementId}
          isExternallyHovered={hoveredMeasurementId === measurement.id}
          isPinned={Boolean(measurement.isPinned)}
        />
      ))}
    </group>
  );
}

function FeatureHighlight({
  source,
}: Readonly<{
  source: { target: MeasurementTarget; mesh: MeasurementCarrier };
}>): React.JSX.Element | undefined {
  const { target, mesh } = source;
  const group = useMemo(() => {
    const highlighted = new THREE.Group();
    highlighted.userData = sceneTagData(sceneTag.measurementUi);
    const graph = getMeasurementGraph(mesh);
    const paths =
      target.feature.kind === 'edge' || target.feature.kind === 'circle'
        ? [target.feature]
        : target.feature.kind === 'face'
          ? (graph?.features ?? []).filter(
              (feature) =>
                target.feature.kind === 'face' &&
                target.feature.loopIds.includes(feature.id) &&
                (feature.kind === 'edge' || feature.kind === 'circle'),
            )
          : [];
    for (const path of paths) {
      if (path.kind !== 'edge' && path.kind !== 'circle') {
        continue;
      }
      const geometry = new THREE.BufferGeometry().setFromPoints(
        path.points.map((point) => point.clone().applyMatrix4(mesh.matrixWorld)),
      );
      const material = new THREE.LineBasicMaterial({
        // oxlint-disable-next-line tau-lint/no-hardcoded-color -- Viewport selection highlight follows existing measure green.
        color: 0x00_ff_00,
        depthTest: false,
        depthWrite: false,
      });
      highlighted.add(
        (path.kind === 'circle' ? !path.isArc : path.closed)
          ? new THREE.LineLoop(geometry, material)
          : new THREE.Line(geometry, material),
      );
    }
    if (target.feature.kind === 'body') {
      const helper = new THREE.Box3Helper(
        new THREE.Box3().setFromPoints(
          target.feature.points.map((point) => point.clone().applyMatrix4(mesh.matrixWorld)),
        ),
        0x00_ff_00,
      );
      highlighted.add(helper);
    }
    return highlighted;
  }, [mesh, target.feature]);
  useEffect(
    () => () => {
      group.traverse((object) => {
        if (object instanceof THREE.Line) {
          const line = object as THREE.Line;
          line.geometry.dispose();
          const materials: THREE.Material[] = Array.isArray(line.material) ? line.material : [line.material];
          for (const material of materials) {
            material.dispose();
          }
        }
      });
    },
    [group],
  );
  return <primitive object={group} />;
}

type SnapPointIndicatorProps = {
  readonly position: THREE.Vector3;
  readonly kind: MeasurementTarget['kind'];
  // Indicates hovered/selected state for color
  readonly isActive: boolean;
  readonly camera: THREE.Camera;
};

function SnapPointIndicator({ position, kind, isActive, camera }: SnapPointIndicatorProps): React.JSX.Element {
  const outerRef = useRef<THREE.Mesh>(null);
  const innerRef = useRef<THREE.Mesh>(null);

  const borderSize = isActive ? 0.05 : 0.04;
  const innerSize = isActive ? 0.04 : 0.03;
  const height = 0.05;
  const segments = kind === 'midpoint' || kind === 'edge' ? 4 : kind === 'face' || kind === 'body' ? 6 : 32;

  useFrame(() => {
    const scale = calculateScaleFromCamera(position, camera);

    // Face camera -- reuse module-scope scratch objects
    _snapDirection.subVectors(camera.position, position).normalize();
    _snapQuaternion.setFromUnitVectors(_snapUp.set(0, 1, 0), _snapDirection);

    if (outerRef.current) {
      outerRef.current.quaternion.copy(_snapQuaternion);
      outerRef.current.scale.set(scale * 500, scale * 500, scale * 500);
    }

    if (innerRef.current) {
      if (kind === 'center' || kind === 'centroid') {
        innerRef.current.quaternion.setFromUnitVectors(_snapForward, _snapDirection);
      } else {
        innerRef.current.quaternion.copy(_snapQuaternion);
      }
      innerRef.current.scale.set(scale * 500, scale * 500, scale * 500);
    }
  });

  return (
    <group renderOrder={isActive ? 10 : 0}>
      {/* Outer border (black) */}
      <mesh
        ref={outerRef}
        position={position}
        renderOrder={isActive ? 2 : 1}
        userData={sceneTagData(sceneTag.measurementUi)}
      >
        <cylinderGeometry args={[borderSize, borderSize, height, segments]} />
        <meshMatcapMaterial
          transparent
          // oxlint-disable-next-line tau-lint/no-hardcoded-color -- Three.js material color
          color='#000000'
          opacity={1}
          depthTest={false}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
      {/* Inner fill (white or green when active/hovered/selected) */}
      <mesh
        ref={innerRef}
        position={position}
        // Ensure the hover/selected indicator is rendered on top of other indicators
        renderOrder={isActive ? 2 : 1}
        userData={sceneTagData(sceneTag.measurementUi)}
      >
        {kind === 'center' || kind === 'centroid' ? (
          <torusGeometry args={[innerSize, Math.max(0.004, innerSize / 5), 8, 32]} />
        ) : (
          <cylinderGeometry args={[innerSize, innerSize, height, segments]} />
        )}
        <meshBasicMaterial
          transparent
          toneMapped={false}
          fog={false}
          // oxlint-disable-next-line tau-lint/no-hardcoded-color -- Three.js material color
          color={isActive ? '#00ff00' : '#ffffff'}
          opacity={1}
          depthTest={false}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
    </group>
  );
}

type MeasurementLineProps = {
  readonly id?: MeasurementId;
  readonly start: THREE.Vector3 | readonly [number, number, number];
  readonly end: THREE.Vector3 | readonly [number, number, number];
  readonly distance?: number;
  readonly metersPerDisplayUnit?: number;
  readonly lengthSymbol?: string;
  readonly isPreview?: boolean;
  readonly shouldShowLabel?: boolean;
  readonly isExternallyHovered?: boolean;
  readonly isPinned?: boolean;
  readonly coneHeight?: number; // Base cone height in scene units
  readonly coneRadius?: number; // Base cone radius in scene units
  readonly cylinderRadius?: number; // Base cylinder radius in scene units
  // Text sizing
  readonly textSize?: number;
  readonly textDepth?: number;
  // Label/background sizing
  readonly labelHeight?: number;
  readonly labelPadding?: number;
  readonly labelCornerRadius?: number;
  readonly labelDepth?: number;
  readonly labelCharWidth?: number;
  // Formatting and behavior
  readonly decimals?: number;
  readonly enableUnits?: boolean;
  readonly materials?:
    | {
        readonly backgroundMaterial: THREE.Material;
        readonly textMaterial: THREE.Material;
        readonly coneMaterial: THREE.Material;
      }
    | {
        readonly backgroundColor: THREE.Color;
        readonly textColor: THREE.Color;
        readonly coneColor: THREE.Color;
      };
};

function MeasurementLine({
  id,
  start,
  end,
  distance,
  metersPerDisplayUnit = 1,
  lengthSymbol = 'mm',
  isPreview = false,
  shouldShowLabel = true,
  isExternallyHovered = false,
  isPinned = false,
  coneHeight = 80,
  coneRadius = 10,
  cylinderRadius = 2,
  textSize = 40,
  textDepth = 2,
  labelHeight = 80,
  labelPadding = 50,
  labelCornerRadius = 20,
  labelDepth = 1,
  labelCharWidth = 24,
  decimals = 1,
  enableUnits = true,
  materials,
}: MeasurementLineProps): React.JSX.Element {
  const { camera } = useThree();

  // Memoize Vector3 conversion so tuples from state don't allocate per render
  const startVec = useMemo(() => (start instanceof THREE.Vector3 ? start : new THREE.Vector3(...start)), [start]);
  const endVec = useMemo(() => (end instanceof THREE.Vector3 ? end : new THREE.Vector3(...end)), [end]);

  const labelGroupRef = useRef<THREE.Group>(null);
  const lineGroupRef = useRef<THREE.Group>(null);
  const cylinderMeshRef = useRef<THREE.Mesh>(null);
  const startConeMeshRef = useRef<THREE.Mesh>(null);
  const endConeMeshRef = useRef<THREE.Mesh>(null);
  const [isLabelHovered, setIsLabelHovered] = useState(false);
  const isHovered = isLabelHovered || isExternallyHovered;
  const graphicsActor = useGraphics();

  // Matcap materials for the line, cones and label.
  // Split into base materials (created once) and hover color update (cheap, per-hover).
  const derivedMaterials = useMemo(() => {
    if (materials && 'backgroundMaterial' in materials && 'textMaterial' in materials && 'coneMaterial' in materials) {
      return {
        backgroundMaterial: materials.backgroundMaterial,
        textMaterial: materials.textMaterial,
        coneMaterial: materials.coneMaterial,
      };
    }

    const matcapTexture = matcapMaterial();

    const baseMaterial = new THREE.MeshMatcapMaterial({
      matcap: matcapTexture,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      side: THREE.DoubleSide,
      fog: false,
      toneMapped: false,
    });
    const basicMaterial = new THREE.MeshBasicMaterial({
      color: materials?.backgroundColor ?? 0xff_ff_ff, // White
      depthTest: false,
      depthWrite: false,
      transparent: true,
      side: THREE.DoubleSide,
      fog: false,
      toneMapped: false,
    });

    const backgroundMaterial = basicMaterial.clone();
    backgroundMaterial.color.set(materials?.backgroundColor ?? 0xff_ff_ff); // White

    const textMaterial = baseMaterial.clone();
    textMaterial.color.set(materials?.textColor ?? 0x00_00_00); // Black

    const coneMaterial = baseMaterial.clone();
    coneMaterial.color.set(materials?.coneColor ?? 0x00_00_00);

    return { backgroundMaterial, textMaterial, coneMaterial };
  }, [materials]);

  // Memoize pin button matcap texture to avoid per-render texture creation
  const pinMatcapTexture = useMemo(() => matcapMaterial(), []);

  // Update cone color on hover without recreating all materials
  useEffect(() => {
    if (materials && 'coneMaterial' in materials) {
      return; // Externally provided materials manage their own color
    }

    const coneColor = isHovered ? 0x00_ff_00 : materials && 'coneColor' in materials ? materials.coneColor : 0x00_00_00;
    (derivedMaterials.coneMaterial as THREE.MeshMatcapMaterial).color.set(coneColor);
  }, [isHovered, derivedMaterials, materials]);

  // Calculate label position (midpoint)
  const midpoint = useMemo(
    () => new THREE.Vector3().addVectors(startVec, endVec).multiplyScalar(0.5),
    [startVec, endVec],
  );

  // Calculate distance if not provided
  const calculatedDistance = distance ?? startVec.distanceTo(endVec);
  const distanceInDisplayUnits = calculatedDistance / metersPerDisplayUnit;
  const numericText =
    distanceInDisplayUnits !== 0 && Math.abs(distanceInDisplayUnits) < 0.5 * 10 ** -decimals
      ? distanceInDisplayUnits.toPrecision(3)
      : distanceInDisplayUnits.toFixed(decimals);
  const unitsText = enableUnits ? lengthSymbol : '';
  const labelText = `${numericText}${enableUnits ? ` ${unitsText}` : ''}`;

  // Keep a constant width box reserved for the units portion of the label background
  const unitContainerChars = 3; // Reserve width for up to 3-char units
  const backgroundCharsLength = numericText.length + (enableUnits ? 1 + unitContainerChars : 0);
  const backgroundPlaceholderText = '0'.repeat(Math.max(1, backgroundCharsLength));

  // Memoize geometries to avoid re-creating large buffers every render frame
  const textGeometry = useMemo(
    () =>
      isPreview || !shouldShowLabel
        ? undefined
        : createLabelTextGeometry({ text: labelText, size: textSize, depth: textDepth }),
    [isPreview, labelText, shouldShowLabel, textSize, textDepth],
  );

  const backgroundGeometry = useMemo(
    () =>
      isPreview || !shouldShowLabel
        ? undefined
        : createLabelBackgroundGeometry({
            // Use placeholder string sized to reserve constant-width units area
            text: backgroundPlaceholderText,
            characterWidth: labelCharWidth,
            padding: labelPadding,
            height: labelHeight,
            radius: labelCornerRadius,
            depth: labelDepth,
          }),
    [
      backgroundPlaceholderText,
      isPreview,
      shouldShowLabel,
      labelCharWidth,
      labelPadding,
      labelHeight,
      labelCornerRadius,
      labelDepth,
    ],
  );

  const backgroundOutlineGeometry = useMemo(
    () =>
      isPreview || !shouldShowLabel
        ? undefined
        : createLabelBackgroundGeometry({
            text: backgroundPlaceholderText,
            characterWidth: labelCharWidth,
            padding: labelPadding + 5,
            height: labelHeight + 10,
            radius: labelCornerRadius + 5,
            depth: labelDepth,
          }),
    [
      backgroundPlaceholderText,
      isPreview,
      shouldShowLabel,
      labelCharWidth,
      labelPadding,
      labelHeight,
      labelCornerRadius,
      labelDepth,
    ],
  );

  useEffect(
    () => () => {
      textGeometry?.dispose();
      backgroundGeometry?.dispose();
      backgroundOutlineGeometry?.dispose();
    },
    [backgroundGeometry, backgroundOutlineGeometry, textGeometry],
  );

  useEffect(
    () => () => {
      if (materials && 'backgroundMaterial' in materials) {
        return;
      }
      derivedMaterials.backgroundMaterial.dispose();
      derivedMaterials.textMaterial.dispose();
      derivedMaterials.coneMaterial.dispose();
    },
    [derivedMaterials, materials],
  );

  // Track current scale for UI sizing
  const scaleRef = useRef<number>(1);

  // Memoize measurement line direction and quaternions to avoid per-render allocations
  const lineDirection = useMemo(() => new THREE.Vector3().subVectors(endVec, startVec).normalize(), [startVec, endVec]);
  const lineDistance = useMemo(() => startVec.distanceTo(endVec), [startVec, endVec]);

  // Billboard behavior - rotate around line axis to face camera
  // All scratch objects are module-scoped to avoid per-frame GC pressure.
  useFrame(() => {
    const scale = calculateScaleFromCamera(midpoint, camera);
    scaleRef.current = scale;

    // Scale and orient label group
    if (labelGroupRef.current) {
      // 1) Establish base orientation: align X-axis with the measurement line
      _baseQuat.setFromUnitVectors(_currentNormal.set(1, 0, 0), lineDirection);

      // 2) Compute rotation around the line axis so the label's normal faces the camera
      _currentNormal.set(0, 0, 1).applyQuaternion(_baseQuat);
      const projectedAxisLength = computeAxisRotationForCamera({
        axis: lineDirection,
        position: midpoint,
        camera,
        referenceUp: _currentNormal,
        target: _axisRotation,
      });

      // A line aimed toward the eye has too little screen-space length for a
      // legible label. Separate hide/show angles avoid flicker at the cutoff.
      const labelVisible = projectedAxisLength >= (labelGroupRef.current.visible ? 0.5 : 0.55);
      if (!labelVisible && labelGroupRef.current.visible && isLabelHovered) {
        setIsLabelHovered(false);
        if (id && selectGraphicsContext(graphicsActor).hoveredMeasurementId === id) {
          graphicsActor.send({ type: 'setHoveredMeasurement', payload: undefined });
        }
      }
      labelGroupRef.current.visible = labelVisible;

      // 3) Combine rotations: base alignment then axis rotation in world space
      _finalQuat.multiplyQuaternions(_axisRotation, _baseQuat);

      // 4) Ensure text is upright relative to the camera
      _labelNormal.set(0, 0, 1).applyQuaternion(_finalQuat).normalize();
      _labelUp.set(0, 1, 0).applyQuaternion(_finalQuat).normalize();

      _cameraUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
      _cameraUpProjected.copy(_cameraUp).addScaledVector(_labelNormal, -_cameraUp.dot(_labelNormal)).normalize();

      if (_labelUp.dot(_cameraUpProjected) < 0) {
        // Flip around the label's normal so it stays facing the camera
        _flipQuat.setFromAxisAngle(_labelNormal, Math.PI);
        _finalQuat.copy(_axisRotation.multiplyQuaternions(_flipQuat, _finalQuat));
      }

      labelGroupRef.current.quaternion.copy(_finalQuat);
      // Enlarge label by 20% when hovered (from UI or viewport)
      labelGroupRef.current.scale.setScalar(scale * (isHovered ? 1.2 : 1));
      labelGroupRef.current.position.copy(midpoint);
    }

    // Dynamically size cylinder and cones using transform scaling with unit geometries
    _lineDir.subVectors(endVec, startVec).normalize();

    // Derive UI dimensions from scale using component props
    const coneHeightScaled = coneHeight * scale; // Height of arrow heads
    const coneRadiusScaled = coneRadius * scale; // Radius of arrow heads
    const cylinderRadiusScaled = cylinderRadius * scale; // Thickness of the line

    const effectiveCone = isPreview ? 0 : coneHeightScaled;
    const cylinderHeight = Math.max(0.0001, lineDistance - 2 * effectiveCone);

    if (cylinderMeshRef.current) {
      cylinderMeshRef.current.scale.set(cylinderRadiusScaled, cylinderHeight, cylinderRadiusScaled);
    }

    _coneOffset.copy(_lineDir).multiplyScalar(coneHeightScaled / 2);
    if (startConeMeshRef.current) {
      startConeMeshRef.current.scale.set(coneRadiusScaled, coneHeightScaled, coneRadiusScaled);
      startConeMeshRef.current.position.copy(startVec).add(_coneOffset);
    }

    if (endConeMeshRef.current) {
      endConeMeshRef.current.scale.set(coneRadiusScaled, coneHeightScaled, coneRadiusScaled);
      endConeMeshRef.current.position.copy(endVec).sub(_coneOffset);
    }
  });

  // Memoize direction, distance, and quaternions for cylinder/cone rotation
  const { startQuaternion, endQuaternion, cylinderQuaternion } = useMemo(() => {
    const up = new THREE.Vector3(0, 1, 0);
    const startQ = new THREE.Quaternion().setFromUnitVectors(up, lineDirection.clone().negate());
    const endQ = new THREE.Quaternion().setFromUnitVectors(up, lineDirection);
    const cylinderQ = new THREE.Quaternion().setFromUnitVectors(up, lineDirection);
    return {
      startQuaternion: startQ,
      endQuaternion: endQ,
      cylinderQuaternion: cylinderQ,
    };
  }, [lineDirection]);

  return (
    <group>
      {/* Line group with scaling for cylinders and cones */}
      <group ref={lineGroupRef} renderOrder={1}>
        {/* Cylinder line */}
        <mesh
          ref={cylinderMeshRef}
          position={midpoint}
          quaternion={cylinderQuaternion}
          userData={sceneTagData(sceneTag.measurementUi)}
        >
          {/* Unit geometry – scaled per-frame */}
          <cylinderGeometry args={[1, 1, 1, 16]} />
          <primitive object={derivedMaterials.coneMaterial} attach='material' />
        </mesh>

        {/* Cone at start */}
        {!isPreview && (
          <mesh
            ref={startConeMeshRef}
            position={start}
            quaternion={startQuaternion}
            userData={sceneTagData(sceneTag.measurementUi)}
          >
            {/* Unit geometry – scaled per-frame */}
            <coneGeometry args={[1, 1, 16]} />
            <primitive object={derivedMaterials.coneMaterial} attach='material' />
          </mesh>
        )}

        {/* Cone at end */}
        {!isPreview && (
          <mesh
            ref={endConeMeshRef}
            position={end}
            quaternion={endQuaternion}
            userData={sceneTagData(sceneTag.measurementUi)}
          >
            {/* Unit geometry – scaled per-frame */}
            <coneGeometry args={[1, 1, 16]} />
            <primitive object={derivedMaterials.coneMaterial} attach='material' />
          </mesh>
        )}
      </group>

      {/* Label */}
      {!isPreview && shouldShowLabel && (
        <group ref={labelGroupRef} renderOrder={2} position={midpoint} rotation={[0, 0, 0]}>
          {/* Stable invisible hit area to prevent hover flicker when pin appears */}
          <mesh
            position={[0, 0, 0]}
            userData={sceneTagData(sceneTag.measurementUi)}
            raycast={raycastVisibleLabel}
            onPointerEnter={(event) => {
              event.stopPropagation();
              setIsLabelHovered(true);
              if (id) {
                graphicsActor.send({
                  type: 'setHoveredMeasurement',
                  payload: id,
                });
              }
            }}
            onPointerLeave={(event) => {
              event.stopPropagation();
              setIsLabelHovered(false);
              graphicsActor.send({
                type: 'setHoveredMeasurement',
                payload: undefined,
              });
            }}
          >
            {(() => {
              const totalChars = backgroundPlaceholderText.length;
              const baseWidth = totalChars * labelCharWidth + 2 * labelPadding;
              const buttonDiameter = 2 * labelCharWidth;
              const hitWidth = baseWidth + buttonDiameter + Math.max(5, labelPadding * 0.2);
              const hitHeight = labelHeight + 2 * labelPadding;
              return (
                <>
                  <planeGeometry args={[hitWidth, hitHeight]} />
                  <meshBasicMaterial
                    transparent
                    opacity={0}
                    depthTest={false}
                    depthWrite={false}
                    side={THREE.DoubleSide}
                  />
                </>
              );
            })()}
          </mesh>
          {/* Background */}
          <mesh position={[0, 0, 0]} userData={sceneTagData(sceneTag.measurementUi)} raycast={raycastVisibleLabel}>
            <primitive object={backgroundOutlineGeometry!} attach='geometry' />
            <primitive object={derivedMaterials.textMaterial} attach='material' />
          </mesh>
          <mesh position={[0, 0, 0]} userData={sceneTagData(sceneTag.measurementUi)} raycast={raycastVisibleLabel}>
            <primitive object={backgroundGeometry!} attach='geometry' />
            <primitive object={derivedMaterials.backgroundMaterial} attach='material' />
          </mesh>

          {/* Text */}
          <mesh position={[0, 0, 0]} userData={sceneTagData(sceneTag.measurementUi)} raycast={raycastVisibleLabel}>
            <primitive object={textGeometry!} attach='geometry' />
            <primitive object={derivedMaterials.textMaterial} attach='material' />
          </mesh>

          {/* Pin button in top-right over label */}
          {id && isHovered ? (
            <group
              position={(() => {
                // Compute approximate background width from placeholder and char width/padding
                const totalChars = backgroundPlaceholderText.length;
                const width = totalChars * labelCharWidth + 2 * labelPadding;
                const buttonDiameter = 2 * labelCharWidth; // 2 characters width
                const offsetX = width / 2 - buttonDiameter / 2 - Math.max(5, labelPadding * 0.2);
                const offsetY = 0; // Vertically centered
                return [offsetX, offsetY, 0];
              })()}
              renderOrder={3}
              userData={sceneTagData(sceneTag.measurementUi)}
            >
              {/* Yellow/gold circular pin button (appears only on label hover) */}
              <mesh
                userData={sceneTagData(sceneTag.measurementUi)}
                raycast={raycastVisibleLabel}
                onPointerOver={(event) => {
                  event.stopPropagation();
                  // Keep hover state active when over pin button
                  setIsLabelHovered(true);
                  if (id) {
                    graphicsActor.send({
                      type: 'setHoveredMeasurement',
                      payload: id,
                    });
                  }
                }}
                onPointerOut={(event) => {
                  event.stopPropagation();
                  // Don't clear hover immediately - let the label group handle it
                }}
                onPointerDown={(event) => {
                  if (event.nativeEvent.button === 0 && id) {
                    graphicsActor.send({ type: 'toggleMeasurementPinned', id });
                  }

                  event.stopPropagation();
                }}
              >
                <circleGeometry args={[labelCharWidth, 48]} />
                <meshMatcapMaterial
                  color={isPinned ? 0xff_d7_00 : 0xff_ff_99}
                  opacity={1}
                  depthTest={false}
                  depthWrite={false}
                  side={THREE.DoubleSide}
                  fog={false}
                  toneMapped={false}
                  matcap={pinMatcapTexture}
                  transparent={false}
                />
              </mesh>

              {/* Pin glyph using simple geometry */}
              <mesh
                position={[0, labelCharWidth * 0.15, 0]}
                userData={sceneTagData(sceneTag.measurementUi)}
                raycast={raycastVisibleLabel}
                onPointerOver={(event) => {
                  event.stopPropagation();
                }}
                onPointerOut={(event) => {
                  event.stopPropagation();
                }}
              >
                <cylinderGeometry args={[labelCharWidth * 0.12, labelCharWidth * 0.12, labelCharWidth * 0.4, 16]} />
                <primitive object={derivedMaterials.textMaterial} attach='material' />
              </mesh>
              <mesh
                position={[0, -labelCharWidth * 0.2, 0]}
                userData={sceneTagData(sceneTag.measurementUi)}
                raycast={raycastVisibleLabel}
                onPointerOver={(event) => {
                  event.stopPropagation();
                }}
                onPointerOut={(event) => {
                  event.stopPropagation();
                }}
              >
                <coneGeometry args={[labelCharWidth * 0.15, labelCharWidth * 0.35, 16]} />
                <primitive object={derivedMaterials.textMaterial} attach='material' />
              </mesh>
            </group>
          ) : null}
        </group>
      )}
    </group>
  );
}
