/**
 * The controls adapter: the only listener on a canvas's `camera-controls` instance (charter I9), and the driver that
 * presents the view's camera on the canvas (charter I3).
 *
 * A canvas hands graphics this adapter once its renderer exists (`controlsAttached`), and graphics stops it with the
 * canvas. The `camera-controls` instance, its DOM surface, the R3F root and the native cameras live in the adapter's
 * closure, never in a machine's context (charter D4).
 *
 * The controls listen on R3F's event source when the canvas has one, else on the canvas.
 *
 * Controls to camera:
 * - `controlstart`, `controlend`: `interactionStarted`, `interactionEnded`, sent back to graphics, which forwards them to
 *   the camera and owns click and hover suppression.
 * - `control`: `interactionMoved`, once per gesture.
 * - `update`: `poseObserved` with the source `input`, sent to the camera. When the pose calls for a new render frame
 *   (a far pan or a deep zoom) the frame rides on the same event, so one gesture step is one camera change.
 * - `transitionstart`, `wake`, `update`, `control`, `controlstart`: a render request.
 *
 * Graphics to controls: `navigate`, one orbit, pan or zoom step from a navigation key, moves the
 * controls at once; the next frame's `update` reports the pose with the source `input`, as a drag's does.
 *
 * Camera to canvas, once per presented change: the controls, the retained consumers, the raycaster clipping and R3F's
 * camera. The controls are written for every change except the one this adapter's own `update` reported (the person's
 * gesture, which the controls already hold), unless that change also brought a new render frame or a new native camera.
 * A pose another sender reports with the source `input` (a restored or adopted view) is written like any other. For an
 * orthographic gesture the controls are handed the presented zoom and camera-to-target distance, since the rig presents
 * the span through the frustum, places the camera at the distance the camera derives per view, and `camera-controls`
 * forces its own zoom and radius on every update. Each
 * write is stamped with the change's revision so the `update` it causes is an echo the camera ignores.
 *
 * Each frame, at `tickPriority` (after the canvas reports its surface and before the render), the adapter follows the
 * root's event source and steps the controls, unless they are disabled or the canvas's view cube holds its interaction
 * lock.
 *
 * Orbit style (roll Finding 10): in Free orbit, after each step of a held orbit drag, the controls take the camera's
 * screen up as their orbit axis (`applyCameraUp`, which keeps the view), so the drag never reaches a pole and turns
 * through it. Switching to Turntable gives the camera the scene's up again through the camera actor (`setUpDirection`).
 * Turntable has no roll (roll ruling E), so the driver also straightens a rolled pose it presents in Turntable that
 * neither its own controls nor the view cube made (a restored seed, an adopted record, another sender's pose): the
 * camera keeps the direction and takes the scene up, as the switch does. An automatic change is straightened as one
 * (`adoptPersistedPose` with the up direction, never saved, I7); a person's as one (`setUpDirection`). A view along
 * the scene up keeps its roll, as `setUpDirection` keeps it there.
 */
import type { RootState } from '@react-three/fiber';
import type { Mesh } from 'three';
import CameraControlsImpl from 'camera-controls';
import {
  Box3,
  MathUtils,
  Matrix4,
  OrthographicCamera,
  Quaternion,
  Raycaster,
  Sphere,
  Spherical,
  Vector2,
  Vector3,
  Vector4,
} from 'three';
import { createCallbackLogic } from 'xstate';
import { perspectiveVerticalSpan, resolveCameraUp } from '@taucad/camera';
import type { CameraVector } from '@taucad/camera';
import type { CameraDriverSnapshot, CameraSource } from '@taucad/camera/machine';
import { resolveMetersPerRenderUnit, shouldRebaseRenderFrame, shouldRescaleRenderFrame } from '@taucad/spatial';
import type { RenderFrame } from '@taucad/spatial';
import type { ThreeCamera, ThreeCameraRig } from '@taucad/three/camera';
import { fromThreeRenderPoint, toThreeRenderPoint } from '@taucad/three/spatial';
import { attachCameraWheelRouter } from '#graphics/three/controls/camera-wheel-router.js';
import { attachOverlayPressGuard } from '#graphics/three/controls/overlay-press-guard.js';
import { applyCameraNavigationStep } from '#graphics/three/controls/camera-navigation.js';
import type {
  CameraInputRouting,
  CameraPivotPicker,
  OrbitStyle,
} from '#graphics/three/controls/camera-wheel-router.js';
import { hasSceneTagInHierarchy, sceneTag } from '#graphics/three/utils/scene-tags.js';
import { raycastFirstVisibleMeshHit } from '#graphics/three/utils/bvh-raycast.js';
import { setRaycasterFromCamera } from '#graphics/three/utils/raycaster-from-camera.js';
import { syncControlsLookAt } from '#graphics/three/utils/camera-controls-adapter.js';
import type { ControlsAdapterLogic } from '#machines/graphics.machine.js';

