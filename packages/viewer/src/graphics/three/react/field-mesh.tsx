import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { readFieldProgram } from '@taucad/runtime';
import type { FieldArtifact } from '@taucad/runtime';
import { createFieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import { checkFieldShader } from '#graphics/three/materials/field-shader-check.js';
import type { FieldShaderCheck, FieldShaderDevice } from '#graphics/three/materials/field-shader-check.js';
import { useGraphics } from '#hooks/use-graphics.jsx';

/** Module millimetres to Tau's world metres; the stage's render frame sits above this group. */
const millimetresToMetres = 0.001;

type FieldMeshProperties = Readonly<{
  /** The field artifact on screen. */
  artifact: FieldArtifact;
  /** The artifact's key, reported to graphics once the field on screen is this artifact's. */
  artifactKey?: string;
  /** Called when the canvas runs a backend that cannot draw a field (a WebGPU start that fell back to WebGL). */
  onBackendUnsupported?: () => void;
  /** Called with the GPU's verdict when a new module fails it; the previous field stays on screen. */
  onShaderRefused?: (check: FieldShaderCheck) => void;
}>;

type WebGpuRendererLike = Readonly<{
  backend?: Readonly<{ isWebGPUBackend?: boolean; device?: FieldShaderDevice }>;
  compileAsync?: (...input: unknown[]) => Promise<unknown>;
}>;

/**
 * Presents a field artifact in the scene: one presenter per `module.hash`, adopted in place for each committed
 * artifact with the same hash (blueprint section 4.4). A new module compiles while the previous one stays on screen,
 * and replaces it once its pipelines are built and the GPU accepts the module with Tau's glue.
 *
 * @param props - The field artifact and its key.
 * @returns The field's scene group.
 * @public
 */
export function FieldMesh({
  artifact,
  artifactKey,
  onBackendUnsupported,
  onShaderRefused,
}: FieldMeshProperties): React.JSX.Element {
  const program = useMemo(() => readFieldProgram(artifact), [artifact]);
  const moduleHash = program.module.hash;
  const programRef = useRef(program);
  programRef.current = program;
  const refusedRef = useRef(onShaderRefused);
  refusedRef.current = onShaderRefused;
  // oxlint-disable-next-line typescript/no-restricted-types -- React refs use null
  const groupRef = useRef<THREE.Group | null>(null);
  const gl = useThree((state) => state.gl) as unknown as WebGpuRendererLike;
  const camera = useThree((state) => state.camera);
  const scene = useThree((state) => state.scene);
  const invalidate = useThree((state) => state.invalidate);
  const graphics = useGraphics();
  const [presenter, setPresenter] = useState<FieldPresenter | undefined>(undefined);
  // The probe can find an adapter while the renderer still starts on WebGL; only the canvas's backend decides.
  const device = gl.backend?.isWebGPUBackend === true ? gl.backend.device : undefined;

  useEffect(() => {
    if (!device) {
      onBackendUnsupported?.();
    }
  }, [device, onBackendUnsupported]);

  // One presenter per module: compile it off the frame path, then swap it in once the GPU has accepted it.
  useEffect(() => {
    if (!device) {
      return;
    }
    const run = { cancelled: false };
    const next = programRef.current;
    const created = createFieldPresenter(next);
    created.mesh.updateMatrixWorld(true);
    const swapIn = async (): Promise<void> => {
      // Three's pipeline build swallows a module the GPU refuses and then draws nothing; the check reads the verdict.
      const [check] = await Promise.all([
        checkFieldShader(device, next),
        gl.compileAsync?.(created.mesh, camera, scene).catch(() => undefined),
      ]);
      if (run.cancelled || !check.ok) {
        created.dispose();
        if (!run.cancelled) {
          refusedRef.current?.(check);
        }
        return;
      }
      setPresenter(created);
      invalidate();
    };
    void swapIn();
    return () => {
      run.cancelled = true;
    };
    // The camera and scene only seed the warm-up compile; a new one must not rebuild the module.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed by the compile identity alone.
  }, [moduleHash, device, invalidate]);

  // The presenter on screen is disposed when the next one replaces it, and on unmount.
  useLayoutEffect(
    () => () => {
      presenter?.dispose();
    },
    [presenter],
  );

  // A committed artifact with the same module only writes uniforms; the next frame draws it and reports it presented.
  const unreportedKey = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (presenter?.moduleHash !== program.module.hash) {
      return;
    }
    presenter.adopt(program);
    unreportedKey.current = artifactKey;
    invalidate();
  }, [presenter, program, artifactKey, invalidate]);

  // The module-to-world matrix follows the render frame above the group.
  useFrame(() => {
    const group = groupRef.current;
    if (!group || !presenter) {
      return;
    }
    if (unreportedKey.current !== undefined) {
      graphics.send({ type: 'fieldPresented', key: unreportedKey.current });
      unreportedKey.current = undefined;
    }
    group.updateWorldMatrix(true, false);
    presenter.setModuleToWorld(group.matrixWorld);
  });

  return (
    <group ref={groupRef} scale={millimetresToMetres} name='TauField'>
      {presenter ? <primitive object={presenter.mesh} /> : undefined}
    </group>
  );
}
