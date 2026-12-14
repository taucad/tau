import { OrthographicCamera, PerspectiveCamera, Raycaster, Vector2, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createActor, SimulatedClock } from 'xstate';
import {
  cameraNearClipDistanceFraction,
  createCameraView,
  frameCameraBounds,
  maximumProjectedPixelDelta,
  resolveCameraState,
} from '@taucad/camera';
import type { CameraVector, CameraView } from '@taucad/camera';
import type { RenderFrame } from '@taucad/spatial';
import {
  cameraPoseSettleMilliseconds,
  selectCameraDriverSnapshot,
  selectCameraProjection,
} from '@taucad/camera/machine';
import * as threeModule from '#index.js';
import { createThreeCameraRig, readThreeCameraState } from '#camera.js';
import { toThreeRenderPoint } from '#spatial.js';

const initialView = createCameraView({
  frameId: 'test-root',
  requestedVerticalFieldOfView: 60,
  perspectiveZoom: 1,
  target: [35, -20, 12],
  direction: [1, -1, 0.7],
  up: [0, 0, 1],
  verticalSpan: 600,
  viewport: { width: 1536, height: 900, pixelRatio: 2 },
  bounds: { min: [-220, -180, -55], max: [220, 180, 55] },
});

const presentationClipPlanes = (normal: CameraVector, offsetMeters = 0, farPaddingVerticalSpans = 4) => ({
  farPaddingVerticalSpans,
  presentationPlane: { normal, offsetMeters },
});

const planeDepthAtViewportGuard = ({
  camera,
  edge,
  normal,
  offset,
  viewport,
}: {
  readonly camera: PerspectiveCamera | OrthographicCamera;
  readonly edge: 'lower' | 'upper';
  readonly normal: readonly [number, number, number];
  readonly offset: number;
  readonly viewport: Readonly<{ width: number; height: number; pixelRatio: number }>;
}): number => {
  const guardedViewportMagnitude = 1 + 4 / (viewport.height * viewport.pixelRatio);
  const guardedViewportY = edge === 'lower' ? -guardedViewportMagnitude : guardedViewportMagnitude;
  const raycaster = new Raycaster();
  raycaster.setFromCamera(new Vector2(0, guardedViewportY), camera);
  const planeNormal = new Vector3(...normal).normalize();
  const distance = (offset - planeNormal.dot(raycaster.ray.origin)) / planeNormal.dot(raycaster.ray.direction);
  const intersection = raycaster.ray.at(distance, new Vector3());
  return -camera.worldToLocal(intersection).z;
};

const presentationPlaneGuardOracle = ({
  camera,
  normal,
  offset,
  viewport,
}: {
  readonly camera: PerspectiveCamera | OrthographicCamera;
  readonly normal: readonly [number, number, number];
  readonly offset: number;
  readonly viewport: Readonly<{ width: number; height: number; pixelRatio: number }>;
}): Readonly<{
  approachesZeroFromForward: boolean;
  requiredDepth: number;
}> => {
  const guardedViewportX = 1 + 4 / (viewport.width * viewport.pixelRatio);
  const guardedViewportY = 1 + 4 / (viewport.height * viewport.pixelRatio);
  const planeNormal = new Vector3(...normal).normalize();
  const readDepth = (guardedViewportX: number, guardedViewportY: number) => {
    const raycaster = new Raycaster();
    raycaster.setFromCamera(new Vector2(guardedViewportX, guardedViewportY), camera);
    const signedDistance = offset - planeNormal.dot(raycaster.ray.origin);
    const denominator = planeNormal.dot(raycaster.ray.direction);
    const distance = signedDistance / denominator;
    const intersection = raycaster.ray.at(distance, new Vector3());
    return -camera.worldToLocal(intersection).z;
  };
  const depths = [
    readDepth(-guardedViewportX, -guardedViewportY),
    readDepth(-guardedViewportX, guardedViewportY),
    readDepth(guardedViewportX, -guardedViewportY),
    readDepth(guardedViewportX, guardedViewportY),
  ];
  const depthTolerance = Math.max(1, ...depths.map((depth) => Math.abs(depth))) * Number.EPSILON * 8;
  const guardedDepths = depths.map((depth) => (Math.abs(depth) <= depthTolerance ? 0 : depth));
  const minimumDepth = Math.min(...guardedDepths);
  const maximumDepth = Math.max(...guardedDepths);
  const approachesZeroFromForward =
    camera instanceof OrthographicCamera &&
    guardedDepths.every((depth) => Number.isFinite(depth)) &&
    minimumDepth < 0 &&
    maximumDepth >= 0;
  const minimumPositiveDepth = Math.min(...depths.filter((depth) => Number.isFinite(depth) && depth > 0));

  return {
    approachesZeroFromForward,
    requiredDepth: approachesZeroFromForward ? minimumDepth : minimumPositiveDepth,
  };
};

const expectedPresentationNear = ({
  boundsNear,
  camera,
  normal,
  offset,
  target,
  viewport,
}: {
  readonly boundsNear: number;
  readonly camera: PerspectiveCamera | OrthographicCamera;
  readonly normal: readonly [number, number, number];
  readonly offset: number;
  readonly target: readonly [number, number, number];
  readonly viewport: Readonly<{ width: number; height: number; pixelRatio: number }>;
}): Readonly<{ floor: number; near: number; oracle: ReturnType<typeof presentationPlaneGuardOracle> }> => {
  const oracle = presentationPlaneGuardOracle({ camera, normal, offset, viewport });
  const distance = camera.position.distanceTo(new Vector3(...target));
  const floor =
    camera instanceof PerspectiveCamera
      ? Math.min(distance * cameraNearClipDistanceFraction, boundsNear)
      : distance * 1e-9;
  const near = Math.min(boundsNear, oracle.requiredDepth);
  return {
    floor,
    near: camera instanceof OrthographicCamera && oracle.approachesZeroFromForward ? near : Math.max(floor, near),
    oracle,
  };
};

/* Where the perspective camera sits, in render units of `renderFrame`, for the rig's view (or `view`). */
const expectedPosition = (
  rig: ReturnType<typeof createThreeCameraRig>,
  renderFrame: RenderFrame,
  view: CameraView = rig.actorRef.getSnapshot().context.view,
): number[] => toThreeRenderPoint({ renderFrame, pointMeters: resolveCameraState({ view }).position }).toArray();