/** Receives the native camera and the presented snapshot each time the view's camera changes. */
type CameraUpdateHandler = (camera: ThreeCamera, snapshot: CameraDriverSnapshot) => void;

type FrameCallback = (state: RootState, delta: number) => void;
type FrameSubscribe = (
  callback: { current: FrameCallback },
  priority: number,
  store: Readonly<{ getState: () => RootState }>,
) => () => void;

/**
 * The controls step where R3F's controls do (-1): after the canvas host reports a resize to the camera (its
 * `surfacePriority`, -2), before the frame renders.
 *
 * @public
 */
export const tickPriority = -1;

const upAxes = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } as const satisfies Record<string, CameraVector>;

/*
 * Changes no person commanded (charter D20): a Turntable straightening of one is automatic too, so the record never
 * saves it (I7). The view cube's own poses and an up change are never straightened: the cube keeps a Turntable view
 * upright itself, and an up change is the straightening.
 */
const automaticSources: ReadonlySet<CameraSource> = new Set(['framing', 'persisted', 'viewport', 'bounds']);
const unstraightenedSources: ReadonlySet<CameraSource> = new Set(['gizmo', 'up']);
const turntableUprightRequest = 'turntable-upright';

/** The `camera-controls` actions that orbit: a mouse drag, a one-finger drag and the two-finger rotate gestures. */
const orbitActions: ReadonlySet<number> = new Set([
  CameraControlsImpl.ACTION.ROTATE,
  CameraControlsImpl.ACTION.TOUCH_ROTATE,
  CameraControlsImpl.ACTION.TOUCH_DOLLY_ROTATE,
  CameraControlsImpl.ACTION.TOUCH_ZOOM_ROTATE,
]);

/**
 * What a canvas gives its controls adapter. Every member is a host object or a host callback; the adapter keeps them in
 * its closure.
 *
 * @public
 */
export type ControlsAdapterDependencies = Readonly<{
  /** The R3F root the canvas created. */
  root: RootState;
  /** The view's native camera rig, presenting the graphics actor's camera. */
  rig: ThreeCameraRig;
  /** The provider's publication slot: the adapter fills it while it runs. */
  connectorRef: { current: CameraUpdateHandler | undefined };
  /** Retained camera-bound resources, retargeted before R3F sees a new camera. */
  consumersRef: Readonly<{ current: ReadonlySet<CameraUpdateHandler> }>;
  /** The world up axis the scene's objects take, read when the camera's up changes. */
  getUpAxis: () => keyof typeof upAxes;
  /** Whether the view cube holds the canvas's interaction lock, read each frame: the controls then do not step. */
  isInteractionLocked?: () => boolean;
  /**
   * The person's camera input, read at each gesture. Absent, or returning `undefined`, keeps today's bindings and the
   * pinch fix alone.
   */
  getCameraRouting?: () => CameraInputRouting | undefined;
}>;

/**
 * The parts of a `camera-controls` instance that {@link retargetCameraControls} reads and writes.
 *
 * @public
 */
export type RetargetableCameraControls = Pick<CameraControlsImpl, 'cancel' | 'updateCameraUp'> & {
  camera: ThreeCamera;
  mouseButtons: { wheel: CameraControlsImpl['mouseButtons']['wheel'] };
  touches: { two: CameraControlsImpl['touches']['two'] };
};

