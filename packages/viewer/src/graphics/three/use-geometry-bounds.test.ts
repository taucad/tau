import { act, renderHook } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { SnapshotFrom } from 'xstate';
import { mock } from 'vitest-mock-extended';
import { fromThreeRenderBounds } from '@taucad/three/spatial';
import type { RenderFrame } from '@taucad/spatial';
import { useGeometryBounds } from '#graphics/three/use-geometry-bounds.js';
import { createEdgePrototypeGeometry } from '#graphics/three/utils/gltf-edge-batches.js';
import { sceneTag } from '#graphics/three/utils/scene-tags.js';
import type { graphicsMachine } from '#machines/graphics.machine.js';

type GraphicsSnapshot = SnapshotFrom<typeof graphicsMachine>;

const mocks = vi.hoisted(() => {
  const send = vi.fn();
  return {
    frame: undefined as (() => void) | undefined,
    send,
    // One actor for the hook's whole life, as the provider gives it.
    graphicsActor: { send },
    /** How many times Fit view, within an open pose episode, asked for the pose on screen. */
    fitBoundsRequests: 0,
    invalidate: vi.fn(),
    /** Graphics' pose fold: an open episode has `poseRevision` ahead of `restedPoseRevision`. */
    poseRevision: 0,
    restedPoseRevision: 0,
    renderFrame: {
      anchorFrameId: 'tau:root',
      originMeters: [0, 0, 0],
      metersPerRenderUnit: 1,
    } satisfies RenderFrame,
    camera: {
      actorRef: {
        send: vi.fn(),
        getSnapshot: () => ({
          context: {
            view: {
              target: [0, 0, 0],
              up: [0, 0, 1],
              verticalSpan: 2,
              viewport: { width: 800, height: 600, pixelRatio: 1 },
            },
          },
        }),
      },
    },
    geometryKey: 'geometry-key',
    presentedRevision: 1,
  };
});

const getCanvasState = () => ({ size: { width: 800, height: 600 } });

vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: () => void) => {
    mocks.frame = callback;
  },
  useThree: <T>(selector?: (state: { invalidate: () => void; get: typeof getCanvasState }) => T) =>
    selector ? selector({ invalidate: mocks.invalidate, get: getCanvasState }) : getCanvasState(),
}));

vi.mock('#hooks/use-graphics.jsx', () => {
  return {
    useGraphics: () => mocks.graphicsActor,
    useGraphicsSelector: <T>(selector: (snapshot: GraphicsSnapshot) => T) =>
      selector(
        mock<GraphicsSnapshot>({
          context: {
            artifactKey: mocks.geometryKey,
            gltfPresentation: { presentedKey: mocks.geometryKey, presentedRevision: mocks.presentedRevision },
            poseRevision: mocks.poseRevision,
            restedPoseRevision: mocks.restedPoseRevision,
            fitBoundsRequests: mocks.fitBoundsRequests,
          },
        }),
      ),
    useCameraRig: () => mocks.camera,
    useRenderFrame: () => mocks.renderFrame,
  };
});

/** The measurements the hook reported to the graphics actor. */
const measurements = () =>
  mocks.send.mock.calls
    .map(([event]) => event as { type: string; key?: string; bounds?: unknown; radius?: number; stage?: unknown })
    .filter((event) => event.type === 'geometryBoundsMeasured');

const createSceneReferences = (x: number) => {
  const outer = new THREE.Group();
  const inner = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 6), new THREE.MeshBasicMaterial());
  mesh.position.x = x;
  inner.add(mesh);
  outer.add(inner);

  const innerRef = createRef<THREE.Group>();
  const outerRef = createRef<THREE.Group>();
  innerRef.current = inner;
  outerRef.current = outer;
  return { innerRef, outerRef };
};

