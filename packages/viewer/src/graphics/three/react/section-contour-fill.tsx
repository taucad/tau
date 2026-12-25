import * as React from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { isSameSectionHalfSpace, sectionPiecesKey } from '#graphics/section-cuts.js';
import type { SectionCut, SectionPiece } from '#graphics/section-cuts.js';
import { getModelOwnMaterials } from '#graphics/three/materials/model-own-materials.js';
import { collectGltfFatLineMaterials, gltfEdgeLineWidth } from '#graphics/three/materials/gltf-edges.js';
import {
  mixModelEmphasisTint,
  resolveModelEmphasisTintMix,
  resolveModelComponentEmphasis,
  resolveModelMaterialBaseTintHex,
} from '#graphics/three/materials/model-component-appearance.js';
import type { ModelComponentEmphasis } from '#graphics/three/materials/model-component-appearance.js';
import { resolveSectionCapOutlineColor } from '#graphics/three/materials/section-cap-outline.material.js';
import { gltfEdgeColorDarkMode, gltfEdgeColorLightMode } from '#graphics/three/overlay-colors.constants.js';
import { useOverlayDepthRestorer } from '#graphics/three/scene-overlay.jsx';
import { setSectionOpenSurfaces } from '#graphics/three/materials/section-clip.js';
import { useSectionClip } from '#graphics/three/react/section-clipping-group.jsx';
import { isLineTarget } from '#graphics/three/react/section-view.utils.js';
import { useThreeGraphicsBackend } from '#graphics/three/three-graphics-backend-context.jsx';
import { sceneTag, sceneTagData } from '#graphics/three/utils/scene-tags.js';
import {
  sectionCapOutlineDebugUserDataKey,
  sectionCapStencilDebugUserDataKey,
} from '#graphics/three/utils/section-cap-stencil-debug.js';
import type {
  SectionCapOutlineDebugControl,
  SectionCapStencilDiagnostics,
} from '#graphics/three/utils/section-cap-stencil-debug.js';
import { createSectionLoopCaps } from '#graphics/three/utils/section-loop-caps.js';
import type { SectionLoopCapFace, SectionLoopCapSource } from '#graphics/three/utils/section-loop-caps.js';
import { createSectionOpenBackFaces } from '#graphics/three/utils/section-open-back-faces.js';
import { assignSectionCapStripeAnglesForSources } from '#graphics/three/utils/section-cap-stripe-angles.js';
import type { SectionCapHatch } from '#graphics/three/utils/section-cap-stripe-angles.js';
import { createSectionStencilCaps, resolveSectionExitHalfSpaces } from '#graphics/three/utils/section-stencil-caps.js';
import type { SectionStencilCapSource } from '#graphics/three/utils/section-stencil-caps.js';
import {
  collectSectionSurfaceSources,
  isSectionObjectVisible,
} from '#graphics/three/utils/section-surface-topology.js';
import type {
  SectionTopologyFailure,
  VisibleSectionSurfaceSource,
} from '#graphics/three/utils/section-surface-topology.js';
import {
  commitSectionViewSafeSnapshot,
  getSectionViewSafeSnapshotDebugState,
  resetSectionViewSafeSnapshot,
  sectionViewSafeSnapshotDebugUserDataKey,
} from '#graphics/three/utils/section-view-safe-snapshot.js';
import type { SectionCutSet, SectionViewSafeSnapshotStore } from '#graphics/three/utils/section-view-safe-snapshot.js';
import { useViewerEnvironment, useViewerFeature } from '#environment/viewer-environment.jsx';
import { useGraphicsSelector, useModelInteractionRef, useModelInteractionSelector } from '#hooks/use-graphics.jsx';
import { getSectionFieldCap } from '#graphics/three/utils/section-field-caps.js';
import type { SectionFieldCapSource } from '#graphics/three/utils/section-field-caps.js';
import { getSectionTableCaps } from '#graphics/three/utils/section-table-caps.js';
import type { SectionTablePart } from '#graphics/three/utils/section-table-caps.js';
import { createTableCapPace } from '#graphics/three/utils/section-table-cap-pace.js';
import { createFieldFrameClock } from '#graphics/three/materials/field-frame-timing.js';
import type { FieldFrameClock } from '#graphics/three/materials/field-frame-timing.js';
import { recordRendererSpan } from '#lib/renderer-telemetry.js';
import { getModelInteractionUnitState } from '#machines/model-interaction.machine.js';
import type { ModelInteractionContext } from '#machines/model-interaction.machine.js';

