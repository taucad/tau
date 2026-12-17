import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type * as THREE from 'three';
import { addAfterEffect, useFrame, useThree } from '@react-three/fiber';
import { useActorRef, useSelector } from '@xstate/react';
import { readFieldProgram } from '@taucad/runtime';
import type { FieldArtifact } from '@taucad/runtime';
import type { FieldProgram } from '@taucad/field-core';
import { FieldTextureBudgetError, createFieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import {
  fieldTraceScale,
  governFieldFrame,
  holdFieldOnScreen,
  initialFieldGovernor,
  isFieldFrameGoverned,
} from '#graphics/three/materials/field-guards.js';
import { createFieldFrameClock } from '#graphics/three/materials/field-frame-timing.js';
import { fieldRestMachine } from '#machines/field-rest.machine.js';
import type { FieldGovernor } from '#graphics/three/materials/field-guards.js';
import {
  endFieldSession,
  noteFieldDrawing,
  noteFieldFrameDrawn,
  noteFieldFrameTime,
  recordFieldCompile,
  recordFieldRung,
  startFieldCompile,
} from '#graphics/three/materials/field-telemetry.js';
import { locateFieldSource } from '@taucad/field-core';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import { checkFieldShader } from '#graphics/three/materials/field-shader-check.js';
import type { FieldShaderCheck, FieldShaderDevice } from '#graphics/three/materials/field-shader-check.js';
import { useFieldClockRef, useGraphics, useGraphicsSelector } from '#hooks/use-graphics.jsx';
import { useSectionClip } from '#graphics/three/react/section-clipping-group.jsx';
import { selectFieldPreview } from '#machines/graphics.machine.js';
import { fieldValuesOnScreen } from '#graphics/three/react/field-mesh.utils.js';
import { selectFieldClockStatus, selectFieldClockValue } from '#machines/field-clock.machine.js';
import type { FieldClockDeclaration, FieldClockRef } from '#machines/field-clock.machine.js';
import { deriveModelInteractionUnitId } from '#machines/model-interaction.machine.js';
import { createFieldComponentManifest } from '#graphics/metadata/field-component-manifest.js';
import { useFieldInteraction } from '#graphics/three/react/use-field-interaction.js';
import { setSectionFieldCap } from '#graphics/three/utils/section-field-caps.js';

/** Module millimetres to Tau's world metres; the stage's render frame sits above this group. */
const millimetresToMetres = 0.001;

/** Longest wall-clock step one clock tick may take, so a stalled or resumed tab does not jump. */
const maxTickMilliseconds = 100;

type FieldMeshProperties = Readonly<{
  /** The field artifact on screen. */
  artifact: FieldArtifact;
  /** The artifact's key, reported to graphics once the field on screen is this artifact's. */
  artifactKey?: string;
  /** The source file of the field, naming its model-interaction unit as a glTF's source file does. */
  sourceFile?: string;
  /** Called when the canvas runs a backend that cannot draw a field (a WebGPU start that fell back to WebGL). */
  onBackendUnsupported?: () => void;
  /**
   * Called with the GPU's issues for a module each time it is checked or governed: none when the GPU accepted it, the
   * compiler's messages on the author's lines when it refused it (the previous field stays on screen), and
   * `RESOURCE_LIMIT` when its textures do not fit or its frames miss the budget at the lowest rung.
   */
  onGpuIssues?: (report: FieldGpuReport) => void;
}>;

/**
 * One GPU issue of a field module, on the author's file and line when the module line has a source span.
 *
 * @public
 */
export type FieldGpuIssue = Readonly<{
  code: 'SHADER_INVALID' | 'RESOURCE_LIMIT';
  severity: 'error' | 'warning';
  message: string;
  file?: string;
  line?: number;
}>;

/**
 * The GPU's issues for one module, published under the `gpu` diagnostics owner beside the kernel's.
 *
 * @public
 */
export type FieldGpuReport = Readonly<{ moduleHash: string; issues: readonly FieldGpuIssue[] }>;

/** The compiler's messages on the author's lines; a message on a generated line names no line (a Tau defect). */
const shaderIssues = (program: FieldProgram, check: FieldShaderCheck): FieldGpuIssue[] =>
  check.messages
    .filter((message) => message.type !== 'info')
    .map((message) => {
      const located =
        message.inModule && message.line > 0
          ? locateFieldSource(program, { line: message.line, column: 1 })
          : undefined;
      return {
        code: 'SHADER_INVALID',
        severity: message.type === 'error' ? 'error' : 'warning',
        message: message.message,
        ...(located === undefined ? {} : { file: located.file, line: located.line }),
      };
    });

type GovernedDevice = FieldShaderDevice & Readonly<{ queue?: Readonly<{ onSubmittedWorkDone: () => Promise<void> }> }>;

type WebGpuRendererLike = Readonly<{
  domElement?: HTMLCanvasElement;
  backend?: Readonly<{ isWebGPUBackend?: boolean; device?: GovernedDevice }>;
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
  sourceFile,
  onBackendUnsupported,
  onGpuIssues,
}: FieldMeshProperties): React.JSX.Element {
  const program = useMemo(() => readFieldProgram(artifact), [artifact]);
  const moduleHash = program.module.hash;
  const programRef = useRef(program);
  programRef.current = program;
  const reportRef = useRef(onGpuIssues);
  reportRef.current = onGpuIssues;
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
    const compile = startFieldCompile();
    let created: FieldPresenter;
    try {
      // The section caps pass draws the cap in the overlay phase, with the mesh caps' tint, hatch and outline.
      created = createFieldPresenter(next, { sceneCap: false });
    } catch (error) {
      if (!(error instanceof FieldTextureBudgetError)) {
        throw error;
      }
      reportRef.current?.({
        moduleHash: next.module.hash,
        issues: [{ code: 'RESOURCE_LIMIT', severity: 'error', message: error.message }],
      });
      return;
    }
    created.mesh.updateMatrixWorld(true);
    const swapIn = async (): Promise<void> => {
      // Three's pipeline build swallows a module the GPU refuses and then draws nothing; the check reads the verdict.
      const [check] = await Promise.all([
        checkFieldShader(device, next),
        gl.compileAsync?.(created.mesh, camera, scene).catch(() => undefined),
      ]);
      if (run.cancelled) {
        created.dispose();
        return;
      }
      reportRef.current?.({ moduleHash: next.module.hash, issues: shaderIssues(next, check) });
      recordFieldCompile(created, { ...compile, ok: check.ok, textures: next.textures?.length ?? 0 });
      if (!check.ok) {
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
  }, [moduleHash, device, invalidate]);

  // The presenter on screen is disposed when the next one replaces it, and on unmount. While it is on screen its module
  // is held, so a lost device quarantines it.
  useLayoutEffect(() => {
    const release = presenter === undefined ? undefined : holdFieldOnScreen(presenter.moduleHash);
    return () => {
      release?.();
      if (presenter !== undefined) {
        endFieldSession(presenter);
        presenter.dispose();
      }
    };
  }, [presenter]);

  // A committed artifact with the same module only writes uniforms; the next frame draws it and reports it presented,
  // with its clock.
  const unreported = useRef<
    | Readonly<{
        key?: string;
        time?: FieldClockDeclaration;
        unitId: string;
        manifest: ReturnType<typeof createFieldComponentManifest>;
      }>
    | undefined
  >(undefined);
  // The field is one unit with one part (contract v0), named as a glTF unit is.
  const unitId = deriveModelInteractionUnitId({ sourceFile, geometryHash: artifactKey });
  const [part] = program.parts;
  // The program the presenter on screen last adopted: its committed values, while another module is requested.
  const adopted = useRef<FieldProgram | undefined>(undefined);
  useLayoutEffect(() => {
    if (presenter?.moduleHash !== program.module.hash) {
      return;
    }
    try {
      presenter.adopt(program);
    } catch (error) {
      if (!(error instanceof FieldTextureBudgetError)) {
        throw error;
      }
      reportRef.current?.({
        moduleHash: program.module.hash,
        issues: [{ code: 'RESOURCE_LIMIT', severity: 'error', message: error.message }],
      });
      return;
    }
    adopted.current = program;
    const { time } = program;
    unreported.current = {
      unitId,
      manifest: createFieldComponentManifest(program.parts[0], {
        ...(sourceFile === undefined ? {} : { sourceFile }),
        ...(artifactKey === undefined ? {} : { geometryHash: artifactKey }),
      }),
      ...(artifactKey === undefined ? {} : { key: artifactKey }),
      ...(time === undefined
        ? {}
        : { time: { default: time.default, ...(time.loop === undefined ? {} : { loop: time.loop }) } }),
    };
    invalidate();
  }, [presenter, program, artifactKey, sourceFile, unitId, invalidate]);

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
  useFieldGovernor(presenter, { device, renderer: gl, clockRef, reportRef });

  const sectionClip = useSectionClip();
  const handlers = useFieldInteraction({ presenter, groupRef, unitId, part });

  // The section caps pass caps the field from its presenter, tinted by its part's hover and selection.
  useLayoutEffect(() => {
    if (presenter === undefined) {
      return undefined;
    }
    setSectionFieldCap(presenter.mesh, {
      cap: presenter.sectionCap,
      owner: { unitId, componentId: part.id },
    });
    invalidate();
    return () => {
      setSectionFieldCap(presenter.mesh, undefined);
    };
  }, [invalidate, part.id, presenter, unitId]);

  // The module-to-world matrix follows the render frame above the group; the section follows the viewer's clip, which
  // the clipping group writes before the frame draws.
  useFrame(() => {
    const group = groupRef.current;
    if (!group || !presenter) {
      return;
    }
    presenter.writeSection(sectionClip);
    if (unreported.current !== undefined) {
      graphics.send({ type: 'fieldPresented', ...unreported.current });
      unreported.current = undefined;
    }
    group.updateWorldMatrix(true, false);
    presenter.setModuleToWorld(group.matrixWorld);
  });

  return (
    <group
      ref={groupRef}
      scale={millimetresToMetres}
      name='TauField'
      onPointerMove={handlers.onPointerMove}
      onPointerOut={handlers.onPointerOut}
      onClick={handlers.onClick}
      onPointerMissed={handlers.onPointerMissed}
    >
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
    noteFieldFrameDrawn(presenter);
    const now = performance.now();
    const last = lastFrameAt.current;
    const isRunning = advanceFieldClock(clockRef, presenter, {
      elapsedMilliseconds: last === undefined ? undefined : now - last,
      canRun: document.visibilityState !== 'hidden' && isOnScreen.current,
    });
    lastFrameAt.current = isRunning ? now : undefined;
    if (isRunning) {
      if (last !== undefined) {
        noteFieldDrawing(presenter, now - last);
      }
      invalidate();
    }
  });
}