describe('useGeometryBounds', () => {
  beforeEach(() => {
    mocks.frame = undefined;
    mocks.send.mockClear();
    mocks.invalidate.mockClear();
    mocks.camera.actorRef.send.mockClear();
    mocks.geometryKey = 'geometry-key';
    mocks.presentedRevision = 1;
    mocks.renderFrame = { anchorFrameId: 'tau:root', originMeters: [0, 0, 0], metersPerRenderUnit: 1 };
    mocks.poseRevision = 0;
    mocks.restedPoseRevision = 0;
    mocks.fitBoundsRequests = 0;
  });

  it('should measure a settled scene once rather than poll for convergence', () => {
    const { innerRef, outerRef } = createSceneReferences(10);
    const bounds = vi.spyOn(THREE.Box3.prototype, 'setFromObject');
    renderHook(() => useGeometryBounds(innerRef, outerRef));
    act(() => mocks.frame?.());
    act(() => mocks.frame?.());
    expect(bounds).toHaveBeenCalledOnce();
    bounds.mockRestore();
  });

  it('should measure a committed presentation that keeps its key', () => {
    const { innerRef, outerRef } = createSceneReferences(10);
    const hook = renderHook(() => useGeometryBounds(innerRef, outerRef));
    // The demand-driven canvas draws, and so measures, only when asked.
    expect(mocks.invalidate).toHaveBeenCalledOnce();
    act(() => mocks.frame?.());
    expect(measurements()).toHaveLength(1);

    mocks.presentedRevision = 2;
    hook.rerender();
    expect(mocks.invalidate).toHaveBeenCalledTimes(2);
    act(() => mocks.frame?.());
    expect(measurements()).toHaveLength(2);
    expect(measurements().at(-1)).toMatchObject({ key: 'geometry-key', bounds: { min: [9, -2, -3], max: [11, 2, 3] } });
  });

  it('should measure again with a new fit margin, so Fit view uses it', () => {
    const { innerRef, outerRef } = createSceneReferences(10);
    const hook = renderHook(({ fitMargin }) => useGeometryBounds(innerRef, outerRef, { fitMargin }), {
      initialProps: { fitMargin: 0.1 },
    });
    act(() => mocks.frame?.());

    hook.rerender({ fitMargin: 0.3 });
    expect(mocks.invalidate).toHaveBeenCalledTimes(2);
    act(() => mocks.frame?.());
    expect(measurements().map(({ stage }) => (stage as { margin: number }).margin)).toEqual([0.1, 0.3]);
  });

  it('excludes real edge quads and nested presentation surfaces from physical bounds', () => {
    const { innerRef, outerRef } = createSceneReferences(0.015);
    const canonical = innerRef.current!.children[0]!;
    canonical.scale.set(0.005, 0.0025, 0.001);
    const expected = new THREE.Box3().setFromObject(innerRef.current!);
    const presentation = new THREE.Group();
    presentation.userData[sceneTag.gltfSurfacePresentation] = true;
    const edge = new THREE.Mesh(
      createEdgePrototypeGeometry(new Float32Array([0, 0, 0, 0.03, 0, 0]), 2),
      new THREE.MeshBasicMaterial(),
    );
    presentation.add(edge, new THREE.Mesh(new THREE.BoxGeometry(100, 100, 100)));
    innerRef.current!.add(presentation);
    expect(new THREE.Box3().setFromObject(innerRef.current!).equals(expected)).toBe(false);
    const updatePresentation = vi.spyOn(presentation, 'updateWorldMatrix');
    const originalParent = presentation.parent;
    const { result } = renderHook(() => useGeometryBounds(innerRef, outerRef));
    act(() => mocks.frame?.());
    expect(result.current.geometryBounds.equals(expected)).toBe(true);
    expect(updatePresentation).not.toHaveBeenCalled();
    expect(presentation.parent).toBe(originalParent);
    act(() => mocks.frame?.());
    expect(updatePresentation).not.toHaveBeenCalled();
  });

  it('retains default instanced object bounds under rotation, scale and a physical render frame', () => {
    const { innerRef, outerRef } = createSceneReferences(0);
    innerRef.current!.clear();
    const instances = new THREE.InstancedMesh(new THREE.BoxGeometry(2, 4, 6), new THREE.MeshBasicMaterial(), 2);
    instances.setMatrixAt(0, new THREE.Matrix4().makeTranslation(10, 0, 0));
    instances.setMatrixAt(1, new THREE.Matrix4().makeTranslation(-5, 3, 0));
    instances.position.set(7, 11, 13);
    instances.rotation.z = Math.PI / 2;
    instances.scale.set(2, 3, 4);
    innerRef.current!.add(instances);
    const presentation = new THREE.Mesh(createEdgePrototypeGeometry(new Float32Array([0, 0, 0, 1, 0, 0]), 1));
    presentation.userData[sceneTag.gltfSurfacePresentation] = true;
    innerRef.current!.add(presentation);
    mocks.renderFrame = { anchorFrameId: 'tau:root', originMeters: [10, 20, 30], metersPerRenderUnit: 2 };
    outerRef.current!.matrixAutoUpdate = false;
    outerRef.current!.matrix.makeScale(0.5, 0.5, 0.5).setPosition(-5, -10, -15);
    innerRef.current!.updateWorldMatrix(true, false);
    const expected = fromThreeRenderBounds({
      renderFrame: mocks.renderFrame,
      bounds: new THREE.Box3().setFromObject(instances),
    });
    const { result } = renderHook(() => useGeometryBounds(innerRef, outerRef));
    act(() => mocks.frame?.());
    expect(result.current.geometryBounds.min.toArray()).toEqual(expected.min);
    expect(result.current.geometryBounds.max.toArray()).toEqual(expected.max);
    const bounds = vi.spyOn(instances, 'updateWorldMatrix');
    act(() => mocks.frame?.());
    expect(bounds).not.toHaveBeenCalled();
  });

  it('returns a cloned bounds snapshot with its center and sphere', () => {
    const { innerRef, outerRef } = createSceneReferences(10);
    const { result } = renderHook(() => useGeometryBounds(innerRef, outerRef));

    act(() => mocks.frame?.());

    expect(result.current.geometryCenter.toArray()).toEqual([10, 0, 0]);
    expect(result.current.geometryBounds.min.toArray()).toEqual([9, -2, -3]);
    expect(result.current.geometryBounds.max.toArray()).toEqual([11, 2, 3]);
    expect(result.current.geometryRadius).toBeCloseTo(Math.sqrt(14), 10);
    // The measurement carries the sphere: graphics keeps it, and the hook sends nothing else.
    expect(mocks.send.mock.calls.map(([sent]) => (sent as { type: string }).type)).toEqual(['geometryBoundsMeasured']);
    const [{ radius, ...measured }] = measurements() as [ReturnType<typeof measurements>[number]];
    expect(radius).toBeCloseTo(Math.sqrt(14), 10);
    expect([measured]).toEqual([
      {
        type: 'geometryBoundsMeasured',
        key: 'geometry-key',
        bounds: { min: [9, -2, -3], max: [11, 2, 3] },
        viewport: { width: 800, height: 600, pixelRatio: 1 },
        stage: {
          orientation: { direction: expect.any(Array) as unknown, up: [0, 0, 1] },
          margin: 0.1,
        },
      },
    ]);
  });

  it('inverts render-local bounds into physical metres', () => {
    const { innerRef, outerRef } = createSceneReferences(10);
    mocks.renderFrame = { anchorFrameId: 'tau:root', originMeters: [10, 0, 0], metersPerRenderUnit: 2 };
    outerRef.current!.matrixAutoUpdate = false;
    outerRef.current!.matrix.makeScale(0.5, 0.5, 0.5).setPosition(-5, 0, 0);
    const { result } = renderHook(() => useGeometryBounds(innerRef, outerRef));

    act(() => mocks.frame?.());

    expect(result.current.geometryCenter.toArray()).toEqual([10, 0, 0]);
    expect(result.current.geometryBounds.min.toArray()).toEqual([9, -2, -3]);
    expect(result.current.geometryBounds.max.toArray()).toEqual([11, 2, 3]);
    expect(result.current.geometryRadius).toBeCloseTo(Math.sqrt(14), 10);
  });

  it('measures again once a kinematic pose rests, but not while an episode still moves it', () => {
    const { innerRef, outerRef } = createSceneReferences(10);
    const presentation = new THREE.Mesh(createEdgePrototypeGeometry(new Float32Array([0, 0, 0, 1, 0, 0]), 1));
    presentation.userData[sceneTag.gltfSurfacePresentation] = true;
    innerRef.current!.add(presentation);
    const hook = renderHook(() => useGeometryBounds(innerRef, outerRef));
    act(() => mocks.frame?.());
    act(() => mocks.frame?.());
    expect(hook.result.current.geometryCenter.toArray()).toEqual([10, 0, 0]);

    // The pose composer moves the part; no new geometry key arrives, and the episode is open.
    innerRef.current!.children[0]!.position.x = 20;
    mocks.poseRevision = 1;
    hook.rerender();
    act(() => mocks.frame?.());
    expect(hook.result.current.geometryCenter.toArray()).toEqual([10, 0, 0]);

    // The pose rests: the rested revision re-measures it and asks the demand-driven canvas for that frame.
    mocks.invalidate.mockClear();
    mocks.poseRevision = 3;
    mocks.restedPoseRevision = 3;
    hook.rerender();
    expect(mocks.invalidate).toHaveBeenCalled();
    act(() => mocks.frame?.());
    expect(hook.result.current.geometryCenter.toArray()).toEqual([20, 0, 0]);
  });

  it('measures the pose on screen when Fit view asks within an open episode', () => {
    const { innerRef, outerRef } = createSceneReferences(10);
    const hook = renderHook(() => useGeometryBounds(innerRef, outerRef));
    act(() => mocks.frame?.());
    expect(hook.result.current.geometryCenter.toArray()).toEqual([10, 0, 0]);

    innerRef.current!.children[0]!.position.x = 20;
    mocks.poseRevision = 1;
    hook.rerender();
    act(() => mocks.frame?.());
    expect(hook.result.current.geometryCenter.toArray()).toEqual([10, 0, 0]);

    mocks.invalidate.mockClear();
    mocks.fitBoundsRequests = 1;
    hook.rerender();
    expect(mocks.invalidate).toHaveBeenCalled();
    act(() => mocks.frame?.());
    expect(hook.result.current.geometryCenter.toArray()).toEqual([20, 0, 0]);

    // A second Fit view before any frame sees the first one finished is measured too.
    innerRef.current!.children[0]!.position.x = 30;
    mocks.fitBoundsRequests = 2;
    hook.rerender();
    act(() => mocks.frame?.());
    expect(hook.result.current.geometryCenter.toArray()).toEqual([30, 0, 0]);
  });

  it('should report a rested drag and a new presentation as measurements of their keys', () => {
    const { innerRef, outerRef } = createSceneReferences(10);
    const hook = renderHook(() => useGeometryBounds(innerRef, outerRef));
    act(() => mocks.frame?.());
    act(() => mocks.frame?.());
    expect(measurements().map(({ key, bounds }) => ({ key, bounds }))).toEqual([
      { key: 'geometry-key', bounds: { min: [9, -2, -3], max: [11, 2, 3] } },
    ]);

    // The pose composer moves the scene; nothing is measured until the drag's pose rests.
    mocks.poseRevision = 1;
    hook.rerender();
    innerRef.current!.children[0]!.position.x = 20;
    act(() => mocks.frame?.());
    expect(measurements()).toHaveLength(1);
    mocks.poseRevision = 2;
    mocks.restedPoseRevision = 2;
    hook.rerender();
    act(() => mocks.frame?.());

    // The same key: framing only refreshes the camera's bounds, so the camera stays where the person put it.
    expect(hook.result.current.geometryCenter.toArray()).toEqual([20, 0, 0]);
    expect(measurements().map(({ key, bounds }) => ({ key, bounds }))).toEqual([
      { key: 'geometry-key', bounds: { min: [9, -2, -3], max: [11, 2, 3] } },
      { key: 'geometry-key', bounds: { min: [19, -2, -3], max: [21, 2, 3] } },
    ]);

    mocks.geometryKey = 'replacement-geometry';
    innerRef.current!.children[0]!.position.x = 30;
    mocks.invalidate.mockClear();
    hook.rerender();
    expect(mocks.invalidate).toHaveBeenCalledOnce();
    act(() => mocks.frame?.());
    expect(measurements().at(-1)).toMatchObject({
      key: 'replacement-geometry',
      bounds: { min: [29, -2, -3], max: [31, 2, 3] },
    });
    expect(mocks.camera.actorRef.send).not.toHaveBeenCalled();
  });
});

