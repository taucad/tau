import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { readFieldProgram } from '@taucad/runtime';
import type { FieldArtifact } from '@taucad/runtime';
import { createFieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';

/** Module millimetres to Tau's world metres; the stage's render frame sits above this group. */
const millimetresToMetres = 0.001;

type FieldMeshProperties = Readonly<{
  /** The field artifact on screen. */
  artifact: FieldArtifact;
}>;

/**
 * Presents a field artifact in the scene: one presenter per `module.hash`, adopted in place for each committed
 * artifact with the same hash (blueprint section 4.4). A new module compiles while the previous one stays on screen,
 * and replaces it once its pipelines are built. Needs the WebGPU renderer; the caller decides that.
 *
 * @param props - The field artifact.
 * @returns The field's scene group.
 * @public
 */
export function FieldMesh({ artifact }: FieldMeshProperties): React.JSX.Element {
  const program = useMemo(() => readFieldProgram(artifact), [artifact]);
  const moduleHash = program.module.hash;
  const programRef = useRef(program);
  programRef.current = program;
  // oxlint-disable-next-line typescript/no-restricted-types -- React refs use null
  const groupRef = useRef<THREE.Group | null>(null);
  const gl = useThree((state) => state.gl);
  const camera = useThree((state) => state.camera);
  const scene = useThree((state) => state.scene);
  const invalidate = useThree((state) => state.invalidate);
  const [presenter, setPresenter] = useState<FieldPresenter | undefined>(undefined);

  // One presenter per module: compile it off the frame path, then swap it in.
  useEffect(() => {
    const run = { cancelled: false };
    const created = createFieldPresenter(programRef.current);
    created.mesh.updateMatrixWorld(true);
    const compile = (gl as Partial<{ compileAsync: (...input: unknown[]) => Promise<unknown> }>).compileAsync;
    const swapIn = async (): Promise<void> => {
      try {
        await compile?.call(gl, created.mesh, camera, scene);
      } catch {
        // A pipeline that fails to build reports through the renderer's own error path; the draw retries it.
      }
      if (run.cancelled) {
        created.dispose();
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
  }, [moduleHash, gl, invalidate]);

  // The presenter on screen is disposed when the next one replaces it, and on unmount.
  useLayoutEffect(
    () => () => {
      presenter?.dispose();
    },
    [presenter],
  );

  // A committed artifact with the same module only writes uniforms.
  useLayoutEffect(() => {
    if (presenter?.moduleHash === program.module.hash) {
      presenter.adopt(program);
      invalidate();
    }
  }, [presenter, program, invalidate]);

  // The module-to-world matrix follows the render frame above the group.
  useFrame(() => {
    const group = groupRef.current;
    if (!group || !presenter) {
      return;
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
