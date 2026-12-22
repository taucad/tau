import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync, useFrame, useThree } from '@react-three/fiber';
import type { BrepTableArtifact } from '@taucad/runtime';
import { loadBrepTableInSlices } from '#graphics/three/materials/brep-table-pack.js';
import type {
  BrepTableDeviceLimits,
  BrepTableLoad,
  BrepTableRefusal,
} from '#graphics/three/materials/brep-table-pack.js';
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
 * Not here yet: component pick and selection, edge lines and section (W42), the governor's rungs (no host drives them)
 * and the parameter lanes (W43).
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
}: BrepTableMeshProperties): React.JSX.Element {
  const gl = useThree((state) => state.gl) as unknown as WebGpuRendererLike;
  const invalidate = useThree((state) => state.invalidate);
  // The probe can find an adapter while the renderer still starts on WebGL; only the canvas's backend decides.
  const device = gl.backend?.isWebGPUBackend === true ? gl.backend.device : undefined;
  const isWebGpu = device !== undefined;
  const refusalRef = useRef(onRefusal);
  refusalRef.current = onRefusal;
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
    return loadBrepTableInSlices(content, { limits: device.limits ?? {} }, (next) => {
      loadedRef.current = { content, device, key };
      setLoad(next);
    });
  }, [content, device]);

  useEffect(() => {
    if (load !== undefined) {
      refusalRef.current?.(load.ok ? undefined : load.refusal);
    }
  }, [load]);

  const presenterRef = useRef<BrepTablePresenter | undefined>(undefined);
  const [presenter, setPresenter] = useState<BrepTablePresenter | undefined>(undefined);
  // Declared before the load effect: a remount disposes the presenter, then the load effect creates the next one.
  useLayoutEffect(
    () => () => {
      presenterRef.current?.dispose();
      presenterRef.current = undefined;
    },
    [],
  );
  useLayoutEffect(() => {
    if (load === undefined) {
      return;
    }
    if (load.ok) {
      const kept = presenterRef.current;
      kept?.replace(load.pack);
      const current = kept ?? createBrepTablePresenter(load.pack);
      presenterRef.current = current;
      setPresenter(current);
    }
    // Not the current key: the next artifact can arrive between this load settling and its commit.
    unreportedRef.current = loadedRef.current?.key;
    invalidate();
  }, [load, invalidate]);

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