/**
 * Points the controls at a new camera, swapping wheel and pinch between dolly and zoom to suit its projection.
 *
 * @param options - The controls and the camera they should drive.
 * @returns Whether the camera changed.
 * @public
 */
export const retargetCameraControls = ({
  controls,
  camera,
}: Readonly<{ controls: RetargetableCameraControls; camera: ThreeCamera }>): boolean => {
  if (controls.camera === camera) {
    return false;
  }
  controls.cancel();
  controls.camera = camera;
  if (camera instanceof OrthographicCamera) {
    if (controls.mouseButtons.wheel === CameraControlsImpl.ACTION.DOLLY) {
      controls.mouseButtons.wheel = CameraControlsImpl.ACTION.ZOOM;
    }
    if (controls.touches.two === CameraControlsImpl.ACTION.TOUCH_DOLLY_TRUCK) {
      controls.touches.two = CameraControlsImpl.ACTION.TOUCH_ZOOM_TRUCK;
    }
  } else {
    if (controls.mouseButtons.wheel === CameraControlsImpl.ACTION.ZOOM) {
      controls.mouseButtons.wheel = CameraControlsImpl.ACTION.DOLLY;
    }
    if (controls.touches.two === CameraControlsImpl.ACTION.TOUCH_ZOOM_TRUCK) {
      controls.touches.two = CameraControlsImpl.ACTION.TOUCH_DOLLY_TRUCK;
    }
  }
  controls.updateCameraUp();
  return true;
};

const pivotBlockingSceneTags = new Set([
  sceneTag.sectionViewHelper,
  sceneTag.measurementUi,
  sceneTag.gltfSurfacePresentation,
]);

/**
 * Finds the first visible mesh surface under a screen position in an R3F scene: the pivot an orbit about the cursor
 * turns about.
 *
 * @param root - The R3F root whose scene and surface are picked.
 * @returns The picker, in the scene's render units.
 * @public
 */
export const createScenePivotPicker = (root: RootState): CameraPivotPicker => {
  const raycaster = new Raycaster();
  const pointer = new Vector2();
  return ({ clientX, clientY, camera }) => {
    const state = root.get();
    const rect = state.gl.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      return undefined;
    }
    pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    camera.updateMatrixWorld();
    setRaycasterFromCamera(raycaster, pointer, camera);
    const meshes: Mesh[] = [];
    state.scene.traverse((object) => {
      if (
        (object as Partial<Mesh>).isMesh === true &&
        object.type !== 'LineSegments2' &&
        !hasSceneTagInHierarchy(object, pivotBlockingSceneTags)
      ) {
        meshes.push(object as Mesh);
      }
    });
    // The trees the model's own pick builds; a mesh whose tree is still building is a miss, so the orbit keeps its target.
    const { hit, pending } = raycastFirstVisibleMeshHit({ raycaster, meshes });
    if (hit !== undefined && !pending) {
      return hit.point.clone();
    }
    return undefined;
  };
};

let installed = false;
const installCameraControls = (): void => {
  if (installed) {
    return;
  }
  installed = true;
  /* eslint-disable @typescript-eslint/naming-convention -- `camera-controls` requires this exact install shape. */
  CameraControlsImpl.install({
    THREE: {
      Box3,
      MathUtils: { clamp: MathUtils.clamp },
      Matrix4,
      Quaternion,
      Raycaster,
      Sphere,
      Spherical,
      Vector2,
      Vector3,
      Vector4,
    },
  });
  /* eslint-enable @typescript-eslint/naming-convention -- The install shape ends here. */
};

/**
 * Reads the pose a `camera-controls` instance holds, in the view's physical frame.
 *
 * @param options - The controls and the render frame their units are in.
 * @returns The pose, or `undefined` when the camera sits on its target.
 * @public
 */
