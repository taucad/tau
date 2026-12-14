import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as cameraModule from '#index.js';

import {
  cameraNearClipDistanceFraction,
  cameraProjectionForVerticalFieldOfView,
  clipPlanesForCameraBounds,
  createCameraState,
  createCameraView,
  findPerspectiveHandoffVerticalFieldOfView,
  frameCameraBounds,
  maximumProjectedPixelDelta,
  orthographicFrustumForVerticalSpan,
  perspectiveDistanceForVerticalSpan,
  perspectiveVerticalSpan,
  resolveCameraFrame,
  resolveCameraState,
  resolveCameraUp,
} from '#camera-domain.js';

const bounds = {
  min: [-220, -180, -55],
  max: [220, 180, 55],
} as const;

const volumetricBounds = { min: [0, 0, 0], max: [20, 14, 8] } as const;
const volumetricCorners = [
  [0, 0, 0],
  [20, 0, 0],
  [0, 14, 0],
  [20, 14, 0],
  [0, 0, 8],
  [20, 0, 8],
  [0, 14, 8],
  [20, 14, 8],
] as const;

const createView = () =>
  createCameraView({
    frameId: 'test-root',
    requestedVerticalFieldOfView: 60,
    perspectiveZoom: 1,
    target: [35, -20, 12],
    direction: [1, -1, 0.7],
    up: [0, 0, 1],
    verticalSpan: 600,
    viewport: { width: 1536, height: 900, pixelRatio: 2 },
    bounds,
  });

const dot = (left: readonly number[], right: readonly number[]): number =>
  left[0]! * right[0]! + left[1]! * right[1]! + left[2]! * right[2]!;

const cross = (left: readonly number[], right: readonly number[]): [number, number, number] => [
  left[1]! * right[2]! - left[2]! * right[1]!,
  left[2]! * right[0]! - left[0]! * right[2]!,
  left[0]! * right[1]! - left[1]! * right[0]!,
];

const normalize = (value: readonly number[]): [number, number, number] => {
  const length = Math.hypot(...value);
  return [value[0]! / length, value[1]! / length, value[2]! / length];
};

const projectedPoint = ({
  point,
  view,
  distance,
}: {
  point: readonly [number, number, number];
  view: ReturnType<typeof createCameraView>;
  distance: number;
}): readonly [number, number] => {
  const forward = view.direction.map((coordinate) => -coordinate);
  const right = normalize(cross(forward, view.up));
  const screenUp = normalize(cross(right, forward));
  const eye = view.target.map((coordinate, index) => coordinate + view.direction[index]! * distance);
  const offset = point.map((coordinate, index) => coordinate - eye[index]!);
  const tangent = Math.tan((view.requestedVerticalFieldOfView * Math.PI) / 360);
  const depth = dot(offset, forward);
  return [
    (dot(offset, right) * view.perspectiveZoom) / (depth * tangent * (view.viewport.width / view.viewport.height)),
    (dot(offset, screenUp) * view.perspectiveZoom) / (depth * tangent),
  ];
};

