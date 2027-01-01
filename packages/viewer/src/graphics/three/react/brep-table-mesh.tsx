import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync, useFrame, useThree } from '@react-three/fiber';
import type { Group } from 'three';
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
import { createBrepTablePreview } from '#graphics/three/materials/brep-table-preview.js';
import type { BrepTableMoved, BrepTablePreview } from '#graphics/three/materials/brep-table-preview.js';
import type {
  BrepTablePresented,
  BrepTablePreviewOutcome,
  BrepTablePreviewSource,
  BrepTablePreviewStep,
} from '#graphics/three/materials/brep-table-preview-source.js';
import type { ModelComponentSecondaryPointerTarget } from '#graphics/three/react/gltf-mesh.jsx';
import { useSectionClip } from '#graphics/three/react/section-clipping-group.jsx';
import { useBrepTableInteraction } from '#graphics/three/react/use-brep-table-interaction.js';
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
  /** The bytes of the artifact on screen, and its program when it has one. */
  const programRef = useRef<Readonly<{ content: Uint8Array<ArrayBuffer>; preview?: BrepTablePreview }> | undefined>(
    undefined,
  );
  /** The words of the last estimate drawn on that artifact: every step of it passes the same ones. */
  const estimateRef = useRef<
    Readonly<{ outputs: BrepTablePreviewStep['outputs']; preview: BrepTablePreview }> | undefined
  >(undefined);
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
  const drawStep = useCallback((): BrepTablePreviewOutcome => {
    const [step, program] = [stepRef.current, programRef.current];
    if (step === undefined || program === undefined || step.content !== program.content) {
      return 'waiting';
    }
    const { outputs } = step;
    if (outputs !== estimateRef.current?.outputs) {
      // Both write the same words, and each brings back only its own.
      estimateRef.current?.preview.clear();
      estimateRef.current = undefined;
      if (outputs !== undefined && presenterRef.current !== undefined) {
        program.preview?.clear();
        const onMoved = (moved: BrepTableMoved): void => followRef.current?.(moved);
        const estimate = createBrepTablePreview(presenterRef.current, outputs, { onMoved, isEstimate: true });
        estimateRef.current = { outputs, preview: estimate };
      }
    }
    const outcome = (outputs === undefined ? program.preview : estimateRef.current?.preview)?.draw(step.plan);
    if (outcome === 'drawn') {
      invalidate();
    }
    return outcome ?? 'waiting';
  }, [invalidate]);
  const endPreview = useCallback((): void => {
    const cleared = [estimateRef.current, programRef.current].map((drawn) => drawn?.preview?.clear());
    estimateRef.current = undefined;
    if (cleared.includes(true)) {
      invalidate();
    }
  }, [invalidate]);

  const sectionClip = useSectionClip();
  const [presenter, setPresenter] = useState<BrepTablePresenter | undefined>(undefined);
  // Declared before the load effect: a remount disposes the presenter, then the load effect creates the next one.
  useLayoutEffect(
    () => () => {
      // The pack outlives the presenter on a remount: it goes back with its committed words.
      estimateRef.current?.preview.clear();
      estimateRef.current = undefined;
      programRef.current?.preview?.clear();
      programRef.current = undefined;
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
    const { load, content: loaded, key, device: loadedFor } = settled;
    const kept = presenterRef.current;
    if (kept !== undefined && (!load.ok || kept.pack() === load.pack)) {
      // The pack stays: a preview of the artifact before this one ends. A new pack replaces its words instead.
      endPreview();
    }
    programRef.current = undefined;
    estimateRef.current = undefined;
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
      programRef.current = {
        content: loaded,
        ...(load.artifact?.capability === 'traced'
          ? {
              preview: createBrepTablePreview(current, load.artifact.outputs, {
                onMoved: (moved) => followRef.current?.(moved),
              }),
            }
          : {}),
      };
    }
    // Not the current key: the next artifact can arrive between this load settling and its commit. An attached program
    // changes no pixel, but the stage measures a new key in a frame of its own, and this is that frame.
    unreportedRef.current = key;
    invalidate();
  }, [settled, invalidate, endPreview, sectionClip]);

  const unitId = deriveModelInteractionUnitId({ sourceFile, geometryHash: settled?.key });
  const shown = useMemo(
    () =>
      isWebGpu && presenter !== undefined && settled?.load.ok === true
        ? {
            presenter,
            pack: settled.load.pack,
            components: createBrepTableComponents(settled.load.table, { sourceFile, geometryHash: settled.key }),
            hasProgram: settled.load.artifact?.capability === 'traced',
          }
        : undefined,
    [isWebGpu, presenter, settled, sourceFile],
  );
  // oxlint-disable-next-line typescript/no-restricted-types -- React refs use null
  const groupRef = useRef<Group | null>(null);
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
  });
  const followMeasure = useBrepTableMeasure({ shown, groupRef, unitId, enableSurfaces });
  followRef.current = (moved) => {
    follow(moved);
    followMeasure(moved);
  };

  // After both: a step that waited for this table moves its edges too.
  useLayoutEffect(() => {
    if (shown !== undefined) {
      drawStep();
    }
  }, [shown, drawStep]);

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
    </group>
  );
}