export const readControlsPose = ({
  controls,
  renderFrame,
}: Readonly<{ controls: CameraControlsImpl; renderFrame: RenderFrame }>):
  | Readonly<{
      target: CameraVector;
      direction: CameraVector;
      up: CameraVector;
      verticalSpan: number;
      perspectiveZoom?: number;
    }>
  | undefined => {
  const camera = controls.camera as ThreeCamera;
  const target = controls.getTarget(new Vector3(), false);
  const offset = camera.position.clone().sub(target);
  const distance = offset.length();
  if (distance === 0) {
    return undefined;
  }
  const verticalSpan =
    camera instanceof OrthographicCamera
      ? ((camera.top - camera.bottom) / camera.zoom) * renderFrame.metersPerRenderUnit
      : perspectiveVerticalSpan({
          distance: distance * renderFrame.metersPerRenderUnit,
          verticalFieldOfView: camera.fov,
          zoom: camera.zoom,
        });
  return {
    target: fromThreeRenderPoint({ renderFrame, point: target }),
    direction: [offset.x / distance, offset.y / distance, offset.z / distance],
    up: [camera.up.x, camera.up.y, camera.up.z],
    verticalSpan,
    ...(camera instanceof OrthographicCamera ? {} : { perspectiveZoom: camera.zoom }),
  };
};

/**
 * The render frame a pose calls for: a rescale for a span far from the frame's scale, a rebase for a target far from
 * its origin, else none.
 *
 * @param options - The frame the pose was read in and the pose's target and span.
 * @returns The new frame, or `undefined` to keep this one.
 * @public
 */
export const resolvePoseRenderFrame = ({
  renderFrame,
  target,
  verticalSpan,
}: Readonly<{ renderFrame: RenderFrame; target: CameraVector; verticalSpan: number }>): RenderFrame | undefined => {
  const rescale = shouldRescaleRenderFrame({ renderFrame, visibleSpanMeters: verticalSpan });
  if (!rescale && !shouldRebaseRenderFrame({ renderFrame, targetMeters: target })) {
    return undefined;
  }
  return {
    anchorFrameId: renderFrame.anchorFrameId,
    originMeters: target,
    metersPerRenderUnit: rescale
      ? resolveMetersPerRenderUnit({ characteristicLengthMeters: verticalSpan })
      : renderFrame.metersPerRenderUnit,
  };
};

/** `camera-controls`' own tolerance (its `EPSILON`): within it, its next step snaps a value to its end value. */
const restTolerance = 1e-5;

/**
 * `camera-controls` keeps its zoom's end value private (it has public end values for the rest of the pose). The
 * frame-demand rows pin it: an upgrade that moves it fails there before a damped zoom could stop short.
 */
type ControlsZoomEnd = Readonly<{ _zoomEnd?: number }>;

const sphericalScratch = { current: new Spherical(), end: new Spherical() };
const vectorScratch = { current: new Vector3(), end: new Vector3() };

const isNear = (left: number, right: number): boolean => Math.abs(left - right) < restTolerance;

const isVectorAtEnd = (read: (out: Vector3, receiveEndValue: boolean) => Vector3): boolean => {
  const current = read(vectorScratch.current, false);
  const end = read(vectorScratch.end, true);
  return isNear(current.x, end.x) && isNear(current.y, end.y) && isNear(current.z, end.z);
};

/**
 * Whether a `camera-controls` instance holds its end pose: nothing left for a later step to move (damping or a
 * transition). An undamped step always ends at rest.
 *
 * @param controls - The controls, after their step.
 * @returns `true` when the next step would move nothing.
 * @public
 */
export const isControlsAtRest = (controls: CameraControlsImpl): boolean => {
  const current = controls.getSpherical(sphericalScratch.current, false);
  const end = controls.getSpherical(sphericalScratch.end, true);
  const zoomEnd = (controls as unknown as ControlsZoomEnd)._zoomEnd ?? controls.camera.zoom;
  return (
    isNear(current.theta, end.theta) &&
    isNear(current.phi, end.phi) &&
    isNear(current.radius, end.radius) &&
    isNear(controls.camera.zoom, zoomEnd) &&
    isVectorAtEnd((out, receiveEndValue) => controls.getTarget(out, receiveEndValue)) &&
    isVectorAtEnd((out, receiveEndValue) => controls.getFocalOffset(out, receiveEndValue))
  );
};