describe('@taucad/camera', () => {
  it('publishes only the consumed runtime surface', () => {
    expect(Object.keys(cameraModule).sort()).toEqual([
      'cameraNearClipDistanceFraction',
      'createCameraState',
      'createCameraView',
      'frameCameraBounds',
      'maximumProjectedPixelDelta',
      'perspectiveVerticalSpan',
      'resolveCameraState',
      'resolveCameraUp',
    ]);
  });

  it('resolves a complete serializable state from the framed view', () => {
    const view = frameCameraBounds({ view: createView(), bounds: volumetricBounds });
    const frame = resolveCameraFrame({ view });

    expect(resolveCameraState({ view })).toEqual({
      frameId: view.frameId,
      position: [
        view.target[0] + view.direction[0] * frame.distance,
        view.target[1] + view.direction[1] * frame.distance,
        view.target[2] + view.direction[2] * frame.distance,
      ],
      target: view.target,
      up: view.up,
      projection: {
        kind: 'perspective',
        verticalFieldOfView: 60,
        zoom: frame.zoom,
      },
      clipping: frame.clipping,
      aspect: view.viewport.width / view.viewport.height,
    });
  });

  it('copies and validates complete serializable camera state', () => {
    const state = createCameraState({
      frameId: 'test-root',
      position: [8, -6, 4],
      target: [1, 2, 3],
      up: [0, 0, 2],
      projection: { kind: 'perspective', verticalFieldOfView: 45, zoom: 1.5 },
      clipping: { near: 0.1, far: 1000 },
      aspect: 16 / 9,
    });

    expect(state.up).toEqual([0, 0, 1]);
    expect(state.projection).toEqual({ kind: 'perspective', verticalFieldOfView: 45, zoom: 1.5 });
    expect(() => createCameraState({ ...state, position: state.target })).toThrow(RangeError);
    expect(() => createCameraState({ ...state, clipping: { near: 1, far: 1 } })).toThrow(RangeError);
  });

  it('uses exact native endpoint projection semantics', () => {
    expect(cameraProjectionForVerticalFieldOfView(0)).toEqual({ kind: 'orthographic' });
    expect(cameraProjectionForVerticalFieldOfView(0.001)).toEqual({ kind: 'perspective', verticalFieldOfView: 0.001 });
    expect(() => cameraProjectionForVerticalFieldOfView(-1)).toThrow(RangeError);
    expect(() => cameraProjectionForVerticalFieldOfView(Number.NaN)).toThrow(RangeError);
  });

  it('round-trips perspective span and distance', () => {
    const verticalSpan = perspectiveVerticalSpan({ distance: 42, verticalFieldOfView: 37, zoom: 1.4 });
    expect(perspectiveDistanceForVerticalSpan({ verticalSpan, verticalFieldOfView: 37, zoom: 1.4 })).toBeCloseTo(
      42,
      12,
    );
  });

  it('preserves vertical span across viewport aspects', () => {
    expect(orthographicFrustumForVerticalSpan({ verticalSpan: 10, aspect: 2 })).toEqual({
      left: -10,
      right: 10,
      top: 5,
      bottom: -5,
    });
    expect(orthographicFrustumForVerticalSpan({ verticalSpan: 10, aspect: 0.5 })).toEqual({
      left: -2.5,
      right: 2.5,
      top: 5,
      bottom: -5,
    });
  });

  it('normalizes arbitrary directions and rejects invalid views', () => {
    const view = createView();
    expect(Math.hypot(...view.direction)).toBeCloseTo(1, 12);
    expect(view.target).toEqual([35, -20, 12]);
    expect(() => createCameraView({ ...view, direction: [0, 0, 0] })).toThrow(RangeError);
    expect(() => createCameraView({ ...view, up: view.direction })).toThrow(RangeError);
    expect(() => createCameraView({ ...view, viewport: { ...view.viewport, width: 0 } })).toThrow(RangeError);
    expect(() => createCameraView({ ...view, perspectiveZoom: 0 })).toThrow(RangeError);
    expect(() => createCameraView({ ...view, bounds: { min: [1, 0, 0], max: [0, 1, 1] } })).toThrow(RangeError);
  });

  it('derives finite tight frames for both native endpoints', () => {
    const perspective = resolveCameraFrame({ view: createView() });
    const orthographic = resolveCameraFrame({ view: { ...createView(), requestedVerticalFieldOfView: 0 } });

    expect(perspective.projection.kind).toBe('perspective');
    expect(perspective.clipping.near).toBeGreaterThan(0);
    expect(perspective.clipping.far).toBeGreaterThan(perspective.clipping.near);
    expect(orthographic.projection.kind).toBe('orthographic');
    expect(orthographic.frustum).toEqual({ left: -512, right: 512, top: 300, bottom: -300 });
    expect(orthographic.clipping.far / orthographic.clipping.near).toBeLessThan(100);
  });

  it('keeps the orthographic endpoint in front when the target lies past the bounds', () => {
    const view = createView();
    const direction = normalize(view.direction);
    // Target 10 000 units toward the camera from the bounds: every corner lies behind it.
    const target = view.target.map((coordinate, index) => coordinate + direction[index]! * 10_000) as [
      number,
      number,
      number,
    ];
    const frame = resolveCameraFrame({ view: { ...view, target, verticalSpan: 1, requestedVerticalFieldOfView: 0 } });

    expect(frame.distance).toBeGreaterThan(0);
    expect(frame.clipping.near).toBeGreaterThan(0);
    expect(frame.clipping.far).toBeGreaterThan(frame.clipping.near);
  });

  it('frames off-origin bounds without changing orientation or viewport', () => {
    const view = createView();
    const framed = frameCameraBounds({
      view,
      bounds: { min: [120, -80, 25], max: [360, 140, 145] },
    });

    expect(framed.target).toEqual([240, 30, 85]);
    expect(framed.direction).toEqual(view.direction);
    expect(framed.viewport).toEqual(view.viewport);
    expect(framed.verticalSpan).toBeGreaterThan(0);
  });

  it('should retain the established distance and projected-corner zoom for a volumetric fit', () => {
    const framed = frameCameraBounds({
      view: createCameraView({
        ...createView(),
        requestedVerticalFieldOfView: 45,
        direction: [0.6123724357, -0.6123724357, 0.5],
        viewport: { width: 768, height: 576, pixelRatio: 1 },
      }),
      bounds: volumetricBounds,
      margin: 0.1,
    });
    const frame = resolveCameraFrame({ view: framed });

    expect(frame.distance).toBeCloseTo(35.80857393759436, 10);
    expect(framed.perspectiveZoom).toBeCloseTo(1.0780348619822133, 10);
    expect(framed.verticalSpan).toBeCloseTo(27.517471831882276, 10);
    expect(frame.zoom).toBe(framed.perspectiveZoom);

    const coordinates = volumetricCorners.map((point) =>
      projectedPoint({ point, view: framed, distance: frame.distance }),
    );
    expect(Math.max(...coordinates.flatMap(([x, y]) => [Math.abs(x), Math.abs(y)]))).toBeCloseTo(0.9, 12);
    expect(coordinates.every(([x, y]) => Math.abs(x) <= 0.9 + 1e-12 && Math.abs(y) <= 0.9 + 1e-12)).toBe(true);
    expect(projectedPoint({ point: [20, 14, 8], view: framed, distance: frame.distance })).toEqual([
      expect.closeTo(0.7339073792460098, 10),
      expect.closeTo(0.19564989226469048, 10),
    ]);
  });

  it('should frame orthographic bounds from projected corners at the current aspect', () => {
    const framed = frameCameraBounds({
      view: createCameraView({
        ...createView(),
        requestedVerticalFieldOfView: 0,
        perspectiveZoom: 1.75,
        direction: [0.6123724357, -0.6123724357, 0.5],
        viewport: { width: 768, height: 576, pixelRatio: 1 },
      }),
      bounds: volumetricBounds,
      margin: 0.1,
    });
    const frame = resolveCameraFrame({ view: framed });

    expect(framed.perspectiveZoom).toBe(1.75);
    expect(frame.zoom).toBe(1);
    expect(frame.frustum).toBeDefined();
    const halfWidth = frame.frustum!.right;
    const halfHeight = frame.frustum!.top;
    const center = framed.target;
    const forward = framed.direction.map((coordinate) => -coordinate);
    const right = normalize(cross(forward, framed.up));
    const screenUp = normalize(cross(right, forward));
    const coordinates = volumetricCorners.map((point) => {
      const offset = point.map((coordinate, index) => coordinate - center[index]!);
      return [dot(offset, right) / halfWidth, dot(offset, screenUp) / halfHeight] as const;
    });
    expect(Math.max(...coordinates.flatMap(([x, y]) => [Math.abs(x), Math.abs(y)]))).toBeCloseTo(0.9, 12);
  });

  it('derives a positive handoff from the physical-pixel budget', () => {
    const view = createView();
    const handoff = findPerspectiveHandoffVerticalFieldOfView({
      view,
      maximumVerticalFieldOfView: 60,
      pixelBudget: 0.25,
    });
    const delta = maximumProjectedPixelDelta({ view, perspectiveVerticalFieldOfView: handoff });

    expect(handoff).toBeGreaterThan(0);
    expect(handoff).toBeLessThan(0.1);
    expect(delta).toBeLessThanOrEqual(0.25);
    expect(maximumProjectedPixelDelta({ view, perspectiveVerticalFieldOfView: handoff * 1.01 })).toBeGreaterThan(0.25);
  });

  it('accounts for resize and physical pixel ratio in the handoff', () => {
    const view = createView();
    const base = findPerspectiveHandoffVerticalFieldOfView({ view, maximumVerticalFieldOfView: 60 });
    const denser = findPerspectiveHandoffVerticalFieldOfView({
      view: createCameraView({ ...view, viewport: { width: 3072, height: 1800, pixelRatio: 2 } }),
      maximumVerticalFieldOfView: 60,
    });
    const higherRatio = findPerspectiveHandoffVerticalFieldOfView({
      view: createCameraView({ ...view, viewport: { ...view.viewport, pixelRatio: 3 } }),
      maximumVerticalFieldOfView: 60,
    });

    expect(denser).toBeLessThan(base);
    expect(higherRatio).toBeLessThan(base);
  });

  it('is scale-covariant from 1e-30 through 1e30 metres', () => {
    const scales = [1e-30, 1e-24, 1e-18, 1e-12, 1e-9, 1e-6, 1e-3, 1, 1e3, 1e6, 1e12, 1e18, 1e24, 1e30];
    const baseBounds = { min: [-2, -1, -0.5], max: [2, 1, 0.5] } as const;
    const baseView = createCameraView({
      ...createView(),
      target: [0, 0, 0],
      verticalSpan: 6,
      bounds: baseBounds,
    });
    const baseFramed = frameCameraBounds({ view: baseView, bounds: baseBounds });
    const baseFrame = resolveCameraFrame({ view: baseFramed });
    const baseDelta = maximumProjectedPixelDelta({ view: baseFramed, perspectiveVerticalFieldOfView: 0.05 });

    for (const scale of scales) {
      const scaledBounds = {
        min: baseBounds.min.map((value) => value * scale) as [number, number, number],
        max: baseBounds.max.map((value) => value * scale) as [number, number, number],
      };
      const framed = frameCameraBounds({
        view: createCameraView({
          ...baseView,
          target: baseView.target.map((value) => value * scale) as [number, number, number],
          verticalSpan: baseView.verticalSpan * scale,
          bounds: scaledBounds,
        }),
        bounds: scaledBounds,
      });
      const frame = resolveCameraFrame({ view: framed });

      expect(framed.verticalSpan / scale).toBeCloseTo(baseFramed.verticalSpan, 10);
      expect(frame.distance / scale).toBeCloseTo(baseFrame.distance, 10);
      expect(frame.clipping.near / scale).toBeCloseTo(baseFrame.clipping.near, 9);
      expect(frame.clipping.far / scale).toBeCloseTo(baseFrame.clipping.far, 9);
      expect(frame.clipping.far / frame.clipping.near).toBeCloseTo(baseFrame.clipping.far / baseFrame.clipping.near, 9);
      expect(maximumProjectedPixelDelta({ view: framed, perspectiveVerticalFieldOfView: 0.05 })).toBeCloseTo(
        baseDelta,
        8,
      );
    }
  });
});