/*
 * G11b characterisation: the polling half of the bounds owner as it runs today. The presentation actor (G11b) measures
 * once per committed presentation and per settled pose instead of polling in the frame callback, so each row names
 * the behaviour that move keeps, or changes deliberately (charter D14).
 */
describe('useGeometryBounds measurement seams (G11b)', () => {
  beforeEach(() => {
    mocks.frame = undefined;
    mocks.send.mockClear();
    mocks.invalidate.mockClear();
    mocks.geometryKey = 'geometry-key';
    mocks.presentedRevision = 1;
    mocks.renderFrame = { anchorFrameId: 'tau:root', originMeters: [0, 0, 0], metersPerRenderUnit: 1 };
    mocks.poseRevision = 0;
    mocks.restedPoseRevision = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should poll every frame while the scene is still empty, then measure once when geometry arrives', () => {
    const outer = new THREE.Group();
    const inner = new THREE.Group();
    outer.add(inner);
    const innerRef = createRef<THREE.Group>();
    const outerRef = createRef<THREE.Group>();
    innerRef.current = inner;
    outerRef.current = outer;
    const bounds = vi.spyOn(THREE.Box3.prototype, 'setFromObject');
    renderHook(() => useGeometryBounds(innerRef, outerRef));

    act(() => mocks.frame?.());
    act(() => mocks.frame?.());
    expect(bounds).toHaveBeenCalledTimes(2);
    expect(measurements()).toEqual([]);

    inner.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial()));
    act(() => mocks.frame?.());
    act(() => mocks.frame?.());
    expect(bounds).toHaveBeenCalledTimes(3);
    expect(measurements()).toHaveLength(1);
  });

  it('should warn once and report nothing for a scene with non-finite bounds', () => {
    const { innerRef, outerRef } = createSceneReferences(Number.NaN);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    renderHook(() => useGeometryBounds(innerRef, outerRef));

    act(() => mocks.frame?.());
    act(() => mocks.frame?.());
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith('Geometry produced non-finite viewport bounds', { key: 'geometry-key' });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('should send only the measurement for each presentation, which graphics folds into its sphere', () => {
    const { innerRef, outerRef } = createSceneReferences(10);
    const hook = renderHook(() => useGeometryBounds(innerRef, outerRef));
    act(() => mocks.frame?.());
    // A new presentation of the same geometry is measured again; graphics decides whether its sphere changed.
    mocks.presentedRevision = 2;
    hook.rerender();
    act(() => mocks.frame?.());
    expect(mocks.send.mock.calls.map(([event]) => (event as { type: string }).type)).toEqual([
      'geometryBoundsMeasured',
      'geometryBoundsMeasured',
    ]);
  });

  it('should measure nothing for a new geometry key until its presentation draws a frame', () => {
    const { innerRef, outerRef } = createSceneReferences(10);
    const hook = renderHook(() => useGeometryBounds(innerRef, outerRef));
    act(() => mocks.frame?.());
    mocks.geometryKey = 'next-key';
    hook.rerender();
    expect(measurements()).toHaveLength(1);
    act(() => mocks.frame?.());
    expect(measurements().map(({ key }) => key)).toEqual(['geometry-key', 'next-key']);
  });
});
