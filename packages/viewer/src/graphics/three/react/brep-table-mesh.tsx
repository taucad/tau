import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync, useFrame, useThree } from '@react-three/fiber';
import type { BrepTableArtifact } from '@taucad/runtime';
import { loadBrepTableInSlices } from '#graphics/three/materials/brep-table-pack.js';
import type {
  BrepTableDeviceLimits,
  BrepTableLoad,
  BrepTableRefusal,
} from '#graphics/three/materials/brep-table-pack.js';
import { createBrepTablePreview } from '#graphics/three/materials/brep-table-preview.js';
import type { BrepTablePreview } from '#graphics/three/materials/brep-table-preview.js';
import type {
  BrepTablePresented,
  BrepTablePreviewOutcome,
  BrepTablePreviewSource,
  BrepTablePreviewStep,
} from '#graphics/three/materials/brep-table-preview-source.js';
import { useGraphics } from '#hooks/use-graphics.jsx';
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

/** Table millimetres to Tau's world metres; the stage's render frame sits above this group (as for a field). */
const millimetresToMetres = 0.001;

/** Runs before the stage's own frame callback, which measures the bounds: this module's report comes first. */
const reportPriority = -1;

type WebGpuRendererLike = Readonly<{
  backend?: Readonly<{
    isWebGPUBackend?: boolean;
    device?: Readonly<{ limits?: BrepTableDeviceLimits }>;
  }>;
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
  /** Called when the canvas runs a backend that cannot draw a table (a WebGPU start that fell back to WebGL). */
  onBackendUnsupported?: () => void;
  /**
   * Called once for each artifact's content after it is validated: the refusal when the table is not presented
   * (`BREP_TABLE_INVALID` or a host code), `undefined` when it is.
   */
  onRefusal?: (refusal: BrepTableRefusal | undefined) => void;
  /**
   * The steps of a parameter drag (W43), drawn without a React render while the artifact they were planned from is on
   * screen. A later artifact replaces whatever is previewed. Keep one source for the life of the viewer.
   */
  preview?: BrepTablePreviewSource;
  /** Called once for each artifact's content whose table is on screen, with what was read from it. */
  onPresented?: (presented: BrepTablePresented) => void;
}>;

/**
 * Presents a `brep-table` artifact in the scene with the table presenter (BRep WGSL blueprint, W40): each artifact's
 * bytes are validated once on load (`loadBrepTableInSlices`, with the device's limits; the table before it stays drawn
 * for the frames a table of many thousand patches takes), and one presenter is kept for the mount: a later artifact is
 * a `replace()` of its buffers, never a new shader or pipeline (I2). A table the host does not present is reported
 * through `onRefusal` and nothing is drawn; the mesh view of the same build is unaffected.
 *
 * Bézier-set (kind 7) faces are drawn as evaluated grids, a child of the presenter's mesh (W41).
 *
 * A parametric artifact is drawn as its table; a second answer that holds the table on screen adds its program and
 * draws nothing. The steps of `preview` then write the program's values into the words on screen (W43): no React render,
 * no compile, one frame a step.
 *
 * Not here yet: component pick and selection, edge lines and section (W42), and the governor's rungs (no host drives them).
 *
 * @param props - The table artifact and the host's callbacks.
 * @returns The table's scene group.
 * @public
 */