export type SectionContourFillsProperties = Readonly<{
  /** The live cut list and its pieces in the render frame, committed once the sources it may cut are known. */
  cutSet: SectionCutSet;
  enabled: boolean;
  /** The hatch spacing, in render units. */
  stripeFrequency: number;
  /** How far past its planes the clip around the model reaches, in render units. Default 0. */
  reach?: number;
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React refs use null
  innerRef: React.RefObject<THREE.Group | null>;
  snapshotRef: React.RefObject<SectionViewSafeSnapshotStore>;
  /** Called from the frame in which the committed cut list changes. */
  onCommit: (cuts: readonly SectionCut[]) => void;
}>;

/**
 * After the model's pass (priority 1), which leaves the frame's depth, and before the emphasis mask (1.4) and the
 * canvas overlays (1.5 and 2), which then test against the caps.
 */
export const sectionCapRenderPriority = 1.2;

const noCuts: readonly SectionCut[] = [];

/** The per-unit hover and selection the caps are emphasised by, read on each frame. */
const selectCapEmphasisContext = (
  modelInteractionRef: Pick<ReturnType<typeof useModelInteractionRef>, 'getSnapshot'>,
): Pick<ModelInteractionContext, 'unitsById'> => ({ unitsById: modelInteractionRef.getSnapshot().context.unitsById });

/** The hatch line width, in CSS pixels: constant on screen, as drafting keeps one pen weight for section lining. */
export const sectionCapLineWidthCssPixels = 1;

/** A pending source counts nothing into the stencil, so it is cut and outlined but not capped. */
const uncappedLoops: SectionLoopCapSource = { matrix: new THREE.Matrix4(), bySlot: new Map() };

/**
 * How a source is capped.
 *
 * - `exact`: a closed, consistently oriented surface shown whole, counted by the stencil from its own meshes (nonzero).
 * - `per-loop`: anything else (an open or non-manifold surface, or one shown in part), capped from the closed loops a
 *   slice of its shown triangles finds on each face, counted even-odd, with its open chains outlined and its back faces
 *   shown.
 * - `pending`: its census has not landed; it is cut and outlined but not capped until it does, with its back faces
 *   shown, so a one-sided closed solid shades its cut instead of opening a hole into the background.
 */
export type SectionCapGrade = 'exact' | 'per-loop' | 'pending';

/** One source as the caps draw it: its shown meshes, its grade, its owner and the tint of its first material. */
export type SectionSourceRecord = Readonly<{
  key: string;
  visibleSource: VisibleSectionSurfaceSource;
  ownerKey: string;
  meshes: readonly THREE.Mesh[];
  baseTintHex: number;
  grade: SectionCapGrade;
  /** Why a source is capped per loop: its closure failure, or `partial-visibility`. */
  reason: SectionTopologyFailure['code'] | undefined;
}>;

const toSourceRecord = (visibleSource: VisibleSectionSurfaceSource): SectionSourceRecord => {
  const { source, visibility } = visibleSource;
  const meshes = source.participants.map(({ mesh }) => mesh).filter((mesh) => isSectionObjectVisible(mesh));
  const firstMaterial = meshes[0]?.material;
  const material = Array.isArray(firstMaterial) ? firstMaterial[0] : firstMaterial;
  const reason =
    source.closure.status === 'open'
      ? source.closure.failure.code
      : visibility === 'partial'
        ? 'partial-visibility'
        : undefined;
  return {
    key: source.key,
    visibleSource,
    ownerKey: source.owner ? `${source.owner.unitId}:${source.owner.componentId}` : source.key,
    meshes,
    baseTintHex: material ? resolveModelMaterialBaseTintHex(material) : 0xff_ff_ff,
    grade: reason === undefined ? (source.closure.status === 'pending' ? 'pending' : 'exact') : 'per-loop',
    reason,
  };
};