describe('createThreeCameraRig', () => {
  it('publishes only the consumed root runtime surface', () => {
    expect(Object.keys(threeModule).sort()).toEqual(['createThreeCameraRig', 'readThreeCameraState']);
  });

  it('preserves physical camera state and projection across render-frame changes', () => {
    const firstFrame: RenderFrame = {
      anchorFrameId: initialView.frameId,
      originMeters: [30, -25, 10],
      metersPerRenderUnit: 1e-3,
    };
    const rig = createThreeCameraRig({
      initialView,
      renderFrame: firstFrame,
      clipPlanes: { farPaddingVerticalSpans: 4 },
    });
    rig.actorRef.start();
    const firstCameraId = rig.activeCamera.uuid;
    const before = readThreeCameraState({
      camera: rig.activeCamera,
      target: new Vector3(...initialView.target)
        .sub(new Vector3(...firstFrame.originMeters))
        .divideScalar(firstFrame.metersPerRenderUnit),
      renderFrame: firstFrame,
    });

    const secondFrame: RenderFrame = {
      anchorFrameId: initialView.frameId,
      originMeters: [34, -21, 11],
      metersPerRenderUnit: 1e-2,
    };
    rig.setRenderFrame(secondFrame);
    const nativeTarget = new Vector3(...initialView.target)
      .sub(new Vector3(...secondFrame.originMeters))
      .divideScalar(secondFrame.metersPerRenderUnit);
    const after = readThreeCameraState({ camera: rig.activeCamera, target: nativeTarget, renderFrame: secondFrame });

    expect(after.position).toEqual(before.position);
    expect(after.target).toEqual(before.target);
    expect(after.projection).toEqual(before.projection);
    expect(after.clipping.near).toBeCloseTo(before.clipping.near, 12);
    expect(after.clipping.far).toBeCloseTo(before.clipping.far, 12);
    expect(rig.activeCamera.uuid).toBe(firstCameraId);
    rig.dispose();
  });

  it('reads complete perspective and orthographic camera state', () => {
    const target = new Vector3(1, 2, 3);
    const perspective = new PerspectiveCamera(52, 16 / 9, 0.2, 900);
    perspective.position.set(8, -6, 4);
    perspective.up.set(0, 0, 1);
    perspective.zoom = 1.4;
    perspective.lookAt(target);
    perspective.rotateZ(Math.PI / 8);
    perspective.updateMatrixWorld(true);

    const perspectiveState = readThreeCameraState({
      camera: perspective,
      target,
      renderFrame: { anchorFrameId: 'test-root', originMeters: [0, 0, 0], metersPerRenderUnit: 1 },
    });
    expect(perspectiveState.position).toEqual([8, -6, 4]);
    expect(perspectiveState.target).toEqual([1, 2, 3]);
    expect(perspectiveState.projection).toEqual({
      kind: 'perspective',
      verticalFieldOfView: 52,
      zoom: 1.4,
    });
    expect(perspectiveState.clipping).toEqual({ near: 0.2, far: 900 });
    expect(perspectiveState.aspect).toBeCloseTo(16 / 9, 12);
    expect(perspectiveState.up).not.toEqual([0, 0, 1]);

    const orthographic = new OrthographicCamera(-8, 8, 4.5, -4.5, 0.5, 500);
    orthographic.position.copy(perspective.position);
    orthographic.quaternion.copy(perspective.quaternion);
    orthographic.zoom = 2;
    orthographic.updateMatrixWorld(true);
    const orthographicState = readThreeCameraState({
      camera: orthographic,
      target,
      renderFrame: { anchorFrameId: 'test-root', originMeters: [0, 0, 0], metersPerRenderUnit: 1 },
    });
    expect(orthographicState.projection).toEqual({ kind: 'orthographic', verticalSpan: 9, zoom: 2 });
    expect(orthographicState.aspect).toBeCloseTo(16 / 9, 12);

    orthographic.near = -4;
    orthographic.updateProjectionMatrix();
    const presentationExtendedState = readThreeCameraState({
      camera: orthographic,
      target,
      renderFrame: { anchorFrameId: 'test-root', originMeters: [0, 0, 0], metersPerRenderUnit: 1 },
    });
    expect(presentationExtendedState.clipping.near).toBeCloseTo(orthographic.position.distanceTo(target) * 1e-9, 12);
  });

  it('synchronizes persistent native endpoint cameras', () => {
    const rig = createThreeCameraRig({ initialView });
    const perspectiveId = rig.perspectiveCamera.uuid;
    const orthographicId = rig.orthographicCamera.uuid;
    rig.actorRef.start();

    expect(rig.actorRef.getSnapshot().children['cameraDriver']).toBeDefined();
    expect(rig.activeCamera).toBe(rig.perspectiveCamera);
    expect(rig.activeCamera).toBeInstanceOf(PerspectiveCamera);
    const perspectiveTarget = new Vector3(...initialView.target).project(rig.activeCamera);
    expect(Math.hypot(perspectiveTarget.x, perspectiveTarget.y)).toBeCloseTo(0, 12);

    rig.actorRef.send({ type: 'setVerticalFieldOfView', verticalFieldOfView: 0 });
    const handoffSnapshot = rig.actorRef.getSnapshot();
    expect(rig.activeCamera).toBe(rig.orthographicCamera);
    expect(
      maximumProjectedPixelDelta({
        view: initialView,
        perspectiveVerticalFieldOfView: selectCameraDriverSnapshot(handoffSnapshot).handoffVerticalFieldOfView ?? 60,
      }),
    ).toBeLessThanOrEqual(0.25);
    expect(rig.activeCamera).toBe(rig.orthographicCamera);
    expect(rig.activeCamera).toBeInstanceOf(OrthographicCamera);
    expect(rig.perspectiveCamera.uuid).toBe(perspectiveId);
    expect(rig.orthographicCamera.uuid).toBe(orthographicId);
    const orthographicTarget = new Vector3(...initialView.target).project(rig.activeCamera);
    expect(Math.hypot(orthographicTarget.x, orthographicTarget.y)).toBeCloseTo(0, 12);

    rig.actorRef.send({ type: 'setVerticalFieldOfView', verticalFieldOfView: 60 });
    expect(rig.activeCamera).toBe(rig.perspectiveCamera);
    expect(rig.perspectiveCamera.uuid).toBe(perspectiveId);
    expect(rig.orthographicCamera.uuid).toBe(orthographicId);

    rig.dispose();
  });

  it('reconnects the native driver from the current camera revision', () => {
    const revisions: number[] = [];
    const rig = createThreeCameraRig({
      initialView,
      onUpdate(_camera, snapshot) {
        revisions.push(snapshot.revision);
      },
    });
    rig.actorRef.start();
    rig.actorRef.send({ type: 'setViewport', viewport: { width: 900, height: 600, pixelRatio: 1 } });
    rig.actorRef.send({ type: 'setVerticalFieldOfView', verticalFieldOfView: 0 });
    /* The v7 bindings never rehydrate a stopped root in place (the v5 Strict Mode
     * cycle this used to simulate); a restore is a fresh actor from the
     * persisted snapshot, and its driver must start from the same revision. */
    const persisted = rig.actorRef.getPersistedSnapshot();
    rig.actorRef.stop();
    revisions.length = 0;
    const restored = createActor(rig.actorRef.logic, { snapshot: persisted }).start();

    expect(revisions).toEqual([2]);
    expect(rig.activeCamera).toBe(rig.orthographicCamera);
    expect(
      (rig.orthographicCamera.right - rig.orthographicCamera.left) /
        (rig.orthographicCamera.top - rig.orthographicCamera.bottom),
    ).toBeCloseTo(1.5, 12);
    restored.stop();
    rig.dispose();
  });

  it('projects a fitted volumetric box through the native matrix without losing distance or zoom', () => {
    const fittedBounds = { min: [0, 0, 0], max: [20, 14, 8] } as const;
    const fittedView = frameCameraBounds({
      view: createCameraView({
        ...initialView,
        requestedVerticalFieldOfView: 45,
        direction: [0.6123724357, -0.6123724357, 0.5],
        viewport: { width: 768, height: 576, pixelRatio: 1 },
      }),
      bounds: fittedBounds,
      margin: 0.1,
    });
    const rig = createThreeCameraRig({ initialView: fittedView });
    rig.actorRef.start();

    expect(rig.perspectiveCamera.position.distanceTo(new Vector3(...fittedView.target))).toBeCloseTo(
      35.80857393759436,
      10,
    );
    expect(rig.perspectiveCamera.zoom).toBeCloseTo(1.0780348619822133, 10);
    expect(rig.orthographicCamera.zoom).toBe(1);
    const projectedCorners = [
      [0, 0, 0],
      [20, 0, 0],
      [0, 14, 0],
      [20, 14, 0],
      [0, 0, 8],
      [20, 0, 8],
      [0, 14, 8],
      [20, 14, 8],
    ].map((point) => new Vector3(...(point as [number, number, number])).project(rig.perspectiveCamera));
    expect(projectedCorners[1]!.x).toBeCloseTo(0.15113091278232893, 10);
    expect(projectedCorners[1]!.y).toBeCloseTo(-0.9, 10);
    expect(projectedCorners[7]!.x).toBeCloseTo(0.7339073792460098, 10);
    expect(projectedCorners[7]!.y).toBeCloseTo(0.19564989226469048, 10);
    expect(projectedCorners.every(({ x, y }) => Math.abs(x) <= 0.9 + 1e-12 && Math.abs(y) <= 0.9 + 1e-12)).toBe(true);
    rig.dispose();
  });

  it('uses correct native ray semantics at both endpoints', () => {
    const rig = createThreeCameraRig({ initialView });
    rig.actorRef.start();
    const raycaster = new Raycaster();
    const coordinates = new Vector2(0.4, -0.2);

    raycaster.setFromCamera(coordinates, rig.activeCamera);
    const perspectiveOrigin = raycaster.ray.origin.clone();
    const perspectiveDirection = raycaster.ray.direction.clone();

    rig.actorRef.send({ type: 'setVerticalFieldOfView', verticalFieldOfView: 0 });
    raycaster.setFromCamera(coordinates, rig.activeCamera);

    expect(raycaster.ray.origin.equals(perspectiveOrigin)).toBe(false);
    expect(raycaster.ray.direction.equals(perspectiveDirection)).toBe(false);
    expect(raycaster.ray.direction.length()).toBeCloseTo(1, 12);
    rig.dispose();
  });

  it('keeps finite bounds-derived clip planes for off-origin targets', () => {
    const rig = createThreeCameraRig({ initialView });
    rig.actorRef.start();

    for (const camera of [rig.perspectiveCamera, rig.orthographicCamera]) {
      expect(camera.near).toBeGreaterThan(0);
      expect(camera.far).toBeGreaterThan(camera.near);
      expect(Number.isFinite(camera.far)).toBe(true);
      expect(camera.far / camera.near).toBeLessThan(100);
    }
    rig.dispose();
  });

  it('should preserve the complete finite grid fade beyond fitted model bounds', () => {
    const rig = createThreeCameraRig({ initialView });
    rig.actorRef.start();
    const boundsDerivedState = rig.readState();
    const boundsDerivedPerspectiveNear = rig.perspectiveCamera.near;
    const boundsDerivedPerspectiveFar = rig.perspectiveCamera.far;
    const boundsDerivedOrthographicNear = rig.orthographicCamera.near;
    const boundsDerivedOrthographicFar = rig.orthographicCamera.far;
    const fadeEndVerticalSpans = 4;
    const expectedFarPadding = initialView.verticalSpan * fadeEndVerticalSpans;

    rig.setClipPlanes(presentationClipPlanes(initialView.up, 0, fadeEndVerticalSpans));

    const paddedState = rig.readState();
    expect(paddedState.position).toEqual(boundsDerivedState.position);
    expect(paddedState.target).toEqual(boundsDerivedState.target);
    expect(paddedState.projection).toEqual(boundsDerivedState.projection);
    expect(paddedState.aspect).toBe(boundsDerivedState.aspect);
    expect(rig.perspectiveCamera.near).toBeLessThan(boundsDerivedPerspectiveNear);
    expect(rig.perspectiveCamera.near).toBeCloseTo(
      planeDepthAtViewportGuard({
        camera: rig.perspectiveCamera,
        edge: 'lower',
        normal: initialView.up,
        offset: 0,
        viewport: initialView.viewport,
      }),
      10,
    );
    expect(rig.perspectiveCamera.far).toBeCloseTo(boundsDerivedPerspectiveFar + expectedFarPadding, 10);
    expect(rig.orthographicCamera.near).toBeLessThan(boundsDerivedOrthographicNear);
    expect(rig.orthographicCamera.near).toBeCloseTo(
      planeDepthAtViewportGuard({
        camera: rig.orthographicCamera,
        edge: 'lower',
        normal: initialView.up,
        offset: 0,
        viewport: initialView.viewport,
      }),
      10,
    );
    expect(rig.orthographicCamera.far).toBeCloseTo(boundsDerivedOrthographicFar + expectedFarPadding, 10);

    rig.actorRef.send({ type: 'setVerticalFieldOfView', verticalFieldOfView: 0 });
    rig.actorRef.send({ type: 'setViewport', viewport: { width: 900, height: 600, pixelRatio: 1 } });

    const synchronizedView = selectCameraDriverSnapshot(rig.actorRef.getSnapshot()).view;
    const synchronizedPerspectiveFar = rig.perspectiveCamera.far;
    const synchronizedOrthographicFar = rig.orthographicCamera.far;

    rig.setClipPlanes(undefined);
    expect(synchronizedPerspectiveFar).toBeCloseTo(
      rig.perspectiveCamera.far + synchronizedView.verticalSpan * fadeEndVerticalSpans,
      10,
    );
    expect(synchronizedOrthographicFar).toBeCloseTo(
      rig.orthographicCamera.far + synchronizedView.verticalSpan * fadeEndVerticalSpans,
      10,
    );
    const tightPerspectiveNear = rig.perspectiveCamera.near;
    const tightPerspectiveFar = rig.perspectiveCamera.far;
    const tightOrthographicNear = rig.orthographicCamera.near;
    const tightOrthographicFar = rig.orthographicCamera.far;

    rig.setClipPlanes(presentationClipPlanes(initialView.up, 0, fadeEndVerticalSpans));
    rig.setClipPlanes(undefined);
    expect(rig.perspectiveCamera.near).toBe(tightPerspectiveNear);
    expect(rig.perspectiveCamera.far).toBe(tightPerspectiveFar);
    expect(rig.orthographicCamera.near).toBe(tightOrthographicNear);
    expect(rig.orthographicCamera.far).toBe(tightOrthographicFar);

    rig.dispose();
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
    'rejects an invalid far-padding multiplier (%s)',
    (farPaddingVerticalSpans) => {
      const rig = createThreeCameraRig({ initialView });

      expect(() => {
        rig.setClipPlanes({ farPaddingVerticalSpans });
      }).toThrow('clipPlanes.farPaddingVerticalSpans must be finite and non-negative.');
      rig.dispose();
    },
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'rejects an invalid presentation-plane offset (%s)',
    (offsetMeters) => {
      const rig = createThreeCameraRig({ initialView });

      expect(() => {
        rig.setClipPlanes(presentationClipPlanes(initialView.up, offsetMeters));
      }).toThrow('clipPlanes.presentationPlane.offsetMeters must be finite.');
      rig.dispose();
    },
  );

  it.each([{ normal: [0, 0, 0] }, { normal: [Number.NaN, 0, 1] }] as const)(
    'rejects an invalid presentation-plane normal ($normal)',
    ({ normal }) => {
      const rig = createThreeCameraRig({ initialView });

      expect(() => {
        rig.setClipPlanes(presentationClipPlanes(normal));
      }).toThrow('clipPlanes.presentationPlane.normal');
      rig.dispose();
    },
  );

  it.each([
    {
      axis: 'x',
      target: [0, -20, 35] as const,
      direction: [0.7, -1, 1] as const,
      up: [1, 0, 0] as const,
      bounds: { min: [-55, -180, -220], max: [55, 180, 220] } as const,
    },
    {
      axis: 'y',
      target: [35, 12, -20] as const,
      direction: [1, 0.7, -1] as const,
      up: [0, 1, 0] as const,
      bounds: { min: [-220, -55, -180], max: [220, 55, 180] } as const,
    },
    {
      axis: 'z',
      target: initialView.target,
      direction: initialView.direction,
      up: initialView.up,
      bounds: initialView.bounds,
    },
  ])('contains the guarded physical zero plane for $axis-up at both endpoints', ({ bounds, direction, target, up }) => {
    const view = createCameraView({ ...initialView, bounds, direction, target, up });
    const rig = createThreeCameraRig({ initialView: view });
    const boundsNear = {
      perspective: rig.perspectiveCamera.near,
      orthographic: rig.orthographicCamera.near,
    };

    rig.setClipPlanes(presentationClipPlanes(up));

    const perspectivePlaneDepth = planeDepthAtViewportGuard({
      camera: rig.perspectiveCamera,
      edge: 'lower',
      normal: up,
      offset: 0,
      viewport: view.viewport,
    });
    const orthographicPlaneDepth = planeDepthAtViewportGuard({
      camera: rig.orthographicCamera,
      edge: 'lower',
      normal: up,
      offset: 0,
      viewport: view.viewport,
    });
    expect(rig.perspectiveCamera.near).toBeCloseTo(Math.min(boundsNear.perspective, perspectivePlaneDepth), 10);
    expect(rig.orthographicCamera.near).toBeCloseTo(Math.min(boundsNear.orthographic, orthographicPlaneDepth), 10);
    expect(rig.perspectiveCamera.near).toBeGreaterThan(0);
    expect(rig.orthographicCamera.near).toBeGreaterThan(0);
    rig.dispose();
  });

  it('guards a top view against the explicit plane instead of the rolled camera up vector', () => {
    const view = createCameraView({
      ...initialView,
      bounds: { min: [-2, -2, -2], max: [2, 2, 2] },
      direction: [0, 0, 1],
      target: [0, 0, 0],
      up: [1, 0, 0],
      verticalSpan: 8,
    });
    const rig = createThreeCameraRig({ initialView: view });
    const camera = rig.perspectiveCamera;
    const boundsNear = camera.near;
    const planeOffsetMeters = camera.position.z - boundsNear / 2;

    rig.setClipPlanes(presentationClipPlanes([0, 0, 1], planeOffsetMeters));

    const expected = expectedPresentationNear({
      boundsNear,
      camera,
      normal: [0, 0, 1],
      offset: planeOffsetMeters,
      target: view.target,
      viewport: view.viewport,
    });
    expect(camera.near).toBeCloseTo(expected.near, 10);
    expect(camera.near).toBeLessThan(expected.oracle.requiredDepth);
    expect(camera.near).toBeLessThan(boundsNear);
    rig.dispose();
  });

  it.each(['perspective', 'orthographic'] as const)(
    'contains a plane whose closest guarded point is at the horizontal viewport edge for %s',
    (projection) => {
      const view = createCameraView({
        ...initialView,
        requestedVerticalFieldOfView: projection === 'perspective' ? 60 : 0,
        viewport: { width: 2400, height: 400, pixelRatio: 2 },
      });
      const rig = createThreeCameraRig({ initialView: view });
      const camera = projection === 'perspective' ? rig.perspectiveCamera : rig.orthographicCamera;
      const boundsNear = camera.near;
      const desiredDepth = boundsNear / 2;
      const forward = camera.getWorldDirection(new Vector3());
      const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      const normal = right.addScaledVector(forward, 0.2).normalize();
      const guardedX = 1 + 4 / (view.viewport.width * view.viewport.pixelRatio);
      const guardedY = 1 + 4 / (view.viewport.height * view.viewport.pixelRatio);
      const raycaster = new Raycaster();
      raycaster.setFromCamera(new Vector2(guardedX, guardedY), camera);
      const point = raycaster.ray.at(desiredDepth / raycaster.ray.direction.dot(forward), new Vector3());

      rig.setClipPlanes(presentationClipPlanes([normal.x, normal.y, normal.z], normal.dot(point)));

      expect(camera.near).toBeCloseTo(desiredDepth, 10);
      expect(camera.near).toBeLessThan(boundsNear);
      rig.dispose();
    },
  );

  it.each([
    { fov: 30, zoom: 0.75, viewport: { width: 1600, height: 500, pixelRatio: 1 } },
    { fov: 60, zoom: 1, viewport: { width: 900, height: 900, pixelRatio: 2 } },
    { fov: 85, zoom: 1.5, viewport: { width: 600, height: 1200, pixelRatio: 2 } },
  ] as const)('uses effective FOV/zoom and a DPR-aware guard ($fov°, zoom $zoom)', ({ fov, viewport, zoom }) => {
    const view = createCameraView({
      ...initialView,
      requestedVerticalFieldOfView: fov,
      perspectiveZoom: zoom,
      viewport,
    });
    const rig = createThreeCameraRig({ initialView: view });
    const boundsNear = rig.perspectiveCamera.near;

    rig.setClipPlanes(presentationClipPlanes(view.up));

    const planeDepth = planeDepthAtViewportGuard({
      camera: rig.perspectiveCamera,
      edge: 'lower',
      normal: view.up,
      offset: 0,
      viewport,
    });
    expect(rig.perspectiveCamera.near).toBeCloseTo(Math.min(boundsNear, planeDepth), 10);
    rig.dispose();
  });

  it('contains a non-zero physical plane offset without changing camera placement', () => {
    const rig = createThreeCameraRig({ initialView });
    const before = rig.readState();
    const planeOffsetMeters = 10;

    rig.setClipPlanes(presentationClipPlanes(initialView.up, planeOffsetMeters));

    expect(rig.perspectiveCamera.near).toBeCloseTo(
      planeDepthAtViewportGuard({
        camera: rig.perspectiveCamera,
        edge: 'lower',
        normal: initialView.up,
        offset: planeOffsetMeters,
        viewport: initialView.viewport,
      }),
      10,
    );
    const after = rig.readState();
    expect(after.position).toEqual(before.position);
    expect(after.target).toEqual(before.target);
    expect(after.projection).toEqual(before.projection);
    rig.dispose();
  });

  it.each([
    { direction: [1, -1, -0.7], planeOffsetMeters: 0, projection: 'perspective' },
    { direction: [1, -1, -0.7], planeOffsetMeters: 0, projection: 'orthographic' },
    { direction: [1, -1, -0.2], planeOffsetMeters: 0, projection: 'perspective' },
    { direction: [1, -1, -0.7], planeOffsetMeters: -10, projection: 'perspective' },
  ] as const)(
    'contains the guarded plane from below for $projection at offset $planeOffsetMeters',
    ({ direction, planeOffsetMeters, projection }) => {
      const view = createCameraView({ ...initialView, direction });
      const rig = createThreeCameraRig({ initialView: view });
      const camera = projection === 'perspective' ? rig.perspectiveCamera : rig.orthographicCamera;
      const boundsNear = camera.near;

      rig.setClipPlanes(presentationClipPlanes(view.up, planeOffsetMeters));

      const upperDepth = planeDepthAtViewportGuard({
        camera,
        edge: 'upper',
        normal: view.up,
        offset: planeOffsetMeters,
        viewport: view.viewport,
      });
      const expected = expectedPresentationNear({
        boundsNear,
        camera,
        normal: view.up,
        offset: planeOffsetMeters,
        target: view.target,
        viewport: view.viewport,
      });
      expect(upperDepth).toBeGreaterThan(0);
      expect(upperDepth).toBeLessThan(boundsNear);
      expect(camera.near).toBeCloseTo(expected.near, 10);
      rig.dispose();
    },
  );

  it('contains the guarded plane at both endpoints after crossing camera half-spaces', () => {
    const rig = createThreeCameraRig({ initialView });
    rig.actorRef.start();
    rig.actorRef.send({
      type: 'poseObserved',
      source: 'input',
      target: initialView.target,
      direction: [1, -1, -0.7],
      up: initialView.up,
      verticalSpan: initialView.verticalSpan,
      perspectiveZoom: initialView.perspectiveZoom,
    });
    const { view } = selectCameraDriverSnapshot(rig.actorRef.getSnapshot());
    const boundsNear = {
      perspective: rig.perspectiveCamera.near,
      orthographic: rig.orthographicCamera.near,
    };
    rig.setClipPlanes(presentationClipPlanes(view.up));

    for (const [projection, camera] of [
      ['perspective', rig.perspectiveCamera],
      ['orthographic', rig.orthographicCamera],
    ] as const) {
      const expected = expectedPresentationNear({
        boundsNear: boundsNear[projection],
        camera,
        normal: view.up,
        offset: 0,
        target: view.target,
        viewport: view.viewport,
      });
      expect(camera.near).toBeCloseTo(expected.near, 10);
      expect(camera.near).toBeGreaterThan(0);
      expect(camera.far).toBeGreaterThan(camera.near);
    }
    rig.dispose();
  });

  it('contains the guarded presentation plane across axes, projections, and finite viewing angles', () => {
    const axes = [
      {
        axis: 'x',
        bounds: { min: [-55, -180, -220], max: [55, 180, 220] } as const,
        target: [12, -20, 35] as const,
        up: [1, 0, 0] as const,
      },
      {
        axis: 'y',
        bounds: { min: [-220, -55, -180], max: [220, 55, 180] } as const,
        target: [35, 12, -20] as const,
        up: [0, 1, 0] as const,
      },
      {
        axis: 'z',
        bounds: initialView.bounds,
        target: initialView.target,
        up: initialView.up,
      },
    ] as const;
    const viewports = [
      { fov: 0.1, viewport: { width: 1600, height: 500, pixelRatio: 1 }, zoom: 0.5 },
      { fov: 15, viewport: { width: 1200, height: 700, pixelRatio: 2 }, zoom: 2 },
      { fov: 30, viewport: { width: 1600, height: 500, pixelRatio: 1 }, zoom: 0.75 },
      { fov: 60, viewport: { width: 900, height: 900, pixelRatio: 2 }, zoom: 1 },
      { fov: 85, viewport: { width: 600, height: 1200, pixelRatio: 2 }, zoom: 1.5 },
    ] as const;

    /* oxlint-disable max-depth -- the exhaustive Cartesian camera matrix is intentionally nested. */
    for (const { axis, bounds, target, up } of axes) {
      for (const elevationDegrees of [-75, -45, -30, -15, -7.5, -5, -1, -0.1, 0.1, 1, 5, 7.5, 15, 30, 45, 75]) {
        const elevation = (elevationDegrees * Math.PI) / 180;
        for (const azimuthDegrees of [0, 90, 180, 270]) {
          const azimuth = (azimuthDegrees * Math.PI) / 180;
          const tangentA = Math.cos(elevation) * Math.cos(azimuth);
          const tangentB = Math.cos(elevation) * Math.sin(azimuth);
          const normal = Math.sin(elevation);
          const direction = (
            axis === 'x'
              ? [normal, tangentA, tangentB]
              : axis === 'y'
                ? [tangentA, normal, tangentB]
                : [tangentA, tangentB, normal]
          ) as [number, number, number];

          for (const { fov, viewport, zoom } of viewports) {
            const view = createCameraView({
              ...initialView,
              bounds,
              direction,
              perspectiveZoom: zoom,
              requestedVerticalFieldOfView: fov,
              target,
              up,
              viewport,
            });
            const rig = createThreeCameraRig({ initialView: view });
            const boundsNear = {
              perspective: rig.perspectiveCamera.near,
              orthographic: rig.orthographicCamera.near,
            };
            const boundsFar = {
              perspective: rig.perspectiveCamera.far,
              orthographic: rig.orthographicCamera.far,
            };

            rig.setClipPlanes(presentationClipPlanes(up));

            for (const [projection, camera] of [
              ['perspective', rig.perspectiveCamera],
              ['orthographic', rig.orthographicCamera],
            ] as const) {
              const expected = expectedPresentationNear({
                boundsNear: boundsNear[projection],
                camera,
                normal: up,
                offset: 0,
                target,
                viewport,
              });
              const context = JSON.stringify({
                axis,
                azimuthDegrees,
                elevationDegrees,
                expected,
                fov,
                projection,
                viewport,
                zoom,
              });
              expect(
                Math.abs(camera.near - expected.near) / Math.max(1, Math.abs(expected.near)),
                context,
              ).toBeLessThan(1e-12);
              expect(camera.far, context).toBeCloseTo(boundsFar[projection] + view.verticalSpan * 4, 8);
              if (projection === 'orthographic' && expected.oracle.approachesZeroFromForward) {
                expect(camera.near, context).toBeLessThanOrEqual(0);
              } else {
                expect(camera.near, context).toBeGreaterThan(0);
              }
              expect(camera.far, context).toBeGreaterThan(camera.near);
            }
            rig.dispose();
          }
        }
      }
    }
    /* oxlint-enable max-depth -- exhaustive camera matrix ends. */
  });

  it.each([
    {
      axis: 'x',
      bounds: { min: [-55, -180, -220], max: [55, 180, 220] } as const,
      direction: [-0.01, -1, 1] as const,
      side: 'below',
      target: [0, -20, 35] as const,
      up: [1, 0, 0] as const,
    },
    {
      axis: 'x',
      bounds: { min: [-55, -180, -220], max: [55, 180, 220] } as const,
      direction: [0.001, -1, 1] as const,
      side: 'above',
      target: [12, -20, 35] as const,
      up: [1, 0, 0] as const,
    },
    {
      axis: 'y',
      bounds: { min: [-220, -55, -180], max: [220, 55, 180] } as const,
      direction: [1, -0.01, -1] as const,
      side: 'below',
      target: [35, 0, -20] as const,
      up: [0, 1, 0] as const,
    },
    {
      axis: 'y',
      bounds: { min: [-220, -55, -180], max: [220, 55, 180] } as const,
      direction: [1, 0.01, -1] as const,
      side: 'above',
      target: [35, 0, -20] as const,
      up: [0, 1, 0] as const,
    },
    {
      axis: 'z',
      bounds: initialView.bounds,
      direction: [1, -1, -0.01] as const,
      side: 'below',
      target: [35, -20, 0] as const,
      up: initialView.up,
    },
    {
      axis: 'z',
      bounds: initialView.bounds,
      direction: [1, -1, 0.01] as const,
      side: 'above',
      target: [35, -20, 0] as const,
      up: initialView.up,
    },
  ])(
    'contains the signed orthographic presentation depth when the guarded viewport crosses it for $axis-up from $side',
    ({ bounds, direction, target, up }) => {
      const view = createCameraView({ ...initialView, bounds, direction, target, up });
      const rig = createThreeCameraRig({ initialView: view });
      const boundsNear = rig.orthographicCamera.near;

      rig.setClipPlanes(presentationClipPlanes(up));

      const expected = expectedPresentationNear({
        boundsNear,
        camera: rig.orthographicCamera,
        normal: up,
        offset: 0,
        target,
        viewport: view.viewport,
      });
      expect(expected.oracle.approachesZeroFromForward).toBe(true);
      expect(expected.oracle.requiredDepth).toBeLessThan(0);
      expect(Math.abs(rig.orthographicCamera.near - expected.near) / Math.abs(expected.near)).toBeLessThan(1e-12);
      rig.dispose();
    },
  );

  it.each([
    { edge: 'lower', approachesZeroFromForward: false },
    { edge: 'upper', approachesZeroFromForward: true },
  ] as const)(
    'classifies an exact orthographic $edge depth-zero boundary by its forward side',
    ({ approachesZeroFromForward, edge }) => {
      const rig = createThreeCameraRig({ initialView });
      const camera = rig.orthographicCamera;
      const boundsNear = camera.near;
      const guardedViewportMagnitude = 1 + 4 / (initialView.viewport.height * initialView.viewport.pixelRatio);
      const raycaster = new Raycaster();
      raycaster.setFromCamera(
        new Vector2(0, edge === 'lower' ? -guardedViewportMagnitude : guardedViewportMagnitude),
        camera,
      );
      const normal = new Vector3(...initialView.up).normalize();
      const planeOffsetMeters = normal.dot(raycaster.ray.origin);

      rig.setClipPlanes(presentationClipPlanes(initialView.up, planeOffsetMeters));

      const expected = expectedPresentationNear({
        boundsNear,
        camera,
        normal: initialView.up,
        offset: planeOffsetMeters,
        target: initialView.target,
        viewport: initialView.viewport,
      });
      expect(expected.oracle.approachesZeroFromForward).toBe(approachesZeroFromForward);
      expect(camera.near).toBeCloseTo(expected.near, 12);
      rig.dispose();
    },
  );

  it('updates both persistent endpoints across shallow orthographic and projection transitions', () => {
    const transitionView = createCameraView({
      ...initialView,
      target: [35, -20, 0],
    });
    const referenceRig = createThreeCameraRig({ initialView: transitionView });
    const protectedRig = createThreeCameraRig({
      initialView: transitionView,
      clipPlanes: presentationClipPlanes(transitionView.up),
    });
    referenceRig.actorRef.start();
    protectedRig.actorRef.start();
    const events = [
      {
        type: 'poseObserved',
        source: 'input',
        target: transitionView.target,
        direction: [1, -1, 0.01],
        up: transitionView.up,
        verticalSpan: transitionView.verticalSpan,
        perspectiveZoom: transitionView.perspectiveZoom,
      },
      { type: 'setVerticalFieldOfView', verticalFieldOfView: 0 },
      {
        type: 'poseObserved',
        source: 'input',
        target: transitionView.target,
        direction: [1, -1, -0.01],
        up: transitionView.up,
        verticalSpan: transitionView.verticalSpan,
        perspectiveZoom: transitionView.perspectiveZoom,
      },
      { type: 'setVerticalFieldOfView', verticalFieldOfView: 0.1 },
      { type: 'setVerticalFieldOfView', verticalFieldOfView: 0 },
      { type: 'setViewport', viewport: { width: 600, height: 1200, pixelRatio: 2 } },
    ] as const;

    for (const event of events) {
      referenceRig.actorRef.send(event);
      protectedRig.actorRef.send(event);
      const { view } = selectCameraDriverSnapshot(protectedRig.actorRef.getSnapshot());
      for (const [projection, protectedCamera, referenceCamera] of [
        ['perspective', protectedRig.perspectiveCamera, referenceRig.perspectiveCamera],
        ['orthographic', protectedRig.orthographicCamera, referenceRig.orthographicCamera],
      ] as const) {
        const expected = expectedPresentationNear({
          boundsNear: referenceCamera.near,
          camera: protectedCamera,
          normal: view.up,
          offset: 0,
          target: view.target,
          viewport: view.viewport,
        });
        const context = JSON.stringify({ event, expected, projection });
        expect(
          Math.abs(protectedCamera.near - expected.near) / Math.max(1, Math.abs(expected.near)),
          context,
        ).toBeLessThan(1e-12);
        expect(protectedCamera.far, context).toBeGreaterThan(protectedCamera.near);
      }
    }

    referenceRig.dispose();
    protectedRig.dispose();
  });

  it('retains bounds-derived orthographic near when the view ray is parallel to the plane', () => {
    const horizontalView = createCameraView({
      ...initialView,
      direction: [1, -1, 0],
      target: [35, -20, 12],
      up: [0, 0, 1],
    });
    const rig = createThreeCameraRig({ initialView: horizontalView });
    const boundsNear = rig.orthographicCamera.near;

    rig.setClipPlanes(presentationClipPlanes(horizontalView.up));

    expect(rig.orthographicCamera.near).toBe(boundsNear);
    rig.dispose();
  });

  it.each([
    { endpoint: 'perspective', planePosition: 'on-camera', offsetFromCamera: 0 },
    { endpoint: 'orthographic', planePosition: 'on-camera', offsetFromCamera: 0 },
    { endpoint: 'orthographic', planePosition: 'behind-camera', offsetFromCamera: 1 },
  ] as const)('classifies $endpoint near for a $planePosition presentation plane', ({ endpoint, offsetFromCamera }) => {
    const rig = createThreeCameraRig({ initialView });
    const camera = endpoint === 'perspective' ? rig.perspectiveCamera : rig.orthographicCamera;
    const boundsNear = camera.near;
    const normal = new Vector3(...initialView.up).normalize();
    const planeOffsetMeters = normal.dot(camera.position) + offsetFromCamera;

    rig.setClipPlanes(presentationClipPlanes(initialView.up, planeOffsetMeters));

    const expected = expectedPresentationNear({
      boundsNear,
      camera,
      normal: initialView.up,
      offset: planeOffsetMeters,
      target: initialView.target,
      viewport: initialView.viewport,
    });
    expect(camera.near).toBeCloseTo(expected.near, 12);
    rig.dispose();
  });

  it('contains a perspective plane behind the center ray when a guarded viewport ray still sees it', () => {
    const rig = createThreeCameraRig({ initialView });
    const camera = rig.perspectiveCamera;
    const boundsNear = camera.near;
    const normal = new Vector3(...initialView.up).normalize();
    const planeOffsetMeters = normal.dot(camera.position) + 1;

    rig.setClipPlanes(presentationClipPlanes(initialView.up, planeOffsetMeters));

    const expected = expectedPresentationNear({
      boundsNear,
      camera,
      normal: initialView.up,
      offset: planeOffsetMeters,
      target: initialView.target,
      viewport: initialView.viewport,
    });
    expect(expected.oracle.requiredDepth).toBeLessThan(boundsNear);
    expect(camera.near).toBeCloseTo(expected.near, 10);
    rig.dispose();
  });

  it('keeps the perspective near floor when the guarded plane depth is smaller', () => {
    const rig = createThreeCameraRig({ initialView });
    const camera = rig.perspectiveCamera;
    const raycaster = new Raycaster();
    const guardedViewportY = -1 - 4 / (initialView.viewport.height * initialView.viewport.pixelRatio);
    raycaster.setFromCamera(new Vector2(0, guardedViewportY), camera);
    const forward = camera.getWorldDirection(new Vector3());
    const cameraDistance = camera.position.distanceTo(new Vector3(...initialView.target));
    const desiredPlaneDepth = cameraDistance * 1e-12;
    const planePoint = raycaster.ray.at(desiredPlaneDepth / raycaster.ray.direction.dot(forward), new Vector3());
    const planeOffsetMeters = new Vector3(...initialView.up).normalize().dot(planePoint);

    rig.setClipPlanes(presentationClipPlanes(initialView.up, planeOffsetMeters));

    expect(camera.near).toBeCloseTo(cameraDistance * cameraNearClipDistanceFraction, 12);
    rig.dispose();
  });

  it('does not resynchronize for an equal clipping policy', () => {
    let updates = 0;
    const rig = createThreeCameraRig({
      initialView,
      onUpdate() {
        updates += 1;
      },
    });
    rig.actorRef.start();
    rig.setClipPlanes(presentationClipPlanes(initialView.up));
    const afterFirstPolicy = updates;

    rig.setClipPlanes(presentationClipPlanes(initialView.up));

    expect(updates).toBe(afterFirstPolicy);
    rig.dispose();
  });

  it('should keep the render frame and the clip policy in the camera actor while it runs', () => {
    const updates: Array<Readonly<{ renderFrame: RenderFrame; clipPolicy: unknown; revision: number }>> = [];
    const rig = createThreeCameraRig({
      initialView,
      onUpdate(_camera, snapshot) {
        updates.push({
          renderFrame: snapshot.renderFrame,
          clipPolicy: snapshot.clipPolicy,
          revision: snapshot.revision,
        });
      },
    });
    rig.actorRef.start();
    updates.length = 0;
    const renderFrame: RenderFrame = {
      anchorFrameId: initialView.frameId,
      originMeters: [30, -25, 10],
      metersPerRenderUnit: 1e-3,
    };
    const clipPlanes = presentationClipPlanes(initialView.up, 2);

    rig.setRenderFrame(renderFrame);
    rig.setClipPlanes(clipPlanes);

    const { context } = rig.actorRef.getSnapshot();
    expect(context.renderFrame).toEqual(renderFrame);
    expect(context.clipPolicy).toEqual(clipPlanes);
    expect(rig.renderFrame).toEqual(renderFrame);
    // Presentation changes are not view changes: one synchronization each, at the same revision.
    expect(updates).toEqual([
      { renderFrame, clipPolicy: undefined, revision: 0 },
      { renderFrame, clipPolicy: clipPlanes, revision: 0 },
    ]);
    expect(context.lastChange).toEqual({ source: 'framing', revision: 0 });
    rig.dispose();
  });

  it('should present a render frame the camera actor takes as an event', () => {
    const rig = createThreeCameraRig({ initialView });
    rig.actorRef.start();
    const before = rig.perspectiveCamera.position.clone();
    const renderFrame: RenderFrame = {
      anchorFrameId: initialView.frameId,
      originMeters: [0, 0, 0],
      metersPerRenderUnit: 10,
    };

    rig.actorRef.send({ type: 'setRenderFrame', renderFrame });

    expect(rig.renderFrame).toEqual(renderFrame);
    expect(rig.perspectiveCamera.position.x).toBeCloseTo(before.x / 10, 9);
    expect(rig.perspectiveCamera.position.y).toBeCloseTo(before.y / 10, 9);
    expect(rig.perspectiveCamera.position.z).toBeCloseTo(before.z / 10, 9);
    rig.dispose();
  });

  it('should present a change made before the actor starts at once, and keep it once it starts', () => {
    const updates: Array<Readonly<{ renderFrame: RenderFrame; clipPolicy: unknown; revision: number }>> = [];
    const rig = createThreeCameraRig({
      initialView,
      onUpdate(_camera, snapshot) {
        updates.push({
          renderFrame: snapshot.renderFrame,
          clipPolicy: snapshot.clipPolicy,
          revision: snapshot.revision,
        });
      },
    });
    const reference = createThreeCameraRig({ initialView, clipPlanes: presentationClipPlanes(initialView.up, 3) });
    const renderFrame: RenderFrame = {
      anchorFrameId: initialView.frameId,
      originMeters: [1, 2, 3],
      metersPerRenderUnit: 0.5,
    };
    const clipPlanes = presentationClipPlanes(initialView.up, 3);

    rig.setRenderFrame(renderFrame);
    rig.setClipPlanes(clipPlanes);

    expect(rig.renderFrame).toEqual(renderFrame);
    expect(rig.perspectiveCamera.near).toBeCloseTo(reference.perspectiveCamera.near / 0.5, 9);
    // Each change presents at once, as it did before the camera actor owned the frame.
    expect(updates).toEqual([
      { renderFrame, clipPolicy: undefined, revision: 0 },
      { renderFrame, clipPolicy: clipPlanes, revision: 0 },
    ]);
    const { near } = rig.perspectiveCamera;
    const position = rig.perspectiveCamera.position.clone();
    updates.length = 0;

    rig.actorRef.start();

    // One presentation on start, of the final frame and policy: no superseded frame is replayed.
    expect(updates).toEqual([{ renderFrame, clipPolicy: clipPlanes, revision: 0 }]);
    expect(rig.actorRef.getSnapshot().context.renderFrame).toEqual(renderFrame);
    expect(rig.actorRef.getSnapshot().context.clipPolicy).toEqual(clipPlanes);
    expect(rig.renderFrame).toEqual(renderFrame);
    expect(rig.perspectiveCamera.near).toBe(near);
    expect(rig.perspectiveCamera.position.toArray()).toEqual(position.toArray());
    reference.dispose();
    rig.dispose();
  });

  it('should take a change made from inside onUpdate at once, and keep it after the actor takes it', () => {
    const renderFrame: RenderFrame = {
      anchorFrameId: initialView.frameId,
      originMeters: [0, 0, 0],
      metersPerRenderUnit: 4,
    };
    const clipPlanes = { farPaddingVerticalSpans: 6 };
    const presented: Array<Readonly<{ metersPerRenderUnit: number; clipPolicy: unknown; revision: number }>> = [];
    const readBack: unknown[] = [];
    let reentered = false;
    const rig = createThreeCameraRig({
      initialView,
      onUpdate(_camera, snapshot) {
        presented.push({
          metersPerRenderUnit: snapshot.renderFrame.metersPerRenderUnit,
          clipPolicy: snapshot.clipPolicy,
          revision: snapshot.revision,
        });
        if (snapshot.revision === 1 && !reentered) {
          reentered = true;
          rig.setRenderFrame(renderFrame);
          rig.setClipPlanes(clipPlanes);
          readBack.push(rig.renderFrame, expectedPosition(rig, renderFrame), rig.perspectiveCamera.position.toArray());
        }
      },
    });
    rig.actorRef.start();
    presented.length = 0;

    rig.actorRef.send({ type: 'setViewport', viewport: { width: 900, height: 600, pixelRatio: 1 } });

    // Read back on return from the setters, while the actor was still delivering revision 1.
    expect(readBack[0]).toEqual(renderFrame);
    expect(readBack[2]).toEqual(readBack[1]);
    const { context } = rig.actorRef.getSnapshot();
    expect(context.renderFrame).toEqual(renderFrame);
    expect(context.clipPolicy).toEqual(clipPlanes);
    expect(rig.renderFrame).toEqual(renderFrame);
    // Each setter presents at once inside the delivery; the actor takes the queued events afterwards, which changes
    // nothing presented, so they neither notify again nor present an older frame.
    expect(presented).toEqual([
      { metersPerRenderUnit: 1, clipPolicy: undefined, revision: 1 },
      { metersPerRenderUnit: 4, clipPolicy: undefined, revision: 1 },
      { metersPerRenderUnit: 4, clipPolicy: clipPlanes, revision: 1 },
    ]);
    expect(rig.perspectiveCamera.position.toArray()).toEqual(readBack[1]);
    rig.dispose();
  });

  it('should present a change made after the actor stops without a dead letter', () => {
    const rejections: string[] = [];
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const rig = createThreeCameraRig({
      initialView,
      onRejectedEvent: (rejection) => rejections.push(`${rejection.event.type}:${rejection.reason}`),
    });
    rig.actorRef.start();
    rig.actorRef.stop();
    const renderFrame: RenderFrame = {
      anchorFrameId: initialView.frameId,
      originMeters: [0, 0, 0],
      metersPerRenderUnit: 2,
    };
    const { far } = rig.perspectiveCamera;

    rig.setRenderFrame(renderFrame);
    rig.setClipPlanes({ farPaddingVerticalSpans: 8 });

    expect(rejections).toEqual([]);
    expect(warnings).not.toHaveBeenCalled();
    expect(rig.renderFrame).toEqual(renderFrame);
    expect(rig.perspectiveCamera.position.toArray()).toEqual(expectedPosition(rig, renderFrame));
    expect(rig.perspectiveCamera.far).toBeCloseTo((far + initialView.verticalSpan * 8) / 2, 6);
    warnings.mockRestore();
    rig.dispose();
  });

  it('should keep a frame set while stopped when a restored actor starts, and keep presenting its changes', () => {
    const rig = createThreeCameraRig({ initialView });
    rig.actorRef.start();
    rig.actorRef.send({ type: 'setViewport', viewport: { width: 900, height: 600, pixelRatio: 1 } });
    const persisted = rig.actorRef.getPersistedSnapshot();
    rig.actorRef.stop();
    const stoppedFrame: RenderFrame = {
      anchorFrameId: initialView.frameId,
      originMeters: [0, 0, 0],
      metersPerRenderUnit: 5,
    };
    rig.setRenderFrame(stoppedFrame);

    const restored = createActor(rig.actorRef.logic, { snapshot: persisted }).start();

    expect(rig.renderFrame).toEqual(stoppedFrame);
    expect(restored.getSnapshot().context.renderFrame).toEqual(stoppedFrame);
    expect(rig.perspectiveCamera.position.toArray()).toEqual(expectedPosition(rig, stoppedFrame));

    const laterFrame: RenderFrame = {
      anchorFrameId: initialView.frameId,
      originMeters: [1, 1, 1],
      metersPerRenderUnit: 3,
    };
    rig.setRenderFrame(laterFrame);
    expect(rig.renderFrame).toEqual(laterFrame);
    expect(rig.perspectiveCamera.position.toArray()).toEqual(expectedPosition(rig, laterFrame));

    // A later change of the restored actor presents in the frame the rig set, not the stale one.
    restored.send({ type: 'setVerticalFieldOfView', verticalFieldOfView: 45 });
    expect(rig.renderFrame).toEqual(laterFrame);
    expect(rig.perspectiveCamera.fov).toBe(45);
    expect(rig.perspectiveCamera.position.toArray()).toEqual(
      expectedPosition(rig, laterFrame, restored.getSnapshot().context.view),
    );
    restored.stop();
    rig.dispose();
  });

  it('should present a change made after disposal without sending the stopped actor anything', () => {
    const rejections: unknown[] = [];
    const rig = createThreeCameraRig({ initialView, onRejectedEvent: (rejection) => rejections.push(rejection) });
    rig.actorRef.start();
    rig.dispose();
    const renderFrame: RenderFrame = {
      anchorFrameId: initialView.frameId,
      originMeters: [0, 0, 0],
      metersPerRenderUnit: 2,
    };
    const { far } = rig.perspectiveCamera;

    rig.setRenderFrame(renderFrame);
    rig.setClipPlanes({ farPaddingVerticalSpans: 8 });

    expect(rig.renderFrame).toEqual(renderFrame);
    expect(rig.perspectiveCamera.far).toBeCloseTo((far + initialView.verticalSpan * 8) / 2, 6);
    expect(rejections).toEqual([]);
  });

  it('should forward the clock and the rejection hook to the camera actor', () => {
    const clock = new SimulatedClock();
    const rejections: string[] = [];
    const rig = createThreeCameraRig({
      initialView,
      clock,
      onRejectedEvent: (rejection) => rejections.push(`${rejection.event.type}:${rejection.reason}`),
    });
    rig.actorRef.start();

    rig.actorRef.send({
      type: 'poseObserved',
      target: [1, 2, 3],
      direction: [0, -1, 0],
      up: [0, 0, 1],
      verticalSpan: 20,
      source: 'input',
    });
    expect(rig.actorRef.getSnapshot().matches({ input: 'settling' })).toBe(true);
    clock.increment(cameraPoseSettleMilliseconds);
    expect(rig.actorRef.getSnapshot().matches({ input: 'idle' })).toBe(true);

    rig.actorRef.send({ type: 'setVerticalFieldOfView', verticalFieldOfView: Number.NaN });
    expect(rejections).toEqual(['setVerticalFieldOfView:refusedPayload']);
    expect(rig.actorRef.getSnapshot().status).toBe('active');
    rig.dispose();
  });

  it('keeps clipping policy state isolated between camera rigs', () => {
    const firstRig = createThreeCameraRig({ initialView });
    const secondRig = createThreeCameraRig({ initialView });
    const secondNear = secondRig.perspectiveCamera.near;
    const secondFar = secondRig.perspectiveCamera.far;

    firstRig.setClipPlanes(presentationClipPlanes(initialView.up));

    expect(secondRig.perspectiveCamera.near).toBe(secondNear);
    expect(secondRig.perspectiveCamera.far).toBe(secondFar);
    firstRig.dispose();
    secondRig.dispose();
  });

  it.each([1e-12, 1e-9, 1e-6, 1e-3, 1, 1e3, 1e6, 1e9, 1e12])(
    'keeps visible-span clip padding covariant at physical scale %s',
    (scale) => {
      const scaledView = createCameraView({
        ...initialView,
        target: initialView.target.map((value) => value * scale) as [number, number, number],
        verticalSpan: initialView.verticalSpan * scale,
        bounds: {
          min: initialView.bounds.min.map((value) => value * scale) as [number, number, number],
          max: initialView.bounds.max.map((value) => value * scale) as [number, number, number],
        },
      });
      const rig = createThreeCameraRig({
        initialView: scaledView,
        renderFrame: {
          anchorFrameId: scaledView.frameId,
          originMeters: [0, 0, 0],
          metersPerRenderUnit: scale,
        },
        clipPlanes: presentationClipPlanes(scaledView.up),
      });
      const referenceRig = createThreeCameraRig({
        initialView,
        clipPlanes: presentationClipPlanes(initialView.up),
      });

      expect(rig.perspectiveCamera.near).toBeCloseTo(referenceRig.perspectiveCamera.near, 8);
      expect(rig.perspectiveCamera.far).toBeCloseTo(referenceRig.perspectiveCamera.far, 8);
      expect(rig.orthographicCamera.near).toBeCloseTo(referenceRig.orthographicCamera.near, 8);
      expect(rig.orthographicCamera.far).toBeCloseTo(referenceRig.orthographicCamera.far, 8);
      referenceRig.dispose();
      rig.dispose();
    },
  );

  it('publishes updates in revision order and disposes once', () => {
    const revisions: number[] = [];
    const rig = createThreeCameraRig({
      initialView,
      onUpdate(_camera, snapshot) {
        revisions.push(snapshot.revision);
      },
    });
    let completionCount = 0;
    rig.actorRef.subscribe({
      complete() {
        completionCount += 1;
      },
    });
    rig.actorRef.start();
    rig.actorRef.send({ type: 'setVerticalFieldOfView', verticalFieldOfView: 45 });
    rig.actorRef.send({ type: 'setViewport', viewport: { width: 900, height: 600, pixelRatio: 1 } });

    expect(revisions).toEqual([0, 1, 2]);
    expect(selectCameraProjection(rig.actorRef.getSnapshot())).toEqual({
      kind: 'perspective',
      verticalFieldOfView: 45,
    });
    rig.dispose();
    rig.dispose();
    expect(completionCount).toBe(1);
  });
});
