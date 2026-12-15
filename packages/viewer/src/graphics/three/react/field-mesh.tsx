import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { useSelector } from '@xstate/react';
import { readFieldProgram } from '@taucad/runtime';
import type { FieldArtifact } from '@taucad/runtime';
import type { FieldProgram } from '@taucad/field-core';
import { createFieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import { checkFieldShader } from '#graphics/three/materials/field-shader-check.js';
import type { FieldShaderCheck, FieldShaderDevice } from '#graphics/three/materials/field-shader-check.js';
import { useFieldClockRef, useGraphics, useGraphicsSelector } from '#hooks/use-graphics.jsx';
import { selectFieldPreview } from '#machines/graphics.machine.js';
import { fieldValuesOnScreen } from '#graphics/three/react/field-mesh.utils.js';
import { selectFieldClockStatus, selectFieldClockValue } from '#machines/field-clock.machine.js';
import type { FieldClockDeclaration, FieldClockRef } from '#machines/field-clock.machine.js';

/** Module millimetres to Tau's world metres; the stage's render frame sits above this group. */
const millimetresToMetres = 0.001;

/** Longest wall-clock step one clock tick may take, so a stalled or resumed tab does not jump. */
const maxTickMilliseconds = 100;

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
  domElement?: HTMLCanvasElement;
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
  const clockRef = useFieldClockRef();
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

  // A committed artifact with the same module only writes uniforms; the next frame draws it and reports it presented,
  // with its clock.
  const unreported = useRef<Readonly<{ key?: string; time?: FieldClockDeclaration }> | undefined>(undefined);
  // The program the presenter on screen last adopted: its committed values, while another module is requested.
  const adopted = useRef<FieldProgram | undefined>(undefined);
  useLayoutEffect(() => {
    if (presenter?.moduleHash !== program.module.hash) {
      return;
    }
    presenter.adopt(program);
    adopted.current = program;
    const { time } = program;
    unreported.current = {
      ...(artifactKey === undefined ? {} : { key: artifactKey }),
      ...(time === undefined
        ? {}
        : { time: { default: time.default, ...(time.loop === undefined ? {} : { loop: time.loop }) } }),
    };
    invalidate();
  }, [presenter, program, artifactKey, invalidate]);

  // A drag sample of this artifact writes its slots: no kernel run, shader or pipeline (uniform preview lane). When the
  // drag ends without a commit, the committed values return, also to a presenter kept while another module compiles.
  const preview = useGraphicsSelector(selectFieldPreview);
  useLayoutEffect(() => {
    if (presenter === undefined) {
      return;
    }
    const values = fieldValuesOnScreen({
      moduleHash: presenter.moduleHash,
      program,
      adopted: adopted.current,
      preview,
      artifactKey,
    });
    if (values === undefined) {
      return;
    }
    presenter.writeValues(values);
    invalidate();
  }, [presenter, program, preview, artifactKey, invalidate]);

  useFieldClockFrames(clockRef, presenter, gl.domElement);

  // The module-to-world matrix follows the render frame above the group.
  useFrame(() => {
    const group = groupRef.current;
    if (!group || !presenter) {
      return;
    }
    if (unreported.current !== undefined) {
      graphics.send({ type: 'fieldPresented', ...unreported.current });
      unreported.current = undefined;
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

/**
 * What the canvas must show of the clock: `'playing'` while it plays, whose frames ask for the next themselves, and
 * otherwise its value, which a pause, reset or seek changes.
 *
 * @param snapshot - The clock's snapshot.
 * @returns The value to draw, or `'playing'`.
 */
const selectFieldClockDemand = (snapshot: ReturnType<FieldClockRef['getSnapshot']>): number | 'playing' | undefined =>
  selectFieldClockStatus(snapshot) === 'playing' ? 'playing' : selectFieldClockValue(snapshot);

/**
 * One frame of the field clock: a tick while it runs, then the value every pass of the frame reads.
 *
 * @param clockRef - The view's field clock.
 * @param presenter - The presenter on screen.
 * @param frame - The frame: wall-clock time since the last running frame (`undefined` for the first), and whether
 * the document is visible and the view is on screen.
 * @returns Whether the clock is running, so the next frame is wanted.
 */
const advanceFieldClock = (
  clockRef: FieldClockRef,
  presenter: FieldPresenter,
  { elapsedMilliseconds, canRun }: Readonly<{ elapsedMilliseconds: number | undefined; canRun: boolean }>,
): boolean => {
  const isRunning = canRun && selectFieldClockStatus(clockRef.getSnapshot()) === 'playing';
  if (isRunning && elapsedMilliseconds !== undefined) {
    clockRef.send({ type: 'tick', elapsed: Math.min(elapsedMilliseconds, maxTickMilliseconds) / 1000 });
  }
  const snapshot = clockRef.getSnapshot();
  // A stopped clock rests at the program's default, which an adopted program may change.
  presenter.setTime(selectFieldClockStatus(snapshot) === 'stopped' ? undefined : selectFieldClockValue(snapshot));
  return isRunning;
};

/**
 * Drives the field clock from the render loop (blueprint section 4.11). The canvas stays on demand: it asks for the
 * next frame after each presented one only while all five conditions hold (the field on screen declares a clock, the
 * clock plays, the document is visible and the view is on screen, the pipeline is ready, and the module is not
 * quarantined). Each frame writes the one clock value every pass of that frame reads.
 *
 * @param clockRef - The view's field clock.
 * @param presenter - The presenter on screen; `undefined` until its pipeline is ready.
 * @param canvas - The canvas, whose visibility on screen gates the frames.
 */
function useFieldClockFrames(
  clockRef: FieldClockRef,
  presenter: FieldPresenter | undefined,
  canvas: HTMLCanvasElement | undefined,
): void {
  const invalidate = useThree((state) => state.invalidate);
  const lastFrameAt = useRef<number | undefined>(undefined);
  const isOnScreen = useRef(true);

  // A play, pause, reset or seek shows at once; while playing, each frame asks for the next.
  const demand = useSelector(clockRef, selectFieldClockDemand);
  useEffect(() => {
    invalidate();
  }, [demand, invalidate]);

  useEffect(() => {
    const resume = (): void => {
      invalidate();
    };
    document.addEventListener('visibilitychange', resume);
    if (canvas === undefined || typeof IntersectionObserver === 'undefined') {
      return () => {
        document.removeEventListener('visibilitychange', resume);
      };
    }
    const observer = new IntersectionObserver((entries) => {
      isOnScreen.current = entries.some((entry) => entry.isIntersecting);
      resume();
    });
    observer.observe(canvas);
    return () => {
      document.removeEventListener('visibilitychange', resume);
      observer.disconnect();
    };
  }, [canvas, invalidate]);

  useFrame(() => {
    if (!presenter) {
      return;
    }
    const now = performance.now();
    const last = lastFrameAt.current;
    const isRunning = advanceFieldClock(clockRef, presenter, {
      elapsedMilliseconds: last === undefined ? undefined : now - last,
      canRun: document.visibilityState !== 'hidden' && isOnScreen.current,
    });
    lastFrameAt.current = isRunning ? now : undefined;
    if (isRunning) {
      invalidate();
    }
  });
}