/** A field the caps draw: its proxy box, which bounds the cap, and its cap source. */
type SectionFieldRecord = Readonly<{ key: string; mesh: THREE.Mesh; source: SectionFieldCapSource }>;

/** The visible fields under `root`: each field's proxy box registered by its presenter. */
const collectSectionFieldRecords = (root: THREE.Object3D): SectionFieldRecord[] => {
  const records: SectionFieldRecord[] = [];
  root.traverse((object) => {
    const source = getSectionFieldCap(object);
    if (source && object instanceof THREE.Mesh && isSectionObjectVisible(object)) {
      records.push({ key: `field:${object.uuid}`, mesh: object as THREE.Mesh, source });
    }
  });
  return records;
};

/** A part of a BRep table the caps draw. */
type SectionTableRecord = SectionTablePart & Readonly<{ key: string; ownerKey: string; unitId: string }>;

/** The table under `root`, and the parts of it in view. */
const collectSectionTable = (
  root: THREE.Object3D,
): Readonly<{ presenter: THREE.Object3D | undefined; records: readonly SectionTableRecord[] }> => {
  let presenter: THREE.Object3D | undefined;
  const records: SectionTableRecord[] = [];
  root.traverse((object) => {
    const source = getSectionTableCaps(object);
    if (source !== undefined && isSectionObjectVisible(object)) {
      presenter = object;
      for (const part of source.parts) {
        const ownerKey = `${source.unitId}:${part.componentId}`;
        records.push({ ...part, key: `table:${ownerKey}`, ownerKey, unitId: source.unitId });
      }
    }
  });
  return { presenter, records };
};

/** After the frame's last pass (`post-processing-webgpu.tsx` encodes at 3.5): its GPU time is asked for then. */
const frameTimingPriority = 4;

/** The faces a per-loop source is sliced through this frame: the exit faces of every piece seen from its removed side. */
const resolveLoopCapFaces = (camera: THREE.Camera, pieces: readonly SectionPiece[]): SectionLoopCapFace[] =>
  pieces.flatMap((piece, pieceIndex) => {
    const exit = resolveSectionExitHalfSpaces(camera, piece);
    return piece.faces.flatMap((face, faceIndex) =>
      exit.some((halfSpace) => isSameSectionHalfSpace(halfSpace, face.plane))
        ? [{ slot: pieceIndex * 2 + faceIndex, plane: face.plane }]
        : [],
    );
  });

/** The emphasis of the component a cut face belongs to, or `none` when it has no owner. */
export function resolveSectionSourceEmphasis(
  record: SectionSourceRecord,
  modelInteractionContext: Pick<ModelInteractionContext, 'unitsById'>,
): ModelComponentEmphasis {
  const { owner } = record.visibleSource.source;
  return owner
    ? resolveModelComponentEmphasis(
        getModelInteractionUnitState(modelInteractionContext, owner.unitId),
        owner.componentId,
      )
    : 'none';
}

/**
 * The section view's cut faces, drawn with stencil caps on both backends. A cut is never refused.
 *
 * The frame before the model's (priority -1) commits the live cut list once the sources it may cut are known, and
 * grades each source. The pass after the model's draws the committed list's caps, overlap and outline. An `exact`
 * source is counted from its own meshes, so moving a cut costs the same at any triangle count. A `per-loop` source is
 * counted from fans over the closed loops a worker slice found on each face; while a new plane's slice runs, the last
 * landed one stays drawn, and its open chains are outlined in the open-chain colour.
 */