export function BrepTableMesh({
  artifact,
  artifactKey,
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
  /** Whether the presenter's table is drawn: not before the first load, nor after a refusal. */
  const isShownRef = useRef(false);
  /** The program of the artifact on screen, and the bytes it came with. */
  const programRef = useRef<Readonly<{ content: Uint8Array<ArrayBuffer>; preview: BrepTablePreview }> | undefined>(
    undefined,
  );
  /** The last step, kept for the artifact it belongs to. */
  const stepRef = useRef<BrepTablePreviewStep | undefined>(undefined);

  // Validated once for each content (PA-1 § 6): the viewer narrows a new artifact object on every render, the bytes
  // stay the same array.
  const { content } = artifact;
  const [load, setLoad] = useState<BrepTableLoad | undefined>(undefined);
  /** What `load` is the result of, with the key its artifact had when the load started. */
  const loadedRef = useRef<
    Readonly<{ content: typeof content; device: typeof device; key: typeof artifactKey }> | undefined
  >(undefined);
  // Before the presenter's effect, so a table that fits one slice is on the presenter in the commit that brought it.
  useLayoutEffect(() => {
    if (device === undefined || (loadedRef.current?.content === content && loadedRef.current.device === device)) {
      return undefined;
    }
    const key = keyRef.current;
    return loadBrepTableInSlices(
      content,
      { limits: device.limits ?? {}, shown: presenterRef.current?.pack() },
      (next) => {
        loadedRef.current = { content, device, key };
        setLoad(next);
      },
    );
  }, [content, device]);

  useEffect(() => {
    if (load !== undefined) {
      refusalRef.current?.(load.ok ? undefined : load.refusal);
      if (load.ok && loadedRef.current !== undefined) {
        const { artifact: read } = load;
        presentedRef.current?.({
          content: loadedRef.current.content,
          table: read?.table ?? load.pack.table,
          ...(read === undefined ? {} : { artifact: read }),
        });
      }
    }
  }, [load]);

  const drawStep = useCallback((): BrepTablePreviewOutcome => {
    const [step, program] = [stepRef.current, programRef.current];
    if (step === undefined || program === undefined || step.content !== program.content) {
      return 'waiting';
    }
    const outcome = program.preview.draw(step.plan);
    if (outcome === 'drawn') {
      invalidate();
    }
    return outcome;
  }, [invalidate]);
  const endPreview = useCallback((): void => {
    if (programRef.current?.preview.clear() === true) {
      invalidate();
    }
  }, [invalidate]);

  const [presenter, setPresenter] = useState<BrepTablePresenter | undefined>(undefined);
  // Declared before the load effect: a remount disposes the presenter, then the load effect creates the next one.
  useLayoutEffect(
    () => () => {
      // The pack outlives the presenter on a remount: it goes back with its committed words.
      programRef.current?.preview.clear();
      programRef.current = undefined;
      presenterRef.current?.dispose();
      presenterRef.current = undefined;
      isShownRef.current = false;
    },
    [],
  );
  useLayoutEffect(() => {
    if (load === undefined) {
      return;
    }
    const kept = presenterRef.current;
    const isAttached = load.ok && isShownRef.current && kept?.pack() === load.pack;
    if (kept !== undefined && (!load.ok || kept.pack() === load.pack)) {
      // The pack stays: a preview of the artifact before this one ends. A new pack replaces its words instead.
      endPreview();
    }
    programRef.current = undefined;
    if (load.ok) {
      const current = kept ?? createBrepTablePresenter(load.pack);
      if (kept !== undefined && kept.pack() !== load.pack) {
        kept.replace(load.pack);
      }
      presenterRef.current = current;
      setPresenter(current);
      if (loadedRef.current !== undefined && load.artifact?.capability === 'traced') {
        programRef.current = {
          content: loadedRef.current.content,
          preview: createBrepTablePreview(current, load.artifact.outputs),
        };
      }
    }
    isShownRef.current = load.ok;
    // Not the current key: the next artifact can arrive between this load settling and its commit.
    const key = loadedRef.current?.key;
    if (isAttached && unreportedRef.current === undefined) {
      // The picture is the one on screen: no frame is asked for, so none will tell the machine.
      if (key !== undefined) {
        graphics.send({ type: 'brepTablePresented', key });
      }
    } else {
      // An attached table whose first frame is still to come is told of by that frame.
      unreportedRef.current = key;
      if (!isAttached) {
        invalidate();
      }
    }
    drawStep();
  }, [load, invalidate, graphics, drawStep, endPreview]);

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
      graphics.send({ type: 'brepTablePresented', key });
    });
  }, reportPriority);

  // A refused table draws nothing; the presenter keeps its buffers for the next table that loads.
  const isDrawn = isWebGpu && presenter !== undefined && load?.ok === true;
  return (
    <group scale={millimetresToMetres} name='TauBrepTable'>
      {isDrawn ? <primitive object={presenter.mesh} /> : undefined}
    </group>
  );
}