/**
 * The frame governor (blueprint section 4.4): after each frame it times the GPU work that frame submitted, and steps
 * the presenter's step cap down a rung after two frames over budget, back up after a run of fast ones. When the
 * lowest rung still misses the budget the clock pauses and the module reports `RESOURCE_LIMIT`; the field still draws.
 * A frame below the full cap draws the rays that ran out of steps as surface, where they came closest to it, so its
 * silhouettes may carry a fringe of a few pixels; once no frame follows it the field rest actor asks for one more at
 * the full cap, which the governor does not time: the picture at rest is the sharp one, and the next moving frame
 * takes the rung again.
 *
 * The governor times the passes that marched the field with timestamp queries where the device has them, otherwise
 * the submitted-work envelope (`field-frame-timing.ts`). It times nothing for a short while after the presenter starts
 * drawing or the canvas resizes, and a run of frames within budget clears an exhausted governor and its issue; the
 * paused clock stays paused until a person plays it (acceptance review bug B3).
 *
 * @param presenter - The presenter on screen.
 * @param host - The canvas's WebGPU device and renderer, the view's field clock (paused when the budget cannot be met)
 * and the host's GPU issue callback.
 */
function useFieldGovernor(
  presenter: FieldPresenter | undefined,
  {
    device,
    renderer,
    clockRef,
    reportRef,
  }: Readonly<{
    device: GovernedDevice | undefined;
    renderer: unknown;
    clockRef: FieldClockRef;
    reportRef: Readonly<{ current: ((report: FieldGpuReport) => void) | undefined }>;
  }>,
): void {
  const invalidate = useThree((state) => state.invalidate);
  const governor = useRef(initialFieldGovernor);
  const applied = useRef(initialFieldGovernor);
  // The frame at rest: asked for once frames stop below the full cap, and whether the frame just drawn was it.
  const rest = useRef({ isPending: false, isDrawn: false });
  // Whether this canvas drew since the last after-render hook, which runs for every canvas's frames.
  const isFrameDrawn = useRef(false);
  // When the presenter started drawing or the canvas last resized: frames before the quiet window ends are not governed.
  const quietSince = useRef(0);
  const size = useThree((state) => state.size);
  useEffect(() => {
    quietSince.current = performance.now();
  }, [size.width, size.height]);
  const restLogic = useMemo(
    () =>
      fieldRestMachine.provide({
        actions: {
          requestRestFrame: () => {
            rest.current.isPending = true;
            invalidate();
          },
        },
      }),
    [invalidate],
  );
  const restActor = useActorRef(restLogic);

  useEffect(() => {
    governor.current = initialFieldGovernor;
    applied.current = initialFieldGovernor;
    rest.current = { isPending: false, isDrawn: false };
    isFrameDrawn.current = false;
    presenter?.setStepShare(1);
    quietSince.current = performance.now();
    if (presenter === undefined || device?.queue === undefined) {
      return;
    }
    const clock = createFieldFrameClock(renderer, presenter.mesh);
    const live = { stopped: false };
    const measure = async (): Promise<void> => {
      const isRestFrame = rest.current.isDrawn;
      rest.current.isDrawn = false;
      const isGoverned = isFieldFrameGoverned(performance.now(), quietSince.current);
      const timing = await clock.measure();
      if (live.stopped || timing === undefined) {
        return;
      }
      noteFieldFrameTime(presenter, { ...timing, scale: fieldTraceScale });
      if (isRestFrame || !isGoverned) {
        return;
      }
      const milliseconds = timing.traceMilliseconds;
      const next = governFieldFrame(governor.current, milliseconds);
      if (next.rung !== governor.current.rung || next.isExhausted !== governor.current.isExhausted) {
        recordFieldRung(presenter, {
          rung: next.rung,
          frameMilliseconds: milliseconds,
          isExhausted: next.isExhausted,
          timing: timing.method,
          scale: fieldTraceScale,
        });
      }
      governor.current = next;
      if (next.rung !== applied.current.rung || next.isExhausted !== applied.current.isExhausted) {
        invalidate();
      }
    };
    const stop = addAfterEffect(() => {
      // Another canvas's frame neither times this field nor consumes its frame at rest.
      if (!isFrameDrawn.current) {
        return;
      }
      isFrameDrawn.current = false;
      // async-iife: bootstrap -- the after-render hook cannot await; the next frame reads what the timing found.
      void measure();
    });
    return () => {
      live.stopped = true;
      stop();
      clock.dispose();
    };
  }, [presenter, device, renderer, invalidate]);

  useFrame(() => {
    applyFieldGovernor(presenter, { clockRef, report: reportRef.current }, { governor, applied });
    if (presenter === undefined) {
      return;
    }
    isFrameDrawn.current = true;
    const isRestFrame = rest.current.isPending;
    rest.current.isPending = false;
    rest.current.isDrawn = isRestFrame;
    // The step cap is fixed: every frame, governed or at rest, marches with the full cap (owner ruling 2026-12-16).
    restActor.send({ type: 'frameDrawn', isComplete: true });
  });
}