export function SectionContourFills({
  cutSet,
  enabled,
  innerRef,
  stripeFrequency,
  reach = 0,
  snapshotRef,
  onCommit,
}: SectionContourFillsProperties): React.JSX.Element {
  const backend = useThreeGraphicsBackend();
  const { colorScheme } = useViewerEnvironment();
  const edgeColor = colorScheme === 'dark' ? gltfEdgeColorDarkMode : gltfEdgeColorLightMode;
  const isTauDebugEnabled = useViewerFeature('tauDebug');
  const modelInteractionRef = useModelInteractionRef();
  const modelInteractionUnitId = useGraphicsSelector((state) => state.context.modelInteractionUnitId);
  const modelInteractionUnitState = useModelInteractionSelector((state) =>
    modelInteractionUnitId ? getModelInteractionUnitState(state.context, modelInteractionUnitId) : undefined,
  );
  const invalidate = useThree((state) => state.invalidate);
  const restoreDepth = useOverlayDepthRestorer();
  const caps = React.useMemo(() => createSectionStencilCaps(backend), [backend]);
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React refs use null
  const rootRef = React.useRef<THREE.Group | null>(null);
  const awaitedTreesRef = React.useRef(new Set<Promise<unknown>>());
  /** The sources of the committed cut list, which the caps draw until another list commits. */
  const committedRecordsRef = React.useRef<readonly SectionSourceRecord[]>([]);
  /** The fields of the committed cut list, capped with the field as the inside test. */
  const committedFieldsRef = React.useRef<readonly SectionFieldRecord[]>([]);
  /** The table parts of the committed cut list, capped from the crossings of their traced surfaces. */
  const committedTablesRef = React.useRef<readonly SectionTableRecord[]>([]);
  const tablePace = React.useMemo(() => createTableCapPace(), []);
  /** What the frames of the table on screen are timed by, and whether the last one drew its caps. */
  const tableClockRef = React.useRef<
    Readonly<{ presenter: THREE.Object3D; clock: FieldFrameClock; size: string }> | undefined
  >(undefined);
  const hasDrawnTableCapsRef = React.useRef(false);
  /** The wait for the view's rest. */
  const restTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /**
   * Each part's hatch, assigned once per set of sources so that moving a cut never re-hatches a part; emphasis changes
   * only the tint, so a highlighted part keeps its hatch.
   */
  const hatchesRef = React.useRef<Readonly<{ sourceIdentity: string; byOwnerKey: Map<string, SectionCapHatch> }>>({
    sourceIdentity: '',
    byOwnerKey: new Map(),
  });
  const reportedCutsRef = React.useRef<readonly SectionCut[] | undefined>(undefined);
  const reportedGradesRef = React.useRef(new Map<string, string>());
  const diagnosticsRef = React.useRef<SectionCapStencilDiagnostics>({ sequence: 0, latest: undefined, loops: [] });
  const drawingBufferSize = React.useMemo(() => new THREE.Vector2(), []);
  const loopCaps = React.useMemo(() => createSectionLoopCaps({ onLanded: invalidate }), [invalidate]);
  const backFaces = React.useMemo(() => createSectionOpenBackFaces(), []);
  const clip = useSectionClip();
  /**
   * Shows the insides of uncapped sources, and leaves what of them lies on a cut face: no cap takes its place. Every part's
   * lines wear the same materials, so they stay on a face while any part has no cap.
   */
  const showUncapped = (meshes: readonly THREE.Mesh[], hasOpenTablePart = false): void => {
    backFaces.show(meshes);
    const materials = meshes.flatMap(({ material }) => material);
    if (meshes.length > 0 || hasOpenTablePart) {
      innerRef.current?.traverse((object) => {
        if (isLineTarget(object)) {
          materials.push(...[object.material].flat(), ...collectGltfFatLineMaterials(object));
        }
      });
    }
    setSectionOpenSurfaces(clip, materials);
  };

  React.useEffect(
    () => () => {
      caps.dispose();
    },
    [caps],
  );
  React.useEffect(
    () => () => {
      loopCaps.dispose();
    },
    [loopCaps],
  );
  React.useEffect(
    () => () => {
      backFaces.dispose();
      setSectionOpenSurfaces(clip, []);
    },
    [backFaces, clip],
  );
  React.useEffect(
    () => () => {
      clearTimeout(restTimerRef.current);
      tableClockRef.current?.clock.dispose();
      tableClockRef.current = undefined;
    },
    [],
  );
  // The stage's store outlives these caps, which unmount while the section view is off. Left committed, it would match
  // the same cut when they mount again, so they would never commit and so never draw.
  React.useEffect(() => {
    const store = snapshotRef.current;
    return () => {
      resetSectionViewSafeSnapshot(store);
    };
  }, [snapshotRef]);

  // A layout effect, so a cut step, restyle or emphasis change asks for its frame before the browser paints.
  React.useLayoutEffect(() => {
    if (enabled) {
      invalidate();
    }
  }, [cutSet, edgeColor, enabled, invalidate, modelInteractionUnitState, reach, stripeFrequency]);

  /** Records a source's grade and what its per-loop slices found, once per change, as telemetry. */
  const reportGrade = (record: SectionSourceRecord, closedLoopCount: number, openChainCount: number): void => {
    const summary = `${record.grade}|${record.reason ?? ''}|${closedLoopCount}|${openChainCount}`;
    if (reportedGradesRef.current.get(record.key) === summary) {
      return;
    }
    reportedGradesRef.current.set(record.key, summary);
    recordRendererSpan('renderer.section-cap-graded', {
      startTime: performance.now(),
      duration: 0,
      attributes: {
        sourceKey: record.key,
        grade: record.grade,
        reason: record.reason ?? 'none',
        closedLoopCount,
        openChainCount,
        backend,
      },
    });
  };

  // Commit: before the model's pass, so the clip follows a commit within the same frame.
  useFrame(() => {
    const root = rootRef.current;
    const inner = innerRef.current;
    if (!root) {
      return;
    }
    const store = snapshotRef.current;
    if (!enabled || !inner) {
      reportedCutsRef.current = undefined;
      reportedGradesRef.current.clear();
      committedRecordsRef.current = [];
      committedFieldsRef.current = [];
      committedTablesRef.current = [];
      loopCaps.retain(new Set());
      showUncapped([]);
      resetSectionViewSafeSnapshot(store);
      root.userData[sectionViewSafeSnapshotDebugUserDataKey] = getSectionViewSafeSnapshotDebugState(store);
      return;
    }

    // A source whose census is pending is collected uncapped, so the cut commits now; draw again once it lands, as a
    // registration does.
    const visibleSources = collectSectionSurfaceSources(inner, (ready) => {
      if (ready && !awaitedTreesRef.current.has(ready)) {
        awaitedTreesRef.current.add(ready);
        // async-iife: bootstrap -- A frame cannot await a census running in the worker.
        void (async () => {
          await ready.catch(() => undefined);
          awaitedTreesRef.current.delete(ready);
          invalidate();
        })();
      }
    });
    // The caps follow posed parts by drawing their meshes where they are, so placement is not part of the identity.
    let sourceIdentity = '';
    for (const { source, visibility } of visibleSources) {
      sourceIdentity += `${source.key}|${source.revision}|${visibility};`;
    }
    const fields = collectSectionFieldRecords(inner);
    // The owner is part of the identity: a new artifact of the same module keeps its presenter mesh but changes the
    // unit, whose hover and selection tint the cap.
    for (const { key, source } of fields) {
      sourceIdentity += `${key}|${source.owner?.unitId ?? ''}|${source.owner?.componentId ?? ''};`;
    }
    const { records: tables } = collectSectionTable(inner);
    for (const { key, meshes, isClosed, tintHex } of tables) {
      sourceIdentity += `${key}|${meshes[0]!.uuid}|${isClosed}|${tintHex};`;
    }
    const candidateIdentity = `${sectionPiecesKey(cutSet.pieces)}#${sourceIdentity}`;
    if (store.committed?.identity !== candidateIdentity) {
      const records = visibleSources.map((visibleSource) => toSourceRecord(visibleSource));
      commitSectionViewSafeSnapshot(store, {
        identity: candidateIdentity,
        sourceIdentity,
        kind: cutSet.pieces.length > 0 ? 'complete' : 'uncut',
        cutSet,
      });
      committedRecordsRef.current = records;
      committedFieldsRef.current = fields;
      committedTablesRef.current = tables;
      if (hatchesRef.current.sourceIdentity !== sourceIdentity) {
        tablePace.reset();
        hatchesRef.current = {
          sourceIdentity,
          byOwnerKey: assignSectionCapStripeAnglesForSources([...records, ...tables]),
        };
      }
      const perLoop = records.filter(({ grade }) => grade === 'per-loop');
      loopCaps.retain(new Set(perLoop.map(({ key }) => key)));
      // Uncapped sources show their insides: per-loop ones where their loops leave the cut open, pending ones until
      // their census lands. Closed solids draw one side, so a pending one would otherwise show a hole while it waits.
      const uncapped = records.filter(({ grade }) => grade !== 'exact');
      const isCut = cutSet.pieces.length > 0;
      showUncapped(
        isCut ? uncapped.flatMap(({ meshes }) => meshes) : [],
        isCut && tables.some(({ isClosed }) => !isClosed),
      );
      root.userData['sectionCapCompleteness'] = {
        status: 'complete',
        admittedSourceCount: records.length + tables.length,
        exactSourceCount:
          records.filter(({ grade }) => grade === 'exact').length + tables.filter(({ isClosed }) => isClosed).length,
        perLoopSourceCount: perLoop.length,
        pendingSourceCount: records.filter(({ grade }) => grade === 'pending').length,
        sources: [
          ...records.map(({ key, grade, reason }) => ({ sourceKey: key, grade, reason })),
          ...tables.map(({ key, name, isClosed }) =>
            isClosed
              ? { sourceKey: key, grade: 'exact', reason: undefined }
              : { sourceKey: key, grade: 'refused', reason: 'open-surface', name },
          ),
        ],
      };
      root.userData[sectionViewSafeSnapshotDebugUserDataKey] = getSectionViewSafeSnapshotDebugState(store);
    }

    // Tells the stage what is committed, only when that changes; the clip follows it within this frame.
    const cuts = store.committed?.cutSet.cuts ?? noCuts;
    if (reportedCutsRef.current !== cuts) {
      reportedCutsRef.current = cuts;
      onCommit(cuts);
    }
  }, -1);

  /**
   * Whether a table's caps are drawn in this frame: in every one while its frames hold 60 Hz with them, otherwise only at
   * rest, for which a frame is asked for once the view has not changed for a while.
   */
  const isTableCappedNow = (camera: THREE.Camera, identity: string): boolean => {
    const { presenter } = collectSectionTable(innerRef.current!);
    const revision = presenter === undefined ? 0 : getModelOwnMaterials(presenter)?.revision();
    const view = [identity, revision, ...camera.matrixWorld.elements, ...camera.projectionMatrix.elements].join(',');
    const wait = tablePace.waitFor(view, performance.now());
    clearTimeout(restTimerRef.current);
    if (wait > 0) {
      restTimerRef.current = setTimeout(invalidate, wait);
    }
    return wait === 0;
  };

  // The caps: after the model's pass, on the canvas, against the frame's depth.
  useFrame((state) => {
    const root = rootRef.current;
    const { committed } = snapshotRef.current;
    const records = committedRecordsRef.current;
    const fields = committedFieldsRef.current;
    const tables = committedTablesRef.current;
    hasDrawnTableCapsRef.current = false;
    if (
      !root ||
      !enabled ||
      !committed ||
      committed.cutSet.pieces.length === 0 ||
      (records.length === 0 && fields.length === 0 && tables.length === 0)
    ) {
      return;
    }
    const modelInteractionContext = selectCapEmphasisContext(modelInteractionRef);
    const { gl, camera } = state;
    const loopFaces = records.some(({ grade }) => grade === 'per-loop')
      ? resolveLoopCapFaces(camera, committed.cutSet.pieces)
      : [];
    const sources: SectionStencilCapSource[] = records.map((record) => {
      const emphasis = resolveSectionSourceEmphasis(record, modelInteractionContext);
      const loops =
        record.grade === 'per-loop'
          ? loopCaps.resolve(record.visibleSource.source, loopFaces)
          : record.grade === 'pending'
            ? uncappedLoops
            : undefined;
      return {
        key: record.key,
        ownerKey: record.ownerKey,
        meshes: record.meshes,
        tintHex: mixModelEmphasisTint(record.baseTintHex, emphasis),
        hatch: hatchesRef.current.byOwnerKey.get(record.ownerKey),
        edgeHex: resolveSectionCapOutlineColor(emphasis, edgeColor),
        loops,
      };
    });
    for (const field of fields) {
      const { owner } = field.source;
      const emphasis = owner
        ? resolveModelComponentEmphasis(
            getModelInteractionUnitState(modelInteractionContext, owner.unitId),
            owner.componentId,
          )
        : 'none';
      // The field's colour at each cap pixel is its module's `material(p)`, mixed toward the emphasis on the GPU.
      const tint = resolveModelEmphasisTintMix(emphasis);
      sources.push({
        key: field.key,
        ownerKey: owner ? `${owner.unitId}:${owner.componentId}` : field.key,
        meshes: [field.mesh],
        tintHex: tint.hex,
        tintMix: tint.amount,
        edgeHex: resolveSectionCapOutlineColor(emphasis, edgeColor),
        field: field.source.cap,
      });
    }
    gl.getDrawingBufferSize(drawingBufferSize);
    const isTableCapped = tables.length > 0 && isTableCappedNow(camera, committed.identity);
    hasDrawnTableCapsRef.current = isTableCapped;
    for (const { key, ownerKey, unitId, componentId, meshes, tintHex, isClosed, holds } of tables) {
      const emphasis = resolveModelComponentEmphasis(
        getModelInteractionUnitState(modelInteractionContext, unitId),
        componentId,
      );
      sources.push({
        key,
        ownerKey,
        meshes,
        tintHex: mixModelEmphasisTint(tintHex, emphasis),
        hatch: hatchesRef.current.byOwnerKey.get(ownerKey),
        edgeHex: resolveSectionCapOutlineColor(emphasis, edgeColor),
        ...(isClosed && isTableCapped ? { traced: { holds } } : { loops: uncappedLoops }),
      });
    }
    const outlineControl = isTauDebugEnabled
      ? (root.userData[sectionCapOutlineDebugUserDataKey] as SectionCapOutlineDebugControl | undefined)
      : undefined;
    // Without a post owner the model's pass left the canvas depth, and this is a no-op.
    restoreDepth();
    const stats = caps.render(gl, {
      camera,
      pieces: committed.cutSet.pieces,
      reach,
      sources,
      stripes: { stripeFrequency, stripeWidth: sectionCapLineWidthCssPixels * gl.getPixelRatio() },
      outlineWidthPixels: outlineControl?.hidden === true ? 0 : gltfEdgeLineWidth * gl.getPixelRatio(),
      viewportHeightPixels: drawingBufferSize.y,
    });
    const loopDiagnostics = loopCaps.diagnostics();
    for (const record of records) {
      const loops = loopDiagnostics.find(({ sourceKey }) => sourceKey === record.key);
      if (record.grade === 'exact' || loops?.pendingFaceCount === 0) {
        reportGrade(record, loops?.closedLoopCount ?? 0, loops?.openChainCount ?? 0);
      }
    }
    if (isTauDebugEnabled) {
      const diagnostics = diagnosticsRef.current;
      diagnostics.sequence++;
      diagnostics.latest = stats;
      diagnostics.loops = loopDiagnostics;
      root.userData[sectionCapStencilDebugUserDataKey] = diagnostics;
    }
  }, sectionCapRenderPriority);

  // What a table's frames cost with its caps, for the pace above.
  useFrame(({ gl }) => {
    const { presenter } = hasDrawnTableCapsRef.current
      ? collectSectionTable(innerRef.current!)
      : { presenter: undefined };
    if (presenter === undefined) {
      return;
    }
    const size = drawingBufferSize.toArray().join('x');
    let timed = tableClockRef.current;
    if (timed?.presenter !== presenter || timed.size !== size) {
      timed?.clock.dispose();
      timed = { presenter, clock: createFieldFrameClock(gl, presenter), size };
      tableClockRef.current = timed;
      tablePace.reset();
      return;
    }
    const { clock } = timed;
    // async-iife: bootstrap -- A frame cannot await its own GPU time.
    void (async () => {
      const timing = await clock.measure().catch(() => undefined);
      if (timing !== undefined && tableClockRef.current?.clock === clock) {
        tablePace.add(timing.frameMilliseconds);
      }
    })();
  }, frameTimingPriority);

  // One object per instance: R3F replaces `userData` when the prop changes identity, which would wipe the diagnostics
  // the frames publish on it.
  const [rootUserData] = React.useState(() => sceneTagData(sceneTag.sectionViewHelper));

  return <group ref={rootRef} data-testid='tau-section-contour-fills-root' userData={rootUserData} />;
}