describe('clipPlanesForCameraBounds', () => {
  const cube = { min: [-1, -1, -1], max: [1, 1, 1] } as const;
  const target = [0, 0, 0] as const;
  const direction = normalize([1, -1, 0.7]);
  const clip = (distance: number) => clipPlanesForCameraBounds({ bounds: cube, target, direction, distance });
  const nearestCornerDepth = (distance: number): number =>
    Math.min(
      ...[-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => distance - dot([x, y, z], direction)))),
    );

  it('should fit the near plane a margin before the nearest corner while the camera stands clear of the bounds', () => {
    const distance = 12;
    const margin = Math.hypot(2, 2, 2) * 0.05;

    expect(clip(distance).near).toBeCloseTo(nearestCornerDepth(distance) - margin, 12);
    expect(clip(distance).near).toBeGreaterThan(distance * cameraNearClipDistanceFraction);
  });

  it('should keep the near plane at the distance floor when the camera is inside the bounds', () => {
    const distance = 0.3;
    const { near, far } = clip(distance);

    expect(nearestCornerDepth(distance)).toBeLessThan(0);
    expect(near).toBe(distance * cameraNearClipDistanceFraction);
    expect(near).toBeLessThan(distance);
    expect(far).toBeGreaterThan(distance);
    // The old 1e-9 floor left far / near near 1e10, past float32 forward depth.
    expect(far / near).toBeLessThan(1e3);
  });

  it('should never place the near plane behind the floor or past the target as the camera dollies in', () => {
    for (let distance = 20; distance > 1e-6; distance *= 0.8) {
      const { near, far } = clip(distance);
      const nearest = nearestCornerDepth(distance);
      const floor = distance * cameraNearClipDistanceFraction;

      expect(near).toBeGreaterThanOrEqual(nearest > 0 ? Math.min(floor, nearest / 2) : floor);
      if (nearest > 0) {
        expect(near).toBeLessThan(nearest);
      }
      expect(near).toBeLessThan(distance);
      expect(far).toBeGreaterThan(near);
    }
  });

  it('should not cut the bounds when the nearest corner is closer than the distance floor', () => {
    // A rod framed end-on: its near end sits about 0.3% of the target distance in front of the camera.
    const rod = { min: [0, 0, 0], max: [0.001, 0.6, 0.001] } as const;
    const distance = 0.3005;
    const { near } = clipPlanesForCameraBounds({
      bounds: rod,
      target: [0.0005, 0.3, 0.0005],
      direction: [0, 1, 0],
      distance,
    });

    expect(near).toBeCloseTo(0.0005 / 2, 12);
  });

  it('should keep a positive depth range when every corner lies behind the camera', () => {
    const { near, far } = clipPlanesForCameraBounds({ bounds: cube, target: [-3, 3, -2.1], direction, distance: 0.5 });

    expect(near).toBe(0.5 * cameraNearClipDistanceFraction);
    expect(far).toBeGreaterThan(near);
  });

  it('should keep the orthographic 1e-9 floor', () => {
    // The camera stands 1 in front of bounds a million units past the target: the margin passes the nearest corner.
    const orthographic = clipPlanesForCameraBounds({
      bounds: { min: [-0.1, -0.1, 999_999.9], max: [0.1, 0.1, 1_000_000.1] },
      target: [0, 0, 0],
      direction: [0, 0, 1],
      distance: 1_000_001.1,
      projection: 'orthographic',
    });

    expect(orthographic.near).toBeCloseTo(1_000_001.1 * 1e-9, 15);
  });

  it('should resolve orthographic frames with the orthographic floor', () => {
    for (const verticalSpan of [0.001, 1, 600, 1e5]) {
      for (const offset of [-1e4, 0, 1e4]) {
        const view = createView();
        const viewTarget = view.target.map((coordinate, index) => coordinate + view.direction[index]! * offset) as [
          number,
          number,
          number,
        ];
        const frame = resolveCameraFrame({
          view: { ...view, target: viewTarget, verticalSpan, requestedVerticalFieldOfView: 0 },
        });
        const bounded = clipPlanesForCameraBounds({
          ...view,
          target: viewTarget,
          distance: frame.distance,
          projection: 'orthographic',
        });

        expect(frame.clipping).toEqual(bounded);
      }
    }
  });

  it('should keep a perspective camera dollied to 2x through 8x of its fit at a usable depth ratio', () => {
    const view = frameCameraBounds({ view: createView(), bounds: volumetricBounds });
    for (const magnification of [2, 3, 4, 8]) {
      const frame = resolveCameraFrame({ view: { ...view, verticalSpan: view.verticalSpan / magnification } });

      expect(frame.clipping.near).toBeGreaterThanOrEqual(frame.distance * cameraNearClipDistanceFraction);
      expect(frame.clipping.far / frame.clipping.near).toBeLessThan(1e3);
    }
  });
});

