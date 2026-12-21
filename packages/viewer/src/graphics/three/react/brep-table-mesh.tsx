import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box3, Sphere, Vector3 } from 'three';
import type { Mesh } from 'three';
import { useThree } from '@react-three/fiber';
import type { BrepTableArtifact } from '@taucad/runtime';
import { loadBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTableDeviceLimits, BrepTableRefusal } from '#graphics/three/materials/brep-table-pack.js';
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

type WebGpuRendererLike = Readonly<{
  backend?: Readonly<{ isWebGPUBackend?: boolean; device?: Readonly<{ limits?: BrepTableDeviceLimits }> }>;
}>;

/**
 * The props of {@link BrepTableMesh}.
 *
 * @public
 */
export type BrepTableMeshProperties = Readonly<{
  /** The `brep-table` artifact on screen. */
  artifact: BrepTableArtifact;
  /** Called when the canvas runs a backend that cannot draw a table (a WebGPU start that fell back to WebGL). */
  onBackendUnsupported?: () => void;
  /**
   * Called once for each artifact's content after it is validated: the refusal when the table is not presented
   * (`BREP_TABLE_INVALID` or a host code), `undefined` when it is.
   */
  onRefusal?: (refusal: BrepTableRefusal | undefined) => void;
}>;

/**
 * The table's bounds in millimetres become the proxy set's: the instanced proxies are unit boxes the vertex stage
 * places, so Three's own bounds of them would be one cubic millimetre, and the stage frames the camera on what it
 * measures.
 *
 * @param mesh - The presenter's proxy set.
 * @param bounds - The header's bounds `[min x, y, z, max x, y, z]`.
 */
const setTableBounds = (mesh: Mesh, bounds: readonly [number, number, number, number, number, number]): void => {
  const box = new Box3(new Vector3(bounds[0], bounds[1], bounds[2]), new Vector3(bounds[3], bounds[4], bounds[5]));
  mesh.geometry.boundingBox = box;
  mesh.geometry.boundingSphere = box.getBoundingSphere(new Sphere());
};

/**
 * Presents a `brep-table` artifact in the scene with the table presenter (BRep WGSL blueprint, W40): each artifact's
 * bytes are validated once on load (`loadBrepTable`, with the device's limits), and one presenter is kept for the
 * mount: a later artifact is a `replace()` of its buffers, never a new shader or pipeline (I2). A table the host does
 * not present is reported through `onRefusal` and nothing is drawn; the mesh view of the same build is unaffected.
 *
 * Bézier-set (kind 7) faces are drawn as evaluated grids, a child of the presenter's mesh (W41).
 *
 * Not here yet: component pick and selection, edge lines and section (W42), the governor's rungs (no host drives them;
 * every rung draws freeform faces as grids until the hardware gate GH) and the parameter lanes (W43).
 *
 * @param props - The table artifact and the host's callbacks.
 * @returns The table's scene group.
 * @public
 */
export function BrepTableMesh({
  artifact,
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

  useEffect(() => {
    if (!isWebGpu) {
      onBackendUnsupported?.();
    }
  }, [isWebGpu, onBackendUnsupported]);

  // Validated once for each content (PA-1 § 6): the viewer narrows a new artifact object on every render, the bytes
  // stay the same array.
  const { content } = artifact;
  const load = useMemo(
    () => (device === undefined ? undefined : loadBrepTable(content, { limits: device.limits ?? {} })),
    [content, device],
  );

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
    if (!load?.ok) {
      return;
    }
    const kept = presenterRef.current;
    kept?.replace(load.pack);
    const current = kept ?? createBrepTablePresenter(load.pack);
    presenterRef.current = current;
    setTableBounds(current.mesh, load.pack.table.header.bounds);
    setPresenter(current);
    invalidate();
  }, [load, invalidate]);

  // A refused table draws nothing; the presenter keeps its buffers for the next table that loads.
  const isDrawn = presenter !== undefined && load?.ok === true;
  return (
    <group scale={millimetresToMetres} name='TauBrepTable'>
      {isDrawn ? <primitive object={presenter.mesh} /> : undefined}
    </group>
  );
}
