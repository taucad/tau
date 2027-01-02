import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync, useFrame, useThree } from '@react-three/fiber';
import type { ThreeEvent } from '@react-three/fiber';
import type { Group, Mesh } from 'three';
import type { BrepTableArtifact } from '@taucad/runtime';
import { createBrepTableComponents } from '#graphics/metadata/brep-table-component-manifest.js';
import { startBrepTableLoad } from '#graphics/three/materials/brep-table-loader.js';
import type {
  BrepTableDeviceLimits,
  BrepTableLoad,
  BrepTablePack,
  BrepTableRefusal,
} from '#graphics/three/materials/brep-table-pack.js';
import { brepTableWorkerClient } from '#graphics/three/materials/brep-table-worker-client.js';
import { createBrepTableOverlay } from '#graphics/three/materials/brep-table-overlay.js';
import type { BrepTableOverlay } from '#graphics/three/materials/brep-table-overlay.js';
import { createBrepTablePose } from '#graphics/three/materials/brep-table-pose.js';
import type { BrepTablePose } from '#graphics/three/materials/brep-table-pose.js';
import type { BrepTableMoved } from '#graphics/three/materials/brep-table-preview.js';
import type {
  BrepTablePresented,
  BrepTablePreviewOutcome,
  BrepTablePreviewSource,
  BrepTablePreviewStep,
} from '#graphics/three/materials/brep-table-preview-source.js';
import type { ModelComponentSecondaryPointerTarget } from '#graphics/three/react/gltf-mesh.jsx';
import { useSectionClip } from '#graphics/three/react/section-clipping-group.jsx';
import { useKinematicsViewer } from '#graphics/three/react/kinematics-viewer.js';
import { getBrepTablePick, useBrepTableInteraction } from '#graphics/three/react/use-brep-table-interaction.js';
import type { ShownBrepTable } from '#graphics/three/react/use-brep-table-interaction.js';
import { useBrepTableMeasure } from '#graphics/three/react/use-brep-table-measure.js';
import type { BrepTableUpload, BrepTableUploadBackend } from '#graphics/three/materials/brep-table-upload.js';
import { useGraphics } from '#hooks/use-graphics.jsx';
import { deriveModelInteractionUnitId } from '#machines/model-interaction.machine.js';
import { createBrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import type { BrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';

/**
 * Whether this build of the viewer carries the table presenter. A host that shows only the mesh view (the agent
 * plugin's single-file page, charter D25 and W60) swaps this module for `brep-table-mesh.mesh-only.tsx`, whose value
 * is `false`, and the viewer sends a table to the Model view.
 *
 * @public
 */
// oxlint-disable-next-line typescript/no-inferrable-types -- widened: the mesh-only module's value is the other one.
export const hasBrepTablePresenter: boolean = true;

/**
 * Starts the worker that loads large tables, while the canvas that will draw one is still being made.
 *
 * @public
 */
export const warmBrepTables = (): void => {
  brepTableWorkerClient.warm();
};

/** Table millimetres to Tau's world metres; the stage's render frame sits above this group (as for a field). */
const millimetresToMetres = 0.001;

/** Runs before the stage's own frame callback, which measures the bounds: this module's report comes first. */
const reportPriority = -1;

/** The component a press lands on, by the table's own pick: its meshes belong to no one part. */
const pickedComponentId = (event: ThreeEvent<PointerEvent>): string | undefined => getBrepTablePick(event)?.componentId;
const noMeshes = (): readonly Mesh[] => [];

/** The table on screen, with what it was made from. */
type ShownOfUnit = ShownBrepTable & Readonly<{ unitId: string; content: Uint8Array<ArrayBuffer> }>;

type WebGpuDeviceLike = Readonly<{ limits?: BrepTableDeviceLimits }>;

type WebGpuRendererLike = Readonly<{
  backend?: Readonly<{
    isWebGPUBackend?: boolean;
    device?: WebGpuDeviceLike;
  }> &
    Partial<Pick<BrepTableUploadBackend, 'get'>>;
}>;

/** A load that settled, with what it was started from: the props can already hold the next artifact. */
type SettledLoad = Readonly<{
  load: BrepTableLoad;
  content: BrepTableArtifact['content'];
  /** The key the artifact had when the load started. */
  key: string | undefined;
  device: WebGpuDeviceLike;
  /** The buffers of a large pack, for the presenter to take over once. */
  upload: BrepTableUpload | undefined;
}>;

/**
 * The props of {@link BrepTableMesh}.
 *
 * @public
 */
export type BrepTableMeshProperties = Readonly<{
  /** The `brep-table` artifact on screen. */
  artifact: BrepTableArtifact;
  /**
   * The artifact's key in the graphics machine. The machine is told when its table is on screen, or refused, so the
   * stage measures that table and not the one drawn while it loaded.
   */
  artifactKey?: string;
  /** The file the build came from: with it the table is the same model as that file's mesh, and keeps its selection. */
  sourceFile?: string;
  /** Whether to shade the faces by the matcap instead of the scene's lights. */
  enableMatcap?: boolean;
  /** Whether to draw the faces. */
  enableSurfaces?: boolean;
  /** Whether to draw the edge lines. */
  enableLines?: boolean;
  /** Called on a press of the secondary button with the component under it, for the host's context menu. */
  onModelComponentSecondaryPointerCandidate?: (target: ModelComponentSecondaryPointerTarget | undefined) => void;
  /**
   * Called with the names of the parts in view that a section cuts but cannot cap, since their surfaces are not closed:
   * none while the section is off.
   */
  onUncappedParts?: (names: readonly string[]) => void;
  /** Called when the canvas runs a backend that cannot draw a table (a WebGPU start that fell back to WebGL). */
  onBackendUnsupported?: () => void;
  /**
   * Called once for each artifact's content after it is validated: the refusal when the table is not presented
   * (`BREP_TABLE_INVALID` or a host code), `undefined` when it is. `content` is what was validated: by then the
   * viewer can already hold the next artifact.
   */
  onRefusal?: (refusal: BrepTableRefusal | undefined, content: BrepTableArtifact['content']) => void;
  /**
   * The steps of a parameter drag (W43), drawn without a React render while the artifact they were planned from is on
   * screen. A later artifact replaces whatever is previewed. Keep one source for the life of the viewer.
   */
  preview?: BrepTablePreviewSource;
  /**
   * Called once for each artifact's content whose table is on screen, with what was read from it, and once for the
   * table already there when this comes to be set.
   */
  onPresented?: (presented: BrepTablePresented) => void;
}>;

/**
 * Presents a `brep-table` artifact in the scene with the table presenter (BRep WGSL blueprint, W40): each artifact's
 * bytes are validated once on load (`startBrepTableLoad`, with the device's limits: a large table in a worker, and the
 * table before it stays drawn for the frames that takes), and one presenter is kept for the mount: a later artifact is
 * a `replace()` of its buffers, never a new shader or pipeline (I2). A table the host does not present is reported
 * through `onRefusal` and nothing is drawn; the mesh view of the same build is unaffected.
 *
 * Bézier-set (kind 7) faces are drawn as evaluated grids, a child of the presenter's mesh (W41).
 *
 * A parametric artifact is drawn as its table; a second answer that holds the table on screen adds its program and
 * uploads nothing. The steps of `preview` then write the program's values into the words on screen (W43): no React render,
 * no compile, one frame a step. A step with words of its own (W35) is an estimate between two builds, drawn the same way
 * on the newest one's table, with a program or without.
 *
 * Its components are the mesh view's (W42): the same ids under the pointer, in the model tree and in the unit's hover,
 * selection, hidden and isolated state, with the edge lines and the emphasis a glTF part has. A material that lets light
 * through blends, and so does a component the person fades or the focus dims, as in the mesh view.
 *
 * The section cuts it as it cuts a mesh (W42), and caps each part from its traced surface; a part that is not closed is cut
 * and left open, and named through `onUncappedParts`. The measure tool measures it from its records.
 *
 * The joints of a table that carries its mechanism move as the mesh view's do (W42): each part's transform is written for
 * the frame, with no kernel, no new table and no React render, and the edge lines, the pick and the section go with it. A
 * parameter step and a pose exclude each other: the joints go back when a drag begins.
 *
 * Not here yet: the governor's rungs (no host drives them).
 *
 * @param props - The table artifact and the host's callbacks.
 * @returns The table's scene group.
 * @public
 */
export function BrepTableMesh({
  artifact,
  artifactKey,
  sourceFile,
  enableMatcap = false,
  enableSurfaces = true,
  enableLines = true,
  onModelComponentSecondaryPointerCandidate,
  onUncappedParts,
  onBackendUnsupported,
  onRefusal,
  preview,
  onPresented,
}: BrepTableMeshProperties): React.JSX.Element {
  const gl = useThree((state) => state.gl) as unknown as WebGpuRendererLike;
  const invalidate = useThree((state) => state.invalidate);
  // The probe can find an adapter while the renderer still starts on WebGL; only the canvas's backend decides.
  const device = gl.backend?.isWebGPUBackend === true ? gl.backend.device : undefined;
  const isWebGpu = device !== undefined;
  const refusalRef = useRef(onRefusal);
  refusalRef.current = onRefusal;
  const presentedRef = useRef(onPresented);
  presentedRef.current = onPresented;
  const keyRef = useRef(artifactKey);
  keyRef.current = artifactKey;
  /** The key of a load that settled, until the next frame tells the machine. */
  const unreportedRef = useRef<string | undefined>(undefined);
  const graphics = useGraphics();

  useEffect(() => {
    if (!isWebGpu) {
      onBackendUnsupported?.();
    }
  }, [isWebGpu, onBackendUnsupported]);

  const presenterRef = useRef<BrepTablePresenter | undefined>(undefined);
  /** The bytes of the artifact on screen, and what is drawn over its table. */
  const drawnRef = useRef<
    | Readonly<{ content: Uint8Array<ArrayBuffer>; overlay: BrepTableOverlay; pose: BrepTablePose | undefined }>
    | undefined
  >(undefined);
  /** The last table on screen: one that draws the same, with the same mechanism, keeps its joints' markers. */
  const lastShownRef = useRef<ShownOfUnit | undefined>(undefined);
  /** The last step, kept for the artifact it belongs to. */
  const stepRef = useRef<BrepTablePreviewStep | undefined>(undefined);

  // Validated once for each content (PA-1 § 6): the viewer narrows a new artifact object on every render, the bytes
  // stay the same array.
  const { content } = artifact;
  const [settled, setSettled] = useState<SettledLoad | undefined>(undefined);
  /** The last load that settled. It can be ahead of the one rendered, so it only answers whether to load again. */
  const lastRef = useRef<SettledLoad | undefined>(undefined);
  /** The loads that settled and were not presented yet, whose uploads no presenter owns. */
  const unshownRef = useRef<readonly SettledLoad[]>([]);
  /** The load whose pack is on the presenter. */
  const shownRef = useRef<Readonly<{ pack: BrepTablePack; device: WebGpuDeviceLike }> | undefined>(undefined);
  // Before the presenter's effect, so a table that fits one slice is on the presenter in the commit that brought it.
  useLayoutEffect(() => {
    if (device === undefined || (lastRef.current?.content === content && lastRef.current.device === device)) {
      return undefined;
    }
    const key = keyRef.current;
    // Another device can have lower limits than the one the pack on screen was admitted for.
    const shown = shownRef.current?.device === device ? shownRef.current.pack : undefined;
    const input = {
      content,
      options: { limits: device.limits ?? {}, shown },
      backend: gl.backend as Partial<BrepTableUploadBackend>,
    };
    return startBrepTableLoad(input, (load, upload) => {
      const next = { load, content, key, device, upload };
      unshownRef.current = [...unshownRef.current, next];
      lastRef.current = next;
      setSettled(next);
    });
  }, [content, device, gl]);

  useEffect(() => {
    if (settled === undefined) {
      return;
    }
    const { load, content: loaded } = settled;
    refusalRef.current?.(load.ok ? undefined : load.refusal, loaded);
  }, [settled]);
  // A host can start to listen after the table is on screen; a new callback for the one before it is not told again.
  const isPresentedHeard = onPresented !== undefined;
  useEffect(() => {
    if (settled?.load.ok === true && isPresentedHeard) {
      const { artifact: read, table } = settled.load;
      presentedRef.current?.({
        content: settled.content,
        table,
        ...(read === undefined ? {} : { artifact: read }),
      });
    }
  }, [settled, isPresentedHeard]);

  /** Moves the edge lines and the emphasis with a step; the interaction below owns them. */
  const followRef = useRef<((moved: BrepTableMoved) => void) | undefined>(undefined);
  const followPoseRef = useRef<((moved: BrepTableMoved) => void) | undefined>(undefined);
  const drawStep = useCallback((): BrepTablePreviewOutcome => {
    const [step, drawn] = [stepRef.current, drawnRef.current];
    if (step === undefined || drawn === undefined || step.content !== drawn.content) {
      return 'waiting';
    }
    const outcome = drawn.overlay.step(step);
    if (outcome === 'drawn') {
      invalidate();
    }
    return outcome;
  }, [invalidate]);
  const endPreview = useCallback((): void => {
    if (drawnRef.current?.overlay.end() === true) {
      invalidate();
    }
  }, [invalidate]);
  const drawPose = useCallback((): void => {
    drawnRef.current?.overlay.pose(drawnRef.current.pose?.plan());
  }, []);

  const sectionClip = useSectionClip();
  const [presenter, setPresenter] = useState<BrepTablePresenter | undefined>(undefined);
  // Declared before the load effect: a remount disposes the presenter, then the load effect creates the next one.
  useLayoutEffect(
    () => () => {
      // The pack outlives the presenter on a remount: it goes back with its committed words.
      drawnRef.current?.overlay.clear();
      drawnRef.current = undefined;
      presenterRef.current?.dispose();
      presenterRef.current = undefined;
      shownRef.current = undefined;
      for (const { upload } of unshownRef.current) {
        upload?.dispose();
      }
      unshownRef.current = [];
    },
    [],
  );
  useLayoutEffect(() => {
    if (settled === undefined) {
      return;
    }
    const { load, key, device: loadedFor } = settled;
    const kept = presenterRef.current;
    if (kept !== undefined && (!load.ok || kept.pack() === load.pack)) {
      // The pack stays: what was drawn over it for the artifact before this one goes. A new pack replaces its words.
      drawnRef.current?.overlay.clear();
    }
    drawnRef.current = undefined;
    // A load that settled in the same batch as a later one is never shown.
    const place = unshownRef.current.indexOf(settled);
    for (const { upload: unshown } of unshownRef.current.slice(0, Math.max(0, place))) {
      unshown?.dispose();
    }
    unshownRef.current = unshownRef.current.slice(place + 1);
    // A remount presents a load again, whose upload the presenter before it freed.
    const upload = place === -1 ? undefined : settled.upload;
    if (load.ok) {
      const current = kept ?? createBrepTablePresenter(load.pack, upload, sectionClip);
      if (kept !== undefined && kept.pack() !== load.pack) {
        kept.replace(load.pack, upload);
      }
      presenterRef.current = current;
      shownRef.current = { pack: load.pack, device: loadedFor };
      setPresenter(current);
    }
    // Not the current key: the next artifact can arrive between this load settling and its commit. An attached program
    // changes no pixel, but the stage measures a new key in a frame of its own, and this is that frame.
    unreportedRef.current = key;
    invalidate();
  }, [settled, invalidate, sectionClip]);

  const unitId = deriveModelInteractionUnitId({ sourceFile, geometryHash: settled?.key });
  const shown = useMemo((): ShownOfUnit | undefined => {
    if (!isWebGpu || presenter === undefined || settled?.load.ok !== true) {
      return undefined;
    }
    const { pack, table, artifact: read } = settled.load;
    const last = lastShownRef.current;
    const components = createBrepTableComponents(table, {
      sourceFile,
      geometryHash: settled.key,
      mechanism: last?.components.mechanism,
    });
    const { mechanism, componentIds } = components;
    const isSame =
      last?.pack === pack &&
      last.unitId === unitId &&
      last.components.mechanism === mechanism &&
      [...componentIds].every(([instance, id]) => last.components.componentIds.get(instance) === id);
    return {
      presenter,
      pack,
      components,
      // Most tables have no joints, and a marker for each of thousands of parts takes longer than a frame.
      pose:
        mechanism === undefined
          ? undefined
          : isSame
            ? last.pose
            : createBrepTablePose(pack, { componentIds, unitId, mechanism: mechanism.value }),
      programOutputs: read?.capability === 'traced' ? read.outputs : undefined,
      unitId,
      content: settled.content,
    };
  }, [isWebGpu, presenter, settled, sourceFile, unitId]);
  // oxlint-disable-next-line typescript/no-restricted-types -- React refs use null
  const groupRef = useRef<Group | null>(null);
  const { attachScene, onPointerDown } = useKinematicsViewer({
    unitId,
    scene: shown?.pose?.frame,
    getPickableMeshes: noMeshes,
    getPickedComponentId: pickedComponentId,
    onPosed: drawPose,
  });
  // Its effects run after the load's, so the presenter already shows the table the edges are made for.
  const { handlers, follow } = useBrepTableInteraction({
    shown,
    isReplaced: settled !== undefined && settled.content !== content,
    groupRef,
    unitId,
    enableMatcap,
    enableSurfaces,
    enableLines,
    onModelComponentSecondaryPointerCandidate,
    onUncappedParts,
    onPrimaryPointerDown: onPointerDown,
  });
  const followMeasure = useBrepTableMeasure({ shown, groupRef, unitId, enableSurfaces });
  followRef.current = (moved) => {
    follow(moved);
    followMeasure(moved);
  };
  followPoseRef.current = follow;

  // After both: the pose the joints have, and a step that waited for this table, move its edges too.
  useLayoutEffect(() => {
    // The unit alone can be another one: then what is over the table is the last one's.
    drawnRef.current?.overlay.clear();
    drawnRef.current = undefined;
    if (shown === undefined) {
      return;
    }
    lastShownRef.current = shown;
    drawnRef.current = {
      content: shown.content,
      pose: shown.pose,
      overlay: createBrepTableOverlay(shown.presenter, {
        poseOutputs: shown.pose?.outputs ?? [],
        programOutputs: shown.programOutputs,
        onPosed: (moved) => followPoseRef.current?.(moved),
        onStepped: (moved) => followRef.current?.(moved),
      }),
    };
    drawPose();
    drawStep();
  }, [shown, drawPose, drawStep]);

  // After the load's effect: a source that already holds a step finds the program it belongs to.
  useLayoutEffect(() => {
    if (preview === undefined) {
      return undefined;
    }
    const disconnect = preview.connect((step) => {
      stepRef.current = step;
      if (step === undefined) {
        endPreview();
        return 'waiting';
      }
      return drawStep();
    });
    return () => {
      disconnect();
      stepRef.current = undefined;
      endPreview();
    };
  }, [preview, drawStep, endPreview]);

  // Flushed, so the stage measures the table, and the camera frames it, in the frame that first shows it.
  useFrame(() => {
    const key = unreportedRef.current;
    if (key === undefined) {
      return;
    }
    unreportedRef.current = undefined;
    flushSync(() => {
      graphics.send({
        type: 'brepTablePresented',
        key,
        ...(shown === undefined ? {} : { unitId, manifest: shown.components.manifest }),
      });
    });
  }, reportPriority);

  return (
    <group ref={groupRef} scale={millimetresToMetres} name='TauBrepTable' {...handlers}>
      {/* A refused table draws nothing; the presenter keeps its buffers for the next table that loads. */}
      {shown === undefined ? undefined : <primitive object={shown.presenter.mesh} />}
      {shown?.pose === undefined ? undefined : (
        <primitive key={shown.pose.frame.uuid} ref={attachScene} object={shown.pose.frame} />
      )}
    </group>
  );
}