describe('resolveCameraUp', () => {
  it('should keep the preferred up, normalized, when it is not parallel to the direction', () => {
    expect(resolveCameraUp({ direction: [1, 1, 1], preferredUp: [0, 0, 2] })).toEqual([0, 0, 1]);
  });

  it.each([
    ['along', [0, 0, 5]],
    ['against', [0, 0, -5]],
  ] as const)(
    'should fall back to the fallback up when the preferred up runs %s the direction',
    (_label, direction) => {
      expect(resolveCameraUp({ direction, preferredUp: [0, 0, 1], fallbackUp: [0, 3, 0] })).toEqual([0, 1, 0]);
    },
  );

  it('should fall back to the default up when the preferred up is parallel and no fallback is given', () => {
    expect(resolveCameraUp({ direction: [0, 0, 1], preferredUp: [0, 0, 1] })).toEqual([0, 1, 0]);
    const diagonal = resolveCameraUp({ direction: [0, 0, 1], preferredUp: [0, 0, 1], defaultUp: [1, 1, 0] });
    expect(diagonal[0]).toBeCloseTo(Math.SQRT1_2, 15);
    expect(diagonal[1]).toBeCloseTo(Math.SQRT1_2, 15);
    expect(diagonal[2]).toBe(0);
  });

  it('should fall back to the x axis when the default up is parallel too', () => {
    expect(resolveCameraUp({ direction: [0, 1, 0], preferredUp: [0, 2, 0], fallbackUp: [0, -1, 0] })).toEqual([
      1, 0, 0,
    ]);
  });

  it('should skip a zero-length candidate', () => {
    expect(resolveCameraUp({ direction: [1, 0, 0], preferredUp: [0, 0, 0], fallbackUp: [0, 0, 4] })).toEqual([0, 0, 1]);
  });

  it('should return a unit candidate that is never parallel to the direction', () => {
    const coordinate = fc.double({ min: -1000, max: 1000, noNaN: true });
    const vector = fc.tuple(coordinate, coordinate, coordinate);
    const unitOf = (value: readonly [number, number, number]): readonly [number, number, number] => {
      const length = Math.hypot(...value);
      return [value[0] / length, value[1] / length, value[2] / length];
    };
    fc.assert(
      fc.property(
        vector.filter((value) => Math.hypot(...value) > 1e-3),
        vector,
        fc.option(vector, { nil: undefined }),
        (direction, preferredUp, fallbackUp) => {
          const up = resolveCameraUp({ direction, preferredUp, fallbackUp });
          const unit = unitOf(direction);
          const crossed = [
            unit[1] * up[2] - unit[2] * up[1],
            unit[2] * up[0] - unit[0] * up[2],
            unit[0] * up[1] - unit[1] * up[0],
          ] as const;
          const candidates = [preferredUp, fallbackUp, [0, 1, 0] as const, [1, 0, 0] as const]
            .filter((candidate) => candidate !== undefined && Math.hypot(...candidate) > 0)
            .map((candidate) => unitOf(candidate!));

          expect(Math.hypot(...up)).toBeCloseTo(1, 12);
          expect(Math.hypot(...crossed)).toBeGreaterThan(0);
          expect(
            candidates.some((candidate) => candidate.every((value, axis) => Math.abs(value - up[axis]!) < 1e-12)),
          ).toBe(true);
        },
      ),
    );
  });
});