/**
 * Creates a canvas's controls adapter, the callback logic graphics runs while the canvas is attached.
 *
 * @param dependencies - The canvas's R3F root, the view's rig and the provider's publication slots.
 * @returns The adapter logic to send in `controlsAttached`.
 * @public
 */
export const createControlsAdapter = ({
  root,
  rig,
  connectorRef,
  consumersRef,
  getUpAxis,
  isInteractionLocked = () => false,
  getCameraRouting,
}: ControlsAdapterDependencies): ControlsAdapterLogic =>
  createCallbackLogic(({ sendBack, receive }) => {
    installCameraControls();
    const camera = rig.actorRef;
    const { gl } = root.get();
    const controls = new CameraControlsImpl(rig.activeCamera);
    // The revision whose presentation is writing the controls: the `update` that write causes is an echo (I3).
    let echoRevision: number | undefined;
    // Set while this adapter reports a pose its controls made: the change it causes is already on the controls.
    let observing = false;
    // The zoom the controls forced onto the camera when they reported the pose being presented.
    let observedZoom = 1;
    let held = false;
    let moved = false;
    // Whether the last frame read the Free orbit style: a switch to Turntable straightens the camera's up.
    let freeOrbit = false;
    let published:
      | Readonly<{ camera: ThreeCamera; renderFrame: RenderFrame; up: CameraVector; near: number; far: number }>
      | undefined;

    // Set while this canvas's frame steps the controls: whatever the step changes, the same frame draws.
    let isStepping = false;

    const invalidate = (): void => {
      root.get().invalidate();
    };
    /*
     * Frame demand: a change the canvas has not drawn asks for a frame. A change the frame's own controls step makes is
     * drawn by that frame, so it asks for nothing: asking from inside a frame makes R3F's demand loop owe the next frame
     * too, which would draw the same pose again after every step (a touch orbit drew each pose twice). Motion still under
     * way when the step ends is the tick's to ask for.
     */
    const requestFrame = (): void => {
      if (!isStepping) {
        invalidate();
      }
    };

    const applySceneUp = (): void => {
      const [x, y, z] = upAxes[getUpAxis()];
      const { scene } = root.get();
      scene.traverse((object) => {
        object.up.set(x, y, z);
      });
      scene.updateMatrixWorld(true);
    };

    /*
     * Roll ruling E: in Turntable, a rolled pose that neither these controls nor the view cube made gets the scene up.
     * Once per presented change, never per frame. The guard is the camera's own (`resolveCameraUp`): when the scene up
     * is parallel to the view, `setUpDirection` would keep the roll, so nothing is sent and nothing loops.
     */
    const straightenTurntable = (snapshot: CameraDriverSnapshot): void => {
      const { source } = snapshot.lastChange;
      // Turntable only, by name: every other orbit style keeps its roll. An unset style is Turntable, the default.
      const orbitStyle: OrbitStyle = getCameraRouting?.()?.cameraInput.orbitStyle ?? 'turntable';
      if (observing || unstraightenedSources.has(source) || orbitStyle !== 'turntable') {
        return;
      }
      const axis = getUpAxis();
      const sceneUp = upAxes[axis];
      const { direction, up } = snapshot.view;
      if (
        up.every((value, index) => value === sceneUp[index]) ||
        resolveCameraUp({ direction, preferredUp: sceneUp }).some((value, index) => value !== sceneUp[index])
      ) {
        return;
      }
      camera.send(
        automaticSources.has(source)
          ? { type: 'adoptPersistedPose', requestId: turntableUprightRequest, upDirection: axis }
          : { type: 'setUpDirection', axis },
      );
    };

    /* The driver: presents one camera change on this canvas. */
    const publish = (nativeCamera: ThreeCamera, snapshot: CameraDriverSnapshot): void => {
      const writeControls =
        !observing || published?.camera !== nativeCamera || published.renderFrame !== snapshot.renderFrame;
      if (writeControls) {
        echoRevision = snapshot.revision;
        try {
          retargetCameraControls({ controls, camera: nativeCamera });
          // The controls took the camera's up when they were made; the camera may have turned it before they attached.
          if (published === undefined || published.up.some((value, index) => value !== snapshot.view.up[index])) {
            controls.updateCameraUp();
          }
          syncControlsLookAt({
            camera: nativeCamera,
            controls,
            target: toThreeRenderPoint({ renderFrame: snapshot.renderFrame, pointMeters: snapshot.view.target }),
            transition: false,
          });
          controls.update(0);
        } finally {
          echoRevision = undefined;
        }
      } else if (nativeCamera instanceof OrthographicCamera) {
        /*
         * The rig presents an orthographic span through the frustum at zoom 1 and places the camera at a distance the
         * camera derives per view (so the bounds stay in front of the clip planes it solved). `camera-controls` keeps its
         * own zoom and radius and forces both on every update: hand it the presented zoom and distance, or each update
         * would shrink the span again and move the camera off the planes. Read the distance before `update` rewrites the
         * position; `dollyTo` sets only the radius, so a held pan or orbit continues.
         */
        const distance = nativeCamera.position.distanceTo(
          toThreeRenderPoint({ renderFrame: snapshot.renderFrame, pointMeters: snapshot.view.target }),
        );
        if (observedZoom !== nativeCamera.zoom || controls.distance !== distance) {
          echoRevision = snapshot.revision;
          try {
            void controls.zoomTo(nativeCamera.zoom, false);
            void controls.dollyTo(distance, false);
            controls.update(0);
          } finally {
            echoRevision = undefined;
          }
        }
      }
      for (const retarget of consumersRef.current) {
        retarget(nativeCamera, snapshot);
      }
      if (snapshot.lastChange.source === 'up') {
        applySceneUp();
      }
      const state = root.get();
      state.raycaster.near = nativeCamera.near;
      state.raycaster.far = nativeCamera.far;
      if (state.camera !== nativeCamera) {
        state.set({ camera: nativeCamera });
      }
      published = {
        camera: nativeCamera,
        renderFrame: snapshot.renderFrame,
        up: snapshot.view.up,
        near: nativeCamera.near,
        far: nativeCamera.far,
      };
      // The step's own pose, presented on the camera it stepped, is already this frame's; anything else is new.
      if (writeControls) {
        invalidate();
      } else {
        requestFrame();
      }
      // Last, so a straightening this change causes is presented after this one.
      straightenTurntable(snapshot);
    };

    const onControlStart = (): void => {
      held = true;
      moved = false;
      requestFrame();
      sendBack({ type: 'interactionStarted' });
    };
    const onControl = (): void => {
      requestFrame();
      if (held && !moved) {
        moved = true;
        sendBack({ type: 'interactionMoved' });
      }
    };
    const onControlEnd = (): void => {
      held = false;
      moved = false;
      sendBack({ type: 'interactionEnded' });
    };
    const onUpdate = (): void => {
      requestFrame();
      const { renderFrame } = rig;
      const pose = readControlsPose({ controls, renderFrame });
      if (pose === undefined) {
        return;
      }
      if (echoRevision !== undefined) {
        camera.send({ type: 'poseObserved', ...pose, source: 'input', echoRevision });
        return;
      }
      const nextFrame = resolvePoseRenderFrame({ renderFrame, target: pose.target, verticalSpan: pose.verticalSpan });
      observing = true;
      observedZoom = controls.camera.zoom;
      try {
        camera.send({ type: 'poseObserved', ...pose, source: 'input', ...(nextFrame && { renderFrame: nextFrame }) });
      } finally {
        observing = false;
      }
    };
    /*
     * A navigation step graphics forwards (an arrow, plus or minus key): the controls move at once and step
     * on the next frame, whose `update` reports the pose as the person's input. Not while the view cube holds the lock.
     */
    receive((event) => {
      if (event.type !== 'navigate' || isInteractionLocked()) {
        return;
      }
      const routing = getCameraRouting?.();
      const moved = applyCameraNavigationStep({
        controls,
        step: event.step,
        enablePan: routing?.enablePan,
        enableZoom: routing?.enableZoom,
        orbitStyle: routing?.cameraInput.orbitStyle,
      });
      if (moved) {
        invalidate();
      }
    });
    const listeners = [
      ['controlstart', onControlStart],
      ['control', onControl],
      ['controlend', onControlEnd],
      ['update', onUpdate],
      ['transitionstart', requestFrame],
      ['wake', requestFrame],
    ] as const;

    /*
     * The pointer surface: R3F's event source when the canvas has one (its wrapper then takes no pointer events, so the
     * canvas would never see a gesture), else the canvas. R3F connects its events before the canvas is created and
     * reconnects them when the source changes, so each frame checks for a new one.
     */
    let surface: HTMLElement | undefined;
    // The input router sits on the same surface, in the capture phase: a trackpad pinch dollies like a wheel (PF1), and
    // with a camera input each press and wheel step takes its preset's binding.
    let detachWheelRouter: (() => void) | undefined;
    // A press on the HTML over the viewer (a comment pin's head) is that overlay's, never the camera's.
    let detachOverlayGuard: (() => void) | undefined;
    const followSurface = (state: RootState): void => {
      const next = (state.events.connected as HTMLElement | undefined) ?? gl.domElement;
      if (next !== surface) {
        if (surface !== undefined) {
          detachWheelRouter?.();
          detachOverlayGuard?.();
          controls.disconnect();
        }
        surface = next;
        controls.connect(next);
        detachOverlayGuard = attachOverlayPressGuard(controls, next);
        detachWheelRouter = attachCameraWheelRouter({
          controls,
          element: next,
          getRouting: getCameraRouting,
          pickPivot: createScenePivotPicker(root),
        });
      }
    };

    /*
     * The tick: once per frame of this canvas's loop, the controls step by the frame's delta (their damping and
     * transitions), unless they are disabled or the view cube holds the interaction lock while it turns the camera
     * (another tool that re-enables the controls when its own drag ends must not let them step under the cube). The
     * frame draws what the step reached; it asks for the next frame only while the controls are still moving (damping or
     * a transition), so an undamped step costs exactly the frame that draws it.
     */
    const ticker = {
      current(state: RootState, delta: number): void {
        followSurface(state);
        const wasFreeOrbit = freeOrbit;
        freeOrbit = getCameraRouting?.()?.cameraInput.orbitStyle === 'free';
        if (wasFreeOrbit && !freeOrbit) {
          camera.send({ type: 'setUpDirection', axis: getUpAxis() });
        }
        if (controls.enabled && !isInteractionLocked()) {
          isStepping = true;
          try {
            controls.update(delta);
            if (freeOrbit && held && orbitActions.has(controls.currentAction)) {
              controls.applyCameraUp();
              controls.update(0);
            }
          } finally {
            isStepping = false;
          }
          if (!isControlsAtRest(controls)) {
            invalidate();
          }
        }
      },
    };

    Reflect.set(rig.perspectiveCamera, 'manual', true);
    Reflect.set(rig.orthographicCamera, 'manual', true);
    const previousControls = root.get().controls;
    root.set({ controls: controls as unknown as RootState['controls'] });
    // Following the camera presents it at once: the controls take its pose, stamped, before anything listens.
    connectorRef.current = publish;
    const stopFollowing = rig.connect();
    applySceneUp();
    for (const [type, listener] of listeners) {
      controls.addEventListener(type, listener);
    }
    followSurface(root.get());
    const unsubscribeFrame = (root.internal.subscribe as FrameSubscribe)(ticker, tickPriority, {
      getState: root.get,
    });

    return () => {
      unsubscribeFrame();
      stopFollowing();
      if (connectorRef.current === publish) {
        connectorRef.current = undefined;
      }
      for (const [type, listener] of listeners) {
        controls.removeEventListener(type, listener);
      }
      detachWheelRouter?.();
      detachOverlayGuard?.();
      controls.disconnect();
      if (root.get().controls === (controls as unknown as RootState['controls'])) {
        root.set({ controls: previousControls });
      }
      controls.dispose();
    };
  });