/**
 * Apply a governor change on the frame after it was measured: its rung's telemetry, the clock and the issue.
 *
 * @param presenter - The presenter on screen.
 * @param host - The view's field clock and the host's GPU issue callback.
 * @param state - The measured and the applied governor.
 */
const applyFieldGovernor = (
  presenter: FieldPresenter | undefined,
  { clockRef, report }: Readonly<{ clockRef: FieldClockRef; report: ((report: FieldGpuReport) => void) | undefined }>,
  { governor, applied }: Readonly<{ governor: { current: FieldGovernor }; applied: { current: FieldGovernor } }>,
): void => {
  const next = governor.current;
  if (presenter === undefined || next === applied.current) {
    return;
  }
  if (next.isExhausted && !applied.current.isExhausted) {
    clockRef.send({ type: 'pause' });
    report?.({
      moduleHash: presenter.moduleHash,
      issues: [
        {
          code: 'RESOURCE_LIMIT',
          severity: 'warning',
          message:
            'This field takes too long to draw on this GPU, even with fewer march steps. The clock is paused; ' +
            'simplify the field or narrow its bounds.',
        },
      ],
    });
  }
  if (!next.isExhausted && applied.current.isExhausted) {
    // A run of frames within budget: the issue clears. The clock stays paused until a person plays it.
    report?.({ moduleHash: presenter.moduleHash, issues: [] });
  }
  applied.current = next;
};
